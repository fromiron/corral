import type { ExternalTerminalHandle, ExternalTerminalRequest } from './command-execution.ts';
import type { AdviceSeverity, StartRunRequest } from './commands.ts';
import type { AgentRole, InputBindingKind, ItemRef, TaskBrief } from './definition.ts';
import type { CommandError } from './errors.ts';
import type {
  DirectiveOrigin,
  ExternalPermissionBasis,
  ExternalToolKind,
  ModelProfileSnapshot,
} from './events.ts';
import type {
  CompactionReport,
  EffectiveHarnessSnapshot,
  ExtensionUiNotice,
  ExtensionUiRequest,
  ExtensionUiResult,
  HarnessReport,
  HarnessToolsUpdate,
  ModelRequestRecord,
  PermissionMode,
  ProtectedContext,
  ProviderPayloadRecord,
  SentAttachments,
} from './harness.ts';
import type { MeetingRunOrigin } from './meeting.ts';
import type { RequestPreparation } from './model-requests.ts';
import type { McpChallenge } from './project-tools.ts';
import type { ReasoningResolution } from './reasoning.ts';
import type {
  RuntimeCheckpointRecord,
  RuntimeCheckpointState,
  RuntimeContext,
} from './runtime-checkpoints.ts';
import type { SessionConversation } from './session-continuity.ts';
import type { UserAnswers, UserInputRequest } from './user-input.ts';

// Injectable runtime ports. Types only.

export interface Clock {
  /** Wall time in ISO-8601 UTC, for records. */
  nowIso(): string;
  /** Monotonic milliseconds, for timeouts. */
  monotonicMs(): number;
}

export type IdKind =
  | 'run'
  | 'event'
  | 'task'
  | 'execution'
  | 'model_call'
  | 'context_snapshot'
  | 'directive'
  | 'tool_call'
  | 'artifact'
  | 'artifact_version'
  | 'criteria_version'
  | 'iteration'
  | 'effect'
  | 'question'
  | 'approval'
  | 'decision'
  | 'preparation'
  | 'advice'
  | 'review';

export interface IdFactory {
  next(kind: IdKind): string;
}

/** Deadlines (question timeouts). Injected so tests decide when time passes. */
export interface Scheduler {
  /** Runs `fn` once after `ms`; the returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
  /**
   * Lets other queued work (timers, I/O, commands) run once, without waiting real time: one
   * macrotask. Without it the Coordinator yields with the host's own macrotask.
   */
  turn?(): Promise<void>;
}

// Agent adapter port. Workers never decide domain state;
// every effect goes through the host, which is backed by the Coordinator.

export interface ResolvedInput {
  name: string;
  kind: InputBindingKind;
  artifactVersionId: string | null;
  /** Immutable host input body, readable with read_artifact without claiming artifact authorship. */
  sourceRef?: string;
  text: string;
}

/** Why this execution exists. */
export type Assignment =
  | { kind: 'scheduled' }
  | { kind: 'delegated'; brief: string; parentExecutionId: string }
  | {
      kind: 'question';
      questionId: string;
      body: string;
      askerExecutionId: string;
      reviewArtifactVersionId?: string;
    }
  /** An advisor: it reviews the executions it watches, one review at a time (features/advisor.md). */
  | { kind: 'advisor'; watches: string[] };

/**
 * One review an advisor is woken for: the records of one watched execution since its last review
 * (features/advisor.md, 계약). The review ends when the advisor asks for the next one.
 */
export interface AdvisorReviewRequest {
  reviewId: string;
  /** The watched execution under review; the only one its advice may name. */
  targetExecutionId: string;
  /** The review input, built from the run's public record. */
  text: string;
  /** Model requests this review may make. */
  maxRequests: number;
}

/** A callable node this execution may delegate to or ask (capability links). */
export interface CallableTarget {
  nodeId: string;
  label: string;
  /** This shared consultation target permits an explicit on-request review. */
  artifactReview?: true;
  /** The current parent execution, not a new callable responder. */
  delivery?: 'parent';
}

