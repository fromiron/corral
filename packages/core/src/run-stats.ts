import {
  type GoalAssessment,
  type PlaybookRef,
  type ReviewSubmission,
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  type WorkRequest,
} from '@corral/contracts';
import { playbookRef } from './definition-hash.ts';
import type { StoredRun } from './store/run-store.ts';
import { usageOutsideModelCalls, usageTotals } from './usage.ts';

export const RUN_STATS_LIMIT = 20;

export interface RunStatsRun {
  requestId: string;
  sessionId?: string;
  checks?: { total: number; passed: number };
  review?: ReviewSubmission['verdict'] | 'unverified';
  goal?: GoalAssessment['verdict'];
  approval?: 'adopt' | 'reject' | 'unconfirmed';
  runId: string;
  rounds: number;
  status: WorkRequest['phase'];
  startedAt: string;
  endedAt: string | null;
  outputTokens: number | null;
  partial: boolean;
}

export interface RunStats {
  ref: PlaybookRef;
  runs: RunStatsRun[];
  totalOutputTokens: number | null;
  partial: boolean;
}

export function runStats(
  ref: PlaybookRef,
  requests: readonly WorkRequest[],
  load: (runId: string) => StoredRun | null,
  limit = RUN_STATS_LIMIT,
): RunStats {
  const stats: RunStats = {
    ref: playbookRef(ref),
    runs: [],
    totalOutputTokens: null,
    partial: false,
  };
  if (ref.scope === 'draft') return stats;
  const seen = new Set<string>();
  const matches = (tag: PlaybookRef | undefined) =>
    tag?.scope === ref.scope &&
    tag.source === ref.source &&
    tag.id === ref.id &&
    tag.hash === ref.hash;
  const candidates = requests
    .flatMap((request) => {
      if (
        !TERMINAL_WORK_PHASES.has(request.phase) ||
        request.options.mode !== 'live' ||
        !matches(request.playbook) ||
        seen.has(request.requestId)
      )
        return [];
      const first = load(request.runIds[0] ?? '');
      if (!first) return [];
      seen.add(request.requestId);
      return [{ request, first }];
    })
    .sort((a, b) => b.first.snapshot.startedAt.localeCompare(a.first.snapshot.startedAt));
  for (const { request, first } of candidates) {
    if (stats.runs.length >= Math.min(limit, RUN_STATS_LIMIT)) break;
    const rounds = request.runIds.map((id, index) => (index === 0 ? first : load(id)));
    const last = rounds.at(-1);
    if (
      !last ||
      last.runId !== request.currentRunId ||
      rounds.some(
        (run, index) =>
          !run ||
          run.snapshot.requestId !== request.requestId ||
          run.snapshot.round !== index + 1 ||
          run.snapshot.mode !== 'live' ||
          !matches(run.snapshot.playbook) ||
          !TERMINAL_RUN_STATUSES.has(run.projection.status),
      )
    )
      continue;
    let outputTokens: number | null = null;
    let partial = false;
    for (const run of rounds) {
      if (!run) continue;
      const usage = usageTotals(run.projection);
      if (usage.unknown || usage.inFlight) partial = true;
      const observed =
        Object.values(run.projection.modelCalls).some((c) => c.usage?.outputTokens != null) ||
        usageOutsideModelCalls(run.projection).some(
          (record) => record.kind !== 'image' && record.outputTokens !== null,
        );
      if (observed) outputTokens = (outputTokens ?? 0) + usage.outputTokens;
    }
    for (const extra of [...(request.reviews ?? []), ...(request.judgements ?? [])]) {
      if ('modelCallId' in extra && extra.modelCallId === null) continue;
      if (extra.outputTokens == null) partial = true;
      else outputTokens = (outputTokens ?? 0) + extra.outputTokens;
    }
    const content = request.playbook?.content;
    const checks = [...new Set(content?.checkIds)];
    const passed = checks.filter(
      (id) =>
        request.checks?.findLast((check) => check.runId === last.runId && check.commandId === id)
          ?.verdict === 'pass',
    ).length;
    const review = request.reviews?.findLast((item) => item.target.runId === last.runId);
    const judgement = request.judgements?.findLast((item) => item.runId === last.runId);
    stats.runs.push({
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      ...(checks.length ? { checks: { total: checks.length, passed } } : {}),
      ...(content?.independentReview
        ? {
            review:
              review?.status === 'submitted' && review.submission
                ? review.submission.verdict
                : ('unverified' as const),
          }
        : {}),
      ...(judgement || request.options.goal ? { goal: judgement?.verdict ?? 'undetermined' } : {}),
      ...(content?.userApproval ? { approval: request.approval?.decision ?? 'unconfirmed' } : {}),
      requestId: request.requestId,
      runId: last.runId,
      rounds: rounds.length,
      status: request.phase,
      startedAt: first.snapshot.startedAt,
      endedAt: last.projection.endedAt,
      outputTokens,
      partial,
    });
    if (outputTokens !== null)
      stats.totalOutputTokens = (stats.totalOutputTokens ?? 0) + outputTokens;
    stats.partial ||= partial;
  }
  return stats;
}
