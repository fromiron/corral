// @vitest-environment jsdom
import type { RunEvent } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import { runTrace } from '@corral/react';
import { runSnapshot } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { RunSummary } from './RunSummary.tsx';
import { traceWorkPieces } from './trace-geometry.ts';

const RUN = 'run_summary';
const START = Date.parse('2026-10-15T00:00:00.000Z');
let seq = 0;
/** A record read only for its time and ids. */
const record = (type: string, payload: Record<string, unknown>, ms: number) =>
  ({
    eventId: `evt_${++seq}`,
    runId: RUN,
    runSeq: seq,
    recordedAt: new Date(START + ms).toISOString(),
    type,
    payload,
  }) as unknown as RunEvent;

const created = (executionId: string, name: string, ms: number) =>
  record(
    'execution.created',
    {
      executionId,
      name,
      purpose: name === 'lead' ? 'main' : 'inspect',
      taskId: `task_${executionId}`,
      attemptNo: 1,
    },
    ms,
  );
const tool = (toolCallId: string, from: number, to: number) => [
  record(
    'tool.started',
    { executionId: 'helper', toolCallId, effectId: `eff_${toolCallId}` },
    from,
  ),
  record(
    'tool.finished',
    { executionId: 'helper', toolCallId, error: toolCallId === 'tool_bash' ? 'tool_failed' : null },
    to,
  ),
];

/** A lead whose one request reported its usage, and a helper it delegated to whose bash failed. */
const events = [
  created('lead', 'lead', 0),
  record('execution.state_changed', { executionId: 'lead', to: 'active', activity: null }, 0),
  record(
    'effect.admitted',
    { effectId: 'eff_plan', kind: 'model_request', scope: 'lead', modelCallId: 'call_plan' },
    100,
  ),
  record('effect.dispatch_observed', { effectId: 'eff_plan' }, 100),
  record(
    'model.request_recorded',
    { modelCallId: 'call_plan', contextUsage: { completeness: 'complete', usedTokens: 50_000 } },
    100,
  ),
  record(
    'model.finished',
    { executionId: 'lead', modelCallId: 'call_plan', responseRef: 'answer' },
    900,
  ),
  created('helper', 'writer', 1000),
  record('execution.state_changed', { executionId: 'helper', to: 'active', activity: null }, 1000),
  ...tool('tool_read', 1100, 1400),
  ...tool('tool_bash', 1500, 2500),
  record('execution.settled', { executionId: 'helper', outcome: 'failed' }, 3000),
  record('execution.settled', { executionId: 'lead', outcome: 'succeeded' }, 5000),
];

const execution = (
  executionId: string,
  name: string,
  status: 'succeeded' | 'failed',
  over: Record<string, unknown> = {},
) => ({
  executionId,
  name,
  purpose: name === 'lead' ? 'main' : 'inspect',
  taskId: `task_${executionId}`,
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,

  modelProfile: 'model-a',
  configRevision: 0,
  criteriaVersionId: null,
  status,
  activity: null,
  waitingOn: null,
  modelCallIds: [],
  error: null,
  ...over,
});
const modelCall = (modelCallId: string, executionId: string, usage: unknown) => ({
  modelCallId,
  executionId,
  contextSnapshotId: 'ctx',
  profile: 'model-a',
  configRevision: 0,
  directiveIds: [],
  inputArtifactVersionIds: [],
  finished: true,
  usage,
  rawUsage: null,
  certainty: usage ? 'reported' : 'unknown',
});
const toolCall = (toolCallId: string, name: string, phase: 'finished' | 'failed') => ({
  toolCallId,
  executionId: 'helper',
  name,
  status: 'requested',
  phase,
  reason: null,
});

const projection = (over: Record<string, unknown> = {}) =>
  ({
    ...emptyProjection(RUN),
    status: 'failed',
    executionOrder: ['lead', 'helper'],
    executions: {
      lead: execution('lead', 'lead', 'succeeded'),
      helper: execution('helper', 'writer', 'failed', {
        parentExecutionId: 'lead',
        depth: 1,
        modelProfile: 'model-b',
        error: 'bash exited with 1',
      }),
    },
    tasks: { task_helper: { label: 'Draft the notes' } },
    toolCalls: {
      tool_read: toolCall('tool_read', 'read', 'finished'),
      tool_bash: toolCall('tool_bash', 'bash', 'failed'),
    },
    modelCalls: {
      call_plan: modelCall('call_plan', 'lead', {
        inputTokens: 1000,
        cachedInputTokens: 400,
        outputTokens: 200,
      }),
      call_quiet: modelCall('call_quiet', 'helper', null),
    },
    modelProfiles: { 'model-a': { contextWindow: 200_000 } },
    ...over,
  }) as unknown as RunProjection;

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());
const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
});

