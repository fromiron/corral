import { emptyProjection, type RunProjection } from '@corral/core';
import { describe, expect, it } from 'vitest';
import {
  currentAgentExecutions,
  overviewWidgets,
  sessionStats,
  usageSummary,
} from './selectors.ts';

function call(
  id: string,
  outputTokens: number | null,
  finished = true,
  input: { inputTokens: number | null; cachedInputTokens: number | null } = {
    inputTokens: 100,
    cachedInputTokens: null,
  },
) {
  return {
    modelCallId: id,
    executionId: 'exec',
    contextSnapshotId: 'ctx',
    profile: 'model-a',
    configRevision: 0,
    directiveIds: [],
    inputArtifactVersionIds: [],
    finished,
    usage: {
      ...input,
      outputTokens,
      reasoningTokens: null,
    },
    rawUsage: null,
    certainty: 'reported' as const,
  };
}

function run(): RunProjection {
  const projection = emptyProjection('run_overview');
  projection.status = 'succeeded';
  projection.modelCalls = {
    a: call('a', 194),
    b: call('b', 63),
    c: call('c', null),
    d: call('d', null, false),
  };
  return projection;
}

describe('overview usage widget', () => {
  it('states reported output tokens and requests with a per-call chart, and no limit', () => {
    expect(usageSummary(run())).toEqual({
      outputTokens: 257,
      requests: 4,
      // c ended without usage; d is still running.
      unknown: 1,
      // Finished calls with reported output, oldest first; a call still streaming is not a bar.
      perCall: [194, 63],
      // input of the finished calls; none of them reported cached input.
      input: { tokens: 300, cached: null, cacheShare: null, cacheUnreported: 3 },
      inputUnreported: 0,
    });
  });

  it('totals reported cached input and names calls that did not report it', () => {
    const projection = run();
    projection.modelCalls = {
      a: call('a', 10, true, { inputTokens: 2_000, cachedInputTokens: 1_500 }),
      b: call('b', 10, true, { inputTokens: 1_000, cachedInputTokens: 0 }),
      c: call('c', 10, true, { inputTokens: 500, cachedInputTokens: null }),
      d: call('d', 10, true, { inputTokens: null, cachedInputTokens: null }),
      e: call('e', null, false, { inputTokens: 9_000, cachedInputTokens: 9_000 }),
    };
    // The share counts only calls that reported both figures; an unreported cache is not zero.
    expect(usageSummary(projection)?.input).toEqual({
      tokens: 3_500,
      cached: 1_500,
      cacheShare: 0.5,
      cacheUnreported: 2,
    });
    projection.modelCalls = { d: call('d', 10, true, { inputTokens: null, cachedInputTokens: 5 }) };
    expect(usageSummary(projection)?.input).toBeNull();
  });

  it('keeps incomplete input coverage visible beside the known-only total', () => {
    const projection = run();
    projection.modelCalls = {
      reported: call('reported', 10, true, { inputTokens: 100, cachedInputTokens: 0 }),
      missing: { ...call('missing', 20), usage: null },
      streaming: call('streaming', 30, false),
    };
    expect(usageSummary(projection)).toMatchObject({
      input: { tokens: 100 },
      inputUnreported: 1,
    });
    projection.modelCalls = { missing: { ...call('missing', 20), usage: null } };
    expect(usageSummary(projection)).toMatchObject({ input: null, inputUnreported: 1 });
  });

  it('counts a finished model request even when its usage is missing', () => {
    const projection = run();
    projection.modelCalls.extra = call('extra', null, true);
    expect(usageSummary(projection)).toMatchObject({ outputTokens: 257, requests: 5, unknown: 2 });
    const empty = emptyProjection('run_empty');
    expect(usageSummary(empty)).toBeNull();
  });

  it('keeps the per-call chart to the latest twelve calls', () => {
    const projection = run();
    projection.modelCalls = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [`c${index}`, call(`c${index}`, index + 1)]),
    );
    expect(usageSummary(projection)?.perCall).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });
});

