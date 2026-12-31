import { z } from 'zod';
import type { AttemptGroupRef } from './attempt-groups.ts';
import type { CheckpointRestore } from './checkpoints.ts';
import type { ClaimReport, RunClaim } from './claims.ts';
import type { RunEvidence, RunObservationLevels } from './evidence.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import type { LspProposalSummary } from './lsp.ts';
import { CheckRegistrationCandidate } from './project-tools.ts';
import type {
  CriteriaMatrixBlock,
  MeetingCriteriaSource,
  ProofBriefAutoCapture,
  VisualCapturePair,
} from './proof-brief.ts';
import type { CheckQueueReason } from './states.ts';
import type { RunVerdictSummary } from './verdict.ts';
import type { VerificationReport } from './verification.ts';
import type { ReviewSubmission, WorkCheck } from './work-request.ts';
import { WorkspaceTarget } from './workbench.ts';

export const WholeCopyApply = z.strictObject({
  operationId: Identifier,
  scope: z.strictObject({ kind: z.literal('whole_copy'), runId: Identifier.optional() }),
  target: WorkspaceTarget,
  copyTree: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  originalsHash: ContentHash,
  planDigest: ContentHash,
});
export type WholeCopyApply = z.infer<typeof WholeCopyApply>;
export type FileImage =
  | { kind: 'file'; hash: string; mode: '100755' | '100644' }
  | { kind: 'absent' | 'unsupported'; hash: null; mode: null };
export type CallChangeEvidence =
  { kind: 'file_operation'; paths: string[] } | { kind: 'command_window' };

export type ChangeOrigin =
  | {
      kind: 'run';
      sessionId: string;
      runId: string;
      relation: 'earlier' | 'selected' | 'later' | 'inherited';
    }
  | { kind: 'outside_run' | 'unknown' }
  | { kind: 'person' | 'restore'; operationId: string };
export type ApplyReason =
  | 'original_changed'
  | 'unsupported'
  | 'baseline_unknown'
  | 'write_failed'
  | 'checkpoint_failed'
  | 'interrupted';
export interface WholeCopyPlanFile {
  path: string;
  action: 'write' | 'delete';
  baseline: FileImage | null;
  before: FileImage;
  after: FileImage;
  outcome: 'apply' | 'skip' | 'conflict';
  reason: ApplyReason | null;
  origins: ChangeOrigin[];
}
export interface WholeCopyPlan extends Omit<WholeCopyApply, 'operationId'> {
  sourceIdentity: string;
  original: { hostId: string; projectId: string; bindingId: string; identity: string };
  baseline: string | null;
  files: WholeCopyPlanFile[];
}
export interface RunIntegrationReceipt {
  operationId: string;
  integrationId: string;
  approval: WholeCopyPlan & { decisionId: string; approvedAt: string };
  beforeCheckpointId: string | null;
  state: 'applying' | 'applied' | 'partial' | 'conflict' | 'failed' | 'uncertain';
  files: {
    path: string;
    action: 'write' | 'delete';
    outcome:
      | 'pending'
      | 'unattempted'
      | 'applied'
      | 'skipped'
      | 'conflict'
      | 'failed'
      | 'uncertain';
    reason: ApplyReason | null;
  }[];
}
export interface RunIntegrationRevert {
  integrationId: string;
  state: 'reverting' | 'reverted' | 'partial' | 'failed' | 'uncertain';
  approval?: {
    withdrawnDecisionId: string;
    priorDecision: IntegrationReviewDecision | null;
    effectiveDecision: IntegrationReviewDecision | null;
  };
  files: {
    path: string;
    outcome: 'unattempted' | 'reverted' | 'skipped' | 'conflict' | 'failed' | 'uncertain';
    reason: ApplyReason | null;
  }[];
}
export interface IntegrationReviewDecision {
  decisionId: string;
  decision: 'approved' | 'changes_requested';
}
export interface BundleChange {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'type_changed';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  beforeBlob: string | null;
  afterBlob: string | null;
  provenance: 'external_observed' | 'pulled_in' | 'managed_agent' | 'mixed' | 'unknown';
}
export type BundleSource = 'worktree' | 'direct' | 'pr_review' | 'none';
export interface DirectPartialWrite {
  path: string;
  at: 'before_first_command' | 'after_last_command';
  hash: string | null;
}
export type DirectSnapshotReason =
  'no_command' | 'git_unavailable' | 'capture_limit' | 'not_confirmed';
