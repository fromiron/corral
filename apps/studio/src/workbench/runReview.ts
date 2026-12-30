import type { WorkspacesApi } from '@corral/client';
import { canonicalJson, type RunResultBundle } from '@corral/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import type { CriterionTarget } from './briefAnchor.ts';
import type { ReviewSearch, SessionSearch } from './panels/routes.ts';
import type { ObservedRun } from './RunCommands.tsx';
import { observeReading } from './reading.ts';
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
        evidence?: boolean;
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

const idle = () => () => {};
const empty = () => undefined;

export function useReviewHistory(
  api: Pick<WorkspacesApi, 'runResultBundle'> | null,
  { projectId, sessionId }: { projectId: string; sessionId: string },
  search: SessionSearch,
  state: object,
  current: ReviewOpening | undefined,
) {
  const recorded =
    search.review &&
    search.scope === 'run' &&
    !search.compare &&
    'corralReviewOpening' in state &&
    typeof state.corralReviewOpening === 'string'
      ? search.runId
      : undefined;
  const matches = (opening?: ReviewOpening) =>
    opening && opening.sessionId === sessionId && 'runId' in opening && opening.runId === recorded
      ? opening
      : undefined;
  const known = matches(current) ?? matches(heldReview(state, sessionId));
  const runId = known ? undefined : recorded;
  const source = useMemo(() => {
    if (!runId || !api) return null;
    return observeReading(async () => {
      const run = await api.runResultBundle?.(sessionId, runId, { scope: 'run' });
      const opening = completionOpening(run, projectId, sessionId, runId);
      return opening === 'run' ? null : opening;
    });
  }, [api, projectId, sessionId, runId]);
  const read = source?.read ?? empty;
  const restored = useSyncExternalStore(source?.subscribe ?? idle, read, read);
  if (!search.review) return undefined;
  return recorded ? (known ?? restored?.value ?? undefined) : current;
}

export function recordedReviewOpening(
  run: RunResultBundle,
  { from, to }: Extract<RunResultBundle['changes'], { kind: 'snapshot' }>,
  notice: 'changed' | null,
): Extract<ReviewOpening, { runId: string }> {
  return {
    sessionId: run.sessionId,
    runId: run.runId,
    notice,
    from,
    to,
    checks: run.checks,
    checkQueue: run.checkQueue,
    criteria: run.criteria,
    ...(run.observedCommands?.length
      ? {
          observedCommands: run.observedCommands,
          ...(run.observedCommandsTruncated ? { observedCommandsTruncated: true } : {}),
        }
      : {}),
  };
}

export function completionOpening(
  run: RunResultBundle | null | undefined,
  projectId: string,
  sessionId: string,
  runId: string,
): ReviewOpening | 'run' | null {
  if (
    !run ||
    run.sessionId !== sessionId ||
    run.runId !== runId ||
    (run.status !== 'succeeded' && run.status !== 'failed') ||
    (run.target && (run.target.sessionId !== sessionId || run.target.projectId !== projectId))
  )
    return null;
  if (
    (run.source !== 'worktree' && run.source !== 'pr_review') ||
    !run.target ||
    !('copyGeneration' in run.target) ||
    run.changes.kind !== 'snapshot' ||
    !run.changes.from ||
    !run.changes.to ||
    (run.source === 'pr_review' && !run.reviewComparison)
  )
    return 'run';
  return { ...recordedReviewOpening(run, run.changes, null), evidence: true };
}

export async function reviewFromAnswer(
  api: Pick<WorkspacesApi, 'changes' | 'worktree' | 'runResultBundle'>,
  answer: RunResultBundle,
  selected?: { criterion?: CriterionTarget; latest: boolean },
): Promise<[ReviewSearch, ReviewOpening]> {
  const { sessionId, runId, target } = answer;
  const fallback = (notice: 'unknown' | 'replaced' | null): [ReviewSearch, ReviewOpening] => [
    { scope: 'session' },
    { sessionId, notice, ...(selected?.criterion ? { criteriaUnavailable: true } : {}) },
  ];
  if (!target || target.sessionId !== sessionId || !('copyGeneration' in target))
    return fallback('unknown');
  try {
    const [current, run] = await Promise.all([
      api.changes(sessionId, { kind: 'session' }),
      api.runResultBundle?.(sessionId, runId, { scope: 'run' }),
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
      (run.source !== 'worktree' && run.source !== 'pr_review') ||
      run.source !== answer.source ||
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
        ...recordedReviewOpening(run, run.changes, current.to === to ? null : 'changed'),
        ...(run.observedCommands?.length ? { target: run.target } : {}),
        ...(criterion ? { criterion } : selected ? { evidence: true } : {}),
      },
    ];
  } catch {
    return fallback('unknown');
  }
}
