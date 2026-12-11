import type { TraceCall, TraceStep } from '@corral/react';

export interface TraceFrame {
  start: number;
  extent: number;
}
export const tracePercent = (ms: number, frame: TraceFrame) =>
  ((ms - frame.start) / frame.extent) * 100;

export function traceGeometry(from: number, to: number, frame: TraceFrame) {
  const start = Math.max(0, tracePercent(from, frame));
  const end = Math.min(100, tracePercent(to, frame));
  if (start > 100 || end < 0 || end < start) return null;
  return { left: `${start}%`, width: `${end - start}%` };
}

export interface TraceWorkPiece {
  startMs: number;
  endMs: number;
  liveEdge: boolean;
  call: TraceCall;
}

export function callPieceGeometry(piece: TraceWorkPiece, horizon: number, frame: TraceFrame) {
  const geo = traceGeometry(piece.startMs, piece.liveEdge ? horizon : piece.endMs, frame);
  if (!geo || !piece.liveEdge) return geo;
  return { left: geo.left, right: `${100 - Math.min(100, tracePercent(horizon, frame))}%` };
}

export function callPieceKey({ call, startMs }: TraceWorkPiece) {
  return JSON.stringify([call.executionId, call.kind, call.callId, startMs]);
}

export function traceWorkPieces(step: TraceStep) {
  const blocks: TraceWorkPiece[] = [];
  const last = step.spans.at(-1);
  for (const span of step.spans) {
    for (const call of step.calls) {
      const startMs = Math.max(call.startMs, span.startMs);
      const endMs = Math.min(call.endMs, span.endMs);
      const liveEdge =
        call.status === 'running' &&
        span === last &&
        !step.finished &&
        step.status !== 'waiting_children';
      if (endMs < startMs || (!liveEdge && endMs === startMs && call.endMs !== call.startMs))
        continue;
      blocks.push({ startMs, endMs, liveEdge, call });
    }
  }
  return blocks.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}
