import {
  type CheckQueueEntry,
  type ChecksRollup,
  type ModelAttempt,
  type RunResultBundle,
  type RunVerdictSummary,
  TERMINAL_RUN_STATUSES,
  type VerificationReason,
  type VerificationReport,
} from '@corral/contracts';
import type { RunProjection } from './projection.ts';
import { usageTotals } from './usage.ts';

type CheckRecord = Pick<
  RunResultBundle['checks'][number],
  | 'commandId'
  | 'name'
  | 'state'
  | 'verdict'
  | 'matchesFinalTree'
  | 'matchesQueue'
  | 'advisory'
  | 'reason'
> & { verificationId?: string };

export function verificationReason(report: VerificationReport): VerificationReason | undefined {
  if (report.reason) return report.reason;
  if (report.state !== 'completed' && report.state !== 'error') return;
  if (report.timedOut) return 'timed_out';
  if (report.signal) return 'signal';
  if (report.cleanupConfirmed === false) return 'cleanup_unconfirmed';
  if (report.targetUnchanged === false) return 'target_changed';
}

type ComparisonInput = { report: VerificationReport; commandKey?: string };

export function comparableVerifications(base: ComparisonInput, head: ComparisonInput) {
  const a = base.report,
    b = head.report;
  if (
    a.commandId !== b.commandId ||
    a.isolation !== b.isolation ||
    a.preparation?.method !== b.preparation?.method ||
    base.commandKey !== head.commandKey
  )
    return false;
  if (a.comparisonFingerprint && b.comparisonFingerprint)
    return a.comparisonFingerprint === b.comparisonFingerprint;
  return base.commandKey !== undefined || a.configRevision === b.configRevision;
}

export interface UnconfirmedCheck {
  commandId: string;
  name: string;
  verificationId?: string;
  reason:
    | CheckQueueEntry['reason']
    | VerificationReason
    | 'cancelled'
    | 'error'
    | 'inconclusive'
    | 'not_evaluated'
    | 'unavailable';
  missingCommand?: string;
}

export function summarizeChecks<T extends CheckRecord>(
  records: readonly T[],
  queue: readonly CheckQueueEntry[],
) {
  const latest = new Map<string, T>();
  for (const record of records) {
    if (record.matchesFinalTree && record.matchesQueue !== false)
      latest.set(record.commandId, record);
  }
  const queued = new Map(queue.map((item) => [item.commandId, item]));
  const passed: T[] = [];
  const failed: T[] = [];
  const advised: (T & { advisory: 'already_failing' | 'baseline_unavailable' })[] = [];
  const pending: string[] = [];
  const unconfirmed: UnconfirmedCheck[] = [];
  for (const commandId of new Set([...latest.keys(), ...queued.keys()])) {
    const check = latest.get(commandId);
    const item = queued.get(commandId);
    if (
      (item && item.state !== 'skipped') ||
      check?.state === 'queued' ||
      check?.state === 'running'
    ) {
      pending.push(commandId);
    } else if (
      check?.state === 'completed' &&
      check.verdict === 'fail' &&
      !check.reason &&
      (check.advisory === 'already_failing' || check.advisory === 'baseline_unavailable')
    ) {
      advised.push({ ...check, advisory: check.advisory });
    } else if (
      check?.state === 'completed' &&
      !check.reason &&
      check.advisory !== 'unavailable' &&
      (check.verdict === 'pass' || check.verdict === 'fail')
    ) {
      (check.verdict === 'pass' ? passed : failed).push(check);
    } else if (item && !check?.reason) {
      unconfirmed.push({
        commandId,
        name: item.name,
        reason: item.reason,
        ...(item.verificationId ? { verificationId: item.verificationId } : {}),
        ...(item.missingCommand ? { missingCommand: item.missingCommand } : {}),
      });
    } else if (check) {
      const reason =
        check.advisory === 'unavailable'
          ? 'unavailable'
          : check.state === 'completed'
            ? check.verdict === 'inconclusive'
              ? 'inconclusive'
              : 'not_evaluated'
            : check.state;
      unconfirmed.push({
        commandId,
        name: check.name,
        reason: check.reason ?? reason,
        ...(check.verificationId ? { verificationId: check.verificationId } : {}),
        ...(item?.missingCommand ? { missingCommand: item.missingCommand } : {}),
      });
    }
  }
  return { passed, failed, advised, pending, unconfirmed };
}

