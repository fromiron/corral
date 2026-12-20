import { TERMINAL_EXECUTION_STATUSES } from '@corral/contracts';
import type { ExecutionView, RunProjection } from '@corral/core';

export type NodeRunStatus =
  | 'idle'
  | 'active'
  | 'model'
  | 'tool'
  | 'finalizing'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'queued'
  | 'ready'
  | 'waiting_children'
  | 'waiting_message'
  | 'waiting_approval'
  | 'pausing'
  | 'paused'
  | 'cancelling';

export interface NodeRunSummary {
  status: NodeRunStatus;
  previousFailures: number;
}

export function currentAttempts(
  projection: RunProjection,
  executions: ExecutionView[],
): ExecutionView[] {
  const latest = new Map<string, ExecutionView>();
  for (const execution of executions) {
    const previous = latest.get(execution.taskId);
    if (!previous || previous.attemptNo <= execution.attemptNo)
      latest.set(execution.taskId, execution);
  }
  return [...latest.values()].map((last) => {
    const id = projection.tasks[last.taskId]?.activeExecutionId;
    const active = id ? projection.executions[id] : undefined;
    return active?.taskId === last.taskId ? active : last;
  });
}

/** Current work is separate from failed attempts it already replaced. */
export function taskRunSummary(
  projection: RunProjection,
  attempts: ExecutionView[],
): NodeRunSummary {
  const candidates = currentAttempts(projection, attempts);
  const current =
    candidates.findLast((e) => !TERMINAL_EXECUTION_STATUSES.has(e.status)) ?? candidates.at(-1);
  if (!current) return { status: 'idle', previousFailures: 0 };
  const approval = Object.values(projection.approvals).some(
    (a) => a.status === 'pending' && a.tool?.executionId === current.executionId,
  );
  return {
    status:
      current.status === 'succeeded'
        ? 'done'
        : current.status === 'active'
          ? approval
            ? 'waiting_approval'
            : (current.activity ?? 'active')
          : current.status,
    previousFailures: attempts.filter(
      (e) => e.status === 'failed' && e.executionId !== current.executionId,
    ).length,
  };
}
