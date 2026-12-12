import type { RunTrace, TraceCall } from '@corral/react';

export type TraceCallKey = Pick<TraceCall, 'executionId' | 'kind' | 'callId'>;

export function selectedTraceCall(trace: RunTrace | null, key: TraceCallKey) {
  return (
    trace?.steps
      .find((step) => step.executionId === key.executionId)
      ?.calls.find((call) => call.kind === key.kind && call.callId === key.callId) ?? null
  );
}
