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

export type BundleCheck = RunResultBundle['checks'][number];
export type CheckTone = 'pass' | 'fail' | 'open' | 'running' | 'waiting';
export type IntegrationState = RunIntegrationReceipt['state'];

export function checkTone(check: Pick<BundleCheck, 'state' | 'verdict'>): CheckTone {
  if (check.state === 'queued' || check.state === 'running') return 'running';
  if (check.verdict === 'fail') return 'fail';
  return check.state === 'completed' && check.verdict === 'pass' ? 'pass' : 'open';
}

export const checksWaiting = ({ checks, checkQueue }: RunResultBundle) =>
  !checks.some((check) => check.matchesFinalTree && checkTone(check) === 'running') &&
  !checkQueue.some((entry) => entry.state === 'running');

type CheckRecords = Pick<RunResultBundle, 'checkQueue'> & { checks: readonly BundleCheck[] };

export function missingCheckCommands(bundle: CheckRecords) {
  const checked = new Set(
    bundle.checks
      .filter((item) => item.matchesFinalTree && item.advisory !== 'unavailable')
      .map((item) => item.commandId),
  );
  return bundle.checkQueue.flatMap((entry) =>
    entry.state === 'skipped' &&
    entry.reason === 'command_not_found' &&
    entry.missingCommand &&
    !checked.has(entry.commandId)
      ? [{ id: entry.commandId, name: entry.name, command: entry.missingCommand }]
      : [],
  );
}

export function latestChecks(checks: readonly BundleCheck[]): BundleCheck[] {
  const latest = new Map<string, BundleCheck>();
  for (const check of checks) {
    const before = latest.get(check.commandId);
    if (!before || check.matchesFinalTree || !before.matchesFinalTree)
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

export function advisedChecks(bundle: CheckRecords): AdvisedCheck[] {
  const missing = new Set(missingCheckCommands(bundle).map(({ id }) => id));
  const here = bundle.checks.filter((check) => check.matchesFinalTree);
  const failedBefore = new Map(
    here.flatMap(({ commandId, advisory }) =>
      advisory && advisory !== 'unavailable' ? [[commandId, advisory] as const] : [],
    ),
  );
  return latestChecks(here).flatMap((check) => {
    const { commandId, name } = check;
    const tone = checkTone(check);
    const advisory =
      tone === 'pass' || tone === 'running' || missing.has(commandId)
        ? undefined
        : (check.advisory ?? (tone === 'fail' ? failedBefore.get(commandId) : undefined));
    return advisory ? [{ commandId, name, advisory }] : [];
  });
}

export function checkCoverage(
  bundle: Pick<RunResultBundle, 'checks' | 'checkQueue' | 'changes' | 'source'>,
) {
  const earlier = new Map<string, BundleCheck>();
  const ended = new Map<string, BundleCheck>();
  const interrupted = new Set<string>();
  const staged = new Set(
    bundle.checkQueue.filter((item) => item.state !== 'skipped').map((item) => item.commandId),
  );
  for (const check of bundle.checks) {
    const id = check.commandId;
    if (!check.matchesFinalTree) {
      if (
        (bundle.source === 'worktree' || bundle.source === 'pr_review') &&
        bundle.changes.kind === 'snapshot' &&
        check.tree !== bundle.changes.to &&
        check.match === 'run' &&
        check.state === 'completed'
      )
        earlier.set(id, check);
      continue;
    }
    if (check.state === 'cancelled' || check.state === 'error') {
      interrupted.add(id);
    } else if (check.state === 'running' || check.state === 'queued') {
      staged.add(id);
    } else if (check.state === 'completed') {
      ended.set(id, check);
      interrupted.delete(id);
    }
  }
  const advised = advisedChecks(bundle);
  for (const { commandId } of advised) {
    ended.delete(commandId);
    interrupted.delete(commandId);
    earlier.delete(commandId);
  }
  for (const id of ended.keys()) earlier.delete(id);
  for (const id of staged) interrupted.delete(id);
  const checked = [...ended.values()].filter(
    (check) => !interrupted.has(check.commandId) && !staged.has(check.commandId),
  );
  return {
    advised: advised.filter(({ commandId }) => !staged.has(commandId)),
    earlier: [...earlier.values()],
    incomplete: interrupted.size,
    pass: checked.filter((check) => check.verdict === 'pass').length,
    fail: checked.filter((check) => check.verdict === 'fail').length,
    inconclusive: checked.filter(
      (check) => check.verdict === 'not_evaluated' || check.verdict === 'inconclusive',
    ).length,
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
  const advised = new Set(advisedChecks(bundle).map(({ commandId }) => commandId));
  const ended = latestChecks(bundle.checks).filter(
    (check) => check.matchesFinalTree && !advised.has(check.commandId),
  );
  const queued = (tone: CheckTone) =>
    bundle.checkQueue.filter((entry) => entry.state === tone).length;
  if (!ended.length && !queued('running') && !queued('waiting'))
    return bundle.source &&
      bundle.source !== 'none' &&
      !bundle.sessionReview?.check &&
      !advised.size
      ? 'none'
      : null;
  for (const tone of ['fail', 'open', 'running', 'waiting', 'pass'] as const) {
    const count = ended.filter((check) => checkTone(check) === tone).length + queued(tone);
    if (count) return { tone, count };
  }
  return null;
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
