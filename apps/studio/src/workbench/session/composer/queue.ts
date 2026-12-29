import type { ModelChoice } from '@corral/contracts';
import { IMAGE_MAX_COUNT, TEXT_ATTACHMENT_MAX_COUNT } from '@corral/contracts';
import type { RunSummary, SessionEntry } from '@corral/core';
import { entryStartReferences, queuedSessionCommandId } from '@corral/core';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'use-intl';
import type { StudioServices } from '../../../services.tsx';
import { requestCommandSeed } from '../../modelChoice.ts';
import { RESEND_REQUEST } from '../../RefusalHelp.tsx';
import {
  isComposerDraftChangedElsewhere,
  mergeTakenBack,
  requestTools,
  type ToolSettings,
} from '../../sessionDraft.ts';
import {
  clearPending,
  commandFor,
  entryStart,
  PreparationError,
  type Ref,
  StartCancelled,
  type StartDeps,
  type StartOutcome,
  startNext,
  waitsForSetup,
} from './send.ts';

// Starting a waiting request by the person, now or again after a run that did not finish. The
// server starts queued requests when the session's run ends; this page does not.

export const entryCommandKey = (
  entry: SessionEntry,
  resend: boolean,
  choice: ModelChoice,
  tools?: ToolSettings,
) =>
  `${resend ? 'resend' : 'queue'}\u0000${entry.entryId}\u0000${requestCommandSeed(entry.text, entryStartReferences(entry), !resend && entry.start ? entry.start.choice : choice, !resend && entry.start ? requestTools(entry.start) : tools)}\u0000${entry.permissionMode ?? ''}`;

type EditDraft = Parameters<typeof mergeTakenBack>[0];
export type QueueLimitError = Pick<EditDraft, 'attachments' | 'images'> & { message: string };

export function queueEditLimit(
  merged: EditDraft,
  t: ReturnType<typeof useTranslations<'Sessions'>>,
  held = false,
) {
  const textOver = merged.attachments.length - TEXT_ATTACHMENT_MAX_COUNT;
  const imagesOver = merged.images.length - IMAGE_MAX_COUNT;
  if (textOver > 0)
    return t(held ? 'queueHeldTextLimit' : 'queueTextLimit', {
      max: TEXT_ATTACHMENT_MAX_COUNT,
      over: textOver,
    });
  if (imagesOver > 0)
    return t(held ? 'queueHeldImageLimit' : 'queueImageLimit', {
      max: IMAGE_MAX_COUNT,
      over: imagesOver,
    });
  return null;
}

export interface QueueDeps extends StartDeps {
  services: Pick<StudioServices, 'mode' | 'live' | 'transport' | 'repository'>;
  messages: { failed: (message: string) => string; settingUp: string };
  busy: boolean;
  active: boolean;
  settingsSaving: Ref<boolean>;
  setBusy: (busy: boolean) => void;
  setError: (message: string | QueueLimitError | null) => void;
  invalidate: () => Promise<void>;
  onChange: () => void;
}

