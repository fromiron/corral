import type { ExecutionActivity, ExecutionStatus, RunEvent } from '@corral/contracts';
import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { applyEvent, emptyProjection, ProjectionGapError, type RunProjection } from '@corral/core';
import { observedCalls } from './observed-calls.ts';
import type { StreamText } from './session.ts';

export interface RunHistory {
  projection: RunProjection;
  events: RunEvent[];
  status: 'ready' | 'loading' | 'gap';
  gap: { expectedSeq: number; receivedSeq: number } | null;
}

/** Rebuild only the contiguous prefix; the live store and its records remain untouched. */
export function reconstructRunHistory(
  runId: string,
  events: readonly RunEvent[],
  atSeq: number,
): RunHistory {
  if (!Number.isSafeInteger(atSeq) || atSeq < 0) throw new RangeError('invalid history cursor');
  let projection = emptyProjection(runId);
  const prefix: RunEvent[] = [];
  for (const event of events) {
    if (projection.lastSeq === atSeq) break;
    if (event.runId !== runId) throw new Error('history event belongs to another run');
    try {
      const next = applyEvent(projection, event);
      if (next === projection) continue;
      projection = next;
      prefix.push(event);
    } catch (error) {
      if (!(error instanceof ProjectionGapError)) throw error;
      return {
        projection,
        events: prefix,
        status: 'gap',
        gap: { expectedSeq: error.expectedSeq, receivedSeq: error.receivedSeq },
      };
    }
  }
  return {
    projection,
    events: prefix,
    status: projection.lastSeq === atSeq ? 'ready' : 'loading',
    gap: null,
  };
}

export function eventsThrough(events: readonly RunEvent[], atSeq: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((events[middle]?.runSeq ?? Number.POSITIVE_INFINITY) <= atSeq) low = middle + 1;
    else high = middle;
  }
  return low;
}

const STOPS: ReadonlySet<RunEvent['type']> = new Set([
  'run.started',
  'run.interrupted',
  'execution.created',
  'execution.settled',
  'task.created',
  'tool.finished',
  'artifact.version_created',
  'review.recorded',
  'approval.requested',
  'approval.resolved',
  'user_input.requested',
  'user_input.answered',
]);

export function isHistoryStop(event: RunEvent): boolean {
  if (event.type === 'run.state_changed') return TERMINAL_RUN_STATUSES.has(event.payload.to);
  return STOPS.has(event.type);
}

export function historyStops(
  events: readonly RunEvent[],
  atSeq: number,
): { previous: number | null; next: number | null } {
  const at = eventsThrough(events, atSeq);
  let previous: number | null = null;
  for (let index = at - 1; index >= 0; index--) {
    const event = events[index];
    if (event && event.runSeq < atSeq && isHistoryStop(event)) {
      previous = event.runSeq;
      break;
    }
  }
  let next: number | null = null;
  for (let index = at; index < events.length; index++) {
    const event = events[index];
    if (event && isHistoryStop(event)) {
      next = event.runSeq;
      break;
    }
  }
  return { previous, next };
}

export interface ExecutionSegment {
  status: ExecutionStatus;
  activity: ExecutionActivity | null;
  startSeq: number;
  endSeq: number;
  startedAt: string;
  endedAt: string;
}

export interface ObservedCallDuration {
  kind: 'model' | 'tool';
  callId: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
}

export interface ExecutionInterval {
  executionId: string;
  nodeId: string;
  taskId: string;
  attemptNo: number;
  iterationId: string | null;
  status: ExecutionStatus;
  activity: ExecutionActivity | null;
  startSeq: number;
  endSeq: number;
  startedAt: string;
  endedAt: string;
  finished: boolean;
  segments: ExecutionSegment[];
  calls: ObservedCallDuration[];
}

/** Time spans from a contiguous event prefix, never wall time or predicted completion. */
export function executionIntervals(
  events: readonly RunEvent[],
  calls = observedCalls(events),
): ExecutionInterval[] {
  const rows = new Map<string, ExecutionInterval>();
  const close = (row: ExecutionInterval, event: RunEvent) => {
    row.endedAt = event.recordedAt;
    row.endSeq = event.runSeq;
    const segment = row.segments.at(-1);
    if (segment) {
      segment.endedAt = event.recordedAt;
      segment.endSeq = event.runSeq;
    }
  };
  for (const event of events) {
    switch (event.type) {
      case 'execution.created': {
        const p = event.payload;
        const segment: ExecutionSegment = {
          status: 'queued',
          activity: null,
          startSeq: event.runSeq,
          endSeq: event.runSeq,
          startedAt: event.recordedAt,
          endedAt: event.recordedAt,
        };
        rows.set(p.executionId, {
          executionId: p.executionId,
          nodeId: p.nodeId,
          taskId: p.taskId,
          attemptNo: p.attemptNo,
          iterationId: p.iterationId,
          ...segment,
          finished: false,
          segments: [segment],
          calls: [],
        });
        break;
      }
      case 'execution.state_changed': {
        const row = rows.get(event.payload.executionId);
        if (!row || row.finished) break;
        close(row, event);
        row.status = event.payload.to;
        row.activity = event.payload.activity;
        row.finished = TERMINAL_EXECUTION_STATUSES.has(row.status);
        if (!row.finished)
          row.segments.push({
            status: row.status,
            activity: row.activity,
            startSeq: event.runSeq,
            endSeq: event.runSeq,
            startedAt: event.recordedAt,
            endedAt: event.recordedAt,
          });
        break;
      }
      case 'execution.settled': {
        const row = rows.get(event.payload.executionId);
        if (!row || row.finished) break;
        close(row, event);
        row.status = event.payload.outcome;
        row.activity = null;
        row.finished = true;
        break;
      }
    }
  }
  for (const { kind, executionId, callId, start, finish } of calls) {
    if (!finish) continue;
    const startedAt = start.recordedAt,
      endedAt = finish.recordedAt;
    const durationMs = Date.parse(endedAt) - Date.parse(startedAt);
    if (Number.isFinite(durationMs) && durationMs >= 0)
      rows.get(executionId)?.calls.push({ kind, callId, startedAt, endedAt, durationMs });
  }
  const horizon = events.at(-1);
  if (horizon) for (const row of rows.values()) if (!row.finished) close(row, horizon);
  return [...rows.values()];
}

/** A cached answer is visible only after this prefix commits its immutable response. */
export function historicalStreams(
  projection: RunProjection,
  streams: Readonly<Record<string, StreamText>>,
): Record<string, StreamText> {
  return Object.fromEntries(
    Object.values(projection.modelCalls).flatMap((call) => {
      const stream = streams[call.modelCallId];
      return call.finished && call.responseRef && stream?.completed
        ? [[call.modelCallId, stream]]
        : [];
    }),
  );
}