export function runChecks(
  records: readonly CheckRecord[],
  queue: readonly CheckQueueEntry[],
  configured: boolean,
): ChecksRollup {
  const { passed, failed, pending, unconfirmed } = summarizeChecks(records, queue);
  const completed = passed.length + failed.length;
  const extra = unconfirmed.length ? { unconfirmed: unconfirmed.length } : {};
  if (pending.length)
    return { kind: 'running', completed, total: completed + pending.length, ...extra };
  if (completed)
    return {
      kind: 'evaluated',
      passed: passed.length,
      evaluatedTotal: completed,
      unconfiguredSiblings: 0,
      ...extra,
    };
  return configured || records.length || queue.length
    ? { kind: 'not_run', ...extra }
    : { kind: 'unconfigured' };
}

type Attempt = {
  intent: Pick<ModelAttempt['intent'], 'requestId' | 'retryIndex'> & { owner: { id: string } };
  status: ModelAttempt['status'];
  usage: Pick<ModelAttempt['usage'], 'inputTokens' | 'outputTokens'>;
};

function requestHistory(attempts: Iterable<Attempt>) {
  const failed = new Map<string, number>();
  const completed = new Map<string, number>();
  let partial = false;
  for (const { intent, status, usage } of attempts) {
    const chain = JSON.stringify([intent.owner.id, intent.requestId]);
    const index = intent.retryIndex ?? 0;
    if (status === 'failed') failed.set(chain, Math.min(index, failed.get(chain) ?? index));
    if (status === 'completed')
      completed.set(chain, Math.max(index, completed.get(chain) ?? index));
    if (
      status !== 'started' &&
      status !== 'cancelled' &&
      (usage.inputTokens === null || usage.outputTokens === null)
    )
      partial = true;
  }
  const recovered = [...completed].some(([chain, last]) => (failed.get(chain) ?? last) < last);
  return { recovered, partial };
}

export function runVerdict(
  projection: RunProjection,
  evidence: {
    checks: ChecksRollup;
    changedFilesCount?: number | null;
    evidenceAuthority?: RunVerdictSummary['evidenceAuthority'];
    attempts?: Iterable<Attempt>;
  },
): RunVerdictSummary {
  const history = requestHistory(evidence.attempts ?? []);
  const totals = usageTotals(projection);
  const ended = TERMINAL_RUN_STATUSES.has(projection.status);
  const unresolvedToolFailures = Object.values(projection.toolCalls).filter(
    (call) =>
      call.phase === 'failed' &&
      (!call.effectId || projection.effects[call.effectId]?.outcome !== 'cancelled'),
  ).length;
  const changedFilesCount = evidence.changedFilesCount ?? null;
  const simulated = projection.mode === 'mock';
  const partial =
    history.partial ||
    totals.unknown > 0 ||
    Object.values(projection.modelCalls).some(
      (call) => call.finished && call.usage?.inputTokens === null,
    );
  return {
    runStatus: projection.status,
    retriedBeforeSuccess: history.recovered,
    unresolvedToolFailures,
    changedFilesCount,
    checks: evidence.checks,
    usageCompleteness: simulated
      ? 'simulated'
      : partial
        ? 'partial_unreported'
        : !ended
          ? 'aggregating'
          : 'complete',
    evidenceAuthority: simulated ? 'simulated' : (evidence.evidenceAuthority ?? 'unobserved'),
    nextAction:
      projection.status === 'awaiting_user'
        ? 'answer_prompt'
        : unresolvedToolFailures ||
            projection.status === 'failed' ||
            projection.status === 'interrupted'
          ? 'inspect_failure'
          : changedFilesCount
            ? 'review_changes'
            : 'none',
  };
}
