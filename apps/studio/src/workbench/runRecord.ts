import type { RunEvent, RunEvidence } from '@corral/contracts';
import type { TraceCall, TraceStep } from '@corral/react';

export interface ApprovalWait {
  kind: 'wait';
  approvalId: string;
  toolCallId: string;
  startMs: number;
  endMs: number | null;
  outcome: 'allowed' | 'declined' | 'unanswered' | null;
}

export type RecordRow = TraceCall | ApprovalWait;

export interface RecordTurn {
  startMs: number;
  model: TraceCall | null;
  rows: RecordRow[];
}

export function approvalWaits(events: readonly RunEvent[]) {
  const origin = Date.parse(events[0]?.recordedAt ?? '');
  const byExecution = new Map<string, ApprovalWait[]>();
  const open = new Map<string, ApprovalWait>();
  for (const event of events) {
    if (event.type === 'approval.requested' && event.payload.tool) {
      const { executionId, toolCallId } = event.payload.tool;
      const wait: ApprovalWait = {
        kind: 'wait',
        approvalId: event.payload.approvalId,
        toolCallId,
        startMs: Date.parse(event.recordedAt) - origin,
        endMs: null,
        outcome: null,
      };
      open.set(wait.approvalId, wait);
      byExecution.set(executionId, [...(byExecution.get(executionId) ?? []), wait]);
    } else if (event.type === 'approval.resolved') {
      const wait = open.get(event.payload.approvalId);
      if (!wait) continue;
      const { decision, reason } = event.payload;
      wait.endMs = Date.parse(event.recordedAt) - origin;
      wait.outcome =
        reason === 'cancelled' || reason === 'timeout' || reason === 'execution_ended'
          ? 'unanswered'
          : decision === 'approve'
            ? 'allowed'
            : 'declined';
    }
  }
  return byExecution;
}

export function recordTurns(
  step: Pick<TraceStep, 'calls'>,
  waits: readonly ApprovalWait[] = [],
): RecordTurn[] {
  const turns: RecordTurn[] = [];
  const startOf = new Map<string, number>(
    step.calls.flatMap((call) =>
      call.kind === 'tool' ? [[call.callId, call.startMs] as const] : [],
    ),
  );
  const place = (row: RecordRow) =>
    row.kind === 'wait'
      ? Math.min(row.startMs, startOf.get(row.toolCallId) ?? row.startMs)
      : row.startMs;
  const rows = [...waits, ...step.calls].sort((a, b) => place(a) - place(b));
  for (const row of rows) {
    const last = turns.at(-1);
    if (row.kind === 'model') turns.push({ startMs: row.startMs, model: row, rows: [] });
    else if (last) last.rows.push(row);
    else turns.push({ startMs: row.startMs, model: null, rows: [row] });
  }
  return turns;
}

export interface QuietCalls {
  kind: 'quiet';
  startMs: number;
  calls: TraceCall[];
}

export interface ShownTurn extends RecordTurn {
  asked: boolean;
}

const FOLD_TOOLS = 3;

export function foldQuiet(
  turns: readonly RecordTurn[],
  quiet: (call: TraceCall, asked: boolean) => boolean,
): (ShownTurn | QuietCalls)[] {
  const out: (ShownTurn | QuietCalls)[] = [];
  let held: { turn: RecordTurn; row: RecordRow }[] = [];
  let open: { turn: RecordTurn; shown: ShownTurn } | null = null;
  const show = (turn: RecordTurn, row: RecordRow) => {
    if (open?.turn !== turn) {
      open = {
        turn,
        shown: { startMs: row.startMs, model: null, asked: actsNext(turn), rows: [] },
      };
      out.push(open.shown);
    }
    if (row.kind === 'model') open.shown.model = row;
    else open.shown.rows.push(row);
  };
  const settle = () => {
    const calls = held.flatMap(({ row }) => (row.kind === 'wait' ? [] : [row]));
    const tools = calls.filter((call) => call.kind === 'tool').length;
    if (tools >= FOLD_TOOLS || (tools && tools < calls.length)) {
      out.push({ kind: 'quiet', startMs: calls[0]?.startMs ?? 0, calls });
      open = null;
    } else for (const { turn, row } of held) show(turn, row);
    held = [];
  };
  for (const turn of turns)
    for (const row of [...(turn.model ? [turn.model] : []), ...turn.rows])
      if (row.kind !== 'wait' && quiet(row, actsNext(turn))) held.push({ turn, row });
      else {
        settle();
        show(turn, row);
      }
  settle();
  return out;
}