function show(
  over: {
    compact?: boolean;
    waterfall?: boolean;
    modelObservation?: 'observed' | 'unobserved';
    replayAt?: number;
    projection?: RunProjection;
    events?: RunEvent[];
    stateShown?: boolean;
  } = {},
) {
  const onSelectExecution = vi.fn();
  const onSelectCall = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (current = over.projection ?? projection()) =>
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunSummary
            trace={runTrace(current, over.events ?? events)}
            projection={current}
            events={over.events ?? events}
            snapshot={runSnapshot()}
            compact={over.compact ?? false}
            waterfall={over.waterfall ?? false}
            modelObservation={over.modelObservation}
            stateShown={over.stateShown ?? false}
            replayAt={over.replayAt}
            onSelectExecution={onSelectExecution}
            onSelectCall={onSelectCall}
            onOpenUsage={() => {}}
          />
        </IntlProvider>,
      ),
    );
  render();
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  const step = (id: string) =>
    container.querySelector<HTMLElement>(
      `[${over.compact ? 'data-step-entry' : 'data-trace-step'}="${id}"]`,
    );
  return { container, step, onSelectExecution, onSelectCall, render };
}

it('leaves the state and the time of a run’s only step to the head that says them', () => {
  const alone = projection({
    status: 'succeeded',
    startedAt: new Date(START).toISOString(),
    endedAt: new Date(START + 5000).toISOString(),
    executionOrder: ['lead'],
    executions: { lead: execution('lead', 'lead', 'succeeded') },
  });
  const own = events.filter((event) => !JSON.stringify(event.payload).includes('helper'));
  const done = messages.Presence.state.succeeded;
  const row = (container: HTMLElement) => container.querySelector('[data-step-entry="lead"]');

  const headed = show({ projection: alone, events: own, stateShown: true });
  expect(headed.container.textContent).not.toContain(done);
  expect(row(headed.container)?.textContent).not.toContain('5.0');

  const unheaded = show({ projection: alone, events: own });
  expect(row(unheaded.container)?.textContent).toContain(done);
  expect(row(unheaded.container)?.textContent).toContain('5.0');

  const several = show({ stateShown: true });
  expect(row(several.container)?.textContent).toContain(done);
});

it('labels simulated steps by the recorded run and keeps identical live model names intact', () => {
  const mock = projection({
    mode: 'mock',
    status: 'running',
    modelProfiles: {
      'model-a': { profile: 'model-a', provider: null, modelId: null, auth: 'mock' },
      'model-b': { profile: 'model-b', provider: null, modelId: null, auth: 'mock' },
    },
  });
  const { container, render } = show({ projection: mock });
  const step = (id: string) => container.querySelector(`[data-step-entry="${id}"]`);
  expect(step('lead')?.textContent).toContain('Simulation A');
  expect(step('helper')?.textContent).toContain('Simulation B');
  expect(step('lead')?.querySelector('[title="model-a"]')).toBeNull();
  render(
    projection({
      mode: 'live',
      modelProfiles: {
        'model-a': { profile: 'model-a', provider: 'local', modelId: 'model-a', auth: 'api_key' },
      },
    }),
  );
  expect(step('lead')?.textContent).toContain('model-a');
  expect(step('helper')?.textContent).toContain('model-b');
  expect(step('lead')?.textContent).not.toContain('Simulation');
});

it('lists each execution under the one that delegated it, a failed one with its recorded reason', () => {
  const { container, step, onSelectExecution } = show({ waterfall: true });
  expect(
    [...container.querySelectorAll('[data-trace-step]')].map((row) =>
      row.getAttribute('data-trace-step'),
    ),
  ).toEqual(['lead', 'helper']);
  expect(step('helper')?.textContent).toContain('Draft the notes');
  expect(step('helper')?.textContent).toContain('bash exited with 1');
  expect(step('lead')?.textContent).not.toContain('bash exited with 1');
  act(() => step('lead')?.querySelector<HTMLElement>('button[aria-pressed]')?.click());
  expect(onSelectExecution).toHaveBeenCalledWith('lead');
});

it('opens a step with a failed call from the start, and a chosen call is not an execution choice', () => {
  const { container, onSelectExecution, onSelectCall } = show();
  const step = (id: string) => container.querySelector<HTMLElement>(`[data-step-entry="${id}"]`);
  expect(step('helper')?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe(
    'true',
  );
  expect(step('lead')?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(
    [...(step('helper')?.querySelectorAll('[data-trace-call]') ?? [])].map((row) =>
      row.getAttribute('data-trace-call'),
    ),
  ).toEqual(['tool_read', 'tool_bash']);
  expect(step('lead')?.querySelector('[data-trace-call]')).toBeNull();
  act(() =>
    step('helper')?.querySelector<HTMLElement>('[data-trace-call="tool_bash"] button')?.click(),
  );
  expect(onSelectCall).toHaveBeenCalledWith(
    expect.objectContaining({ callId: 'tool_bash', name: 'bash', failed: true, durationMs: 1000 }),
  );
  expect(onSelectExecution).not.toHaveBeenCalled();
});

it.each([true, false])(
  'opens the earliest recorded failure, independent of task order (compact: %s)',
  (compact) => {
    const failures = {
      parent: { ...toolCall('parent', 'read', 'failed'), executionId: 'lead' },
      child: toolCall('child', 'read', 'failed'),
    };
    const history = [
      created('lead', 'lead', 0),
      record('tool.started', { executionId: 'lead', toolCallId: 'parent' }, 100),
      created('helper', 'writer', 200),
      record('tool.started', { executionId: 'helper', toolCallId: 'child' }, 300),
      record(
        'tool.finished',
        { executionId: 'helper', toolCallId: 'child', error: 'tool_failed' },
        400,
      ),
      record(
        'tool.finished',
        { executionId: 'lead', toolCallId: 'parent', error: 'tool_failed' },
        400,
      ),
    ];
    const { container, onSelectCall, onSelectExecution } = show({
      compact,
      projection: projection({ status: 'succeeded', toolCalls: failures }),
      events: history,
    });
    const summary = container.querySelector('[data-trace-failures]');
    expect(summary?.textContent).toContain(
      compact ? '2 unresolved tool failures' : 'Completed · 2 unresolved tool failures',
    );
    act(() => summary?.querySelector('button')?.click());
    expect(onSelectCall).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'child',
        executionId: 'helper',
        eventId: history[4]?.eventId,
      }),
    );
    expect(onSelectExecution).not.toHaveBeenCalled();
  },
);

