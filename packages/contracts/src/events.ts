import { z } from 'zod';
import { TextAttachments } from './attachments.ts';
import { AutoRoute } from './auto-team.ts';
import { RestorePointUnavailable } from './checkpoints.ts';
import { AdviceCriterionId, AdviceSeverity, CancelScope, ForkFrom, StartFrom } from './commands.ts';
import { InputBindingKind, ItemRef, OutputContract, RunLimits } from './definition.ts';
import { ErrorCode } from './errors.ts';
import {
  CompactionReport,
  ContentHash,
  EffectiveHarnessSnapshot,
  HarnessReport,
  HarnessToolsUpdate,
  ModelRequestRecord,
  PermissionMode,
  PermissionModeSource,
  ProviderPayloadRecord,
  ResolvedPermissionMode,
  SentAttachments,
  ToolDescriptor,
} from './harness.ts';
import { Identifier, SchemaVersion } from './ids.ts';
import { BinaryArtifact, ImageGenerationProfile } from './media-artifact.ts';
import { MeetingReadPath, MeetingRunOrigin } from './meeting.ts';
import { MeetingHandoffOrigin } from './meeting-handoff.ts';
import { PreparedInput } from './model-requests.ts';
import { PreviewControlReleased, PreviewControlTaken } from './preview-control.ts';
import { ProviderHandoffMetadata } from './provider-portability.ts';
import { QueuedDirectiveSource } from './queue-steering.ts';
import { ReasoningCapabilities, ReasoningLevel, ReasoningResolution } from './reasoning.ts';
import { DesignReviewEvidence, ReviewIssue } from './review.ts';
import { RecipeStopReason } from './review-recipe.ts';
import { RecoveryDecision, RecoveryOf } from './run-recovery.ts';
import { ResumedFrom, RuntimeCheckpointRecord, RuntimeFiles } from './runtime-checkpoints.ts';
import { ScheduledRunOrigin } from './schedules.ts';
import { SecretEnvSlots, SecretRequest, SecretResponseRecord } from './secret-requests.ts';
import { BranchedFrom, ContinuedConversation } from './session-continuity.ts';
import { ExecutionActivity, ExecutionStatus, ReviewVerdict, RunStatus } from './states.ts';
import { JoinWorktrees, WorkspaceRef } from './workspace-ref.ts';

// RunEvent = envelope (contracts/event-envelope.schema.json) + a typed payload for each entry
// of contracts/event-catalog.json. Events are committed facts; commands are only intents.

const envelope = {
  schemaVersion: SchemaVersion,
  eventId: Identifier,
  runId: Identifier,
  runSeq: z.int().min(1).max(1_000_000),
  recordedAt: z.iso.datetime(),
  actor: z.strictObject({ kind: z.enum(['user', 'runtime', 'agent']), id: Identifier }),
  executionId: Identifier.optional(),
  taskId: Identifier.optional(),
  commandId: Identifier.optional(),
  causedByEventIds: z.array(Identifier).max(30),
};

const event = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.strictObject({ ...envelope, type: z.literal(type), payload });

const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const IsoTime = z.iso.datetime();
const Count = z.int().min(0);
const Ids = z.array(Identifier);

/** Structured wait reason; never free text only. */
export const WaitingOn = z.strictObject({
  kind: z.enum(['children', 'message', 'approval', 'user']),
  targetIds: Ids,
  reasonCode: z.string().min(1),
  since: IsoTime,
  deadline: IsoTime.nullable(),
  required: z.boolean(),
});
export type WaitingOn = z.infer<typeof WaitingOn>;

export const ModelProfileSnapshot = z.strictObject({
  profile: Identifier,
  provider: Identifier.nullable(),
  modelId: z.string().min(1).nullable(),
  auth: z.enum(['oauth', 'api_key', 'mock']),
  contextWindow: z.int().min(1).max(10_000_000).optional(),
  contextPolicy: ProfileContextPolicy.optional(),
  cachePolicy: z
    .strictObject({
      retention: z.enum(['none', 'short', 'long']),
      source: z.enum(['profile', 'endpoint', 'environment', 'product']),
    })
    .optional(),
  maxOutputTokens: z.int().positive().optional(),
  imageInput: z.boolean().optional(),
  endpointHash: ContentHash.optional(),
  endpointIdentity: ContentHash.optional(),
  workerIsolation: z.literal('linux-bwrap').optional(),
  reasoning: ReasoningCapabilities.optional(),
});
export type ModelProfileSnapshot = z.infer<typeof ModelProfileSnapshot>;

/** Provider-specific counts stay raw; normalized fields are null when not reported. */
export const NormalizedUsage = z.strictObject({
  inputTokens: Count.nullable(),
  outputTokens: Count.nullable(),
  cachedInputTokens: Count.nullable(),
  reasoningTokens: Count.nullable(),
});
export type NormalizedUsage = z.infer<typeof NormalizedUsage>;

