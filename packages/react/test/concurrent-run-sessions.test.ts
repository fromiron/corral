import type { Receipt, RunCommand } from '@corral/contracts';
import type { RuntimeTransport, TransportHandlers } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { createRunSessions } from '../../../apps/studio/src/runSessions.ts';

afterEach(() => {
  vi.useRealTimers();
});

it('run views retain independent SSE and cancel targets across navigation', async () => {
  const subscriptions = new Map<string, TransportHandlers>();
  const unsubscribed: string[] = [];
  const sendCommand = vi.fn(async (command) => ({
    commandId: command.commandId,
    runId: command.runId,
    status: 'applied',
    target: `run:${command.runId}`,
    acceptedSeq: 1,
    requestedBoundary: 'immediate',
    relatedEventIds: [],
  }));
  const transport = {
    getRunDefinition: async () => linearCorral(['writer']),
    subscribe: (id: string, _cursor: number, handlers: TransportHandlers) => {
      subscriptions.set(id, handlers);
      return () => {
        unsubscribed.push(id);
        subscriptions.delete(id);
      };
    },
    sendCommand,
  } as unknown as RuntimeTransport;
  const views = createRunSessions(transport);
  const a = views.runFor('a'),
    b = views.runFor('b');
  await a.getState().open('a');
  await b.getState().open('b');
  const releaseA = views.retainRun('a');
  const releaseASecondView = views.retainRun('a');
  const releaseB = views.retainRun('b');
  expect([...subscriptions.keys()]).toEqual(['a', 'b']);
  expect(views.runFor('a')).toBe(a);
  expect(a.getState().runId).toBe('a');
  await b
    .getState()
    .sendCommand({ type: 'cancel', payload: { scope: { kind: 'run' }, reason: 'stop selected' } });
  expect(sendCommand.mock.calls[0]?.[0].runId).toBe('b');
  expect(a.getState().receipts).toEqual({});
  expect(unsubscribed).toEqual([]);
  vi.useFakeTimers();
  releaseA();
  expect(unsubscribed).toEqual([]);
  releaseASecondView();
  await Promise.resolve();
  expect(unsubscribed).toEqual([]);
  vi.advanceTimersByTime(60_000);
  expect(unsubscribed).toEqual(['a']);
  expect(subscriptions.has('b')).toBe(true);
  releaseB();
  views.dispose();
  expect(unsubscribed.sort()).toEqual(['a', 'b']);
  const otherHost = createRunSessions(transport);
  expect(otherHost.runFor('a')).not.toBe(a);
});

it('moving the last run view in one commit preserves its stream and pending receipt', async () => {
  const unsubscribe = vi.fn();
  let finish = (_receipt: Receipt) => {};
  let command: RunCommand | undefined;
  const transport = {
    getRunDefinition: vi.fn(async () => linearCorral(['writer'])),
    subscribe: vi.fn(() => unsubscribe),
    sendCommand: vi.fn((input: RunCommand) => {
      command = input;
      return new Promise<Receipt>((resolve) => {
        finish = resolve;
      });
    }),
  } as unknown as RuntimeTransport;
  const views = createRunSessions(transport);
  const run = views.runFor('run_selected');
  const releaseOriginal = views.retainRun('run_selected');
  await run.getState().open('run_selected');
  run.setState({ artifactTexts: { artifact: 'already loaded' } });
  const sending = run
    .getState()
    .sendCommand({ type: 'cancel', payload: { scope: { kind: 'run' }, reason: 'stop selected' } });
  releaseOriginal();
  const releaseMoved = views.retainRun('run_selected');
  await views.runFor('run_selected').getState().open('run_selected');
  if (!command) throw new Error('cancel command missing');
  const receipt: Receipt = {
    commandId: command.commandId,
    runId: command.runId,
    status: 'applied',
    target: `run:${command.runId}`,
    acceptedSeq: 1,
    requestedBoundary: 'immediate',
    relatedEventIds: [],
  };
  finish(receipt);
  await sending;
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(transport.subscribe).toHaveBeenCalledTimes(1);
  expect(run.getState().artifactTexts).toEqual({ artifact: 'already loaded' });
  expect(run.getState().receipts[receipt.commandId]).toEqual(receipt);
  expect(run.getState().pendingCommandIds).toEqual([]);
  vi.useFakeTimers();
  releaseMoved();
  await Promise.resolve();
  expect(unsubscribe).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  views.dispose();
});

it('a run view that opens a moment after the last one left takes up the same stream and what was loaded; with none opening, the stream ends', async () => {
  const unsubscribe = vi.fn();
  const transport = {
    getRunDefinition: vi.fn(async () => linearCorral(['writer'])),
    subscribe: vi.fn(() => unsubscribe),
  } as unknown as RuntimeTransport;
  const views = createRunSessions(transport);
  const run = views.runFor('run_moved');
  const leave = views.retainRun('run_moved');
  await run.getState().open('run_moved');
  run.setState({ artifactTexts: { artifact: 'already loaded' } });
  vi.useFakeTimers();
  leave();
  expect(views.liveRun('run_moved')).toBeNull();
  await vi.advanceTimersByTimeAsync(300);
  const leaveNext = views.retainRun('run_moved');
  await views.runFor('run_moved').getState().open('run_moved');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(views.liveRun('run_moved')).toBe(run);
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(transport.subscribe).toHaveBeenCalledTimes(1);
  expect(run.getState().artifactTexts).toEqual({ artifact: 'already loaded' });
  leaveNext();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  views.dispose();
});
