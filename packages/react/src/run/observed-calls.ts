import {
  type RunEvent,
  TERMINAL_EXECUTION_STATUSES,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';

export type TraceCallStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | 'unknown';

type Finish = Extract<RunEvent, { type: 'tool.finished' | 'model.finished' }>;
type Settlement = Extract<RunEvent, { type: 'effect.settled' }>;

interface ObservedCall {
  kind: 'tool' | 'model';
  executionId: string;
  callId: string;
  start: RunEvent;
  finish?: Finish;
  settlement?: Settlement;
  scopeEnded?: boolean;
}

const keyOf = (kind: ObservedCall['kind'], executionId: string, callId: string) =>
  `${kind}\0${executionId}\0${callId}`;

/** Only a tool start or a dispatch of its admitted model effect establishes a start. */
export function observedCalls(events: readonly RunEvent[]): ObservedCall[] {
  const calls = new Map<string, ObservedCall>();
  const effects = new Map<
    string,
    { kind: ObservedCall['kind']; executionId: string; callId: string }
  >();
  const open = new Map<string, Set<ObservedCall>>();
  const settleScope = (executionId: string) => {
    for (const call of open.get(executionId) ?? []) call.scopeEnded = true;
    open.delete(executionId);
  };
  const start = (
    kind: ObservedCall['kind'],
    executionId: string,
    callId: string,
    event: RunEvent,
  ) => {
    const key = keyOf(kind, executionId, callId);
    if (calls.has(key)) return;
    const call = { kind, executionId, callId, start: event };
    calls.set(key, call);
    const pending = open.get(executionId) ?? new Set<ObservedCall>();
    pending.add(call);
    open.set(executionId, pending);
  };

  for (const event of events) {
    switch (event.type) {
      case 'effect.admitted': {
        const { kind, effectId, scope, modelCallId } = event.payload;
        if (kind === 'model_request' && modelCallId)
          effects.set(effectId, { kind: 'model', executionId: scope, callId: modelCallId });
        break;
      }
      case 'effect.dispatch_observed': {
        const effect = effects.get(event.payload.effectId);
        if (effect?.kind === 'model') start(effect.kind, effect.executionId, effect.callId, event);
        break;
      }
      case 'tool.started': {
        const { executionId, toolCallId, effectId } = event.payload;
        start('tool', executionId, toolCallId, event);
        effects.set(effectId, { kind: 'tool', executionId, callId: toolCallId });
        break;
      }
      case 'tool.finished':
      case 'model.finished': {
        const call =
          event.type === 'tool.finished'
            ? calls.get(keyOf('tool', event.payload.executionId, event.payload.toolCallId))
            : calls.get(keyOf('model', event.payload.executionId, event.payload.modelCallId));
        if (call && !call.finish) {
          call.finish = event;
          open.get(call.executionId)?.delete(call);
        }
        break;
      }
      case 'effect.settled': {
        const effect = effects.get(event.payload.effectId);
        if (!effect) break;
        const call = calls.get(keyOf(effect.kind, effect.executionId, effect.callId));
        if (call) {
          call.settlement = event;
          open.get(call.executionId)?.delete(call);
        }
        break;
      }
      case 'execution.state_changed':
        if (TERMINAL_EXECUTION_STATUSES.has(event.payload.to))
          settleScope(event.payload.executionId);
        break;
      case 'execution.settled':
        settleScope(event.payload.executionId);
        break;
      case 'run.interrupted':
      case 'run.state_changed':
        if (event.type === 'run.interrupted' || TERMINAL_RUN_STATUSES.has(event.payload.to))
          for (const id of open.keys()) settleScope(id);
        break;
    }
  }
  return [...calls.values()];
}

export function observedCallStatus({
  finish,
  settlement,
  scopeEnded,
}: ObservedCall): TraceCallStatus {
  const outcome = settlement?.payload.outcome;
  if (finish?.type === 'model.finished' && finish.payload.interrupted) return 'interrupted';
  if (finish?.type === 'tool.finished' && finish.payload.error === 'termination_unconfirmed')
    return 'unknown';
  if (
    outcome === 'cancelled' ||
    (finish?.type === 'tool.finished' &&
      (finish.payload.error === 'tool_cancelled' || finish.payload.error === 'input_cancelled'))
  )
    return 'cancelled';
  if (
    outcome === 'failed' ||
    (finish?.type === 'model.finished' && finish.payload.failed) ||
    (finish?.type === 'tool.finished' && finish.payload.error)
  )
    return 'failed';
  if (outcome === 'unknown') return 'unknown';
  if (finish?.type === 'model.finished')
    return finish.payload.responseRef ? 'succeeded' : 'unknown';
  if (finish?.type === 'tool.finished')
    return finish.payload.error === null ? 'succeeded' : 'unknown';
  // A settled scope/effect is not, by itself, a confirmed result from this call.
  return settlement || scopeEnded ? 'unknown' : 'running';
}