// ── run ──────────────────────────────────────────────────────────────────────
export const MAX_FORK_SOURCES = 200;
export const RunStarted = event(
  'run.started',
  z.strictObject({
    permissionMode: PermissionMode,
    permissionModeSource: PermissionModeSource,
    trustedCheckFingerprints: z.array(ContentHash).optional(),
    imageProfiles: z.record(Identifier, ImageGenerationProfile).optional(),
    corralId: Identifier,
    definitionHash: Sha256Hex,
    inputHash: Sha256Hex,
    mode: z.enum(['mock', 'live']),
    modelProfiles: z.array(ModelProfileSnapshot),
    recoveryOf: RecoveryOf.optional(),
    resumedFrom: ResumedFrom.optional(),
    branchedFrom: BranchedFrom.optional(),
    limits: RunLimits,
    criteriaVersionId: Identifier.optional(),
    /** The earlier version whose text this run's brief starts from. */
    startedFrom: StartFrom.optional(),
    /** The finished run and step this run forked from, and the results copied from it. */
    forkedFrom: ForkFrom.extend({
      round: z.int().positive().optional(),
      carried: z
        .array(
          z.strictObject({
            nodeId: Identifier,
            artifactVersionIds: Ids,
            previousRound: z.literal(true).optional(),
          }),
        )
        .max(MAX_FORK_SOURCES),
      files: RuntimeFiles.pick({ checkpointId: true, tree: true }).optional(),
    }).optional(),
    /** The session turns this run carries as conversation. */
    conversation: ContinuedConversation.optional(),
    providerHandoff: ProviderHandoffMetadata.optional(),
    harnesses: z.record(Identifier, EffectiveHarnessSnapshot).optional(),
    /** The session project's checks a check Decision runs, pinned at start. */
    checks: EffectiveHarnessSnapshot.shape.projectTools.unwrap().optional(),
    environment: z
      .strictObject({
        setup: z.strictObject({
          state: z.enum(['running', 'failed']),
          reason: z.string().min(1).max(64).nullable(),
        }),
      })
      .optional(),
    /** The auto choice the definition came from. */
    autoRoute: AutoRoute.optional(),
    /** the meeting answer this Run is; such Runs have no Corral usage limits. */
    meeting: MeetingRunOrigin.optional(),
    meetingHandoff: MeetingHandoffOrigin.optional(),
    scheduledOccurrence: ScheduledRunOrigin.optional(),
    aside: z.literal(true).optional(),
  }),
);
export const RunStateChanged = event(
  'run.state_changed',
  z.strictObject({
    from: RunStatus,
    to: RunStatus,
    defaultEventId: Identifier.optional(),
    reasonCode: z.union([
      z.enum([
        'router_unresolved',
        'join_conflict',
        'join_seal_unconfirmed',
        'join_apply_unconfirmed',
        'check_unverified',
        'review_unverified',
        'criteria_unverified',
        'required_task_stopped',
      ]),
      z.string().min(1),
    ]),
  }),
);
export const RunRecoveryDecided = event('run.recovery_decided', RecoveryDecision);
export const RunInterrupted = event(
  'run.interrupted',
  z.strictObject({ previousStatus: RunStatus, backendSessionId: Identifier }),
);

// ── executions and tasks ─────────────────────────────────────────────────────
export const StepStart = z.strictObject({
  inputs: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        kind: InputBindingKind,
        sourceNodeId: Identifier.optional(),
        artifactVersionIds: Ids,
      }),
    )
    .max(200),
  files: RuntimeFiles.extend({ head: z.string().regex(/^[a-f0-9]{40,64}$/) }).nullable(),
});
export type StepStart = z.infer<typeof StepStart>;
export const ExecutionCreated = event(
  'execution.created',
  z.strictObject({
    workspaceRef: WorkspaceRef.optional(),
    executionId: Identifier,
    parentExecutionId: Identifier.nullable(),
    previousExecutionId: Identifier.optional(),
    item: ItemRef.optional(),
    nodeId: Identifier,
    taskId: Identifier,
    attemptNo: z.int().min(1),
    depth: z.int().min(0),
    iterationId: Identifier.nullable(),
    modelProfile: Identifier,
    configRevision: z.int().min(0).optional(),
    criteriaVersionId: Identifier.optional(),
    /** An advisor's execution (features/advisor.md): it watches and does no work of the run. */
    advisor: z.literal(true).optional(),
    start: StepStart.optional(),
  }),
);
export const ExecutionStateChanged = event(
  'execution.state_changed',
  z.strictObject({
    executionId: Identifier,
    from: ExecutionStatus,
    to: ExecutionStatus,
    activity: ExecutionActivity.nullable(),
    waitingOn: WaitingOn.nullable(),
  }),
);
export const ExecutionSettled = event(
  'execution.settled',
  z.strictObject({
    executionId: Identifier,
    outcome: z.enum(['succeeded', 'failed', 'cancelled']),
    terminationMode: z.enum(['normal', 'forced', 'unconfirmed']),
    error: z.string().optional(),
    usageLimit: z.strictObject({ resetAt: z.iso.datetime() }).optional(),
  }),
);
export const TaskCreated = event(
  'task.created',
  z.strictObject({
    taskId: Identifier,
    nodeId: Identifier,
    roleId: Identifier,
    contract: OutputContract,
    dependsOnTaskIds: Ids,
    label: z.string().min(1).max(80).optional(),
  }),
);
export const TaskAttemptAssigned = event(
  'task.attempt_assigned',
  z.strictObject({
    taskId: Identifier,
    executionId: Identifier,
    attemptNo: z.int().min(1),
  }),
);
export const TaskSubmitted = event(
  'task.submitted',
  z.strictObject({ taskId: Identifier, artifactVersionIds: Ids.min(1) }),
);
export const TaskCompleted = event(
  'task.completed',
  z.strictObject({ taskId: Identifier, completionEvidence: z.string().min(1) }),
);
export const QuestionCreated = event(
  'message.question_created',
  z.strictObject({
    questionId: Identifier,
    taskId: Identifier,
    senderExecutionId: Identifier,
    targetRoleId: Identifier,
    targetNodeId: Identifier,
    /** Present only for the explicitly permitted existing-parent delivery route. */
    delivery: z.literal('parent').optional(),
    sharedOutrider: z.literal(true).optional(),
    reviewArtifactVersionId: Identifier.optional(),
    targetExecutionId: Identifier.optional(),
    body: z.string().min(1).max(12000),
    artifactRefs: Ids,
    deadline: IsoTime,
  }),
);
export const AnswerCommitted = event(
  'message.answer_committed',
  z.strictObject({
    questionId: Identifier,
    responseTaskId: Identifier,
    responderExecutionId: Identifier,
    body: z.string().min(1).max(12000),
    evidenceRefs: Ids,
  }),
);
export const MessageClosed = event(
  'message.closed',
  z.strictObject({
    questionId: Identifier,
    outcome: z.enum(['answered', 'cancelled', 'timed_out']),
    answerRef: Identifier.nullable(),
  }),
);

