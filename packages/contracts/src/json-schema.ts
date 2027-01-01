import { z } from 'zod';
import { AcpToolOutcome, EvidenceAuthority } from './acp-outcomes.ts';
import {
  AcceptAssistantProposal,
  AssistantProposalView,
  ProposeRequest,
  ProposeResult,
  WorkspaceStatusRequest,
  WorkspaceStatusResult,
} from './assistant.ts';
import { CodeGraphQuery, CodeResponse, CodeScan } from './code-intelligence.ts';
import { ReadBatchArgs } from './coding.ts';
import { CreateRunRequest, RunCommand } from './commands.ts';
import {
  BranchMessagePoints,
  ConversationBranchDraft,
  OpenBranchDraft,
} from './conversation-draft.ts';
import { ConversationGoalInput, GoalControl } from './conversation-goal.ts';
import {
  RunCompletionPage,
  RunNotificationSettings,
  SessionReadState,
} from './conversation-signals.ts';
import { RunEvent } from './events.ts';
import { GitHubWorkDetail, GitHubWorkList } from './github-work.ts';
import { CreateProposal, ExperienceCandidate } from './harness-diff.ts';
import { InteractiveCanvas } from './interactive-canvas.ts';
import { PreparedInput } from './model-requests.ts';
import { CompareReturnEnvelope } from './navigation.ts';
import { PlanExecutionOptions } from './plan-options.ts';
import { OpenPreviewCandidate, PreviewCandidateList } from './preview-candidates.ts';
import {
  PreviewControlError,
  PreviewControlRequest,
  PreviewControlState,
  PreviewControlViewer,
} from './preview-control.ts';
import { DefineProjectTask, ProjectLifecycleCommand } from './project-lifecycle.ts';
import { ProjectCheckCandidates, WorkspaceConfiguration } from './project-tools.ts';
import { ProofAuthProfile, ProofAuthSelection } from './proof-auth.ts';
import {
  ProjectAutoCaptureDecisionRequestSchema,
  ProjectAutoCaptureStatusSchema,
  ProofAutoCaptureRetryRequestSchema,
  ProofBriefAutoCaptureSchema,
  ProofBriefView,
  ProofCaptureRequest,
  ReviewDecisionRequest,
  StructuralPair,
  VisualScenarioConfig,
} from './proof-brief.ts';
import {
  CiLogsRequest,
  CiLogsResult,
  PullRequestCheckLog,
  PullRequestCheckLogQuery,
  PullRequestChecksRerun,
  RerunPullRequestChecks,
} from './pull-request-checks.ts';
import {
  PrBodySync,
  PrComparisonIdentity,
  PrEvidenceBlockResult,
  PullRequestDetail,
  PullRequestDetailQuery,
  PullRequestDiff,
  PullRequestDiffQuery,
  PullRequestTimeline,
  PullRequestTimelineQuery,
  RefreshPrEvidenceBlock,
} from './pull-request-detail.ts';
import {
  CreatePrReviewSessionRequest,
  ProjectPullRequestFilter,
  ProjectPullRequestItem,
  ProjectPullRequestList,
  PullRequestCommentWatch,
  RefreshPrReviewSessionRequest,
  ReviewPrOrigin,
  SetPullRequestWatch,
} from './pull-requests.ts';
import { RecallRequest, RecallResult } from './recall.ts';
import { Receipt } from './receipt.ts';
import {
  RecoveryResponse,
  RecoverySettings,
  ResumeInterruptedWork,
  SetRecoverySettings,
} from './run-recovery.ts';
import { ObservedRunCommand, WholeCopyApply } from './run-result.ts';
import { Schedule, ScheduleDraft, ScheduledOccurrence } from './schedules.ts';
import { CreateSessionWorktree, WorktreeSourceReason } from './user-git.ts';
import { ReviewOnce, ReviewSubmission, WorkCommand, WorkRequest } from './work-request.ts';

// JSON Schema is generated from the Zod source. The files under
// packages/contracts/generated are build output: regenerate with `pnpm contracts:generate`.

import { SecretResponseSubmission } from './secret-requests.ts';
import { UsageSummary } from './usage-summary.ts';
import { GitWriteCommand, RewrittenPush } from './user-git.ts';
import { ChecksRollup, RunVerdictSummary } from './verdict.ts';
import { SnapshotVerifications, StartSnapshotVerification } from './verification.ts';

