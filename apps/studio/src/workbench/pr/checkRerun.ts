import { ApiError } from '@corral/client';
import type { PullRequestDetail } from '@corral/contracts';
import { useState } from 'react';
import { useServices } from '../../services.tsx';
import { newId } from '../PullRequestDialog.tsx';
import { serverResult } from '../workspaceReading.ts';

type Problem = 'refused' | 'unknown' | 'changed' | 'failed';
export interface CheckRerun {
  busy: boolean;
  problem: Problem | null;
  send(detail: PullRequestDetail, runIds: string[]): Promise<void>;
}

export function rerunnableRuns(detail: PullRequestDetail) {
  if (detail.context !== 'author' || detail.pr.state !== 'open') return [];
  const pending = new Set(
    detail.currentChecks.flatMap((check) => (check.status === 'pending' ? [check.runId] : [])),
  );
  return [
    ...new Set(
      detail.currentChecks.flatMap((check) =>
        check.status === 'failed' && check.runId && !pending.has(check.runId) ? [check.runId] : [],
      ),
    ),
  ];
}

export function useCheckRerun(sessionId: string, reload: () => void) {
  const { workspaces } = useServices();
  const [restarted, setRestarted] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [unanswered, setUnanswered] = useState<{ key: string; operationId: string } | null>(null);
  const send = async (detail: PullRequestDetail, runIds: string[]) => {
    if (busy) return;
    const key = JSON.stringify([detail.headSha, runIds]);
    const operationId = unanswered?.key === key ? unanswered.operationId : newId('rerun');
    setBusy(true);
    setProblem(null);
    setUnanswered({ key, operationId });
    try {
      const { runs } = await serverResult(
        workspaces?.rerunPullRequestChecks(sessionId, {
          operationId,
          expectedRepository: detail.repository,
          number: detail.number,
          expectedHeadSha: detail.headSha,
          runIds,
        }),
      );
      setUnanswered(null);
      const requested = new Set(
        runs.flatMap((run) => (run.status === 'requested' ? [run.runId] : [])),
      );
      setRestarted((known) => {
        const jobs = detail.currentChecks.flatMap((check) =>
          check.status === 'failed' && check.jobId && check.runId && requested.has(check.runId)
            ? [check.jobId]
            : [],
        );
        return new Set([...known, ...jobs]);
      });
      if (runs.some((run) => run.status === 'unknown')) {
        setProblem('unknown');
        reload();
      } else if (runs.some((run) => run.status === 'refused')) setProblem('refused');
    } catch (error) {
      const answered = error instanceof ApiError;
      if (answered) setUnanswered(null);
      setProblem(
        !answered || error.code === 'REQUEST_OUTCOME_UNKNOWN'
          ? 'unknown'
          : error.code === 'REVISION_CONFLICT'
            ? 'changed'
            : 'failed',
      );
    } finally {
      setBusy(false);
    }
  };
  const shown = (detail: PullRequestDetail): PullRequestDetail => ({
    ...detail,
    currentChecks: detail.currentChecks.map((check) =>
      check.status === 'failed' && check.jobId && restarted.has(check.jobId)
        ? { ...check, status: 'pending' }
        : check,
    ),
  });
  return { rerun: { busy, problem, send }, shown };
}
