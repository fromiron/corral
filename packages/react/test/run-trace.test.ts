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

const created = (executionId: string, purpose: string, ms: number) =>
  record(
    'execution.created',
    { executionId, purpose, taskId: `task_${executionId}`, attemptNo: 1 },
    ms,
  );
const changed = (executionId: string, to: ExecutionStatus, ms: number) =>
  record('execution.state_changed', { executionId, to, activity: null }, ms);
const settled = (executionId: string, outcome: ExecutionStatus, ms: number) =>
  record('execution.settled', { executionId, outcome }, ms);
const tool = (executionId: string, toolCallId: string, from: number, to: number | null) => [
  record('tool.started', { executionId, toolCallId, effectId: `eff_${toolCallId}` }, from),
  ...(to === null
    ? []
    : [
        record(
          'tool.finished',
          { executionId, toolCallId, error: toolCallId === 'tool_bash' ? 'tool_failed' : null },
          to,
        ),
      ]),
];
const model = (executionId: string, modelCallId: string, from: number, to: number) => [
  record(
    'effect.admitted',
    { effectId: `eff_${modelCallId}`, kind: 'model_request', scope: executionId, modelCallId },
    from,
  ),
  record('effect.dispatch_observed', { effectId: `eff_${modelCallId}` }, from),
  record('model.finished', { executionId, modelCallId, responseRef: 'answer' }, to),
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
  purpose: string,
  parentExecutionId: string | null,
  error: string | null = null,
) =>
  ({
    executionId,
    purpose,
    taskId: `task_${executionId}`,
    parentExecutionId,
    error,
    modelProfile: 'model-a',
  }) as unknown as RunProjection['executions'][string];

