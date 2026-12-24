import {
  type AgentSettlement,
  type AgentStartInput,
  type ModelRequestRecord,
  type RecoveryReason,
  type RecoveryTrigger,
  type RunEvent,
  retryClass,
  TERMINAL_EXECUTION_STATUSES,
  type ToolDescriptor,
  type TransientInterruption,
} from '@corral/contracts';
export type StepOutcome = { ok: true } | { ok: false; reason: string; automaticRetry?: false };

import type { RunStore, StoredRun } from './store/run-store.ts';

const observations = new Set([
  'read',
  'read_file',
  'read_batch',
  'code_graph',
  'recall',
  'ci_logs',
  'workspace_status',
  'propose',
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

export type InterruptedExecution = { kind: TransientInterruption; executionId: string };
export type RecoveryOrigin = RecoveryTrigger | InterruptedExecution;

export function interruptedExecution(
  pending: ReadonlyMap<string, TransientInterruption> | undefined,
  executionId: string | undefined,
): InterruptedExecution | null {
  const kind = executionId && pending?.get(executionId);
  return kind && executionId ? { kind, executionId } : null;
}

export function automaticRefusal(work: { automaticReason?: RecoveryReason | null }, auto: boolean) {
  return auto ? (work.automaticReason ?? null) : null;
}

export function blocksStep(
  store: RunStore,
  input: AgentStartInput,
  outcome: Extract<StepOutcome, { ok: false }>,
) {
  return (
    outcome.automaticRetry === false ||
    hasStartedSideEffects(store.readEvents(input.runId, 0), input.executionId)
  );
}

export function failedStep(reason: string, settlement: AgentSettlement): StepOutcome {
  return { ok: false, reason, automaticRetry: settlement.automaticRetry };
}

export class ModelTurn {
  private startSeq = 0;
  publicOutput = false;
  private readonly store: RunStore;
  private readonly input: AgentStartInput;
  constructor(store: RunStore, input: AgentStartInput) {
    this.store = store;
    this.input = input;
  }

  admit(record?: ModelRequestRecord) {
    if (
      record?.purpose === 'retry' &&
      hasStartedSideEffects(
        this.store.readEvents(this.input.runId, 0),
        this.input.executionId,
        this.startSeq,
      )
    )
      throw new Error('retry after a tool effect');
  }

  opened(record: ModelRequestRecord | undefined, seq: number) {
    if (!record || record.purpose === 'turn') this.startSeq = seq;
    this.publicOutput = record?.purpose !== 'compaction' && record?.purpose !== 'extension';
  }
}