export interface AgentStartInput {
  workspaceRef?: import('./workspace-ref.ts').WorkspaceRef;
  sessionId?: string;
  /** Host-owned provenance for a conversational response, never inferred from the role. */
  meeting?: MeetingRunOrigin;
  meetingAcp?: StartRunRequest['meetingAcp'];
  resumeContext?: RuntimeCheckpointState;
  /** the session's earlier requests and answers, for an execution given the brief. */
  conversation?: SessionConversation;
  images?: ImageInput[];
  taskBrief?: TaskBrief;
  runId: string;
  executionId: string;
  taskId: string;
  nodeId: string;
  attemptNo: number;
  role: AgentRole;
  /** The executing seat's job in the pinned team, separate from its reusable role. */
  stepInstruction?: string;
  modelProfile: string;
  /** Simulated agents or real model calls; fixed for the whole run. */
  mode: 'mock' | 'live';
  permissionMode?: PermissionMode;
  externalMcpSelection?: NonNullable<EffectiveHarnessSnapshot['projectTools']>;
  /** The model the profile resolved to when the run started (run.started). */
  model: ModelProfileSnapshot;
  /** 0 for scheduled steps; children and responders are one deeper than their caller. */
  depth: number;
  /** The Loop round this execution belongs to (1-based), or null outside a Loop. */
  round: number | null;
  /** The completion criteria version the run works against; reviews must name it. */
  criteriaVersionId: string;
  teamPlanOwner?: boolean;
  assignment: Assignment;
  item?: ItemRef;
  capabilities: {
    delegateTo: CallableTarget[];
    askTo: CallableTarget[];
    replyToChildren?: boolean;
  };
  inputs: ResolvedInput[];
  /** Resolved at Run start, never a mutable profile lookup inside the worker. */
  harness?: EffectiveHarnessSnapshot;
}

export interface DeliveredDirective {
  directiveId: string;
  text: string;
  /** Who made it; a worker wraps each origin in its own heading (features/reins.md). */
  origin: DirectiveOrigin;
  /** An `advice` directive's severity and the advisor role's name, shown to the model. */
  advice?: { severity: AdviceSeverity; from: string; criterionId?: string };
}

/** Agent-originated questions; they never carry human directive or approval authority. */
export interface ParentQuestionMessage {
  questionId: string;
  senderExecutionId: string;
  body: string;
  artifactRefs: string[];
  deadline: string;
}

export interface RequestPermit {
  reasoning?: ReasoningResolution;
  modelCallId: string;
  contextSnapshotId: string;
  profile: string;
  maxOutputTokens: number;
  /** Directives fixed into this request's snapshot, in delivery order. */
  directives: DeliveredDirective[];
  /**
   * Open child questions for this execution that the request context does not hold yet; the
   * worker appends exactly these.
   */
  parentQuestions?: ParentQuestionMessage[];
}

/** Token counts as the provider reported them; null when it did not (never 0 by default). */
export interface ModelUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens?: number | null;
  reasoningTokens?: number | null;
}

export type AgentObservation = {
  kind: 'model_completed';
  modelCallId: string;
  text: string;
  progressText?: string;
  usage: ModelUsage;
  /** Provider usage exactly as reported, when available. */
  rawUsage?: Record<string, unknown>;
  /** The response was cut by an interrupt; its text is interrupted output, not an answer. */
  interrupted?: true;
  /** The response ended in an error or abort, uncut; its text is partial output, not an answer. */
  failed?: true;
};

export interface ToolProposal {
  name: string;
  args: Record<string, unknown>;
  parentToolCallId?: string;
  intent?: string;
}

export type ToolOutcome =
  | { ok: true; toolCallId: string; result: Record<string, unknown> }
  | { ok: false; toolCallId: string; error: CommandError };

export type ToolAuthorization =
  | { ok: true; toolCallId: string }
  | { ok: false; toolCallId: string; error: CommandError };

/** A live piece of model output. A bounded private display prefix may be saved outside the event log. */
export interface TextDelta {
  modelCallId: string;
  chunkIndex: number;
  text: string;
}

