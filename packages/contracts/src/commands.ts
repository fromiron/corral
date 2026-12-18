import { z } from 'zod';
import {
  ImageAttachment,
  ImageAttachments,
  TextAttachment,
  TextAttachments,
} from './attachments.ts';
import { ConversationGoalInput } from './conversation-goal.ts';
import { AdvisorReview, AgentConfig, ExecutionPurpose, RunInput, RunLimits } from './definition.ts';
import { CommandError } from './errors.ts';
import { ContentHash, ExtensionUiValue, HarnessBindingRef, PermissionMode } from './harness.ts';
import { Identifier, SchemaVersion } from './ids.ts';
import { MeetingRunOrigin } from './meeting.ts';
import { ModelChoice } from './model-choice.ts';
import { PlaybookSelection, PlaybookSnapshot, SkillRef } from './playbook.ts';
import { ReasoningPolicy } from './reasoning.ts';
import { ConversationSource, SESSION_TITLE_MAX } from './session-continuity.ts';
import { UserAnswers } from './user-input.ts';

// The Coordinator decides which command intents become committed events.

const base = {
  schemaVersion: SchemaVersion,
  commandId: Identifier,
  runId: Identifier,
};
const ControlRevision = z.int().min(0).max(1_000_000);
/** Optional for steer/pause/resume/cancel; required where a stale view would be harmful. */
const optionalRevision = { ...base, expectedControlRevision: ControlRevision.optional() };
const requiredRevision = { ...base, expectedControlRevision: ControlRevision };

export const STEER_TEXT_MAX = 12_000;

export const SteerCommand = z.strictObject({
  ...optionalRevision,
  type: z.literal('steer'),
  payload: z.strictObject({
    targetExecutionId: Identifier,
    text: z.string().min(1).max(STEER_TEXT_MAX),
    delivery: z.enum(['next_request', 'interrupt']),
    /** Text attachments only, under the same caps as a new request's. */
    attachments: TextAttachments.optional(),
  }),
});
export type SteerCommand = z.infer<typeof SteerCommand>;

export const SteerQueuedEntryCommand = z.strictObject({
  ...base,
  type: z.literal('steer_queued_entry'),
  payload: z.strictObject({
    entryId: Identifier,
    expectedEntryRevision: ContentHash,
    targetExecutionId: Identifier,
    attemptNo: z.int().positive(),
  }),
});
export type SteerQueuedEntryCommand = z.infer<typeof SteerQueuedEntryCommand>;

export const AdviceSeverity = z.enum(['nit', 'concern', 'blocker']);
export const AdviceCriterionId = z.string().min(1).max(40);
export type AdviceSeverity = z.infer<typeof AdviceSeverity>;

/** Sent only by an advisor execution's `advise` tool, never by a person's screen. */
export const SubmitAdviceCommand = z.strictObject({
  ...base,
  type: z.literal('submit_advice'),
  payload: z.strictObject({
    observerExecutionId: Identifier,
    attemptNo: z.int().min(1),
    targetExecutionId: Identifier,
    severity: AdviceSeverity,
    note: z.string().min(1).max(1000),
    criterionId: AdviceCriterionId.optional(),
  }),
});
export type SubmitAdviceCommand = z.infer<typeof SubmitAdviceCommand>;

const RunScope = z.strictObject({ scope: z.literal('run') });

export const PauseCommand = z.strictObject({
  ...optionalRevision,
  type: z.literal('pause'),
  payload: RunScope,
});
export type PauseCommand = z.infer<typeof PauseCommand>;

export const ResumeCommand = z.strictObject({
  ...optionalRevision,
  type: z.literal('resume'),
  payload: RunScope,
});
export type ResumeCommand = z.infer<typeof ResumeCommand>;

export const CancelScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('run') }),
  z.strictObject({ kind: z.literal('execution'), executionId: Identifier }),
  z.strictObject({ kind: z.literal('task'), taskId: Identifier }),
]);
export type CancelScope = z.infer<typeof CancelScope>;

export const CancelCommand = z.strictObject({
  ...optionalRevision,
  type: z.literal('cancel'),
  payload: z.strictObject({ scope: CancelScope, reason: z.string().min(1) }),
});
export type CancelCommand = z.infer<typeof CancelCommand>;