it('does not advertise a failure before it finishes or when its effect was cancelled', () => {
  const beforeFailure = events.slice(
    0,
    events.findIndex(
      (event) => event.type === 'tool.finished' && event.payload.toolCallId === 'tool_bash',
    ),
  );
  expect(
    show({ events: beforeFailure }).container.querySelector('[data-trace-failures]'),
  ).toBeNull();
  expect(
    show({
      events: [
        ...events,
        record('effect.settled', { effectId: 'eff_tool_bash', outcome: 'cancelled' }, 5000),
      ],
      projection: projection({
        toolCalls: {
          tool_bash: { ...toolCall('tool_bash', 'bash', 'failed'), effectId: 'eff_bash' },
        },
        effects: { eff_bash: { outcome: 'cancelled' } },
      }),
    }).container.querySelector('[data-trace-failures]'),
  ).toBeNull();
});

it('beside the conversation gives each agent one row and leaves the token figures to the trace', () => {
  const { container, step } = show({ compact: true });
  expect(container.querySelectorAll('[data-step-entry]')).toHaveLength(2);
  expect(step('lead')?.querySelector('[data-trace-call]')).toBeNull();
  expect(step('helper')?.querySelectorAll('[data-trace-call]')).toHaveLength(2);
  expect(container.querySelector('[data-testid="trace-steps"]')).toBeNull();
  expect(container.querySelector('[data-testid="trace-context"]')).toBeNull();
  expect(container.querySelector('[data-testid="trace-usage"]')).toBeNull();
});

