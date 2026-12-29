import {
  ContentHash,
  CreateRunRequest,
  GoalControl,
  Identifier,
  ModelChoice,
  SteerCommand,
} from '@corral/contracts';
import type { SessionEntry, SessionLocation } from '@corral/core';
import { z } from 'zod';
import type { StudioServices } from '../../../services.tsx';
import { sessionRunMode } from '../../modelChoice.ts';
import { requestTools } from '../../sessionDraft.ts';
import { type ComposerSend, type PendingCommand, submissionKey } from './send.ts';

const withdrawal = z.strictObject({ cancelCommandId: Identifier, queueRevision: ContentHash });
const snapshot = z.strictObject({
  stamp: z.string().nullable(),
  send: z.discriminatedUnion('intent', [
    z.strictObject({
      intent: z.literal('next'),
      request: CreateRunRequest,
      original: z.string().optional(),
    }),
    z.strictObject({
      intent: z.literal('queue'),
      request: CreateRunRequest,
      withdrawal: withdrawal.optional(),
    }),
    z.strictObject({
      intent: z.literal('steer'),
      commandId: Identifier,
      runId: Identifier,
      payload: SteerCommand.shape.payload,
      choice: ModelChoice,
    }),
    z.strictObject({
      intent: z.literal('clear'),
      control: GoalControl.extend({ type: z.literal('clear_goal') }),
      body: z.string(),
      choice: ModelChoice,
    }),
  ]),
});

function frozenSend(command: PendingCommand, { input, settings, withdrawal }: ComposerSend) {
  const { request, goalControl, commandId } = command;
  const { intent, body, delivery, steerTarget, attachments } = input;
  if (goalControl) return { intent: 'clear', body, control: goalControl, choice: settings.choice };
  if (intent === 'steer' && settings.ownActive && delivery)
    return {
      intent,
      commandId,
      runId: settings.ownActive.runId,
      choice: settings.choice,
      payload: { targetExecutionId: steerTarget, text: body, delivery, attachments },
    };
  if (!request) return null;
  if (withdrawal)
    return {
      intent,
      request,
      withdrawal: {
        cancelCommandId: withdrawal.cancelCommandId,
        queueRevision: withdrawal.queueRevision,
      },
    };
  return { intent, request, ...(request.brief !== body ? { original: body } : {}) };
}

function restore(
  { stamp, send }: z.infer<typeof snapshot>,
  sessionId: string,
  mode: 'live' | 'mock',
): PendingCommand | null {
  const request = 'request' in send ? send.request : undefined;
  if (request && (request.sessionId !== sessionId || request.mode !== mode)) return null;
  const steer = send.intent === 'steer' ? send : null;
  const goalControl = send.intent === 'clear' ? send.control : undefined;
  const commandId =
    'request' in send
      ? send.request.commandId
      : send.intent === 'clear'
        ? send.control.commandId
        : send.commandId;
  const refs = request?.references ?? [];
  const retry: ComposerSend = {
    stamp,
    settings: {
      choice: 'request' in send ? send.request.choice : send.choice,
      throughRunId: request?.conversation?.throughRunId ?? null,
      compact: request?.conversation?.compact === true,
      ownActive: steer ? { runId: steer.runId } : null,
      tools: requestTools(request),
    },
    input: {
      revision: -1,
      intent: send.intent === 'clear' ? 'next' : send.intent,
      body:
        send.intent === 'clear'
          ? send.body
          : send.intent === 'steer'
            ? send.payload.text
            : send.intent === 'next'
              ? (send.original ?? send.request.brief)
              : send.request.brief,
      permissionMode: request?.permissionMode,
      ...(request?.invokedSkill ? { invokedSkill: request.invokedSkill } : {}),
      delivery: steer?.payload.delivery ?? null,
      steerTarget: steer?.payload.targetExecutionId ?? '',
      references: refs.filter(
        (ref) => ref.kind !== 'text_attachment' && ref.kind !== 'image_attachment',
      ),
      attachments:
        steer?.payload.attachments ?? refs.filter((ref) => ref.kind === 'text_attachment'),
      images: refs.filter((ref) => ref.kind === 'image_attachment'),
    },
    ...(send.intent === 'queue' && send.withdrawal
      ? { withdrawal: { commandId, sessionId, ...send.withdrawal } }
      : {}),
  };
  return {
    key: submissionKey(retry),
    commandId,
    retry,
    ...(request ? { request } : {}),
    ...(goalControl ? { goalControl } : {}),
  };
}

export function submissionRecovery(
  { sessionId, projectId }: SessionLocation,
  services: Pick<StudioServices, 'mode' | 'live' | 'workspaceId'>,
) {
  const mode = sessionRunMode(services.mode, services.live);
  const scope = JSON.stringify([services.mode, services.workspaceId, projectId, sessionId, mode]);
  const key = `corral:submission:v1:${scope}`;
  const editKey = `corral:queue-edit:v1:${scope}`;
  const editId = (entry: SessionEntry) => JSON.stringify([entry.entryId, entry.commandId]);
  const clear = () => {
    if (services.mode !== 'server') return;
    try {
      window.sessionStorage.removeItem(key);
    } catch {}
  };
  return {
    scope,
    rememberEdit(entry: SessionEntry | null) {
      if (services.mode !== 'server') return true;
      try {
        if (entry) window.sessionStorage.setItem(editKey, editId(entry));
        else window.sessionStorage.removeItem(editKey);
        return true;
      } catch {
        return false;
      }
    },
    readEdit(entries: SessionEntry[]) {
      if (services.mode !== 'server') return null;
      try {
        const id = window.sessionStorage.getItem(editKey);
        if (!id) return null;
        return (
          entries.find(
            (entry) =>
              entry.state === 'dismissed' &&
              entry.dismissal?.by === 'person' &&
              entry.dismissal.reason === 'edited' &&
              editId(entry) === id,
          ) ?? null
        );
      } catch {
        return null;
      }
    },
    read(): PendingCommand | null {
      if (services.mode !== 'server') return null;
      try {
        const raw = window.sessionStorage.getItem(key);
        return raw ? restore(snapshot.parse(JSON.parse(raw)), sessionId, mode) : null;
      } catch {
        return null;
      }
    },
    remember(command: PendingCommand, retry: ComposerSend) {
      if (services.mode !== 'server') return;
      const send = frozenSend(command, retry);
      if (!send) return;
      try {
        window.sessionStorage.setItem(key, JSON.stringify({ stamp: retry.stamp, send }));
      } catch {
        if (retry.withdrawal) clear();
        return false;
      }
    },
    clear,
  };
}
