import type { ChangeSetView, WorkspacesApi } from '@corral/client';
import { canonicalJson, type RunResultBundle, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { HistoryState } from '@tanstack/react-router';
import { useMemo, useSyncExternalStore } from 'react';
import type { CriterionTarget } from './briefAnchor.ts';
import { prepareBriefReader } from './briefReading.ts';
import { type ReviewSearch, reviewedRun, type SessionSearch } from './panels/routes.ts';
import type { ObservedRun } from './RunCommands.tsx';
import { observeReading } from './reading.ts';
import { shownCriteria } from './runResult.ts';

type ReviewSource = { path: string; line: number; side: 'base' | 'head' };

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
        recorded?: ChangeSetView;
        pinnedPr?: true;
        criterion?: CriterionTarget;
        evidence?: boolean;
        lineTarget?: ReviewSource;
      });

let held: { id: string; opening: ReviewOpening } | null = null;

export function reviewOpeningState(
  id: string,
  source?: ReviewSource,
): HistoryState & {
  corralReviewOpening: string;
  corralReviewSource?: ReviewSource;
} {
  return { corralReviewOpening: id, ...(source ? { corralReviewSource: source } : {}) };
}

export function holdReview(opening: ReviewOpening) {
  held = { id: crypto.randomUUID(), opening };
  return reviewOpeningState(held.id);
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
    'corralReviewOpening' in state && typeof state.corralReviewOpening === 'string'
      ? reviewedRun(search)
      : undefined;
  const matches = (opening?: ReviewOpening) =>
    opening &&
    opening.sessionId === sessionId &&
    'evidence' in opening &&
    opening.evidence &&
    opening.runId === recorded
      ? opening
      : undefined;
  const known = matches(current) ?? matches(heldReview(state, sessionId));
  const runId = known ? undefined : recorded;
  const source = useMemo(() => {
    if (!runId || !api) return null;
    return observeReading(async () => {
      const run = await api.runResultBundle?.(sessionId, runId, { scope: 'run' });
      const opening = recordedBriefOpening(run, projectId, sessionId, runId);
      return opening === 'run' ? null : opening;
    });
  }, [api, projectId, sessionId, runId]);
  const read = source?.read ?? empty;
  const restored = useSyncExternalStore(source?.subscribe ?? idle, read, read);
  const opening = known ?? restored?.value ?? undefined;
  const anchor =
    'corralReviewSource' in state &&
    'corralReviewOpening' in state &&
    state.corralReviewOpening === recorded
      ? (state.corralReviewSource as Partial<ReviewSource> | null)
      : null;
  const { path, line, side } = anchor ?? {};
  const linked = useMemo(
    () =>
      opening &&
      path &&
      path === search.file &&
      line &&
      Number.isSafeInteger(line) &&
      line > 0 &&
      (side === 'base' || side === 'head')
        ? { ...opening, lineTarget: { path, line, side } }
        : opening,
    [opening, search.file, path, line, side],
  );
  if (!search.review) return undefined;
  if (recorded) return linked;
  return current && 'evidence' in current && current.evidence ? undefined : current;
}

export function recordedReviewOpening(
  run: RunResultBundle,
  { from, to, files }: Extract<RunResultBundle['changes'], { kind: 'snapshot' }>,
  notice: 'changed' | null,
): Extract<ReviewOpening, { runId: string }> {
  const review = run.source === 'pr_review' ? run.reviewComparison : null;
  return {
    sessionId: run.sessionId,
    runId: run.runId,
    notice,
    from: review?.baseTree ?? from,
    to,
    ...(review && review.baseTree !== from
      ? { pinnedPr: true }
      : { recorded: { from, to, files, unavailable: null } }),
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
  };
}

export function recordedBriefOpening(
  run: RunResultBundle | null | undefined,
  projectId: string,
  sessionId: string,
  runId: string,
): Extract<ReviewOpening, { runId: string }> | 'run' | null {
  if (
    !run ||
    run.sessionId !== sessionId ||
    run.runId !== runId ||
    !TERMINAL_RUN_STATUSES.has(run.status) ||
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
    (run.source === 'pr_review' &&
      (!run.reviewComparison?.baseTree || run.reviewComparison.headTree !== run.changes.to))
  )
    return 'run';
  return { ...recordedReviewOpening(run, run.changes, null), evidence: true };
}