it('describes a failed agent’s row by its recorded reason and selects that execution', () => {
  const { step, onSelectExecution, onSelectCall } = show({ compact: true });
  const button = step('helper')?.querySelector('button');
  expect(button?.textContent).toContain('Draft the notes');
  expect(button?.textContent).toContain('2.0s');
  expect(document.getElementById(button?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'bash exited with 1',
  );
  act(() => {
    button?.click();
    step('lead')?.querySelector<HTMLElement>('button')?.click();
  });
  expect(onSelectExecution.mock.calls).toEqual([['helper'], ['lead']]);
  expect(onSelectCall).not.toHaveBeenCalled();
});

it('shows closed waits and repeated waits for the same work, leaving an open wait out', () => {
  const request = (toolCallId: string, taskIds: string[], from: number) => [
    record(
      'tool.requested',
      { executionId: 'helper', toolCallId, name: 'await_tasks', validatedArgs: { taskIds } },
      from,
    ),
    ...tool(toolCallId, from + 1, from + 5),
  ];
  const waiting = (to: string, ms: number) =>
    record('execution.state_changed', { executionId: 'helper', to, activity: null }, ms);
  const history = [
    created('helper', 'writer', 0),
    waiting('active', 0),
    ...request('await_a', ['task_a', 'task_b'], 30),
    ...request('await_b', ['task_b', 'task_a'], 40),
    ...request('await_c', ['task_c'], 50),
    waiting('waiting_children', 1000),
    waiting('active', 3000),
    waiting('waiting_approval', 4000),
    record('approval.requested', {}, 6500),
  ];
  const { step } = show({ waterfall: true, events: history });
  const waits = step('helper')?.querySelector('[data-trace-waits]')?.textContent;
  expect(waits).toContain('Waiting for children');
  expect(waits).toContain('2.0s');
  expect(waits).toContain('1 repeated wait request');
  expect(waits).not.toContain('Waiting for approval');
});

it('counts matching completed waits when the run withheld their arguments', () => {
  const request = (toolCallId: string, hash: string, from: number) => [
    record(
      'tool.requested',
      {
        executionId: 'helper',
        toolCallId,
        name: 'await_tasks',
        validatedArgs: { hash, bytes: 32 },
      },
      from,
    ),
    ...tool(toolCallId, from + 1, from + 5),
  ];
  const { step } = show({
    waterfall: true,
    events: [
      created('helper', 'writer', 0),
      ...request('await_a', 'a'.repeat(64), 30),
      ...request('await_b', 'b'.repeat(64), 40),
      ...request('await_c', 'a'.repeat(64), 50),
    ],
  });
  expect(step('helper')?.textContent).toContain('1 repeated wait request');
});

it('marks the exact linked attempts in the critical path and leaves independent work unmarked', () => {
  const attempt = (id: string, name: string, start: number, end: number, previous?: string) => [
    record(
      'execution.created',
      {
        executionId: id,
        name,
        purpose: name === 'lead' ? 'main' : 'inspect',
        taskId: `task_${name}`,
        attemptNo: previous ? 2 : 1,

        previousExecutionId: previous ?? null,
        parentExecutionId: null,
      },
      start,
    ),
    record('execution.state_changed', { executionId: id, to: 'active', activity: null }, start),
    record('execution.settled', { executionId: id, outcome: 'succeeded' }, end),
  ];
  const history = [
    ...attempt('lead', 'lead', 0, 2000),
    ...attempt('lead_again', 'lead', 2400, 4400, 'lead'),
    ...attempt('helper', 'writer', 4500, 12_000),
  ].map((event, index) => ({ ...event, runSeq: index + 1 }));
  const { container, step } = show({ waterfall: true, events: history });
  expect(container.querySelector('[data-trace-critical-path]')?.textContent).toContain('4.0s');
  expect(step('lead')?.textContent).toContain('On critical path');
  expect(step('lead_again')?.textContent).toContain('On critical path');
  expect(step('helper')?.textContent).not.toContain('On critical path');
});

it('draws a context share only for a recorded size with a known window', () => {
  const { container } = show();
  const lead = container.querySelector('[data-trace-context="lead"]');
  expect(lead?.textContent).toContain('25%');
  expect(lead?.querySelector('[data-context-share]')?.getAttribute('data-context-share')).toBe(
    '25',
  );
  const writer = container.querySelector('[data-trace-context="helper"]');
  expect(writer?.textContent).toContain(messages.RunSummary.notRecorded);
  expect(writer?.querySelector('[data-context-share]')).toBeNull();
});

it('totals reported usage and never shows an unreported call as zero', () => {
  const { container } = show();
  const part = (key: string) =>
    container.querySelector(`[data-trace-usage="${key}"] dd`)?.textContent;
  expect(part('input')).toBe('1,000');
  expect(part('cached')).toBe('400 (40%)');
  expect(part('output')).toBe('200');
  expect(container.querySelector('[data-trace-usage-agent]')).toBeNull();
});

it('says a run without steps or model requests in one title each', () => {
  const { container } = show({ events: [], projection: projection({ modelCalls: {} }) });
  expect(container.querySelector('[data-trace-step]')).toBeNull();
  expect(container.textContent).toContain(messages.RunSummary.noSteps);
  expect(container.querySelector('[data-testid="trace-usage"]')?.textContent).toBe(
    messages.RunSummary.noUsage,
  );
});

it('grows the actual active span without remounting it; pausing motion keeps the selected row usable', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(START + 1800);
    const history = events.slice(0, 6);
    const { step, container, onSelectExecution } = show({
      waterfall: true,
      events: history,
      projection: projection({ status: 'running' }),
    });
    const bar = step('lead')?.querySelector<HTMLElement>('[data-trace-active]');
    expect(bar).toBeTruthy();
    const before = bar?.style.width;
    act(() => vi.advanceTimersByTime(1000));
    expect(step('lead')?.querySelector('[data-trace-active]')).toBe(bar);
    expect(bar?.style.width).not.toBe(before);
    act(() => container.querySelector<HTMLButtonElement>('[data-trace-motion-control]')?.click());
    const frozen = bar?.style.width;
    act(() => vi.advanceTimersByTime(2500));
    expect(bar?.style.width).toBe(frozen);
    act(() => step('lead')?.querySelector<HTMLElement>('button[aria-pressed]')?.click());
    expect(onSelectExecution).toHaveBeenCalledWith('lead');
  } finally {
    vi.useRealTimers();
  }
});

it.each(['paused', 'awaiting_user', 'succeeded', 'replay'])(
  'never marks a %s timeline live',
  (status) => {
    const { container } = show({
      waterfall: true,
      events: events.slice(0, 6),
      projection: projection({ status: status === 'replay' ? 'running' : status }),
      ...(status === 'replay' ? { replayAt: START + 1100 } : {}),
    });
    expect(container.querySelector('[data-trace-now], [data-trace-active]')).toBeNull();
    expect(container.querySelector('[data-trace-span]')).not.toBeNull();
  },
);

it.each([true, false])(
  'returns only the departing motion control’s own focus at run completion: %s',
  async (onControl) => {
    const { container, step, render } = show({
      waterfall: true,
      projection: projection({ status: 'running' }),
    });
    const control = container.querySelector<HTMLButtonElement>('[data-trace-motion-control]');
    const other = step('lead')?.querySelector<HTMLButtonElement>('button[aria-pressed]');
    (onControl ? control : other)?.focus();
    expect(document.activeElement).toBe(onControl ? control : other);
    await act(async () => {
      render(projection({ status: 'succeeded' }));
    });
    expect(container.querySelector('[data-trace-motion-control]')).toBeNull();
    expect(document.activeElement).toBe(
      onControl ? container.querySelector('[data-testid="trace-steps"] h3') : other,
    );
  },
);