export async function startQueued(deps: QueueDeps, entry: SessionEntry, resend = false) {
  const { services, session } = deps;
  const { sending } = deps.commands;
  if (
    deps.busy ||
    deps.commands.pending.current?.retry ||
    sending.current ||
    deps.pendingStart.current ||
    deps.settingsSaving.current ||
    deps.active
  )
    return;
  sending.current = true;
  deps.setBusy(true);
  // The server starts a saved request with this same list (apps/server/src/session-queue.ts).
  const queuedReferences = entryStartReferences(entry);
  try {
    if (!resend) {
      const current = await services.repository.getSession(session.sessionId);
      const persisted = current?.entries.find((item) => item.entryId === entry.entryId);
      if (
        persisted?.state !== 'queued' ||
        queuedSessionCommandId(session.sessionId, persisted) !==
          queuedSessionCommandId(session.sessionId, entry)
      ) {
        await deps.invalidate();
        deps.onChange();
        return;
      }
    }
    const commandId = commandFor(
      deps.commands,
      entryCommandKey(entry, resend, deps.choice, deps.tools),
      resend ? undefined : queuedSessionCommandId(session.sessionId, entry),
    );
    const {
      runId,
      detail,
      error: commandError,
      cancelError,
      request,
    } = await startNext(
      deps,
      entry.text,
      commandId,
      queuedReferences,
      entry.permissionMode,
      // Started now, a saved request goes with its own snapshot, as the server would start it;
      // sent again after a failed run, it is a new request with today's choices.
      resend ? undefined : entry.start,
    ).catch((failure: unknown): StartOutcome => {
      if (resend || !(failure instanceof PreparationError)) throw failure;
      const { field: _field, ...error } = failure.problem;
      return { runId: null, detail: error.message, error };
    });
    if (!resend && commandError?.code === 'IDEMPOTENCY_CONFLICT') {
      // Another tab can have a different model/history snapshot of the same queue item.
      // Its original receipt owns the outcome, including while that start is pending.
      deps.setError(detail ?? commandError.message);
      await deps.invalidate();
      deps.onChange();
      return;
    }
    const outcome = {
      state: runId ? ('started' as const) : ('refused' as const),
      runId,
      detail,
      refusal: commandError ?? null,
    };
    const saved = resend
      ? await services.repository.addSessionEntry(session.sessionId, {
          intent: 'next',
          text: entry.text,
          ...(entry.answerLayout ? { answerLayout: entry.answerLayout } : {}),
          commandId,
          ...outcome,
          ...(entry.permissionMode ? { permissionMode: entry.permissionMode } : {}),
          ...(entry.references ? { references: entry.references } : {}),
          ...(entry.attachments ? { attachments: entry.attachments } : {}),
          ...(entry.images ? { images: entry.images } : {}),
          ...(request ? { start: entryStart(request) } : {}),
        })
      : await services.repository.updateSessionEntry(session.sessionId, entry.entryId, outcome);
    if (!saved.ok) throw new Error(deps.messages.failed(saved.message));
    clearPending(deps.commands);
    if (cancelError) deps.setError(cancelError);
    await deps.invalidate();
    deps.onChange();
  } catch (failure) {
    if (failure instanceof StartCancelled) clearPending(deps.commands);
    else if (failure instanceof PreparationError) {
      clearPending(deps.commands);
      deps.setError(failure.problem.message);
    } else if (waitsForSetup(failure)) {
      clearPending(deps.commands);
      deps.setError(deps.messages.settingUp);
    } else
      deps.setError(
        deps.messages.failed(failure instanceof Error ? failure.message : String(failure)),
      );
  } finally {
    sending.current = false;
    deps.setBusy(false);
  }
}

export interface ResendState {
  sessionId: string;
  active: boolean;
  pending: boolean;
}

export interface ResendDeps {
  services: Pick<StudioServices, 'transport'>;
  sessionId: string;
  entries: SessionEntry[];
  runs: RunSummary[];
  active: boolean;
  busy: boolean;
  pendingStart: Ref<unknown>;
  pending: Ref<{ key: string } | null>;
  state: Ref<ResendState>;
  /** The command key this entry would resend under. */
  commandKey: (entry: SessionEntry) => string;
  resolvePendingMessage: string;
  setError: (message: string | null) => void;
  start: (entry: SessionEntry) => Promise<void>;
}

/** Sends a request again whose run, or instruction, did not get through. */
export async function resendQueued(deps: ResendDeps, entryId: string) {
  const entry = deps.entries.find((item) => item.entryId === entryId);
  if (
    !entry?.runId ||
    deps.active ||
    deps.busy ||
    deps.pendingStart.current ||
    deps.state.current.pending
  )
    return;
  deps.state.current.pending = true;
  // What is sent again: the message's words and its text attachments, quotes included.
  let message = entry;
  try {
    if (entry.intent === 'steer') {
      const { projection } = await deps.services.transport.getSnapshot(entry.runId);
      const directive = Object.values(projection.directives).find(
        (item) => item.commandId === entry.commandId,
      );
      if (!directive || !['not_delivered', 'expired', 'cancelled'].includes(directive.status))
        return;
      // A join's attachments live in its directive, in the run's record.
      if (directive.attachments?.length) message = { ...entry, attachments: directive.attachments };
    } else if (
      !deps.runs.some(
        (run) =>
          run.runId === entry.runId && ['cancelled', 'interrupted', 'failed'].includes(run.status),
      )
    )
      return;
    if (
      deps.state.current.sessionId !== deps.sessionId ||
      deps.state.current.active ||
      deps.pendingStart.current
    )
      return;
    if (deps.pending.current && deps.pending.current.key !== deps.commandKey(message)) {
      deps.setError(deps.resolvePendingMessage);
      return;
    }
    await deps.start(message);
  } finally {
    deps.state.current.pending = false;
  }
}

/**
 * The queue's actions: start now, resend, edit and remove. The server starts queued requests
 * when the session's run ends (features/composer-flow.md "대기 요청과 넘겨받기"); this page
 * never starts one by itself.
 */