describe('overview widget order', () => {
  const base = {
    chips: [] as ('context' | 'agents' | 'changes' | 'environment')[],
    usage: null as ReturnType<typeof usageSummary>,
    results: [] as { id: string; label: string }[],
  };

  it('prioritizes pending attention and active agents over supporting resources', () => {
    expect(
      overviewWidgets({
        chips: ['environment', 'changes', 'agents', 'context'],
        usage: usageSummary(run()),
        results: [{ id: 'r', label: 'draft v1' }],
        action: { needsUser: true },
        live: true,
      }),
    ).toEqual(['attention', 'agents', 'results', 'changes', 'context', 'usage']);
  });

  it('puts results first after completion without treating a past failure as pending input', () => {
    expect(
      overviewWidgets({
        chips: ['environment', 'changes', 'agents', 'context'],
        usage: usageSummary(run()),
        results: [{ id: 'r', label: 'draft v1' }],
        action: { needsUser: false },
        live: false,
      }),
    ).toEqual(['results', 'changes', 'agents', 'context', 'usage']);
  });

  it('keeps the environment in the composer status rather than repeating it in Overview', () => {
    expect(overviewWidgets({ ...base, chips: ['environment'], live: true })).toEqual([]);
  });

  it('hides a widget with nothing to say', () => {
    expect(overviewWidgets(base)).toEqual([]);
    const idle = emptyProjection('run_idle');
    expect(overviewWidgets({ ...base, usage: usageSummary(idle) })).toEqual([]);
    expect(overviewWidgets({ ...base, results: [{ id: 'r', label: 'draft v1' }] })).toEqual([
      'results',
    ]);
  });
});

it('keeps the current attempt per task and does not reuse a failed earlier attempt', () => {
  const projection = emptyProjection('run_attempts');
  const executions = [
    {
      executionId: 'old',
      taskId: 'task',
      purpose: 'main',
      name: 'agent',
      attemptNo: 1,
      status: 'failed',
    },
    {
      executionId: 'current',
      taskId: 'task',
      purpose: 'main',
      name: 'agent',
      attemptNo: 2,
      status: 'succeeded',
    },
    {
      executionId: 'other',
      taskId: 'other_task',
      purpose: 'main',
      name: 'agent',
      attemptNo: 1,
      status: 'active',
    },
  ] as RunProjection['executions'][string][];
  projection.executionOrder = executions.map((execution) => execution.executionId);
  projection.executions = Object.fromEntries(
    executions.map((execution) => [execution.executionId, execution]),
  );
  expect(currentAgentExecutions(projection).map((execution) => execution.executionId)).toEqual([
    'current',
    'other',
  ]);
  projection.tasks.task = {
    taskId: 'task',
    activeExecutionId: 'current',
  } as RunProjection['tasks'][string];
  expect(currentAgentExecutions(projection).map((execution) => execution.status)).toEqual([
    'succeeded',
    'active',
  ]);
});

describe('session statistics', () => {
  it('totals turns, steps and tokens, and names calls without a cache report', () => {
    const one = run();
    one.modelCalls = {
      a: call('a', 10, true, { inputTokens: 1_000, cachedInputTokens: 900 }),
      b: call('b', 20, true, { inputTokens: 1_000, cachedInputTokens: null }),
    };
    const two = run();
    two.modelCalls = { c: call('c', 30, true, { inputTokens: 1_000, cachedInputTokens: 100 }) };
    expect(sessionStats([one, two], () => 2)).toEqual({
      turns: 2,
      steps: 4,
      tokens: 3_060,
      cacheShare: 0.5,
      cacheUnreported: 1,
    });
    expect(sessionStats([], () => 0)).toBeNull();
  });

  it('has no token total while no finished call has reported input or output', () => {
    const live = run();
    live.modelCalls = {
      a: call('a', 10, false),
      b: call('b', null, true, { inputTokens: null, cachedInputTokens: null }),
    };
    expect(sessionStats([live], () => 0)?.tokens).toBeNull();
    const zero = run();
    zero.modelCalls = { a: call('a', 0, true, { inputTokens: 0, cachedInputTokens: null }) };
    expect(sessionStats([zero], () => 0)?.tokens).toBe(0);
  });
});