const stateAt = (executionId: string, to: string, ms: number) =>
  record('execution.state_changed', { executionId, to, activity: null }, ms);

it.each([false, true])(
  'opens each consultation under the caller without counting it as a task (snapshot %s)',
  (compact) => {
    const asks = ['first', 'second'].map((id) =>
      execution(id, 'Advisor', 'succeeded', {
        purpose: 'advisor',
        parentExecutionId: 'helper',
        depth: 2,
        modelProfile: 'model-c',
      }),
    );
    const p = projection();
    const board = show({
      compact,
      projection: projection({
        executionOrder: ['lead', 'helper', 'first', 'second'],
        executions: { ...p.executions, first: asks[0], second: asks[1] },
      }),
      events: [
        created('lead', 'lead', 0),
        created('helper', 'writer', 100),
        ...asks.flatMap((ask, index) => [
          record('execution.created', ask, 200 + index * 1000),
          stateAt(ask.executionId, 'active', 201 + index * 1000),
          stateAt(ask.executionId, 'succeeded', 500 + index * 1000),
        ]),
      ],
    });
    const rows = board.container.querySelectorAll('[data-step-entry]');
    expect(rows).toHaveLength(2);
    const caller = rows[1]!;
    expect(caller.textContent).toContain('Draft the notes');
    expect(caller.textContent).toContain('model-b');
    if (!compact) {
      const context = board.container.querySelector('[data-trace-context="second"]');
      expect(context?.textContent).toContain('Draft the notes');
      expect(context?.textContent).toContain('Consultation 2');
    }
    const toggle = caller.querySelector<HTMLButtonElement>(
      'button[aria-expanded][data-consultations]',
    );
    expect(toggle?.textContent).toContain('2 consultations');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    act(() => toggle?.click());
    const consults = caller.querySelectorAll<HTMLButtonElement>('button[data-consultation]');
    expect(consults).toHaveLength(2);
    expect(consults[1]?.textContent).toContain('Completed');
    act(() => consults[1]?.click());
    expect(board.onSelectExecution).toHaveBeenCalledWith('second');
  },
);

function parallelInvestigations() {
  return {
    projection: projection({
      status: 'running',
      tasks: {
        task_first: { label: 'Sources for part 1' },
        task_second: { label: 'Sources for part 2' },
      },
    }),
    events: [
      created('parent', 'lead', 0),
      stateAt('parent', 'active', 0),
      stateAt('parent', 'waiting_children', 500),
      created('first', 'writer', 600),
      stateAt('first', 'active', 600),
      created('second', 'writer', 750),
      stateAt('second', 'active', 750),
    ],
  };
}

it('clips a long call to real activity on both sides of a parent wait', () => {
  const history = [
    created('helper', 'writer', 0),
    stateAt('helper', 'active', 0),
    record('tool.started', { executionId: 'helper', toolCallId: 'wait' }, 1000),
    stateAt('helper', 'waiting_children', 1200),
    stateAt('helper', 'active', 3500),
    record('tool.finished', { executionId: 'helper', toolCallId: 'wait', error: null }, 4000),
    record('execution.settled', { executionId: 'helper', outcome: 'succeeded' }, 5000),
  ];
  const row = runTrace(projection(), history)?.steps[0];
  expect(row?.calls[0]?.durationMs).toBe(3000);
  expect(row && traceWorkPieces(row).map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [1000, 1200],
    [3500, 4000],
  ]);
});

it('counts two simultaneous investigations but not their waiting parent', () => {
  const { container } = show(parallelInvestigations());
  expect(
    show({ ...parallelInvestigations(), waterfall: true }).container.querySelector(
      '.trace-active-counter',
    )?.textContent,
  ).toBe('2 agents working');
  expect(container.querySelector('[data-step-entry="parent"]')?.textContent).toContain(
    'Waiting for children',
  );
  expect(container.querySelector('[data-step-entry="parent"]')?.textContent).not.toContain(
    'Working',
  );
});

it('keeps each distinct delegated task in a visible narrow label and selects that execution', () => {
  const { step, onSelectExecution } = show({ ...parallelInvestigations(), waterfall: true });
  for (const [id, title] of [
    ['first', 'Sources for part 1'],
    ['second', 'Sources for part 2'],
  ] as const) {
    const label = step(id)?.querySelector<HTMLButtonElement>('.trace-role-label');
    expect(label?.querySelector('.trace-mobile-task')?.textContent).toBe(title);
    act(() => label?.click());
    expect(onSelectExecution).toHaveBeenLastCalledWith(id);
  }
});