// ── artifacts and review ─────────────────────────────────────────────────────
export const ArtifactVersionCreated = event(
  'artifact.version_created',
  z.strictObject({
    media: BinaryArtifact.optional(),
    artifactId: Identifier,
    version: z.int().min(1),
    artifactVersionId: Identifier,
    parentVersionId: Identifier.nullable(),
    name: z.string().min(1),
    contract: OutputContract,
    contentHash: Sha256Hex,
    byteLength: z
      .int()
      .min(0)
      .max(1024 * 1024),
    authorExecutionId: Identifier,
    modelCallId: Identifier.nullable(),
    contextSnapshotId: Identifier.nullable(),
  }),
);
export const ArtifactContentReleased = event(
  'artifact.content_released',
  z.strictObject({
    artifactVersionIds: z.array(Identifier),
    reason: z.enum(['run_settled', 'superseded']),
  }),
);
export const ArtifactRead = event(
  'artifact.read',
  z.strictObject({
    requestedRef: z.string().min(1),
    resolvedVersionId: Identifier,
    consumerExecutionId: Identifier,
  }),
);
export const ReviewRecorded = event(
  'review.recorded',
  z.strictObject({
    valid: z.boolean().optional(),
    reviewVersionId: Identifier,
    targetVersionId: Identifier,
    criteriaVersionId: Identifier,
    verdict: ReviewVerdict,
    issues: z.array(ReviewIssue).max(20),
    design: DesignReviewEvidence.optional(),
  }),
);
export const ReviewStale = event(
  'review.stale',
  z.strictObject({
    reviewVersionId: Identifier,
    newCriteriaVersionId: Identifier,
    cause: z.string().min(1),
  }),
);
const recipeHead = {
  loopNodeId: Identifier,
  recipeId: Identifier,
  revision: z.int().min(1),
  recipeHash: ContentHash,
  criteriaVersionId: Identifier,
};
export const RecipeEvaluated = event(
  'recipe.evaluated',
  z.strictObject({
    ...recipeHead,
    iterationId: Identifier,
    candidateVersionId: Identifier,
    reviewVersionId: Identifier,
    checkReportIds: Ids,
    tree: z
      .string()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
      .nullable(),
    verdict: ReviewVerdict,
  }),
);
export const RecipeStopped = event(
  'recipe.stopped',
  z.strictObject({
    ...recipeHead,
    reason: RecipeStopReason,
    candidateVersionId: Identifier.nullable(),
  }),
);
export const LoopRoundStart = StepStart.extend({
  outsideForkScope: z.literal(true).optional(),
  inputs: z.array(StepStart.shape.inputs.element),
  previousWork: z.array(ContentHash).optional(),
  escalation: z
    .strictObject({ afterRound: z.int().positive(), reason: z.enum(['cap_reached', 'stalled']) })
    .optional(),
});
export type LoopRoundStart = z.infer<typeof LoopRoundStart>;
export const LoopIterationStarted = event(
  'loop.iteration_started',
  z.strictObject({
    loopNodeId: Identifier,
    iterationId: Identifier,
    /** The round of the enclosing Loop this round runs in; absent before nested Loops ran. */
    parentIterationId: Identifier.nullable().optional(),
    no: z.int().min(1),
    pinnedCarryInputs: Ids,
    start: LoopRoundStart.optional(),
    criteriaVersionId: Identifier,
  }),
);
export const LoopIterationFinished = event(
  'loop.iteration_finished',
  z.strictObject({
    loopNodeId: Identifier,
    iterationId: Identifier,
    outcome: z.enum(['pass', 'revise', 'inconclusive', 'cap_reached', 'stalled', 'cancelled']),
    submittedVersionIds: Ids,
  }),
);
const loopEscalation = {
  afterRound: z.int().positive().optional(),
  loopNodeId: Identifier,
  /** The round that reached the limit; it ends as `revise` and the next round opens. */
  iterationId: Identifier,
  reason: z.enum(['cap_reached', 'stalled']),
  /** The Agent nodes in the Loop this changes, for the rest of this entry. */
  nodeIds: z.array(Identifier).min(1).max(1000),
};
/** A Loop's limit policy raised its Agents for more rounds instead of ending (features/team-graph.md). */
export const LoopEscalated = event(
  'loop.escalated',
  z.discriminatedUnion('policy', [
    z.strictObject({
      ...loopEscalation,
      policy: z.literal('raise_reasoning'),
      /** The fixed level each changed node now asks for. */
      levels: z.record(Identifier, ReasoningLevel),
    }),
    z.strictObject({
      ...loopEscalation,
      policy: z.literal('upper_model'),
      modelProfile: Identifier,
    }),
  ]),
);
/** The run's whole breakpoint list after a start or a `set_breakpoints` command. */
export const BreakpointsChanged = event(
  'breakpoints.changed',
  z.strictObject({ nodeIds: z.array(Identifier).max(200) }),
);
export const ApprovalRequested = event(
  'approval.requested',
  z.strictObject({
    joinWorktrees: JoinWorktrees.optional(),
    approvalId: Identifier,
    secretRequest: SecretRequest.optional(),
    kind: z.enum(['final_output', 'user_action', 'route', 'check', 'breakpoint']),
    /** The step a `breakpoint` approval holds before it starts. */
    nodeId: Identifier.optional(),
    /** The connected routes a person may pick for a router that could not choose. */
    routes: z
      .array(z.strictObject({ id: Identifier, label: z.string().min(1) }))
      .min(1)
      .max(20)
      .optional(),
    subjectVersionIds: Ids,
    criteriaVersionId: Identifier.nullable(),
    tool: z
      .strictObject({
        allowScopes: z
          .union([
            z.tuple([z.literal('once')]),
            z.tuple([z.literal('once'), z.literal('conversation')]),
          ])
          .optional(),
        purpose: z.enum(['check', 'lsp', 'tool', 'secret']).optional(),
        executionId: Identifier,
        attemptNo: z.int().min(1),
        effectId: Identifier.optional(),
        toolCallId: Identifier,
        bodyRef: Identifier,
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        grantFingerprint: ContentHash.optional(),
        targetTree: z
          .string()
          .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
          .optional(),
        deadline: z.iso.datetime(),
      })
      .refine(
        (tool) =>
          tool.purpose === 'secret'
            ? tool.effectId !== undefined && tool.grantFingerprint === undefined
            : tool.purpose === 'tool'
              ? tool.effectId === undefined && tool.targetTree === undefined
              : tool.effectId !== undefined &&
                tool.targetTree !== undefined &&
                tool.grantFingerprint === undefined,
        'invalid approval scope',
      )
      .optional(),
  }),
);
export const SecretInjected = event(
  'secret.injected',
  z.strictObject({
    requestId: Identifier.optional(),
    envSlots: SecretEnvSlots,
    outcome: z.literal('provided'),
    injected: z.literal(true),
  }),
);
export const ApprovalResolved = event(
  'approval.resolved',
  z.strictObject({
    approvalId: Identifier,
    secretResponse: SecretResponseRecord.optional(),
    decision: z.enum(['approve', 'reject']),
    actor: Identifier,
    subjectVersionIds: Ids,
    reason: z
      .enum([
        'cancelled',
        'timeout',
        'execution_ended',
        'allowed_for_run',
        'allowed_for_conversation',
      ])
      .optional(),
    /** The route a person picked when approving a `route` approval. */
    routeId: Identifier.optional(),
    scope: z.enum(['once', 'conversation', 'run']).optional(),
  }),
);
/** A Join let one path continue; `any` names the steps of the branches it stopped. */
export const WorkflowJoined = event(
  'workflow.joined',
  z.strictObject({
    splitActivationId: Identifier.optional(),
    winningArmIndex: z.int().nonnegative().optional(),
    nodeId: Identifier,
    policy: z.enum(['all', 'any']),
    iterationId: Identifier.nullable(),
    cancelledNodeIds: z.array(Identifier).max(1000),
  }),
);
const defaultScope = {
  activationId: Identifier,
  nodeId: Identifier,
  iterationId: Identifier.nullable(),
  splitActivationId: Identifier.nullable(),
  armIndex: z.int().nonnegative().nullable(),
  attemptNo: z.int().positive().nullable(),
  controlRevision: Count,
  evidenceRefs: z
    .array(
      z.strictObject({
        kind: z.enum([
          'artifact',
          'review',
          'check',
          'check_result',
          'criteria_before',
          'criteria_after',
        ]),
        id: Identifier,
      }),
    )
    .max(1000),
};
const joinDefault = {
  ...defaultScope,
  site: z.literal('isolated_join'),
  splitActivationId: Identifier,
  operationId: Identifier,
  mergeStatus: z.enum(['clean', 'conflict', 'indeterminate']),
  applyState: z.enum(['applied', 'partial', 'uncertain', 'refused', 'not_attempted']),
  beforeCheckpointId: Identifier.nullable(),
  mergedTreeHash: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .nullable(),
  recoverableArms: z.array(
    z.strictObject({
      armIndex: Count,
      treeHash: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    }),
  ),
  winningArmIndex: Count.nullable(),
};
export const WorkflowDefaultSelected = event(
  'workflow.default_selected',
  z.union([
    z.strictObject({
      ...defaultScope,
      site: z.literal('router'),
      reasonCode: z.literal('router_unresolved'),
      action: z.literal('stop_branch'),
      connectedRouteIds: Ids,
    }),
    z.strictObject({
      ...joinDefault,
      reasonCode: z.literal('join_applied'),
      action: z.literal('apply_and_continue'),
      applyState: z.literal('applied'),
    }),
    z.strictObject({
      ...joinDefault,
      reasonCode: z.enum(['join_conflict', 'join_seal_unconfirmed', 'join_apply_unconfirmed']),
      action: z.literal('stop_branch'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('check'),
      reasonCode: z.literal('check_unverified'),
      action: z.literal('stop_branch'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('review'),
      reasonCode: z.literal('review_recheck_once'),
      action: z.literal('take_revise'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('review'),
      reasonCode: z.literal('review_unverified'),
      action: z.literal('stop_branch'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('criteria'),
      reasonCode: z.literal('criteria_recheck_once'),
      action: z.literal('take_revise'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('criteria'),
      reasonCode: z.literal('criteria_unverified'),
      action: z.literal('stop_branch'),
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('required_task'),
      reasonCode: z.literal('required_child_cancelled'),
      action: z.literal('return_cancelled'),
      confirmationEventId: Identifier,
    }),
    z.strictObject({
      ...defaultScope,
      site: z.literal('required_task'),
      reasonCode: z.literal('required_task_stopped'),
      action: z.literal('stop_branch'),
      confirmationEventId: Identifier,
    }),
  ]),
);
export const WorkflowBranchSelected = event(
  'workflow.branch_selected',
  z
    .strictObject({
      nodeId: Identifier,
      mode: z.enum(['review', 'approval', 'rule', 'router', 'check']),
      iterationId: Identifier.nullable(),
      configRevision: z.int().min(0),
      selectedPort: z.string().min(1).max(128),
      targetNodeId: Identifier.nullable(),
      targetPort: z.enum(['in', 'enter', 'repeat', 'exit']).nullable(),
      reasonCode: z.enum([
        'required_tasks_completed',
        'tasks_unfinished',
        'human_approval',
        'review_verdict',
        'review_checks_failed',
        'criteria_changed',
        'inconclusive_review_approval',
        'review_recheck_once',
        'criteria_recheck_once',
        'external_policy',
        'model_route',
        'human_route',
        'check_verdict',
      ]),
      evidenceRefs: z
        .array(
          z.strictObject({
            kind: z.enum(['artifact', 'review', 'approval', 'check', 'task']),
            id: Identifier,
          }),
        )
        .max(1000),
      executionRefs: z
        .array(z.strictObject({ executionId: Identifier, attemptNo: z.int().min(1) }))
        .max(1000),
    })
    .refine(
      (value) => (value.targetNodeId === null) === (value.targetPort === null),
      'branch destination must be complete',
    ),
);

export const OutputFinalized = event(
  'output.finalized',
  z.strictObject({
    nodeId: Identifier,
    artifactVersionIds: Ids.min(1),
    approvalId: Identifier.nullable(),
  }),
);

// ── Reins ────────────────────────────────────────────────────────────────────
export const DirectiveOrigin = z.enum(['user', 'advice', 'corral']);
export type DirectiveOrigin = z.infer<typeof DirectiveOrigin>;
export const DirectiveAccepted = event(
  'directive.accepted',
  z.strictObject({
    directiveId: Identifier,
    targetExecutionId: Identifier,
    text: z.string().min(1).max(12000),
    /** The delivery actually used: an interrupt the target cannot take is next_request. */
    delivery: z.enum(['next_request', 'interrupt']),
    /** Who made it: the person or an accepted advice (features/reins.md). */
    origin: DirectiveOrigin,
    queueEntry: QueuedDirectiveSource.optional(),
    attachments: TextAttachments.optional(),
  }),
);
export const DirectiveAttached = event(
  'directive.attached',
  z.strictObject({
    directiveId: Identifier,
    contextSnapshotId: Identifier,
    modelCallId: Identifier,
  }),
);
export const DirectiveRequeued = event(
  'directive.requeued',
  z.strictObject({
    directiveId: Identifier,
    modelCallId: Identifier,
    interruptDirectiveId: Identifier,
  }),
);
export const DirectiveDispatched = event(
  'directive.dispatched',
  z.strictObject({
    directiveId: Identifier,
    modelCallId: Identifier,
    executionEpoch: z.int().min(1),
  }),
);
export const DirectiveUndelivered = event(
  'directive.undelivered',
  z.strictObject({
    directiveId: Identifier,
    status: z.enum(['not_delivered', 'expired', 'delivery_unknown']),
    reason: z.string().min(1),
  }),
);
const AdmittedAdvice = {
  adviceId: Identifier,
  observerExecutionId: Identifier,
  targetExecutionId: Identifier,
  severity: AdviceSeverity,
  criterion: z
    .strictObject({ criterionId: AdviceCriterionId, criteriaVersionId: Identifier })
    .optional(),
};
/**
 * A delivered advice's text is in its `advice` directive; a preserved one (its target had ended)
 * is kept for the person in `note`, with no directive.
 */
export const AdviceAdmitted = event(
  'advice.admitted',
  z.discriminatedUnion('delivery', [
    z.strictObject({
      ...AdmittedAdvice,
      delivery: z.enum(['next_request', 'interrupt']),
      directiveId: Identifier,
    }),
    z.strictObject({
      ...AdmittedAdvice,
      delivery: z.literal('preserve'),
      note: z.string().min(1).max(1000),
    }),
  ]),
);
/** A gatekept advice. It never carries the advice's text. */
export const AdviceSuppressed = event(
  'advice.suppressed',
  z.strictObject({
    observerExecutionId: Identifier,
    targetExecutionId: Identifier,
    severity: AdviceSeverity,
    reason: z.enum(['noise', 'duplicate', 'over_budget', 'target_terminal']),
  }),
);
export const PatchCommitted = event(
  'patch.committed',
  z.strictObject({
    patchId: Identifier,
    kind: z.enum(['node_future', 'loop_limit', 'run_limits', 'criteria']),
    scope: z.strictObject({ nodeId: Identifier.nullable() }),
    before: z.record(z.string(), z.unknown()),
    after: z.record(z.string(), z.unknown()),
    controlRevision: z.int().min(1),
  }),
);
export const PatchActivated = event(
  'patch.activated',
  z.union([
    z.strictObject({ patchId: Identifier, executionId: Identifier }),
    z.strictObject({ patchId: Identifier, iterationId: Identifier }),
  ]),
);
export const CancelRequested = event(
  'cancel.requested',
  z.strictObject({ scope: CancelScope, fenceSeq: z.int().min(1), reason: z.string().min(1) }),
);
export const CancelConfirmed = event(
  'cancel.confirmed',
  z.strictObject({ scope: CancelScope, settlementRefs: Ids, forced: z.boolean() }),
);

// ── effects, tools, models, usage ────────────────────────────────────────────
export const EffectAdmitted = event(
  'effect.admitted',
  z.strictObject({
    effectId: Identifier,
    kind: z.enum(['model_request', 'tool', 'spawn']),
    scope: Identifier,
    epoch: z.int().min(1),
    /** The model call a model_request effect admits; null for every other effect. */
    modelCallId: Identifier.nullable(),
  }),
);
export const EffectDispatchObserved = event(
  'effect.dispatch_observed',
  z.strictObject({ effectId: Identifier, providerRequestId: z.string().min(1).nullable() }),
);
export const EffectSettled = event(
  'effect.settled',
  z.strictObject({
    effectId: Identifier,
    outcome: z.enum(['succeeded', 'failed', 'cancelled', 'unknown']),
  }),
);
export const ToolRequested = event(
  'tool.requested',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    parentToolCallId: Identifier.optional(),
    name: z.string().min(1),
    /** Validated arguments; large values are replaced by size and hash. */
    validatedArgs: z.record(z.string(), z.unknown()),
    /** Why the agent made the call, in its words; shown, never part of the arguments. */
    intent: z.string().min(1).max(200).optional(),
  }),
);
export const ToolAllowed = event(
  'tool.allowed',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    policyVersion: z.string().min(1),
    permission: z
      .strictObject({
        decision: z.enum(['allow', 'ask']),
        snapshotHash: ContentHash,
        policyRevision: z.int().min(1),
        descriptorHash: ContentHash,
        argumentsHash: ContentHash,
      })
      .optional(),
  }),
);
export const ToolRuleMatch = z.strictObject({
  policyIndex: z.int().nonnegative(),
  ruleIndex: z.int().nonnegative(),
  displayText: z.string().min(1).max(200).optional(),
});
export type ToolRuleMatch = z.infer<typeof ToolRuleMatch>;
export const ToolGrantTarget = z.strictObject({
  tool: ToolDescriptor.shape.name,
  kind: z.enum([
    'execution',
    'worktree',
    'project_folder',
    'preview',
    'project_tool',
    'image_profile',
    'artifact',
  ]),
  id: Identifier,
  name: z.string().min(1).max(200).optional(),
  argumentsHash: ContentHash,
});
export type ToolGrantTarget = z.infer<typeof ToolGrantTarget>;
export const ConversationGrant = z.strictObject({
  originRunId: Identifier,
  approvalId: Identifier,
  fingerprint: ContentHash,
  target: ToolGrantTarget,
  summary: z.string().min(1).max(200),
  grantedAt: z.iso.datetime(),
});
export type ConversationGrant = z.infer<typeof ConversationGrant>;
export const ExecutionContentEvidence = z.strictObject({
  source: z.enum(['repository', 'personal']),
  digest: ContentHash,
  reviewRef: Identifier,
});
export type ExecutionContentEvidence = z.infer<typeof ExecutionContentEvidence>;
const policyBasis = ResolvedPermissionMode.extend({
  policyVersion: z.enum(['role-allowlist@1', 'role-allowlist@2']),
  harness: z
    .strictObject({ snapshotHash: ContentHash, policyRevision: z.int().positive() })
    .optional(),
});
export const ToolGrantBasis = z.discriminatedUnion('kind', [
  policyBasis.extend({ kind: z.literal('mode') }),
  policyBasis.extend({ kind: z.literal('rule'), matches: z.array(ToolRuleMatch).min(1) }),
  policyBasis.extend({ kind: z.literal('trust') }),
]);
export type ToolGrantBasis = z.infer<typeof ToolGrantBasis>;
const authorization = z.strictObject({
  executionId: Identifier,
  attemptNo: z.int().positive(),
  toolCallId: Identifier,
  fingerprint: ContentHash,
  target: ToolGrantTarget,
  contentEvidence: ExecutionContentEvidence.optional(),
  restorePointUnavailable: RestorePointUnavailable.optional(),
});
export const ToolAuthorized = event(
  'tool.authorized',
  z.union([
    authorization.extend({
      approvalId: Identifier,
      basis: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.enum(['approval', 'run_grant']) }),
        z.strictObject({ kind: z.literal('conversation_grant'), originRunId: Identifier }),
      ]),
    }),
    authorization.extend({
      basis: ToolGrantBasis,
      configRevision: z.int().positive().optional(),
      targetLease: Identifier.optional(),
    }),
  ]),
);
const commonToolReasons = [
  'tool_refused',
  'tool_target_changed',
  'tool_capacity',
  'tool_cancelled',
  'tool_timeout',
  'tool_failed',
  'skipped_untrusted',
] as const;
export const ToolBlockedReason = z.enum([
  ...commonToolReasons,
  'policy_denied',
  'approval_declined',
  'mode_restricted',
  'trust_required',
  'invalid_arguments',
]);
export type ToolBlockedReason = z.infer<typeof ToolBlockedReason>;
export const ToolFinishedReason = z.enum([
  ...commonToolReasons,
  'input_refused',
  'input_response_failed',
  'input_cancelled',
  'input_timeout',
  'check_not_started',
  'check_capacity',
  'termination_unconfirmed',
]);
export type ToolFinishedReason = z.infer<typeof ToolFinishedReason>;
export const ToolBlocked = event(
  'tool.blocked',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    reason: z.string().min(1),
    errorCode: ErrorCode.optional(),
  }),
);
export const ToolStarted = event(
  'tool.started',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    effectId: Identifier,
    management: z.enum(['unmanaged_native', 'driver_reported']).optional(),
  }),
);
export const ToolFinished = event(
  'tool.finished',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    resultRef: Identifier.nullable(),
    error: z.string().min(1).nullable(),
    errorCode: ErrorCode.optional(),
    progressHash: ContentHash.optional(),
    meetingReadPath: MeetingReadPath.optional(),
  }),
);
export const ExternalToolKind = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
]);
export type ExternalToolKind = z.infer<typeof ExternalToolKind>;
export const ExternalPermissionBasis = z.enum(['rule', 'mode', 'person']);
export type ExternalPermissionBasis = z.infer<typeof ExternalPermissionBasis>;
export const ExternalPermissionOutcome = z.enum([
  'allowed',
  'allowed_always',
  'rejected',
  'cancelled',
]);
export type ExternalPermissionOutcome = z.infer<typeof ExternalPermissionOutcome>;
export const ExternalPermissionAnswered = event(
  'external.permission_answered',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier.nullable(),
    kind: ExternalToolKind,
    basis: ExternalPermissionBasis,
    outcome: ExternalPermissionOutcome,
    mode: PermissionMode,
  }),
);
export const ModelRequestPrepared = event(
  'model.request_prepared',
  z.strictObject({
    executionId: Identifier,
    modelCallId: Identifier,
    contextSnapshotId: Identifier,
    observedContextBytes: z
      .int()
      .positive()
      .max(4 * 1024 * 1024)
      .optional(),
    profile: Identifier,
    configRevision: z.int().min(0),
    reasoning: ReasoningResolution.optional(),
    directiveIds: Ids,
    inputArtifactVersionIds: Ids,
    claimReportOffered: z.literal(true).optional(),
  }),
);
export const ModelFinished = event(
  'model.finished',
  z.strictObject({
    preparedInput: PreparedInput.optional(),
    executionId: Identifier,
    modelCallId: Identifier,
    responseRef: Identifier.nullable(),
    progressRef: Identifier.optional(),
    rawUsage: z.record(z.string(), z.unknown()).nullable(),
    normalizedUsage: NormalizedUsage,
    certainty: z.enum(['reported', 'estimated', 'unknown']),
    outputTiming: z.strictObject({ firstTextAt: IsoTime, lastTextAt: IsoTime }).optional(),
    /** The response was cut by an interrupt; the execution went on with the next request. */
    interrupted: z.literal(true).optional(),
    failed: z.literal(true).optional(),
  }),
);
export const ModelUsageReconciled = event(
  'model.usage_reconciled',
  ModelFinished.shape.payload.omit({
    preparedInput: true,
    responseRef: true,
    progressRef: true,
    interrupted: true,
    failed: true,
    outputTiming: true,
  }),
);
/**
 * Usage spent outside the run's model calls: a team chooser call or an image generation.
 * Unknown values are null, never zero; a later record with the same id fills only nulls.
 */
