import type { EventPayload, ExternalTurnView } from '@corral/contracts';

// Runs have no usage budget (product contract §9); usage is recorded and shown. A run's model
// calls carry their own usage (`modelCalls`); `usage.recorded` holds what was spent outside them.

/** The output allowance of a request whose model reports no maximum (an estimate, §9). */
export const FALLBACK_OUTPUT_TOKENS = 4_096;

export type UsageRecordView = EventPayload<'usage.recorded'>;

/** A later record with the same id fills only the values the first one did not know. */
export function applyUsageRecord(
  records: Record<string, UsageRecordView>,
  record: UsageRecordView,
): Record<string, UsageRecordView> {
  const previous = records[record.usageId];
  if (!previous) return { ...records, [record.usageId]: record };
  if (previous.kind !== record.kind) return records;
  const filled: UsageRecordView = {
    ...previous,
    inputTokens: previous.inputTokens ?? record.inputTokens,
    outputTokens: previous.outputTokens ?? record.outputTokens,
  };
  if (filled.kind === 'external_acp' && record.kind === 'external_acp') {
    if (filled.attemptNo !== record.attemptNo) return records;
    filled.totalTokens ??= record.totalTokens;
  } else if (filled.kind !== 'external_acp') {
    filled.profileId ??= record.profileId;
    filled.costMicros ??= record.costMicros;
  }
  return JSON.stringify(filled) === JSON.stringify(previous)
    ? records
    : { ...records, [record.usageId]: filled };
}

/** Whether a record would change what is known; a repeat or an all-null record does not. */
export function usageRecordChanges(
  records: Record<string, UsageRecordView>,
  record: UsageRecordView,
): boolean {
  return applyUsageRecord(records, record) !== records;
}

interface UsageSource {
  modelCalls: Record<
    string,
    { executionId: string; finished: boolean; usage: { outputTokens: number | null } | null }
  >;
  executions: Record<string, { status: string } | undefined>;
  usage: Record<string, UsageRecordView>;
  effects?: Record<string, { kind: string; modelCallId: string | null; outcome?: string | null }>;
}

export interface UsageTotals {
  /** Model requests: the run's model calls and its team chooser calls. */
  requests: number;
  /** Output tokens the providers reported; unreported counts are not guessed. */
  outputTokens: number;
  /** Requests still running. */
  inFlight: number;
  /** Requests that ended without reported output usage. */
  unknown: number;
  imageCalls: number;
  imageCostMicros: number;
  /** Image calls whose price nobody knows. */
  imageCostUnknown: number;
}

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);

export function usageOutsideModelCalls(p: Pick<UsageSource, 'modelCalls' | 'usage'>) {
  const prompted = new Set(Object.values(p.modelCalls).map((call) => call.executionId));
  return Object.values(p.usage).filter(
    (record) => record.kind !== 'external_acp' || !prompted.has(record.usageId),
  );
}

export function usageTotals(p: UsageSource): UsageTotals {
  const totals: UsageTotals = {
    requests: 0,
    outputTokens: 0,
    inFlight: 0,
    unknown: 0,
    imageCalls: 0,
    imageCostMicros: 0,
    imageCostUnknown: 0,
  };
  const stoppedBeforeAnyReceiver = new Set(
    Object.values(p.effects ?? {}).flatMap((effect) =>
      effect.kind === 'model_request' && effect.outcome === 'cancelled' && effect.modelCallId
        ? [effect.modelCallId]
        : [],
    ),
  );
  for (const [modelCallId, call] of Object.entries(p.modelCalls)) {
    totals.requests += 1;
    const output = call.usage?.outputTokens ?? null;
    if (output !== null) totals.outputTokens += output;
    else if (call.finished || ENDED.has(p.executions[call.executionId]?.status ?? '')) {
      if (!stoppedBeforeAnyReceiver.has(modelCallId)) totals.unknown += 1;
    } else totals.inFlight += 1;
  }
  for (const record of usageOutsideModelCalls(p)) {
    if (record.kind === 'image') {
      totals.imageCalls += 1;
      if (record.costMicros === null) totals.imageCostUnknown += 1;
      else totals.imageCostMicros += record.costMicros;
      continue;
    }
    if (record.kind !== 'external_acp') totals.requests += 1;
    if (record.outputTokens === null) totals.unknown += 1;
    else totals.outputTokens += record.outputTokens;
  }
  return totals;
}

export function externalTurnViews(records: Record<string, UsageRecordView>): ExternalTurnView[] {
  return Object.values(records).flatMap((record) =>
    record.kind === 'external_acp' && record.unobserved && record.attemptNo
      ? [
          {
            label: 'External agent unobserved area',
            executionId: record.usageId,
            attemptNo: record.attemptNo,
            unobserved: record.unobserved,
            inputTokens: record.inputTokens,
            outputTokens: record.outputTokens,
            totalTokens: record.totalTokens ?? null,
          },
        ]
      : [],
  );
}
