import {
  AdviceSeverity,
  CompactionReport,
  ContentHash,
  ConversationSummary,
  DirectiveOrigin,
  EffectiveHarnessSnapshot,
  ExtensionUiNotice,
  ExtensionUiRequest,
  ExtensionUiResult,
  HarnessReport,
  HarnessResource,
  HarnessToolsUpdate,
  Identifier,
  ImageInput,
  ItemRef,
  isHarnessMcpTool,
  MAX_SNAPSHOT_RESOURCES,
  McpChallenge,
  MeetingRunOrigin,
  ModelRequestRecord,
  ProtectedContext,
  ProviderPayloadRecord,
  ReasoningCapabilities,
  ReasoningResolution,
  RegisteredMcpServer,
  RequestPreparation,
  ResourcePath,
  RuntimeCheckpointRecord,
  RuntimeCheckpointState,
  RuntimeContext,
  SentAttachments,
  SessionConversation,
  TaskBrief,
  ToolDescriptor,
  WorkAgentNode,
} from '@corral/contracts';
import { z } from 'zod';
import { EndpointSpec } from './endpoint.ts';

// Host ↔ worker frames. Every frame names the protocol version
// and the execution the worker is bound to; the host checks both and drops the worker on any
// mismatch. Nothing the model writes decides which execution or permission a frame belongs to.
// Frames can carry an access token (`permit.apiKey`): they are never logged or stored.

export const PROTOCOL_VERSION = 9;
export const LEGACY_PROTOCOL_VERSION = 8;

const head = {
  protocolVersion: z.literal(LEGACY_PROTOCOL_VERSION),
  executionId: Identifier,
};
const RequestId = z.string().regex(/^req_\d{1,9}$/);
const Text = z.string().max(4 * 1024 * 1024);
const Count = z.int().min(0).nullable();

// Pi drops unavailable names before its authorization hook. Forward only well-formed MCP
// names excluded by this snapshot (all MCP on the core worker) for the host's denial.
// No arguments or executable authorization are needed for an unavailable tool.
export function unavailableMcpProposal(name: string, allowedTools?: readonly string[]) {
  if (
    isHarnessMcpTool(name) &&
    !allowedTools?.includes(name) &&
    ToolDescriptor.shape.name.safeParse(name).success
  )
    return { type: 'authorize_tool', name, args: {} } as const;
}

export const WorkerUsage = z.strictObject({
  inputTokens: Count,
  outputTokens: Count,
  cachedInputTokens: Count,
  reasoningTokens: Count,
});

// ── worker → host ────────────────────────────────────────────────────────────