export const UsageRecorded = event(
  'usage.recorded',
  z.discriminatedUnion('kind', [
    z.strictObject({
      usageId: Identifier,
      kind: z.enum(['auto_route', 'image']),
      profileId: Identifier.nullable(),
      inputTokens: Count.nullable(),
      outputTokens: Count.nullable(),
      costMicros: Count.nullable(),
    }),
    z.strictObject({
      usageId: Identifier,
      kind: z.literal('external_acp'),
      profileId: Identifier,
      attemptNo: z.int().positive(),
      inputTokens: Count.nullable(),
      outputTokens: Count.nullable(),
      totalTokens: Count.nullable(),
      costMicros: z.null(),
      unobserved: z.tuple([
        z.literal('model_request_payload'),
        z.literal('provider_cost'),
        z.literal('per_call_permits'),
      ]),
    }),
  ]),
);
export const LimitReached = event(
  'limit.reached',
  z.strictObject({
    limitKind: z.enum(['spawns', 'questions', 'depth', 'loop_iterations', 'no_progress']),
    used: Count,
    max: Count,
  }),
);
export const ObservationLate = event(
  'observation.late',
  z.strictObject({
    originalEventType: z.string().min(1),
    originalRef: Identifier.nullable(),
    whyIgnored: z.string().min(1),
  }),
);