it.each(['model', 'span', 'outside'] as const)(
  'keeps focus in the right place when a new event moves earlier work off screen (%s)',
  async (target) => {
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900);
    const media = window.matchMedia;
    window.matchMedia = () =>
      ({
        matches: true,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList;
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      const history = [...events];
      const live = projection({ status: 'running' });
      const { step, render } = show({ waterfall: true, events: history, projection: live });
      const lane = step('lead')!;
      const role = lane.querySelector<HTMLButtonElement>('.trace-role-label')!;
      const call = lane.querySelector<HTMLButtonElement>('[data-call-kind="model"]')!;
      const span = lane.querySelector<HTMLButtonElement>('[data-trace-span]')!;
      const focused = target === 'model' ? call : target === 'span' ? span : outside;
      focused.focus();
      expect(document.activeElement).toBe(focused);
      history.push(created('late', 'writer', 24000));
      await act(async () => {
        render(live);
      });
      expect(call.isConnected).toBe(false);
      expect(span.isConnected).toBe(false);
      const expected = target === 'outside' ? outside : role;
      expect(document.activeElement).toBe(expected);
      await act(async () => {
        render(projection({ status: 'succeeded' }));
      });
      expect(step('lead')?.querySelector('[data-call-kind="model"]')).toBeTruthy();
      expect(document.activeElement).toBe(expected);
    } finally {
      outside.remove();
      window.matchMedia = media;
      width.mockRestore();
    }
  },
);

it('pins Now in the wide live view and can return from the full timeline to that camera', () => {
  vi.useFakeTimers();
  const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900);
  try {
    vi.setSystemTime(START + 3000);
    const { container, render } = show({ ...parallelInvestigations(), waterfall: true });
    const chart = container.querySelector('[data-trace-camera]');
    const edge = () => container.querySelector<HTMLElement>('[data-trace-now]')?.style.left;
    expect(chart?.getAttribute('data-trace-camera')).toBe('follow');
    const first = edge();
    expect(Number.parseFloat(first ?? '')).toBeCloseTo(96.5);
    act(() => vi.advanceTimersByTime(15000));
    expect(Number.parseFloat(edge() ?? '')).toBeCloseTo(Number.parseFloat(first ?? ''));
    const button = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    act(() => button(messages.RunSummary.showOverview)?.click());
    expect(chart?.getAttribute('data-trace-camera')).toBe('overview');
    act(() => button(messages.RunSummary.followLive)?.click());
    expect(chart?.getAttribute('data-trace-camera')).toBe('follow');
    render(projection({ status: 'succeeded' }));
    expect(chart?.getAttribute('data-trace-camera')).toBe('overview');
    expect(button(messages.RunSummary.showOverview)).toBeNull();
  } finally {
    width.mockRestore();
    vi.useRealTimers();
  }
});

it('keeps the ledger in Overview and the chart in Timeline, with the same call in both', () => {
  const { container, onSelectCall } = show();
  const chart = show({ waterfall: true });
  const { step } = chart;
  expect(container.querySelector('[data-trace-step]')).toBeNull();
  expect(
    chart.container.querySelector(
      '[data-step-entry], [data-testid="trace-context"], [data-testid="trace-usage"]',
    ),
  ).toBeNull();
  const lead = step('lead');
  const call = lead?.querySelector<HTMLButtonElement>('[data-call-kind="model"]');
  const opener = container.querySelector<HTMLButtonElement>(
    '[data-step-entry="lead"] [aria-expanded]',
  );
  expect(opener?.getAttribute('aria-expanded')).toBe('false');
  act(() => opener?.click());
  expect(step('lead')).toBe(lead);
  expect(lead?.querySelector('[data-call-kind="model"]')).toBe(call);
  act(() => call?.click());
  act(() =>
    container
      .querySelector<HTMLButtonElement>(
        '[data-step-entry="lead"] [data-trace-call="call_plan"] button',
      )
      ?.click(),
  );
  expect([chart.onSelectCall, onSelectCall].map((fn) => fn.mock.calls[0]?.[0]?.callId)).toEqual([
    'call_plan',
    'call_plan',
  ]);
});

it('grows a dispatched model call before another event and keeps the same prefix frozen in Replay', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(START + 1400);
    const live = {
      waterfall: true,
      events: events.slice(0, 4),
      projection: projection({ status: 'running' }),
    };
    const board = show(live);
    const call = board
      .step('lead')
      ?.querySelector<HTMLButtonElement>('[data-call-kind="model"][data-call-status="running"]');
    expect(call?.getAttribute('aria-label')).toContain('Working');
    const geometry = call?.getAttribute('style');
    act(() => vi.advanceTimersByTime(1200));
    expect(call?.getAttribute('style')).not.toBe(geometry);
    act(() => call?.click());
    expect(board.onSelectCall).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'call_plan', status: 'running', durationMs: null }),
    );
    const past = show({ ...live, replayAt: START + 100 });
    const ghost = past.step('lead')?.querySelector<HTMLElement>('[data-call-status="running"]');
    expect(ghost).toBeTruthy();
    const frozenGeometry = ghost?.getAttribute('style');
    act(() => vi.advanceTimersByTime(4000));
    expect(ghost?.getAttribute('style')).toBe(frozenGeometry);
  } finally {
    vi.useRealTimers();
  }
});

const sharedCallHistory = () => [
  created('lead', 'lead', 0),
  stateAt('lead', 'active', 0),
  record(
    'effect.admitted',
    { effectId: 'dispatch', kind: 'model_request', scope: 'lead', modelCallId: 'same' },
    120,
  ),
  record('effect.dispatch_observed', { effectId: 'dispatch' }, 120),
  record('tool.started', { executionId: 'lead', toolCallId: 'same', effectId: 'tool-effect' }, 240),
  record('model.finished', { executionId: 'lead', modelCallId: 'same', interrupted: true }, 360),
  record('effect.settled', { effectId: 'tool-effect', outcome: 'unknown' }, 480),
];

