import type { WorkspacesApi } from '@corral/client';
import { canonicalJson, type RunResultBundle } from '@corral/contracts';
import type { CriterionTarget } from './briefAnchor.ts';
import type { ReviewSearch } from './panels/routes.ts';
import type { ObservedRun } from './RunCommands.tsx';
import { shownCriteria } from './runResult.ts';

export type ReviewOpening =
  | {
      sessionId: string;
      notice: 'earlier' | 'replaced' | 'unknown' | null;
      criteriaUnavailable?: boolean;
    }
  | (Pick<RunResultBundle, 'checks' | 'checkQueue' | 'criteria'> &
      ObservedRun & {
        notice: 'changed' | null;
        from: string;
        to: string;
        criterion?: CriterionTarget;
      });

let held: { id: string; opening: ReviewOpening } | null = null;

export function holdReview(opening: ReviewOpening) {
  held = { id: crypto.randomUUID(), opening };
  return { corralReviewOpening: held.id };
}

export function heldReview(state: object, sessionId: string): ReviewOpening | undefined {
  return held &&
    'corralReviewOpening' in state &&
    state.corralReviewOpening === held.id &&
    held.opening.sessionId === sessionId
    ? held.opening
    : undefined;
}

export async function reviewFromAnswer(
  api: Pick<WorkspacesApi, 'changes' | 'worktree' | 'runResultBundle'>,
  answer: RunResultBundle,
  selected?: { criterion: CriterionTarget; latest: boolean },
): Promise<[ReviewSearch, ReviewOpening]> {
  const { sessionId, runId, target } = answer;
  const fallback = (notice: 'unknown' | 'replaced' | null): [ReviewSearch, ReviewOpening] => [
    { scope: 'session' },
    { sessionId, notice, ...(selected ? { criteriaUnavailable: true } : {}) },
  ];
  if (!target || target.sessionId !== sessionId || !('copyGeneration' in target))
    return fallback('unknown');
  try {
    const [current, run] = await Promise.all([
      api.changes(sessionId, { kind: 'session' }),
      api.runResultBundle?.(sessionId, runId),
    ]);
    const copy = await api.worktree(sessionId);
    if (!copy || copy.missing || copy.sessionId !== sessionId) return fallback('unknown');
    if (copy.copyGeneration !== target.copyGeneration || copy.bindingId !== target.bindingId)
      return fallback('replaced');
    if (
      current.unavailable ||
      !current.from ||
      !current.to ||
      !run ||
      run.sessionId !== sessionId ||
      run.runId !== runId ||
      run.source !== 'worktree' ||
      canonicalJson(run.target) !== canonicalJson(target) ||
      run.changes.kind !== 'snapshot' ||
      !run.changes.from ||
      !run.changes.to
    )
      return fallback('unknown');
    const { from, to, files } = run.changes;
    const file = files[0]?.path;
    const criterion = selected?.criterion;
    if (
      criterion &&
      (!criterion.versionId ||
        criterion.runId !== runId ||
        criterion.versionId !== run.criteria.versionId ||
        !shownCriteria(run.criteria.rows).some((row) => row.index === criterion.criterion))
    )
      return fallback(null);
    if (current.to === to && (!selected || (selected.latest && current.from === from)))
      return [
        { scope: 'session', file },
        { sessionId, notice: current.from === from ? null : 'earlier' },
      ];
    return [
      { scope: 'run', runId, file },
      {
        sessionId,
        runId,
        notice: current.to === to ? null : 'changed',
        from,
        to,
        checks: run.checks,
        checkQueue: run.checkQueue,
        criteria: run.criteria,
        ...(run.observedCommands?.length
          ? {
              target: run.target,
              observedCommands: run.observedCommands,
              ...(run.observedCommandsTruncated ? { observedCommandsTruncated: true } : {}),
            }
          : {}),
        ...(criterion ? { criterion } : {}),
      },
    ];
  } catch {
    return fallback('unknown');
  }
}