export async function readAnswerBrief(
  api: Parameters<typeof prepareBriefReader>[0],
  answer: RunResultBundle,
  locale: 'ko' | 'en',
) {
  const { changes, target, sessionId } = answer;
  if (
    !api.proofBrief ||
    answer.source !== 'worktree' ||
    answer.status !== 'succeeded' ||
    answer.ownerUnconfirmed ||
    !target ||
    !('copyGeneration' in target) ||
    target.sessionId !== sessionId ||
    changes.kind !== 'snapshot' ||
    !changes.from ||
    !changes.to
  )
    return;
  const request = api.proofBrief(sessionId, locale, { readOnly: true, includeDetails: true });
  const brief = await request.catch(() => null);
  const details = brief?.details;
  const comparison = details?.presentation;
  if (
    !brief ||
    brief.sessionId !== sessionId ||
    brief.reviewComparison ||
    !details?.target ||
    canonicalJson(details.target) !== canonicalJson(target) ||
    !details.files ||
    brief.baseTree !== changes.from ||
    brief.headTree !== changes.to ||
    !comparison?.run?.matches ||
    comparison.run.runId !== answer.runId ||
    comparison.run.status !== answer.status ||
    comparison.provisional ||
    comparison.ownerUnconfirmed ||
    comparison.combined
  )
    return;
  return prepareBriefReader(api, sessionId, locale, request);
}

export async function reviewFromAnswer(
  api: Pick<WorkspacesApi, 'changes' | 'worktree' | 'runResultBundle'>,
  answer: RunResultBundle,
  selected?: { criterion?: CriterionTarget; latest: boolean },
): Promise<[ReviewSearch, ReviewOpening]> {
  const { sessionId, runId, target } = answer;
  const recorded = selected && !selected.latest && !selected.criterion;
  const fallback = (notice: 'unknown' | 'replaced' | null): [ReviewSearch, ReviewOpening] => [
    recorded ? { scope: 'run', runId } : { scope: 'session' },
    { sessionId, notice, ...(selected?.criterion ? { criteriaUnavailable: true } : {}) },
  ];
  if (!target || target.sessionId !== sessionId || !('copyGeneration' in target))
    return fallback('unknown');
  try {
    if (recorded) {
      const run = await api.runResultBundle?.(sessionId, runId, { scope: 'run' });
      const opening = recordedBriefOpening(run, target.projectId, sessionId, runId);
      if (
        !run ||
        !opening ||
        opening === 'run' ||
        run.source !== answer.source ||
        canonicalJson(run.target) !== canonicalJson(target) ||
        (run.source === 'pr_review' &&
          canonicalJson(run.reviewComparison) !== canonicalJson(answer.reviewComparison)) ||
        answer.changes.kind !== 'snapshot' ||
        run.changes.kind !== 'snapshot' ||
        answer.changes.from !== run.changes.from ||
        answer.changes.to !== run.changes.to
      )
        return fallback('unknown');
      return [{ scope: 'run', runId }, opening];
    }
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
      (run.source === 'pr_review' &&
        (!run.reviewComparison?.baseTree ||
          run.reviewComparison.headTree !== run.changes.to ||
          canonicalJson(run.reviewComparison) !== canonicalJson(answer.reviewComparison))) ||
      !run.changes.from ||
      !run.changes.to
    )
      return fallback('unknown');
    const { to, files } = run.changes;
    const from =
      run.source === 'pr_review' && run.reviewComparison
        ? run.reviewComparison.baseTree
        : run.changes.from;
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
      { scope: 'run', runId, ...(selected && !criterion ? {} : { file }) },
      {
        ...recordedReviewOpening(run, run.changes, current.to === to ? null : 'changed'),
        ...(criterion ? { criterion } : selected ? { evidence: true } : {}),
      },
    ];
  } catch {
    return fallback('unknown');
  }
}