export interface ExternalPermissionOption {
  optionId: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface ExternalPermissionRequest {
  toolCallId: string;
  kind: ExternalToolKind;
  command?: string;
  paths: string[];
  options: ExternalPermissionOption[];
  rawInput?: unknown;
  terminal?: ExternalTerminalRequest;
}

export type ExternalPermissionPolicy = (mode: PermissionMode) => 'allow' | 'ask';

export type ExternalPermissionAnswer =
  | {
      outcome: 'allowed' | 'allowed_always' | 'rejected';
      optionId: string;
      basis: ExternalPermissionBasis;
      mode: PermissionMode;
    }
  | { outcome: 'cancelled' };

export type ExternalQuestionAnswer =
  | { outcome: 'answered'; answers: UserAnswers }
  | { outcome: 'cancelled' | 'expired' };

export interface ExternalToolUpdate {
  toolCallId: string;
  phase: 'requested' | 'started' | 'finished';
  kind: ExternalToolKind;
  outcome?: 'succeeded' | 'failed';
  paths?: string[];
  rawInput?: unknown;
}

export interface AgentHost {
  startExternalTerminal?(
    request: ExternalTerminalRequest,
    cancellation?: DecisionCancellation,
  ): Promise<ExternalTerminalHandle>;
  reportExternalTurn?(usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  }): void;
  answerExternalPermission?(
    request: ExternalPermissionRequest,
    policy: ExternalPermissionPolicy,
    cancellation?: DecisionCancellation,
  ): Promise<ExternalPermissionAnswer>;
  askExternalQuestion?(
    request: UserInputRequest,
    cancellation?: DecisionCancellation,
  ): Promise<ExternalQuestionAnswer>;
  reportExternalTool?(update: ExternalToolUpdate): Promise<void>;
  beforeExternalPrompt?(first: boolean): Promise<void>;
  checkpointContext?(
    context: RuntimeContext,
    bytes?: number,
  ): Promise<RuntimeCheckpointRecord | null>;
  protectedContext?(): ProtectedContext;
  reportCompaction?(
    report: CompactionReport,
    summary?: import('./session-continuity.ts').ConversationSummary,
  ): Promise<void>;
  prepareModelRequest(
    record?: ModelRequestRecord,
    preparation?: RequestPreparation,
  ): Promise<RequestPermit>;
  /** SDK-only: unsupported hosts must refuse SDK execution. */
  reportHarness?(report: HarnessReport): Promise<void>;
  simulateHarness?(): Promise<void>;
  updateHarnessTools?(update: HarnessToolsUpdate): Promise<void>;
  mcpAuthorization?(serverId: string, challenge?: McpChallenge): Promise<string | undefined>;
  requestExtensionUi?(
    request: ExtensionUiRequest,
    cancellation?: DecisionCancellation,
  ): Promise<ExtensionUiResult>;
  notifyExtensionUi?(notice: ExtensionUiNotice): Promise<void>;
  recordProviderPayload?(record: ProviderPayloadRecord): Promise<void>;
  recordSentAttachments?(record: SentAttachments): Promise<void>;
  pendingDirectives?(): DeliveredDirective[];
  beginNativeTool?(toolCallId: string, argsHash: string): Promise<void>;
  finishNativeTool?(toolCallId: string, outcome: 'succeeded' | 'failed'): Promise<void>;
  /** Reports local transport dispatch; a prepared request alone is never delivery. */
  modelRequestDispatched?(modelCallId: string): Promise<void>;
  modelRequestNotDispatched?(
    modelCallId: string,
    reason: 'adapter_refused' | 'target_cancelled',
  ): Promise<void>;
  /** Authorizes and runs a tool in one step, for agents without a separate tool phase. */
  invokeTool(proposal: ToolProposal): Promise<ToolOutcome>;
  /** Records the request and decides on it; nothing runs. */
  authorizeTool(proposal: ToolProposal): Promise<ToolAuthorization>;
  /** Runs an authorized call, at most once. Only this records `tool.started`. */
  executeTool(toolCallId: string): Promise<ToolOutcome>;
  observe(observation: AgentObservation): Promise<void>;
  streamText(delta: TextDelta): void;
  /**
   * Advisor executions only. Ends the review in progress, if any, and waits for the next one;
   * null means the advisor is done (the flow ended, or it was cancelled) and should finish.
   */
  nextReview?(): Promise<AdvisorReviewRequest | null>;
}

export interface AgentSettlement {
  automaticRetry?: false;
  interruption?: { kind: import('./run-recovery.ts').TransientInterruption };
  /** Clean final text with no attempted tools; the Coordinator may accept it for a meeting. */
  finalTextModelCallId?: string;
  outcome: 'succeeded' | 'failed' | 'cancelled';
  error?: string;
  usageLimit?: { resetAt: string };
  terminationMode?: 'normal' | 'forced' | 'unconfirmed';
  simulated?: true;
}

export interface AgentHandle {
  requestCompaction?(commandId: string): void;
  cancel(reason: string): Promise<void>;
  waitForSettlement(): Promise<AgentSettlement>;
  pushDirective?(directive: DeliveredDirective): void;
  /** Cuts the model response in flight, if any, so the directive rides the next request. */
  interrupt?(directive: DeliveredDirective): void;
  /**
   * Advisor executions only: the review used up its model requests. The advisor stops that review
   * and asks for the next one; requests it still makes for it are refused.
   */
  endReview?(reviewId: string): void;
}

export interface AgentAdapter {
  start(input: AgentStartInput, host: AgentHost): Promise<AgentHandle>;
}

/** Set when a pending answer is no longer wanted (timeout, cancelled execution, run ended). */
export interface DecisionCancellation {
  readonly aborted: boolean;
  onCancel(fn: () => void): () => void;
}

import type { ImageInput } from './attachments.ts';