export const WorkerFrame = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('compaction_report'),
    ...head,
    requestId: RequestId,
    report: CompactionReport,
    summary: ConversationSummary.optional(),
  }),
  z.strictObject({ type: z.literal('ready'), protocolVersion: z.literal(LEGACY_PROTOCOL_VERSION) }),
  z.strictObject({ type: z.literal('get_protected_context'), ...head, requestId: RequestId }),
  z.strictObject({
    type: z.literal('checkpoint_context'),
    ...head,
    requestId: RequestId,
    value: RuntimeContext,
    bytes: z.int().positive().optional(),
  }),
  z.strictObject({
    type: z.literal('prepare_request'),
    ...head,
    requestId: RequestId,
    record: ModelRequestRecord.optional(),
    logicalRequestId: Identifier.optional(),
    retryIndex: z.int().min(0).max(2).optional(),
    ...RequestPreparation.shape,
  }),
  z.strictObject({
    type: z.literal('request_record'),
    ...head,
    requestId: RequestId,
    ...ProviderPayloadRecord.shape,
  }),
  z.strictObject({
    type: z.literal('request_attachments'),
    ...head,
    requestId: RequestId,
    ...SentAttachments.shape,
  }),
  z.strictObject({ type: z.literal('request_dispatched'), ...head, modelCallId: Identifier }),
  z.strictObject({
    type: z.literal('request_not_dispatched'),
    ...head,
    modelCallId: Identifier,
    reason: z.enum(['adapter_refused', 'target_cancelled']),
  }),
  z.strictObject({
    type: z.literal('authorize_tool'),
    ...head,
    requestId: RequestId,
    name: z.string().min(1).max(64),
    args: z.record(z.string(), z.unknown()),
    parentToolCallId: Identifier.optional(),
    intent: z.string().max(2000).optional(),
  }),
  z.strictObject({
    type: z.literal('execute_tool'),
    ...head,
    requestId: RequestId,
    toolCallId: Identifier,
  }),
  z.strictObject({
    type: z.literal('observe'),
    ...head,
    modelCallId: Identifier,
    text: Text,
    usage: WorkerUsage,
    rawUsage: z.record(z.string(), z.unknown()).nullable(),
    /** Cut by an interrupt: interrupted output, and the execution goes on. */
    interrupted: z.literal(true).optional(),
    /** Ended in an error or abort, uncut: partial output, not an answer. */
    failed: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal('stream'),
    ...head,
    modelCallId: Identifier,
    chunkIndex: z.int().min(0),
    text: Text,
  }),
  /** An advisor asks for its next review; the host answers with `review`. */
  z.strictObject({ type: z.literal('next_review'), ...head, requestId: RequestId }),
  z.strictObject({
    type: z.literal('settled'),
    ...head,
    contextPreparationFailed: z.union([z.literal(true), z.literal('input_limit')]).optional(),
    finalTextModelCallId: Identifier.optional(),
    outcome: z.enum(['succeeded', 'failed', 'cancelled']),
    error: z.string().max(500).optional(),
    failure: z
      .strictObject({
        code: z.enum([
          'AUTH',
          'QUOTA',
          'RATE_LIMIT',
          'CONTEXT_OVERFLOW',
          'SERVER',
          'TRANSPORT',
          'CANCELLED',
          'UNKNOWN',
        ]),
        status: z.int().min(100).max(599).nullable(),
        resetAt: z.iso.datetime().nullable(),
        cause: z.enum(['connection_lost', 'no_answer', 'no_response']).optional(),
      })
      .optional(),
  }),
]);
export type WorkerFrame = z.infer<typeof WorkerFrame>;

// ── host → worker ────────────────────────────────────────────────────────────

export const WorkerTool = z.enum([
  'search',
  'read_document',
  'write_artifact',
  'generate_image',
  'preview_file',
  'preview_app',
  'preview_action',
  'list_files',
  'read_file',
  'read_batch',
  'code_graph',
  'recall',
  'write_file',
  'delete_file',
  'move_file',
  'run_command',
  'read_hashline',
  'edit_hashline',
  'submit_result',
  'ask_user',
  'update_plan',
  'report_claims',
  'spawn_subagents',
  'await_tasks',
  'ask',
  'reply',
  'read_artifact',
  'advise',
]);
export type WorkerTool = z.infer<typeof WorkerTool>;

/** The assignments of a working execution; an advisor's is added only to the core start frame. */
const WorkAssignment = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('scheduled') }),
  z.strictObject({ kind: z.literal('delegated'), brief: Text }),
  z.strictObject({
    kind: z.literal('question'),
    questionId: Identifier,
    body: Text,
    reviewArtifactVersionId: Identifier.optional(),
  }),
]);

/** One review an advisor runs a turn on (`AdvisorReviewRequest`). */
export const AdvisorReview = z.strictObject({
  reviewId: Identifier,
  targetExecutionId: Identifier,
  text: Text,
  maxRequests: z.int().min(1).max(64),
});