const SOURCES = {
  'snapshot-verifications.schema.json': [
    SnapshotVerifications,
    'urn:corral:snapshot-verifications:1',
    'SnapshotVerifications',
  ],
  'start-snapshot-verification.schema.json': [
    StartSnapshotVerification,
    'urn:corral:start-snapshot-verification:1',
    'StartSnapshotVerification',
  ],
  'observed-run-command.schema.json': [
    ObservedRunCommand,
    'urn:corral:observed-run-command:1',
    'ObservedRunCommand',
  ],
  'project-check-candidates.schema.json': [
    ProjectCheckCandidates,
    'urn:corral:project-check-candidates:1',
    'ProjectCheckCandidates',
  ],
  'workspace-configuration.schema.json': [
    WorkspaceConfiguration,
    'urn:corral:workspace-configuration:1',
    'WorkspaceConfiguration',
  ],
  'pull-request-diff.schema.json': [
    PullRequestDiff,
    'urn:corral:pull-request-diff:1',
    'PullRequestDiff',
  ],
  'pull-request-timeline.schema.json': [
    PullRequestTimeline,
    'urn:corral:pull-request-timeline:1',
    'PullRequestTimeline',
  ],
  'pull-request-detail.schema.json': [
    PullRequestDetail,
    'urn:corral:pull-request-detail:1',
    'PullRequestDetail',
  ],
  'pr-evidence-block-result.schema.json': [
    PrEvidenceBlockResult,
    'urn:corral:pr-evidence-block-result:1',
    'PrEvidenceBlockResult',
  ],
  'refresh-pr-evidence-block.schema.json': [
    RefreshPrEvidenceBlock,
    'urn:corral:refresh-pr-evidence-block:1',
    'RefreshPrEvidenceBlock',
  ],
  'pr-body-sync.schema.json': [PrBodySync, 'urn:corral:pr-body-sync:1', 'PrBodySync'],
  'pr-comparison-identity.schema.json': [
    PrComparisonIdentity,
    'urn:corral:pr-comparison-identity:1',
    'PrComparisonIdentity',
  ],
  'pull-request-diff-query.schema.json': [
    PullRequestDiffQuery,
    'urn:corral:pull-request-diff-query:1',
    'PullRequestDiffQuery',
  ],
  'pull-request-timeline-query.schema.json': [
    PullRequestTimelineQuery,
    'urn:corral:pull-request-timeline-query:1',
    'PullRequestTimelineQuery',
  ],
  'pull-request-detail-query.schema.json': [
    PullRequestDetailQuery,
    'urn:corral:pull-request-detail-query:1',
    'PullRequestDetailQuery',
  ],
  'code-graph-query.schema.json': [
    CodeGraphQuery,
    'urn:corral:code-graph-query:1',
    'CodeGraphQuery',
  ],
  'code-response.schema.json': [CodeResponse, 'urn:corral:code-response:1', 'CodeResponse'],
  'code-scan.schema.json': [CodeScan, 'urn:corral:code-scan:1', 'CodeScan'],
  'read-batch.schema.json': [ReadBatchArgs, 'urn:corral:read-batch:1', 'ReadBatchArgs'],
  'prepared-input.schema.json': [PreparedInput, 'urn:corral:prepared-input:1', 'PreparedInput'],
  'experience-candidate.schema.json': [
    ExperienceCandidate,
    'urn:corral:experience-candidate:1',
    'ExperienceCandidate',
  ],
  'create-proposal.schema.json': [CreateProposal, 'urn:corral:create-proposal:1', 'CreateProposal'],
  'usage-summary.schema.json': [UsageSummary, 'urn:corral:usage-summary:1', 'UsageSummary'],
  'acp-tool-outcome.schema.json': [
    AcpToolOutcome,
    'urn:corral:acp-tool-outcome:1',
    'AcpToolOutcome',
  ],
  'evidence-authority.schema.json': [
    EvidenceAuthority,
    'urn:corral:evidence-authority:1',
    'EvidenceAuthority',
  ],
  'checks-rollup.schema.json': [ChecksRollup, 'urn:corral:checks-rollup:1', 'ChecksRollup'],
  'run-verdict-summary.schema.json': [
    RunVerdictSummary,
    'urn:corral:run-verdict-summary:1',
    'RunVerdictSummary',
  ],
  'compare-return-envelope.schema.json': [
    CompareReturnEnvelope,
    'urn:corral:compare-return-envelope:1',
    'CompareReturnEnvelope',
  ],
  'define-project-task.schema.json': [
    DefineProjectTask,
    'urn:corral:define-project-task:1',
    'DefineProjectTask',
  ],
  'project-lifecycle-command.schema.json': [
    ProjectLifecycleCommand,
    'urn:corral:project-lifecycle-command:1',
    'ProjectLifecycleCommand',
  ],
  'resume-interrupted-work.schema.json': [
    ResumeInterruptedWork,
    'urn:corral:resume-interrupted-work:1',
    'ResumeInterruptedWork',
  ],
  'run-recovery.schema.json': [RecoveryResponse, 'urn:corral:run-recovery:1', 'RecoveryResponse'],
  'recovery-settings.schema.json': [
    RecoverySettings,
    'urn:corral:recovery-settings:1',
    'RecoverySettings',
  ],
  'set-recovery-settings.schema.json': [
    SetRecoverySettings,
    'urn:corral:set-recovery-settings:1',
    'SetRecoverySettings',
  ],
  'schedule.schema.json': [Schedule, 'urn:corral:schedule:1', 'Schedule'],
  'run-completion-page.schema.json': [
    RunCompletionPage,
    'urn:corral:run-completion-page:1',
    'RunCompletionPage',
  ],
  'run-notification-settings.schema.json': [
    RunNotificationSettings,
    'urn:corral:run-notification-settings:1',
    'RunNotificationSettings',
  ],
  'session-read-state.schema.json': [
    SessionReadState,
    'urn:corral:session-read-state:1',
    'SessionReadState',
  ],
  'schedule-draft.schema.json': [ScheduleDraft, 'urn:corral:schedule-draft:1', 'ScheduleDraft'],
  'scheduled-occurrence.schema.json': [
    ScheduledOccurrence,
    'urn:corral:scheduled-occurrence:1',
    'ScheduledOccurrence',
  ],
  'conversation-goal-input.schema.json': [
    ConversationGoalInput,
    'urn:corral:conversation-goal-input:1',
    'ConversationGoalInput',
  ],
  'goal-control.schema.json': [GoalControl, 'urn:corral:goal-control:1', 'GoalControl'],
  'open-branch-draft.schema.json': [
    OpenBranchDraft,
    'urn:corral:open-branch-draft:1',
    'OpenBranchDraft',
  ],
  'conversation-branch-draft.schema.json': [
    ConversationBranchDraft,
    'urn:corral:conversation-branch-draft:1',
    'ConversationBranchDraft',
  ],
  'branch-message-points.schema.json': [
    BranchMessagePoints,
    'urn:corral:branch-message-points:1',
    'BranchMessagePoints',
  ],
  'github-work-list.schema.json': [
    GitHubWorkList,
    'urn:corral:github-work-list:1',
    'GitHubWorkList',
  ],
  'github-work-detail.schema.json': [
    GitHubWorkDetail,
    'urn:corral:github-work-detail:1',
    'GitHubWorkDetail',
  ],
  'project-pull-request-filter.schema.json': [
    ProjectPullRequestFilter,
    'urn:corral:project-pull-request-filter:1',
    'ProjectPullRequestFilter',
  ],
  'project-pull-request-item.schema.json': [
    ProjectPullRequestItem,
    'urn:corral:project-pull-request-item:1',
    'ProjectPullRequestItem',
  ],
  'project-pull-request-list.schema.json': [
    ProjectPullRequestList,
    'urn:corral:project-pull-request-list:1',
    'ProjectPullRequestList',
  ],
  'pull-request-comment-watch.schema.json': [
    PullRequestCommentWatch,
    'urn:corral:pull-request-comment-watch:1',
    'PullRequestCommentWatch',
  ],
  'set-pull-request-watch.schema.json': [
    SetPullRequestWatch,
    'urn:corral:set-pull-request-watch:1',
    'SetPullRequestWatch',
  ],
  'git-write-command.schema.json': [
    GitWriteCommand,
    'urn:corral:git-write-command:1',
    'GitWriteCommand',
  ],
  'rewritten-push.schema.json': [RewrittenPush, 'urn:corral:rewritten-push:1', 'RewrittenPush'],
  'review-pr-origin.schema.json': [
    ReviewPrOrigin,
    'urn:corral:review-pr-origin:1',
    'ReviewPrOrigin',
  ],
  'create-pr-review-session.schema.json': [
    CreatePrReviewSessionRequest,
    'urn:corral:create-pr-review-session:1',
    'CreatePrReviewSessionRequest',
  ],
  'refresh-pr-review-session.schema.json': [
    RefreshPrReviewSessionRequest,
    'urn:corral:refresh-pr-review-session:1',
    'RefreshPrReviewSessionRequest',
  ],
  'secret-response.schema.json': [
    SecretResponseSubmission,
    'urn:corral:secret-response:0.1',
    'SecretResponseSubmission',
  ],
  'interactive-canvas.schema.json': [
    InteractiveCanvas,
    'urn:corral:interactive-canvas:1',
    'InteractiveCanvas',
  ],
  'plan-options.schema.json': [
    PlanExecutionOptions,
    'urn:corral:plan-options:0.1',
    'PlanExecutionOptions',
  ],
  'create-session-worktree.schema.json': [
    CreateSessionWorktree,
    'urn:corral:create-session-worktree:1',
    'CreateSessionWorktree',
  ],
  'worktree-source-reason.schema.json': [
    WorktreeSourceReason,
    'urn:corral:worktree-source-reason:1',
    'WorktreeSourceReason',
  ],
  'structural-pair.schema.json': [StructuralPair, 'urn:corral:structural-pair:1', 'StructuralPair'],
  'pull-request-check-log-query.schema.json': [
    PullRequestCheckLogQuery,
    'urn:corral:pull-request-check-log-query:1',
    'PullRequestCheckLogQuery',
  ],
  'pull-request-check-log.schema.json': [
    PullRequestCheckLog,
    'urn:corral:pull-request-check-log:1',
    'PullRequestCheckLog',
  ],
  'rerun-pull-request-checks.schema.json': [
    RerunPullRequestChecks,
    'urn:corral:rerun-pull-request-checks:1',
    'RerunPullRequestChecks',
  ],
  'pull-request-checks-rerun.schema.json': [
    PullRequestChecksRerun,
    'urn:corral:pull-request-checks-rerun:1',
    'PullRequestChecksRerun',
  ],
  'ci-logs-request.schema.json': [CiLogsRequest, 'urn:corral:ci-logs-request:1', 'CiLogsRequest'],
  'ci-logs-result.schema.json': [CiLogsResult, 'urn:corral:ci-logs-result:1', 'CiLogsResult'],
  'workspace-status-request.schema.json': [
    WorkspaceStatusRequest,
    'urn:corral:workspace-status-request:1',
    'WorkspaceStatusRequest',
  ],
  'workspace-status-result.schema.json': [
    WorkspaceStatusResult,
    'urn:corral:workspace-status-result:1',
    'WorkspaceStatusResult',
  ],
  'propose-request.schema.json': [ProposeRequest, 'urn:corral:propose-request:1', 'ProposeRequest'],
  'propose-result.schema.json': [ProposeResult, 'urn:corral:propose-result:1', 'ProposeResult'],
  'accept-assistant-proposal.schema.json': [
    AcceptAssistantProposal,
    'urn:corral:accept-assistant-proposal:1',
    'AcceptAssistantProposal',
  ],
  'assistant-proposal-view.schema.json': [
    AssistantProposalView,
    'urn:corral:assistant-proposal-view:1',
    'AssistantProposalView',
  ],
  'recall-request.schema.json': [RecallRequest, 'urn:corral:recall-request:1', 'RecallRequest'],
  'recall-result.schema.json': [RecallResult, 'urn:corral:recall-result:1', 'RecallResult'],
  'proof-auth-profile.schema.json': [
    ProofAuthProfile,
    'urn:corral:proof-auth-profile:0.1',
    'ProofAuthProfile',
  ],
  'proof-auth-selection.schema.json': [
    ProofAuthSelection,
    'urn:corral:proof-auth-selection:0.1',
    'ProofAuthSelection',
  ],
  'proof-capture-request.schema.json': [
    ProofCaptureRequest,
    'urn:corral:proof-capture-request:0.1',
    'ProofCaptureRequest',
  ],
  'project-auto-capture-status.schema.json': [
    ProjectAutoCaptureStatusSchema,
    'urn:corral:project-auto-capture-status:1',
    'ProjectAutoCaptureStatus',
  ],
  'project-auto-capture-decision-request.schema.json': [
    ProjectAutoCaptureDecisionRequestSchema,
    'urn:corral:project-auto-capture-decision-request:1',
    'ProjectAutoCaptureDecisionRequest',
  ],
  'proof-auto-capture-retry-request.schema.json': [
    ProofAutoCaptureRetryRequestSchema,
    'urn:corral:proof-auto-capture-retry-request:1',
    'ProofAutoCaptureRetryRequest',
  ],
  'proof-brief-auto-capture.schema.json': [
    ProofBriefAutoCaptureSchema,
    'urn:corral:proof-brief-auto-capture:1',
    'ProofBriefAutoCapture',
  ],
  'proof-brief.schema.json': [ProofBriefView, 'urn:corral:proof-brief:0.1', 'ProofBriefView'],
  'review-decision-request.schema.json': [
    ReviewDecisionRequest,
    'urn:corral:review-decision-request:1',
    'ReviewDecisionRequest',
  ],
  'whole-copy-apply.schema.json': [
    WholeCopyApply,
    'urn:corral:whole-copy-apply:1',
    'WholeCopyApply',
  ],
  'visual-scenario.schema.json': [
    VisualScenarioConfig,
    'urn:corral:visual-scenario:0.1',
    'VisualScenarioConfig',
  ],
  'review-once.schema.json': [ReviewOnce, 'urn:corral:review-once:1', 'ReviewOnce'],
  'work-command.schema.json': [WorkCommand, 'urn:corral:work-command:1', 'WorkCommand'],
  'work-request.schema.json': [WorkRequest, 'urn:corral:work-request:1', 'WorkRequest'],
  'command.schema.json': [RunCommand, 'urn:corral:command:0.1', 'RunCommand'],
  'create-run.schema.json': [CreateRunRequest, 'urn:corral:create-run:0.1', 'CreateRunRequest'],
  'run-event.schema.json': [RunEvent, 'urn:corral:run-event:0.1', 'RunEvent'],
  'preview-candidate-list.schema.json': [
    PreviewCandidateList,
    'urn:corral:preview-candidate-list:1',
    'PreviewCandidateList',
  ],
  'open-preview-candidate.schema.json': [
    OpenPreviewCandidate,
    'urn:corral:open-preview-candidate:1',
    'OpenPreviewCandidate',
  ],
  'preview-control-request.schema.json': [
    PreviewControlRequest,
    'urn:corral:preview-control-request:0.1',
    'PreviewControlRequest',
  ],
  'preview-control-state.schema.json': [
    PreviewControlState,
    'urn:corral:preview-control-state:0.1',
    'PreviewControlState',
  ],
  'preview-control-viewer.schema.json': [
    PreviewControlViewer,
    'urn:corral:preview-control-viewer:0.1',
    'PreviewControlViewer',
  ],
  'preview-control-error.schema.json': [
    PreviewControlError,
    'urn:corral:preview-control-error:0.1',
    'PreviewControlError',
  ],
  'receipt.schema.json': [Receipt, 'urn:corral:receipt:0.1', 'Receipt'],
  'review-submission.schema.json': [
    ReviewSubmission,
    'urn:corral:review-submission:0.1',
    'ReviewSubmission',
  ],
} as const satisfies Record<string, [z.ZodType, string, string]>;

export function generateJsonSchemas(): Record<keyof typeof SOURCES, object> {
  const out = {} as Record<keyof typeof SOURCES, object>;
  for (const [file, [schema, id, title]] of Object.entries(SOURCES)) {
    const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });
    out[file as keyof typeof SOURCES] = { ...json, $id: id, title };
  }
  return out;
}
