import {
  type RunProjection,
  type UsageTotals,
  usageOutsideModelCalls,
  usageTotals,
} from '@corral/core';

// The run's usage split by the execution that made each request. Every group is
// counted with the run total's own snapshot (usageTotals), so the groups add up to the run.
// Usage the record cannot give to an agent (an image, a call whose execution is
// not in the record) forms one group of its own.

export interface AgentUsage {
  /** The execution, or null for usage outside any recorded agent execution. */
  executionId: string | null;
  purpose: import('@corral/contracts').ExecutionPurpose | null;
  totals: UsageTotals;
  /** Whether any of its requests reported output usage; without it there is no information. */
  reported: boolean;
}

type Calls = RunProjection['modelCalls'];

export function usageByAgent(
  projection: Pick<RunProjection, 'modelCalls' | 'executions' | 'usage' | 'executionOrder'>,
): AgentUsage[] {
  const groups = new Map<string | null, Calls>();
  const group = (key: string | null) => {
    const calls = groups.get(key) ?? {};
    groups.set(key, calls);
    return calls;
  };
  // Agents in the order they first ran, then the calls themselves in record order.
  for (const id of projection.executionOrder) {
    const executionId = projection.executions[id]?.executionId;
    if (executionId) group(executionId);
  }
  for (const call of Object.values(projection.modelCalls))
    group(projection.executions[call.executionId]?.executionId ?? null)[call.modelCallId] = call;
  const records = usageOutsideModelCalls(projection);
  const rows: AgentUsage[] = [];
  for (const [executionId, calls] of groups) {
    if (executionId === null) continue;
    const list = Object.values(calls);
    if (!list.length) continue;
    rows.push({
      executionId,
      purpose: projection.executions[executionId]?.purpose ?? null,
      totals: usageTotals({ modelCalls: calls, executions: projection.executions, usage: {} }),
      reported: list.some((call) => call.usage?.outputTokens != null),
    });
  }
  const outside = groups.get(null) ?? {};
  if (Object.keys(outside).length || records.length)
    rows.push({
      executionId: null,
      purpose: null,
      totals: usageTotals({
        modelCalls: outside,
        executions: projection.executions,
        usage: Object.fromEntries(records.map((record) => [record.usageId, record])),
      }),
      reported:
        Object.values(outside).some((call) => call.usage?.outputTokens != null) ||
        records.some((record) => record.kind !== 'image' && record.outputTokens !== null),
    });
  return rows;
}