export const StartFrame = z.strictObject({
  type: z.literal('start'),
  ...head,
  meeting: MeetingRunOrigin.optional(),
  reasoningCapabilities: ReasoningCapabilities.optional(),
  model: z.strictObject({
    contextWindow: z.int().min(1).max(10_000_000).optional(),
    provider: Identifier,
    modelId: z.string().min(1).max(200),
    auth: z.enum(['oauth', 'api_key', 'mock']).optional(),
    /** An OpenAI-compatible endpoint's non-secret definition; absent for pi-ai's own. */
    endpoint: EndpointSpec.optional(),
  }),
  role: z.strictObject({
    name: z.string().min(1),
    prompt: z.string().min(1),
    outputContract: z.string().min(1),
    imageProfile: Identifier.optional(),
    /** the last reply without a tool call is the result. */
    answer: z.literal('final_reply').optional(),
    webSourcesOnly: z.literal(true).optional(),
  }),
  stepInstruction: WorkAgentNode.shape.stepInstruction,
  inputs: z.array(
    z.strictObject({
      name: z.string().min(1),
      artifactVersionId: Identifier.nullable(),
      sourceRef: Identifier.optional(),
      text: Text,
    }),
  ),
  /** The criteria version reviews must name, and the Loop round (null outside a Loop). */
  criteriaVersionId: Identifier,
  taskBrief: TaskBrief.optional(),
  compaction: z
    .strictObject({ reserveTokens: z.int().min(0), keepRecentTokens: z.int().min(0) })
    .optional(),
  resumeContext: RuntimeCheckpointState.optional(),
  /** the session's earlier requests and answers, sent before this assignment. */
  conversation: SessionConversation.optional(),
  images: z.array(ImageInput).max(3).optional(),
  teamPlanOwner: z.boolean().optional(),
  round: z.int().min(1).nullable(),
  item: ItemRef.optional(),
  /** Tools this execution may propose. The host still checks every call. */
  tools: z.array(WorkerTool),
  /**
   * Why the execution exists: its own step, a delegated task, a question to answer, or the
   * reviews of an advisor (features/advisor.md).
   */
  assignment: z.discriminatedUnion('kind', [
    ...WorkAssignment.options,
    // As many as the definition allows; it caps no node count.
    z.strictObject({ kind: z.literal('advisor'), watches: z.array(Identifier).min(1) }),
  ]),
  /** Callable nodes it may delegate to or ask, as named in the definition. */
  delegateTo: z.array(z.strictObject({ nodeId: Identifier, label: z.string() })),
  askTo: z.array(
    z.strictObject({
      nodeId: Identifier,
      label: z.string(),
      delivery: z.literal('parent').optional(),
      artifactReview: z.literal(true).optional(),
    }),
  ),
  replyToChildren: z.boolean().optional(),
});

/** A delivered directive; its origin decides how the worker heads it (features/reins.md). */
const directive = {
  directiveId: Identifier,
  text: Text,
  origin: DirectiveOrigin,
  /** An advice's severity and the advisor role's name, for its heading. */
  advice: z
    .strictObject({
      severity: AdviceSeverity,
      from: z.string().min(1).max(200),
      criterionId: z.string().min(1).max(40).optional(),
    })
    .optional(),
};

