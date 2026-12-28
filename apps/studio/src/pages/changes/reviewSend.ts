import { ApiError } from '@corral/client';
import type { CreateRunRequest } from '@corral/contracts';
import type { StudioServices } from '../../services.tsx';
import { type SteerCommand, steer } from '../../sessionActions.ts';
import { entryStart } from '../../workbench/session/composer/send.ts';

interface Outcome {
  commandId: string;
  runId: string | null;
  executionId: string | null;
  sent: boolean;
  detail: string | null;
}

export type ReviewSend = {
  commandId: string;
  commentIds: string[];
  text: string;
  unconfirmed?: true;
  outcome?: Outcome;
  batched?: true;
} & ({ intent: 'next'; request: CreateRunRequest } | { intent: 'steer'; command: SteerCommand });

const pending = new Map<string, ReviewSend>();

export const pendingReviewSend = (sessionId: string) => pending.get(sessionId) ?? null;

export const SESSION_FULL = 'This session is full; start a new one.';
export const ENTRY_CONFLICT = 'this request entry was already recorded with different content';

const EVALUATED = [400, 404, 409, 422];

export function reviewSendRefused(failure: unknown, unconfirmed: boolean) {
  return (
    failure instanceof ApiError &&
    failure.status >= 400 &&
    failure.status < 500 &&
    (!unconfirmed || EVALUATED.includes(failure.status))
  );
}

async function deliver(services: StudioServices, send: ReviewSend): Promise<Outcome> {
  if (send.intent === 'steer') {
    const { runId, payload } = send.command;
    const receipt = await steer(services, send.command);
    return { ...receipt, runId, executionId: payload.targetExecutionId };
  }
  const { runId, receipt } = await services.transport.startRun(send.request);
  return {
    commandId: send.commandId,
    runId,
    executionId: null,
    sent: runId !== null,
    detail: receipt.error?.message ?? null,
  };
}

export async function sendReview(
  services: StudioServices,
  sessionId: string,
  frozen: ReviewSend,
  show: (send: ReviewSend | null) => void,
): Promise<Outcome & { unrecorded?: string }> {
  let send = frozen;
  const keep = (next: Partial<Pick<ReviewSend, 'unconfirmed' | 'outcome' | 'batched'>>) => {
    send = { ...send, ...next };
    pending.set(sessionId, send);
    show(send);
  };
  const drop = () => {
    if (pending.get(sessionId)?.commandId === send.commandId) pending.delete(sessionId);
    show(null);
  };
  keep({});
  let outcome = send.outcome;
  if (!outcome) {
    try {
      outcome = await deliver(services, send);
    } catch (failure) {
      if (reviewSendRefused(failure, Boolean(send.unconfirmed))) drop();
      else keep({ unconfirmed: true });
      throw failure;
    }
    keep({ outcome });
  }
  const { commandId, runId, executionId, sent, detail } = outcome;
  const { intent, text, commentIds } = send;
  try {
    if (commentIds.length && !send.batched) {
      await services.workspaces?.recordFeedback(sessionId, {
        commandId,
        commentIds,
        intent,
        runId,
        executionId,
        text,
        sent,
        detail,
      });
      keep({ batched: true });
    }
    const recorded = await services.repository.addSessionEntry(sessionId, {
      intent,
      text,
      state: sent ? (intent === 'next' ? 'started' : 'sent') : 'refused',
      runId,
      executionId,
      detail,
      commandId,
      ...(send.intent === 'next' ? { start: entryStart(send.request) } : {}),
    });
    if (!recorded.ok) {
      if (sent && recorded.error === 'storage_unavailable') throw new Error(recorded.message);
      drop();
      return sent ? { ...outcome, unrecorded: recorded.message } : outcome;
    }
  } catch (failure) {
    if (sent && !reviewSendRefused(failure, true)) throw failure;
    drop();
    return sent
      ? { ...outcome, unrecorded: failure instanceof Error ? failure.message : String(failure) }
      : outcome;
  }
  drop();
  return outcome;
}