const future = {
  kind: z.literal('execution_future'),
  purpose: ExecutionPurpose.exclude(['check']),
  reasoning: ReasoningPolicy.optional(),
};
export const PatchPayload = z.union([
  z.strictObject({
    ...future,
    modelProfile: Identifier.optional(),
    prompt: z.string().min(1).optional(),
    reasoning: ReasoningPolicy,
  }),
  z.strictObject({ ...future, modelProfile: Identifier, prompt: z.string().min(1).optional() }),
  z.strictObject({ ...future, modelProfile: Identifier.optional(), prompt: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('run_limits'),
    changes: z.strictObject({
      maxSpawns: z.int().min(1).max(32),
    }),
  }),
  z.strictObject({
    kind: z.literal('criteria'),
    meetingItemIds: z.array(Identifier.nullable()).max(20).optional(),
    baseCriteriaVersionId: Identifier,
    criteria: z.array(z.string().min(1)).min(1).max(20),
  }),
]);
export type PatchPayload = z.infer<typeof PatchPayload>;

export const PatchCommand = z.strictObject({
  ...requiredRevision,
  type: z.literal('patch'),
  payload: PatchPayload,
});
export type PatchCommand = z.infer<typeof PatchCommand>;

export const ResolveApprovalCommand = z.strictObject({
  ...requiredRevision,
  type: z.literal('resolve_approval'),
  payload: z.strictObject({
    approvalId: Identifier,
    decision: z.enum(['approve', 'reject']),
    subjectVersionId: Identifier,
    scope: z.enum(['once', 'conversation']).optional(),
  }),
});
export type ResolveApprovalCommand = z.infer<typeof ResolveApprovalCommand>;

export const AnswerExtensionUiCommand = z.strictObject({
  ...requiredRevision,
  type: z.literal('answer_extension_ui'),
  payload: z.strictObject({
    requestId: Identifier,
    executionId: Identifier,
    attemptNo: z.int().min(1),
    value: ExtensionUiValue,
  }),
});
export type AnswerExtensionUiCommand = z.infer<typeof AnswerExtensionUiCommand>;

export const AnswerUserCommand = z.strictObject({
  ...requiredRevision,
  type: z.literal('answer_user'),
  payload: z.strictObject({
    requestId: Identifier,
    executionId: Identifier,
    attemptNo: z.int().min(1),
    schemaHash: ContentHash,
    answers: UserAnswers,
  }),
});
export type AnswerUserCommand = z.infer<typeof AnswerUserCommand>;

export const CompactContextCommand = z.strictObject({
  ...requiredRevision,
  type: z.literal('compact_context'),
  payload: z.strictObject({ executionId: Identifier, attemptNo: z.int().min(1) }),
});
export type CompactContextCommand = z.infer<typeof CompactContextCommand>;

export const RunCommand = z.discriminatedUnion('type', [
  CompactContextCommand,
  AnswerExtensionUiCommand,
  AnswerUserCommand,
  SteerCommand,
  SteerQueuedEntryCommand,
  SubmitAdviceCommand,
  PauseCommand,
  ResumeCommand,
  CancelCommand,
  PatchCommand,
  ResolveApprovalCommand,
]);
export type RunCommand = z.infer<typeof RunCommand>;
export type RunCommandType = RunCommand['type'];

/**
 * Start from a version of an earlier Run: its text is copied into the new brief. The
 * new Run never refers to the old Run's versions.
 */
export const StartFrom = z.strictObject({ runId: Identifier, artifactVersionId: Identifier });
export type StartFrom = z.infer<typeof StartFrom>;

export const ForkRequest = z.strictObject({
  requestId: Identifier,
  files: z.enum(['current', 'request_start']),
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX),
});
export type ForkRequest = z.infer<typeof ForkRequest>;

/** A path inside the work folder: relative, no `..`, no drive or leading slash. */
const ReferencePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !/^([/\\]|[A-Za-z]:)/.test(path) &&
      !path.includes('\\') &&
      !path.split('/').some((part) => part === '..' || part === '.'),
    'a reference path is relative to the work folder',
  );

/**
 * what a person pointed at with `@`. A reference never grants a tool or a path; the run
 * reads files only through the tools already allowed. A result is copied at this version.
 */
