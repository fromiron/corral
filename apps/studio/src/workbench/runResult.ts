import { ApiError } from '@corral/client';
import type {
  ChangeOrigin,
  CriteriaMatrixBlock,
  RunIntegrationReceipt,
  RunIntegrationRevert,
  RunResultBundle,
  WholeCopyApply,
  WholeCopyPlan,
  WholeCopyPlanFile,
  WorkCheck,
} from '@corral/contracts';
import { summarizeChecks } from '@corral/core';

export type BundleCheck = RunResultBundle['checks'][number];
export type CheckTone = 'pass' | 'fail' | 'open' | 'running' | 'waiting';
export type IntegrationState = RunIntegrationReceipt['state'];

export function checkTone(check: Pick<BundleCheck, 'state' | 'verdict' | 'reason'>): CheckTone {
  if (check.state === 'queued' || check.state === 'running') return 'running';
  if (check.reason) return 'open';
  if (check.verdict === 'fail') return 'fail';
  return check.state === 'completed' && check.verdict === 'pass' ? 'pass' : 'open';
}

const MANUAL_TONE = { running: 'running', passed: 'pass', failed: 'fail', error: 'open' } as const;

export function manualCheckResult({ checks, sessionReview }: RunResultBundle) {
  const check = sessionReview?.check;
  if (!check) return null;
  if (
    check.state === 'cancelled' ||
    checks.some((row) => row.verificationId === check.verificationId && row.state === 'cancelled')
  )
    return { tone: 'waiting', reason: 'cancelled' } as const;
  return { tone: MANUAL_TONE[check.state], reason: check.reason ?? null };
}

export const checksWaiting = ({ checks, checkQueue }: RunResultBundle) =>
  !checks.some((check) => check.matchesFinalTree && checkTone(check) === 'running') &&
  !checkQueue.some((entry) => entry.state === 'running');

export function latestChecks(checks: readonly BundleCheck[]): BundleCheck[] {
  const latest = new Map<string, BundleCheck>();
  for (const check of checks) {
    const before = latest.get(check.commandId);
    if (
      !before?.matchesFinalTree ||
      (check.matchesFinalTree && (before.matchesQueue === false || check.matchesQueue !== false))
    )
      latest.set(check.commandId, check);
  }
  return [...latest.values()];
}

export type CheckAdvisory = NonNullable<WorkCheck['advisory']>;
export interface AdvisedCheck {
  commandId: string;
  name: string;
  advisory: CheckAdvisory;
}

export function checkCoverage(
  bundle: Pick<RunResultBundle, 'checks' | 'checkQueue' | 'changes' | 'source'>,
) {
  const summary = summarizeChecks(bundle.checks, bundle.checkQueue);
  const { passed, failed, unconfirmed } = summary;
  const earlier = new Map<string, BundleCheck>();
  if (
    (bundle.source === 'worktree' || bundle.source === 'pr_review') &&
    bundle.changes.kind === 'snapshot'
  ) {
    for (const check of bundle.checks) {
      if (
        !check.matchesFinalTree &&
        check.tree !== bundle.changes.to &&
        check.match === 'run' &&
        check.state === 'completed'
      )
        earlier.set(check.commandId, check);
    }
    for (const { commandId } of [...passed, ...failed, ...summary.advised])
      earlier.delete(commandId);
  }
  return {
    advised: summary.advised,
    earlier: [...earlier.values()],
    unconfirmed,
    pass: passed.length,
    fail: failed.length,
  };
}

type SessionReview = NonNullable<RunResultBundle['sessionReview']>;

export interface ReviewNeeds {
  check: SessionReview['check'];
  integration: SessionReview['integration'];
  pullRequest: SessionReview['pullRequest'];
}

const UNFINISHED_APPLY = new Set(['partial', 'conflict', 'failed']);

