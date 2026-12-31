import { emptyProjection, type RunProjection } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { mainReceiver, resolveIntent } from './composerIntent.ts';

const send = (value: RunProjection, queue = false) =>
  resolveIntent({ running: true, waiting: true, receiver: mainReceiver(value), queue });
describe('ordinary requests and steering', () => {
  it('uses the main agent for a normal message even if an investigation started first', () => {
    const value = projection();
    value.executionOrder.reverse();
    expect(mainReceiver(value)?.id).toBe('exec_writer');
    expect(send(value)).toEqual({ intent: 'steer', delivery: 'interrupt', unavailable: false });
  });
  it('does not send to an investigator or queue another job when the main agent has ended', () => {
    const value = projection();
    value.executions.exec_writer!.status = 'succeeded';
    expect(mainReceiver(value)).toBeNull();
    expect(send(value).unavailable).toBe(true);
  });
  it('sends the next request separately only when asked', () => {
    expect(send(projection(), true)).toEqual({
      intent: 'queue',
      delivery: null,
      unavailable: false,
    });
  });
  it('starts a request while idle, waiting if another conversation is using the workspace', () => {
    const idle = { running: false, receiver: null, queue: false };
    expect(resolveIntent({ ...idle, waiting: false }).intent).toBe('next');
    expect(resolveIntent({ ...idle, waiting: true }).intent).toBe('queue');
  });
});

function projection(): RunProjection {
  const value = emptyProjection('run_live');
  value.status = 'running';
  value.executionOrder = ['exec_writer', 'exec_review', 'exec_check', 'exec_done', 'exec_second'];
  const execution = (id: string, name: string, status: string, waitingOn = null as unknown) =>
    ({
      executionId: id,
      name,
      purpose: id === 'exec_writer' ? 'main' : id === 'exec_check' ? 'review' : 'inspect',
      taskId: `task_${id}`,
      attemptNo: 1,
      status,
      activity: null,
      waitingOn,
      modelCallIds: [],
      error: null,
    }) as never;
  value.executions = {
    exec_writer: execution('exec_writer', 'Writer', 'active'),
    exec_review: execution('exec_review', 'Review', 'waiting_approval'),
    exec_check: execution('exec_check', 'check', 'active'),
    exec_done: execution('exec_done', 'Writer', 'succeeded'),
    exec_second: execution('exec_second', 'Writer', 'waiting_children'),
  };
  return value;
}

describe('targets read from the run projection', () => {
  it('sends an ordinary message to the main agent while it waits for investigations', () => {
    const value = projection();
    const main = value.executions.exec_writer;
    if (!main) throw new Error('Missing main agent');
    main.status = 'waiting_children';
    expect(send(value)).toEqual({ intent: 'steer', delivery: 'interrupt', unavailable: false });
    expect(send(value, true).intent).toBe('queue');
  });

  it('a question to the person makes its execution wait on the person', () => {
    const value = projection();
    value.executions.exec_writer = {
      ...value.executions.exec_writer,
      status: 'waiting_message',
      waitingOn: {
        kind: 'user',
        targetIds: [],
        reasonCode: 'ask_user',
        since: '2026-11-13T00:00:00Z',
        deadline: null,
        required: true,
      },
    } as never;
    expect(send(value)).toEqual({ intent: 'steer', delivery: 'next_request', unavailable: false });
  });

  it('a run that is stopping, or ended, takes no instruction', () => {
    for (const status of ['cancelling', 'succeeded', 'cancelled'] as const) {
      const value = projection();
      value.status = status;
      expect(mainReceiver(value)).toBeNull();
    }
  });

  it('an execution that is stopping takes no instruction', () => {
    const value = projection();
    value.executions.exec_writer = {
      ...value.executions.exec_writer,
      status: 'cancelling',
    } as never;
    expect(mainReceiver(value)).toBeNull();
  });

  it('an advisor takes no instruction: it is no join target (features/advisor.md)', () => {
    const value = projection();
    value.executionOrder = [...value.executionOrder, 'exec_advisor'];
    value.executions.exec_advisor = {
      ...value.executions.exec_writer,
      executionId: 'exec_advisor',
      purpose: 'advisor',
      taskId: 'task_advisor',
      status: 'waiting_message',
    } as never;
    expect(mainReceiver(value)?.id).toBe('exec_writer');
  });
});
