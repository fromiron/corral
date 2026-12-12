import type { ModelProfileSnapshot, NormalizedUsage } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import type { RunTrace, TraceCall } from '../src/run/trace.ts';
import { traceProviderMetrics } from '../src/run/trace-provider-usage.ts';

const ORIGIN = Date.parse('2026-12-10T00:00:00.000Z');
const at = (ms: number) => new Date(ORIGIN + ms).toISOString();
const unreported: NormalizedUsage = {
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  reasoningTokens: null,
};

function profile(profile: string, provider: string | null): ModelProfileSnapshot {
  return { profile, provider, modelId: 'fixture', auth: 'api_key' };
}

function call(
  modelCallId: string,
  profile: string,
  over: Partial<RunProjection['modelCalls'][string]> = {},
): RunProjection['modelCalls'][string] {
  return {
    modelCallId,
    executionId: 'first',
    contextSnapshotId: 'ctx',
    profile,
    configRevision: 0,
    directiveIds: [],
    inputArtifactVersionIds: [],
    finished: true,
    usage: null,
    rawUsage: null,
    certainty: 'unknown',
    ...over,
  };
}

function span(callId: string, startMs: number, endMs: number): TraceCall {
  return {
    callId,
    kind: 'model',
    executionId: 'first',
    name: null,
    startMs,
    endMs,
    durationMs: endMs - startMs,
    status: 'succeeded',
    failed: false,
    eventId: `ended_${callId}`,
  };
}

function trace(calls: TraceCall[]): RunTrace {
  return {
    originMs: ORIGIN,
    endMs: 5000,
    failures: null,
    steps: [
      {
        executionId: 'first',
        nodeId: 'first',
        taskId: 'task_first',
        label: null,
        attemptNo: 1,
        iterationId: null,
        depth: 0,
        status: 'succeeded',
        finished: true,
        startMs: 0,
        endMs: 5000,
        spans: [],
        calls,
        failedCalls: 0,
        error: null,
        waits: [],
        repeatedWaitRequests: 0,
      },
    ],
  };
}

const definition = linearCorral(['first', 'external']);

describe('trace provider metrics', () => {
  it('groups by pinned provider and uses only reported tokens and recorded text intervals', () => {
    const projection = emptyProjection('trace_provider_metrics');
    projection.mode = 'live';
    projection.modelProfiles = {
      analyst: profile('analyst', 'openai'),
      writer: profile('writer', 'openai'),
      reviewer: profile('reviewer', 'anthropic'),
    };
    projection.modelCalls = {
      streamed: call('streamed', 'analyst', {
        certainty: 'reported',
        usage: { inputTokens: 100, cachedInputTokens: 25, outputTokens: 40, reasoningTokens: 10 },
        rawUsage: { cacheWrite: 0 },
        outputTiming: { firstTextAt: at(150), lastTextAt: at(350) },
      }),
      single: call('single', 'writer', {
        certainty: 'reported',
        usage: { ...unreported, inputTokens: 900, outputTokens: 40 },
        outputTiming: { firstTextAt: at(900), lastTextAt: at(900) },
      }),
      estimated: call('estimated', 'analyst', {
        certainty: 'estimated',
        usage: { inputTokens: 600, cachedInputTokens: 300, outputTokens: 100, reasoningTokens: 7 },
        outputTiming: { firstTextAt: at(2300), lastTextAt: at(2800) },
      }),
      native: call('native', 'reviewer', {
        certainty: 'reported',
        usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 25, reasoningTokens: null },
        rawUsage: { cacheWrite: 20 },
      }),
      running: call('running', 'writer', { finished: false }),
    };

    const result = traceProviderMetrics(
      projection,
      definition,
      trace([
        span('streamed', 100, 400),
        span('single', 700, 1000),
        span('estimated', 2000, 2900),
        span('native', 3100, 4300),
      ]),
    );
    expect(result).toEqual({
      rows: [
        {
          provider: 'openai',
          calls: 3,
          firstTextMs: { value: 550 / 3, reported: 3 },
          outputRate: { value: 200, reported: 1 },
          cacheRead: { value: 25, reported: 1 },
          cacheWrite: { value: null, reported: 0 },
          cacheShare: { value: 0.25, reported: 1 },
          reasoning: { value: 10, reported: 1 },
        },
        {
          provider: 'anthropic',
          calls: 1,
          firstTextMs: { value: null, reported: 0 },
          outputRate: { value: null, reported: 0 },
          cacheRead: { value: 0, reported: 1 },
          cacheWrite: { value: 20, reported: 1 },
          cacheShare: { value: 0, reported: 1 },
          reasoning: { value: null, reported: 0 },
        },
      ],
      externalUnobserved: false,
      simulated: false,
    });
  });

  it('does not attribute ACP prompt activity to the native profile it shares with a Pi role', () => {
    const projection = emptyProjection('trace_external_metrics');
    projection.mode = 'live';
    projection.modelProfiles = { shared: profile('shared', 'openai') };
    projection.executions.external = {
      executionId: 'external',
      nodeId: 'external',
      taskId: 'task_external',
    } as RunProjection['executions'][string];
    projection.modelCalls = {
      native: call('native', 'shared'),
      external: call('external', 'shared', {
        executionId: 'external',
        certainty: 'reported',
        usage: { ...unreported, outputTokens: 200 },
      }),
    };
    const mixed = {
      ...definition,
      roles: definition.roles.map((role) =>
        role.id === 'external_role' ? { ...role, externalAgentId: 'registered-agent' } : role,
      ),
    };
    expect(traceProviderMetrics(projection, mixed, null)).toMatchObject({
      rows: [{ provider: 'openai', calls: 1 }],
      externalUnobserved: true,
      simulated: false,
    });

    projection.mode = 'mock';
    expect(traceProviderMetrics(projection, mixed, null)).toEqual({
      rows: [],
      externalUnobserved: false,
      simulated: true,
    });
  });
});
