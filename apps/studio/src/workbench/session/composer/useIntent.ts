import { TERMINAL_RUN_STATUSES, TERMINAL_WORK_PHASES } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { useState } from 'react';
import {
  intentOf,
  menuSends,
  resolveIntent,
  type SendChoice,
  type SendKeyRole,
  type SendKind,
  type SteerTarget,
} from '../../composerIntent.ts';
import type { Ref } from './send.ts';
import type { ComposerDraftState } from './useComposerDraft.ts';

// What each send key does now (features/composer-flow.md "전송"), the target an instruction
// goes to, and the person's choices that fix them.

export function useComposerIntent({
  draft,
  targets,
  lead,
  ready,
  targetNames,
  ownActive,
  active,
  followUp,
}: {
  followUp: 'join' | 'queue';
  draft: Pick<
    ComposerDraftState,
    'text' | 'setText' | 'lock' | 'setLock' | 'chosen' | 'setChosen' | 'skill' | 'setJoinRunId'
  >;
  targets: SteerTarget[];
  /** The execution writing the conversation's answer. */
  lead: string | null;
  /** The run's projection is read, so the targets are known. */
  ready: boolean;
  targetNames: Ref<Map<string, string>>;
  ownActive: RunSummary | null;
  active: RunSummary | null;
}) {
  const { text, setText, lock, setLock } = draft;
  // The target picked in the target menu, for the run it was picked in.
  const [picked, setPicked] = useState<{ runId: string; id: string } | null>(null);
  const runId = ownActive?.runId ?? null;
  const chosenTarget = picked && picked.runId === runId ? picked.id : null;
  // A new request sent now waits behind a run that is still going in the workspace.
  const waiting = Boolean(
    active &&
      (!TERMINAL_RUN_STATUSES.has(active.status) ||
        (active.work && !TERMINAL_WORK_PHASES.has(active.work.phase))),
  );
  const resolved = resolveIntent({
    running: Boolean(ownActive),
    targets: draft.skill ? [] : targets,
    lead,
    chosenTarget,
    lock: draft.skill ? null : lock,
    chosen: draft.skill ? 'queue' : draft.chosen,
    followUp,
  });
  const pickedTarget = chosenTarget && resolved.target === chosenTarget ? chosenTarget : null;
  const steerTarget = resolved.target ?? '';
  const targetName = (id: string) => targetNames.current.get(id) ?? id;
  const offered = menuSends(resolved.situation);
  const forKey = (role: SendKeyRole) => {
    const kind: SendKind = resolved.keys[role];
    const unavailable = (kind === 'join' || kind === 'interrupt') && !offered[kind];
    return { kind, ...intentOf(kind, waiting), unavailable };
  };
  const { intent, unavailable } = forKey('send');

  const write = (value: string | ((current: string) => string)) => {
    setText(value);
    if (value === '') {
      setLock(null);
      draft.setChosen(null);
      draft.setJoinRunId(null);
      return;
    }
    if (
      typeof value === 'string' &&
      !text.trim() &&
      value.trim() &&
      runId &&
      ready &&
      !draft.skill
    ) {
      draft.setChosen(resolved.keys.send === 'new' ? 'queue' : resolved.keys.send);
      draft.setJoinRunId(intent === 'steer' && !lock && !pickedTarget ? runId : null);
    }
    if (!lock && intent === 'steer' && pickedTarget) {
      setLock({ intent: 'steer', target: pickedTarget });
    }
  };
  const chooseIntent = (value: SendChoice) => {
    draft.setChosen(value);
    if (value === 'queue') {
      setLock(null);
      draft.setJoinRunId(null);
    } else if (text.trim() && !lock) {
      if (pickedTarget) setLock({ intent: 'steer', target: pickedTarget });
      else draft.setJoinRunId(runId);
    }
  };
  const chooseTarget = (value: string) => {
    if (!runId) return;
    setPicked({ runId, id: value });
    if (intent !== 'steer') draft.setChosen('join');
    draft.setJoinRunId(null);
    if (text) setLock({ intent: 'steer', target: value });
  };
  return {
    situation: resolved.situation,
    keys: resolved.keys,
    blocked: resolved.blocked,
    // Until the run's record is read, the target is unknown: nothing is sent to a guess.
    loading: Boolean(ownActive) && !ready && !lock && !draft.skill,
    intent,
    forKey,
    selectionUnavailable: unavailable,
    steerTarget,
    targetName,
    write,
    chooseIntent,
    chooseTarget,
  };
}
