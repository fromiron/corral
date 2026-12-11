import type { ExecutionStatus, RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { contextByAgent, runTrace } from '../src/run/trace.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
let seq = 0;
const record = (type: string, payload: Record<string, unknown>, ms: number) =>
  ({
    eventId: `evt_${++seq}`,
    runId: 'run_trace',
    runSeq: seq,
    recordedAt: new Date(T0 + ms).toISOString(),
    type,
    payload,
  }) as unknown as RunEvent;

const created = (executionId: string, nodeId: string, ms: number) =>
  record(
    'execution.created',
    { executionId, nodeId, taskId: `task_${executionId}`, attemptNo: 1, iterationId: null },
    ms,
  );
const changed = (executionId: string, to: ExecutionStatus, ms: number) =>
  record('execution.state_changed', { executionId, to, activity: null }, ms);
const settled = (executionId: string, outcome: ExecutionStatus, ms: number) =>
  record('execution.settled', { executionId, outcome }, ms);
const tool = (executionId: string, toolCallId: string, from: number, to: number | null) => [
  record('tool.started', { executionId, toolCallId }, from),
  ...(to === null ? [] : [record('tool.finished', { executionId, toolCallId }, to)]),
];
const model = (executionId: string, modelCallId: string, from: number, to: number) => [
  record(
    'effect.admitted',
    { effectId: `eff_${modelCallId}`, kind: 'model_request', scope: executionId, modelCallId },
    from,
  ),
  record('effect.dispatch_observed', { effectId: `eff_${modelCallId}` }, from),
  record('model.finished', { executionId, modelCallId }, to),
];

type Projection = Parameters<typeof runTrace>[0] & Parameters<typeof contextByAgent>[0];
const projection = (over: Partial<Record<keyof Projection, unknown>>): Projection =>
  ({
    executions: {},
    executionOrder: [],
    tasks: {},
    toolCalls: {},
    effects: {},
    modelCalls: {},
    modelProfiles: {},
    ...over,
  }) as unknown as Projection;
const execution = (
  executionId: string,
  nodeId: string,
  parentExecutionId: string | null,
  error: string | null = null,
) =>
  ({
    executionId,
    nodeId,
    taskId: `task_${executionId}`,
    parentExecutionId,
    error,
    modelProfile: 'model-a',
  }) as unknown as RunProjection['executions'][string];

describe('runTrace', () => {
  const events = [
    record('run.started', {}, 0),
    created('lead', 'assistant', 0),
    changed('lead', 'active', 100),
    ...model('lead', 'call_plan', 100, 900),
    changed('lead', 'waiting_children', 1000),
    created('late', 'helper', 1000),
    created('early', 'helper', 1000),
    changed('early', 'active', 1000),
    ...tool('early', 'tool_read', 1100, 1400),
    ...tool('early', 'tool_bash', 1500, 2500),
    ...tool('early', 'tool_open', 2600, null),
    settled('early', 'failed', 3000),
    changed('late', 'active', 1200),
    settled('late', 'succeeded', 3500),
    changed('lead', 'active', 3500),
    ...model('lead', 'call_write', 3600, 5000),
    settled('lead', 'succeeded', 5000),
  ];
  const state = projection({
    executions: {
      lead: execution('lead', 'assistant', null),
      late: execution('late', 'helper', 'lead'),
      early: execution('early', 'helper', 'lead', 'tool failed'),
    },
    tasks: { task_early: { label: 'Sources for part 1' }, task_late: {} },
    toolCalls: {
      tool_read: { toolCallId: 'tool_read', executionId: 'early', name: 'read', phase: 'finished' },
      tool_bash: { toolCallId: 'tool_bash', executionId: 'early', name: 'bash', phase: 'failed' },
      tool_open: { toolCallId: 'tool_open', executionId: 'early', name: 'bash', phase: 'running' },
    },
  });

  it('lists executions under the one that delegated them, in the order they were created', () => {
    const trace = runTrace(state, events);
    expect(trace?.steps.map((step) => [step.executionId, step.depth])).toEqual([
      ['lead', 0],
      ['late', 1],
      ['early', 1],
    ]);
    expect(trace).toMatchObject({ originMs: T0, endMs: 5000 });
  });

  it('gives each step its observed stretch, its task name and its recorded failure', () => {
    const [lead, late, early] = runTrace(state, events)?.steps ?? [];
    expect(lead).toMatchObject({ startMs: 0, endMs: 5000, status: 'succeeded', finished: true });
    expect(late).toMatchObject({ startMs: 1000, endMs: 3500, label: null, error: null });
    expect(early).toMatchObject({
      startMs: 1000,
      endMs: 3000,
      status: 'failed',
      label: 'Sources for part 1',
      error: 'tool failed',
    });
  });

  it('leaves the wait on delegated executions out of the step’s spans', () => {
    const [lead] = runTrace(state, events)?.steps ?? [];
    expect(lead?.spans).toEqual([
      { startMs: 0, endMs: 1000 },
      { startMs: 3500, endMs: 5000 },
    ]);
  });

  it('draws only calls whose start and end were both recorded, naming tools and marking failures', () => {
    const [lead, , early] = runTrace(state, events)?.steps ?? [];
    expect(lead?.calls.map((call) => [call.kind, call.name, call.startMs, call.endMs])).toEqual([
      ['model', null, 100, 900],
      ['model', null, 3600, 5000],
    ]);
    expect(
      early?.calls.map((call) => [call.callId, call.name, call.durationMs, call.failed]),
    ).toEqual([
      ['tool_read', 'read', 300, false],
      ['tool_bash', 'bash', 1000, true],
    ]);
    expect(early?.failedCalls).toBe(1);
  });

  it('points each call at the record that ended it', () => {
    const [, , early] = runTrace(state, events)?.steps ?? [];
    const finished = events.find(
      (event) => event.type === 'tool.finished' && event.payload.toolCallId === 'tool_bash',
    );
    expect(early?.calls[1]?.eventId).toBe(finished?.eventId);
  });

  it('does not count a tool call cancelled with its run as a failure', () => {
    const cancelled = projection({
      ...state,
      toolCalls: {
        ...state.toolCalls,
        tool_bash: {
          toolCallId: 'tool_bash',
          executionId: 'early',
          name: 'bash',
          phase: 'failed',
          effectId: 'eff_bash',
        },
      },
      effects: { eff_bash: { outcome: 'cancelled' } },
    });
    expect(runTrace(cancelled, events)?.steps[2]?.failedCalls).toBe(0);
  });

  it('keeps an unfinished step open at the last record', () => {
    const live = runTrace(state, events.slice(0, 12));
    expect(live?.steps.find((step) => step.executionId === 'early')).toMatchObject({
      finished: false,
      endMs: live?.endMs,
    });
  });

  it('has nothing to show before the first record', () => {
    expect(runTrace(projection({}), [])).toBeNull();
  });
});

describe('contextByAgent', () => {
  const requested = (modelCallId: string, payload: Record<string, unknown>) =>
    record('model.request_recorded', { modelCallId, ...payload }, 0);
  const state = projection({
    executionOrder: ['lead', 'early', 'quiet'],
    executions: {
      lead: execution('lead', 'assistant', null),
      early: execution('early', 'helper', 'lead'),
      quiet: { ...execution('quiet', 'reviewer', 'lead'), modelProfile: 'model-b' },
    },
    modelCalls: {
      call_1: { modelCallId: 'call_1', executionId: 'lead', profile: 'model-a' },
      call_2: { modelCallId: 'call_2', executionId: 'lead', profile: 'model-a' },
      call_3: { modelCallId: 'call_3', executionId: 'early', profile: 'model-b' },
    },
    modelProfiles: { 'model-a': { contextWindow: 200_000 }, 'model-b': {} },
  });

  it('reads each agent’s last recorded request, a measured size before the estimate', () => {
    const events = [
      requested('call_1', { contextEstimate: { tokens: 1_000 } }),
      requested('call_3', { contextEstimate: { tokens: 700 } }),
      requested('call_2', {
        contextEstimate: { tokens: 4_000 },
        contextUsage: { completeness: 'complete', usedTokens: 5_000 },
      }),
    ];
    expect(contextByAgent(state, events)).toEqual([
      { nodeId: 'assistant', tokens: 5_000, measured: true, window: 200_000 },
      { nodeId: 'helper', tokens: 700, measured: false, window: null },
      { nodeId: 'reviewer', tokens: null, measured: false, window: null },
    ]);
  });

  it('falls back to the estimate when the measurement is partial', () => {
    const events = [
      requested('call_1', {
        contextEstimate: { tokens: 1_000 },
        contextUsage: { completeness: 'partial', usedTokens: 10 },
      }),
    ];
    expect(contextByAgent(state, events)[0]).toMatchObject({ tokens: 1_000, measured: false });
  });

  it('never turns a missing size into zero', () => {
    const events = [requested('call_1', {})];
    expect(contextByAgent(state, events)[0]).toMatchObject({ tokens: null });
  });
});
