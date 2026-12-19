import type { RunProjection } from '@corral/core';
import { currentAttempts } from './selectors.ts';

export interface RunDelegation {
  taskId: string;
  executionId: string;
  giverExecutionId: string;
  giverPurpose: string;
  purpose: string;
  label: string | null;
}

export function runDelegations(projection: RunProjection | null): RunDelegation[] {
  if (!projection) return [];
  const responders = new Set(
    Object.values(projection.questions)
      .filter((question) => question.delivery !== 'parent')
      .map((question) => question.taskId),
  );
  const executions = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const current = new Map(
    currentAttempts(projection, executions).map((execution) => [execution.taskId, execution]),
  );
  const seen = new Set<string>();
  const delegations: RunDelegation[] = [];
  for (const first of executions) {
    if (seen.has(first.taskId)) continue;
    seen.add(first.taskId);
    const execution = current.get(first.taskId) ?? first;
    const giver = execution.parentExecutionId
      ? projection.executions[execution.parentExecutionId]
      : undefined;
    if (!giver || execution.purpose !== 'inspect' || responders.has(execution.taskId)) continue;
    delegations.push({
      taskId: execution.taskId,
      executionId: execution.executionId,
      giverExecutionId: giver.executionId,
      giverPurpose: giver.purpose,
      purpose: execution.purpose,
      label: projection.tasks[execution.taskId]?.label ?? null,
    });
  }
  return delegations;
}
