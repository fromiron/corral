import type { RunEvent } from '@corral/contracts';
import { emptyProjection } from '@corral/core';
import { runTrace } from '@corral/react';
import { expect, it } from 'vitest';
import { selectedTraceCall, type TraceCallKey } from './traceSelection.ts';

it('resolves the compound key against the displayed prefix rather than a stale selected object', () => {
  const projection = emptyProjection('replay');
  const event = (type: RunEvent['type'], payload: object, seq: number) =>
    ({
      eventId: `event_${seq}`,
      runSeq: seq,
      runId: 'replay',
      recordedAt: new Date(seq * 10).toISOString(),
      type,
      payload,
    }) as RunEvent;
  const startExecution = (id: string, seq: number) =>
    event(
      'execution.created',
      { executionId: id, nodeId: 'same-role', taskId: id, attemptNo: 1, iterationId: null },
      seq,
    );
  const toolEvent = (type: 'tool.started' | 'tool.finished', id: string, seq: number) =>
    event(type, { executionId: id, toolCallId: 'shared-id', error: null }, seq);
  const events = [
    startExecution('other', 1),
    startExecution('chosen', 2),
    toolEvent('tool.started', 'other', 3),
    toolEvent('tool.finished', 'other', 4),
    toolEvent('tool.started', 'chosen', 5),
    toolEvent('tool.finished', 'chosen', 6),
  ];
  const key: TraceCallKey = { executionId: 'chosen', kind: 'tool', callId: 'shared-id' };
  const prefix = (count: number) => runTrace(projection, events.slice(0, count));
  const complete = prefix(6);
  const selected = selectedTraceCall(complete, key);
  expect(selected).not.toBeNull();
  expect(selected).toBe(complete?.steps.find((step) => step.executionId === 'chosen')?.calls[0]);
  expect(selectedTraceCall(complete, { ...key, kind: 'model' })).toBeNull();
  const before = prefix(4);
  expect(selectedTraceCall(before, key)).toBeNull();
  expect(selectedTraceCall(before, { ...key, executionId: 'other' })?.callId).toBe('shared-id');
  expect(selectedTraceCall(null, key)).toBeNull();
});