export const HostFrame = z.discriminatedUnion('type', [
  StartFrame,
  z.strictObject({ type: z.literal('compact'), ...head, commandId: Identifier }),
  z.strictObject({
    type: z.literal('runtime_checkpoint'),
    ...head,
    requestId: RequestId,
    value: RuntimeCheckpointRecord.nullable(),
  }),
  z.strictObject({
    type: z.literal('protected_context'),
    ...head,
    requestId: RequestId,
    value: ProtectedContext.nullable(),
  }),
  z.strictObject({ type: z.literal('directive'), ...head, ...directive }),
  /** A directive that cuts the model response in flight; a running tool is never cut. */
  z.strictObject({ type: z.literal('interrupt'), ...head, ...directive }),
  z.strictObject({
    type: z.literal('reprepare'),
    ...head,
    requestId: RequestId,
    directives: z.array(z.strictObject(directive)),
  }),
  z.strictObject({ type: z.literal('ack'), ...head, requestId: RequestId }),
  z.strictObject({
    type: z.literal('permit'),
    reasoning: ReasoningResolution.optional(),
    ...head,
    requestId: RequestId,
    modelCallId: Identifier,
    maxOutputTokens: z.int().min(1),
    logicalRequestId: Identifier.optional(),
    retryIndex: z.int().min(0).max(2).optional(),
    sessionId: z.string().min(1).max(256).optional(),
    cacheRetention: z.enum(['none', 'short', 'long']).optional(),
    purpose: z.enum(['turn', 'retry', 'compaction', 'extension']).optional(),
    directives: z.array(z.strictObject(directive)),
    parentQuestions: z
      .array(
        z.strictObject({
          questionId: Identifier,
          senderExecutionId: Identifier,
          body: Text,
          artifactRefs: z.array(Identifier),
          deadline: z.string().min(1),
        }),
      )
      .optional(),
    /** Access token for this request only; refresh tokens never leave the host. */
    apiKey: z.string().min(1).nullable(),
  }),
  z.strictObject({
    type: z.literal('refused'),
    ...head,
    requestId: RequestId,
    reason: z.string().min(1).max(500),
  }),
  z.strictObject({
    type: z.literal('tool_authorization'),
    ...head,
    requestId: RequestId,
    ok: z.boolean(),
    toolCallId: Identifier,
    reason: z.string().max(500).optional(),
  }),
  z.strictObject({
    type: z.literal('tool_result'),
    ...head,
    requestId: RequestId,
    ok: z.boolean(),
    result: z.record(z.string(), z.unknown()).optional(),
    reason: z.string().max(500).optional(),
  }),
  z.strictObject({ type: z.literal('cancel'), ...head, reason: z.string().min(1).max(500) }),
  /** The answer to `next_review`: the next review, or null when the advisor is done. */
  z.strictObject({
    type: z.literal('review'),
    ...head,
    requestId: RequestId,
    review: AdvisorReview.nullable(),
  }),
  /** The review used up its requests: the advisor stops it and asks for the next one. */
  z.strictObject({ type: z.literal('end_review'), ...head, reviewId: Identifier }),
]);
export type HostFrame = z.infer<typeof HostFrame>;
export type StartFrame = z.infer<typeof StartFrame>;

