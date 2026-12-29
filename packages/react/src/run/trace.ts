import { type ExecutionStatus, ExternalToolKind, type RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { type ExecutionInterval, executionIntervals } from './history.ts';
import { observedCallStatus, observedCalls, type TraceCallStatus } from './observed-calls.ts';

export interface TraceSpan {
  startMs: number;
  endMs: number;
}

export interface TraceCall extends TraceSpan {
  kind: 'model' | 'tool';
  callId: string;
  executionId: string;
  name: string | null;
  reportedKind?: ExternalToolKind;
  occurrence?: { index: number; total: number };
  durationMs: number | null;
  status: TraceCallStatus;
  failed: boolean;
  eventId: string | null;
}

export interface TraceStep extends TraceSpan {
  executionId: string;
  purpose: import('@corral/contracts').ExecutionPurpose;
  taskId: string;
  label: string | null;
  attemptNo: number;
  depth: number;
  status: ExecutionStatus;
  finished: boolean;
  spans: TraceSpan[];
  calls: TraceCall[];
  failedCalls: number;
  error: string | null;
  waits: TraceWait[];
  repeatedWaitRequests: number;
}

const WAIT_STATUSES = [
  'waiting_children',
  'waiting_message',
  'waiting_approval',
  'paused',
] as const;
type WaitStatus = (typeof WAIT_STATUSES)[number];

interface TraceWait {
  status: WaitStatus;
  durationMs: number;
}

export interface RunTrace {
  originMs: number;
  endMs: number;
  steps: TraceStep[];
  failures: { count: number; first: TraceCall } | null;
}

type TraceProjection = Pick<RunProjection, 'executions' | 'tasks' | 'toolCalls' | 'effects'>;

function closedWaits(row: ExecutionInterval): TraceWait[] {
  const total = new Map<ExecutionStatus, number>();
  const closed = row.finished ? row.segments : row.segments.slice(0, -1);
  for (const segment of closed) {
    if (!WAIT_STATUSES.some((status) => status === segment.status)) continue;
    const duration = Date.parse(segment.endedAt) - Date.parse(segment.startedAt);
    if (duration > 0) total.set(segment.status, (total.get(segment.status) ?? 0) + duration);
  }
  return WAIT_STATUSES.flatMap((status) => {
    const durationMs = total.get(status) ?? 0;
    return durationMs > 0 ? [{ status, durationMs }] : [];
  });
}

function waitTargets(args: Record<string, unknown>): string | null {
  const ids = args.taskIds;
  if (Array.isArray(ids) && ids.length && ids.every((id) => typeof id === 'string'))
    return JSON.stringify([...new Set(ids)].sort());
  return typeof args.hash === 'string' && /^[a-f0-9]{64}$/.test(args.hash) ? args.hash : null;
}

function repeatedWaitRequests(events: readonly RunEvent[]) {
  const requests = new Map<string, { executionId: string; targets: string; started: boolean }>();
  const seen = new Map<string, Set<string>>();
  const repeated = new Map<string, number>();
  for (const event of events) {
    if (event.type === 'tool.requested' && event.payload.name === 'await_tasks') {
      const { executionId, toolCallId, validatedArgs } = event.payload;
      const targets = waitTargets(validatedArgs);
      if (targets) requests.set(toolCallId, { executionId, targets, started: false });
    } else if (event.type === 'tool.started') {
      const request = requests.get(event.payload.toolCallId);
      if (request?.executionId === event.payload.executionId) request.started = true;
    } else if (event.type === 'tool.finished') {
      const { executionId, toolCallId, error } = event.payload;
      const request = requests.get(toolCallId);
      requests.delete(toolCallId);
      if (error !== null || !request?.started || request.executionId !== executionId) continue;
      const previous = seen.get(executionId) ?? new Set<string>();
      if (previous.has(request.targets))
        repeated.set(executionId, (repeated.get(executionId) ?? 0) + 1);
      previous.add(request.targets);
      seen.set(executionId, previous);
    }
  }
  return repeated;
}

export function runTrace(
  projection: TraceProjection,
  events: readonly RunEvent[],
): RunTrace | null {
  const first = events[0];
  const last = events.at(-1);
  if (!first || !last) return null;
  const originMs = Date.parse(first.recordedAt);
  const offset = (at: string) => Date.parse(at) - originMs;
  const observed = observedCalls(events);
  const rows = executionIntervals(events, observed);
  const byExecution = new Map<string, TraceCall[]>();
  const order = new Map<string, number>();
  for (const fact of observed) {
    const status = observedCallStatus(fact);
    const terminal = fact.finish ?? fact.settlement;
    const startMs = offset(fact.start.recordedAt);
    if (!Number.isFinite(startMs)) continue;
    const endMs = terminal
      ? offset(terminal.recordedAt)
      : status === 'running'
        ? offset(last.recordedAt)
        : startMs;
    if (!Number.isFinite(endMs)) continue;
    const tool = fact.kind === 'tool' ? projection.toolCalls[fact.callId] : undefined;
    const evidence = fact.finish ?? fact.settlement ?? fact.start;
    const call: TraceCall = {
      kind: fact.kind,
      callId: fact.callId,
      executionId: fact.executionId,
      name: tool?.executionId === fact.executionId ? tool.name : null,
      startMs,
      endMs: Math.max(startMs, endMs),
      durationMs: fact.finish && endMs >= startMs ? endMs - startMs : null,
      status,
      failed: status === 'failed',
      eventId: evidence.eventId,
    };
    if (fact.start.type === 'tool.started' && fact.start.payload.management === 'driver_reported') {
      const kind = ExternalToolKind.safeParse(call.name?.replace(/^external_/, ''));
      call.reportedKind = kind.success ? kind.data : 'other';
    }
    const siblings = byExecution.get(fact.executionId) ?? [];
    siblings.push(call);
    byExecution.set(fact.executionId, siblings);
    order.set(evidence.eventId, evidence.runSeq);
  }
  for (const calls of byExecution.values()) {
    const tools = new Map<string, TraceCall[]>();
    for (const call of calls) {
      if (call.kind !== 'tool') continue;
      const key = call.reportedKind ? `reported:${call.reportedKind}` : `tool:${call.name ?? ''}`;
      const group = tools.get(key) ?? [];
      group.push(call);
      tools.set(key, group);
    }
    for (const group of tools.values()) {
      if (group.length < 2) continue;
      group.forEach((call, index) => {
        call.occurrence = { index: index + 1, total: group.length };
      });
    }
  }
  const repeats = repeatedWaitRequests(events);
  const known = new Set(rows.map((row) => row.executionId));
  const parentOf = (executionId: string) => {
    const parent = projection.executions[executionId]?.parentExecutionId ?? null;
    return parent && known.has(parent) ? parent : null;
  };
  const children = new Map<string | null, typeof rows>();
  for (const row of rows) {
    const parent = parentOf(row.executionId);
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const steps: TraceStep[] = [];
  let firstFailed: TraceCall | null = null;
  let firstFailureSeq = Infinity;
  let failedCount = 0;
  const visit = (parent: string | null, depth: number) => {
    for (const row of children.get(parent) ?? []) {
      const spans: TraceSpan[] = [];
      for (const segment of row.segments) {
        if (segment.status === 'waiting_children') continue;
        const span = { startMs: offset(segment.startedAt), endMs: offset(segment.endedAt) };
        const before = spans.at(-1);
        if (before && before.endMs === span.startMs) before.endMs = span.endMs;
        else spans.push(span);
      }
      const calls = (byExecution.get(row.executionId) ?? []).sort((a, b) => a.startMs - b.startMs);
      const failures = calls.filter((call) => call.failed);
      failedCount += failures.length;
      for (const call of failures) {
        const seq = call.eventId ? order.get(call.eventId) : undefined;
        if (seq !== undefined && seq < firstFailureSeq) {
          firstFailureSeq = seq;
          firstFailed = call;
        }
      }
      steps.push({
        executionId: row.executionId,
        purpose: row.purpose,
        taskId: row.taskId,
        label: projection.tasks[row.taskId]?.label ?? null,
        attemptNo: row.attemptNo,
        depth,
        status: row.status,
        finished: row.finished,
        startMs: offset(row.startedAt),
        endMs: offset(row.endedAt),
        spans,
        calls,
        failedCalls: failures.length,
        error: projection.executions[row.executionId]?.error ?? null,
        waits: closedWaits(row),
        repeatedWaitRequests: repeats.get(row.executionId) ?? 0,
      });
      visit(row.executionId, depth + 1);
    }
  };
  visit(null, 0);
  return {
    originMs,
    endMs: offset(last.recordedAt),
    steps,
    failures: firstFailed ? { count: failedCount, first: firstFailed } : null,
  };
}

export interface AgentContext {
  executionId: string;
  purpose: import('@corral/contracts').ExecutionPurpose;
  tokens: number | null;
  measured: boolean;
  window: number | null;
}

type ContextProjection = Pick<
  RunProjection,
  'executions' | 'executionOrder' | 'modelCalls' | 'modelProfiles'
>;

export function contextByAgent(
  projection: ContextProjection,
  events: readonly RunEvent[],
): AgentContext[] {
  const rows = new Map<string, AgentContext>();
  for (const id of projection.executionOrder) {
    const execution = projection.executions[id];
    if (!execution) continue;
    rows.set(id, {
      executionId: id,
      purpose: execution.purpose,
      tokens: null,
      measured: false,
      window:
        (execution.modelProfile
          ? projection.modelProfiles[execution.modelProfile]?.contextWindow
          : undefined) ?? null,
    });
  }
  for (const event of events) {
    if (event.type !== 'model.request_recorded') continue;
    const call = projection.modelCalls[event.payload.modelCallId];
    const row = call ? rows.get(call.executionId) : undefined;
    if (!call || !row) continue;
    const usage = event.payload.contextUsage;
    const measured = usage?.completeness === 'complete' ? usage.usedTokens : undefined;
    row.tokens = measured ?? event.payload.contextEstimate?.tokens ?? null;
    row.measured = measured !== undefined;
    row.window = projection.modelProfiles[call.profile]?.contextWindow ?? null;
  }
  return [...rows.values()];
}
