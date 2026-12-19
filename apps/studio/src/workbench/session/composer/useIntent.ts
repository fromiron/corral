import { TERMINAL_RUN_STATUSES, TERMINAL_WORK_PHASES } from '@corral/contracts';
import { type RunSummary, requestMode } from '@corral/core';
import { type mainReceiver, resolveIntent, type SendKeyRole } from '../../composerIntent.ts';
import type { ComposerDraftState } from './useComposerDraft.ts';

export function useComposerIntent({
  draft,
  receiver,
  ready,
  ownActive,
  active,
}: {
  draft: Pick<
    ComposerDraftState,
    'text' | 'setText' | 'queued' | 'setQueued' | 'steering' | 'setSteering' | 'skill'
  >;
  receiver: ReturnType<typeof mainReceiver>;
  ready: boolean;
  ownActive: RunSummary | null;
  active: RunSummary | null;
}) {
  const waiting = Boolean(
    active &&
      (!TERMINAL_RUN_STATUSES.has(active.status) ||
        (active.work && !TERMINAL_WORK_PHASES.has(active.work.phase))),
  );
  const bound = draft.steering;
  const queue =
    !!draft.skill ||
    draft.queued ||
    !!requestMode(draft.text) ||
    /^\/next(?:\s|$)/u.test(draft.text.trimStart());
  const changed = !!(
    draft.text.trim() &&
    bound &&
    !queue &&
    (bound.runId !== ownActive?.runId ||
      (ready && bound.executionId && bound.executionId !== receiver?.id))
  );
  const forKey = (key: SendKeyRole) =>
    resolveIntent({ running: !!ownActive, waiting, receiver, queue: queue || key === 'queue' });
  const { intent, unavailable } = forKey('send');
  const write = (value: string | ((current: string) => string)) => {
    draft.setText(value);
    if (typeof value !== 'string') return;
    if (!value.trim()) {
      draft.setSteering(undefined);
      draft.setQueued(false);
    } else if (ownActive && !queue && !bound && !draft.text.trim()) {
      draft.setSteering({ runId: ownActive.runId, executionId: receiver?.id ?? null });
    }
  };
  const chooseQueue = (value = true) => {
    draft.setQueued(value);
    draft.setSteering(
      !value && ownActive && draft.text.trim()
        ? { runId: ownActive.runId, executionId: receiver?.id ?? null }
        : undefined,
    );
  };
  return {
    intent,
    forKey,
    write,
    chooseQueue,
    changed,
    selectionUnavailable: unavailable,
    loading: !ready && !!ownActive && !queue,
    steerTarget: receiver?.id ?? '',
  };
}