export function reviewNeeds(review: RunResultBundle['sessionReview']): ReviewNeeds {
  return {
    check:
      review?.check && (review.check.state === 'failed' || review.check.state === 'error')
        ? review.check
        : null,
    integration:
      review?.integration && UNFINISHED_APPLY.has(review.integration.state)
        ? review.integration
        : null,
    pullRequest: review?.pullRequest?.reason ? review.pullRequest : null,
  };
}

export const shownCriteria = <Row extends CriteriaMatrixBlock['rows'][number]>(
  rows: readonly Row[],
): Row[] =>
  rows.filter(
    (row) =>
      !row.isDefault ||
      row.reviewFindings.length ||
      row.counterFindings.length ||
      row.linkedChecks.length,
  );

export interface ResultSummary {
  files: { count: number; additions: number; deletions: number; counted: boolean } | null;
  checks: { tone: CheckTone; count: number } | 'none' | null;
  verdict: RunResultBundle['criteria']['latestVerdict'];
  criteria: number;
  captures: number;
  integration: IntegrationState | null;
  proposals: number;
  review: ReviewNeeds;
}

function checkSummary(bundle: RunResultBundle): ResultSummary['checks'] {
  const { passed, failed, pending, unconfirmed, advised } = summarizeChecks(
    bundle.checks,
    bundle.checkQueue,
  );
  if (failed.length) return { tone: 'fail', count: failed.length };
  if (unconfirmed.length) return { tone: 'open', count: unconfirmed.length };
  if (pending.length) {
    const running = new Set([
      ...bundle.checks
        .filter(
          (row) => row.matchesFinalTree && row.matchesQueue !== false && row.state === 'running',
        )
        .map((row) => row.commandId),
      ...bundle.checkQueue.filter((row) => row.state === 'running').map((row) => row.commandId),
    ]);
    const count = pending.filter((id) => running.has(id)).length;
    return count ? { tone: 'running', count } : { tone: 'waiting', count: pending.length };
  }
  if (passed.length) return { tone: 'pass', count: passed.length };
  return bundle.source &&
    bundle.source !== 'none' &&
    !bundle.sessionReview?.check &&
    !advised.length
    ? 'none'
    : null;
}

export function resultSummary(bundle: RunResultBundle): ResultSummary {
  const { changes } = bundle;
  return {
    files:
      changes.kind === 'snapshot'
        ? {
            count: changes.files.length,
            additions: changes.files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
            deletions: changes.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
            counted: true,
          }
        : null,
    checks: checkSummary(bundle),
    verdict: bundle.criteria.latestVerdict,
    criteria: shownCriteria(bundle.criteria.rows).length,
    captures: bundle.captures.length,
    integration: bundle.integrations.at(-1)?.state ?? null,
    proposals: bundle.proposals.filter((proposal) => proposal.state === 'pending').length,
    review: reviewNeeds(bundle.sessionReview),
  };
}

export function hasResult(bundle: RunResultBundle): boolean {
  const { changes, verdict } = bundle;
  const changed =
    changes.kind === 'snapshot'
      ? changes.files.length > 0 ||
        !!changes.partial?.length ||
        changes.from !== changes.to ||
        verdict?.runStatus !== 'succeeded' ||
        verdict.nextAction !== 'none' ||
        verdict.checks.kind !== 'unconfigured'
      : changes.reason !== 'no_workspace' && changes.reason !== 'no_command';
  return (
    changed ||
    bundle.ownerUnconfirmed ||
    bundle.checkQueue.length > 0 ||
    !!bundle.criteria.latestVerdict ||
    Boolean(
      bundle.verdict &&
        (bundle.verdict.unresolvedToolFailures ||
          bundle.verdict.retriedBeforeSuccess ||
          bundle.verdict.usageCompleteness === 'partial_unreported'),
    ) ||
    bundle.checks.length > 0 ||
    !!bundle.criteria.source ||
    !!bundle.criteria.reviewPending ||
    bundle.criteria.rows.some(
      (row) => row.reviewFindings.length || row.counterFindings.length || row.linkedChecks.length,
    ) ||
    bundle.captures.length > 0 ||
    bundle.integrations.length > 0 ||
    bundle.proposals.length > 0 ||
    Object.values(reviewNeeds(bundle.sessionReview)).some(Boolean)
  );
}