export const HarnessLoaded = event('harness.loaded', HarnessReport.options[0].omit({ ok: true }));
export const HarnessSimulated = event(
  'harness.simulated',
  z.strictObject({ snapshotHash: ContentHash }),
);
export const HarnessToolsUpdated = event(
  'harness.tools_updated',
  HarnessToolsUpdate.omit({ expectedRevision: true }).extend({ revision: z.int().min(2) }),
);
export const HarnessLoadFailed = event(
  'harness.load_failed',
  HarnessReport.options[1].omit({ ok: true }),
);
export const ModelRequestRecorded = event(
  'model.request_recorded',
  ModelRequestRecord.extend({ modelCallId: Identifier, snapshotHash: ContentHash.optional() }),
);
export const ModelPayloadRecorded = event('model.payload_recorded', ProviderPayloadRecord);
export const ModelAttachmentsSent = event('model.attachments_sent', SentAttachments);
export const SkillRead = event(
  'skill.read',
  z.strictObject({
    executionId: Identifier,
    toolCallId: Identifier,
    skillName: Identifier,
    resourceHash: ContentHash,
    path: z.string().min(1).max(4096),
    bodyHash: ContentHash,
  }),
);

const uiTarget = { requestId: Identifier, executionId: Identifier, attemptNo: z.int().min(1) };
export const ExtensionUiRequested = event(
  'extension.ui_requested',
  z.strictObject({
    ...uiTarget,
    kind: z.enum(['select', 'confirm', 'input']),
    bodyRef: Identifier,
    bodyHash: ContentHash,
    deadline: z.iso.datetime(),
  }),
);
export const ExtensionUiAnswered = event(
  'extension.ui_answered',
  z.strictObject({ ...uiTarget, answerRef: Identifier, answerHash: ContentHash }),
);
export const ExtensionUiExpired = event(
  'extension.ui_expired',
  z.strictObject({ ...uiTarget, reason: z.enum(['timeout', 'cancelled', 'execution_ended']) }),
);
export const ExtensionUiNotified = event(
  'extension.ui_notified',
  z.strictObject({
    executionId: Identifier,
    kind: z.enum(['notify', 'status', 'unsupported']),
    key: z.string().min(1).max(100),
    level: z.enum(['info', 'warning', 'error']),
    bodyRef: Identifier,
    bodyHash: ContentHash,
  }),
);

