import type { CorralDefinition } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import type { RunTrace } from './trace.ts';

type ProviderProjection = Pick<
  RunProjection,
  'mode' | 'modelProfiles' | 'modelCalls' | 'executions' | 'tasks' | 'usage'
>;

export interface TraceMetric {
  value: number | null;
  reported: number;
}

export interface TraceProviderRow {
  provider: string | null;
  calls: number;
  firstTextMs: TraceMetric;
  outputRate: TraceMetric;
  cacheRead: TraceMetric;
  cacheWrite: TraceMetric;
  cacheShare: TraceMetric;
  reasoning: TraceMetric;
}

export interface TraceProviderMetrics {
  rows: TraceProviderRow[];
  externalUnobserved: boolean;
  simulated: boolean;
}

const unknownMetric = (): TraceMetric => ({ value: null, reported: 0 });

function add(metric: TraceMetric, value: number) {
  metric.value = (metric.value ?? 0) + value;
  metric.reported += 1;
}

function dividedBy(metric: TraceMetric, denominator: number): TraceMetric {
  return {
    value: metric.value !== null && denominator > 0 ? metric.value / denominator : null,
    reported: metric.reported,
  };
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function modelDispatches(trace: RunTrace | null) {
  const dispatches = new Map<string, { executionId: string; start: number; end: number }>();
  if (trace)
    for (const step of trace.steps)
      for (const call of step.calls)
        if (call.kind === 'model' && call.durationMs !== null)
          dispatches.set(call.callId, {
            executionId: call.executionId,
            start: trace.originMs + call.startMs,
            end: trace.originMs + call.endMs,
          });
  return dispatches;
}

function externalExecutions(
  projection: ProviderProjection,
  definition: Pick<CorralDefinition, 'roles' | 'nodes'>,
) {
  const ids = new Set<string>();
  for (const record of Object.values(projection.usage))
    if (record.kind === 'external_acp') ids.add(record.usageId);
  const roles = new Set(
    definition.roles.filter(({ externalAgentId }) => externalAgentId).map(({ id }) => id),
  );
  const nodes = new Set(
    definition.nodes.flatMap((node) =>
      node.type === 'agent' && roles.has(node.roleId) ? [node.id] : [],
    ),
  );
  for (const execution of Object.values(projection.executions)) {
    const role = projection.tasks[execution.taskId]?.roleId;
    if (role ? roles.has(role) : nodes.has(execution.nodeId)) ids.add(execution.executionId);
  }
  return ids;
}

export function traceProviderMetrics(
  projection: ProviderProjection,
  definition: Pick<CorralDefinition, 'roles' | 'nodes'>,
  trace: RunTrace | null,
): TraceProviderMetrics {
  if (projection.mode === 'mock') return { rows: [], externalUnobserved: false, simulated: true };
  const external = externalExecutions(projection, definition);
  const dispatches = modelDispatches(trace);
  const providers = new Map<
    string | null,
    { row: TraceProviderRow; input: number; outputSeconds: number }
  >();
  for (const call of Object.values(projection.modelCalls)) {
    if (!call.finished || external.has(call.executionId)) continue;
    const profile = projection.modelProfiles[call.profile];
    const provider = profile?.auth !== 'mock' ? (profile?.provider ?? null) : null;
    let group = providers.get(provider);
    if (!group) {
      group = {
        row: {
          provider,
          calls: 0,
          firstTextMs: unknownMetric(),
          outputRate: unknownMetric(),
          cacheRead: unknownMetric(),
          cacheWrite: unknownMetric(),
          cacheShare: unknownMetric(),
          reasoning: unknownMetric(),
        },
        input: 0,
        outputSeconds: 0,
      };
      providers.set(provider, group);
    }
    const { row } = group;
    row.calls += 1;
    const usage = call.certainty === 'reported' ? call.usage : null;
    const input = tokenCount(usage?.inputTokens);
    const cacheRead = tokenCount(usage?.cachedInputTokens);
    const reasoning = tokenCount(usage?.reasoningTokens);
    const cacheWrite = tokenCount(usage ? call.rawUsage?.cacheWrite : undefined);
    if (cacheRead !== null) add(row.cacheRead, cacheRead);
    if (reasoning !== null) add(row.reasoning, reasoning);
    if (cacheWrite !== null && cacheWrite > 0) add(row.cacheWrite, cacheWrite);
    if (input !== null && input > 0 && cacheRead !== null && cacheRead <= input) {
      add(row.cacheShare, cacheRead);
      group.input += input;
    }

    const timing = call.outputTiming;
    if (!timing) continue;
    const first = Date.parse(timing.firstTextAt);
    const last = Date.parse(timing.lastTextAt);
    if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) continue;
    const dispatch = dispatches.get(call.modelCallId);
    if (dispatch?.executionId === call.executionId) {
      if (first < dispatch.start || last > dispatch.end) continue;
      add(row.firstTextMs, first - dispatch.start);
    }
    const output = tokenCount(usage?.outputTokens);
    if (output !== null && last > first) {
      add(row.outputRate, output);
      group.outputSeconds += (last - first) / 1000;
    }
  }
  return {
    rows: [...providers.values()].map(({ row, input, outputSeconds }) => ({
      ...row,
      firstTextMs: dividedBy(row.firstTextMs, row.firstTextMs.reported),
      outputRate: dividedBy(row.outputRate, outputSeconds),
      cacheShare: dividedBy(row.cacheShare, input),
    })),
    externalUnobserved: external.size > 0,
    simulated: false,
  };
}
