import type { CoordinatorDeps, RunSummary } from '@corral/core';
import type { BackgroundChecks } from './background-checks/scheduler.ts';
import type { EvidenceRecorder } from './evidence/recorder.ts';

interface RunFollowups {
  evidence: Pick<EvidenceRecorder, 'ended'>;
  backgroundChecks: Pick<BackgroundChecks, 'runStarted' | 'runEnded'>;
  goalEnded(runId: string): void;
  queueEnded(runId: string): Promise<void> | undefined;
  findRunSummary(runId: string): Pick<RunSummary, 'sessionId' | 'status' | 'aside'> | undefined;
  cancelCaptures?(sessionId: string): Promise<void> | undefined;
  refreshWatch(sessionId: string): Promise<void> | undefined;
  nameAfterAnswer(sessionId: string, runId: string): Promise<void>;
}

function startIndependently(...tasks: (() => void | Promise<void>)[]) {
  void Promise.allSettled(tasks.map(async (start) => start()));
}

export function createRunFollowups(deps: RunFollowups) {
  const pending = new Set<string>();
  return {
    onRunStarted(runId: string) {
      pending.add(runId);
      deps.backgroundChecks.runStarted();
    },
    onRunEnded(runId: string) {
      if (!pending.delete(runId)) return;
      startIndependently(
        () => deps.evidence.ended(runId),
        () => deps.backgroundChecks.runEnded(runId),
        () => deps.goalEnded(runId),
        () => deps.queueEnded(runId),
      );
      const run = deps.findRunSummary(runId);
      if (!run?.sessionId) return;
      const { sessionId, status } = run;
      startIndependently(
        () => (status === 'cancelled' && !run.aside ? deps.cancelCaptures?.(sessionId) : undefined),
        () => deps.refreshWatch(sessionId),
        () => (status === 'succeeded' ? deps.nameAfterAnswer(sessionId, runId) : undefined),
      );
    },
  } satisfies Pick<CoordinatorDeps, 'onRunStarted' | 'onRunEnded'>;
}