const ownOrigin = (origin: ChangeOrigin) => origin.kind === 'run' && origin.relation === 'selected';

export function foreignOrigins(file: Pick<WholeCopyPlanFile, 'origins'>): ChangeOrigin[] {
  if (!file.origins.length) return [{ kind: 'unknown' }];
  return file.origins.every(ownOrigin) ? [] : file.origins;
}

export interface PlanView {
  conflicts: WholeCopyPlanFile[];
  foreign: WholeCopyPlanFile[];
  own: WholeCopyPlanFile[];
  same: number;
  applying: number;
}

export function planView(plan: Pick<WholeCopyPlan, 'files'>): PlanView {
  const applying = plan.files.filter((file) => file.outcome === 'apply');
  return {
    conflicts: plan.files.filter((file) => file.outcome === 'conflict'),
    foreign: applying.filter((file) => foreignOrigins(file).length > 0),
    own: applying.filter((file) => foreignOrigins(file).length === 0),
    same: plan.files.filter((file) => file.outcome === 'skip').length,
    applying: applying.length,
  };
}

export function applyCommand(plan: WholeCopyPlan, operationId: string): WholeCopyApply {
  return {
    operationId,
    scope: plan.scope,
    target: plan.target,
    copyTree: plan.copyTree,
    originalsHash: plan.originalsHash,
    planDigest: plan.planDigest,
  };
}

export type ApplyRefusal = 'changed' | 'unconfirmed' | 'refused';

const CHANGED = new Set(['copy_changed', 'original_changed', 'scope_mismatch', 'nothing_to_apply']);
const UNCONFIRMED = new Set([
  'STORAGE_UNAVAILABLE',
  'TARGET_TERMINAL',
  'IDEMPOTENCY_CONFLICT',
  'REQUEST_OUTCOME_UNKNOWN',
  'UNKNOWN',
]);

export function applyRefusal(failure: unknown): ApplyRefusal {
  if (!(failure instanceof ApiError)) return 'unconfirmed';
  if (failure.code === 'REVISION_CONFLICT' && CHANGED.has(failure.reason ?? '')) return 'changed';
  return UNCONFIRMED.has(failure.code) || failure.status === 0 || failure.status >= 500
    ? 'unconfirmed'
    : 'refused';
}

export const isAbsent = (failure: unknown) =>
  failure instanceof ApiError && failure.code === 'TARGET_NOT_FOUND';

type ReceiptFile = RunIntegrationReceipt['files'][number];

export interface ReceiptView {
  applied: number;
  missed: ReceiptFile[];
  uncertain: ReceiptFile[];
}

export function receiptView(receipt: Pick<RunIntegrationReceipt, 'files'>): ReceiptView {
  return {
    applied: receipt.files.filter((file) => file.outcome === 'applied').length,
    missed: receipt.files.filter(
      (file) =>
        file.outcome === 'conflict' || file.outcome === 'failed' || file.outcome === 'unattempted',
    ),
    uncertain: receipt.files.filter(
      (file) => file.outcome === 'uncertain' || file.outcome === 'pending',
    ),
  };
}

type RevertFile = RunIntegrationRevert['files'][number];

export interface RevertView {
  reverted: number;
  kept: RevertFile[];
  uncertain: RevertFile[];
}

export function revertView(revert: Pick<RunIntegrationRevert, 'files'>): RevertView {
  return {
    reverted: revert.files.filter((file) => file.outcome === 'reverted').length,
    kept: revert.files.filter(
      (file) =>
        file.outcome === 'conflict' || file.outcome === 'failed' || file.outcome === 'unattempted',
    ),
    uncertain: revert.files.filter((file) => file.outcome === 'uncertain'),
  };
}
