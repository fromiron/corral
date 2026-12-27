import type { WorkspacesApi } from '@corral/client';
import { canonicalJson, type RunResultBundle } from '@corral/contracts';
import type { ReviewSearch } from './panels/routes.ts';

export type ReviewOpening =
  | { sessionId: string; notice: 'earlier' | 'replaced' | 'unknown' | null }
  | (Pick<RunResultBundle, 'sessionId' | 'runId' | 'checks' | 'checkQueue'> & {
      notice: 'changed';
      from: string;
      to: string;
    });

export async function reviewFromAnswer(
  api: Pick<WorkspacesApi, 'changes' | 'worktree' | 'runResultBundle'>,
  answer: RunResultBundle,
): Promise<[ReviewSearch, ReviewOpening]> {
  const { sessionId, runId, target } = answer;
  const fallback = (notice: 'unknown' | 'replaced'): [ReviewSearch, ReviewOpening] => [
    { scope: 'session' },
    { sessionId, notice },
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
    if (current.to === to)
      return [
        { scope: 'session', file },
        { sessionId, notice: current.from === from ? null : 'earlier' },
      ];
    return [
      { scope: 'run', runId, file },
      {
        sessionId,
        runId,
        notice: 'changed',
        from,
        to,
        checks: run.checks,
        checkQueue: run.checkQueue,
      },
    ];
  } catch {
    return fallback('unknown');
  }
}