it('keeps same-ID model and tool marks separate and reports their observed outcomes without inventing a duration', () => {
  const consoleErrors = vi.spyOn(console, 'error');
  onTestFinished(() => consoleErrors.mockRestore());
  const history = sharedCallHistory();
  const board = show({
    compact: true,
    events: history,
    projection: projection({ status: 'paused' }),
  });
  const step = board.step('lead');
  if (!step) throw new Error('Expected Snapshot execution');
  const model = step.querySelector<HTMLElement>('[data-call-kind="model"]');
  const tool = step.querySelector<HTMLElement>('[data-call-kind="tool"]');
  expect(model?.dataset.callStatus).toBe('interrupted');
  expect(model?.getAttribute('title')).toContain('Interrupted');
  expect(model?.getAttribute('title')).toContain('240');
  expect(tool?.dataset.callStatus).toBe('unknown');
  expect(tool?.getAttribute('title')).toMatch(/Tool call · Outcome unknown$/);
  expect(step.textContent).toContain('Outcome unknown');
  expect(model?.tagName).toBe('BUTTON');
  expect(tool?.tagName).toBe('BUTTON');
  act(() => {
    model?.click();
    tool?.click();
  });
  expect(board.onSelectCall.mock.calls.map(([call]) => [call.kind, call.callId])).toEqual([
    ['model', 'same'],
    ['tool', 'same'],
  ]);
  expect(board.onSelectExecution).not.toHaveBeenCalled();
  expect(consoleErrors.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(
    false,
  );
});

it.each([
  [null, 'succeeded', null],
  ['tool_failed', 'failed', 'Failed'],
  ['tool_cancelled', 'cancelled', 'Cancelled'],
])('labels a settled tool call from its recorded outcome (%s)', (error, status, word) => {
  const history = sharedCallHistory().slice(0, 5);
  history.push(record('tool.finished', { executionId: 'lead', toolCallId: 'same', error }, 480));
  const { step } = show({ compact: true, events: history, replayAt: START + 480 });
  const mark = step('lead')?.querySelector<HTMLElement>('[data-call-kind="tool"]');
  expect(mark?.dataset.callStatus).toBe(status);
  expect(mark?.title).toBe(['Tool call', word, '240ms'].filter(Boolean).join(' · '));
});

it('keeps a single task expanded with a retry and an observer, and still opens the prior attempt', () => {
  const retry = {
    executionId: 'again',
    name: 'lead',
    purpose: 'main',
    taskId: 'task_lead',
    attemptNo: 2,
    previousExecutionId: 'lead',
  };
  const board = show({
    compact: true,
    projection: projection({
      executions: {
        lead: execution('lead', 'lead', 'failed'),
        again: execution('again', 'lead', 'succeeded', retry),
        advice: execution('advice', 'writer', 'succeeded', { purpose: 'advisor' }),
      },
    }),
    events: [
      created('lead', 'lead', 0),
      record('execution.settled', { executionId: 'lead', outcome: 'failed' }, 100),
      record('execution.created', retry, 110),
      record(
        'execution.created',
        execution('advice', 'writer', 'succeeded', { purpose: 'advisor' }),
        120,
      ),
      record('tool.started', { executionId: 'again', toolCallId: 'new' }, 150),
    ],
  });
  expect(board.step('advice')).toBeNull();
  expect(board.step('again')?.querySelector('[data-call-kind="tool"]')).toBeTruthy();
  const older = board.step('lead')?.closest('details');
  expect(older?.open).toBe(false);
  act(() => older?.querySelector('summary')?.click());
  act(() => board.step('lead')?.querySelector('button')?.click());
  expect(board.onSelectExecution).toHaveBeenCalledWith('lead');
});

it('keeps both open calls selectable during updates without painting a clock in the snapshot', () => {
  const board = show({
    compact: true,
    events: sharedCallHistory().slice(0, 5),
    projection: projection({ status: 'running' }),
  });
  const marks = () => [...board.container.querySelectorAll('[data-call-status="running"]')];
  const before = marks();
  expect(before).toHaveLength(2);
  board.render(projection({ status: 'running' }));
  expect(marks()[0]).toBe(before[0]);
  expect(marks()[1]).toBe(before[1]);
  expect(board.container.querySelector('[data-testid="trace-steps"]')).toBeNull();
});

it('leaves gaps across child waits and grows only the newly resumed part before any further event', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(START + 5000);
    const history = [
      created('helper', 'writer', 0),
      stateAt('helper', 'active', 0),
      record('tool.started', { executionId: 'helper', toolCallId: 'await' }, 1000),
      stateAt('helper', 'waiting_children', 1200),
      stateAt('helper', 'active', 3500),
    ];
    const board = show({
      waterfall: true,
      events: history,
      projection: projection({ status: 'running' }),
    });
    const parts = [
      ...(board.step('helper')?.querySelectorAll<HTMLElement>('[data-call-kind="tool"]') ?? []),
    ];
    expect(parts).toHaveLength(2);
    const [beforeWait, resumed] = parts;
    if (!beforeWait || !resumed) throw new Error('Expected a gap across the wait');
    expect(parseFloat(beforeWait.style.left)).toBeCloseTo(100 / 6);
    expect(parseFloat(beforeWait.style.width)).toBeCloseTo(20 / 6);
    expect(parseFloat(resumed.style.left)).toBeCloseTo(350 / 6);
    const first = beforeWait.style.cssText;
    const last = resumed.style.cssText;
    act(() => vi.advanceTimersByTime(480));
    expect(beforeWait.style.cssText).toBe(first);
    expect(resumed.style.cssText).not.toBe(last);
  } finally {
    vi.useRealTimers();
  }
});