export function useQueuedRequests({
  deps,
  draft,
  runs,
  pending,
  resolvePendingMessage,
  rememberEdit,
  onEdit,
}: {
  deps: QueueDeps & {
    services: Pick<StudioServices, 'mode' | 'live' | 'repository' | 'transport'>;
  };
  draft: EditDraft;
  runs: RunSummary[];
  pending: Ref<{ key: string } | null>;
  resolvePendingMessage: string;
  rememberEdit: (entry: SessionEntry | null) => boolean;
  /** Takes a queued request back into the box. */
  onEdit: (entry: SessionEntry) => void;
}) {
  const { services, session } = deps;
  const t = useTranslations('Sessions');
  const start = (entry: SessionEntry, resend = false) => startQueued(deps, entry, resend);
  const resend = useResendRequests(session.sessionId, deps.active, deps.setError);
  resend.resend.current = (entryId) =>
    resendQueued(
      {
        services,
        sessionId: session.sessionId,
        entries: session.entries,
        runs,
        active: deps.active,
        busy: deps.busy,
        pendingStart: deps.pendingStart,
        pending,
        state: resend.state,
        commandKey: (entry) => entryCommandKey(entry, true, deps.choice, deps.tools),
        resolvePendingMessage,
        setError: deps.setError,
        start: (entry) => start(entry, true),
      },
      entryId,
    );
  const dismiss = async (entry: SessionEntry, reason: 'edited' | 'removed') => {
    const { sending } = deps.commands;
    if (deps.busy || sending.current || entry.state !== 'queued') return;
    if (reason === 'edited') {
      if (isComposerDraftChangedElsewhere(session.sessionId))
        return deps.setError(t('queueDraftChanged'));
      const message = queueEditLimit(mergeTakenBack(draft, entry), t);
      if (message)
        return deps.setError({
          attachments: draft.attachments,
          images: draft.images,
          message,
        });
      if (!rememberEdit(entry)) return deps.setError(t('queueEditStorage'));
    }
    sending.current = true;
    deps.setBusy(true);
    deps.setError(null);
    try {
      const { repository } = services;
      const result = await repository
        .updateSessionEntry(session.sessionId, entry.entryId, {
          state: 'dismissed',
          ...(reason === 'edited' ? { detail: 'edited' } : {}),
          dismissal: { by: 'person', reason },
        })
        .catch(() => null);
      const uncertain = !result || (!result.ok && result.error === 'storage_unavailable');
      let confirmed = result?.ok === true;
      if (uncertain) {
        const current = await repository.getSession(session.sessionId).catch(() => null);
        const saved = current?.entries.find((item) => item.entryId === entry.entryId);
        confirmed =
          current?.sessionId === session.sessionId &&
          saved?.state === 'dismissed' &&
          saved.commandId === entry.commandId &&
          saved.dismissal?.by === 'person' &&
          saved.dismissal.reason === reason;
      }
      if (!confirmed) {
        if (reason === 'edited' && !uncertain) rememberEdit(null);
        deps.setError(t(uncertain ? 'queueChangeUnknown' : 'queueChanged'));
      } else if (reason === 'edited') onEdit(entry);
      await deps.invalidate().catch(() => {
        if (confirmed) deps.setError(t('refreshFailed'));
      });
      deps.onChange();
    } finally {
      sending.current = false;
      deps.setBusy(false);
    }
  };
  return {
    start,
    remove: (entry: SessionEntry) => dismiss(entry, 'removed'),
    edit: (entry: SessionEntry) => dismiss(entry, 'edited'),
  };
}

/** The session's resend state, and the handler a refused turn's "send again" reaches. */
export function useResendRequests(
  sessionId: string,
  active: boolean,
  setError: (message: string | null) => void,
) {
  const state = useRef<ResendState>({ sessionId, active, pending: false });
  state.current = { ...state.current, sessionId, active };
  const resend = useRef<(entryId: string) => Promise<void>>(async () => {});
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; entryId: string }>).detail;
      if (detail?.sessionId === sessionId && typeof detail.entryId === 'string')
        void resend
          .current(detail.entryId)
          .catch((failure: unknown) =>
            setError(failure instanceof Error ? failure.message : String(failure)),
          );
    };
    window.addEventListener(RESEND_REQUEST, listener);
    return () => window.removeEventListener(RESEND_REQUEST, listener);
  }, [sessionId, setError]);
  return { state, resend };
}