describe('runTrace', () => {
  const events = [
    record('run.started', {}, 0),
    created('lead', 'main', 0),
    changed('lead', 'active', 100),
    ...model('lead', 'call_plan', 100, 900),
    changed('lead', 'waiting_children', 1000),
    created('late', 'inspect', 1000),
    created('early', 'inspect', 1000),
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
      lead: execution('lead', 'main', null),
      late: execution('late', 'inspect', 'lead'),
      early: execution('early', 'inspect', 'lead', 'tool failed'),
    },
    tasks: { task_early: { label: 'Sources for part 1' }, task_late: {} },
    toolCalls: {
      tool_read: { toolCallId: 'tool_read', executionId: 'early', name: 'read', phase: 'finished' },
      tool_bash: { toolCallId: 'tool_bash', executionId: 'early', name: 'bash', phase: 'failed' },
      tool_open: { toolCallId: 'tool_open', executionId: 'early', name: 'bash', phase: 'running' },
    },
  });

  it('retains a failed tool call and its event when the clock moves backwards', () => {
    const failed = tool('early', 'tool_bash', 30, 25);
    const trace = runTrace(state, [
      created('early', 'inspect', 0),
      changed('early', 'active', 1),
      ...failed,
      settled('early', 'failed', 50),
    ]);
    expect(trace?.steps[0]?.calls).toMatchObject([
      { callId: 'tool_bash', status: 'failed', startMs: 30, endMs: 30, durationMs: null },
    ]);
    expect(trace?.failures).toMatchObject({ count: 1, first: { eventId: failed[1]?.eventId } });
  });

  it('distinguishes two investigations even when their execution purposes match', () => {
    const projected = projection({
      executionOrder: ['first', 'second'],
      executions: {
        first: { executionId: 'first', purpose: 'inspect', modelProfile: 'one' },
        second: { executionId: 'second', purpose: 'inspect', modelProfile: 'two' },
      },
    });
    expect(contextByAgent(projected, [])).toMatchObject([
      { executionId: 'first', purpose: 'inspect' },
      { executionId: 'second', purpose: 'inspect' },
    ]);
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

  it('draws observed calls, marking a final duration only when both call boundaries exist', () => {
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
      ['tool_open', 'bash', null, false],
    ]);
    expect(early?.failedCalls).toBe(1);
  });

  it('labels repeated tools by observed order, keeping driver reports distinct from matching names', () => {
    const ids = ['one', 'native', 'two'];
    const p = projection({
      executions: { lead: execution('lead', 'main', null) },
      toolCalls: Object.fromEntries(
        ids.map((id) => [id, { executionId: 'lead', name: 'external_read' }]),
      ),
    });
    const log = [
      record('run.started', {}, 0),
      created('lead', 'main', 0),
      changed('lead', 'active', 1),
      ...ids.map((toolCallId) =>
        record(
          'tool.started',
          {
            executionId: 'lead',
            toolCallId,
            effectId: `effect_${toolCallId}`,
            management: toolCallId === 'native' ? 'unmanaged_native' : 'driver_reported',
          },
          2,
        ),
      ),
    ];
    const calls = (prefix: RunEvent[]) => runTrace(p, prefix)?.steps[0]?.calls;
    expect(calls(log.slice(0, -1))?.[0]?.occurrence).toBeUndefined();
    expect(
      calls(log)?.map(({ callId, reportedKind, occurrence }) => [callId, reportedKind, occurrence]),
    ).toEqual([
      ['one', 'read', { index: 1, total: 2 }],
      ['native', undefined, undefined],
      ['two', 'read', { index: 2, total: 2 }],
    ]);
  });

  it('points each call at the record that ended it', () => {
    const [, , early] = runTrace(state, events)?.steps ?? [];
    const finished = events.find(
      (event) => event.type === 'tool.finished' && event.payload.toolCallId === 'tool_bash',
    );
    expect(early?.calls[1]?.eventId).toBe(finished?.eventId);
  });

  it('does not count a tool call cancelled with its run as a failure', () => {
    const cancelled = [
      ...events,
      record('effect.settled', { effectId: 'eff_tool_bash', outcome: 'cancelled' }, 5000),
    ];
    const step = runTrace(state, cancelled)?.steps[2];
    expect(step?.failedCalls).toBe(0);
    expect(step?.calls[1]?.status).toBe('cancelled');
  });

  it('does not invent a start, finish, cross-execution result or model outcome', () => {
    const base = [
      created('lead', 'main', 0),
      changed('lead', 'active', 5),
      record(
        'effect.admitted',
        { effectId: 'model', scope: 'lead', kind: 'model_request', modelCallId: 'shared' },
        10,
      ),
    ];
    const dispatched = [...base, record('effect.dispatch_observed', { effectId: 'model' }, 30)];
    const started = [...dispatched, ...tool('lead', 'shared', 40, null)];
    const calls = (log: RunEvent[]) => runTrace(state, log)?.steps[0]?.calls;
    expect(calls(base)).toEqual([]);
    expect(calls(dispatched)?.[0]).toMatchObject({
      status: 'running',
      durationMs: null,
      startMs: 30,
      endMs: 30,
    });
    expect(
      calls([
        ...started,
        record(
          'model.finished',
          { executionId: 'other', modelCallId: 'shared', responseRef: 'wrong' },
          60,
        ),
      ])?.[0]?.status,
    ).toBe('running');
    expect(
      calls([
        ...started,
        record(
          'model.finished',
          { executionId: 'lead', modelCallId: 'shared', responseRef: null, failed: true },
          60,
        ),
        record(
          'tool.finished',
          { executionId: 'lead', toolCallId: 'shared', error: 'input_cancelled' },
          70,
        ),
      ])?.map((c) => [c.status, c.durationMs]),
    ).toEqual([
      ['failed', 30],
      ['cancelled', 30],
    ]);
    expect(
      calls([
        ...dispatched,
        record(
          'model.finished',
          { executionId: 'lead', modelCallId: 'shared', responseRef: null, interrupted: true },
          80,
        ),
      ])?.[0]?.status,
    ).toBe('interrupted');
    expect(
      calls([
        ...dispatched,
        record(
          'model.finished',
          { executionId: 'lead', modelCallId: 'shared', responseRef: null },
          80,
        ),
        record('effect.settled', { effectId: 'model', outcome: 'succeeded' }, 81),
      ])?.[0]?.status,
    ).toBe('unknown');
    expect(
      calls([
        ...dispatched,
        record('effect.settled', { effectId: 'model', outcome: 'failed' }, 70),
      ])?.[0],
    ).toMatchObject({ status: 'failed', durationMs: null });
    expect(
      calls([
        ...started,
        record(
          'tool.finished',
          { executionId: 'lead', toolCallId: 'shared', error: 'termination_unconfirmed' },
          71,
        ),
        record('effect.settled', { effectId: 'eff_shared', outcome: 'unknown' }, 72),
      ])?.find((call) => call.kind === 'tool')?.status,
    ).toBe('unknown');
    expect(calls([...dispatched, record('run.interrupted', {}, 80)])?.[0]).toMatchObject({
      status: 'unknown',
      durationMs: null,
    });
    expect(calls([...dispatched, settled('lead', 'succeeded', 80)])?.[0]).toMatchObject({
      status: 'unknown',
      durationMs: null,
    });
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
      lead: execution('lead', 'main', null),
      early: execution('early', 'inspect', 'lead'),
      quiet: { ...execution('quiet', 'review', 'lead'), modelProfile: 'model-b' },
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
      { executionId: 'lead', purpose: 'main', tokens: 5_000, measured: true, window: 200_000 },
      { executionId: 'early', purpose: 'inspect', tokens: 700, measured: false, window: null },
      { executionId: 'quiet', purpose: 'review', tokens: null, measured: false, window: null },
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
