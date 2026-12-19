import type { ExecutionView } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { taskRunSummary } from '../src/run/selectors.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

const summary = (p: ReturnType<typeof projectionWith>, id: string) =>
  taskRunSummary(
    p,
    Object.values(p.executions).filter((e) => e.taskId === id),
  );

function execution(id: string, change: Partial<ExecutionView> = {}): ExecutionView {
  return {
    executionId: id,
    purpose: 'main',
    name: 'worker',
    taskId: 'task',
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

describe('current task attempts in task status', () => {
  it('a successful retry resolves its own earlier failure', () => {
    const p = projectionWith({
      executions: {
        first: execution('first', { status: 'failed' }),
        retry: execution('retry', { attemptNo: 2 }),
      },
      executionOrder: ['first', 'retry'],
    });
    expect(summary(p, 'task')).toEqual({
      status: 'done',

      previousFailures: 1,
    });
  });

  it('does not treat cancellation as failure', () => {
    const p = projectionWith({
      executions: { cancelled: execution('cancelled', { status: 'cancelled' }) },
    });
    expect(summary(p, 'task').status).toBe('cancelled');
  });

  it.each([
    'waiting_children',
    'waiting_message',
    'waiting_approval',
    'queued',
    'ready',
    'pausing',
    'paused',
    'cancelling',
  ] as const)('preserves %s rather than claiming active work', (status) => {
    const p = projectionWith({
      executions: { e: execution('e', { status }) },
    });
    expect(summary(p, 'task').status).toBe(status);
  });
});

describe('task activity and concurrent tasks', () => {
  it.each(['model', 'tool', 'finalizing'] as const)('names actual %s activity', (activity) => {
    const p = projectionWith({
      executions: { e: execution('e', { status: 'active', activity }) },
    });
    expect(summary(p, 'task').status).toBe(activity);
  });

  it('keeps unrelated failed and waiting tasks visible beside live work', () => {
    const p = projectionWith({
      executions: {
        live: execution('live', { taskId: 'live', status: 'active', activity: 'model' }),
        failed: execution('failed', { taskId: 'failed', status: 'failed' }),
        waiting: execution('waiting', { taskId: 'waiting', status: 'waiting_message' }),
      },
    });
    expect(summary(p, 'live').status).toBe('model');
    expect(summary(p, 'failed').status).toBe('failed');
    expect(summary(p, 'waiting').status).toBe('waiting_message');
  });

  it('different waiting tasks do not claim active work', () => {
    const p = projectionWith({
      executions: {
        children: execution('children', { taskId: 'children', status: 'waiting_children' }),
        reply: execution('reply', { taskId: 'reply', status: 'waiting_message' }),
      },
    });
    expect(summary(p, 'children').status).toBe('waiting_children');
    expect(summary(p, 'reply').status).toBe('waiting_message');
  });

  it('a success in another task cannot resolve a failed task', () => {
    const p = projectionWith({
      executions: {
        a: execution('a', { status: 'failed' }),
        b: execution('b', { taskId: 'different' }),
      },
    });
    expect(summary(p, 'task')).toEqual({
      status: 'failed',

      previousFailures: 0,
    });
  });

  it('uses a task’s assigned current attempt, not array position', () => {
    const p = projectionWith({
      executions: {
        assigned: execution('assigned', { status: 'waiting_children' }),
        next: execution('next', { attemptNo: 2, status: 'queued' }),
      },
      tasks: {
        task: {
          taskId: 'task',
          purpose: 'main',
          name: 'worker',

          contract: 'text',
          status: 'in_progress',
          activeExecutionId: 'assigned',
          attemptCount: 1,
          submittedArtifactVersionIds: [],
        },
      },
    });
    expect(summary(p, 'task').status).toBe('waiting_children');
  });

  it('uses an approval only for its exact current execution and preserves cancelling', () => {
    const p = projectionWith({
      executions: { e: execution('e', { status: 'active', activity: 'tool' }) },
      approvals: {
        a: {
          approvalId: 'a',
          kind: 'user_action',
          subjectVersionIds: ['plan'],
          criteriaVersionId: null,
          status: 'pending',
          tool: {
            executionId: 'old',
            attemptNo: 1,
            toolCallId: 'tool',
            bodyRef: 'plan',
            fingerprint: '0'.repeat(64),
            deadline: '2026-10-26T00:00:00.000Z',
          },
        },
      },
    });
    expect(summary(p, 'task').status).toBe('tool');
    const approval = p.approvals.a?.tool;
    const current = p.executions.e;
    if (!approval || !current) throw new Error('missing fixture');
    approval.executionId = 'e';
    expect(summary(p, 'task').status).toBe('waiting_approval');
    current.status = 'cancelling';
    expect(summary(p, 'task').status).toBe('cancelling');
  });
});
