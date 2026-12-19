import type { ExecutionView, QuestionView, RunProjection, TaskView } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { runDelegations } from '../src/run/delegations.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

function execution(
  executionId: string,
  nodeId: string,
  change: Partial<ExecutionView> = {},
): ExecutionView {
  return {
    executionId,
    name: nodeId,
    purpose: change.parentExecutionId ? 'inspect' : 'main',
    taskId: `task_${executionId}`,
    attemptNo: 1,
    parentExecutionId: null,
    previousExecutionId: null,
    depth: 0,

    modelProfile: 'model-a',
    configRevision: 0,
    criteriaVersionId: null,
    status: 'succeeded',
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: null,
    ...change,
  };
}

function task(taskId: string, nodeId: string, change: Partial<TaskView> = {}): TaskView {
  return {
    taskId,
    name: nodeId,
    purpose: 'inspect',
    contract: 'notes',
    status: 'in_progress',
    activeExecutionId: null,
    attemptCount: 1,
    submittedArtifactVersionIds: [],
    ...change,
  };
}

function question(change: Partial<QuestionView>): QuestionView {
  return {
    questionId: 'q',
    taskId: 'task_q',
    senderExecutionId: 'lead',
    targetExecutionId: 'reply',
    body: 'Question',
    artifactRefs: [],
    deadline: '2026-10-15T00:01:00.000Z',
    status: 'open',
    answer: null,
    ...change,
  };
}

function projection(
  executions: ExecutionView[],
  change: Partial<RunProjection> = {},
): RunProjection {
  return projectionWith({
    executions: Object.fromEntries(executions.map((value) => [value.executionId, value])),
    executionOrder: executions.map((value) => value.executionId),
    ...change,
  });
}

describe('runDelegations', () => {
  it('lists each delegated task once, in the order it was given, at its current attempt', () => {
    const p = projection(
      [
        execution('lead', 'research', { status: 'active' }),
        execution('a1', 'helper', {
          taskId: 'task_a',
          parentExecutionId: 'lead',
          status: 'failed',
        }),
        execution('b1', 'helper', {
          taskId: 'task_b',
          parentExecutionId: 'lead',
          status: 'active',
        }),
        execution('a2', 'helper', {
          taskId: 'task_a',
          attemptNo: 2,
          parentExecutionId: 'lead',
          previousExecutionId: 'a1',
          status: 'active',
        }),
      ],
      {
        tasks: {
          task_a: task('task_a', 'helper', { label: 'Part one', activeExecutionId: 'a2' }),
          task_b: task('task_b', 'helper', { label: 'Part two', activeExecutionId: 'b1' }),
        },
      },
    );
    expect(runDelegations(p)).toEqual([
      {
        taskId: 'task_a',
        executionId: 'a2',
        giverExecutionId: 'lead',
        giverPurpose: 'main',
        purpose: 'inspect',
        label: 'Part one',
      },
      {
        taskId: 'task_b',
        executionId: 'b1',
        giverExecutionId: 'lead',
        giverPurpose: 'main',
        purpose: 'inspect',
        label: 'Part two',
      },
    ]);
  });

  it('counts neither a retry of the lead, a reply, nor an advisor', () => {
    const p = projection(
      [
        execution('lead_old', 'research', { taskId: 'task_lead', status: 'failed' }),
        execution('lead', 'research', {
          taskId: 'task_lead',
          attemptNo: 2,
          previousExecutionId: 'lead_old',
          status: 'active',
        }),
        execution('reply', 'respond', {
          taskId: 'task_q',
          purpose: 'reply',
          parentExecutionId: 'lead',
        }),
        execution('watch', 'write', { parentExecutionId: 'lead', purpose: 'advisor' }),
      ],
      { questions: { q: question({ taskId: 'task_q' }) } },
    );
    expect(runDelegations(p)).toEqual([]);
  });

  it('keeps a delegation whose child asked its parent, and one without a recorded label', () => {
    const p = projection(
      [
        execution('lead', 'research', { status: 'active' }),
        execution('child', 'helper', { parentExecutionId: 'lead', status: 'active' }),
        execution('grandchild', 'write', { parentExecutionId: 'child', status: 'active' }),
      ],
      {
        questions: {
          q: question({
            delivery: 'parent',
            senderExecutionId: 'child',

            targetExecutionId: 'lead',
            taskId: 'task_lead',
          }),
        },
      },
    );
    expect(runDelegations(p)).toEqual([
      {
        taskId: 'task_child',
        executionId: 'child',
        giverExecutionId: 'lead',
        giverPurpose: 'main',
        purpose: 'inspect',
        label: null,
      },
      {
        taskId: 'task_grandchild',
        executionId: 'grandchild',
        giverExecutionId: 'child',
        giverPurpose: 'inspect',
        purpose: 'inspect',
        label: null,
      },
    ]);
  });

  it('has none without a projection', () => {
    expect(runDelegations(null)).toEqual([]);
  });
});
