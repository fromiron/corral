import { z } from 'zod';
import {
  ImageAttachment,
  ImageAttachments,
  TextAttachment,
  TextAttachments,
} from './attachments.ts';
import { AutoModelChoice, AutoRoute } from './auto-team.ts';
import { CorralDefinition, RunInput } from './definition.ts';
import { ContentHash, ExtensionUiValue, HarnessOverrides, PermissionMode } from './harness.ts';
import { Identifier, SchemaVersion } from './ids.ts';
import { MeetingRunOrigin } from './meeting.ts';
import { ReasoningPolicy, RoleRunOverrides } from './reasoning.ts';
import { ConversationSource, SESSION_TITLE_MAX } from './session-continuity.ts';
import { UserAnswers } from './user-input.ts';

// Commands from contracts/command.schema.json. A command is an intent; the Coordinator
// decides whether it becomes events.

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

// A future-node patch must change something; only model profile and prompt are patchable
// (RNS-009: no structure, permission or tool changes during a run).
const nodeFuture = {
  kind: z.literal('node_future'),
  nodeId: Identifier,
  reasoning: ReasoningPolicy.optional(),
};
export const PatchPayload = z.union([
  z.strictObject({
    ...nodeFuture,
    modelProfile: Identifier.optional(),
    prompt: z.string().min(1).optional(),
    reasoning: ReasoningPolicy,
  }),
  z.strictObject({ ...nodeFuture, modelProfile: Identifier, prompt: z.string().min(1).optional() }),
  z.strictObject({ ...nodeFuture, modelProfile: Identifier.optional(), prompt: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('loop_limit'),
    nodeId: Identifier,
    maxIterations: z.int().min(1),
  }),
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
    /** Required when approving a `route` approval, and only then. */
    routeId: Identifier.optional(),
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

/** The step breakpoints of a run: scheduled Agents and Decisions that wait before they start. */
export const Breakpoints = z.array(Identifier).max(200);
export type Breakpoints = z.infer<typeof Breakpoints>;

/** Replace the run's breakpoints; the change applies from the next step that starts. */
export const SetBreakpointsCommand = z.strictObject({
  ...optionalRevision,
  type: z.literal('set_breakpoints'),
  payload: z.strictObject({ nodeIds: Breakpoints }),
});
export type SetBreakpointsCommand = z.infer<typeof SetBreakpointsCommand>;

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
  SetBreakpointsCommand,
]);
export type RunCommand = z.infer<typeof RunCommand>;
export type RunCommandType = RunCommand['type'];

/** POST /runs: start a run from a validated definition snapshot. */
/**
 * Start from a version of an earlier Run: its text is copied into the new brief. The
 * new Run never refers to the old Run's versions.
 */
export const StartFrom = z.strictObject({ runId: Identifier, artifactVersionId: Identifier });
export type StartFrom = z.infer<typeof StartFrom>;

/**
 * Start a new Run at a top-level step of a finished Run of the same session. Earlier steps do not
 * run again: the results the remaining steps read are copied from that Run.
 */
export const ForkFrom = z.strictObject({ runId: Identifier, nodeId: Identifier });
export type ForkFrom = z.infer<typeof ForkFrom>;

export const ForkRequest = z.union([
  ForkFrom,
  ForkFrom.extend({
    files: z.literal('step_start'),
    round: z.int().positive().optional(),
    title: z.string().trim().min(1).max(SESSION_TITLE_MAX),
  }),
]);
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
 * reads files only through the tools its roles already have. A result is copied at this version.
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
  z.strictObject({ kind: z.literal('role'), roleId: Identifier }),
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

const CompareLaunchFields = z.strictObject({
  commandId: Identifier,
  prompt: z.string().trim().min(1).max(20_000),
  mode: z.enum(['mock', 'live']),
  permissionMode: PermissionMode.optional(),
  references: RunReferences.refine(
    (refs) => refs.every((ref) => ref.kind !== 'role'),
    'a comparison takes no role reference',
  ).optional(),
});
export const CompareLaunchRequest = z.union([
  CompareLaunchFields.extend({ modelProfiles: z.array(Identifier).min(2) }),
  CompareLaunchFields.extend({ choices: z.array(AutoModelChoice).min(2) }),
]);
export type CompareLaunchRequest = z.infer<typeof CompareLaunchRequest>;

export const StartRunRequest = z.strictObject({
  permissionMode: PermissionMode.optional(),
  schemaVersion: SchemaVersion,
  commandId: Identifier,
  definition: CorralDefinition,
  mode: z.enum(['mock', 'live']),
  startFrom: StartFrom.optional(),
  /** The work session this run continues; recorded with the run, not in its snapshot. */
  sessionId: Identifier.optional(),
  /** carry the session's turns through an ended run of the same session. */
  conversation: ConversationSource.optional(),
  references: RunReferences.optional(),
  harnessOverrides: HarnessOverrides.optional(),
  roleOverrides: RoleRunOverrides.optional(),
  forkFrom: ForkRequest.optional(),
  breakpoints: Breakpoints.optional(),
  /** The auto choice this run's definition came from; set by the runtime's starter. */
  autoRoute: AutoRoute.optional(),
  /** the session request a conversation start came from, so a resend finds this run. */
  autoRequestHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** one meeting answer. Only the meeting service sets it; HTTP starts refuse it. */
  meeting: MeetingRunOrigin.optional(),
  meetingAcp: z
    .strictObject({
      previous: z.strictObject({ runId: Identifier, brief: z.string() }).optional(),
    })
    .optional(),
  /**
   * Set by the evaluation runner: each role keeps exactly the skills its harness and selection
   * fix, without the other usable library skills (harness-contract.md, "그 밖에 쓸 수 있는 스킬").
   */
  evaluation: z.literal(true).optional(),
  aside: z.literal(true).optional(),
});
export type StartRunRequest = z.infer<typeof StartRunRequest>;

/**
 * POST /api/v1/runs (API-Contract §1): start a run from a saved definition revision. The
 * runtime resolves and snapshots the definition; `input` replaces the saved brief and criteria.
 */
export const CreateRunRequest = z.strictObject({
  permissionMode: PermissionMode.optional(),
  schemaVersion: SchemaVersion,
  commandId: Identifier,
  corralId: Identifier,
  definitionRevision: z.int().min(1),
  input: RunInput.optional(),
  mode: z.enum(['mock', 'live']),
  startFrom: StartFrom.optional(),
  sessionId: Identifier.optional(),
  conversation: ConversationSource.optional(),
  references: RunReferences.optional(),
  harnessOverrides: HarnessOverrides.optional(),
  roleOverrides: RoleRunOverrides.optional(),
  forkFrom: ForkRequest.optional(),
  breakpoints: Breakpoints.optional(),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequest>;