/** Private IPC configuration. Never persisted in run events or exports. */
export const SdkResources = z.strictObject({
  recordMcpDispatch: z.literal(true).optional(),
  recordHookInvocations: z.literal(true).optional(),
  cwd: z.string().min(1).optional(),
  mcp: z
    .array(z.strictObject({ server: RegisteredMcpServer, fingerprint: ContentHash }))
    .max(16)
    .optional(),
  bundles: z
    .array(
      z.strictObject({
        root: z.string().min(1),
        hash: ContentHash,
        currentHash: ContentHash.optional(),
        files: HarnessResource.shape.files,
      }),
    )
    .max(MAX_SNAPSHOT_RESOURCES),
  extensions: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        hash: ContentHash,
        source: z.string().min(1),
        entry: ResourcePath.optional(),
      }),
    )
    .max(64),
  skills: z
    .array(
      z.strictObject({
        name: Identifier,
        description: z.string().max(1000),
        hash: ContentHash,
        entry: ResourcePath,
        mode: z.enum(['auto', 'explicit', 'mandatory']),
        content: z.string().max(64 * 1024),
      }),
    )
    .max(MAX_SNAPSHOT_RESOURCES),
  startupCommands: z.array(z.string().min(1).max(1000)).max(16),
});
export type SdkResources = z.infer<typeof SdkResources>;
const sdkHead = { protocolVersion: z.literal(PROTOCOL_VERSION), executionId: Identifier };
/** An advisor's review frames: the SDK worker never runs an advisor, so it has none of them. */
const ADVISOR_FRAMES: ReadonlySet<string> = new Set(['next_review', 'review', 'end_review']);
export const SdkStartFrame = StartFrame.extend({
  ...sdkHead,
  compaction: z
    .strictObject({ reserveTokens: z.int().min(0), keepRecentTokens: z.int().min(0) })
    .optional(),
  tools: z.array(
    z.union([WorkerTool, z.enum(['read', 'edit', 'write', 'run_check', 'lsp_query'])]),
  ),
  // An advisor starts without a work style, so it only ever runs on the core worker.
  assignment: WorkAssignment,
  harness: EffectiveHarnessSnapshot,
  /** Legacy roles report the full registry; an explicit selection reports only its MCP tools. */
  roleMcpSelection: z.literal(true).optional(),
  resources: SdkResources,
});
export type SdkStartFrame = z.infer<typeof SdkStartFrame>;
export const SdkWorkerFrame = z.union([
  z.strictObject({
    type: z.literal('hook_invoked'),
    ...sdkHead,
    requestId: RequestId,
    hash: ContentHash,
    entry: ResourcePath,
    event: z.literal('session_start'),
  }),
  z.strictObject({
    type: z.literal('mcp_dispatched'),
    ...sdkHead,
    requestId: RequestId,
    serverId: Identifier,
    tool: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,120}$/)
      .optional(),
  }),
  z.strictObject({
    type: z.literal('mcp_authorization'),
    ...sdkHead,
    requestId: RequestId,
    serverId: Identifier,
    challenge: McpChallenge.optional(),
  }),
  z.strictObject({
    type: z.literal('ui_request'),
    ...sdkHead,
    requestId: RequestId,
    request: ExtensionUiRequest,
  }),
  z.strictObject({ type: z.literal('ui_cancel'), ...sdkHead, requestId: RequestId }),
  z.strictObject({
    type: z.literal('ui_notice'),
    ...sdkHead,
    requestId: RequestId,
    notice: ExtensionUiNotice,
  }),
  ...WorkerFrame.options
    .filter((frame) => !ADVISOR_FRAMES.has(frame.shape.type.value))
    .map((frame) => frame.extend({ protocolVersion: z.literal(PROTOCOL_VERSION) })),
  z.strictObject({
    type: z.literal('prepare_request'),
    ...sdkHead,
    requestId: RequestId,
    ...ModelRequestRecord.shape,
    logicalRequestId: Identifier.optional(),
    retryIndex: z.int().min(0).max(2).optional(),
    ...RequestPreparation.shape,
  }),
  z.strictObject({
    type: z.literal('request_dispatched'),
    ...sdkHead,
    requestId: RequestId,
    modelCallId: Identifier,
  }),
  z.strictObject({
    type: z.literal('harness_report'),
    ...sdkHead,
    requestId: RequestId,
    report: HarnessReport,
  }),
  z.strictObject({
    type: z.literal('harness_tools'),
    ...sdkHead,
    requestId: RequestId,
    update: HarnessToolsUpdate,
  }),
  z.strictObject({
    type: z.literal('native_tool_start'),
    ...sdkHead,
    requestId: RequestId,
    toolCallId: Identifier,
    argsHash: ContentHash,
  }),
  z.strictObject({
    type: z.literal('native_tool_finish'),
    ...sdkHead,
    requestId: RequestId,
    toolCallId: Identifier,
    outcome: z.enum(['succeeded', 'failed']),
  }),
]);
export type SdkWorkerFrame = z.infer<typeof SdkWorkerFrame>;
export const SdkHostFrame = z.union([
  z.strictObject({
    type: z.literal('mcp_authorization'),
    ...sdkHead,
    requestId: RequestId,
    token: z.string().max(16000).optional(),
  }),
  z.strictObject({
    type: z.literal('ui_answer'),
    ...sdkHead,
    requestId: RequestId,
    result: ExtensionUiResult,
  }),
  ...HostFrame.options
    .filter(
      (frame) => frame.shape.type.value !== 'start' && !ADVISOR_FRAMES.has(frame.shape.type.value),
    )
    .map((frame) => frame.extend({ protocolVersion: z.literal(PROTOCOL_VERSION) })),
  SdkStartFrame,
]);
export type SdkHostFrame = z.infer<typeof SdkHostFrame>;