export const UserInputRequested = event(
  'user_input.requested',
  z.strictObject({
    ...uiTarget,
    bodyRef: Identifier,
    schemaHash: ContentHash,
    deadline: z.iso.datetime(),
  }),
);
export const UserInputAnswered = event(
  'user_input.answered',
  z.strictObject({
    ...uiTarget,
    answerRef: Identifier,
    answerHash: ContentHash,
  }),
);
export const UserInputClosed = event(
  'user_input.closed',
  z.strictObject({
    ...uiTarget,
    reason: z.enum(['cancelled', 'execution_ended']),
  }),
);

export const WorkPlanUpdated = event(
  'work_plan.updated',
  z.strictObject({
    scope: z.enum(['execution', 'team']),
    executionId: Identifier,
    attemptNo: z.int().min(1),
    revision: z.int().min(1).max(1000),
    criteriaVersionId: Identifier,
    bodyRef: Identifier,
    bodyHash: ContentHash,
  }),
);
export const ContextCompactionChanged = event(
  'context.compaction_changed',
  CompactionReport.extend({
    executionId: Identifier,
    attemptNo: z.int().min(1),
    phase: z.enum(['queued', 'started', 'completed', 'failed', 'cancelled', 'skipped']),
  }),
);

export const RuntimeCheckpointCreated = event(
  'runtime.checkpoint_created',
  RuntimeCheckpointRecord,
);
export const RuntimeCheckpointSkipped = event(
  'runtime.checkpoint_skipped',
  z.strictObject({ executionId: Identifier, reason: z.enum(['capacity']) }),
);

