import {
  type ChecksRollup,
  type ModelAttempt,
  type RunResultBundle,
  type RunVerdictSummary,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection } from './projection.ts';
import { usageTotals } from './usage.ts';

export function runChecks(
  records: RunResultBundle['checks'],
  queue: RunResultBundle['checkQueue'],
  configured: boolean,
): ChecksRollup {
  const ended = new Map<string, boolean>();
  const pending = new Set<string>();
  for (const check of records) {
    if (!check.matchesFinalTree) continue;
    if (check.state === 'running' || check.state === 'queued') pending.add(check.commandId);
    if (check.state === 'completed' && check.verdict !== 'not_evaluated') {
      ended.set(check.commandId, check.verdict === 'pass');
    }
  }
  for (const item of queue) {
    if (item.state !== 'skipped') pending.add(item.commandId);
  }
  if (pending.size) {
    for (const id of pending) ended.delete(id);
    return { kind: 'running', completed: ended.size, total: ended.size + pending.size };
  }
  if (ended.size)
    return {
      kind: 'evaluated',
      passed: [...ended.values()].filter(Boolean).length,
      evaluatedTotal: ended.size,
      unconfiguredSiblings: 0,
    };
  return { kind: configured || records.length || queue.length ? 'not_run' : 'unconfigured' };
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