const HANDING_OVER = new Set(['write_artifact', 'submit_result']);

export const actsNext = (turn: RecordTurn) =>
  turn.rows.some((row) => row.kind !== 'tool' || !HANDING_OVER.has(row.name ?? ''));

export function workedSpan(call: TraceCall, waits: readonly ApprovalWait[], nowMs: number) {
  const endMs = call.status === 'running' ? nowMs : call.endMs;
  const within = waits.flatMap((wait) => {
    const from = Math.max(wait.startMs, call.startMs);
    const to = Math.min(wait.endMs ?? nowMs, endMs);
    return call.kind === 'tool' && wait.toolCallId === call.callId && to > from
      ? [{ from, to }]
      : [];
  });
  const waitedMs = within.reduce((sum, { from, to }) => sum + to - from, 0);
  return {
    startMs: Math.max(call.startMs, ...within.map((wait) => wait.to)),
    endMs,
    durationMs: Math.max(0, endMs - call.startMs - waitedMs),
  };
}

export type MixKind = 'wait' | 'failed' | 'tool' | 'model';
export interface MixPart {
  kind: MixKind;
  startMs: number;
  endMs: number;
}

const ASKS = new Set(['ask_user', 'ask']);
const OVER: readonly MixKind[] = ['wait', 'failed', 'tool', 'model'];

export function timeMix(
  step: Pick<TraceStep, 'calls'>,
  waits: readonly ApprovalWait[],
  endMs: number,
  failed: (call: TraceCall) => boolean = (call) => call.failed,
): MixPart[] {
  const spans: MixPart[] = [
    ...step.calls.map((call) => ({
      kind:
        call.kind === 'model'
          ? ('model' as const)
          : ASKS.has(call.name ?? '')
            ? ('wait' as const)
            : failed(call)
              ? ('failed' as const)
              : ('tool' as const),
      startMs: call.startMs,
      endMs: call.status === 'running' ? endMs : call.endMs,
    })),
    ...waits.map((wait) => ({
      kind: 'wait' as const,
      startMs: wait.startMs,
      endMs: wait.endMs ?? endMs,
    })),
  ].filter((span) => span.endMs > span.startMs);
  const edges = [...new Set(spans.flatMap((span) => [span.startMs, span.endMs]))].sort(
    (a, b) => a - b,
  );
  const parts: MixPart[] = [];
  edges.slice(0, -1).forEach((from, index) => {
    const to = edges[index + 1] as number;
    const kind = OVER.find((candidate) =>
      spans.some((span) => span.kind === candidate && span.startMs <= from && span.endMs >= to),
    );
    if (!kind) return;
    const before = parts.at(-1);
    if (before?.kind === kind && before.endMs === from) before.endMs = to;
    else parts.push({ kind, startMs: from, endMs: to });
  });
  return parts;
}

export function mixTotals(parts: readonly MixPart[]) {
  const total = { model: 0, tool: 0, wait: 0 };
  for (const part of parts)
    total[part.kind === 'failed' ? 'tool' : part.kind] += part.endMs - part.startMs;
  return total;
}

export function recoveredCommand(evidence: RunEvidence | null): string | null {
  const last = new Map<string, { failedBefore: boolean; exitCode: number | null }>();
  let recovered: string | null = null;
  for (const { program, action, exitCode: ended, noMatch } of evidence?.commands ?? []) {
    const exitCode = noMatch ? 0 : ended;
    const name = [program, action].filter(Boolean).join(' ');
    const before = last.get(name);
    const failedBefore = Boolean(before?.failedBefore || before?.exitCode);
    if (failedBefore && exitCode === 0) recovered = name;
    else if (recovered === name && exitCode) recovered = null;
    last.set(name, { failedBefore, exitCode: exitCode ?? null });
  }
  return recovered;
}