export interface CheckQueueEntry {
  verificationId?: string;
  commandId: string;
  name: string;
  state: 'waiting' | 'running' | 'skipped';
  reason: CheckQueueReason | null;
  advisory?: 'unavailable';
  missingCommand?: string;
  attempts: number;
}
export interface RunUsage {
  requests: number;
  outputTokens: number;
  unknown: number;
}
export interface BundleLineage {
  sessionId: string;
  copyGeneration: number;
  throughObservation: number;
  throughBaseline: number;
}
export interface BundlePoint {
  checkpointId: string;
  manifestHash: string;
  target: 'working_copy' | 'original';
}
export interface SessionResultReview {
  guideFiles?: number | null;
  guide?: boolean;
  check: {
    verificationId: string;
    reason?: VerificationReport['reason'];
    name: string;
    tree: string;
    state: 'running' | 'passed' | 'failed' | 'error' | 'cancelled';
  } | null;
  integration: {
    integrationId: string;
    state: 'applying' | 'applied' | 'partial' | 'conflict' | 'reverted' | 'failed';
  } | null;
  pullRequest: {
    number: number;
    headSha: string;
    url: string;
    reason: 'review' | 'remarks' | 'no_start' | null;
  } | null;
}
export const ObservedCommandAttempt = z.strictObject({
  operationId: Identifier,
  outcome: z.enum(['exited', 'signalled', 'timed_out', 'cancelled']),
  exitCode: z.int().nullable(),
  signal: z
    .string()
    .regex(/^SIG[A-Z0-9]+$/)
    .max(32)
    .nullable(),
  durationMs: z.int().nonnegative().nullable(),
  endedAt: z.iso.datetime(),
  changedDuring: z.boolean().nullable(),
  differsFromEnd: z.boolean().nullable(),
});
export type ObservedCommandAttempt = z.infer<typeof ObservedCommandAttempt>;
export const OBSERVED_COMMAND_LIMITS = { groups: 8, earlier: 3, display: 512 } as const;
export const ObservedRunCommand = ObservedCommandAttempt.extend({
  display: z
    .string()
    .min(1)
    .max(OBSERVED_COMMAND_LIMITS.display)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
  cwd: z.union([z.literal('.'), ResourcePath]).nullable(),
  kind: z.enum(['test', 'lint', 'typecheck', 'build', 'check']),
  registrationCandidate: CheckRegistrationCandidate.optional(),
  earlier: z.array(ObservedCommandAttempt).max(OBSERVED_COMMAND_LIMITS.earlier),
  truncated: z.boolean(),
});
export type ObservedRunCommand = z.infer<typeof ObservedRunCommand>;

export interface RunResultBundle {
  observedCommands?: ObservedRunCommand[];
  observedCommandsTruncated?: true;
  verdict?: RunVerdictSummary;
  sessionId: string;
  runId: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  source: BundleSource | null;
  target:
    | WorkspaceTarget
    | {
        kind: 'original';
        sessionId: string;
        projectId: string;
        hostId: string;
        bindingId: string;
        identity: string;
      }
    | null;
  lineage: BundleLineage[];
  reviewComparison: {
    baseTree: string;
    headTree: string;
    headSha: string;
    baseSha: string;
    mergeBase: string;
  } | null;
  ownerUnconfirmed: boolean;
  changes:
    | {
        kind: 'snapshot';
        from: string;
        to: string;
        files: BundleChange[];
        partial?: DirectPartialWrite[];
      }
    | {
        kind: 'unavailable';
        reason: 'no_workspace' | 'snapshot_missing' | 'copy_replaced' | DirectSnapshotReason;
      };
  checks: (Pick<
    VerificationReport,
    | 'verificationId'
    | 'commandId'
    | 'configRevision'
    | 'fingerprint'
    | 'tree'
    | 'state'
    | 'verdict'
    | 'reason'
  > & {
    name: string;
    match: 'run' | 'end_tree';
    advisory?: WorkCheck['advisory'];
    matchesFinalTree: boolean;
    matchesQueue?: false;
    qualifiesForRunEnd: boolean;
  })[];
  criteria: Pick<CriteriaMatrixBlock, 'rows' | 'latestVerdict'> & {
    source?: MeetingCriteriaSource | undefined;
    provenance?: CriteriaMatrixBlock['provenance'];
    versionId: string | null;
    candidateVersionId: string | null;
    review?: ReviewSubmission;
    reviewPending?: true;
    earlierReviews?: number;
  };
  captures: VisualCapturePair[];
  autoCapture?: ProofBriefAutoCapture;
  restorePoint: (BundlePoint & { latestRestore: CheckpointRestore | null }) | null;
  requestRestorePoints: (BundlePoint & {
    request: { modelCallId: string; directiveIds: string[] };
  })[];
  integrations: {
    operationId: string;
    runId: string;
    state: RunIntegrationReceipt['state'];
    revert: { state: RunIntegrationRevert['state'] } | null;
  }[];
  proposals: Pick<LspProposalSummary, 'proposalId' | 'executionId' | 'title' | 'hash' | 'state'>[];
  sessionReview: SessionResultReview | null;
  observation: RunObservationLevels;
  retention: RunEvidence['retention'];
  checkQueue: CheckQueueEntry[];
  claimReport: ClaimReport;
  claims: RunClaim[];
  group: AttemptGroupRef | null;
  usage: RunUsage;
}
