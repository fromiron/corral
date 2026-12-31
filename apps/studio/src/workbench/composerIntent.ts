import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection, SessionIntent } from '@corral/core';
import { awaitsPerson } from '@corral/react';

export type SendKeyRole = 'send' | 'queue';
export type Delivery = 'next_request' | 'interrupt';
export type SteeringDraft = { runId: string; executionId: string | null };

export function mainReceiver(projection: RunProjection) {
  if (TERMINAL_RUN_STATUSES.has(projection.status) || projection.status === 'cancelling')
    return null;
  for (const id of projection.executionOrder) {
    const execution = projection.executions[id];
    if (
      execution?.purpose !== 'main' ||
      TERMINAL_EXECUTION_STATUSES.has(execution.status) ||
      execution.status === 'cancelling'
    )
      continue;
    const task = projection.tasks[execution.taskId];
    if (task?.activeExecutionId && task.activeExecutionId !== id) continue;
    return {
      id,
      label: execution.name,
      interruptible:
        (execution.status === 'active' || execution.status === 'waiting_children') &&
        !awaitsPerson(execution),
    };
  }
  return null;
}

export function resolveIntent({
  running,
  waiting,
  receiver,
  queue,
}: {
  running: boolean;
  waiting: boolean;
  receiver: ReturnType<typeof mainReceiver>;
  queue: boolean;
}): { intent: SessionIntent; delivery: Delivery | null; unavailable: boolean } {
  if (queue || !running)
    return { intent: running || waiting ? 'queue' : 'next', delivery: null, unavailable: false };
  return {
    intent: 'steer',
    delivery: receiver?.interruptible ? 'interrupt' : 'next_request',
    unavailable: !receiver,
  };
}

export function executionPlace(
  projection: Pick<RunProjection, 'executions' | 'tasks' | 'executionOrder'>,
  executionId: string,
  peers: readonly string[],
): string {
  const taskOf = (id: string) => projection.tasks[projection.executions[id]?.taskId ?? '']?.label;
  const task = taskOf(executionId);
  return task && !peers.some((id) => id !== executionId && taskOf(id) === task)
    ? task
    : `#${projection.executionOrder.indexOf(executionId) + 1}`;
}

export function targetLabel(projection: RunProjection, executionId: string) {
  return projection.executions[executionId]?.name ?? executionId;
}