it('distinguishes missing provider visibility from an observed zero and from simulation', () => {
  const snapshot = (mode: 'live' | 'mock', modelObservation: 'observed' | 'unobserved') =>
    show({
      compact: true,
      modelObservation,
      events: [],
      projection: projection({ mode, modelCalls: {}, toolCalls: {} }),
    }).container.textContent;
  const missing = snapshot('live', 'unobserved');
  expect(missing?.split(messages.RunVerdict.unobserved)).toHaveLength(2);
  expect(missing).not.toContain(messages.RunVerdict.noRequests);
  expect(snapshot('live', 'observed')).toContain(messages.RunVerdict.noRequests);
  const simulated = snapshot('mock', 'unobserved');
  expect(simulated).toContain(messages.RunVerdict.simulated);
  expect(simulated).not.toContain(messages.RunVerdict.unobserved);
});

it('keeps parallel investigations distinct and hides question responders from the task count', () => {
  const investigation = (no: number) =>
    record(
      'execution.created',
      {
        executionId: `run${no}`,
        name: 'writer',
        purpose: 'inspect',
        taskId: `write${no}`,
        attemptNo: 1,
      },
      no * 100,
    );
  const board = show({
    compact: true,
    events: [
      investigation(1),
      record('execution.settled', { executionId: 'run1', outcome: 'succeeded' }, 180),
      investigation(2),
      created('answer', 'lead', 210),
      record('tool.started', { executionId: 'run2', toolCallId: 'edit' }, 220),
    ],
    projection: projection({
      executions: {
        run1: execution('run1', 'writer', 'succeeded', { taskId: 'write1' }),
        run2: execution('run2', 'writer', 'succeeded', { taskId: 'write2' }),
        answer: execution('answer', 'writer', 'succeeded', { purpose: 'reply' }),
      },
      questions: { clarify: { delivery: 'agent', taskId: 'task_answer' } },
    }),
  });
  expect(board.step('answer')).toBeNull();
  expect(board.step('run1')).not.toBeNull();
  expect(board.step('run2')).not.toBeNull();
  act(() => board.step('run2')?.querySelector('button')?.click());
  expect(board.onSelectExecution).toHaveBeenCalledWith('run2');
});

it('folds quiet calls into one line, keeps a failure on its own and narrows to the failures', () => {
  const names = Array.from({ length: 12 }, (_, at) => `read_${at}`);
  const calls = [...names.slice(0, 6), 'tool_bash', ...names.slice(6)];
  const { container, onSelectCall } = show({
    events: [
      created('helper', 'writer', 0),
      record('execution.state_changed', { executionId: 'helper', to: 'active', activity: null }, 0),
      ...calls.flatMap((id, at) => tool(id, at * 100, at * 100 + 50)),
      record('execution.settled', { executionId: 'helper', outcome: 'succeeded' }, 3000),
    ],
    projection: projection({
      status: 'succeeded',
      executionOrder: ['helper'],
      executions: { helper: execution('helper', 'writer', 'succeeded') },
      toolCalls: Object.fromEntries(
        calls.map((id) => [
          id,
          id === 'tool_bash'
            ? toolCall(id, 'bash', 'failed')
            : toolCall(id, 'read_file', 'finished'),
        ]),
      ),
    }),
  });
  const shown = () =>
    [...container.querySelectorAll('[data-trace-call]')].map((row) =>
      row.getAttribute('data-trace-call'),
    );
  const folds = () => [...container.querySelectorAll<HTMLElement>('[data-record-group]')];
  expect(folds().map((fold) => fold.textContent)).toEqual([
    expect.stringContaining('6 reads'),
    expect.stringContaining('6 reads'),
  ]);
  expect(shown()).toEqual(['tool_bash']);
  act(() => folds()[0]?.click());
  expect(shown()).toEqual([...names.slice(0, 6), 'tool_bash']);
  act(() => container.querySelector<HTMLElement>('[data-trace-call="read_2"] button')?.click());
  expect(onSelectCall).toHaveBeenCalledWith(expect.objectContaining({ callId: 'read_2' }));
  const only = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
    (button) => button.textContent === 'Failed only · 1',
  );
  act(() => only?.click());
  expect(only?.getAttribute('aria-pressed')).toBe('true');
  expect(folds()).toHaveLength(0);
  expect(shown()).toEqual(['tool_bash']);
  act(() => only?.click());
  expect(folds()).toHaveLength(2);
});