export const RunReference = z.discriminatedUnion('kind', [
  ImageAttachment,
  TextAttachment,
  z.strictObject({
    kind: z.literal('file'),
    path: ReferencePath,
    lines: z
      .strictObject({ start: z.int().min(1), end: z.int().min(1) })
      .refine((l) => l.end >= l.start, 'lines end before they start')
      .optional(),
  }),
  z.strictObject({ kind: z.literal('folder'), path: ReferencePath }),
  z.strictObject({ kind: z.literal('result'), runId: Identifier, artifactVersionId: Identifier }),
  z.strictObject({ kind: z.literal('run'), runId: Identifier }),
]);
export type RunReference = z.infer<typeof RunReference>;
export const RunReferences = z
  .array(RunReference)
  .max(20)
  .refine(
    (refs) =>
      TextAttachments.safeParse(refs.filter((ref) => ref.kind === 'text_attachment')).success &&
      ImageAttachments.safeParse(refs.filter((ref) => ref.kind === 'image_attachment')).success,
    'invalid attachment count or duplicates',
  );

export const PlaybookPreference = z.discriminatedUnion('kind', [
  PlaybookSelection.options[0].extend({ reviewer: ModelChoice.optional() }),
  PlaybookSelection.options[1].extend({ reviewer: ModelChoice.optional() }),
]);
export type PlaybookPreference = z.infer<typeof PlaybookPreference>;

export const WorkOptions = z.strictObject({
  choice: ModelChoice,
  mcpTools: AgentConfig.shape.mcpTools,
  editingMode: AgentConfig.shape.editingMode,
  imageProfile: AgentConfig.shape.imageProfile,
  mode: z.enum(['mock', 'live']),
  invokedSkill: SkillRef.optional(),
  harness: HarnessBindingRef.optional(),
  permissionMode: PermissionMode.optional(),
  taskScope: RunInput.shape.taskScope,
  verificationScope: RunInput.shape.verificationScope,
  startFrom: StartFrom.optional(),
  playbook: PlaybookSelection.optional(),
  reviewer: ModelChoice.optional(),
  goal: ConversationGoalInput.optional(),
});
export type WorkOptions = z.infer<typeof WorkOptions>;

export const CompareLaunchRequest = WorkOptions.omit({
  choice: true,
  mcpTools: true,
  goal: true,
  startFrom: true,
}).extend({
  commandId: Identifier,
  prompt: z.string().trim().min(1).max(20_000),
  references: RunReferences.optional(),
  choices: z.array(ModelChoice).min(2),
});
export type CompareLaunchRequest = z.infer<typeof CompareLaunchRequest>;

const commandFields = {
  schemaVersion: SchemaVersion,
  commandId: Identifier,
  sessionId: Identifier.optional(),
  conversation: ConversationSource.optional(),
  references: RunReferences.optional(),
};
export const CreateRunRequest = WorkOptions.extend({
  ...commandFields,
  brief: z.string().trim().min(1).max(20_000),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequest>;

export const RunReadiness = z.strictObject({
  ready: z.boolean(),
  problems: z.array(
    CommandError.pick({ code: true, message: true, reason: true }).extend({ field: z.string() }),
  ),
});
export type RunReadiness = z.infer<typeof RunReadiness>;

export const StartRunRequest = z.strictObject({
  ...commandFields,
  mode: WorkOptions.shape.mode,
  input: RunInput,
  main: AgentConfig,
  limits: RunLimits,
  options: WorkOptions,
  playbook: PlaybookSnapshot.optional(),
  advisor: AgentConfig.optional(),
  advisorReview: AdvisorReview.optional(),
  reviewer: ModelChoice.optional(),
  requestId: Identifier.optional(),
  round: z.int().positive().optional(),
  requestHash: ContentHash.optional(),
  permissionMode: PermissionMode.optional(),
  startFrom: StartFrom.optional(),
  meeting: MeetingRunOrigin.optional(),
  meetingAcp: z
    .strictObject({
      previous: z.strictObject({ runId: Identifier, brief: z.string() }).optional(),
    })
    .optional(),
  evaluation: z.literal(true).optional(),
  aside: z.literal(true).optional(),
});
export type StartRunRequest = z.infer<typeof StartRunRequest>;