export const RunEvent = z.discriminatedUnion('type', [
  RuntimeCheckpointCreated,
  RuntimeCheckpointSkipped,
  ContextCompactionChanged,
  SkillRead,
  WorkPlanUpdated,
  UserInputRequested,
  UserInputAnswered,
  UserInputClosed,
  ExtensionUiRequested,
  ExtensionUiAnswered,
  ExtensionUiExpired,
  ExtensionUiNotified,
  HarnessLoaded,
  HarnessSimulated,
  HarnessToolsUpdated,
  HarnessLoadFailed,
  ModelRequestRecorded,
  ModelPayloadRecorded,
  ModelAttachmentsSent,
  RunStarted,
  RunStateChanged,
  RunInterrupted,
  RunRecoveryDecided,
  ExecutionCreated,
  ExecutionStateChanged,
  ExecutionSettled,
  TaskCreated,
  TaskAttemptAssigned,
  TaskSubmitted,
  TaskCompleted,
  QuestionCreated,
  AnswerCommitted,
  MessageClosed,
  ArtifactVersionCreated,
  ArtifactContentReleased,
  ArtifactRead,
  ReviewRecorded,
  RecipeEvaluated,
  RecipeStopped,
  ReviewStale,
  LoopIterationStarted,
  LoopIterationFinished,
  LoopEscalated,
  ApprovalRequested,
  ApprovalResolved,
  SecretInjected,
  BreakpointsChanged,
  DirectiveAccepted,
  DirectiveAttached,
  DirectiveRequeued,
  DirectiveDispatched,
  DirectiveUndelivered,
  AdviceAdmitted,
  AdviceSuppressed,
  PatchCommitted,
  PatchActivated,
  EffectAdmitted,
  EffectDispatchObserved,
  EffectSettled,
  ToolRequested,
  ToolAllowed,
  ToolAuthorized,
  ToolBlocked,
  ToolStarted,
  ToolFinished,
  ExternalPermissionAnswered,
  ModelRequestPrepared,
  ModelFinished,
  ModelUsageReconciled,
  UsageRecorded,
  LimitReached,
  CancelRequested,
  CancelConfirmed,
  ObservationLate,
  event('preview.control_taken', PreviewControlTaken),
  event('preview.control_released', PreviewControlReleased),
  OutputFinalized,
  WorkflowBranchSelected,
  WorkflowDefaultSelected,
  WorkflowJoined,
]);
export type RunEvent = z.infer<typeof RunEvent>;
export type RunEventType = RunEvent['type'];
export type EventOf<T extends RunEventType> = Extract<RunEvent, { type: T }>;
export type EventPayload<T extends RunEventType> = EventOf<T>['payload'];

export const RUN_EVENT_TYPES: readonly RunEventType[] = RunEvent.options.map(
  (option) => option.shape.type.value,
);

/** Transient text delta, never part of the projection. A bounded private display prefix may be saved. */
export interface StreamFrame {
  runId: string;
  modelCallId: string;
  chunkIndex: number;
  text: string;
}

import { ProfileContextPolicy } from './profile-context.ts';
