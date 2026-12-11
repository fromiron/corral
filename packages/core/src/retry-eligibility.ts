import {
  retryClass,
  TERMINAL_EXECUTION_STATUSES,
  type RecoveryReason,
  type RecoveryTrigger,
  type RunEvent,
  type ToolDescriptor,
} from '@corral/contracts';
import type { StoredRun } from './store/run-store.ts';

const observations = new Set([
  'read',
  'read_file',
  'list_files',
  'read_hashline',
  'read_artifact',
  'read_document',
  'await_tasks',
]);

export function hasStartedSideEffects(
  events: RunEvent[],
  executionId?: string,
  since = 0,
): boolean {
  const tools = new Map<string, Map<string, ToolDescriptor>>();
  const requested = new Map<string, string>();
  for (const e of events) {
    if (executionId && e.executionId !== executionId) continue;
    if ((e.type === 'harness.loaded' || e.type === 'harness.tools_updated') && e.executionId)
      tools.set(e.executionId, new Map(e.payload.tools.map((tool) => [tool.name, tool])));
    if (e.type === 'tool.requested') requested.set(e.payload.toolCallId, e.payload.name);
    if (e.type !== 'tool.started' || e.runSeq <= since) continue;
    const name = requested.get(e.payload.toolCallId);
    if (!name) return true;
    const descriptor = tools.get(e.payload.executionId)?.get(name);
    if (descriptor?.source === 'corral' && observations.has(name)) continue;
    if (descriptor ? descriptor.sideEffect !== 'none' : !observations.has(name)) return true;
  }
  return false;
}

export function automaticRecoveryReason(
  source: StoredRun,
  events: RunEvent[],
  trigger: RecoveryTrigger,
  executionId?: string,
): RecoveryReason | null {
  const p = source.projection;
  if (hasStartedSideEffects(events)) return 'unsupported_interruption';
  const current = new Set(
    executionId
      ? [executionId]
      : Object.values(p.executions)
          .filter((e) => !TERMINAL_EXECUTION_STATUSES.has(e.status))
          .map((e) => e.executionId),
  );
  const latest = new Map<string, string>();
  const purposes = new Map<string, string>();
  for (const e of events) {
    if (e.type === 'model.request_prepared' && current.has(e.payload.executionId))
      latest.set(e.payload.executionId, e.payload.modelCallId);
    if (e.type === 'model.request_recorded') purposes.set(e.payload.modelCallId, e.payload.purpose);
  }
  const calls = [...latest.values()];
  if (
    calls.some(
      (id) =>
        purposes.get(id) === 'retry' ||
        (trigger !== 'provider_stream_cut' && p.modelCalls[id]?.failed),
    )
  )
    return 'retry_owned';
  const dispatched = new Set(
    Object.values(p.effects)
      .filter((e) => e.dispatched)
      .map((e) => e.modelCallId),
  );
  const started =
    calls.length > 0 &&
    calls.length === current.size &&
    calls.every((id) => (!purposes.has(id) || purposes.get(id) === 'turn') && dispatched.has(id));
  return retryClass({ connectionKnown: started }) === 'transient_retryable'
    ? null
    : 'unsupported_interruption';
}
