import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { recoverSdkWorkers } from '@corral/adapter-pi';
import {
  hasBackgroundProcessReservations,
  hasOwnedProcessReservations,
} from '@corral/adapter-pi/processes';
import {
  type AgentAdapter,
  ASSISTANT_PROJECT_ID,
  CanvasRegistration,
  CaptureCheckpoint,
  CliImportSelection,
  type Clock,
  CommandError,
  CompareLaunchRequest,
  ComparisonSearch,
  ContentHash,
  ContentSearch,
  ContextPinRequest,
  CreatePrReviewSessionRequest,
  CreateRunRequest,
  CreateSessionWorktree,
  canonicalJson,
  DefineProjectTask,
  DocumentCommand,
  type ErrorCode,
  GitBranchRef,
  type GitCommitMessageProposal,
  GitCommitMessageProposalRequest,
  GitCommitPageQuery,
  GitComparisonQuery,
  GitDiffRequest,
  GitHubDetailQuery,
  GitHubWorkQuery,
  GitOid,
  GitRefPageQuery,
  GitShipQuery,
  GitWriteCommand,
  GoalControl,
  HarnessBindingRef,
  HunkPlanRequest,
  HunkRequest,
  Identifier,
  type IdFactory,
  IMAGE_MAX_BYTES,
  ImageAttachment,
  ImageAttachments,
  ImageInput,
  isHtmlDocument,
  MarkBriefRead,
  MarkSessionUnread,
  MeetingConfig,
  MeetingJudge,
  MessageBranchPoint,
  MessageBranchRequest,
  ModelChoice,
  type ModelProfileSnapshot,
  OpenBranchDraft,
  OpenedSession,
  OpenPullRequest,
  PermissionMode,
  ProjectAutoCaptureDecisionRequestSchema,
  ProjectLifecycleCommand,
  ProjectPullRequestFilter,
  type ProofAuthProfile,
  ProofAutoCaptureRetryRequestSchema,
  ProofCaptureOnceRequest,
  ProofCaptureRequest,
  type PullRequestDraft,
  PullRequestDraftRequest,
  PullRequestImagesConfig,
  PullRequestMergeCommand,
  PullRequestPushCheck,
  type Receipt,
  ReclaimWorktree,
  RefreshPrReviewSessionRequest,
  RestoreCheckpoint,
  ResumeInterruptedWork,
  ResumeRuntimeRequest,
  ReviewDecisionRequest,
  ReviewGuideFileRequest,
  ReviewGuideLocale,
  ReviewGuideRequest,
  ReviewOnce,
  type RunEvent,
  RunInput,
  RunReferences,
  SCHEMA_VERSION,
  type Scheduler,
  SESSION_TITLE_MAX,
  SecretResponseSubmission,
  SessionSearchRequest,
  SetPullRequestWatch,
  SetRecoverySettings,
  SetRunNotificationMode,
  StartFrom,
  StartSnapshotVerification,
  SubSessionRequest,
  TaskStart,
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  TextAttachments,
  TrustSharedConfig,
  UsageQuery,
  WholeCopyApply,
  WorkCommand,
  type WorkReview,
  WorkspaceConfiguration,
  type WorkspaceStatusRequest,
  WorkspaceTarget,
  WorktreeCleanupSettings,
} from '@corral/contracts';
import {
  AnswerLayout,
  asideRun,
  Coordinator,
  canReadArtifactBody,
  createWorkStarter,
  decodeCompletionCursor,
  explainRun,
  exportRunArchive,
  externalTurnViews,
  InProcessTransport,
  type InstallationPolicy,
  isAdviceQuestion,
  locatePrBlock,
  MeetingBots,
  type MeetingBudgetPolicy,
  MeetingBudgets,
  MeetingDecisionsService,
  type MeetingNotesRequest,
  MeetingService,
  mainAgent,
  modelShownNames,
  openRunArchive,
  type ProjectResult,
  parseWorkspaceConfig,
  pendingInteractions,
  planPrBody,
  prBlockDigest,
  queuedSessionCommandId,
  queueEntryRevision,
  queueSubmissionRevision,
  REQUEST_EVENT_TYPES,
  RetiredArchiveFormat,
  redactCredentialsAndPaths,
  SessionAdvisor,
  SessionEntryStart,
  type SessionResult,
  simulatedNote,
  ToolRefusal,
  type WorkSession,
} from '@corral/core';
import {
  BundleBusyError,
  bundledManifest,
  type LocalAiStatus,
  type LocalIntelligence,
} from '@corral/local-intelligence';
import {
  deleteSessionRecords,
  finishSessionCleanup,
  pendingSessionCleanups,
  previewSessionDeletion,
  publishedWorkSessions,
  SqliteCorralRepository,
  SqliteGoalStore,
  SqliteHarnessStore,
  SqliteMeetingBudgetStore,
  SqliteModelAttemptStore,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import type { CredentialStore, MutableModels } from '@earendil-works/pi-ai';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import packageJson from '../package.json' with { type: 'json' };
import { acpSessionStore, externalAgentBinder } from './acp-registry/binder.ts';
import { ExternalAgentCatalogCache } from './acp-registry/catalog.ts';
import { makeAcpMcpTools } from './acp-registry/mcp.ts';
import { acpMeetingNotes } from './acp-registry/meeting-notes.ts';
import type { AgentProber } from './acp-registry/probe.ts';
import { AcpRegistryInstaller, type RegistryInstaller } from './acp-registry/registry-install.ts';
import { registerExternalAgents } from './acp-registry/routes.ts';
import {
  AgentRegistry,
  agentLogin,
  catalogBinding,
  catalogDiscoverer,
  type ExternalAgentCatalogProvider,
} from './acp-registry/service.ts';
import {
  AssistantProfiles,
  guardAssistantProject,
  keepAssistantProject,
  registerAssistantRoutes,
} from './assistant.ts';
import { AssistantProposals, registerAssistantProposalRoutes } from './assistant-proposals.ts';
import { attemptGroups } from './attempt-groups/read.ts';
import { BackgroundChecks } from './background-checks/scheduler.ts';
import { CliStart, startCliRun } from './cli-runs.ts';
import { CliSessionImport, type CliSessionImportOptions } from './cli-session-import.ts';
import { clientErrorHandler } from './client-errors.ts';
import { launchComparison } from './compare-launch.ts';
import { type ContextPinDeps, listGitHubCandidates, pinContext } from './context-pins.ts';
import { ConversationDrafts } from './conversation-drafts.ts';
import { GoalRunner } from './conversation-goals.ts';
import { ConversationSignals } from './conversation-signals.ts';
import { EvidenceRecorder } from './evidence/recorder.ts';
import { PreparationRefusal } from './files/check-preparation.ts';
import { registerDeploymentRoutes } from './files/deployment-routes.ts';
import { registerFileEditRoutes } from './files/edit-routes.ts';
import { gitText } from './files/git.ts';
import { registerGitAdvancedRoutes } from './files/git-advanced-routes.ts';
import { type FffModule, FffPathEngine } from './files/path-engine.ts';
import { killProcessGroup } from './files/process-group.ts';
import { ReviewService } from './files/review.ts';
import { type IntegrationIo, RunIntegrations } from './files/run-integrations.ts';
import { ResultBundles, ResultRefusal } from './files/run-result-bundle.ts';
import {
  type ChangeScope,
  WorkspaceError,
  WorkspaceService,
  type WorktreeView,
} from './files/service.ts';
import { WorktreeSourceError } from './files/source-snapshot.ts';
import { COMMIT_MESSAGE_PROMPT, proposedCommitMessage } from './files/user-git-commit-message.ts';
import { WholeCopyPlanner } from './files/whole-copy-plan.ts';
import { GitHubWork } from './github-work.ts';
import { McpCredentials } from './harness/mcp-credentials.ts';
import { McpService } from './harness/mcp-service.ts';
import { registerHarnessRoutes } from './harness/routes.ts';
import { HarnessService } from './harness/service.ts';
import { SkillQualityService } from './harness/skill-quality.ts';
import { registerSkillQualityRoutes } from './harness/skill-quality-routes.ts';
import { registerHarnessDiff } from './harness-diff/routes.ts';
import { HarnessProposals } from './harness-diff/service.ts';
import { ImageRefusal, ImageStore, normalizeAnswerImage } from './images.ts';
import { ImageProfileStore } from './images-generation/profiles.ts';
import { ImageGenerationService } from './images-generation/service.ts';
import { ImportInput, type InputOptions, InputRegistry } from './inputs.ts';
import { registerCanvas } from './interactive-canvas/service.ts';
import { RunContinuations } from './interrupted-work.ts';
import { meetingBotFile, registerMeetingBotRoutes } from './meeting-bots.ts';
import { MeetingHandoffService, registerMeetingHandoffRoutes } from './meeting-handoffs.ts';
import { installedPets, petSheets, registerMeetingPetRoutes } from './meeting-pets.ts';
import { registerMeetingRoutes } from './meeting-routes.ts';
import { ModelCatalogService } from './models/catalog-service.ts';
import { EndpointModelCache } from './models/endpoint-models.ts';
import { registerModelImportRoutes } from './models/import-routes.ts';
import {
  assertOutsideWorkspace,
  endpointClashes,
  endpointsFrom,
  ModelRegistry,
  type ProfileConfig,
  RegistryError,
  registerEndpoints,
  userConfigDir,
} from './models/index.ts';
import { ProviderQuota, type ProviderQuotaReaders } from './models/provider-quota.ts';
import { usageSummary } from './models/usage-summary.ts';
import { acceptOutsideWork, lastChoice, OutsideWork } from './outside-work.ts';
import { PermissionSettings, registerPermissionSettings } from './permission-settings.ts';
import type { DesktopPreviewBrowser } from './preview/desktop-channel.ts';
import { registerPreviewRoutes } from './preview/routes.ts';
import { PreviewService } from './preview/service.ts';
import { PreviewToolsBroker } from './preview/tools.ts';
import { PTY_INTERACTIVE_ROUTES, registerTerminalRoutes } from './processes/pty-routes.ts';
import { changeProject, projectTasks } from './project-lifecycle.ts';
import { registerProjectRoutes } from './projects/routes.ts';
import {
  currentSuggestionSource,
  PromptSuggestionSource,
  suggestionTurn,
  suggestPrompt,
} from './prompt-suggestion.ts';
import { ProofAuth } from './proof-brief/auth.ts';
import { ProofAuthStore } from './proof-brief/auth-state.ts';
import type { DesktopProofCapture } from './proof-brief/desktop-channel.ts';
import { comparedRun } from './proof-brief/presentation.ts';
import { type ReviewGuideModel, ReviewGuideService } from './proof-brief/review-guide.ts';
import { createScreenRetry } from './proof-brief/screen-retry.ts';
import { ProofBriefService } from './proof-brief/service.ts';
import { warmCapture } from './proof-brief/warm-capture.ts';
import { PrBlockInputs } from './pull-requests/block-inputs.ts';
import { type PrBlockFunctions, PrBodyWriter } from './pull-requests/body.ts';
import { registerPrBodyRoutes } from './pull-requests/body-routes.ts';
import { readPrBodySettings, registerPrBodySettings } from './pull-requests/body-settings.ts';
import { ciLogReader } from './pull-requests/ci-logs.ts';
import { PullRequestDetails } from './pull-requests/detail.ts';
import { recordedRuns } from './pull-requests/evidence.ts';
import { type GhRunner, ghRunner, hasGitHubOrigin, parseGitHubRemote } from './pull-requests/gh.ts';
import { PrImagesError, PullRequestImages } from './pull-requests/images.ts';
import { PullRequestOperations } from './pull-requests/operations.ts';
import { ProjectPullRequests } from './pull-requests/project-list.ts';
import { PULL_REQUEST_SYSTEM_PROMPT, pullRequestPrompt } from './pull-requests/prompt.ts';
import { PrReadError, PrReviewSessions } from './pull-requests/review-sessions.ts';
import { type Ancestor, PullRequestService } from './pull-requests/service.ts';
import { PullRequestWatcher } from './pull-requests/watch.ts';
import { drainRejectedBody } from './rejected-body.ts';
import { ContentReviewRequired } from './repo-config/decisions.ts';
import { FeatureError, missing, registerSharedConfig } from './repo-config/routes.ts';
import { onceResourceCleanup } from './resource-cleanup.ts';
import { createRunFollowups } from './run-followups.ts';
import { RandomIdFactory, systemClock, systemTimers } from './runtime.ts';
import { InputError } from './safe-http.ts';
import { registerScheduleRoutes } from './schedules/routes.ts';
import { ScheduleRuntime } from './schedules/runtime.ts';
import {
  assertLoopback,
  boundaryFor,
  InteractiveRequestLimiter,
  NAVIGATION_READ_ROUTES,
  newBootstrapToken,
  PREVIEW_HEADERS,
  RequestLimiter,
  SECURITY_HEADERS,
  Sessions,
} from './security.ts';
import {
  branchReservationHash,
  prepareBranchSession,
  recoverRequestWorkers,
} from './session-branches.ts';
import { readInboxWaits } from './session-inbox.ts';
import { conversationRun, createSessionQueue } from './session-queue.ts';
import { SessionRecall } from './session-recall.ts';
import { SessionSearch } from './session-search.ts';
import { TITLE_PROMPT, titleMessages, titleTurn } from './session-title.ts';
import { SessionTriage } from './session-triage.ts';
import { boundedSseWriter, flushSseRecord, MAX_SSE_BUFFER_BYTES } from './sse.ts';
import { credentialsDamage, damagedFile, ensurePortFree } from './startup-errors.ts';
import { publishStudio, studioWorkingFolders } from './studio-runtime.ts';
import { openSubSession, recordBranchRequest } from './sub-sessions.ts';
import { beginWorkReview, reviewOnce, reviewTarget } from './work-review.ts';
import {
  configRevision,
  openWorkspaceDatabase,
  prepareWorkspace,
  readWorkspaceConfig,
  writeConfigFields,
  writeModelConfig,
  writeModelContextWindow,
} from './workspace.ts';
import { acquireWorkspaceOwnership } from './workspace-ownership.ts';
import { readWorkspaceStatus, statusForModel } from './workspace-status.ts';
import { WorktreeCleanup } from './worktree-cleanup.ts';

// The local server: REST commands and queries, SSE for committed events,
// and Studio's static files, all on one loopback origin. The Coordinator is the only writer.

const PREVIEW_ROUTE = '/api/v1/runs/:runId/artifact-versions/:versionId/preview';

function defaultWorktreeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const root =
    env.CORRAL_DATA_DIR || join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'corral');
  return join(root, 'playbook-profile', 'worktrees');
}
export interface ServerOptions {
  code?: ConstructorParameters<typeof WorkspaceService>[0]['code'];
  recoveryJobs?: { dispatch(job: { sourceRunId: string; run(): Promise<void> }): void };
  integrationIo?: IntegrationIo;
  cliSessionImport?: CliSessionImportOptions;
  providerQuotaReader?: ProviderQuotaReaders;
  desktopPreviewBrowser?: DesktopPreviewBrowser;
  desktopProofCapture?: DesktopProofCapture;
  proofAuthDirectory?: string;
  externalAgentProber?: AgentProber;
  externalAgentCatalogProvider?: ExternalAgentCatalogProvider;
  acpRegistryInstaller?: RegistryInstaller;
  workspace: string;
  /** The local AI engine for meeting analysis; the server closes it on shutdown. */
  localIntelligence?: LocalIntelligence;
  meetingBudget?: MeetingBudgetPolicy;
  simulatedMeetingNotes?: (request: MeetingNotesRequest) => string;
  reviewGuideModel?: ReviewGuideModel;
  host?: string;
  /** 0 picks a free port. */
  port?: number;
  agents: AgentAdapter;
  clock?: Clock;
  ids?: IdFactory;
  timers?: Scheduler;
  /** Built Studio to serve; omitted when Studio runs elsewhere (Vite dev with a proxy). */
  staticDir?: string;
  /** Normally random; the E2E harness passes one so tests can open a session. */
  bootstrapToken?: string;
  /** Extra Studio origins, such as the Vite dev server. Opt-in only. */
  extraOrigins?: string[];
  /** Real model calls. Without it, every run uses the simulated agents. */
  live?: LiveModels;
  /** Input network injection and explicit bounded search opt-in; credentials stay server-side. */
  inputs?: InputOptions;
  /** Where sessions' git worktrees live; outside every linked folder. */
  worktreeRoot?: string;
  gh?: GhRunner;
  prBlock?: PrBlockFunctions;
  /** Opt-in only for a local launcher; remote and generic servers leave this off. */
  allowSharedDevelopment?: boolean;
  version?: string;
  /**
   * FFF's native module for path search ranking: launchers pass `loadFff`, tests a fake. Without
   * it path search uses only the built-in engine.
   */
  fff?: () => Promise<FffModule>;
  evidence?: { budgetBytes?: number };
}

export interface LiveModels {
  decisionFetch?: typeof fetch;
  /** pi-ai's model catalog, resolving request auth from `credentials`. */
  models: MutableModels;
  credentials: CredentialStore;
  /** The user's config directory holding `credentials`; must be outside the workspace. */
  configDir: string;
  getDeviceId(): string;
  /** Models a subscription sign-in may call (pi-ai's ChatGPT-account catalog for OpenAI). */
  subscriptionModels?: (providerId: string) => ReadonlySet<string> | null;
  /**
   * Requests for model metadata: an endpoint's `/models` and the models.dev catalog. Never a
   * model request. Tests pass one that stays on this computer.
   */
  fetch?: typeof fetch;
  /** The agent adapter for live runs; it asks the registry for each request's token. */
  agents(
    registry: ModelRegistry,
    harnesses: HarnessService,
    workerLeaseDirectory: string,
  ): AgentAdapter;
  /** Profiles when the workspace names none; they follow the available sign-in. */
  defaultProfiles?: () => Promise<ProfileConfig[]>;
}

/** Simulated agents for mock runs, real ones for live runs (fixed per run in its snapshot). */
function routeByMode(
  mock: AgentAdapter,
  live: AgentAdapter | null,
  externalAdapter: AgentAdapter,
): AgentAdapter {
  return {
    start: async (input, host) => {
      if (input.agent.externalAgentId) return externalAdapter.start(input, host);
      if (input.mode === 'mock') {
        if (input.harness) {
          if (!host.simulateHarness) throw new Error('harness simulation is unavailable');
          await host.simulateHarness();
        }
        return mock.start(input, host);
      }
      if (!live) return Promise.reject(new Error('this server has no live model connection'));
      return live.start(input, host);
    },
  };
}

export interface CorralServer {
  closeIfIdle(backupForUpdate?: boolean): Promise<boolean>;
  desktopStorageVersion(): number;
  desktopCanvasTarget(id: string): string | null;
  url: string;
  bootstrapUrl: string;
  policy: InstallationPolicy;
  coordinator: Coordinator;
  saveProofAuthState(input: unknown): Promise<ProofAuthProfile>;
  clearProofAuthStates(projectId: string): void;
  desktopPreviewTarget(
    sessionId: string,
    leaseId: string,
  ): ReturnType<PreviewService['desktopTarget']>;
  desktopPreviewControl(message: unknown): ReturnType<PreviewToolsBroker['desktopControl']>;
  desktopEditorTarget(
    sessionId: string,
    expectedGeneration: number,
    expectedBindingId: string,
  ): ReturnType<WorkspaceService['desktopEditorTarget']>;
  prepareEvaluation(target: {
    projectId: string;
    baseCommit: string;
  }): Promise<{ sessionId: string; baseCommit: string }>;
  close(): Promise<void>;
}

const STATUS: Record<ErrorCode, number> = {
  SCHEMA_INVALID: 400,
  ARCHIVE_FORMAT_RETIRED: 422,
  CAPABILITY_DENIED: 403,
  REPOSITORY_TRUST_REQUIRED: 403,
  MCP_TRUSTED_NATIVE_REQUIRED: 403,
  GIT_AUTHOR_REQUIRED: 422,
  PULL_REQUEST_READ_FAILED: 502,
  GIT_NOT_INSTALLED: 503,
  GIT_CLONE_AUTH_REQUIRED: 403,
  GIT_CLONE_REPOSITORY_NOT_FOUND: 404,
  GIT_CLONE_NETWORK_FAILED: 502,
  GIT_CLONE_DESTINATION_EXISTS: 409,
  GIT_CLONE_DESTINATION_UNWRITABLE: 422,
  GIT_CLONE_CANCELLED: 409,
  GIT_CLONE_TIMEOUT: 504,
  GIT_CLONE_FAILED: 502,
  STALE_CONTROL_REVISION: 409,
  IDEMPOTENCY_CONFLICT: 409,
  COMMAND_NOT_SUPPORTED: 501,
  TARGET_NOT_FOUND: 404,
  TARGET_TERMINAL: 409,
  RUN_ALREADY_ACTIVE: 409,
  REVISION_CONFLICT: 409,
  RESOURCE_CAPACITY: 409,
  CRITERIA_CHANGE_REQUIRES_NEW_RUN: 409,
  APPROVAL_STALE: 409,
  LIMIT_REACHED: 409,
  STORAGE_UNAVAILABLE: 503,
  SESSION_INVALID: 401,
  ORIGIN_REJECTED: 403,
  POLICY_ERROR: 500,
  MODEL_UNAVAILABLE: 502,
  REQUEST_OUTCOME_UNKNOWN: 409,
};

const HEARTBEAT_MS = 15_000;

const EntryState = z.enum(['started', 'queued', 'sent', 'refused', 'undelivered', 'dismissed']);
// Bounded here; the session rules (20 lines of 1 to 200 characters) answer with their reason.
const CriteriaBody = z.array(z.string().max(2_000)).max(100).optional();
const CreateSession = z.strictObject({
  operationId: Identifier.optional(),
  projectId: Identifier,
  title: z.string(),
  autoTitle: z.boolean().optional(),
  objective: z.string().max(20_000).optional(),
  criteria: CriteriaBody,
  /** creates a meeting with these participants. */
  meeting: MeetingConfig.optional(),
});
const DeleteSession = z.strictObject({
  expectedRevision: z.int().min(1),
  copyGeneration: z.int().min(1).optional(),
  lossConfirmation: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
const UpdateSession = z.strictObject({
  title: z.string().optional(),
  objective: z.string().max(20_000).optional(),
  criteria: CriteriaBody,
  choice: ModelChoice.nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  autoStart: z.boolean().optional(),
  advisor: SessionAdvisor.nullable().optional(),
  expectedRevision: z.int().min(1),
});
const EntryRefusal = CommandError.extend({ message: z.string().min(1).max(2000) });
const NewEntry = z.strictObject({
  harness: HarnessBindingRef.optional(),
  permissionMode: PermissionMode.optional(),
  images: ImageAttachments.optional(),
  taskScope: RunInput.shape.taskScope,
  verificationScope: RunInput.shape.verificationScope,
  attachments: TextAttachments.optional(),
  // What the person pointed at with `@`; the repository checks it against the attachments.
  references: RunReferences.optional(),
  intent: z.enum(['next', 'queue', 'steer', 'explain']),
  text: z.string().max(20_000),
  answerLayout: AnswerLayout.optional(),
  state: EntryState,
  runId: Identifier.nullable().optional(),
  executionId: Identifier.nullable().optional(),
  detail: z.string().max(2000).nullable().optional(),
  refusal: EntryRefusal.nullable().optional(),
  commandId: Identifier.nullable().optional(),
  // The start request of a new or next request; the server starts only a `queued` entry with it.
  start: SessionEntryStart.optional(),
  afterSetup: z.literal(true).optional(),
});
const EntryChange = z.strictObject({
  state: EntryState,
  runId: Identifier.nullable().optional(),
  detail: z.string().max(2000).nullable().optional(),
  refusal: EntryRefusal.nullable().optional(),
  dismissal: z
    .strictObject({
      by: z.enum(['person', 'corral']),
      reason: z.enum([
        'removed',
        'edited',
        'another_run_ended',
        'newer_push',
        'base_changed',
        'watch_ended',
      ]),
    })
    .nullable()
    .optional(),
});
const ExplainRequest = z.strictObject({
  commandId: Identifier,
  sessionId: Identifier,
  question: z.string().min(1).max(12_000),
  modelProfile: Identifier,
  mode: z.enum(['mock', 'live']),
  startFrom: StartFrom.optional(),
  aside: z.literal(true).optional(),
});
const SessionRunRequest = CreateRunRequest.extend({ sessionId: Identifier });
const CreateProject = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000).optional(),
});
const UpdateProject = z.strictObject({
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  archived: z.boolean().optional(),
  expectedRevision: z.int().min(1),
});
const fail = (
  reply: FastifyReply,
  code: ErrorCode,
  message: string,
  owner?: CommandError['owner'],
  reason?: string,
) =>
  reply.code(STATUS[code]).send({
    error: {
      code,
      message,
      ...(owner ? { owner } : {}),
      ...(reason ? { reason } : {}),
    } satisfies CommandError,
  });

const receiptStatus = (receipt: Receipt) => {
  if (receipt.error) return STATUS[receipt.error.code];
  return receipt.status === 'queued' || receipt.status === 'accepted' ? 202 : 200;
};

export async function startCorralServer(options: ServerOptions): Promise<CorralServer> {
  assertLoopback(options.host ?? '127.0.0.1');
  const releaseOwnership = acquireWorkspaceOwnership(options.workspace);
  const resources = new AsyncDisposableStack();
  const closeResources = onceResourceCleanup(() => resources.disposeAsync(), releaseOwnership);
  try {
    await ensurePortFree(options.host ?? '127.0.0.1', options.port ?? 0);
    return await createCorralServer(options, resources, closeResources);
  } catch (error) {
    await closeResources();
    const code = (error as { code?: unknown } | null)?.code;
    throw code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB'
      ? damagedFile('.corral-state/corral.db')
      : error;
  }
}

async function createCorralServer(
  options: ServerOptions,
  resources: AsyncDisposableStack,
  closeResources: () => Promise<void>,
): Promise<CorralServer> {
  const local = options.localIntelligence;
  if (local) resources.defer(() => local.close());
  const host = options.host ?? '127.0.0.1';
  assertLoopback(host);
  const workspace = prepareWorkspace(options.workspace);
  const workerLeaseDirectory = join(workspace.root, '.corral-state', 'sdk-workers');
  const clock = options.clock ?? systemClock;
  const cliImport = new CliSessionImport(options.cliSessionImport);
  const ids = options.ids ?? new RandomIdFactory();
  const db = openWorkspaceDatabase(workspace.dbPath);
  const images = new ImageStore(db, clock);
  resources.defer(() => {
    db.close();
  });
  const recoveredWorkers = await recoverRequestWorkers(db, workerLeaseDirectory);
  const corrals = new SqliteCorralRepository(db, { clock });
  keepAssistantProject(db, clock);
  const assistant = new AssistantProfiles(
    join(workspace.root, '.corral-state', 'assistant.json'),
    clock,
  );
  const bots = new MeetingBots(
    meetingBotFile(join(workspace.root, '.corral-state', 'meeting-bots.json')),
    clock,
  );
  const openProjects = db.prepare<[string], { projectId: string; name: string }>(
    `SELECT id AS projectId, name FROM projects
     WHERE archived_at IS NULL AND deleted_at IS NULL AND id<>? ORDER BY updated_at DESC`,
  );
  let proposals: AssistantProposals | null = null;
  const workStatus = (request?: WorkspaceStatusRequest & { sessionId?: string; days?: null }) =>
    readWorkspaceStatus(db, clock.nowIso(), {
      shares: files.sharedDevelopment,
      ...request,
    });
  const backendSessionId = ids.next('run').replace(/^run_/, 'backend_');
  let registry: ModelRegistry | null = null;
  const quotaRevision = (providerId: string) => registry?.quotaRevision(providerId);
  const refreshQuotaRevision = async (providerId: string) => {
    await registry?.refreshQuotaRevision(providerId);
  };
  const providerQuota = new ProviderQuota(
    () => clock.nowIso(),
    options.providerQuotaReader,
    quotaRevision,
    refreshQuotaRevision,
  );
  // models.dev metadata and fetched endpoint lists, both in the user's config directory.
  const modelCatalog = options.live
    ? new ModelCatalogService(
        join(options.live.configDir, 'model-catalog-v1.json'),
        options.live.fetch ?? fetch,
      )
    : null;
  if (options.live) {
    assertOutsideWorkspace(options.live.configDir, workspace.root);
    const endpointModels = new EndpointModelCache(
      join(options.live.configDir, 'endpoint-models-v1.json'),
    );
    // A restart uses the cached lists and sends nothing.
    const endpoints = endpointsFrom(workspace.config.modelProviders, endpointModels);
    registerEndpoints(options.live.models, endpoints);
    registry = new ModelRegistry(
      options.live.models,
      workspace.config.modelProfiles ?? (await options.live.defaultProfiles?.()) ?? [],
      {
        credentials: options.live.credentials,
        ...(options.live.decisionFetch ? { decisionFetch: options.live.decisionFetch } : {}),
        getDeviceId: options.live.getDeviceId,
        ...(options.live.subscriptionModels
          ? { subscriptionModels: options.live.subscriptionModels }
          : {}),
        endpoints,
        modelContextWindows: workspace.config.modelContextWindows ?? [],
        configRevision: workspace.configRevision,
        endpointModels: {
          cache: endpointModels,
          catalog: modelCatalog,
          ...(options.live.fetch ? { fetch: options.live.fetch } : {}),
        },
      },
    );
    const started = registry;
    resources.defer(() => started.close());
    registry.setDisabledModels(workspace.config.disabledModels ?? []);
    await registry.refreshStatus();
    registry.refreshDynamicProviders();
  }
  const store = new SqliteRunStore(db);
  const inputs = new InputRegistry(db, { ...options.inputs, clock });
  // linked folders, session worktrees and the file broker.
  let studioRuntime: ReturnType<typeof publishStudio> | undefined;
  const worktreeRoot = options.worktreeRoot ?? defaultWorktreeRoot();
  let prBlockInputs: PrBlockInputs | null = null;
  const evidence = new EvidenceRecorder({
    db,
    clock,
    onFinished: (runId, sessionId) => void prBlockInputs?.record(runId, sessionId),
    canContinueMeeting: (runId): boolean => {
      const snapshot = coordinator.getRunSnapshot(runId);
      const meeting = snapshot?.meeting;
      return !!(
        snapshot &&
        meeting &&
        coordinator.meetingContinuation(
          runId,
          meeting.sessionId,
          meeting.participantId,
          snapshot.main,
          snapshot.mode,
        )
      );
    },
    dataDir: join(workspace.root, '.corral-state'),
    liveRuns: () => coordinator.hasLiveRuns(),
    ...(options.evidence?.budgetBytes === undefined
      ? {}
      : { budgetBytes: options.evidence.budgetBytes }),
  });
  resources.defer(() => evidence.close());
  const files: WorkspaceService = new WorkspaceService({
    ...(options.code ? { code: options.code } : {}),
    db,
    clock,
    evidence,
    hostId: workspace.id,
    allowSharedDevelopment: options.allowSharedDevelopment,
    worktreeRoot,
    forbidden: [join(workspace.root, '.corral-state'), userConfigDir()],
    beforeBindFolder: (root) => studioRuntime?.exclude(root),
    setup: { ended: (sessionId) => void sessionQueue?.onSetupEnded(sessionId) },
    timers: options.timers ?? systemTimers,
    ...(options.fff
      ? {
          pathEngine: new FffPathEngine({
            load: options.fff,
            clock,
            dataDir: join(workspace.root, '.corral-state', 'path-search'),
          }),
        }
      : {}),
  });
  const now = () => clock.nowIso();
  const newFeatureId = () => ids.next('artifact');
  const externalAgents = new AgentRegistry(db, newFeatureId, now, options.externalAgentProber, {
    installer:
      options.acpRegistryInstaller ??
      new AcpRegistryInstaller(join(options.live?.configDir ?? userConfigDir(), 'acp-registry')),
    login: agentLogin(killProcessGroup),
    cache: new ExternalAgentCatalogCache(
      join(options.live?.configDir ?? userConfigDir(), 'external-agent-catalog-v1.json'),
    ),
    discover: catalogDiscoverer(options.externalAgentCatalogProvider),
    workspace: workspace.root,
    binding: catalogBinding(options.externalAgentCatalogProvider),
  });
  resources.defer(() => files.dispose());
  resources.defer(() => externalAgents.close());
  const backgroundChecks = new BackgroundChecks({
    db,
    files,
    clock,
    timers: options.timers ?? systemTimers,
    liveRuns: () => coordinator.hasLiveRuns(),
  });
  resources.defer(() => backgroundChecks.close());
  const protectedRuns = (): readonly string[] => [];
  files.confirmWorkerRecovery(protectedRuns());
  await files.recoverRetiredLanguageProcesses();

  const privateProofRoot =
    options.proofAuthDirectory ??
    join(
      options.live?.configDir ?? userConfigDir(),
      'proof',
      createHash('sha256')
        .update(JSON.stringify([workspace.root, workspace.id]))
        .digest('hex'),
    );
  assertOutsideWorkspace(privateProofRoot, workspace.root);
  const testLogins = new ProofAuthStore(join(privateProofRoot, 'profiles'), () =>
    Date.parse(clock.nowIso()),
  );
  const proofAuth = new ProofAuth(db, files, testLogins);
  const previews: PreviewService = new PreviewService({
    ...(options.desktopPreviewBrowser ? { desktopBrowser: options.desktopPreviewBrowser } : {}),
    now,
    observeControl: (runId, observation) => coordinator.observePreviewControl(runId, observation),
    candidates: files.previewCandidates,
    operationCompletion: (id, sessionId, kind) =>
      files.previewProcessCompletion(id, sessionId, kind),
    readSnapshot: (_sessionId, runId, path) => files.readPreviewSnapshot(runId, path),
    attestConnection: (sessionId, operationId, port, peerPort, kind) =>
      files.attestCommandConnection(sessionId, operationId, port, peerPort, kind),
    // A Run's command, or a person's development task, which has no Run.
    operationRun: async (sessionId, operationId, kind) => {
      if (kind === 'terminal') {
        if (files.terminals.completion(sessionId, operationId)) return undefined;
        throw new WorkspaceError('TARGET_NOT_FOUND', 'The preview terminal is not running');
      }
      const operation = files.listCommands(sessionId).find((item) => item.id === operationId);
      if (kind !== 'task' && operation?.state === 'running') return operation.run_id;
      if (kind !== 'command' && files.userTaskRunning(sessionId, operationId)) return undefined;
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the preview process is not running');
    },
    resolveRoot: async (sessionId, runId, workspaceRef) => {
      if (
        !(await corrals.getSession(sessionId)) ||
        (runId && files.sessionOfRun(runId) !== sessionId)
      )
        throw new WorkspaceError('TARGET_NOT_FOUND', 'the preview session or run is unavailable');
      return files.resolvePreviewRoot(sessionId, runId, workspaceRef);
    },
  });
  resources.defer(() => previews.dispose());
  const screenProposals = process.env.CORRAL_SCREEN_PROPOSALS !== '0';
  const previewTools = new PreviewToolsBroker(previews, {
    proof: { db, clock, screenProposals },
    privateDirectory: join(privateProofRoot, 'previews'),
    sessionOfRun: (runId) => files.sessionOfRun(runId),
    directory: join(workspace.root, '.corral-state', 'previews'),
  });
  resources.defer(() => previewTools.dispose());

  const review = new ReviewService({ db, clock, files });
  const mcpConfigDir = options.live?.configDir ?? userConfigDir();
  assertOutsideWorkspace(mcpConfigDir, workspace.root);
  const mcpCredentials = new McpCredentials({
    directory: join(mcpConfigDir, 'mcp', createHash('sha256').update(workspace.root).digest('hex')),
  });
  resources.defer(() => mcpCredentials.dispose());
  const mcp = new McpService(files, mcpCredentials, {
    store: new SqliteHarnessStore(db, clock),
    clock,
    leaseDirectory: workerLeaseDirectory,
  });
  resources.defer(() => mcp.cancelProbe());
  const external = externalAgentBinder(
    externalAgents,
    files,
    acpSessionStore(db, now),
    killProcessGroup,
    makeAcpMcpTools(mcp, workerLeaseDirectory),
    options.timers ?? systemTimers,
  );
  resources.defer(() => external.close());
  const harnesses = new HarnessService({
    mcp,
    db,
    clock,
    root: join(workspace.root, '.corral-state', 'harness'),
    warn: (message) => console.warn(message),
  });
  resources.defer(() => harnesses.dispose());
  // Bundled packs are installed before the first request; a pack that fails does not stop start.
  await harnesses.installBuiltins();

  const modelAttempts = new SqliteModelAttemptStore(db);
  modelAttempts.recoverInterrupted(clock.nowIso());
  await options.live?.credentials.list().catch((error: unknown) => {
    const damage = credentialsDamage(error);
    if (damage) console.warn(damage.message);
  });
  const imageProfiles = new ImageProfileStore(db, () => registry);
  const imageGeneration = new ImageGenerationService(
    db,
    async (id) => imageProfiles.resolve(id),
    () => clock.nowIso(),
    fetch,
    modelAttempts,
  );
  imageGeneration.cleanupOrphans();
  let sessionQueue: ReturnType<typeof createSessionQueue> | null = null;
  const permissionSettings = new PermissionSettings(db);
  const drafts = new ConversationDrafts(
    db,
    clock,
    store,
    files,
    images,
    workspace.policy.maxArtifactBytes,
  );
  let restartClosing = false;
  const continuations = new RunContinuations(
    db,
    (id) => corrals.session(id),
    protectedRuns,
    () => !restartClosing,
    options.recoveryJobs?.dispatch ??
      ((job) => {
        void job.run().catch(() => {});
      }),
  );
  let goalRunner: GoalRunner | undefined;
  let scheduleRuntime: ScheduleRuntime | undefined;
  const meetingBudgets = new MeetingBudgets(
    new SqliteMeetingBudgetStore(db),
    options.meetingBudget,
  );
  const recall = new SessionRecall(db, local?.engine, options.timers ?? systemTimers);
  evidence.start();
  const coordinator = new Coordinator({
    screenProposals,
    observeScreens: screenProposals
      ? warmCapture({
          db,
          files,
          clock,
          previews: previewTools,
          timers: options.timers ?? systemTimers,
          desktop: options.desktopProofCapture,
          directory: join(privateProofRoot, 'warm-captures'),
        })
      : undefined,
    recall: recall.search.bind(recall),
    workspaceStatus: (request) =>
      statusForModel(workStatus(request), openProjects.all(ASSISTANT_PROJECT_ID), bots.list().bots),
    propose: (request, asker) =>
      proposals?.propose(request, asker) ?? { problem: 'proposals are not ready yet' },
    ciLogs: ciLogReader({
      watched: (sessionId) => pullRequestWatch?.bodyTarget(sessionId) ?? null,
      details: () => prDetails,
    }),
    meetingBudgets,
    continuations,
    goalStore: new SqliteGoalStore(db),
    judgeGoal: (work) => goalRunner?.judge(work),
    reviewWork: (work, attempt) =>
      beginWorkReview(
        {
          coordinator,
          registry,
          files,
          attempts: modelAttempts,
          timers: options.timers ?? systemTimers,
        },
        work,
        attempt,
      ),
    draftConversation: drafts.context,
    queueSteering: {
      readSession: (id) => corrals.session(id),
      writeSession: (session) => {
        corrals.saveSession({ ok: true, session });
      },
      startPending: (id) => pendingStarts.has(id),
    },
    permissionDefaults: permissionSettings.defaults,
    comparisonPermission: permissionSettings.comparisonPermission,
    evidence,
    ...createRunFollowups({
      evidence,
      backgroundChecks,
      cancelCaptures: (sessionId) => files.cancelCaptures?.({ sessionId }),
      goalEnded: (id) => goalRunner?.ended(id),
      queueEnded: (id) => sessionQueue?.onRunEnded(id),
      findRunSummary: (id) => coordinator.findRunSummary(id),
      refreshWatch: (id) => pullRequestWatch?.onRunEnded(id),
      nameAfterAnswer,
    }),
    compareChecks: (work) => backgroundChecks.compareStart(work),
    failedCheckOutput: (check) => files.runEndEvidence.failedCheckOutput(check),
    workChecks: (projection, tree, selection, final) =>
      files.runEndEvidence.selectedChecks(projection, tree, selection, final),
    onWorkEnded: (work) => {
      scheduleRuntime?.workEnded(work.requestId);
      if (work.sessionId) void sessionQueue?.onEntryQueued(work.sessionId);
    },
    guardWorkTarget: async (work, commit) => {
      if (!work.sessionId) return { status: 'current', value: commit() };
      const evidence = await files.runEndEvidence.readRunEndEvidence({
        sessionId: work.sessionId,
        runId: work.currentRunId,
      });
      if (!evidence.observationId)
        return files.sessionFiles(work.sessionId).mode === 'none' && !work.target?.tree
          ? { status: 'current', value: commit() }
          : { status: 'unavailable' };
      if (evidence.endTree !== (work.target?.tree ?? null)) return { status: 'target_changed' };
      return files.runEndEvidence.withCurrentRunEndTarget(evidence.observationId, commit);
    },
    onDirectivesExpired: (runId, projection) =>
      void sessionQueue?.onDirectivesExpired(runId, projection),
    previewTools,
    imageGeneration: {
      read: (runId, versionId) => {
        const stored = imageGeneration.read(runId, versionId);
        if (!stored) return null;
        const image = ImageInput.safeParse({
          kind: 'image_attachment',
          imageId: versionId,
          name: 'generated.png',
          mime: stored.media.mime,
          bytes: stored.media.bytes,
          width: stored.media.width,
          height: stored.media.height,
          sha256: stored.media.sha256,
          data: stored.bytes.toString('base64'),
        });
        return image.success ? image.data : null;
      },
      resolve: (id) => imageProfiles.resolve(id)?.profile ?? null,
      generate: (owner, args, profile, cancellation, references, dispatch) =>
        imageGeneration.generate(owner, args, cancellation, profile, references, dispatch),
    },
    branchReservationHash: branchReservationHash(db),
    runtimeRecovery: {
      requestSourceState: (source, unconfirmed) =>
        recoveredWorkers(source, unconfirmed, protectedRuns),
      confirm: async () => {
        await recoverSdkWorkers(workerLeaseDirectory);
        files.confirmWorkerRecovery(protectedRuns());
      },
    },
    images,
    normalizeAnswerImage,
    clock,
    ids,
    timers: options.timers ?? systemTimers,
    admitExternalAgents: external.admit,
    externalContinuationTarget: (role) => {
      if (!role.externalAgentId) return null;
      try {
        const agent = externalAgents.get(role.externalAgentId);
        return { id: agent.agentId, label: agent.name, preset: agent.preset };
      } catch {
        return null;
      }
    },
    importedHistory: (sessionId) => corrals.importedHistory(sessionId),
    agents: routeByMode(
      options.agents,
      registry && options.live
        ? options.live.agents(registry, harnesses, workerLeaseDirectory)
        : null,
      external.adapter,
    ),
    ...(registry ? { models: registry } : {}),
    store,
    tools: inputs,
    files,
    harnesses,
    policy: workspace.policy,
    sessionId: backendSessionId,
  });
  resources.defer(() => coordinator.closeSecretRequests());
  registry?.configureRequests({
    store: modelAttempts,
    quotaRevision,
    onResponseHeaders: (providerId, headers, at, revision) =>
      providerQuota.observe(providerId, headers, at, revision),
    acquire: (signal) => coordinator.acquireAuxiliaryModelSlot(signal),
    adopt: (intent) => coordinator.adoptModelSlot(intent),
    now: () => new Date(clock.nowIso()),
  });
  // meeting rounds start each answer as its own Run through the same Coordinator.
  const meetings = new MeetingService({
    meetingBudgets,
    ...(registry
      ? {
          judgeParticipants: (request) => registry.judgeParticipants(request),
          judgeNotes: (request, judge, signal, reserve) =>
            registry.judgeNotes(request, judge, signal, reserve, local?.meeting.rankNotes),
        }
      : {}),
    meetingReadsAllowed: (id) => files.meetingReadsAllowed(id),
    webSearch: inputs.webSearchEnabled,
    ...(local
      ? {
          selectParticipants: (input: import('@corral/contracts').MeetingSelectionInput) =>
            local.meeting.select(input),
        }
      : {}),
    continuation: (runId, sessionId, participantId, agent, mode) =>
      coordinator.meetingContinuation(runId, sessionId, participantId, agent, mode),
    modelNames: (profileId) => {
      const shown = registry?.shownModel(profileId);
      return shown ? modelShownNames(shown) : [];
    },
    ...(registry || options.simulatedMeetingNotes
      ? {
          takeNotes: async (request, cancellation, reserve) => {
            if (request.mode !== 'live')
              return simulatedNote(reserve, request, options.simulatedMeetingNotes);
            if (!registry) return null;
            if (request.externalAgent) {
              const release = await coordinator.acquireAuxiliaryModelSlot(cancellation);
              try {
                return await acpMeetingNotes(external.adapter, request, cancellation, reserve);
              } finally {
                release();
              }
            }
            const stop = new AbortController();
            const off = cancellation.onCancel(() => stop.abort());
            try {
              const answer = await registry.requestOneText(
                {
                  systemPrompt: request.systemPrompt,
                  content: request.content,
                  operationId: `meeting_notes_${request.roundId}`,
                  sessionId: request.sessionId,
                  onDispatch: reserve,
                  profileId: request.modelProfile,
                  ...(request.reasoning ? { reasoning: request.reasoning } : {}),
                  exactProfile: true,
                },
                stop.signal,
              );
              if (!answer.ok) throw new Error(answer.code);
              return answer.text;
            } finally {
              off();
            }
          },
        }
      : {}),
    random: Math.random,
    repository: corrals,
    transport: new InProcessTransport(coordinator),
    clock,
    newRoundId: () => `round_${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
  });
  const meetingDecisions = new MeetingDecisionsService({
    transport: new InProcessTransport(coordinator),
    repository: corrals,
    clock,
    newDecisionId: () => `decision_${crypto.randomUUID().replaceAll('-', '')}`,
  });

  const token = options.bootstrapToken ?? newBootstrapToken();
  let port = options.port ?? 0;
  // Cookies share a host across ports; each listener must have its own name.
  const sessions = new Sessions(token, () => `corral_session_${port}`);
  const boundary = boundaryFor(() => port, options.extraOrigins);
  const streams = new Set<() => void>();
  const limiter = new RequestLimiter(() => clock.monotonicMs());
  const terminalLimiter = new InteractiveRequestLimiter(() => clock.monotonicMs());

  const requestTimeoutMs = 30_000;
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    requestTimeout: requestTimeoutMs,
    forceCloseConnections: true,
    return503OnClosing: true,
    clientErrorHandler,
  });
  resources.defer(() => app.close());
  const mutations = new Set<FastifyRequest>();
  const handling = new WeakSet<FastifyRequest>();
  app.addHook('onResponse', async (request) => {
    mutations.delete(request);
  });
  app.addHook('preHandler', async (request) => {
    handling.add(request);
  });

  app.addHook('onRequest', async (request, reply) => {
    if (restartClosing)
      return reply
        .code(503)
        .send({ error: { code: 'STORAGE_UNAVAILABLE', message: 'The server is restarting.' } });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      mutations.add(request);
      request.raw.once('aborted', () => {
        if (!handling.has(request)) mutations.delete(request);
      });
    }
    if (!boundary.hostAllowed(request.headers.host)) {
      return fail(reply, 'ORIGIN_REJECTED', 'this host name is not served here');
    }
    const origin = request.headers.origin;
    const safe = request.method === 'GET' || request.method === 'HEAD';
    if ((origin !== undefined || !safe) && !boundary.originAllowed(origin)) {
      return fail(reply, 'ORIGIN_REJECTED', 'requests must come from Studio');
    }
    const path = request.routeOptions.url ?? request.url.split('?')[0] ?? '';
    if (path.startsWith('/api/')) {
      const queryKeys = Object.keys(request.query ?? {});
      if (queryKeys.some((key) => /token|key|secret|authorization|password/i.test(key))) {
        return fail(reply, 'SCHEMA_INVALID', 'credentials are not accepted in query strings');
      }
      const interactive = request.method === 'POST' && PTY_INTERACTIVE_ROUTES.includes(path);
      const navigation =
        request.method === 'GET' &&
        NAVIGATION_READ_ROUTES.has(path) &&
        sessions.valid(request.headers.cookie);
      if (!interactive && !limiter.allow(navigation ? 'navigation' : safe ? 'read' : 'write')) {
        return reply
          .header('retry-after', '60')
          .code(429)
          .send({
            error: {
              code: 'LIMIT_REACHED',
              reason: 'local_rate_limit',
              message: 'local request rate exceeded',
            },
          });
      }
    }
    const open = path === '/api/v1/health' || (path === '/api/v1/session' && !safe);
    if (path.startsWith('/api/') && !open && !sessions.valid(request.headers.cookie)) {
      return fail(reply, 'SESSION_INVALID', 'open the link printed by the Corral server');
    }
    if (
      path.startsWith('/api/') &&
      !open &&
      !safe &&
      !sessions.validCsrf(request.headers.cookie, request.headers['x-corral-csrf'])
    ) {
      return fail(reply, 'ORIGIN_REJECTED', 'a session CSRF token is required');
    }
  });
  app.addHook('preHandler', async (request, reply) => {
    const params = request.params as
      | { id?: unknown; sessionId?: unknown; runId?: unknown }
      | undefined;
    const body = request.body as
      | { sessionId?: unknown; target?: { sessionId?: unknown } }
      | undefined;
    const targets = [params?.sessionId, body?.sessionId, body?.target?.sessionId];
    if (request.routeOptions.url?.startsWith('/api/v1/sessions/:id')) targets.push(params?.id);
    if (targets.some((id) => typeof id === 'string' && drafts.preparing(id)))
      return fail(reply, 'TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
  });
  guardAssistantProject(app);
  app.addHook('onSend', async (request, reply, payload) => {
    const headers =
      request.routeOptions.url === PREVIEW_ROUTE && reply.statusCode === 200
        ? PREVIEW_HEADERS
        : SECURITY_HEADERS;
    for (const [name, value] of Object.entries(headers)) reply.header(name, value);
    return payload;
  });
  app.setErrorHandler(async (error: { statusCode?: number; code?: string }, request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      // Closing with unread upload bytes can reset TCP before the client receives 413.
      // Discard within bounded byte/time allowances; never parse or retain rejected data.
      const drained = await drainRejectedBody(request.raw, {
        bodyLimit: request.routeOptions.bodyLimit,
        requestTimeoutMs,
        elapsedMs: reply.elapsedTime,
      });
      if (drained !== 'drained') {
        reply.hijack();
        reply.raw.destroy();
        mutations.delete(request);
        return;
      }
    }
    if (error.statusCode === 413)
      return reply.code(413).send({
        error: { code: 'SCHEMA_INVALID', message: 'request body exceeds its size limit' },
      });
    if (error.statusCode && error.statusCode < 500) {
      return fail(reply, 'SCHEMA_INVALID', 'the request body could not be read');
    }
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'internal error' } });
  });

  // ── session ────────────────────────────────────────────────────────────────
  app.get('/api/v1/health', async () => ({
    ok: true,
    studio: studioPage !== null,
    schemaVersion: SCHEMA_VERSION,
    version: options.version ?? packageJson.version,
    backendSessionId,
    workspaceId: workspace.id,
    live: registry !== null,
    pathEngine: await files.pathEngineStatus(),
    // Whether this host shares the Paddock (workbench.md 공유 개발 모드).
    sharedDevelopment: files.sharedDevelopment,
  }));
  // Stored with the workspace so a new loopback port does not reset an explicit choice.
  const modeChoices = z.record(z.string().min(1).max(512), z.enum(['mock', 'live']));
  const modesPath = join(workspace.root, '.corral-state', 'run-modes.json');
  const readModes = (): Record<string, 'mock' | 'live'> => {
    try {
      return modeChoices.parse(JSON.parse(readFileSync(modesPath, 'utf8')));
    } catch {
      return {};
    }
  };
  app.get('/api/v1/run-modes', async () => ({ workspaceId: workspace.id, modes: readModes() }));
  app.put('/api/v1/run-modes', async (request, reply) => {
    const choice = z
      .strictObject({ key: z.string().min(1).max(512), mode: z.enum(['mock', 'live']) })
      .safeParse(request.body);
    if (!choice.success) return fail(reply, 'SCHEMA_INVALID', 'invalid run mode selection');
    const modes = readModes();
    modes[choice.data.key] = choice.data.mode;
    writeFileSync(`${modesPath}.tmp`, JSON.stringify(modes), { mode: 0o600 });
    renameSync(`${modesPath}.tmp`, modesPath);
    return { ok: true };
  });
  app.post('/api/v1/session', async (request, reply) => {
    const session = sessions.redeem(
      (request.body as { token?: unknown } | null)?.token,
      request.headers.cookie,
    );
    if (!session) return fail(reply, 'SESSION_INVALID', 'this link is invalid or has expired');
    const cookie = sessions.cookie(session);
    return reply
      .header('set-cookie', cookie)
      .header('x-corral-csrf', sessions.csrfToken(cookie))
      .code(204)
      .send();
  });
  app.get('/api/v1/session', async (request) => ({
    ok: true,
    csrfToken: sessions.csrfToken(request.headers.cookie),
  }));

  const parse = <T>(schema: z.ZodType<T>, request: FastifyRequest, reply: FastifyReply) => {
    const parsed = schema.safeParse(request.body);
    if (parsed.success) return parsed.data;
    void fail(reply, 'SCHEMA_INVALID', 'request does not match the schema');
    return null;
  };

  // ── Projects ───────────────────────────────────────────────────────
  const projectReply = (reply: FastifyReply, result: ProjectResult, created: boolean) => {
    if (result.ok) return reply.code(created ? 201 : 200).send(result);
    const code: ErrorCode =
      result.error === 'not_found'
        ? 'TARGET_NOT_FOUND'
        : result.error === 'revision_conflict'
          ? 'REVISION_CONFLICT'
          : result.error === 'invalid'
            ? 'SCHEMA_INVALID'
            : 'STORAGE_UNAVAILABLE';
    return fail(reply, code, result.message);
  };
  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/commands',
    async (request, reply) => {
      const cmd = parse(ProjectLifecycleCommand, request, reply);
      if (!cmd) return reply;
      const result = changeProject(db, clock, request.params.projectId, cmd);
      if (result.ok && result.event.type === 'project.deleted') {
        testLogins.removeProject(request.params.projectId);
        await automaticCapture.cancel({ projectId: request.params.projectId });
        if (!(await proofBriefs.snapshots.cleanupDeletedProjects(request.params.projectId)))
          return fail(
            reply,
            'STORAGE_UNAVAILABLE',
            'The project was deleted. Retry deletion to finish removing its automatic captures.',
          );
      }
      return result.ok ? result.event : fail(reply, result.code, result.code);
    },
  );
  app.get<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/tasks',
    async (request, reply) =>
      projectTasks(db, request.params.projectId) ??
      fail(reply, 'TARGET_NOT_FOUND', 'TARGET_NOT_FOUND'),
  );
  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/tasks',
    async (request, reply) => {
      const input = parse(DefineProjectTask, request, reply);
      if (!input) return reply;
      const result = changeProject(db, clock, request.params.projectId, {
        type: 'define_task',
        ...input,
      });
      return result.ok
        ? { revision: result.event.revision, task: result.event.task }
        : fail(reply, result.code, result.code);
    },
  );
  app.get('/api/v1/projects', async () => corrals.listProjects());
  app.post('/api/v1/projects', async (request, reply) => {
    const body = parse(CreateProject, request, reply);
    if (!body) return reply;
    return projectReply(reply, await corrals.createProject(body), true);
  });
  app.patch<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId',
    async (request, reply) => {
      const body = parse(UpdateProject, request, reply);
      if (!body) return reply;
      const result = await corrals.updateProject(request.params.projectId, body);
      if (result.ok && body.archived)
        await automaticCapture.cancel({ projectId: request.params.projectId });
      return projectReply(reply, result, false);
    },
  );
  // Registered document IDs are stable across server restarts; raw paths never enter tools.
  app.get('/api/v1/documents', async () => inputs.list());
  app.get<{ Params: { documentId: string } }>(
    '/api/v1/documents/:documentId/source',
    async (request, reply) => {
      reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff');
      if (!/^doc_[a-f0-9]{64}$/.test(request.params.documentId))
        return fail(reply, 'SCHEMA_INVALID', 'invalid document ID');
      const source = inputs.sourceEvidence(request.params.documentId);
      return source ?? fail(reply, 'TARGET_NOT_FOUND', 'source evidence not found');
    },
  );
  app.post('/api/v1/documents/import', async (request, reply) => {
    const body = parse(ImportInput, request, reply);
    if (!body) return reply;
    try {
      if ('url' in body) return reply.code(201).send(await inputs.importSource(body));
      const document = inputs.importDocument(body);
      return reply.code(201).send({
        documentId: document.documentId,
        title: document.title,
        mimeType: document.mimeType,
        bytes: Buffer.byteLength(document.text),
      });
    } catch (error) {
      return fail(
        reply,
        'SCHEMA_INVALID',
        error instanceof InputError ? error.message : 'input registration failed',
      );
    }
  });
  app.post('/api/v1/history/import', async (request, reply) => {
    try {
      return openRunArchive(request.body);
    } catch (error) {
      if (error instanceof RetiredArchiveFormat) return fail(reply, error.code, error.message);
      return fail(reply, 'SCHEMA_INVALID', 'invalid history archive');
    }
  });

  const sharedConfig = files.sharedConfig;
  registerSharedConfig(app, sharedConfig, (id) => {
    const row = db
      .prepare(
        'SELECT b.root_path FROM projects p LEFT JOIN workspace_bindings b ON b.project_id=p.id WHERE p.id=?',
      )
      .get(id) as { root_path: string | null } | undefined;
    if (!row) throw missing('No such project');
    return row.root_path;
  });
  registerExternalAgents(app, externalAgents, external.retireAgent);
  const assertWritable = (id: string) => {
    if (!files.sessionLinked(id))
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'Link a folder before writing a working copy',
      );
    if (files.hasUnsafeWorktreeOwner(id))
      throw new FeatureError(409, 'REVISION_CONFLICT', 'A writer holds this working copy');
  };
  registerHarnessDiff(
    app,
    new HarnessProposals({
      folderIdentity: (root) => files.folderIdentity(root),
      db,
      now,
      id: newFeatureId,
      harness: harnesses,
      sharedItem: (session, path) => sharedConfig.sessionItem(session, path),
      worktree: (id) => files.copyOf(id)?.worktree ?? null,
      assertWritable,
      run: (id) => store.getRun(id),
      work: (id) => store.getWorkRequest(id),
    }),
    now,
    (id) => !!db.prepare(`SELECT 1 FROM ${publishedWorkSessions} WHERE id=?`).get(id),
  );
  registerHarnessRoutes(app, harnesses, files);
  const skillQuality = new SkillQualityService({
    db,
    clock,
    harness: harnesses,
    coordinator,
    timers: options.timers ?? systemTimers,
  });
  resources.defer(() => skillQuality.close());
  registerSkillQualityRoutes(app, skillQuality);

  // ── models ─────────────────────────────────────────────────────────
  // Status and expiry only; tokens never appear in these answers.
  app.get('/api/v1/model-profiles', async () => registry?.profilesView('newest') ?? []);
  app.get('/api/v1/model-auth', async () => registry?.authView() ?? []);
  type ProviderParams = { Params: { providerId: string } };
  app.post<ProviderParams>('/api/v1/models/providers/:providerId/quota', async (request, reply) => {
    const provider = Identifier.safeParse(request.params.providerId);
    if (!provider.success) return fail(reply, 'SCHEMA_INVALID', 'invalid provider identifier');
    return reply.header('Cache-Control', 'no-store').send(await providerQuota.read(provider.data));
  });
  const damagedCredentials = (reply: FastifyReply, error: unknown) => {
    const damage = credentialsDamage(error);
    if (!damage) throw error;
    return fail(reply, 'STORAGE_UNAVAILABLE', damage.message);
  };
  const registryFailure = (reply: FastifyReply, error: unknown) =>
    credentialsDamage(error)
      ? damagedCredentials(reply, error)
      : error instanceof RegistryError && error.code === 'unsupported'
        ? fail(reply, 'COMMAND_NOT_SUPPORTED', error.message)
        : error instanceof RegistryError && error.code === 'invalid'
          ? fail(reply, 'SCHEMA_INVALID', error.message)
          : error instanceof RegistryError && error.code === 'conflict'
            ? fail(reply, 'REVISION_CONFLICT', error.message)
            : fail(reply, 'TARGET_NOT_FOUND', 'no such model provider');
  const noLive = (reply: FastifyReply) =>
    fail(reply, 'COMMAND_NOT_SUPPORTED', 'this server has no live model connection');
  app.post<ProviderParams>('/api/v1/model-auth/:providerId/login', async (request, reply) => {
    if (!registry) return noLive(reply);
    try {
      return reply.code(202).send(await registry.startLogin(request.params.providerId));
    } catch (error) {
      return registryFailure(reply, error);
    }
  });
  // a key typed under Settings → Models; stored on this computer, never sent back.
  app.put<ProviderParams>('/api/v1/model-auth/:providerId/api-key', async (request, reply) => {
    if (!registry) return noLive(reply);
    const body = parse(
      z.strictObject({
        key: z.string().trim().min(1).max(1000),
        revision: z.string().min(1).max(100).optional(),
      }),
      request,
      reply,
    );
    if (!body) return reply;
    if (body.revision !== undefined && body.revision !== configRevision(workspace.root))
      return fail(reply, 'REVISION_CONFLICT', 'the config changed before the key was saved');
    try {
      await registry.setApiKey(request.params.providerId, body.key);
    } catch (error) {
      return registryFailure(reply, error);
    }
    return registry.authView();
  });
  const decisionKeyRoute = '/api/v1/model-auth/:providerId/decision-key';
  app.put<ProviderParams>(decisionKeyRoute, async (request, reply) => {
    if (!registry) return noLive(reply);
    const body = parse(
      z.union([
        z.strictObject({
          key: z.string().trim().min(1).max(1000),
          accountId: z
            .string()
            .trim()
            .regex(/^[a-f0-9]{32}$/i)
            .optional(),
        }),
        z.strictObject({ move: z.literal(true) }),
      ]),
      request,
      reply,
    );
    if (!body) return reply;
    try {
      return await registry.setDecisionKey(request.params.providerId, body);
    } catch (error) {
      return registryFailure(reply, error);
    }
  });
  app.delete<ProviderParams>(decisionKeyRoute, async (request, reply) => {
    if (!registry) return noLive(reply);
    try {
      return await registry.setDecisionKey(request.params.providerId, null);
    } catch (error) {
      return registryFailure(reply, error);
    }
  });
  app.post<ProviderParams>(
    '/api/v1/model-auth/:providerId/login/callback',
    async (request, reply) => {
      if (!registry) return noLive(reply);
      const body = parse(z.strictObject({ url: z.string().url().max(4096) }), request, reply);
      if (!body) return reply;
      return registry.submitRedirect(request.params.providerId, body.url)
        ? { accepted: true }
        : fail(reply, 'TARGET_NOT_FOUND', 'no sign-in is waiting for this provider');
    },
  );
  app.delete<ProviderParams>('/api/v1/model-auth/:providerId/login', async (request, reply) => {
    if (!registry) return noLive(reply);
    registry.cancelLogin(request.params.providerId);
    return registry.authView();
  });
  app.delete<ProviderParams>('/api/v1/model-auth/:providerId', async (request, reply) => {
    if (!registry) return noLive(reply);
    try {
      await registry.logout(request.params.providerId);
    } catch (error) {
      return registryFailure(reply, error);
    }
    return registry.authView();
  });
  // An added endpoint's model list again from its saved address; never a caller's URL.
  app.post<ProviderParams>(
    '/api/v1/model-auth/:providerId/models/refresh',
    async (request, reply) => {
      if (!registry) return noLive(reply);
      const body = parse(z.strictObject({ revision: z.string().min(1).max(100) }), request, reply);
      if (!body) return reply;
      try {
        // The target first, then the revision; neither refusal sends anything.
        registry.assertEndpoint(request.params.providerId);
        if (body.revision !== configRevision(workspace.root))
          return fail(reply, 'REVISION_CONFLICT', 'the config changed before the model refresh');
        return await registry.refreshEndpointModels(request.params.providerId);
      } catch (error) {
        return registryFailure(reply, error);
      }
    },
  );

  // ── local AI (settings panel) ─────────────────────────────────────
  const noLocalAi = (reply: FastifyReply) =>
    fail(reply, 'CAPABILITY_DENIED', 'this server has no local AI');
  // A server started without the engine reads like an environment that cannot run it.
  const noLocalAiView = (): LocalAiStatus => {
    const bundle = bundledManifest();
    return {
      release: bundle.release,
      models: { meeting: bundle.models.meeting.name },
      state: 'unsupported',
      downloadBytes: null,
      progress: null,
      error: null,
      device: { requested: 'cpu', actual: null },
    };
  };
  app.get('/api/v1/local-ai', async () => (local ? local.status() : noLocalAiView()));
  app.post('/api/v1/local-ai/install', async (_request, reply) => {
    if (!local) return noLocalAi(reply);
    if (local.status().state === 'unsupported')
      return fail(reply, 'CAPABILITY_DENIED', 'local AI cannot run in this environment');
    return reply.code(202).send(local.install());
  });
  app.delete('/api/v1/local-ai/install', async (_request, reply) =>
    local ? await local.cancelInstall() : noLocalAi(reply),
  );
  const bundleRefusal = (reply: FastifyReply, error: unknown) => {
    if (error instanceof BundleBusyError) return fail(reply, 'RESOURCE_CAPACITY', error.message);
    throw error;
  };
  app.put('/api/v1/local-ai/device', async (request, reply) => {
    if (!local) return noLocalAi(reply);
    if (local.status().state === 'unsupported')
      return fail(reply, 'CAPABILITY_DENIED', 'local AI cannot run in this environment');
    const parsed = z
      .strictObject({ device: z.enum(['cpu', 'gpu', 'auto']) })
      .safeParse(request.body);
    if (!parsed.success) return fail(reply, 'SCHEMA_INVALID', 'choose CPU, GPU, or automatic');
    try {
      return await local.setDevice(parsed.data.device);
    } catch (error) {
      return bundleRefusal(reply, error);
    }
  });
  app.delete('/api/v1/local-ai', async (_request, reply) => {
    if (!local) return noLocalAi(reply);
    if (local.status().state === 'unsupported')
      return fail(reply, 'CAPABILITY_DENIED', 'local AI cannot run in this environment');
    try {
      return await local.remove();
    } catch (error) {
      return bundleRefusal(reply, error);
    }
  });
  // ── model settings ────────────────────────────────────────────────
  // Providers and models to choose from; never credentials or sign-in status.
  app.get('/api/v1/model-catalog', async () => registry?.catalog() ?? []);
  const newConversationModel = '/api/v1/settings/new-conversation-model';
  app.get(newConversationModel, async (_request, reply) => {
    try {
      const { config, revision } = readWorkspaceConfig(workspace.root);
      return reply.header('Cache-Control', 'private, no-store').send({
        choice: config.newConversationModel ?? null,
        revision,
      });
    } catch {
      return fail(reply, 'SCHEMA_INVALID', 'workspace configuration is invalid');
    }
  });
  app.put(newConversationModel, async (request, reply) => {
    const body = parse(
      z.strictObject({
        choice: ModelChoice.nullable(),
        expectedRevision: z.string().min(1).max(100),
      }),
      request,
      reply,
    );
    if (!body) return reply;
    const written = writeConfigFields(
      workspace.root,
      { newConversationModel: body.choice },
      body.expectedRevision,
    );
    if (!written.ok)
      return fail(
        reply,
        written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        written.errors.join('; '),
      );
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    registry?.setModelContextWindows(written.config.modelContextWindows ?? [], written.revision);
    return { choice: body.choice, revision: written.revision };
  });
  const meetingJudgeSetting = '/api/v1/settings/meeting-judge';
  app.get(meetingJudgeSetting, async (_request, reply) => {
    try {
      const { config, revision } = readWorkspaceConfig(workspace.root);
      return reply.header('Cache-Control', 'private, no-store').send({
        choice: config.newMeetingJudge ?? null,
        revision,
      });
    } catch {
      return fail(reply, 'SCHEMA_INVALID', 'workspace configuration is invalid');
    }
  });
  app.put(meetingJudgeSetting, async (request, reply) => {
    const body = parse(
      z.strictObject({
        choice: MeetingJudge.nullable(),
        expectedRevision: z.string().min(1).max(100),
      }),
      request,
      reply,
    );
    if (!body) return reply;
    if (body.choice && !(await registry?.canJudge(body.choice)))
      return fail(reply, 'SCHEMA_INVALID', 'Choose a connected meeting judge.');
    const written = writeConfigFields(
      workspace.root,
      { newMeetingJudge: body.choice },
      body.expectedRevision,
    );
    if (!written.ok)
      return fail(
        reply,
        written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        written.errors.join('; '),
      );
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    registry?.setModelContextWindows(written.config.modelContextWindows ?? [], written.revision);
    return { choice: body.choice, revision: written.revision };
  });
  app.get('/api/v1/model-config', async (_request, reply) => {
    if (!registry) return noLive(reply);
    let snapshot: ReturnType<typeof readWorkspaceConfig>;
    try {
      snapshot = readWorkspaceConfig(workspace.root);
    } catch {
      return fail(reply, 'SCHEMA_INVALID', 'workspace configuration is invalid');
    }
    return {
      modelProfiles:
        snapshot.config.modelProfiles ?? (await options.live?.defaultProfiles?.()) ?? [],
      modelProviders: snapshot.config.modelProviders ?? [],
      modelContextWindows: snapshot.config.modelContextWindows ?? [],
      disabledModels: snapshot.config.disabledModels ?? [],
      decisionProviders: await registry.decisionProviders(),
      ...(snapshot.config.newMeetingJudge
        ? { newMeetingJudge: snapshot.config.newMeetingJudge }
        : {}),
      usingDefaults: snapshot.config.modelProfiles === undefined,
      revision: snapshot.revision,
      effectiveProfiles: registry.contextPolicies(
        snapshot.config.modelProfiles ?? registry.profileConfigs(),
        registry.endpointsFor(snapshot.config.modelProviders),
        snapshot.revision,
        snapshot.config.modelContextWindows ?? [],
      ),
    };
  });
  const modelConfigBody = z.strictObject({
    revision: z.string().min(1).max(100),
    // Profiles have no count limit; the request body limit still applies.
    modelProfiles: z.array(z.unknown()),
    modelProviders: z.array(z.unknown()).max(10),
  });
  app.post('/api/v1/model-config/preview', async (request, reply) => {
    if (!registry) return noLive(reply);
    const body = parse(modelConfigBody, request, reply);
    if (!body) return reply;
    const parsed = parseWorkspaceConfig({
      schemaVersion: '0.1',
      modelProfiles: body.modelProfiles,
      modelProviders: body.modelProviders,
    });
    if (!parsed.ok) return fail(reply, 'SCHEMA_INVALID', parsed.errors.join('; '));
    return {
      revision: body.revision,
      effectiveProfiles: registry.contextPolicies(
        parsed.config.modelProfiles ?? [],
        registry.endpointsFor(parsed.config.modelProviders),
        body.revision,
      ),
    };
  });
  app.put('/api/v1/model-config', async (request, reply) => {
    const live = options.live;
    if (!registry || !live) return noLive(reply);
    const body = parse(modelConfigBody, request, reply);
    if (!body) return reply;
    const current = registry;
    const written = writeModelConfig(
      workspace.root,
      { modelProfiles: body.modelProfiles, modelProviders: body.modelProviders },
      body.revision,
      (config) => {
        const next = current.endpointsFor(config.modelProviders);
        return [
          ...endpointClashes(live.models, next),
          ...current.unknownProviders(config.modelProfiles ?? [], next),
          ...(config.modelProfiles ?? []).flatMap((profile, index) =>
            current
              .contextPolicy(profile, next, body.revision, config.modelContextWindows ?? [])
              .errors.map((error) => `modelProfiles.${index}: ${error}`),
          ),
        ];
      },
    );
    if (!written.ok) {
      return fail(
        reply,
        written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        written.errors.join('; '),
      );
    }
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    const endpoints = current.endpointsFor(written.config.modelProviders);
    registerEndpoints(live.models, endpoints);
    await current.reconfigure(
      written.config.modelProfiles ?? [],
      endpoints,
      written.revision,
      written.config.modelContextWindows ?? [],
    );
    return {
      modelProfiles: current.profileConfigs(),
      modelProviders: written.config.modelProviders ?? [],
      usingDefaults: false,
      revision: written.revision,
      effectiveProfiles: current.contextPolicies(),
    };
  });
  const availabilityBody = z.strictObject({
    revision: z.string().min(1).max(100),
    provider: Identifier,
    models: z.array(z.string().min(1).max(200)).min(1),
    enabled: z.boolean(),
  });
  app.put('/api/v1/model-availability', async (request, reply) => {
    if (!registry) return noLive(reply);
    const body = parse(availabilityBody, request, reply);
    if (!body) return reply;
    const current = registry;
    const selected = new Set(body.models);
    for (const id of selected) {
      if (!current.hasModel(body.provider, id))
        return fail(reply, 'TARGET_NOT_FOUND', 'Unknown model');
    }
    let snapshot: ReturnType<typeof readWorkspaceConfig>;
    try {
      snapshot = readWorkspaceConfig(workspace.root);
    } catch {
      return fail(reply, 'SCHEMA_INVALID', 'workspace configuration is invalid');
    }
    const { config, revision } = snapshot;
    if (revision !== body.revision)
      return fail(reply, 'REVISION_CONFLICT', 'The model settings changed.');
    const disabledModels = (config.disabledModels ?? []).filter(
      (entry) => entry.provider !== body.provider || !selected.has(entry.model),
    );
    if (!body.enabled) {
      for (const model of selected) disabledModels.push({ provider: body.provider, model });
    }
    const written = writeConfigFields(workspace.root, { disabledModels }, revision);
    if (!written.ok)
      return fail(
        reply,
        written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        written.errors.join('; '),
      );
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    current.setDisabledModels(disabledModels);
    current.setModelContextWindows(written.config.modelContextWindows ?? [], written.revision);
    return { disabledModels, revision: written.revision };
  });
  const contextWindowBody = z.strictObject({
    revision: z.string().min(1).max(100),
    provider: Identifier,
    model: z.string().min(1).max(200),
    contextWindow: z.int().min(1).max(10_000_000).nullable(),
  });
  app.put('/api/v1/model-context-window', async (request, reply) => {
    if (!registry) return noLive(reply);
    const body = parse(contextWindowBody, request, reply);
    if (!body) return reply;
    const current = registry;
    if (!current.hasModel(body.provider, body.model))
      return fail(reply, 'TARGET_NOT_FOUND', `${body.provider} has no model ${body.model}`);
    const written = writeModelContextWindow(workspace.root, body, body.revision, (config) =>
      current.contextWindowErrors(
        body.provider,
        body.model,
        config.modelContextWindows ?? [],
        config.modelProfiles ?? current.profileConfigs(),
        body.revision,
      ),
    );
    if (!written.ok)
      return fail(
        reply,
        written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        written.errors.join('; '),
      );
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    const modelContextWindows = written.config.modelContextWindows ?? [];
    current.setModelContextWindows(modelContextWindows, written.revision);
    return { modelContextWindows, revision: written.revision };
  });

  registerModelImportRoutes(app, {
    workspace,
    registry,
    live: options.live,
    catalog: modelCatalog,
  });
  registerPreviewRoutes(app, previews, {
    tools: previewTools,
    streams,
    sessionExists: (id) => Boolean(corrals.session(id)),
  });
  registerPermissionSettings(app, permissionSettings, coordinator);
  registerProjectRoutes(app, { root: workspace.root, repository: corrals });
  app.get<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/processes',
    async (request, reply) => {
      if (!(await corrals.getSession(request.params.sessionId)))
        return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      return files.listCommands(request.params.sessionId);
    },
  );
  app.get<{ Params: { sessionId: string; operationId: string }; Querystring: { offset?: string } }>(
    '/api/v1/sessions/:sessionId/processes/:operationId/output',
    async (request, reply) => {
      if (!(await corrals.getSession(request.params.sessionId)))
        return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      const offset = Number(request.query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        return fail(reply, 'SCHEMA_INVALID', 'invalid output offset');
      return files.readCommandOutput(request.params.sessionId, request.params.operationId, offset);
    },
  );
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/processes/:operationId',
    async (request, reply) => {
      if (!(await corrals.getSession(request.params.sessionId)))
        return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      return files.commandReport(request.params.sessionId, request.params.operationId);
    },
  );
  app.post<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/processes/:operationId/stop',
    async (request, reply) => {
      if (!(await corrals.getSession(request.params.sessionId)))
        return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      return files.stopCommand(request.params.sessionId, request.params.operationId);
    },
  );

  const operationKey = (id: string, fingerprint: string) => JSON.stringify([id, fingerprint]);
  const modelOperations = new Map<
    string,
    { controller: AbortController; work: Promise<unknown> }
  >();
  resources.defer(async () => {
    const active = [...modelOperations.values()];
    for (const entry of active) entry.controller.abort();
    await Promise.allSettled(active.map((entry) => entry.work));
  });
  const proofDirectory = join(workspace.root, '.corral-state', 'proof-brief');
  const requestReviewGuide: ReviewGuideModel = async ({ sessionId, ...input }, signal) => {
    if (!registry)
      throw new ToolRefusal('COMMAND_NOT_SUPPORTED', 'This server has no live model connection.');
    const session = await corrals.getSession(sessionId);
    if (!session) throw new ToolRefusal('TARGET_NOT_FOUND', 'No such session');
    if (session.archivedAt)
      throw new ToolRefusal('TARGET_TERMINAL', 'This conversation is archived.');
    const latest = session.entries.findLast((entry) => entry.start);
    const profileId = latest?.start?.choice.modelProfile ?? session.choice?.modelProfile ?? null;
    const answer = await registry.requestOneText({ ...input, profileId }, signal);
    if (!answer.ok) throw new ToolRefusal(answer.code, answer.message);
    return answer.text;
  };
  const reviewGuides = new ReviewGuideService({
    db,
    clock,
    nextId: () => ids.next('review'),
    model: options.reviewGuideModel ?? requestReviewGuide,
  });
  resources.defer(() => reviewGuides.close());
  const proofBriefs = new ProofBriefService({
    screenRetry: screenProposals
      ? createScreenRetry({
          db,
          registry,
          coordinator,
          files,
          clock,
          ids,
          timers: options.timers ?? systemTimers,
        })
      : undefined,
    desktopProofCapture: options.desktopProofCapture,
    auth: proofAuth,
    compareRun: (run, trees) => comparedRun(bundles, run, trees),
    privateDirectory: privateProofRoot,
    db,
    files,
    store,
    clock,
    timers: options.timers ?? systemTimers,
    directory: proofDirectory,
    reviewGuides,
  });
  const automaticCapture = proofBriefs.automatic;
  await proofBriefs.snapshots.cleanupDeletedProjects();
  files.cancelCaptures = (scope) => automaticCapture.cancel(scope);
  await automaticCapture.start(() => backgroundChecks.kick());
  backgroundChecks.start(automaticCapture);
  const bundles = new ResultBundles(
    db,
    files,
    store,
    (sid, id) => proofBriefs.image(sid, id),
    (runId) => evidence.bundle(runId),
    (runId) => backgroundChecks.waitForQueue(runId),
    automaticCapture,
  );
  const wholeCopy = new WholeCopyPlanner(db, files, bundles);
  const runIntegrations = new RunIntegrations(
    db,
    wholeCopy,
    (work, sid) => coordinator.withFileRestore(work, sid),
    clock,
    options.integrationIo,
  );
  const pullRequestData = join(workspace.root, '.corral-state', 'pull-requests');
  mkdirSync(pullRequestData, { recursive: true, mode: 0o700 });
  let pullRequestWatch: PullRequestWatcher | null = null;
  const signals = new ConversationSignals(db, clock, (id) => meetings.collaborationStatus(id));
  const sessionTriage = new SessionTriage(
    db,
    clock,
    async (id, target) => {
      if (target.reason === 'pr_merged') return files.verifyMergeEvidence(id, target);
      const parent = corrals.session(id)?.parentSessionId;
      return parent ? files.verifyMergeEvidence(id, target, parent) : 'stale';
    },
    files.sharedDevelopment,
  );
  const gh = options.gh ?? ghRunner({ cwd: pullRequestData });
  const githubProject = async (projectId: string) => {
    const binding = db
      .prepare<[string], { id: string; root_path: string }>(
        'SELECT id,root_path FROM workspace_bindings WHERE project_id=?',
      )
      .get(projectId);
    if (!binding) return null;
    const url = await gitText(binding.root_path, ['config', '--get', 'remote.origin.url']).catch(
      () => '',
    );
    const origin = parseGitHubRemote(url);
    return {
      bindingId: binding.id,
      root: binding.root_path,
      originRepository: origin ? origin.owner + '/' + origin.name : null,
    };
  };
  const prImages = new PullRequestImages({ db, gh, now, project: githubProject });
  const projectPullRequests = new ProjectPullRequests({ db, gh, now, project: githubProject });
  const prReviews = new PrReviewSessions({
    db,
    sessions: corrals,
    files,
    gh,
    root: worktreeRoot,
    now: () => clock.nowIso(),
    newId: () => ids.next('artifact').replace(/^art_/, 'session_'),
  });
  const prOperations = new PullRequestOperations(
    db,
    () => clock.nowIso(),
    (id) => files.workspaceTarget(id),
  );
  const pullRequestChecks = (sessionId: string) => ({
    registered: (
      files.projectTools.latest(corrals.session(sessionId)?.projectId ?? '')?.checks ?? []
    ).map((check) => ({ id: check.id, name: check.name })),
    runsNewestFirst: recordedRuns(files.verifications(sessionId, null)),
  });
  prBlockInputs = new PrBlockInputs({
    db,
    bundle: (sessionId, runId) => bundles.read(sessionId, runId, { scope: 'run' }),
    checks: pullRequestChecks,
    git: gitText,
    proof: (bundle) => proofBriefs.recordCompletion(bundle),
  });
  const prBlockSource = prBlockInputs;
  const bodySettings = (projectId: string) => readPrBodySettings(db, projectId);
  const prBodyWriter = new PrBodyWriter({
    db,
    gh,
    now,
    dataDir: pullRequestData,
    block: options.prBlock ?? { locatePrBlock, planPrBody, prBlockDigest },
    settings: async (sessionId) => {
      const session = await corrals.getSession(sessionId);
      return session ? bodySettings(session.projectId) : null;
    },
    copy: (sessionId) => files.copyOf(sessionId),
    git: gitText,
    input: (sessionId, root, headSha, base, opened, mergeBase) =>
      prBlockSource.forHead(sessionId, root, headSha, base, opened, mergeBase),
    report: async (sessionId, target, headTree, block) => {
      const projectId = (await corrals.getSession(sessionId))?.projectId;
      if (projectId) await prImages.uploadReport(projectId, target, headTree, block);
    },
  });
  const pullRequests = new PullRequestService({
    canSettle: (id, target, verifyRemote) => prDetails.canSettle(id, target, verifyRemote),
    blockInput: (sessionId, headTree) => prBlockSource.forTree(sessionId, headTree),
    bodySettings,
    recordOpened: ({ sessionId, repo, number, headSha, body, summaryOrigin, input, captures }) => {
      const marker = locatePrBlock(body);
      prBodyWriter.opened(sessionId, number, {
        repo,
        headSha,
        block: marker.kind === 'one' ? marker.block : null,
        summaryOrigin,
        input,
        captures,
      });
    },
    evidenceBlock: (sessionId, number, repo) => prBodyWriter.state(sessionId, number, repo),
    hasPushed: (sessionId, generation, repo, branch, head) =>
      Boolean(
        db
          .prepare(`
      SELECT 1 FROM workbench_operations WHERE kind='git.push' AND state='succeeded'
        AND json_extract(target_json,'$.sessionId')=? AND json_extract(target_json,'$.copyGeneration')=?
        AND json_extract(result_json,'$.pushed.repository')=? AND json_extract(result_json,'$.pushed.branch')=?
        AND json_extract(result_json,'$.pushed.commit')=? LIMIT 1
    `)
          .get(sessionId, generation, repo.toLowerCase(), branch, head),
      ),
    reviewSession: (id) => {
      const session = corrals.session(id);
      return session?.reviewPrOrigin ? session : null;
    },
    reviewView: (session, remote) => prReviews.view(session, remote),
    images: prImages,
    projectOf: async (sessionId) => (await corrals.getSession(sessionId))?.projectId ?? null,
    image: (sessionId, id) => proofBriefs.image(sessionId, id, true),
    imageSize: async (sessionId, id) => {
      if (!/^capture_[a-f0-9-]{36}$/.test(id))
        throw new PrImagesError('capture_unavailable', 'TARGET_NOT_FOUND');
      const directory = createHash('sha256').update(sessionId).digest('hex');
      const file = await stat(join(proofDirectory, 'images', directory, id + '.png')).catch(
        () => null,
      );
      if (!file?.isFile()) throw new PrImagesError('capture_unavailable', 'TARGET_NOT_FOUND');
      return file.size;
    },
    commentWatchStartedAt: (id, context, number) =>
      pullRequestWatch?.commentWatchStartedAt(id, context, number) ?? null,
    observe: async (sessionId, context, prs, source, open, comments) => {
      sessionTriage.observeHead(sessionId, context.head, context.copyGeneration);
      const merged = await pullRequestWatch?.observe(
        sessionId,
        context,
        prs,
        source,
        open,
        comments,
      );
      if (merged)
        sessionTriage.observe(
          sessionId,
          'pr_merged',
          merged.source,
          merged.at,
          context.copyGeneration,
        );
      await sessionTriage.refresh(sessionId);
    },
    now: () => clock.nowIso(),
    wakeLog: (sessionId, number) => pullRequestWatch?.wakeLog(sessionId, number) ?? [],
    left: (sessionId, branch) => pullRequestWatch?.leave(sessionId, branch),
    watched: (sessionId) => pullRequestWatch?.watched(sessionId) ?? null,
    ancestorsOf: async (sessionId) => {
      const found: Ancestor[] = [];
      let session = await corrals.getSession(sessionId);
      const seen = new Set([sessionId]);
      while (session?.parentSessionId && !seen.has(session.parentSessionId) && found.length < 8) {
        seen.add(session.parentSessionId);
        session = await corrals.getSession(session.parentSessionId);
        if (!session) break;
        found.push({
          sessionId: session.sessionId,
          title: session.title,
          decision: await review.latestDecision(session.sessionId).catch(() => null),
        });
      }
      return found;
    },
    parentOf: async (sessionId) => {
      const session = await corrals.getSession(sessionId);
      const parent = session?.parentSessionId
        ? await corrals.getSession(session.parentSessionId)
        : null;
      if (!parent || !files.subSessionReady(sessionId)) return null;
      const copy = db
        .prepare(
          'SELECT base_commit, base_tree, copy_generation FROM session_worktrees WHERE session_id=? AND removed_at IS NULL',
        )
        .get(sessionId) as
        | { base_commit: string; base_tree: string; copy_generation: number }
        | undefined;
      return copy?.copy_generation === 1
        ? {
            parentSessionId: parent.sessionId,
            parentTitle: parent.title,
            forkCommit: copy.base_commit,
            baseTree: copy.base_tree,
          }
        : null;
    },
    copyOf: (sessionId) => files.copyOf(sessionId),
    gh,
    dataDir: pullRequestData,
    evidence: async (sessionId) => {
      const session = await corrals.getSession(sessionId);
      const handoff = meetingHandoffs
        .list(sessionId)
        .find((receipt) => receipt.targetSessionId === sessionId && receipt.state === 'started');
      const source = handoff ? await corrals.getSession(handoff.sourceSessionId) : null;
      const content = source?.meeting?.decisions?.find(
        (version) => version.versionId === handoff?.decisionVersionId,
      )?.content;
      return {
        proof: session ? await proofBriefs.view(sessionId, session.projectId) : null,
        decision: content
          ? {
              goal: content.goal,
              acceptanceCriteria: content.acceptanceCriteria,
              rejectedAlternatives: content.rejectedAlternatives,
            }
          : null,
      };
    },
    draft: async (input, context) => {
      const current = registry;
      if (!current) return null;
      const session = await corrals.getSession(context.sessionId);
      const latest = [...(session?.entries ?? [])].reverse().find((entry) => entry.start);
      const profileId = latest?.start?.choice.modelProfile ?? session?.choice?.modelProfile ?? null;
      const answer = await current.requestOneText(
        {
          systemPrompt: PULL_REQUEST_SYSTEM_PROMPT,
          content: pullRequestPrompt(input),
          operationId: context.operationId,
          profileId,
        },
        context.signal,
      );
      const draft = answer.ok ? readDraft(answer.text) : null;
      return draft && answer.ok ? { ...draft, model: answer.modelName } : null;
    },
  });
  const prDetails: PullRequestDetails = new PullRequestDetails({
    db,
    gh,
    now,
    files,
    writer: prBodyWriter,
    service: pullRequests,
    project: githubProject,
    projects: () => corrals.listProjects(),
    session: (id) => corrals.session(id),
  });
  const findOperation = db.prepare<[string], { fingerprint: string; result_json: string | null }>(
    'SELECT fingerprint, result_json FROM model_operations WHERE operation_id=?',
  );
  const startOperation = db.prepare(
    'INSERT INTO model_operations(operation_id, fingerprint) VALUES (?, ?)',
  );
  const finishOperation = db.prepare(
    'UPDATE model_operations SET result_json=? WHERE operation_id=? AND fingerprint=?',
  );
  const cancelBeforeStart = db.prepare(
    'INSERT INTO model_operations(operation_id, fingerprint,result_json) VALUES (?, ?, ?)',
  );
  type ModelFailure = { ok: false; code: ErrorCode; message: string; reason?: string };
  type ModelAction = 'request' | 'cancel';
  const beginModelOperation = <T extends { ok: true }>(
    id: string,
    fingerprint: string,
    send: (signal: AbortSignal) => Promise<T | ModelFailure>,
    reply?: FastifyReply,
  ) => {
    startOperation.run(id, fingerprint);
    const key = operationKey(id, fingerprint);
    const controller = new AbortController();
    const closed = () => {
      if (!reply?.raw.writableFinished) controller.abort();
    };
    reply?.raw.once('close', closed);
    if (reply?.raw.destroyed) closed();
    const work = send(controller.signal)
      .then((value) => {
        finishOperation.run(JSON.stringify(value), id, fingerprint);
        return value;
      })
      .finally(() => {
        reply?.raw.off('close', closed);
        modelOperations.delete(key);
      });
    modelOperations.set(key, { work, controller });
    return work;
  };
  const modelOperation = async <T extends { ok: true }>(
    reply: FastifyReply,
    id: string,
    fingerprint: string,
    send: (signal: AbortSignal) => Promise<T | ModelFailure>,
    respond: (result: T) => unknown,
    action: ModelAction | 'connection' = 'connection',
  ) => {
    const previous = findOperation.get(id);
    if (previous && previous.fingerprint !== fingerprint)
      return fail(reply, 'REVISION_CONFLICT', 'This operation belongs to another request.');
    const key = operationKey(id, fingerprint);
    const active = modelOperations.get(key);
    let work = active?.work as Promise<T | ModelFailure> | undefined;
    if (previous && !previous.result_json && !work)
      return fail(
        reply,
        'REQUEST_OUTCOME_UNKNOWN',
        'The earlier outcome is unconfirmed. It has not been resent.',
      );
    if (action === 'cancel') {
      if (!previous)
        cancelBeforeStart.run(
          id,
          fingerprint,
          JSON.stringify({
            ok: false,
            code: 'TARGET_TERMINAL',
            message: 'Cancelled before starting.',
          }),
        );
      if (active && !previous?.result_json) {
        active.controller.abort();
        return reply.send({ status: 'stopping' });
      }
      return reply.send({ status: 'settled' });
    }
    let result: T | ModelFailure;
    if (previous?.result_json) {
      result = JSON.parse(previous.result_json);
    } else {
      work ??= beginModelOperation(
        id,
        fingerprint,
        send,
        action === 'connection' ? reply : undefined,
      );
      result = await work;
    }
    if (!result.ok) return fail(reply, result.code, result.message, undefined, result.reason);
    return respond(result);
  };

  const pastReviews = db.prepare<[string], { result_json: string }>(
    'SELECT result_json FROM model_operations WHERE instr(fingerprint, ?) = 1 AND result_json IS NOT NULL ORDER BY rowid',
  );
  app.get<{ Params: { requestId: string } }>(
    '/api/v1/work-requests/:requestId/reviews',
    async (request, reply) => {
      const context = reviewTarget(coordinator, request.params.requestId);
      if (!context) return fail(reply, 'TARGET_NOT_FOUND', 'There is no fixed result to review.');
      const reviews = pastReviews.all(context.prefix).flatMap((row) => {
        const result = JSON.parse(row.result_json);
        return result.ok ? [result.review] : [];
      });
      return reply
        .header('Cache-Control', 'private, no-store')
        .send({ work: context.work, criteriaVersionId: context.criteriaVersionId, reviews });
    },
  );
  const oneTimeReview =
    (action: ModelAction) =>
    async (request: FastifyRequest<{ Params: { requestId: string } }>, reply: FastifyReply) => {
      const body = parse(ReviewOnce, request, reply);
      if (!body) return reply;
      const context = reviewTarget(coordinator, request.params.requestId);
      if (
        !context ||
        body.revision !== context.work.revision ||
        body.criteriaVersionId !== context.criteriaVersionId ||
        canonicalJson(body.target) !== canonicalJson(context.target)
      )
        return fail(reply, 'REVISION_CONFLICT', 'The result or criteria no longer match.');
      const fingerprint =
        context.prefix + createHash('sha256').update(canonicalJson(body)).digest('hex');
      return modelOperation<{ ok: true; review: WorkReview }>(
        reply,
        body.operationId,
        fingerprint,
        async (signal) => {
          const session = await corrals.getSession(context.sessionId);
          if (!session || session.archivedAt || signal.aborted)
            return { ok: false, code: 'TARGET_TERMINAL', message: 'The session is unavailable.' };
          const profile = registry?.resolve(body.profileId, 'live');
          if (!profile?.ok || !registry?.textProfile(body.profileId, true))
            return {
              ok: false,
              code: 'CAPABILITY_DENIED',
              message: 'The selected review model is unavailable.',
            };
          const review = await reviewOnce(
            {
              coordinator,
              registry,
              files,
              attempts: modelAttempts,
              timers: options.timers ?? systemTimers,
            },
            context,
            ids.next('review'),
            profile.snapshot,
            signal,
          );
          return { ok: true, review: { ...review, operationId: body.operationId } };
        },
        ({ review }) => review,
        action,
      );
    };
  app.post('/api/v1/work-requests/:requestId/reviews', oneTimeReview('request'));
  app.post('/api/v1/work-requests/:requestId/reviews/cancel', oneTimeReview('cancel'));
  app.post<{ Params: { requestId: string } }>(
    '/api/v1/work-requests/:requestId/commands',
    async (request, reply) => {
      const input = WorkCommand.safeParse(request.body);
      if (!input.success || input.data.requestId !== request.params.requestId)
        return fail(reply, 'SCHEMA_INVALID', 'Invalid work command.');
      const receipt = await coordinator.controlWork(input.data);
      if (!receipt.error && input.data.action === 'stop') {
        const run = coordinator.findRunSummary(input.data.runId);
        if (run?.sessionId && !run.aside)
          await automaticCapture.cancel({ sessionId: run.sessionId });
      }
      return reply
        .header('Cache-Control', 'private, no-store')
        .code(receiptStatus(receipt))
        .send(receipt);
    },
  );
  app.get<{ Params: { requestId: string } }>(
    '/api/v1/work-requests/:requestId',
    async (request, reply) => {
      const work = coordinator.getWorkRequest(request.params.requestId);
      if (!work) return fail(reply, 'TARGET_NOT_FOUND', 'no such request');
      return reply.header('Cache-Control', 'private, no-store').send(work);
    },
  );
  app.get<{ Params: { runId: string } }>('/api/v1/runs/:runId/record', async (request, reply) => {
    const record = coordinator.getRunSnapshot(request.params.runId);
    if (!record) return fail(reply, 'TARGET_NOT_FOUND', 'no such run');
    return reply.header('Cache-Control', 'private, no-store').send(record);
  });
  // ── runs ───────────────────────────────────────────────────────────────────
  const manualReviewCounts = db.prepare<[], { runId: string; count: number }>(
    `SELECT json_extract(result_json, '$.review.target.runId') AS runId, count(*) AS count
      FROM model_operations WHERE fingerprint GLOB '*/review/*/*' AND result_json IS NOT NULL
      GROUP BY runId HAVING runId IS NOT NULL`,
  );
  app.get('/api/v1/runs', async () => {
    const counts = new Map(manualReviewCounts.all().map((r) => [r.runId, r.count]));
    return coordinator.listRuns().map((run) => {
      const count = counts.get(run.runId);
      if (count) return { ...run, manualReviewCount: count };
      if (!run.sessionId || TERMINAL_RUN_STATUSES.has(run.status) || run.status === 'cancelling')
        return run;
      const projection = coordinator.findSnapshot(run.runId)?.projection;
      if (!projection) return run;
      const events = () => store.readEventsByType(run.runId, REQUEST_EVENT_TYPES);
      return pendingInteractions(events, projection).length
        ? { ...run, hasPendingInteractions: true }
        : run;
    });
  });
  app.get('/api/v1/usage-summary', async (request, reply) => {
    const query = UsageQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid usage window');
    const report = await usageSummary(
      db,
      query.data,
      now(),
      () => reply.raw.destroyed || request.raw.aborted,
    );
    return reply.header('Cache-Control', 'no-store').send(report);
  });
  app.get('/api/v1/model-attempts', async (request, reply) => {
    const query = z
      .strictObject({
        ownerId: z.string().min(1).max(256).optional(),
        runId: Identifier.optional(),
        sessionId: Identifier.optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid request history query');
    const page = modelAttempts.page(query.data);
    const projection = query.data.runId ? store.getRun(query.data.runId)?.projection : null;
    return projection ? { ...page, externalTurns: externalTurnViews(projection.usage) } : page;
  });
  app.get<{ Params: { commandId: string } }>(
    '/api/v1/start-commands/:commandId',
    async (request, reply) => {
      if (!Identifier.safeParse(request.params.commandId).success)
        return fail(reply, 'SCHEMA_INVALID', 'invalid start command');
      const result = coordinator.startResult(request.params.commandId);
      if (!result) return fail(reply, 'TARGET_NOT_FOUND', 'start command is not recorded');
      return result;
    },
  );
  app.post('/api/v1/cli/runs', async (request, reply) => {
    const body = parse(CliStart, request, reply);
    if (!body) return reply;
    const resend = coordinator.hasStartCommand(body.commandId);
    const result = await startCliRun(body, coordinator, corrals, clock, db, admission);
    return reply
      .code(result.receipt.error ? STATUS[result.receipt.error.code] : resend ? 200 : 201)
      .send(result);
  });
  const outsideWork = {
    db,
    sessions: corrals,
    files,
    worktreeRoot,
    entryQueued: async (sessionId: string) => sessionQueue?.onEntryQueued(sessionId),
  };
  app.post('/api/v1/outside-work', async (request, reply) => {
    const body = parse(OutsideWork, request, reply);
    if (!body) return reply;
    try {
      const result = await acceptOutsideWork(
        { ...outsideWork, mode: options.live ? 'live' : 'mock' },
        body,
      );
      return result.ok
        ? reply.code(result.created ? 201 : 200).send({ sessionId: result.sessionId })
        : fail(reply, result.error.code, result.error.message);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  // A question about a result: its own one-agent run, in the asking session.
  app.post('/api/v1/runs/explain', async (request, reply) => {
    const body = parse(ExplainRequest, request, reply);
    if (!body) return reply;
    if (body.aside && body.startFrom)
      return fail(reply, 'SCHEMA_INVALID', 'a side question reads the conversation, not a result');
    if (body.commandId.startsWith('meeting_'))
      return fail(
        reply,
        'CAPABILITY_DENIED',
        'Meeting start commands belong to the meeting service.',
      );
    const resend = coordinator.hasStartCommand(body.commandId);
    const session = resend ? null : await corrals.getSession(body.sessionId);
    if (!resend) {
      if (!session) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      if (session.meeting)
        return fail(
          reply,
          'CAPABILITY_DENIED',
          'A meeting starts answers through its rounds only.',
        );
    }
    if (body.aside) {
      const throughRunId = conversationRun(
        coordinator.listRuns({ sessionId: body.sessionId }),
        body.sessionId,
      );
      const asked = coordinator.startRun(
        asideRun({
          schemaVersion: SCHEMA_VERSION,
          commandId: body.commandId,
          brief: body.question,
          choice: { modelProfile: body.modelProfile },
          mode: body.mode,
          sessionId: body.sessionId,
          ...(throughRunId ? { conversation: { throughRunId } } : {}),
        }),
      );
      const code = asked.receipt.error ? STATUS[asked.receipt.error.code] : resend ? 200 : 201;
      return reply.code(code).send(asked);
    }
    const explainTree = resend ? null : await files.currentTree(body.sessionId);
    if (sessionArchiveChanged(session) && !coordinator.hasStartCommand(body.commandId))
      return reply.code(409).send({ runId: null, receipt: refusedStart(body, archiveChanged) });
    const result = coordinator.startRun(
      explainRun({
        schemaVersion: SCHEMA_VERSION,
        commandId: body.commandId,
        brief: body.question,
        choice: { modelProfile: body.modelProfile },
        mode: body.mode,
        sessionId: body.sessionId,
        ...(body.startFrom ? { startFrom: body.startFrom } : {}),
      }),
    );
    if (result.runId && explainTree) await trackRunFiles(result.runId, body.sessionId, explainTree);
    const status = result.receipt.error ? STATUS[result.receipt.error.code] : resend ? 200 : 201;
    return reply.code(status).send(result);
  });

  const handoffStarts = new Map<
    string,
    {
      sessionId: string;
      controller: AbortController;
      meetingHandoff?: import('@corral/contracts').MeetingHandoffOrigin;
    }
  >();
  const archiveChanged: CommandError = {
    code: 'REVISION_CONFLICT',
    message: 'The conversation archive state changed before the request started.',
  };
  const sessionArchiveChanged = (before: WorkSession | null) =>
    before && corrals.session(before.sessionId)?.archivedAt !== before.archivedAt;
  const activeSessionRun = (sessionId: string) =>
    coordinator.hasPendingWork(sessionId) ||
    coordinator.listRuns({ sessionId }).some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
  const admission: Pick<import('@corral/core').WorkStarterDeps, 'precheck'> = {
    precheck: (request, newSession) => {
      const checks = request.checkIds;
      if (
        checks?.length &&
        !handoffStarts.get(request.commandId)?.meetingHandoff?.automaticChecks
      ) {
        if (
          !request.sessionId ||
          (newSession?.mode ?? files.sessionFiles(request.sessionId).mode) !== 'copy'
        )
          return {
            field: 'checkIds',
            error: { code: 'CAPABILITY_DENIED', message: 'Required checks need a working copy' },
          };
        try {
          harnesses.projectChecks(newSession ?? request.sessionId, checks);
        } catch (error) {
          if (error instanceof Error && error.name === 'SqliteError') throw error;
          if (error instanceof ContentReviewRequired)
            return {
              field: 'checkIds',
              error: {
                code: 'REPOSITORY_TRUST_REQUIRED',
                message: 'Review the registered check and its inputs for this working copy.',
              },
            };
          return {
            field: 'checkIds',
            error: {
              code: 'CAPABILITY_DENIED',
              message: 'The project must register all required checks',
            },
          };
        }
      }
      if (
        request.imageProfile &&
        (request.mode !== 'live' || !imageProfiles.resolve(request.imageProfile))
      )
        return {
          field: 'imageProfile',
          error: {
            code: 'CAPABILITY_DENIED',
            message: 'The selected image profile is unavailable. Check its connection in Models.',
          },
        };
      if (request.choice.externalAgent) {
        const result = external.admit(
          [mainAgent(request)],
          request.sessionId,
          request.mode,
          request.references?.some((reference) => reference.kind === 'image_attachment'),
        );
        return 'error' in result ? { field: 'model', error: result.error } : null;
      }
      const error = coordinator.startRefusal(
        request.choice.modelProfile,
        request.mode,
        request.choice.reasoning,
        request.references?.some((reference) => reference.kind === 'image_attachment'),
      );
      return error ? { field: 'model', error } : null;
    },
  };
  const workStarter = createWorkStarter<AbortSignal>({
    assistant: ({ sessionId }, newSession) =>
      (newSession?.projectId ?? (sessionId && corrals.session(sessionId)?.projectId)) ===
      ASSISTANT_PROJECT_ID
        ? assistant.voice()
        : null,
    webSearch: inputs.webSearchEnabled,
    projectLead: (sessionId, role) => harnesses.projectMcp.leadRole(sessionId, role),
    prepareModels: (profiles, mode) => coordinator.prepareModels(profiles, mode),
    // file tools follow the session folder: a working copy, or a linked folder.
    fileTools: (request, signal) =>
      request.sessionId
        ? (schedules.admission(signal)?.workspace ?? files.sessionFiles(request.sessionId))
        : { mode: 'none' as const, reason: 'unlinked' as const },
    ciLogs: (sessionId) => {
      const copy = files.copyOf(sessionId);
      return Boolean(copy && !copy.reviewPrOrigin && hasGitHubOrigin(copy.root));
    },
    sessionHarness: (request, _signal, preview) =>
      request.sessionId
        ? preview
          ? harnesses.previewSessionDefault()
          : harnesses.sessionDefault()
        : null,
    preview: ({ sessionId, main, options, commandId }, newSession) => {
      if (!sessionId) return null;
      if (main.externalAgentId) {
        if (!main.mcpTools?.length) return null;
        try {
          harnesses.externalMcpSelection(main, sessionId);
          return null;
        } catch (error) {
          if (error instanceof Error && error.name === 'SqliteError') throw error;
          return {
            field: 'mcpTools',
            code: 'CAPABILITY_DENIED',
            message: 'The selected external MCP tools are unavailable.',
          };
        }
      }
      const skills = [...(main.skills ?? [])];
      const invoked = options.invokedSkill;
      if (
        invoked &&
        !skills.some(
          (ref) => ref.entry === invoked.entry && ref.resourceHash === invoked.resourceHash,
        )
      )
        skills.push(invoked);
      if (!main.harness && !skills.length && !main.mcpTools?.length) return null;
      const session = newSession ? null : corrals.session(sessionId);
      const projectId = newSession?.projectId ?? session?.projectId;
      if (!projectId)
        return {
          field: 'session',
          code: 'TARGET_NOT_FOUND',
          message: 'The conversation is unavailable.',
        };
      try {
        const result = harnesses.preview(
          {
            purpose: 'main',
            ...(main.harness &&
            !options.harness &&
            options.taskScope !== 'review_only' &&
            !session?.reviewPrOrigin
              ? { target: { kind: 'conversation_lead' as const } }
              : {}),
            ...(main.harness ? { harness: main.harness } : {}),
            ...(main.mcpTools ? { mcpTools: main.mcpTools } : {}),
            ...(skills.length ? { skills } : {}),
          },
          projectId,
          undefined,
          newSession ? undefined : sessionId,
        );
        if (result.snapshot) {
          if (
            options.checkIds?.length &&
            !handoffStarts.get(commandId)?.meetingHandoff?.automaticChecks &&
            !result.snapshot.allowedTools.includes('run_check')
          )
            return {
              field: 'harness',
              code: 'CAPABILITY_DENIED',
              message: 'The selected harness does not allow required checks.',
            };
          return null;
        }
        if (result.problem)
          return {
            field: 'skills',
            code: 'CAPABILITY_DENIED',
            message:
              'A selected skill changed, is disabled or is unavailable. Review the skill selection.',
          };
        if (result.mcpProblem)
          return {
            field: 'mcpTools',
            code: 'CAPABILITY_DENIED',
            message: 'Review the tools allowed for this conversation.',
          };
      } catch (error) {
        if (error instanceof Error && error.name === 'SqliteError') throw error;
      }
      return {
        field: 'harness',
        code: 'CAPABILITY_DENIED',
        message: 'The selected harness is unavailable or untrusted.',
      };
    },
    startRun: async (request, signal, models, options) => {
      const admission = schedules.admission(signal);
      const startTree =
        admission?.startTree ??
        (request.sessionId ? await files.currentTree(request.sessionId) : null);
      if (signal?.aborted) throw new Error('the request was cancelled before a run started');
      if (
        handoffStarts.has(request.commandId) &&
        request.sessionId &&
        activeSessionRun(request.sessionId)
      )
        return {
          runId: null,
          receipt: refusedStart(request, {
            code: 'RUN_ALREADY_ACTIVE',
            message: 'The target session is already running.',
          }),
        };
      const launch = () =>
        coordinator.startRun(request, models, {
          ...options,
          meetingHandoff: handoffStarts.get(request.commandId)?.meetingHandoff,
          scheduledOccurrence: admission?.origin,
        });
      const result = admission ? admission.start(launch) : launch();
      if (result.runId && startTree && request.sessionId)
        await trackRunFiles(result.runId, request.sessionId, startTree);
      return result;
    },
    previousStart: (commandId, requestHash, sessionId) =>
      coordinator.startResult(commandId, requestHash, sessionId),
    ...admission,
  });
  type WorkStartResult = Awaited<ReturnType<typeof workStarter.start>>;
  const pendingStarts = new Map<string, { sessionId: string; controller: AbortController }>();
  const schedules: ScheduleRuntime = new ScheduleRuntime({
    db,
    corrals,
    files,
    coordinator,
    now: () => clock.nowIso(),
    id: () => ids.next('artifact').replace(/^art_/, 'schedule_'),
    timers: options.timers ?? systemTimers,
    busy: (sessionId) =>
      activeSessionRun(sessionId) ||
      !!files.setupHolder(sessionId) ||
      [...pendingStarts.values()].some((r) => r.sessionId === sessionId),
    active: (runId) => {
      const run = store.getRun(runId);
      if (!run) return false;
      const work = store.getWorkRequest(run.snapshot.requestId);
      return work
        ? !TERMINAL_WORK_PHASES.has(work.phase)
        : !TERMINAL_RUN_STATUSES.has(run.projection.status);
    },
    succeeded: (runId) => {
      const run = store.getRun(runId);
      if (!run) return false;
      const work = store.getWorkRequest(run.snapshot.requestId);
      return work ? work.phase === 'completed' : run.projection.status === 'succeeded';
    },
    openPullRequests: async (projectId) => {
      const repository = (await githubProject(projectId))?.originRepository;
      if (!repository) return null;
      const read = await gh([
        'pr',
        'list',
        '--repo',
        repository,
        '--state',
        'open',
        '--limit',
        '1000',
        '--json',
        'number,headRefOid,baseRefName,isDraft',
      ]);
      if (read.code !== 0) return null;
      return z
        .array(
          z.object({
            number: z.number(),
            headRefOid: z.string(),
            baseRefName: z.string(),
            isDraft: z.boolean(),
          }),
        )
        .parse(JSON.parse(read.stdout))
        .sort((a, b) => a.number - b.number);
    },
    preflight: workStarter.preflight,
    startWork: (request, context) => workStarter.start(request, context),
  });
  scheduleRuntime = schedules;
  registerScheduleRoutes(app, schedules.service);
  resources.defer(() => schedules.service.close());
  resources.defer(() => {
    for (const pending of pendingStarts.values()) pending.controller.abort();
  });
  const cancelledStart = (commandId: string): WorkStartResult => ({
    runId: null,
    receipt: {
      commandId,
      runId: 'none',
      status: 'cancelled',
      acceptedSeq: null,
      target: 'run:none',
      requestedBoundary: 'immediate',
      relatedEventIds: [],
    },
  });
  const recordedStart = (commandId: string) => coordinator.startResult(commandId);
  const handoffWork = (firstRunId: string) => {
    let runId = firstRunId;
    let repairCount = 0;
    for (;;) {
      const snapshot = coordinator.getRunSnapshot(runId);
      const work = snapshot && coordinator.getWorkRequest(snapshot.requestId);
      if (!work) return null;
      repairCount += work.round - 1;
      const recovery = continuations.read(work.currentRunId);
      if (recovery?.status !== 'continued') return { work, repairCount };
      runId = recovery.successorRunId;
    }
  };
  const meetingHandoffs = new MeetingHandoffService(db, corrals, {
    workspace: { files, harnesses, coordinator },
    registeredScenarioIds: (projectId) =>
      (files.projectTools.latest(projectId)?.visualScenarios ?? []).map((s) => s.scenarioId),
    clock,
    activeRun: activeSessionRun,
    previous: recordedStart,
    start: async (input) => {
      const controller = new AbortController();
      handoffStarts.set(input.commandId, {
        sessionId: input.sessionId,
        controller,
        meetingHandoff: input.meetingHandoff,
      });
      try {
        const { advisor, ...execution } = input.execution;
        return await workStarter.start(
          {
            schemaVersion: SCHEMA_VERSION,
            commandId: input.commandId,
            sessionId: input.sessionId,
            brief: input.brief,
            mode: input.mode,
            ...execution,
            ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
          },
          { sessionCriteria: input.criteria, sessionAdvisor: advisor, signal: controller.signal },
        );
      } finally {
        if (handoffStarts.get(input.commandId)?.controller === controller)
          handoffStarts.delete(input.commandId);
      }
    },
    cancelStart: async (commandId, sessionId) => {
      const result = coordinator.cancelStart(commandId, sessionId);
      handoffStarts.get(commandId)?.controller.abort();
      if (result.receipt.error) throw new Error(result.receipt.error.message);
      if (!result.runId) return;
      const work = handoffWork(result.runId)?.work;
      if (!work || work.sessionId !== sessionId)
        throw new Error('The target request is unavailable.');
      if (TERMINAL_WORK_PHASES.has(work.phase) || work.phase === 'stopping') return;
      const runId = work.currentRunId;
      const projection = coordinator.getSnapshot(runId).projection;
      const cancellation = TERMINAL_RUN_STATUSES.has(projection.status)
        ? await coordinator.controlWork({
            requestId: work.requestId,
            runId,
            revision: work.revision,
            action: 'stop',
            commandId: `${commandId}_stop_${work.round}_${work.revision}`,
          })
        : coordinator.submit({
            schemaVersion: SCHEMA_VERSION,
            commandId: `${commandId}_cancel_${work.round}_${projection.controlRevision}`,
            runId,
            expectedControlRevision: projection.controlRevision,
            type: 'cancel',
            payload: { scope: { kind: 'run' }, reason: 'User cancelled the meeting handoff' },
          });
      if (cancellation.error) throw new Error(cancellation.error.message);
    },
    runResult: (firstRunId) => {
      const current = handoffWork(firstRunId);
      if (!current) return null;
      const { work, repairCount } = current;
      const runId = work.currentRunId;
      const { projection } = coordinator.getSnapshot(runId);
      const artifactVersionId = projection.output?.artifactVersionIds[0] ?? null;
      return {
        runId,
        phase: work.phase,
        status: projection.status,
        artifactVersionId,
        repairCount,
        conditions: work,
        text:
          (artifactVersionId ? coordinator.getArtifactText(runId, artifactVersionId) : null) ??
          coordinator.getConversationTurn(runId)?.answer ??
          null,
      };
    },
    discuss: (sessionId, request, workResult) =>
      meetings.send(sessionId, request, { quotedText: true, workResult }),
  });
  registerMeetingHandoffRoutes(app, meetingHandoffs);
  registerMeetingBotRoutes(app, bots, () => assistant.read()?.name);
  registerAssistantRoutes(app, {
    profiles: assistant,
    bots: () => bots.list(),
    status: () => workStatus(),
  });
  proposals = new AssistantProposals({
    path: join(workspace.root, '.corral-state', 'assistant-proposals.json'),
    db,
    sessions: corrals,
    bots,
    meetings,
    profile: () => assistant.known(),
    canJudge: async (judge) => (await registry?.canJudge(judge)) ?? false,
    lastChoice: (projectId, mode) => lastChoice(db, 'project_id', projectId, mode),
    run: (runId) => {
      const run = store.getRun(runId);
      return run && { projection: run.projection, mode: run.snapshot.mode };
    },
    artifact: (runId, ref) => coordinator.getArtifactText(runId, ref),
    lastSaid: (runId) => store.getConversationTurn(runId)?.answer ?? null,
    row: (projectId, sessionId) => {
      const { waiting, running, finished } = workStatus({ projectId, sessionId, days: null });
      return [...waiting.rows, ...running.rows, ...finished.rows][0];
    },
    startWork: (work, { title, choice, workingCopy, permissionMode }, mode) =>
      acceptOutsideWork({ ...outsideWork, mode }, work, {
        title,
        choice,
        workingCopy,
        ...(permissionMode ? { permissionMode } : {}),
      }),
  });
  registerAssistantProposalRoutes(app, proposals);
  const sheets = petSheets(join(workspace.root, '.corral-state', 'meeting-pets'));
  registerMeetingPetRoutes(
    app,
    sheets,
    installedPets(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'pets'), sheets),
    imageGeneration,
  );
  resources.defer(() => {
    for (const { controller } of handoffStarts.values()) controller.abort();
  });
  type SessionRunBody = z.infer<typeof SessionRunRequest>;
  app.post('/api/v1/runs/prepare', async (request, reply) => {
    const body = parse(SessionRunRequest, request, reply);
    if (!body) return reply;
    const session = corrals.session(body.sessionId);
    if (!session) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
    if (session.meeting || body.commandId.startsWith('meeting_'))
      return {
        ready: false,
        problems: [
          {
            field: 'session',
            code: 'CAPABILITY_DENIED',
            message: 'Meeting answers start through their rounds only.',
          },
        ],
      };
    return workStarter.prepare(body, {
      sessionAdvisor: session.advisor,
      sessionCriteria: body.goal?.criteria ?? session.criteria,
    });
  });
  const startSessionRun = async (
    body: SessionRunBody,
    signal: AbortSignal,
    controller: AbortController,
    preparedModels?: Record<string, ModelProfileSnapshot>,
    queued?: { entryId: string; entryRevision: string },
  ): Promise<
    | { ok: false; code: ErrorCode; message: string; owner?: CommandError['owner'] }
    | { ok: true; result: WorkStartResult; resend: boolean }
  > => {
    if (body.commandId.startsWith('meeting_'))
      return {
        ok: false,
        code: 'CAPABILITY_DENIED',
        message: 'Meeting start commands belong to the meeting service.',
      };
    const resend = coordinator.hasStartCommand(body.commandId);
    // A resend returns its first start, so the session is read for a new admission only.
    let sessionCriteria: string[] | undefined;
    let sessionAdvisor: WorkSession['advisor'];
    if (!resend) {
      const candidate = corrals.session(body.sessionId);
      const wake =
        queued && candidate?.entries.find((e) => e.entryId === queued.entryId)?.pullRequest;
      if (
        queued &&
        wake &&
        !(await pullRequestWatch?.canStart(body.sessionId, queued.entryId, wake))
      )
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          message: 'The PR wake is no longer current.',
        };
      const session = wake ? corrals.session(body.sessionId) : candidate;
      if (!session) return { ok: false, code: 'TARGET_NOT_FOUND', message: 'no such session' };
      if (queued && session.archivedAt)
        return { ok: false, code: 'TARGET_TERMINAL', message: 'The conversation was archived.' };
      const queueEntry = queued
        ? session.entries.find((entry) => entry.entryId === queued.entryId)
        : session.entries.find(
            (entry) =>
              entry.steering && queuedSessionCommandId(session.sessionId, entry) === body.commandId,
          );
      if (
        queueEntry?.steering?.status === 'accepted' ||
        queueEntry?.steering?.status === 'delivered' ||
        (queued &&
          (!queueEntry ||
            queueEntry.state !== 'queued' ||
            queueEntry.steering?.status === 'delivery_unknown' ||
            queueEntryRevision(queueEntry) !== queued.entryRevision))
      )
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          message: 'The queued entry changed before start.',
        };
      if (session.meeting)
        return {
          ok: false,
          code: 'CAPABILITY_DENIED',
          message: 'A meeting starts answers through its rounds only.',
        };
      sessionCriteria = session.criteria;
      sessionAdvisor = session.advisor;
      const setup = files.setupHolder(body.sessionId);
      if (setup)
        return {
          ok: false,
          code: 'RUN_ALREADY_ACTIVE',
          message: 'this working copy is being set up',
          owner: setup,
        };
    }
    const goalWork = body.goal ? { kind: 'set' as const, input: body.goal } : undefined;
    sessionCriteria = body.goal?.criteria ?? sessionCriteria;
    const work = workStarter.start(body, {
      goalWork,
      signal,
      preparedModels,
      sessionCriteria,
      sessionAdvisor,
    });
    if (!pendingStarts.has(body.commandId)) {
      const pending = { sessionId: body.sessionId, controller };
      pendingStarts.set(body.commandId, pending);
      const clear = () => {
        if (pendingStarts.get(body.commandId) === pending) pendingStarts.delete(body.commandId);
      };
      void work.then(clear, clear);
    }
    return { ok: true, result: await work, resend };
  };
  app.post('/api/v1/runs', async (request, reply) => {
    const body = parse(SessionRunRequest, request, reply);
    if (!body) return reply;
    const dropped = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) dropped.abort();
    };
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed || request.raw.aborted) dropped.abort();
    try {
      const started = await startSessionRun(body, dropped.signal, dropped);
      if (!started.ok) return fail(reply, started.code, started.message, started.owner);
      const { result, resend } = started;
      const status = result.receipt.error ? STATUS[result.receipt.error.code] : resend ? 200 : 201;
      return reply.code(status).send(result);
    } catch (error) {
      if (dropped.signal.aborted) {
        if (reply.raw.destroyed) return reply;
        return reply.send(recordedStart(body.commandId) ?? cancelledStart(body.commandId));
      }
      if (recordedStart(body.commandId)?.receipt.status === 'cancelled')
        return reply.send(recordedStart(body.commandId) ?? cancelledStart(body.commandId));
      throw error;
    } finally {
      reply.raw.off('close', onClose);
    }
  });
  // The server starts a session's first queued request when this process sees its run end.
  // Each start has its own controller: cancelling one queued start must not stop the others.
  const queueStarts = new Set<AbortController>();
  let queueClosed = false;
  resources.defer(() => {
    queueClosed = true;
    for (const controller of queueStarts) controller.abort();
    sessionQueue?.close();
  });
  pullRequestWatch = new PullRequestWatcher({
    db,
    now: () => clock.nowIso(),
    timers: options.timers ?? systemTimers,
    getSession: (sessionId) => corrals.getSession(sessionId),
    addEntry: (sessionId, entry) => corrals.addSessionEntry(sessionId, entry),
    dismissEntry: async (sessionId, entryId, reason) =>
      (
        await corrals.updateSessionEntry(sessionId, entryId, {
          state: 'dismissed',
          dismissal: { by: 'corral', reason },
        })
      ).ok,
    read: async (sessionId) => {
      const view = await pullRequests.view(sessionId, true, 'server');
      return view.kind === 'open' || view.kind === 'none';
    },
    branch: (sessionId) => pullRequests.branch(sessionId),
    queued: (sessionId) => void sessionQueue?.onEntryQueued(sessionId),
    body: (sessionId, target) => void prBodyWriter.sweep(sessionId, target),
  });
  pullRequestWatch.resume();
  resources.defer(() => pullRequestWatch?.close());
  sessionQueue = createSessionQueue({
    repository: corrals,
    runs: (scope) => coordinator.listRuns(scope),
    workPending: (sessionId) => coordinator.hasPendingWork(sessionId),
    setupRunning: (sessionId) => !!files.setupHolder(sessionId),
    directiveRun: (sessionId, directiveId) =>
      coordinator
        .listRuns({ sessionId })
        .find(
          (run) =>
            coordinator.findSnapshot(run.runId)?.projection.directives[directiveId] !== undefined,
        )?.runId ?? null,
    start: async (request, queued) => {
      if (queueClosed) return { ok: false, code: 'CANCELLED' };
      const controller = new AbortController();
      queueStarts.add(controller);
      const started = await startSessionRun(
        { ...request, schemaVersion: SCHEMA_VERSION },
        controller.signal,
        controller,
        undefined,
        queued,
      ).finally(() => queueStarts.delete(controller));
      if (!started.ok) return { ok: false, code: started.code };
      return {
        ok: true,
        runId: started.result.runId,
        error: started.result.receipt.error ?? null,
      };
    },
    projection: (runId) => coordinator.findSnapshot(runId)?.projection ?? null,
    now: () => Date.parse(clock.nowIso()),
    timer: (_sessionId, at, fire) => {
      // A timeout longer than the platform's limit fires early; the queue then arms it again.
      const delay = Math.min(Math.max(0, Date.parse(at) - Date.parse(clock.nowIso())), 2 ** 31 - 1);
      const handle = setTimeout(() => {
        if (!queueClosed) fire();
      }, delay);
      handle.unref?.();
      return () => clearTimeout(handle);
    },
    log: (sessionId, code) => console.warn(`session queue: ${sessionId} ${code}`),
  });
  goalRunner = new GoalRunner({
    recoveryPending: (id) => continuations.read(id)?.status === 'pending',
    coordinator,
    files,
    registry: registry ?? undefined,
    attempts: modelAttempts,
    clock,
    timers: options.timers ?? systemTimers,
    ids,
  });
  resources.defer(() => goalRunner?.close());
  resources.defer(() => coordinator.closeWorkRequests());
  goalRunner.resume();
  void (async () => {
    const projects = await corrals.listProjects();
    const sessions = (
      await Promise.all(
        [...projects.map((project) => project.projectId), ASSISTANT_PROJECT_ID].map((id) =>
          corrals.listSessions(id),
        ),
      )
    ).flat();
    await sessionQueue?.resume(sessions);
    await proposals?.resume();
  })().catch((error: unknown) =>
    console.warn(`session queue: resume ${error instanceof Error ? error.name : 'unknown'}`),
  );
  const queueSaveId = (sessionId: string, commandId: string) =>
    'queue_save_' +
    createHash('sha256')
      .update(canonicalJson([sessionId, commandId]))
      .digest('hex');
  app.post<{ Params: { commandId: string } }>(
    '/api/v1/runs/:commandId/cancel',
    async (request, reply) => {
      const body = parse(
        z.strictObject({
          sessionId: Identifier,
          cancelCommandId: Identifier,
          queueRevision: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .optional(),
        }),
        request,
        reply,
      );
      if (!body) return reply;
      const { commandId } = request.params;
      if (!Identifier.safeParse(commandId).success)
        return fail(reply, 'SCHEMA_INVALID', 'invalid start command');
      if (commandId.startsWith('meeting_'))
        return fail(
          reply,
          'CAPABILITY_DENIED',
          'Meeting start commands belong to the meeting service.',
        );
      if (body.cancelCommandId === commandId)
        return fail(reply, 'SCHEMA_INVALID', 'cancellation needs its own command ID');
      const session = corrals.session(body.sessionId);
      if (!session) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      const pending = pendingStarts.get(commandId);
      const previous = recordedStart(commandId);
      const run = previous?.runId ? coordinator.findRunSummary(previous.runId) : null;
      if (
        (pending && pending.sessionId !== body.sessionId) ||
        (run && run.sessionId !== body.sessionId)
      )
        return fail(reply, 'TARGET_NOT_FOUND', 'no such request in this session');
      if (body.queueRevision) {
        const entry = session.entries.find((item) => item.commandId === commandId);
        const withdrawn = { queue: 'withdrawn', start: null, cancellation: null };
        if (!entry) {
          if (pending || previous || session.meeting)
            return fail(reply, 'REVISION_CONFLICT', 'No matching queue submission.');
          const fence = coordinator.cancelStart(
            queueSaveId(body.sessionId, commandId),
            body.sessionId,
          );
          if (fence.receipt.status !== 'cancelled')
            return fail(reply, 'REVISION_CONFLICT', 'Could not withdraw the queue submission.');
          return withdrawn;
        }
        if (
          entry.intent !== 'queue' ||
          entry.steering ||
          entry.carriedFrom ||
          entry.resend ||
          entry.pullRequest ||
          queueSubmissionRevision(body.sessionId, entry) !== body.queueRevision
        )
          return fail(reply, 'REVISION_CONFLICT', 'The queued request changed.');
        if (previous?.runId) return { queue: 'started', start: previous, cancellation: null };
        if (entry.state === 'dismissed' && entry.dismissal?.reason === 'removed') return withdrawn;
        if (entry.state !== 'queued')
          return fail(reply, 'REVISION_CONFLICT', 'The request is no longer queued.');
        const fence = coordinator.cancelStart(commandId, body.sessionId);
        if (fence.receipt.status !== 'cancelled')
          return fail(reply, 'REVISION_CONFLICT', 'Could not withdraw the queue submission.');
        pending?.controller.abort();
        const saved = corrals.updateSessionEntryNow(body.sessionId, entry.entryId, {
          state: 'dismissed',
          dismissal: { by: 'person', reason: 'removed' },
        });
        if (!saved.ok) return sessionReply(reply, saved, false);
        void sessionQueue?.onEntryQueued(body.sessionId);
        return withdrawn;
      }
      const stopped = coordinator.cancelStart(commandId, body.sessionId);
      pending?.controller.abort();
      if (stopped.receipt.error)
        return fail(reply, stopped.receipt.error.code, stopped.receipt.error.message);
      if (!stopped.runId) return { start: null, cancellation: null };

      const committed = coordinator.findRunSummary(stopped.runId);
      if (committed?.sessionId !== body.sessionId)
        return fail(reply, 'TARGET_NOT_FOUND', 'no such request in this session');
      const cancellation = await coordinator.cancelStartedRequest(
        stopped.runId,
        body.sessionId,
        body.cancelCommandId,
      );
      return { start: stopped, cancellation };
    },
  );

  // ── Work folders and file changes ───────────────────────────────────
  async function trackRunFiles(runId: string, sessionId: string, startTree?: string) {
    if (!(await files.startBaseline(runId)) && startTree)
      await files.recordRunStart(runId, sessionId, startTree);
  }
  const workspaceFail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof ResultRefusal)
      return fail(reply, error.code, error.code, undefined, error.reason);
    if (error instanceof PrReadError)
      return fail(
        reply,
        error.kind === 'read_failed' ? 'PULL_REQUEST_READ_FAILED' : 'CAPABILITY_DENIED',
        error.message,
        undefined,
        error.kind,
      );
    if (error instanceof FeatureError)
      return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    if (error instanceof ContentReviewRequired)
      return reply.code(403).send({
        error: {
          code: error.code,
          message: error.message,
          recovery: { kind: 'review_repository_trust' },
        },
      });
    if (error instanceof WorktreeSourceError || error instanceof PreparationRefusal)
      return fail(reply, error.code, error.message, undefined, error.reason);
    if (error instanceof WorkspaceError) return fail(reply, error.code, error.message);
    if (error instanceof ToolRefusal) return fail(reply, error.code, error.message, error.owner);
    // Git's message can name local paths; only the step is reported.
    return fail(reply, 'STORAGE_UNAVAILABLE', 'the folder operation failed');
  };
  const sessionOr404 = async (reply: FastifyReply, sessionId: string) => {
    const session = await corrals.getSession(sessionId);
    if (!session) void fail(reply, 'TARGET_NOT_FOUND', 'no such session');
    return session;
  };
  registerTerminalRoutes(app, {
    terminals: files.terminals,
    hasSession: async (sessionId) => Boolean(await corrals.getSession(sessionId)),
    fail,
    streams,
    limiter: terminalLimiter,
  });
  const runEnded = (runId: string) => {
    const status = coordinator.findRunSummary(runId)?.status;
    return status ? TERMINAL_RUN_STATUSES.has(status) : true;
  };
  type ProjectParams = { Params: { projectId: string } };
  type SessionParams = { Params: { sessionId: string } };

  app.addContentTypeParser(
    'image/png',
    { parseAs: 'buffer', bodyLimit: IMAGE_MAX_BYTES },
    (_request, body, done) => done(null, body),
  );
  app.post<SessionParams & { Querystring: { name?: string } }>(
    '/api/v1/sessions/:sessionId/images',
    { bodyLimit: IMAGE_MAX_BYTES },
    async (request, reply) => {
      try {
        const named = ImageAttachment.shape.name.safeParse(request.query.name);
        if (!named.success) return fail(reply, 'SCHEMA_INVALID', 'image name is invalid');
        const name = named.data;
        if (request.headers['content-type'] !== 'image/png' || !Buffer.isBuffer(request.body))
          return fail(reply, 'SCHEMA_INVALID', 'normalized PNG input required');
        return reply.code(201).send(images.put(request.params.sessionId, name, request.body));
      } catch (error) {
        if (error instanceof ImageRefusal) return fail(reply, error.code, error.message);
        return fail(reply, 'STORAGE_UNAVAILABLE', 'image could not be stored');
      }
    },
  );
  app.get<{ Params: { sessionId: string; imageId: string } }>(
    '/api/v1/sessions/:sessionId/images/:imageId',
    async (request, reply) => {
      try {
        const image = images.body(request.params.sessionId, request.params.imageId);
        if (!image) return fail(reply, 'TARGET_NOT_FOUND', 'image is unavailable in this session');
        return reply
          .header('cache-control', 'no-store')
          .header('content-type', 'image/png')
          .header('x-content-type-options', 'nosniff')
          .send(image.bytes);
      } catch {
        return fail(reply, 'STORAGE_UNAVAILABLE', 'image integrity could not be verified');
      }
    },
  );

  app.post<SessionParams>('/api/v1/sessions/:sessionId/hunks/preview', async (request, reply) => {
    const body = parse(HunkRequest, request, reply);
    if (!body) return reply;
    try {
      return await files.hunks(request.params.sessionId, body);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/hunks/plan', async (request, reply) => {
    const body = parse(HunkPlanRequest, request, reply);
    if (!body) return reply;
    try {
      return await coordinator.withFileRestore(
        () => files.planHunks(request.params.sessionId, body),
        request.params.sessionId,
      );
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });

  app.get<SessionParams>('/api/v1/sessions/:sessionId/checkpoints', async (request) => ({
    checkpoints: files.checkpoints(request.params.sessionId),
    restores: files.checkpointRestores(request.params.sessionId),
  }));
  app.post<SessionParams>('/api/v1/sessions/:sessionId/checkpoints', async (request, reply) => {
    const body = parse(CaptureCheckpoint, request, reply);
    if (!body) return reply;
    try {
      return await coordinator.withFileRestore(
        () => files.captureCheckpoint(request.params.sessionId, body),
        request.params.sessionId,
      );
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/checkpoints/pin', async (request, reply) => {
    const body = parse(
      z.strictObject({ checkpointId: Identifier, pinned: z.boolean() }),
      request,
      reply,
    );
    if (!body) return reply;
    try {
      files.pinCheckpoint(request.params.sessionId, body.checkpointId, body.pinned);
      return reply.code(204).send();
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/checkpoints/prune',
    async (request, reply) => {
      const body = parse(z.strictObject({}), request, reply);
      if (!body) return reply;
      try {
        return await coordinator.withFileRestore(
          () => files.pruneCheckpoints(request.params.sessionId),
          request.params.sessionId,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/checkpoints/plan',
    async (request, reply) => {
      const body = parse(
        RestoreCheckpoint.pick({ checkpointId: true, manifestHash: true }),
        request,
        reply,
      );
      if (!body) return reply;
      try {
        return await files.planCheckpointRestore(
          request.params.sessionId,
          body.checkpointId,
          body.manifestHash,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/checkpoints/restore',
    async (request, reply) => {
      const body = parse(RestoreCheckpoint, request, reply);
      if (!body) return reply;
      try {
        return await coordinator.withFileRestore(
          () => files.restoreCheckpoint(request.params.sessionId, body),
          request.params.sessionId,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );

  const gitFail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof WorkspaceError || error instanceof ToolRefusal)
      return fail(
        reply,
        error.code,
        error.message,
        error instanceof ToolRefusal ? error.owner : undefined,
      );
    return fail(reply, 'STORAGE_UNAVAILABLE', 'the Git request failed');
  };
  const GitDiffQuery = GitDiffRequest.omit({ target: true, head: true }).extend({
    target: z.string().max(4096),
    head: z.string().max(64),
  });
  registerGitAdvancedRoutes(app, files, gitFail);
  const observeParentMerge = async (id: string, parentId: string) => {
    const { merged, childHead, ...view } = await files.parentMerge(id, parentId);
    if (childHead) sessionTriage.observeHead(id, childHead.head, childHead.generation);
    if (merged) {
      sessionTriage.observe(
        id,
        'parent_merged',
        `${parentId}:${merged.head}`,
        clock.nowIso(),
        merged.generation,
      );
      await sessionTriage.refresh(id);
    } else if (view.commits !== null && view.commits > 0) {
      sessionTriage.clearParentMerge(id, parentId);
    }
    return view;
  };
  const observeSessionHead = async (id: string, head: string | null, generation: number) => {
    sessionTriage.observeHead(id, head, generation);
    const relations = db
      .prepare(`
      SELECT id, parent_session_id FROM ${publishedWorkSessions}
      WHERE parent_session_id=? OR (id=? AND parent_session_id IS NOT NULL)
    `)
      .all(id, id) as { id: string; parent_session_id: string }[];
    for (const child of relations)
      await observeParentMerge(child.id, child.parent_session_id).catch(() => {});
  };
  const commitMessageProfile = (session: WorkSession | null) => {
    if (!registry || !session || session.archivedAt) return undefined;
    const saved = session.choice?.modelProfile ?? null;
    const profileId = registry.textProfile(saved, saved !== null)?.profileId;
    return profileId && registry.resolve(profileId, 'live').ok ? profileId : undefined;
  };
  // The browser chooses a registered scope, never an absolute filesystem root.
  for (const [kind, base] of [
    ['project', '/api/v1/projects/:id/workspace'],
    ['session', '/api/v1/sessions/:id/worktree'],
  ] as const) {
    app.get<{ Params: { id: string } }>(`${base}/git/commits`, async (request, reply) => {
      const q = GitCommitPageQuery.safeParse(request.query);
      if (!q.success) return fail(reply, 'SCHEMA_INVALID', 'invalid_commit_page');
      try {
        return await files.gitCommits({ kind, id: request.params.id }, q.data);
      } catch (e) {
        return gitFail(reply, e);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/git/comparison`, async (request, reply) => {
      const q = GitComparisonQuery.safeParse(request.query);
      if (!q.success) return fail(reply, 'SCHEMA_INVALID', 'invalid_comparison');
      try {
        return await files.gitComparison({ kind, id: request.params.id }, q.data);
      } catch (e) {
        return gitFail(reply, e);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/git/refs`, async (request, reply) => {
      const query = GitRefPageQuery.safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid_ref_page');
      try {
        return await files.gitRefs({ kind, id: request.params.id }, query.data);
      } catch (error) {
        return gitFail(reply, error);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/git/status`, async (request, reply) => {
      if (!z.strictObject({}).safeParse(request.query).success)
        return fail(reply, 'SCHEMA_INVALID', 'Git status takes no query parameters');
      try {
        const { id } = request.params;
        const status = await files.gitStatus({ kind, id });
        if (status.target.kind === 'session') {
          status.commitMessageModelReady = Boolean(
            commitMessageProfile(await corrals.getSession(id)),
          );
          await observeSessionHead(id, status.head.oid, status.target.copyGeneration);
        }
        return status;
      } catch (error) {
        return gitFail(reply, error);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/git/diff`, async (request, reply) => {
      const query = GitDiffQuery.safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid Git diff query');
      let target: unknown;
      try {
        target = JSON.parse(query.data.target);
      } catch {
        return fail(reply, 'SCHEMA_INVALID', 'invalid Git target');
      }
      const input = GitDiffRequest.safeParse({
        ...query.data,
        target,
        head: query.data.head === '' ? null : query.data.head,
      });
      if (!input.success) return fail(reply, 'SCHEMA_INVALID', 'invalid Git diff query');
      try {
        return await files.gitDiff({ kind, id: request.params.id }, input.data);
      } catch (error) {
        return gitFail(reply, error);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/files`, async (request, reply) => {
      const query = z
        .strictObject({ path: z.string().max(4096).default('') })
        .safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'path must be relative');
      try {
        return await files.listFiles({ kind, id: request.params.id }, query.data.path);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    });
    // names for an `@` reference, ranked; never file contents.
    app.get<{ Params: { id: string } }>(`${base}/search`, async (request, reply) => {
      const query = z
        .strictObject({
          q: z.string().max(200).default(''),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        })
        .safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'q and limit are invalid');
      const dropped = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) dropped.abort();
      };
      reply.raw.once('close', onClose);
      if (reply.raw.destroyed || request.raw.aborted) dropped.abort();
      try {
        return await files.searchPaths(
          { kind, id: request.params.id },
          query.data.q,
          query.data.limit,
          dropped.signal,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      } finally {
        reply.raw.off('close', onClose);
      }
    });
    app.get<{ Params: { id: string } }>(`${base}/file`, async (request, reply) => {
      const query = z.strictObject({ path: z.string().min(1).max(4096) }).safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'path is required');
      try {
        return await files.readFile({ kind, id: request.params.id }, query.data.path);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    });
  }

  registerPrBodySettings(app, { db, now, parse, fail });
  const prImagesPath = '/api/v1/projects/:projectId/pr-images';
  const projectExists = (id: string) =>
    db.prepare('SELECT 1 FROM projects WHERE id=? AND deleted_at IS NULL').get(id);
  const inspectPrImages = async (id: string) => {
    const inspection = await prImages.inspectDestination(id);
    return { config: inspection.config, inspection };
  };
  const githubWork = new GitHubWork({
    gh,
    now,
    project: githubProject,
    projects: () => corrals.listProjects(),
    sessions: (id) => corrals.listSessions(id),
  });
  app.get('/api/v1/github/work', async (request, reply) => {
    const query = GitHubWorkQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid GitHub work query');
    const result = await githubWork.list(query.data);
    return result ?? fail(reply, 'SCHEMA_INVALID', 'unknown repository');
  });
  app.get<ProjectParams>('/api/v1/projects/:projectId/github-item', async (request, reply) => {
    const query = GitHubDetailQuery.safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid GitHub item query');
    const result = await githubWork.detail(request.params.projectId, query.data);
    if (!result) return fail(reply, 'REVISION_CONFLICT', 'The linked repository changed');
    return result.ok
      ? result.detail
      : fail(
          reply,
          result.code,
          result.message,
          undefined,
          'reason' in result ? result.reason : undefined,
        );
  });
  app.get<ProjectParams>('/api/v1/projects/:projectId/pull-requests', async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    const query = z
      .strictObject({ filter: ProjectPullRequestFilter.default('all') })
      .safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid pull request filter');
    const project = await githubProject(projectId);
    if (!project?.originRepository)
      return fail(reply, 'CAPABILITY_DENIED', 'A GitHub origin is required');
    return projectPullRequests.list(
      { ...project, projectId, repository: project.originRepository },
      query.data.filter,
    );
  });
  app.get<ProjectParams>(prImagesPath, async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    return prImages.settings(projectId);
  });
  app.put<ProjectParams>(prImagesPath, async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    const config = parse(PullRequestImagesConfig, request, reply);
    if (!config) return reply;
    try {
      prImages.save(projectId, config);
    } catch (error) {
      if (error instanceof PrImagesError)
        return fail(reply, error.code, error.message, undefined, error.reason);
      throw error;
    }
    return inspectPrImages(projectId);
  });
  app.post<ProjectParams>(prImagesPath + '/check', async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    return inspectPrImages(projectId);
  });
  app.get<ProjectParams>('/api/v1/projects/:projectId/worktrees', async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    const rows = db
      .prepare<[string], { id: string }>(`
      SELECT s.id FROM ${publishedWorkSessions} s JOIN session_worktrees w ON w.session_id=s.id
      WHERE s.project_id=? AND s.archived_at IS NULL AND w.removed_at IS NULL
    `)
      .all(projectId);
    const worktrees: {
      worktree: WorktreeView;
      git: { branch: string | null; changed: number } | null;
    }[] = [];
    const dropped = new AbortController();
    const onClose = () => dropped.abort();
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed || request.raw.aborted) dropped.abort();
    let next = 0;
    const read = async () => {
      while (!dropped.signal.aborted) {
        const row = rows[next++];
        if (!row) return;
        const worktree = files.worktreeView(row.id);
        if (!worktree) continue;
        const summary = worktree.missing
          ? null
          : await files.worktreeSummary(worktree, dropped.signal).catch(() => null);
        if (dropped.signal.aborted) return;
        if (summary) await observeSessionHead(row.id, summary.head.oid, worktree.copyGeneration);
        worktrees.push({
          worktree,
          git: summary ? { branch: summary.head.branch, changed: summary.changed } : null,
        });
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(4, rows.length) }, read));
      return { worktrees };
    } finally {
      reply.raw.off('close', onClose);
    }
  });
  app.get<ProjectParams>('/api/v1/projects/:projectId/workspace', async (request, reply) => {
    try {
      return { binding: await files.view(request.params.projectId) };
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.put<ProjectParams>('/api/v1/projects/:projectId/workspace', async (request, reply) => {
    const body = parse(z.strictObject({ path: z.string().min(1).max(4096) }), request, reply);
    if (!body) return reply;
    const project = (await corrals.listProjects()).find(
      (p) => p.projectId === request.params.projectId,
    );
    if (!project) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    try {
      return reply.code(201).send({ binding: await files.bind(project.projectId, body.path) });
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<ProjectParams>(
    '/api/v1/projects/:projectId/workspace/check-candidates',
    async (request, reply) => {
      try {
        return await files.checkCandidates(request.params.projectId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.patch<ProjectParams>('/api/v1/projects/:projectId/workspace', async (request, reply) => {
    const body = parse(WorkspaceConfiguration, request, reply);
    if (!body) return reply;
    try {
      return { binding: await files.configure(request.params.projectId, body) };
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.delete<ProjectParams>('/api/v1/projects/:projectId/workspace', async (request, reply) => {
    try {
      await files.unbind(request.params.projectId);
      return reply.code(204).send();
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });

  // The linked folder as Git sees it now: read only.
  app.get<ProjectParams>(
    '/api/v1/projects/:projectId/workspace/changes',
    async (request, reply) => {
      try {
        return await files.folderChanges(request.params.projectId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<ProjectParams & { Querystring: { path?: string } }>(
    '/api/v1/projects/:projectId/workspace/changes/file',
    async (request, reply) => {
      if (!request.query.path) return fail(reply, 'SCHEMA_INVALID', 'path is required');
      try {
        return await files.folderFileVersions(request.params.projectId, request.query.path);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/worktree', async (request, reply) => {
    if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
    return { worktree: files.worktreeView(request.params.sessionId) };
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/worktree', async (request, reply) => {
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    const body = parse(CreateSessionWorktree, request, reply);
    if (!body) return reply;
    try {
      await files.createWorktree(session.sessionId, session.projectId, undefined, body);
      await files.setupNewCopy(session.sessionId);
      return reply.code(201).send({ worktree: files.worktreeView(session.sessionId) });
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/worktree/setup', async (request, reply) => {
    const body = parse(
      z.strictObject({ operationId: Identifier, target: WorkspaceTarget }),
      request,
      reply,
    );
    if (!body) return reply;
    if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
    try {
      return await files.startSetup(request.params.sessionId, body);
    } catch (error) {
      return gitFail(reply, error);
    }
  });
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/setup/:operationId',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return files.setupDetail(request.params.sessionId, request.params.operationId);
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.post<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/setup/:operationId/stop',
    async (request, reply) => {
      const body = parse(z.strictObject({ target: WorkspaceTarget }), request, reply);
      if (!body) return reply;
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.stopSetup(
          request.params.sessionId,
          request.params.operationId,
          body.target,
        );
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/worktree/removal', async (request, reply) => {
    if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
    try {
      return await files.removalPlan(request.params.sessionId);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.delete<SessionParams>('/api/v1/sessions/:sessionId/worktree', async (request, reply) => {
    const query = z
      .strictObject({
        generation: z.coerce.number().int().min(1),
        lossConfirmation: DeleteSession.shape.lossConfirmation,
      })
      .safeParse(request.query);
    if (!query.success)
      return fail(reply, 'SCHEMA_INVALID', 'generation must be a copy generation');
    if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
    try {
      const { generation, lossConfirmation } = query.data;
      await files.removeWorktree(request.params.sessionId, generation, lossConfirmation);
      return reply.code(204).send();
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  const documentFail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof WorkspaceError || error instanceof ToolRefusal)
      return fail(
        reply,
        error.code,
        error.message,
        error instanceof ToolRefusal ? error.owner : undefined,
      );
    return fail(reply, 'STORAGE_UNAVAILABLE', 'the document operation failed');
  };
  registerFileEditRoutes(app, files, documentFail);
  registerDeploymentRoutes(app, files, documentFail);
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/worktree/search-contents',
    async (request, reply) => {
      const input = parse(ContentSearch, request, reply);
      if (!input) return reply;
      const dropped = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) dropped.abort();
      };
      reply.raw.once('close', onClose);
      if (reply.raw.destroyed || request.raw.aborted) dropped.abort();
      try {
        return await files.searchContents(request.params.sessionId, input, dropped.signal);
      } catch (error) {
        return documentFail(reply, error);
      } finally {
        reply.raw.off('close', onClose);
      }
    },
  );
  const contextPinDeps: ContextPinDeps = {
    session: (id) => corrals.getSession(id),
    runs: (sessionId) => coordinator.listRuns({ sessionId }),
    turn: (runId) => coordinator.getConversationTurn(runId),
    folders: async (id, projectId) => {
      const copy = files.copyOf(id);
      const bound = db
        .prepare('SELECT root_path FROM workspace_bindings WHERE project_id=?')
        .get(projectId) as { root_path: string } | undefined;
      return {
        repository: copy?.worktree ?? bound?.root_path ?? null,
        roots: [copy?.worktree, copy?.root, bound?.root_path].filter((root): root is string =>
          Boolean(root),
        ),
      };
    },
    gh,
    now,
  };
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/github-candidates',
    async (request, reply) => {
      const query = z.strictObject({ q: z.string().max(200).optional() }).safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'SCHEMA_INVALID');
      const result = await listGitHubCandidates(
        contextPinDeps,
        request.params.sessionId,
        query.data.q ?? '',
      );
      return result.ok
        ? { items: result.items }
        : fail(
            reply,
            result.code,
            result.message,
            undefined,
            'reason' in result ? result.reason : undefined,
          );
    },
  );
  app.post<SessionParams>('/api/v1/sessions/:sessionId/context-pin', async (request, reply) => {
    const input = parse(ContextPinRequest, request, reply);
    if (!input) return reply;
    const pinned = await pinContext(contextPinDeps, request.params.sessionId, input);
    return pinned.ok
      ? { attachment: pinned.attachment }
      : fail(reply, pinned.code, pinned.message, undefined, pinned.reason);
  });
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/worktree/document',
    async (request, reply) => {
      const query = z.strictObject({ path: z.string().min(1).max(4096) }).safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'path is required');
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.readDocument(request.params.sessionId, query.data.path);
      } catch (error) {
        return documentFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/worktree/documents',
    // One MiB of UTF-8 text may require six MiB after JSON escaping, plus the envelope.
    { bodyLimit: 7 * 1024 * 1024 },
    async (request, reply) => {
      const command = DocumentCommand.safeParse(request.body);
      if (!command.success) return fail(reply, 'SCHEMA_INVALID', 'invalid document command');
      if (command.data.target.sessionId !== request.params.sessionId)
        return fail(reply, 'SCHEMA_INVALID', 'document target does not match the session');
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.changeDocument(request.params.sessionId, command.data);
      } catch (error) {
        return documentFail(reply, error);
      }
    },
  );
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/document-operations/:operationId',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return files.documentOperation(request.params.sessionId, request.params.operationId);
      } catch (error) {
        return documentFail(reply, error);
      }
    },
  );
  // development tasks a person starts from the copy's package scripts.
  app.get<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/tasks',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      try {
        const sessionId = request.params.sessionId;
        const defined = projectTasks(db, session.projectId)?.tasks ?? [];
        const candidates = await files.taskCandidates(sessionId);
        return {
          candidates: defined.length ? { ...candidates, projectTasks: defined } : candidates,
          tasks: await files.tasks(sessionId),
        };
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/tasks',
    async (request, reply) => {
      const input = TaskStart.safeParse(request.body);
      if (!input.success) return fail(reply, 'SCHEMA_INVALID', 'invalid task');
      if (input.data.target.sessionId !== request.params.sessionId)
        return fail(reply, 'SCHEMA_INVALID', 'task target does not match the session');
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.startTask(request.params.sessionId, input.data);
      } catch (error) {
        if (
          error instanceof ToolRefusal &&
          error.code === 'RUN_ALREADY_ACTIVE' &&
          error.owner?.kind === 'terminal'
        ) {
          const uncertain = error.owner.state === 'uncertain';
          return fail(
            reply,
            error.code,
            uncertain
              ? 'Confirm the terminal has stopped before starting the task.'
              : 'Close the terminal before starting the task.',
            undefined,
            uncertain ? 'terminal_cleanup_unconfirmed' : 'terminal_active',
          );
        }
        return gitFail(reply, error);
      }
    },
  );
  app.get<{ Params: { sessionId: string; operationId: string }; Querystring: { offset?: string } }>(
    '/api/v1/sessions/:sessionId/worktree/tasks/:operationId/output',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      const offset = Number(request.query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        return fail(reply, 'SCHEMA_INVALID', 'invalid output offset');
      try {
        return (
          files.taskOutput(request.params.sessionId, request.params.operationId, offset) ?? {
            text: '',
            nextOffset: offset,
            bytes: 0,
            truncated: false,
          }
        );
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.post<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/tasks/:operationId/stop',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.stopTask(request.params.sessionId, request.params.operationId);
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/worktree/git/commit-message-proposal',
    async (request, reply) => {
      const body = parse(GitCommitMessageProposalRequest, request, reply);
      if (!body) return reply;
      const sessionId = request.params.sessionId;
      if (body.target.sessionId !== sessionId)
        return fail(reply, 'SCHEMA_INVALID', 'SCHEMA_INVALID');
      const session = await sessionOr404(reply, sessionId);
      if (!session) return reply;
      if (session.archivedAt) return fail(reply, 'TARGET_TERMINAL', 'TARGET_TERMINAL');
      const requestHash = createHash('sha256')
        .update(canonicalJson({ kind: 'git_commit_message', ...body }))
        .digest('hex');
      const refused = (
        code: ErrorCode,
        reason?: 'no_model' | 'generation_failed',
      ): ModelFailure => ({ ok: false, code, message: code, ...(reason && { reason }) });
      try {
        return await modelOperation<{ ok: true; proposal: GitCommitMessageProposal }>(
          reply,
          body.operationId,
          `${sessionId}/${requestHash}`,
          async (signal) => {
            try {
              if (signal.aborted) return refused('TARGET_TERMINAL');
              const profileId = commitMessageProfile(session);
              if (!registry || !profileId) return refused('MODEL_UNAVAILABLE', 'no_model');
              const content = await files.commitMessagePrompt(sessionId, body, signal);
              signal.throwIfAborted();
              const answer = await registry
                .requestOneText(
                  {
                    systemPrompt: COMMIT_MESSAGE_PROMPT,
                    content,
                    operationId: body.operationId,
                    profileId,
                    exactProfile: true,
                    sessionId,
                    maxTokens: 512,
                  },
                  signal,
                )
                .catch(() => null);
              signal.throwIfAborted();
              if (!answer || (!answer.ok && answer.code === 'REQUEST_OUTCOME_UNKNOWN'))
                return refused('REQUEST_OUTCOME_UNKNOWN');
              if (!answer.ok)
                return refused(
                  'MODEL_UNAVAILABLE',
                  answer.code === 'CAPABILITY_DENIED' ? 'no_model' : 'generation_failed',
                );
              const message =
                answer.stopReason === 'stop' ? proposedCommitMessage(answer.text) : null;
              if (!message) return refused('MODEL_UNAVAILABLE', 'generation_failed');
              await files.assertCommitMessageTarget(sessionId, body);
              const current = await corrals.getSession(sessionId);
              if (!current) return refused('TARGET_NOT_FOUND');
              if (current.archivedAt || signal.aborted) return refused('TARGET_TERMINAL');
              return { ok: true, proposal: { ...body, message } };
            } catch (error) {
              if (signal.aborted) return refused('TARGET_TERMINAL');
              return refused(
                error instanceof WorkspaceError || error instanceof ToolRefusal
                  ? error.code
                  : 'STORAGE_UNAVAILABLE',
              );
            }
          },
          (result) => result.proposal,
        );
      } catch {
        return fail(reply, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE');
      }
    },
  );
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/git/operations',
    async (request, reply) => {
      const command = GitWriteCommand.safeParse(request.body);
      if (!command.success) return fail(reply, 'SCHEMA_INVALID', 'invalid Git command');
      if (command.data.target.sessionId !== request.params.sessionId)
        return fail(reply, 'SCHEMA_INVALID', 'Git target does not match the session');
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.changeGit(request.params.sessionId, command.data);
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/git/operations/:operationId',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return await files.resolveGitOperation(
          request.params.sessionId,
          request.params.operationId,
        );
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  app.post<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/worktree/git/operations/:operationId/cancel',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return files.cancelGitOperation(request.params.sessionId, request.params.operationId);
      } catch (error) {
        return gitFail(reply, error);
      }
    },
  );
  const ScopeQuery = z.object({
    scope: z
      .enum(['session', 'review', 'run', 'call', 'runs', 'commit', 'branch'])
      .default('session'),
    runId: Identifier.optional(),
    toolCallId: Identifier.optional(),
    otherRunId: Identifier.optional(),
    commit: GitOid.optional(),
    baseRef: GitBranchRef.optional(),
    group: z.literal('run').optional(),
  });
  const scopeOf = ({
    scope,
    runId,
    toolCallId,
    otherRunId,
    commit,
    baseRef,
  }: z.infer<typeof ScopeQuery>): ChangeScope | null => {
    if (scope === 'session' || scope === 'review') return { kind: scope };
    if (scope === 'commit') return commit ? { kind: scope, commit } : null;
    if (scope === 'branch') return baseRef ? { kind: scope, baseRef } : null;
    if (!runId) return null;
    if (scope === 'run') return { kind: scope, runId };
    if (scope === 'call') return toolCallId ? { kind: scope, runId, toolCallId } : null;
    return otherRunId ? { kind: scope, runId, otherRunId } : null;
  };
  app.get<SessionParams>('/api/v1/sessions/:sessionId/changes', async (request, reply) => {
    const query = ScopeQuery.safeParse(request.query);
    const scope = query.success ? scopeOf(query.data) : null;
    const group = query.data?.group;
    if (!scope || (group && scope.kind !== 'session'))
      return fail(
        reply,
        'SCHEMA_INVALID',
        'scope=session|review|run (with runId)|call (with runId, toolCallId)|runs (with runId, otherRunId)|commit (with commit)|branch (with baseRef); group=run only with scope=session',
      );
    try {
      return await files.changes(request.params.sessionId, scope, runEnded, group);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<SessionParams>('/api/v1/sessions/:sessionId/changes/file', async (request, reply) => {
    const query = z
      .object({
        from: z.string().regex(/^[0-9a-f]{40,64}$/),
        to: z.string().regex(/^[0-9a-f]{40,64}$/),
        path: z.string().min(1).max(500),
      })
      .safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'from, to and path are required');
    try {
      return await files.fileVersions(
        request.params.sessionId,
        query.data.from,
        query.data.to,
        query.data.path,
      );
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/review/search', async (request, reply) => {
    const input = parse(ComparisonSearch, request, reply);
    if (!input) return reply;
    const dropped = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) dropped.abort();
    };
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed || request.raw.aborted) dropped.abort();
    try {
      return await files.searchComparison(request.params.sessionId, input, dropped.signal);
    } catch (error) {
      return workspaceFail(reply, error);
    } finally {
      reply.raw.off('close', onClose);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/reviewed', async (request, reply) => {
    const expected = MarkBriefRead.optional().safeParse(request.body);
    if (!expected.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid read comparison.');
    if (expected.data) {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (session.archivedAt)
        return fail(reply, 'TARGET_TERMINAL', 'This conversation is archived.');
    }
    try {
      await files.markReviewed(request.params.sessionId, expected.data);
      return reply.code(204).send();
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<SessionParams>('/api/v1/sessions/:sessionId/proof-brief', async (request, reply) => {
    const query = z
      .strictObject({
        locale: ReviewGuideLocale.optional(),
        readOnly: z.literal('true').optional(),
        includeDetails: z.literal('true').optional(),
        runId: Identifier.optional(),
      })
      .refine(({ readOnly, includeDetails }) => !includeDetails || readOnly === 'true')
      .refine(({ runId, includeDetails }) => !runId || includeDetails === 'true')
      .safeParse(request.query);
    if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid proof brief query.');
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    try {
      reply.header('cache-control', 'private, no-store');
      if (query.data.runId) {
        const saved = await bundles.read(session.sessionId, query.data.runId, { scope: 'run' });
        return await proofBriefs.historical(saved);
      }
      if (query.data.readOnly)
        return await proofBriefs.readOnly(
          session.sessionId,
          session.projectId,
          query.data.locale,
          query.data.includeDetails === 'true',
        );
      return await proofBriefs.view(session.sessionId, session.projectId, query.data.locale);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/proof-brief/review-guide',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (session.archivedAt)
        return fail(reply, 'TARGET_TERMINAL', 'This conversation is archived.');
      const guide = ReviewGuideRequest.optional().safeParse(request.body);
      if (!guide.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid review guide request.');
      try {
        return await proofBriefs.generateReviewGuide(session.sessionId, guide.data);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/proof-brief/review-guide/file',
    async (request, reply) => {
      const input = z
        .strictObject({
          ...ReviewGuideFileRequest.shape,
          line: z.coerce.number().optional(),
          endLine: z.coerce.number().optional(),
        })
        .pipe(ReviewGuideFileRequest)
        .safeParse(request.query);
      if (!input.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid review guide anchor.');
      try {
        const file = await proofBriefs.readReviewGuideFile(request.params.sessionId, input.data);
        return reply.header('cache-control', 'private, no-store').send(file);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.delete<{ Params: { sessionId: string; scenarioId: string; profileId: string } }>(
    '/api/v1/sessions/:sessionId/proof-brief/auth/:scenarioId/:profileId',
    async (request, reply) => {
      const { sessionId, scenarioId, profileId } = request.params;
      const session = await sessionOr404(reply, sessionId);
      if (!session) return reply;
      if (!proofAuth.forget({ sessionId, scenarioId, projectId: session.projectId }, profileId))
        return fail(reply, 'REVISION_CONFLICT', 'The test sign-in changed.');
      return reply.code(204).send();
    },
  );
  app.get<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/auto-capture',
    async (request, reply) => {
      try {
        reply.header('cache-control', 'private, no-store');
        return await automaticCapture.settings(request.params.projectId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<{ Params: { projectId: string } }>(
    '/api/v1/projects/:projectId/auto-capture',
    async (request, reply) => {
      const body = parse(ProjectAutoCaptureDecisionRequestSchema, request, reply);
      if (!body) return reply;
      try {
        return await automaticCapture.decide(request.params.projectId, body);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/proof/auto-capture/retry',
    async (request, reply) => {
      const body = parse(ProofAutoCaptureRetryRequestSchema, request, reply);
      if (!body) return reply;
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (session.archivedAt)
        return fail(reply, 'TARGET_TERMINAL', 'This conversation is archived.');
      try {
        return automaticCapture.retry(session.sessionId, session.projectId, body);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams & { Querystring: { runId?: string } }>(
    '/api/v1/sessions/:sessionId/proof-brief/capture-options',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      try {
        reply.header('cache-control', 'private, no-store');
        const { runId } = request.query;
        if (runId !== undefined && !Identifier.safeParse(runId).success)
          return fail(reply, 'SCHEMA_INVALID', 'Invalid capture run.');
        return await proofBriefs.captureOptions(session.sessionId, session.projectId, runId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  const captureBrief =
    (schema: z.ZodType<ProofCaptureRequest | ProofCaptureOnceRequest>) =>
    async (request: FastifyRequest<SessionParams>, reply: FastifyReply) => {
      const body = parse(schema, request, reply);
      if (!body) return reply;
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (session.archivedAt)
        return fail(reply, 'TARGET_TERMINAL', 'This conversation is archived.');
      const controller = new AbortController();
      const cancel = () => controller.abort();
      reply.raw.once('close', cancel);
      if (reply.raw.destroyed) cancel();
      try {
        reply.header('cache-control', 'private, no-store');
        return await proofBriefs.capture(
          session.sessionId,
          session.projectId,
          body,
          controller.signal,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      } finally {
        reply.raw.off('close', cancel);
      }
    };
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/proof-brief/capture',
    captureBrief(ProofCaptureRequest),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/proof-brief/capture-once',
    captureBrief(ProofCaptureOnceRequest),
  );
  app.get<{ Params: { sessionId: string; captureId: string } }>(
    '/api/v1/sessions/:sessionId/proof-brief/captures/:captureId/image',
    async (request, reply) => {
      try {
        const bytes = await proofBriefs.image(request.params.sessionId, request.params.captureId);
        return reply
          .type('image/png')
          .header('cache-control', 'private, no-store')
          .header('x-content-type-options', 'nosniff')
          .send(bytes);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/snapshot-verifications',
    async (request, reply) => {
      const { sessionId } = request.params;
      if (!(await sessionOr404(reply, sessionId))) return reply;
      reply.header('Cache-Control', 'private, no-store');
      try {
        return files.snapshotVerifications(sessionId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/snapshot-verifications',
    async (request, reply) => {
      const body = parse(StartSnapshotVerification, request, reply);
      if (!body) return reply;
      const { sessionId } = request.params;
      if (!(await sessionOr404(reply, sessionId))) return reply;
      try {
        const verificationId = await files.startSnapshotVerification(sessionId, body);
        return reply.code(202).send({ verificationId });
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/verifications', async (request, reply) => {
    try {
      const tree = await files.treeAsItStands(request.params.sessionId);
      return files.verifications(request.params.sessionId, tree);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<{ Params: { sessionId: string; verificationId: string } }>(
    '/api/v1/sessions/:sessionId/verifications/:verificationId/preparation-output',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      try {
        return files.preparationOutput(request.params.sessionId, request.params.verificationId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>('/api/v1/sessions/:sessionId/verifications', async (request, reply) => {
    const body = parse(
      z.strictObject({ commandId: Identifier, operationId: Identifier.optional() }),
      request,
      reply,
    );
    if (!body) return reply;
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    try {
      const id = await files.verify(
        session.sessionId,
        session.projectId,
        body.commandId,
        body.operationId,
      );
      return reply.code(202).send({ verificationId: id });
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<{ Params: { sessionId: string; verificationId: string } }>(
    '/api/v1/sessions/:sessionId/verifications/:verificationId/cancel',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        files.cancelVerification(request.params.sessionId, request.params.verificationId);
        return reply.code(204).send();
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/run-snapshots', async (request) =>
    files.runSnapshots(request.params.sessionId),
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/file-operations', async (request, reply) => {
    const query = z
      .object({ runId: Identifier.optional(), toolCallId: Identifier.optional() })
      .safeParse(request.query);
    if (!query.success || (query.data.toolCallId && !query.data.runId))
      return fail(reply, 'SCHEMA_INVALID', 'invalid file operation scope');
    return files.fileOperations(request.params.sessionId, query.data.runId, query.data.toolCallId);
  });

  app.get<SessionParams>('/api/v1/sessions/:sessionId/lsp-proposals', async (request, reply) => {
    if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
    try {
      return files.lspProposals(request.params.sessionId);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  type ProposalParams = { Params: { sessionId: string; proposalId: string } };
  app.get<ProposalParams>(
    '/api/v1/sessions/:sessionId/lsp-proposals/:proposalId',
    async (request, reply) => {
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      try {
        return files.lspProposal(
          request.params.sessionId,
          Identifier.parse(request.params.proposalId),
        );
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  for (const action of ['apply', 'dismiss'] as const)
    app.post<ProposalParams>(
      `/api/v1/sessions/:sessionId/lsp-proposals/:proposalId/${action}`,
      async (request, reply) => {
        if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
        const body = z.strictObject({ hash: ContentHash }).safeParse(request.body);
        if (!body.success)
          return fail(reply, 'SCHEMA_INVALID', 'the reviewed proposal hash is required');
        try {
          const id = Identifier.parse(request.params.proposalId);
          return action === 'apply'
            ? await files.applyLspProposal(request.params.sessionId, id, body.data.hash)
            : files.dismissLspProposal(request.params.sessionId, id, body.data.hash);
        } catch (error) {
          return workspaceFail(reply, error);
        }
      },
    );

  // ── Review comments, decisions, applying and reverting ──────────────
  const Tree = z.string().regex(/^[0-9a-f]{40,64}$/);
  const guarded =
    <T, P extends { sessionId: string } = { sessionId: string }>(
      work: (request: FastifyRequest<{ Params: P }>, reply: FastifyReply) => Promise<T>,
    ) =>
    async (request: FastifyRequest<{ Params: P }>, reply: FastifyReply) => {
      try {
        return await work(request, reply);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    };
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/comments',
    guarded(async (request) => review.comments(request.params.sessionId)),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/comments',
    guarded(async (request, reply) => {
      const body = parse(
        z.strictObject({
          from: Tree,
          to: Tree,
          path: z.string().min(1).max(500),
          side: z.enum(['before', 'after']),
          startLine: z.int().min(1),
          endLine: z.int().min(1),
          quote: z.string().max(10_000),
          body: z.string().min(1).max(10_000),
        }),
        request,
        reply,
      );
      if (!body) return reply;
      return reply.code(201).send(review.addComment(request.params.sessionId, body));
    }),
  );
  app.patch<{ Params: { sessionId: string; commentId: string } }>(
    '/api/v1/sessions/:sessionId/comments/:commentId',
    async (request, reply) => {
      const body = parse(
        z.strictObject({ state: z.enum(['addressed', 'obsolete', 'draft', 'deleted']) }),
        request,
        reply,
      );
      if (!body) return reply;
      try {
        review.setCommentState(request.params.sessionId, request.params.commentId, body.state);
        return reply.code(204).send();
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/feedback/text',
    guarded(async (request, reply) => {
      const body = parse(
        z.strictObject({
          commentIds: z.array(Identifier).min(1).max(100),
          withChange: z.boolean().optional(),
        }),
        request,
        reply,
      );
      if (!body) return reply;
      const { sessionId } = request.params;
      return {
        text: body.withChange
          ? await review.discussionText(sessionId, body.commentIds)
          : review.batchText(sessionId, body.commentIds),
      };
    }),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/feedback',
    guarded(async (request, reply) => {
      const body = parse(
        z.strictObject({
          commandId: Identifier.optional(),
          commentIds: z.array(Identifier).min(1).max(100),
          intent: z.enum(['steer', 'next']),
          runId: Identifier.nullable(),
          executionId: Identifier.nullable(),
          text: z.string().min(1).max(20_000),
          sent: z.boolean(),
          detail: z.string().max(2000).nullable(),
        }),
        request,
        reply,
      );
      if (!body) return reply;
      return reply.code(201).send({ batchId: review.recordBatch(request.params.sessionId, body) });
    }),
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/decisions',
    guarded(async (request) => review.decisions(request.params.sessionId)),
  );
  app.get<{ Params: { sessionId: string; runId: string } }>(
    '/api/v1/sessions/:sessionId/runs/:runId/result-bundle',
    guarded(
      async (request: FastifyRequest<{ Params: { sessionId: string; runId: string } }>, reply) => {
        const query = z
          .strictObject({ scope: z.literal('run').optional() })
          .safeParse(request.query);
        if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid run evidence query.');
        reply.header('cache-control', 'private, no-store');
        return bundles.read(request.params.sessionId, request.params.runId, {
          observedCommands: true,
          ...(query.data.scope ? { scope: query.data.scope } : {}),
        });
      },
    ),
  );
  type CheckDiff = { Params: { sessionId: string; runId: string; verificationId: string } };
  app.get<CheckDiff>(
    '/api/v1/sessions/:sessionId/runs/:runId/checks/:verificationId/changes',
    guarded(async (request: FastifyRequest<CheckDiff>, reply) => {
      const query = z
        .strictObject({
          path: z
            .string()
            .min(1)
            .max(4096)
            .regex(/^[^\0]+$/)
            .optional(),
        })
        .safeParse(request.query);
      if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'invalid check comparison');
      const { sessionId, runId, verificationId } = request.params;
      reply.header('cache-control', 'no-store');
      return bundles.changesSinceCheck(sessionId, runId, verificationId, query.data.path);
    }),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/decisions',
    guarded(async (request, reply) => {
      const body = parse(ReviewDecisionRequest, request, reply);
      if (!body) return reply;
      const sid = request.params.sessionId;
      if (!body.runId) return reply.code(201).send({ decisionId: review.decide(sid, body) });
      bundles.selected(sid, body.runId);
      await files.waitRunEnd(body.runId);
      const record = bundles.target(sid, body.runId);
      const pair = record && (await bundles.interval(record));
      if (
        !pair ||
        pair.from !== body.from ||
        pair.to !== body.to ||
        !body.expectedCopyGeneration ||
        JSON.parse(record!.target_json ?? 'null')?.copyGeneration !== body.expectedCopyGeneration
      )
        throw new ResultRefusal('REVISION_CONFLICT', 'scope_mismatch');
      const decisionId = db.transaction(() => {
        const decision = review.decide(sid, body);
        db.prepare('INSERT INTO run_integration_decisions VALUES(?,?,?)').run(
          decision,
          body.runId,
          body.expectedCopyGeneration,
        );
        return decision;
      })();
      return reply.code(201).send({ decisionId });
    }),
  );
  app.get<SessionParams & { Querystring: { decisionId?: string; runId?: string } }>(
    '/api/v1/sessions/:sessionId/integration-plan',
    guarded(async (request, reply) => {
      const q = z
        .union([
          z.strictObject({ decisionId: Identifier }),
          z.strictObject({ runId: Identifier.optional() }),
        ])
        .safeParse(request.query);
      if (!q.success) return fail(reply, 'SCHEMA_INVALID', 'SCHEMA_INVALID');
      return 'decisionId' in q.data
        ? review.plan(request.params.sessionId, q.data.decisionId)
        : wholeCopy.plan(request.params.sessionId, q.data.runId);
    }),
  );
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/integrations/:operationId',
    guarded(
      async (request: FastifyRequest<{ Params: { sessionId: string; operationId: string } }>) =>
        runIntegrations.receipt(request.params.sessionId, request.params.operationId),
    ),
  );
  app.get<{ Params: { sessionId: string; operationId: string } }>(
    '/api/v1/sessions/:sessionId/integrations/:operationId/revert',
    guarded(
      async (
        request: FastifyRequest<{ Params: { sessionId: string; operationId: string } }>,
        reply,
      ) =>
        reply.send(
          runIntegrations.revertResult(request.params.sessionId, request.params.operationId),
        ),
    ),
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/integrations',
    guarded(async (request) => review.integrations(request.params.sessionId)),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/integrations',
    guarded(async (request, reply) => {
      const command = WholeCopyApply.safeParse(request.body);
      if (command.success) {
        const cancellation = new AbortController();
        const closed = () => {
          if (!reply.raw.writableFinished) cancellation.abort();
        };
        reply.raw.once('close', closed);
        if (reply.raw.destroyed || request.raw.aborted) closed();
        try {
          const result = await runIntegrations.apply(
            request.params.sessionId,
            command.data,
            cancellation.signal,
          );
          return reply.code(result.created ? 201 : 200).send(result.receipt);
        } finally {
          reply.raw.off('close', closed);
        }
      }
      const body = parse(z.strictObject({ decisionId: Identifier }), request, reply);
      if (!body) return reply;
      return reply
        .code(201)
        .send(
          await coordinator.withFileRestore(
            () => review.integrate(request.params.sessionId, body.decisionId),
            request.params.sessionId,
          ),
        );
    }),
  );
  app.post<{ Params: { sessionId: string; integrationId: string } }>(
    '/api/v1/sessions/:sessionId/integrations/:integrationId/revert',
    async (request, reply) => {
      try {
        if (
          db.prepare('SELECT 1 FROM run_integrations WHERE id=?').get(request.params.integrationId)
        )
          return await runIntegrations.revert(
            request.params.sessionId,
            request.params.integrationId,
          );
        return await coordinator.withFileRestore(
          () => review.revert(request.params.sessionId, request.params.integrationId),
          request.params.sessionId,
        );
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get('/api/v1/inbox', async () => readInboxWaits(db, { shares: files.sharedDevelopment }));
  app.get<ProjectParams>('/api/v1/projects/:projectId/inbox', async (request) =>
    readInboxWaits(db, { projectId: request.params.projectId, shares: files.sharedDevelopment }),
  );
  app.get<ProjectParams>(
    '/api/v1/projects/:projectId/session-evidence',
    async (request, reply) =>
      review.sessionEvidence(request.params.projectId) ??
      fail(reply, 'TARGET_NOT_FOUND', 'no such project'),
  );
  app.get('/api/v1/settings/run-notifications', (_request, reply) =>
    reply.header('Cache-Control', 'private, no-store').send(signals.settings()),
  );
  app.put('/api/v1/settings/run-notifications', (request, reply) => {
    const body = parse(SetRunNotificationMode, request, reply);
    if (!body) return reply;
    return (
      signals.save(body.mode, body.expectedRevision) ??
      fail(reply, 'REVISION_CONFLICT', 'Reload the notification setting.')
    );
  });
  const completionQuery = z.strictObject({
    after: z.string().min(1).optional(),
    inApp: z.literal('1').optional(),
  });
  app.get('/api/v1/notifications/run-completions', (request, reply) => {
    const input = completionQuery.safeParse(request.query);
    if (!input.success) {
      const invalidFlag = input.error.issues.some((issue) => issue.path[0] === 'inApp');
      return fail(
        reply,
        'SCHEMA_INVALID',
        invalidFlag ? 'Invalid inApp flag.' : 'Invalid completion cursor.',
      );
    }
    const after =
      input.data.after === undefined ? undefined : decodeCompletionCursor(input.data.after);
    if (after === null) return fail(reply, 'SCHEMA_INVALID', 'Invalid completion cursor.');
    return reply
      .header('Cache-Control', 'private, no-store')
      .send(signals.completions(after, input.data.inApp === '1'));
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/opened', (request, reply) => {
    const body = parse(OpenedSession, request, reply);
    if (!body) return reply;
    return (
      signals.open(
        request.params.sessionId,
        'throughRoundId' in body ? { roundId: body.throughRoundId } : body.throughRunId,
      ) ?? fail(reply, 'TARGET_NOT_FOUND', 'Conversation or completion not found.')
    );
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/unread', (request, reply) => {
    const body = parse(MarkSessionUnread, request, reply);
    if (!body) return reply;
    return (
      signals.markUnread(
        request.params.sessionId,
        'throughRoundId' in body ? { roundId: body.throughRoundId } : body.throughRunId,
      ) ?? fail(reply, 'TARGET_NOT_FOUND', 'Conversation or completion not found.')
    );
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/triage/undo', (request, reply) => {
    const body = parse(z.strictObject({ expectedRevision: z.int().positive() }), request, reply);
    if (!body) return reply;
    const result = sessionTriage.undo(request.params.sessionId, body.expectedRevision);
    return result.ok
      ? { revision: result.revision, triage: result.triage }
      : fail(reply, result.error, 'Settle undo is no longer available.');
  });
  app.get<ProjectParams>('/api/v1/projects/:projectId/session-triage', async (request, reply) => {
    const { projectId } = request.params;
    if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    return reply
      .header('cache-control', 'private, no-store')
      .send(await sessionTriage.list(projectId));
  });
  app.get('/api/v1/sessions/triage', async (_request, reply) =>
    reply.header('cache-control', 'private, no-store').send(await sessionTriage.list()),
  );
  app.get<ProjectParams>(
    '/api/v1/projects/:projectId/worktree-candidates',
    async (request, reply) => {
      const { projectId } = request.params;
      if (!projectExists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
      return reply
        .header('cache-control', 'private, no-store')
        .send(await files.worktreeCandidates(projectId));
    },
  );

  const cleanup = new WorktreeCleanup({
    db,
    files,
    root: workspace.root,
    clock,
    timers: options.timers ?? systemTimers,
    id: newFeatureId,
    reportFailure: () => app.log.error('Automatic worktree cleanup could not finish'),
  });
  resources.defer(() => cleanup.close());
  app.get('/api/v1/settings/worktree-cleanup', async () => cleanup.settings());
  app.put('/api/v1/settings/worktree-cleanup', async (request, reply) => {
    const input = parse(WorktreeCleanupSettings, request, reply);
    if (!input) return reply;
    try {
      return cleanup.save(input);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<ProjectParams & { Querystring: { sessionId?: string } }>(
    '/api/v1/projects/:projectId/worktree-cleanup/receipts',
    async (request, reply) => {
      if (!projectExists(request.params.projectId))
        return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
      if (request.query.sessionId !== undefined && typeof request.query.sessionId !== 'string')
        return fail(reply, 'SCHEMA_INVALID', 'Invalid conversation');
      return reply
        .header('cache-control', 'private, no-store')
        .send(cleanup.receipts(request.params.projectId, request.query.sessionId));
    },
  );
  app.post<{ Params: { projectId: string; sessionId: string } }>(
    '/api/v1/projects/:projectId/worktree-candidates/:sessionId/remove',
    async (request, reply) => {
      const body = parse(ReclaimWorktree, request, reply);
      if (!body) return reply;
      try {
        return await cleanup.candidate(request.params.projectId, request.params.sessionId, body);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );

  // ── Work sessions ───────────────────────────────────────────────────
  const sessionReply = (reply: FastifyReply, result: SessionResult, created: boolean) => {
    if (result.ok) return reply.code(created ? 201 : 200).send(result);
    if (result.error === 'run_active') return fail(reply, 'RUN_ALREADY_ACTIVE', result.message);
    const code: ErrorCode =
      result.error === 'not_found'
        ? 'TARGET_NOT_FOUND'
        : result.error === 'revision_conflict'
          ? 'REVISION_CONFLICT'
          : result.error === 'invalid'
            ? 'SCHEMA_INVALID'
            : 'STORAGE_UNAVAILABLE';
    return fail(reply, code, result.message);
  };
  app.get<{ Querystring: { projectId?: string; view?: string } }>(
    '/api/v1/sessions',
    async (request, reply) => {
      const projectId = request.query.projectId;
      if (request.query.view === 'navigation' || request.query.view === 'inventory') {
        if (projectId !== undefined)
          return fail(reply, 'SCHEMA_INVALID', 'workspace inventory cannot take a project filter');
        reply.header('Cache-Control', 'private, no-store');
        if (request.query.view === 'inventory') return signals.inventory();
        await sessionTriage.refreshList();
        return signals.navigation();
      }
      if (request.query.view === 'sidebar') {
        if (projectId && !projectExists(projectId))
          return fail(reply, 'TARGET_NOT_FOUND', 'Project not found.');
        await sessionTriage.refreshList(projectId);
        return reply
          .header('Cache-Control', 'private, no-store')
          .send(signals.sidebar(projectId ?? null));
      }
      if (!projectId) return fail(reply, 'SCHEMA_INVALID', 'projectId is required');
      if (request.query.view === 'titles')
        return (await corrals.listSessionTitles(projectId)).map((session) => ({
          ...session,
          title: redactCredentialsAndPaths(session.title, []),
        }));
      await sessionTriage.refreshList(projectId);
      const reads = new Map(
        signals
          .rows(projectId)
          .map(({ sessionId, revision: _revision, ...signals }) => [sessionId, signals]),
      );
      return (await corrals.listSessions(projectId)).map((session) => ({
        ...session,
        ...reads.get(session.sessionId),
      }));
    },
  );
  app.post<ProjectParams>(
    '/api/v1/projects/:projectId/pr-review-sessions',
    async (request, reply) => {
      const input = parse(CreatePrReviewSessionRequest, request, reply);
      if (!input) return reply;
      try {
        const result = await prReviews.create(request.params.projectId, input);
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/pr-review/refresh',
    async (request, reply) => {
      const input = parse(RefreshPrReviewSessionRequest, request, reply);
      if (!input) return reply;
      try {
        return await prReviews.refresh(request.params.sessionId, input.operationId);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/shared-config',
    guarded(async (request) => files.sessionReview(request.params.sessionId)),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/shared-config/trust',
    guarded(async (request, reply) => {
      const input = parse(TrustSharedConfig, request, reply);
      if (!input) return reply;
      return files.sessionReview(request.params.sessionId, input);
    }),
  );
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/shared-config/revoke',
    guarded(async (request) => {
      const scope = await files.reviewTarget(request.params.sessionId);
      sharedConfig.revokeScope(scope);
      return sharedConfig.review(scope);
    }),
  );
  app.post('/api/v1/sessions', async (request, reply) => {
    const body = parse(CreateSession, request, reply);
    if (!body) return reply;
    if (body.projectId === ASSISTANT_PROJECT_ID && body.meeting)
      return fail(reply, 'CAPABILITY_DENIED', 'A meeting belongs to a project.');
    if (body.meeting?.judge && !(await registry?.canJudge(body.meeting.judge)))
      return fail(reply, 'SCHEMA_INVALID', 'Choose a connected meeting judge.');
    return sessionReply(reply, await corrals.createSession(body), true);
  });
  const cliProjectFolder = db.prepare(
    'SELECT root_path FROM workspace_bindings WHERE project_id = ?',
  );
  const importRoot = (projectId: string) =>
    (cliProjectFolder.get(projectId) as { root_path: string } | undefined)?.root_path;
  app.post<ProjectParams>(
    '/api/v1/projects/:projectId/cli-sessions/scan',
    async (request, reply) => {
      const { projectId } = request.params;
      const root = importRoot(projectId);
      if (!root)
        return fail(reply, 'TARGET_NOT_FOUND', 'link a project folder to find CLI sessions');
      return reply.header('Cache-Control', 'no-store').send(await cliImport.scan(projectId, root));
    },
  );
  app.post<ProjectParams>(
    '/api/v1/projects/:projectId/cli-sessions/import',
    async (request, reply) => {
      const body = parse(CliImportSelection, request, reply);
      if (!body) return reply;
      const { projectId } = request.params;
      const missing = () =>
        fail(reply, 'TARGET_NOT_FOUND', 'no matching CLI session in this project; scan again');
      const selected = cliImport.selection(projectId, body.candidateId);
      const root = importRoot(projectId);
      if (!selected || !root) return missing();
      const existing = corrals.importedSession(selected.view.source, selected.nativeSessionId);
      if (existing) return existing.projectId === projectId ? existing : missing();
      const transcript = await cliImport.load(selected, root);
      if (!transcript || root !== importRoot(projectId)) return missing();
      const result = corrals.createImportedSession({
        projectId,
        nativeSessionId: transcript.nativeSessionId,
        title: transcript.title,
        history: {
          origin: {
            source: selected.view.source,
            observedAt: transcript.observedAt,
            importedAt: now(),
            messageCount: transcript.messages.length,
            omittedMessageCount: transcript.omittedMessageCount,
          },
          messages: transcript.messages,
        },
      });
      return result.ok ? result.session : sessionReply(reply, result, false);
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/imported-history', async (request, reply) => {
    const history = corrals.importedHistory(request.params.sessionId);
    return history
      ? reply.header('Cache-Control', 'no-store').send(history)
      : fail(reply, 'TARGET_NOT_FOUND', 'this session has no imported history');
  });
  app.get<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId',
    async (request, reply) => {
      await sessionTriage.refresh(request.params.sessionId);
      const session = await corrals.getSession(request.params.sessionId);
      if (!session) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      const offers = coordinator.queueSteeringOffers(session);
      const state = signals.rows(null, session.sessionId)[0];
      return {
        ...session,
        readState: state?.readState,
        ...(state?.collaborationStatus ? { collaborationStatus: state.collaborationStatus } : {}),
        ...coordinator.goals!.view(session.sessionId),
        ...(offers ? { queueSteeringOffers: offers } : {}),
      };
    },
  );
  app.patch<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId',
    async (request, reply) => {
      const body = parse(UpdateSession, request, reply);
      if (!body) return reply;
      const { sessionId } = request.params;
      const saved = await corrals.updateSession(
        sessionId,
        body,
        () =>
          meetings.hasActiveWork(sessionId) ||
          [...pendingStarts.values()].some((request) => request.sessionId === sessionId) ||
          [...handoffStarts.values()].some((request) => request.sessionId === sessionId),
      );
      if (saved.ok && body.archived === true) {
        await automaticCapture.cancel({ sessionId });
        await pullRequestWatch?.archive(sessionId);
        return sessionReply(
          reply,
          { ok: true, session: corrals.session(sessionId) ?? saved.session },
          false,
        );
      }
      if (saved.ok && body.archived === false) void sessionQueue?.onEntryQueued(sessionId);
      else if (saved.ok && body.autoStart === true) void sessionQueue?.onAutoStartOn(sessionId);
      return sessionReply(reply, saved, false);
    },
  );
  function sessionTitleMessages(id: string) {
    const inherited = drafts.context(id)?.context.turns ?? [];
    const runs = coordinator.listRuns({ sessionId: id }).slice(0, 24).reverse();
    return titleMessages([
      ...(corrals.importedHistory(id)?.messages ?? []),
      ...inherited.flatMap(titleTurn),
      ...runs.flatMap((run) => {
        const snap = coordinator.getRunSnapshot(run.runId);
        if (!snap || snap.aside) return [];
        return titleTurn(
          coordinator.getConversationTurn(run.runId) ?? {
            request: snap.authoredRequest ?? snap.input.brief,
            answer: null,
          },
        );
      }),
    ]);
  }
  async function generateTitle(
    id: string,
    body: { operationId: string; expectedRevision: number },
    signal: AbortSignal,
    automatic?: { profileId: string; turn: Parameters<typeof titleTurn>[0] },
  ): Promise<{ ok: true; title: string; revision: number } | ModelFailure> {
    const session = corrals.session(id);
    const refuse = (code: ErrorCode, reason?: string): ModelFailure => ({
      ok: false,
      code,
      message: code,
      reason,
    });
    if (!session) return refuse('TARGET_NOT_FOUND');
    if (session.archivedAt) return refuse('TARGET_TERMINAL');
    if (session.revision !== body.expectedRevision) return refuse('REVISION_CONFLICT');
    const messages = automatic
      ? titleMessages(titleTurn(automatic.turn))
      : sessionTitleMessages(id);
    if (!messages.length) return refuse('TARGET_NOT_FOUND', 'no_messages');
    const profileId = automatic?.profileId ?? commitMessageProfile(session);
    if (!registry || !profileId) return refuse('MODEL_UNAVAILABLE', 'no_model');
    const response = await registry
      .requestOneText(
        {
          systemPrompt: TITLE_PROMPT,
          content: JSON.stringify({ currentTitle: session.title, messages }),
          operationId: body.operationId,
          profileId,
          exactProfile: true,
          sessionId: id,
          maxTokens: 128,
        },
        signal,
      )
      .catch(() => null);
    if (signal.aborted) return refuse('TARGET_TERMINAL');
    if (!response?.ok)
      return response?.code === 'REQUEST_OUTCOME_UNKNOWN'
        ? refuse(response.code)
        : refuse('MODEL_UNAVAILABLE', 'generation_failed');
    const title = response.text.trim();
    if (!title || title.length > SESSION_TITLE_MAX || /[\r\n]/.test(title))
      return refuse('MODEL_UNAVAILABLE', 'generation_failed');
    const current = corrals.session(id);
    if (
      !current ||
      current.archivedAt ||
      (automatic ? !current.autoTitle : current.revision !== body.expectedRevision)
    )
      return refuse('REVISION_CONFLICT');
    if (title === current.title && !current.autoTitle)
      return { ok: true, title, revision: current.revision };
    const saved = await corrals.updateSession(id, {
      expectedRevision: current.revision,
      title,
    });
    return saved.ok
      ? { ok: true, title, revision: saved.session.revision }
      : refuse(saved.error === 'not_found' ? 'TARGET_NOT_FOUND' : 'REVISION_CONFLICT');
  }
  async function nameAfterAnswer(id: string, runId: string) {
    if (!registry || !coordinator.admitting) return;
    const session = corrals.session(id);
    if (!session?.autoTitle || session.archivedAt || session.meeting) return;
    const operationId = `auto_title_${id}`;
    if (findOperation.get(operationId)) return;
    const snapshot = coordinator.getRunSnapshot(runId);
    if (snapshot?.mode !== 'live' || snapshot.aside || snapshot.main.externalAgentId) return;
    const turn = coordinator.getConversationTurn(runId);
    if (!turn?.answer) return;
    const body = { operationId, expectedRevision: session.revision };
    await beginModelOperation(operationId, `${id}/auto_title/${runId}`, (signal) =>
      generateTitle(id, body, signal, { profileId: snapshot.main.modelProfile, turn }),
    );
  }
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/regenerate-title',
    async (request, reply) => {
      const body = parse(
        z.strictObject({ operationId: Identifier, expectedRevision: z.int().positive() }),
        request,
        reply,
      );
      if (!body) return reply;
      const id = request.params.sessionId;
      return modelOperation<{ ok: true; title: string; revision: number }>(
        reply,
        body.operationId,
        canonicalJson(['session_title', id, body.expectedRevision]),
        (signal) => generateTitle(id, body, signal),
        ({ title, revision }) => ({ title, revision }),
      );
    },
  );
  const promptSuggestions = new Map<string, string>();
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/prompt-suggestion',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const source = parse(PromptSuggestionSource, request, reply);
      if (!source) return reply;
      const { sessionId } = request.params;
      const current = () =>
        !reply.raw.destroyed &&
        !request.raw.aborted &&
        ![...pendingStarts.values(), ...handoffStarts.values()].some(
          (s) => s.sessionId === sessionId,
        ) &&
        currentSuggestionSource(coordinator, corrals.session(sessionId), source);
      if (!registry || !current()) return { text: null };
      const fingerprint = canonicalJson(['prompt_suggestion', sessionId, source.kind, source.id]);
      const operationId = `prompt_suggestion_${createHash('sha256').update(fingerprint).digest('hex')}`;
      const meeting = source.kind === 'round' ? await meetings.view(sessionId) : null;
      if (meeting && !current()) return { text: null };
      const turn = suggestionTurn(coordinator, sessionId, source, meeting);
      if (!turn) return { text: null };
      if (findOperation.get(operationId)) {
        await modelOperations.get(operationKey(operationId, fingerprint))?.work;
      } else {
        await beginModelOperation(
          operationId,
          fingerprint,
          async (signal) => {
            const text = await suggestPrompt(
              registry,
              sessionId,
              operationId,
              turn,
              current,
              signal,
            );
            if (text) {
              if (promptSuggestions.size >= 64) {
                const oldest = promptSuggestions.keys().next().value;
                if (oldest) promptSuggestions.delete(oldest);
              }
              promptSuggestions.set(operationId, text);
            }
            return { ok: true };
          },
          reply,
        );
      }
      return { text: current() ? (promptSuggestions.get(operationId) ?? null) : null };
    },
  );
  app.patch<SessionParams>('/api/v1/sessions/:sessionId/triage', async (request, reply) => {
    const body = parse(
      z.strictObject({ settled: z.boolean(), expectedRevision: z.int().positive() }),
      request,
      reply,
    );
    if (!body) return reply;
    const result = sessionTriage.set(request.params.sessionId, body.settled, body.expectedRevision);
    return result.ok
      ? {
          ...result.triage,
          ...('undoRevision' in result ? { undoRevision: result.undoRevision } : {}),
        }
      : fail(reply, result.error, 'Reload the conversation and retry.');
  });
  app.get<{ Params: { sessionId: string; runId: string } }>(
    '/api/v1/sessions/:sessionId/branch-points/:runId',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      try {
        return await drafts.points(request.params.sessionId, request.params.runId, coordinator);
      } catch (error) {
        return workspaceFail(reply, error);
      }
    },
  );
  app.get<{ Params: { sessionId: string; goalId: string } }>(
    '/api/v1/sessions/:sessionId/goals/:goalId',
    async (request, reply) => {
      const goal = coordinator.goals!.history(request.params.sessionId, request.params.goalId);
      if (!goal) return fail(reply, 'TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
      return { head: goal.head, events: goal.events };
    },
  );
  app.post<SessionParams>('/api/v1/sessions/:sessionId/goal/commands', async (request, reply) => {
    const input = parse(GoalControl, request, reply);
    if (!input) return reply;
    const result = goalRunner!.control(request.params.sessionId, input);
    return reply.code(result.receipt.error ? STATUS[result.receipt.error.code] : 200).send(result);
  });
  app.get<SessionParams>('/api/v1/sessions/:sessionId/branch-draft', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      return reply.send(drafts.read(request.params.sessionId));
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/branch-drafts', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = parse(OpenBranchDraft, request, reply);
    if (!body) return reply;
    try {
      const result = await drafts.open(request.params.sessionId, body, coordinator);
      return reply.code(result.created ? 201 : 200).send(result.draft);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>('/api/v1/sessions/:sessionId/sub-sessions', async (request, reply) => {
    const body = parse(SubSessionRequest, request, reply);
    if (!body) return reply;
    try {
      const opened = await openSubSession(
        db,
        clock,
        files,
        request.params.sessionId,
        body,
        undefined,
        (runId) => {
          const source = store.getRun(runId);
          return source
            ? { sessionId: source.sessionId ?? null, projection: source.projection }
            : null;
        },
      );
      return reply.code(opened.created ? 201 : 200).send({ sessionId: opened.sessionId });
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  const compareShutdown = new AbortController();
  resources.defer(() => compareShutdown.abort());
  app.post<SessionParams>('/api/v1/sessions/:sessionId/compare-launch', async (request, reply) => {
    const body = parse(CompareLaunchRequest, request, reply);
    if (!body) return reply;
    try {
      const { created, result } = await launchComparison(
        {
          db,
          clock,
          files,
          images,
          corrals,
          store,
          externalAgents,
          coordinator,
          workStarter,
          startSessionRun,
          shutdown: compareShutdown.signal,
        },
        request.params.sessionId,
        body,
      );
      return reply.code(created ? 201 : 200).send(result);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/return-compaction',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      return { offer: coordinator.returnCompaction(session.sessionId) };
    },
  );
  app.get<SessionParams>('/api/v1/sessions/:sessionId/attempt-groups', async (request, reply) => {
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    return attemptGroups(db, session.sessionId);
  });
  app.get<SessionParams>('/api/v1/sessions/:sessionId/parent-merge', async (request, reply) => {
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    if (!session.parentSessionId)
      return fail(reply, 'TARGET_NOT_FOUND', 'this session has no parent');
    try {
      return await observeParentMerge(session.sessionId, session.parentSessionId);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.get<SessionParams & { Querystring: { remote?: string; passive?: string } }>(
    '/api/v1/sessions/:sessionId/pull-request',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      const passive = request.query.passive === '1';
      return pullRequests
        .view(
          session.sessionId,
          !passive && request.query.remote === '1',
          passive ? 'passive' : 'screen',
        )
        .catch(() => ({ kind: 'read_failed' as const }));
    },
  );
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/pull-request/watch',
    async (request, reply) => {
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      return pullRequestWatch!.commentHistory(session);
    },
  );
  app.put<SessionParams>(
    '/api/v1/sessions/:sessionId/pull-request/watch',
    async (request, reply) => {
      const body = parse(SetPullRequestWatch, request, reply);
      if (!body) return reply;
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (
        body.enabled &&
        !session.archivedAt &&
        !session.reviewPrOrigin &&
        !pullRequestWatch!.watched(session.sessionId)
      ) {
        const view = await pullRequests
          .view(session.sessionId, true, 'screen')
          .catch(() => ({ kind: 'read_failed' as const }));
        if (
          view.kind === 'gh_missing' ||
          view.kind === 'gh_signed_out' ||
          view.kind === 'read_failed'
        )
          return workspaceFail(reply, new PrReadError(view.kind));
      }
      return (
        (await pullRequestWatch!.setCommentWatch(session, body.number, body.enabled)) ??
        fail(
          reply,
          'REVISION_CONFLICT',
          'The conversation no longer watches this open pull request.',
        )
      );
    },
  );
  registerPrBodyRoutes(app, {
    watched: (sessionId) => pullRequestWatch?.bodyTarget(sessionId) ?? null,
    writer: prBodyWriter,
    operations: prOperations,
    details: prDetails,
    sessionExists: async (sessionId) => Boolean(await corrals.getSession(sessionId)),
    fail,
  });
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/pull-request/draft',
    async (request, reply) => {
      const body = parse(PullRequestDraftRequest, request, reply);
      if (!body) return reply;
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      if (session.reviewPrOrigin)
        return fail(reply, 'CAPABILITY_DENIED', 'This PR review is observation only');
      const fingerprint = createHash('sha256')
        .update(
          canonicalJson({
            kind: 'pull_request_draft',
            sessionId: session.sessionId,
            base: body.base ?? null,
            via: body.via ?? 'dialog',
          }),
        )
        .digest('hex');
      return modelOperation<{ ok: true; draft: PullRequestDraft }>(
        reply,
        body.operationId,
        fingerprint,
        async (signal) => {
          try {
            const draft = await pullRequests.draft(session.sessionId, {
              signal,
              operationId: body.operationId,
              ...(body.base === undefined ? {} : { base: body.base }),
              ...(body.via === undefined ? {} : { via: body.via }),
            });
            return { ok: true as const, draft };
          } catch (error) {
            return {
              ok: false as const,
              code: 'TARGET_NOT_FOUND' as const,
              message: error instanceof Error ? error.message : 'no pull request draft',
            };
          }
        },
        (result) => result.draft,
      );
    },
  );
  for (const action of ['merge', 'delete-branch'] as const) {
    app.post<SessionParams>(
      `/api/v1/sessions/:sessionId/pull-request/${action}`,
      async (request, reply) => {
        const body = parse(PullRequestMergeCommand, request, reply);
        if (!body) return reply;
        const session = await sessionOr404(reply, request.params.sessionId);
        if (!session) return reply;
        try {
          const result = await prOperations.run(session.sessionId, `pr.${action}`, body, () =>
            pullRequests.settlePullRequest(session.sessionId, body.target, action),
          );
          return result.ok
            ? result.value
            : fail(reply, result.code, result.message, undefined, result.reason);
        } catch (error) {
          return workspaceFail(reply, error);
        }
      },
    );
  }
  app.get<SessionParams>(
    '/api/v1/sessions/:sessionId/worktree/git/ship',
    async (request, reply) => {
      const ids = GitShipQuery.safeParse(request.query);
      if (!ids.success) return fail(reply, 'SCHEMA_INVALID', 'invalid_ship_receipts');
      if (!(await sessionOr404(reply, request.params.sessionId))) return reply;
      return prOperations.ship(request.params.sessionId, ids.data);
    },
  );
  app.post<SessionParams>('/api/v1/sessions/:sessionId/pull-request', async (request, reply) => {
    const body = parse(OpenPullRequest, request, reply);
    if (!body) return reply;
    const session = await sessionOr404(reply, request.params.sessionId);
    if (!session) return reply;
    if (session.reviewPrOrigin)
      return fail(reply, 'CAPABILITY_DENIED', 'This PR review is observation only');
    try {
      const result = await prOperations.run(
        session.sessionId,
        'pr.open',
        body,
        async (recovery) => {
          const opened =
            recovery?.kind === 'pr.open'
              ? await pullRequests.reconcileOpen(session.sessionId, body)
              : await pullRequests.open(session.sessionId, body);
          if (opened.ok) {
            if (!recovery)
              void pullRequests.view(session.sessionId, true, 'server').catch(() => {});
            return { ok: true, value: { pr: opened.pr } };
          }
          const reason =
            opened.reason ??
            (opened.code === 'REQUEST_OUTCOME_UNKNOWN' ? 'outcome_unknown' : 'pr_create_failed');
          return { ...opened, reason, message: opened.reason ? opened.message : reason };
        },
      );
      return result.ok
        ? result.value
        : fail(reply, result.code, result.message, undefined, result.reason);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post<SessionParams>(
    '/api/v1/sessions/:sessionId/pull-request/push-check',
    async (request, reply) => {
      const body = parse(PullRequestPushCheck, request, reply);
      if (!body) return reply;
      const session = await sessionOr404(reply, request.params.sessionId);
      if (!session) return reply;
      const checked = await pullRequests.checkPush(session.sessionId, body);
      return checked.ok
        ? { ok: true }
        : fail(reply, checked.code, checked.message, undefined, checked.reason);
    },
  );
  const cleanDeletedSession = async (sessionId: string, projectId: string) => {
    try {
      files.clearPreparationOutput(sessionId);
      testLogins.removeSession(projectId, sessionId);
      await previewTools.removePrivateEvidence(sessionId);
      await proofBriefs.removeImages(sessionId);
      await external.closeSession(sessionId);
      finishSessionCleanup(db, sessionId, worktreeRoot);
      return true;
    } catch {
      return false;
    }
  };
  for (const pending of pendingSessionCleanups(db))
    await cleanDeletedSession(pending.sessionId, pending.projectId);
  const deletionReply = async (reply: FastifyReply, sessionId: string, revision: number) => {
    const [pending] = pendingSessionCleanups(db, sessionId);
    if (!pending) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
    if (pending.revision !== revision)
      return fail(reply, 'REVISION_CONFLICT', 'This deletion was confirmed at another revision.');
    return (await cleanDeletedSession(sessionId, pending.projectId))
      ? reply.code(204).send()
      : fail(
          reply,
          'STORAGE_UNAVAILABLE',
          'The conversation was deleted. Retry deletion to finish removing its files.',
        );
  };
  app.get<SessionParams>('/api/v1/sessions/:sessionId/deletion', async (request, reply) => {
    const preview = previewSessionDeletion(db, request.params.sessionId);
    if (!preview) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
    if (preview.copyGeneration === null) return { ...preview, workingCopy: null };
    try {
      const workingCopy = await files.removalPlan(request.params.sessionId);
      const latest = previewSessionDeletion(db, request.params.sessionId);
      if (!latest) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      return { ...latest, workingCopy: latest.copyGeneration === null ? null : workingCopy };
    } catch (error) {
      if (error instanceof WorkspaceError && error.code === 'TARGET_NOT_FOUND')
        return { ...preview, copyGeneration: null, workingCopy: null };
      return workspaceFail(reply, error);
    }
  });
  app.delete<SessionParams>('/api/v1/sessions/:sessionId', async (request, reply) => {
    const body = parse(DeleteSession, request, reply);
    if (!body) return reply;
    const { sessionId } = request.params;
    const preview = previewSessionDeletion(db, sessionId);
    if (!preview) return deletionReply(reply, sessionId, body.expectedRevision);
    const live = coordinator
      .listRuns({ sessionId })
      .filter((run) => !TERMINAL_RUN_STATUSES.has(run.status));
    const busy = preview.unfinishedRunIds.length || live.length;
    const automatic =
      preview.copyGeneration !== null &&
      body.copyGeneration === undefined &&
      cleanup.settings().rules.worktreeOnDelete;
    if (busy && !automatic)
      return fail(reply, 'RUN_ALREADY_ACTIVE', 'a run in this session has not finished');
    if (preview.revision !== body.expectedRevision)
      return fail(
        reply,
        'REVISION_CONFLICT',
        'the session changed since this deletion was confirmed',
      );
    if (preview.copyGeneration !== null) {
      try {
        if (automatic) {
          const session = await corrals.getSession(sessionId);
          if (!session) return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
          const receipt = await cleanup.onDelete(
            { projectId: session.projectId, sessionId, copyGeneration: preview.copyGeneration },
            body.expectedRevision,
          );
          if (receipt.outcome === 'kept')
            return reply.code(409).send({
              error: {
                code: busy ? 'RUN_ALREADY_ACTIVE' : 'REVISION_CONFLICT',
                message: 'The working copy is protected.',
              },
              cleanup: receipt,
            });
        } else {
          if (body.copyGeneration !== preview.copyGeneration)
            return fail(
              reply,
              'REVISION_CONFLICT',
              'the working copy generation is not the one that was confirmed',
            );
          await files.removeWorktree(sessionId, body.copyGeneration, body.lossConfirmation);
        }
      } catch (error) {
        return workspaceFail(reply, error);
      }
    }
    await automaticCapture.cancel({ sessionId });
    const removed = deleteSessionRecords(db, sessionId, body.expectedRevision, worktreeRoot, {
      deferCleanup: true,
    });
    if (!removed.ok) {
      if (removed.error === 'not_found') return fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      if (removed.error === 'conflict')
        return fail(
          reply,
          'REVISION_CONFLICT',
          'the session changed since this deletion was confirmed',
        );
      return fail(reply, 'RUN_ALREADY_ACTIVE', 'a run in this session has not finished');
    }
    return deletionReply(reply, sessionId, body.expectedRevision);
  });
  registerMeetingRoutes(app, { meetings, meetingDecisions, registry, parse, fail });
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/entries',
    async (request, reply) => {
      const body = parse(NewEntry, request, reply);
      if (!body) return reply;
      if (
        body.intent === 'queue' &&
        body.commandId &&
        recordedStart(queueSaveId(request.params.sessionId, body.commandId))?.receipt.status ===
          'cancelled'
      )
        return fail(reply, 'REVISION_CONFLICT', 'The queue submission was withdrawn.');
      const saved = await corrals.addSessionEntry(request.params.sessionId, body);
      if (saved.ok && (body.intent === 'next' || body.intent === 'queue'))
        pullRequestWatch?.onPersonRequest(request.params.sessionId);
      // A request queued just after the session's run ended would otherwise wait for a person.
      if (saved.ok && body.state === 'queued')
        void sessionQueue?.onEntryQueued(request.params.sessionId);
      if (saved.ok && body.runId)
        void sessionQueue?.onEntryRecorded(request.params.sessionId, body.runId);
      return sessionReply(reply, saved, true);
    },
  );
  app.patch<{ Params: { sessionId: string; entryId: string } }>(
    '/api/v1/sessions/:sessionId/entries/:entryId',
    async (request, reply) => {
      const body = parse(EntryChange, request, reply);
      if (!body) return reply;
      const saved = await corrals.updateSessionEntry(
        request.params.sessionId,
        request.params.entryId,
        body,
      );
      if (saved.ok && body.runId)
        void sessionQueue?.onEntryRecorded(request.params.sessionId, body.runId);
      return sessionReply(reply, saved, false);
    },
  );

  app.post('/api/v1/runs/branch/preview', async (request, reply) => {
    const body = parse(MessageBranchPoint, request, reply);
    if (!body) return reply;
    try {
      return coordinator.branchPreview(body);
    } catch (error) {
      return workspaceFail(reply, error);
    }
  });
  app.post('/api/v1/runs/branch', async (request, reply) => {
    const body = parse(MessageBranchRequest, request, reply);
    if (!body) return reply;
    if (
      body.commandId.startsWith('meeting_') ||
      coordinator.getRunSnapshot(body.sourceRunId)?.meeting
    )
      return fail(
        reply,
        'CAPABILITY_DENIED',
        'Meeting answers and start commands belong to the meeting service.',
      );
    const resend = coordinator.hasStartCommand(body.commandId);
    const result = await coordinator.branchRun(body, (plan) =>
      prepareBranchSession(db, clock, files, images, body, plan),
    );
    const sessionId = result.runId ? store.getRun(result.runId)?.sessionId : null;
    if (result.runId && sessionId) {
      if (!resend) {
        const tree =
          coordinator.getRunSnapshot(result.runId)?.branchedFrom?.tree ??
          (await files.currentTree(sessionId));
        if (tree) await trackRunFiles(result.runId, sessionId, tree);
      }
      const snapshot = coordinator.getRunSnapshot(result.runId)!;
      const source = store.getRun(snapshot.branchedFrom?.runId ?? body.sourceRunId);
      const asked = source?.sessionId
        ? (await corrals.getSession(source.sessionId))?.entries.find(
            (entry) => entry.runId === source.runId && entry.intent !== 'steer',
          )?.text
        : undefined;
      const saved = await recordBranchRequest(
        corrals,
        sessionId,
        result.runId,
        body.commandId,
        (body.requestStart && (asked || source?.snapshot.input.brief)) ||
          'Continue from the selected message',
        snapshot.meetingHandoff,
        store.getWorkRequest(snapshot.requestId)?.options,
      );
      if (!saved.ok)
        return fail(
          reply,
          'STORAGE_UNAVAILABLE',
          'the branch started but its entry could not be saved; retry this request',
        );
    }
    return reply
      .code(result.receipt.error ? STATUS[result.receipt.error.code] : resend ? 200 : 201)
      .send({ ...result, sessionId: sessionId ?? null });
  });
  app.get<{ Params: { runId: string; artifactId: string } }>(
    '/api/v1/runs/:runId/artifacts/:artifactId/branches',
    async (request) =>
      db
        .prepare(
          "SELECT b.session_id AS sessionId,c.run_id AS runId,s.title FROM message_branches b JOIN work_sessions s ON s.id=b.session_id LEFT JOIN commands c ON c.scope='*' AND c.command_id=b.command_id WHERE b.source_run_id=? AND b.artifact_id=? ORDER BY b.created_at",
        )
        .all(request.params.runId, request.params.artifactId),
  );

  const sessionSearch = new SessionSearch(db, store);
  app.post('/api/v1/sessions/search', async (request, reply) => {
    const body = parse(SessionSearchRequest, request, reply);
    if (!body) return reply;
    await sessionTriage.refreshList(body.projectId);
    return reply.header('cache-control', 'private, no-store').send(sessionSearch.search(body));
  });
  app.post('/api/v1/sessions/search/rebuild', async (_request, reply) => {
    sessionSearch.rebuild();
    return reply.code(204).send();
  });

  type RunParams = { Params: { runId: string } };
  app.get('/api/v1/settings/recovery', () => continuations.settings());
  app.put('/api/v1/settings/recovery', (request, reply) => {
    const input = parse(SetRecoverySettings, request, reply);
    if (!input) return reply;
    return (
      continuations.set(input.autoResumeInterruptedRuns, input.expectedRevision) ??
      fail(reply, 'REVISION_CONFLICT', 'Recovery setting revision changed')
    );
  });
  app.get<RunParams>('/api/v1/runs/:runId/recovery', (request, reply) => {
    if (!store.getRun(request.params.runId))
      return fail(reply, 'TARGET_NOT_FOUND', 'Run unavailable');
    return { recovery: continuations.read(request.params.runId) };
  });
  app.get<RunParams>('/api/v1/runs/:runId/registered-executions', (request, reply) => {
    const { runId } = request.params;
    if (!db.prepare('SELECT 1 FROM runs WHERE id=?').get(runId))
      return fail(reply, 'TARGET_NOT_FOUND', 'No such run');
    return { executions: sharedConfig.decisions.records({ runId }) };
  });
  app.get<RunParams>('/api/v1/runs/:runId/runtime-checkpoints', async (request, reply) => {
    try {
      return await coordinator.runtimeCheckpoints(request.params.runId);
    } catch {
      return fail(reply, 'TARGET_NOT_FOUND', 'runtime checkpoints unavailable');
    }
  });
  app.get<{ Params: { runId: string; checkpointId: string } }>(
    '/api/v1/runs/:runId/runtime-checkpoints/:checkpointId/context',
    async (request, reply) => {
      try {
        const context = coordinator.readCheckpointContext(
          request.params.runId,
          request.params.checkpointId,
        );
        return reply.header('Cache-Control', 'private, no-store').send(context);
      } catch (error) {
        return error instanceof ToolRefusal
          ? fail(reply, error.code, error.message)
          : fail(reply, 'TARGET_NOT_FOUND', 'runtime checkpoint unavailable');
      }
    },
  );
  app.post<RunParams>('/api/v1/runs/:runId/resume-runtime', async (request, reply) => {
    const body = parse(
      z.union([ResumeRuntimeRequest.omit({ sourceRunId: true }), ResumeInterruptedWork]),
      request,
      reply,
    );
    if (!body) return reply;
    const source = store.getRun(request.params.runId);
    if (body.commandId.startsWith('meeting_') || source?.snapshot.meeting)
      return fail(
        reply,
        'CAPABILITY_DENIED',
        'Meeting answers and start commands belong to the meeting service.',
      );
    const recovery = continuations.read(request.params.runId);
    if (!('checkpointId' in body) || (recovery && recovery.status !== 'refused')) {
      const replay =
        coordinator.hasStartCommand(body.commandId) || recovery?.status === 'continued';
      const result = coordinator.resumeInterruptedRun({
        ...body,
        sourceRunId: request.params.runId,
      });
      return reply
        .code(result.receipt.error ? STATUS[result.receipt.error.code] : replay ? 200 : 201)
        .send(result);
    }
    const resend = coordinator.hasStartCommand(body.commandId);
    const tree = source?.sessionId && !resend ? await files.currentTree(source.sessionId) : null;
    const result = await coordinator.resumeRuntime({ ...body, sourceRunId: request.params.runId });
    if (result.runId && source?.sessionId) {
      if (tree) await trackRunFiles(result.runId, source.sessionId, tree);
      const saved = await corrals.addSessionEntry(source.sessionId, {
        intent: 'next',
        state: 'started',
        text: 'Continue from a runtime checkpoint',
        runId: result.runId,
        commandId: body.commandId,
      });
      if (!saved.ok)
        return fail(
          reply,
          'STORAGE_UNAVAILABLE',
          'the new Run started but its session entry could not be saved; retry this request',
        );
    }
    return reply
      .code(result.receipt.error ? STATUS[result.receipt.error.code] : resend ? 200 : 201)
      .send(result);
  });
  app.get('/api/v1/image-profiles', async () => imageProfiles.listWithStatuses());
  app.put<{ Params: { profileId: string } }>(
    '/api/v1/image-profiles/:profileId',
    async (request, reply) => {
      if ((request.body as { profileId?: unknown })?.profileId !== request.params.profileId)
        return fail(reply, 'SCHEMA_INVALID', 'image profile identity differs from the address');
      try {
        return { profile: imageProfiles.put(request.body) };
      } catch {
        return fail(reply, 'SCHEMA_INVALID', 'invalid image generation profile');
      }
    },
  );
  app.delete<{ Params: { profileId: string } }>(
    '/api/v1/image-profiles/:profileId',
    async (request) => {
      imageProfiles.remove(request.params.profileId);
      return { ok: true };
    },
  );
  app.get<{ Params: { runId: string; versionId: string }; Querystring: { download?: string } }>(
    '/api/v1/runs/:runId/artifact-versions/:versionId/media',
    async (request, reply) => {
      const { runId, versionId } = request.params;
      const projection = coordinator.findSnapshot(runId)?.projection;
      const artifact = projection?.artifacts[versionId];
      if (!artifact?.media || !canReadArtifactBody(projection ?? null, versionId))
        return fail(reply, 'TARGET_NOT_FOUND', 'no generated image version');
      const stored = imageGeneration.read(runId, versionId);
      if (!stored || canonicalJson(stored.media) !== canonicalJson(artifact.media))
        return fail(
          reply,
          'STORAGE_UNAVAILABLE',
          'generated image bytes are unavailable or changed',
        );
      return reply
        .type(stored.media.mime)
        .header('Cache-Control', 'no-store')
        .header(
          'Content-Disposition',
          `${request.query.download === '1' ? 'attachment' : 'inline'}; filename="image.png"`,
        )
        .header('X-Content-Type-Options', 'nosniff')
        .send(stored.bytes);
    },
  );
  const canvases = new Map<string, Awaited<ReturnType<typeof registerCanvas>>>();
  resources.defer(async () => {
    await Promise.all([...canvases.values()].map((canvas) => canvas.close()));
  });
  app.post('/api/v1/interactive-canvases', async (request, reply) => {
    const registration = parse(CanvasRegistration, request, reply);
    if (!registration) return reply;
    if (canvases.size >= 32) return fail(reply, 'RESOURCE_CAPACITY', 'Canvas capacity reached');
    const canvas = await registerCanvas(`http://127.0.0.1:${port}`, registration);
    if (canvases.size >= 32) {
      await canvas.close();
      return fail(reply, 'RESOURCE_CAPACITY', 'Canvas capacity reached');
    }
    canvases.set(canvas.descriptor.id, canvas);
    return canvas.descriptor;
  });
  app.delete<{ Params: { id: string } }>(
    '/api/v1/interactive-canvases/:id',
    async (request, reply) => {
      const canvas = canvases.get(request.params.id);
      if (canvas) {
        canvases.delete(request.params.id);
        await canvas.close();
      }
      return reply.code(204).send();
    },
  );
  app.get<{ Params: { runId: string; executionId: string; agent: string } }>(
    '/api/v1/runs/:runId/executions/:executionId/collaborators/:agent',
    async (request, reply) => {
      const { runId, executionId, agent } = request.params;
      const detail = /^[1-9]\d*$/.test(agent)
        ? coordinator.getExternalAgentDetail(runId, executionId, Number(agent))
        : undefined;
      return detail === undefined
        ? fail(reply, 'TARGET_NOT_FOUND', 'No such external collaborator')
        : reply.header('Cache-Control', 'private, no-store').type('application/json').send(detail);
    },
  );
  app.get<RunParams>('/api/v1/runs/:runId/evidence', async (request, reply) => {
    const { runId } = request.params;
    const read = evidence.read(runId, await files.runCommands(runId));
    if (read?.levels.toolArgs.level === 'observed') {
      read.toolPaths = evidence.toolPaths(runId);
      const actions = evidence.toolActions(runId);
      if (actions.length) read.toolActions = actions;
    }
    return read
      ? reply.header('Cache-Control', 'private, no-store').send(read)
      : fail(reply, 'TARGET_NOT_FOUND', 'No such run');
  });
  app.get<RunParams>('/api/v1/runs/:runId/provider-handoff', async (request, reply) => {
    const packet = coordinator.getProviderHandoff(request.params.runId);
    return packet
      ? reply.header('Cache-Control', 'no-store').send(packet)
      : fail(reply, 'TARGET_NOT_FOUND', 'this run has no available provider handoff');
  });
  app.post<RunParams>('/api/v1/runs/:runId/export', async (request, reply) => {
    const body = parse(
      z.strictObject({ privateTranscript: z.boolean().optional() }),
      request,
      reply,
    );
    if (!body) return reply;
    if (!coordinator.getRunSnapshot(request.params.runId))
      return fail(reply, 'TARGET_NOT_FOUND', 'no such run');
    return exportRunArchive(store, request.params.runId, body);
  });
  app.get<RunParams>('/api/v1/runs/:runId', async (request, reply) => {
    const snapshot = coordinator.getRunSnapshot(request.params.runId);
    if (!snapshot) return fail(reply, 'TARGET_NOT_FOUND', 'no such run');
    return { runId: request.params.runId, ...snapshot };
  });
  app.get<RunParams>('/api/v1/runs/:runId/snapshot', async (request, reply) => {
    return (
      coordinator.findSnapshot(request.params.runId, true) ??
      fail(reply, 'TARGET_NOT_FOUND', 'no such run')
    );
  });
  app.get<RunParams>('/api/v1/runs/:runId/conversation-turn', async (request, reply) => {
    const turn = coordinator.getConversationTurn(request.params.runId);
    if (!turn) return fail(reply, 'TARGET_NOT_FOUND', 'no conversation turn');
    return reply.header('Cache-Control', 'private, no-store').send(turn);
  });
  app.post<RunParams>('/api/v1/runs/:runId/secret-responses', async (request, reply) => {
    const parsed = SecretResponseSubmission.safeParse(request.body);
    request.body = undefined;
    if (!parsed.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid secret response');
    const receipt = await coordinator.submitSecretResponse(request.params.runId, parsed.data);
    return reply.header('Cache-Control', 'no-store').code(receiptStatus(receipt)).send(receipt);
  });
  app.post<RunParams>(
    '/api/v1/runs/:runId/commands',
    { bodyLimit: 7 * 1024 * 1024 },
    async (request, reply) => {
      const body = request.body as { runId?: unknown; commandId?: unknown; type?: unknown } | null;
      if (body?.runId !== request.params.runId) {
        return fail(reply, 'SCHEMA_INVALID', 'runId does not match the address');
      }
      const receipt = await coordinator.submit(request.body as never);
      if (
        !receipt.error &&
        body.type === 'cancel' &&
        (body as { payload?: { scope?: { kind: string } } }).payload?.scope?.kind === 'run'
      ) {
        const run = coordinator.findRunSummary(request.params.runId);
        if (run?.sessionId && !run.aside)
          await automaticCapture.cancel({ sessionId: run.sessionId });
      }
      return reply.code(receiptStatus(receipt)).send(receipt);
    },
  );
  app.get<{ Params: { runId: string; commandId: string } }>(
    '/api/v1/runs/:runId/commands/:commandId',
    async (request, reply) =>
      coordinator.getReceipt(request.params.runId, request.params.commandId) ??
      fail(reply, 'TARGET_NOT_FOUND', 'no such command'),
  );
  app.get<{ Params: { runId: string; versionId: string } }>(
    '/api/v1/runs/:runId/artifact-versions/:versionId',
    async (request, reply) => {
      const { runId, versionId } = request.params;
      const projection = coordinator.findSnapshot(runId)?.projection;
      if (!projection) return fail(reply, 'TARGET_NOT_FOUND', 'no such version');
      const projected =
        projection.artifacts[versionId] ||
        Object.values(projection.modelCalls).some(
          (call) => call.responseRef === versionId || call.progressRef === versionId,
        ) ||
        Object.values(projection.toolCalls).some((call) => call.resultRef === versionId) ||
        isAdviceQuestion(projection, versionId) ||
        projection.planBodyRefs?.includes(versionId) ||
        projection.currentCriteriaVersionId === versionId ||
        Object.values(projection.patches).some(
          (patch) =>
            patch.kind === 'criteria' &&
            (patch.before.criteriaVersionId === versionId ||
              patch.after.criteriaVersionId === versionId),
        );
      if (!projected) {
        const snapshot = coordinator.getRunSnapshot(runId);
        const known =
          snapshot?.criteriaVersionId === versionId ||
          snapshot?.input.images?.some((image) => image.imageId === versionId) ||
          store
            .readEventsByType(runId, [...REQUEST_EVENT_TYPES, 'extension.ui_notified'])
            .some(
              (event) =>
                ((event.type === 'user_input.requested' ||
                  event.type === 'extension.ui_requested' ||
                  event.type === 'extension.ui_notified') &&
                  event.payload.bodyRef === versionId) ||
                ((event.type === 'user_input.answered' || event.type === 'extension.ui_answered') &&
                  event.payload.answerRef === versionId) ||
                (event.type === 'approval.requested' && event.payload.tool?.bodyRef === versionId),
            );
        if (!known) return fail(reply, 'TARGET_NOT_FOUND', 'no such version');
      }
      reply.header('Cache-Control', 'private, no-store');
      const text = coordinator.getArtifactText(runId, versionId);
      return text === null ? { text: null, bodyAvailable: false } : { text };
    },
  );
  // An HTML result as its own sandboxed document. Only artifact versions qualify,
  // and only whole HTML documents; everything else stays text.
  app.get<{ Params: { runId: string; versionId: string } }>(
    PREVIEW_ROUTE,
    async (request, reply) => {
      const { runId, versionId } = request.params;
      const known = coordinator.findSnapshot(runId)?.projection.artifacts[versionId];
      const text = known ? coordinator.getArtifactText(runId, versionId) : null;
      if (text === null || !isHtmlDocument(text)) {
        return fail(reply, 'TARGET_NOT_FOUND', 'no HTML document for this version');
      }
      return reply.type('text/html; charset=utf-8').send(text);
    },
  );
  app.get<{ Params: { runId: string; artifactId: string; version: string } }>(
    '/api/v1/runs/:runId/artifacts/:artifactId/versions/:version',
    async (request, reply) => {
      const { runId, artifactId, version } = request.params;
      const artifacts = coordinator.findSnapshot(runId)?.projection.artifacts ?? {};
      const found = Object.values(artifacts).find(
        (a) => a.artifactId === artifactId && String(a.version) === version,
      );
      const text = found ? coordinator.getArtifactText(runId, found.artifactVersionId) : null;
      return text === null
        ? fail(reply, 'TARGET_NOT_FOUND', 'no such version')
        : { ...found, text };
    },
  );

  app.get<RunParams & { Querystring: { after?: string } }>(
    '/api/v1/runs/:runId/events',
    (request, reply) => {
      const snapshot = coordinator.findSnapshot(request.params.runId);
      if (!snapshot) return fail(reply, 'TARGET_NOT_FOUND', 'no such run');
      // A valid Last-Event-ID wins over ?after (API-Contract §1); either must be in range.
      const header = request.headers['last-event-id'];
      const raw =
        typeof header === 'string' && header !== '' ? header : (request.query.after ?? '0');
      const cursor = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isSafeInteger(cursor) || cursor > snapshot.seq) {
        return fail(reply, 'SCHEMA_INVALID', `cursor must be 0..${snapshot.seq}`);
      }

      if (streams.size >= 16)
        return reply.code(429).send({
          error: { code: 'LIMIT_REACHED', message: 'at most 16 event streams may be open' },
        });
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        ...SECURITY_HEADERS,
      });
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let flushDeadline: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe = () => {};
      const release = () => {
        clearInterval(heartbeat);
        clearTimeout(flushDeadline);
        unsubscribe();
        streams.delete(close);
      };
      const close = () => {
        closed = true;
        release();
        res.destroy();
      };
      const send = boundedSseWriter(res, () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        // Flush the bounded prefix so a replay larger than the cap advances its cursor.
        res.end();
        flushDeadline = setTimeout(close, 10_000);
        flushDeadline.unref();
      });
      streams.add(close);
      res.on('close', release);
      request.raw.on('close', close);
      // Replay may synchronously overflow before subscribe returns its disposer.
      unsubscribe = coordinator.subscribe(
        request.params.runId,
        cursor,
        (event: RunEvent) => {
          if (closed) return;
          const frame = `id: ${event.runSeq}\nevent: domain\ndata: ${JSON.stringify(event)}\n\n`;
          const openingBytes = event.runSeq === cursor + 1 ? res.writableLength : 0;
          if (openingBytes + Buffer.byteLength(frame) <= MAX_SSE_BUFFER_BYTES) {
            send(frame);
            return;
          }
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          flushDeadline = setTimeout(close, 10_000);
          flushDeadline.unref();
          void flushSseRecord(res, frame).then(() => res.end(), close);
        },
        close,
        (frame) => {
          if (!closed) send(`event: stream\ndata: ${JSON.stringify(frame)}\n\n`);
        },
      );
      if (closed) unsubscribe();
      else {
        send(': stream open\n\n');
        heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
      }
    },
  );

  // ── Studio ─────────────────────────────────────────────────────────────────
  // The page is marked as served by this server, so Studio talks to it instead of running
  // the in-browser demo runtime.
  let studioPage: string | null = null;
  if (options.staticDir && existsSync(join(options.staticDir, 'index.html'))) {
    studioPage = readFileSync(join(options.staticDir, 'index.html'), 'utf-8').replace(
      '<head>',
      '<head><meta name="corral-runtime" content="server">',
    );
    await app.register(fastifyStatic, { root: options.staticDir, wildcard: false, index: false });
  }
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (path.startsWith('/api/') || !studioPage || request.method !== 'GET') {
      return fail(reply, 'TARGET_NOT_FOUND', 'not found');
    }
    // Client-side routes all load the same page.
    return reply.header('cache-control', 'no-cache').type('text/html').send(studioPage);
  });

  await schedules.service.recover();
  coordinator.resumeInterruptedWork();
  await app.listen({ host, port });
  schedules.service.start();
  cleanup.start();
  const address = app.server.address();
  port = typeof address === 'object' && address ? address.port : port;
  const url = `http://127.0.0.1:${port}`;
  if (studioPage !== null) {
    studioRuntime = publishStudio(url, workspace.id, backendSessionId, token, [
      workspace.root,
      worktreeRoot,
      ...studioWorkingFolders(db),
    ]);
    resources.defer(studioRuntime.close);
  }

  const close = async () => {
    continuations.close();
    for (const endStream of [...streams]) endStream();
    await closeResources();
  };
  return {
    url,
    bootstrapUrl: `${url}/#bootstrap=${token}`,
    policy: workspace.policy,
    coordinator,
    desktopCanvasTarget: (id) => canvases.get(id)?.url ?? null,
    saveProofAuthState: (raw) => proofAuth.save(raw, url, previews),
    clearProofAuthStates: (projectId) => testLogins.removeProject(Identifier.parse(projectId)),
    desktopPreviewTarget: (sessionId, leaseId) => previews.desktopTarget(sessionId, leaseId),
    desktopPreviewControl: (message) => previewTools.desktopControl(message),
    desktopEditorTarget: (sessionId, expectedGeneration, expectedBindingId) =>
      files.desktopEditorTarget(sessionId, expectedGeneration, expectedBindingId),
    desktopStorageVersion: () => Number(db.pragma('user_version', { simple: true })),
    async closeIfIdle(backupForUpdate = false) {
      await files.closeIdleServers();
      const busy = () =>
        restartClosing ||
        mutations.size > 0 ||
        pendingStarts.size > 0 ||
        modelOperations.size > 0 ||
        !coordinator.admitting ||
        files.hasPendingProcesses() ||
        hasOwnedProcessReservations() ||
        coordinator.listRuns().some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
      if (busy()) return false;
      await backgroundChecks.pause();
      // No await may separate the idle checks and the admission gate.
      if (busy() || hasBackgroundProcessReservations() || !schedules.service.pauseIfIdle()) {
        if (!restartClosing) backgroundChecks.resume();
        return false;
      }
      restartClosing = true;
      if (backupForUpdate) {
        try {
          const destination = join(
            workspace.root,
            '.corral-state',
            'update-backups',
            crypto.randomUUID(),
          );
          mkdirSync(destination, { recursive: true, mode: 0o700 });
          await db.backup(join(destination, 'corral.db'));
          const config = join(workspace.root, '.corral-state', 'config.json');
          if (existsSync(config))
            writeFileSync(join(destination, 'config.json'), readFileSync(config), { mode: 0o600 });
          writeFileSync(
            join(destination, 'snapshot.json'),
            JSON.stringify({
              createdAt: clock.nowIso(),
              workspaceId: workspace.id,
              wireSchemaVersion: SCHEMA_VERSION,
              storageVersion: Number(db.pragma('user_version', { simple: true })),
            }),
            { mode: 0o600 },
          );
        } catch (error) {
          restartClosing = false;
          schedules.service.start();
          backgroundChecks.resume();
          coordinator.resumeInterruptedWork();
          throw error;
        }
      }
      await close();
      return true;
    },
    async prepareEvaluation(target) {
      const created = await corrals.createSession({
        projectId: target.projectId,
        title: 'Evaluation',
      });
      if (!created.ok) throw new Error(created.message);
      const copy = await files.createWorktree(
        created.session.sessionId,
        target.projectId,
        target.baseCommit,
      );
      return { sessionId: created.session.sessionId, baseCommit: copy.baseCommit };
    },
    close,
  };
}

function refusedStart(body: unknown, error: CommandError): Receipt {
  const commandId = (body as { commandId?: unknown } | null)?.commandId;
  return {
    commandId: typeof commandId === 'string' && commandId ? commandId : 'unknown',
    runId: 'none',
    status: 'rejected',
    acceptedSeq: null,
    target: 'run:none',
    requestedBoundary: 'immediate',
    relatedEventIds: [],
    error,
  };
}

function readDraft(text: string): { title: string; body: string } | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text;
  try {
    const value = JSON.parse(fenced.trim()) as { title?: unknown; body?: unknown };
    return typeof value.title === 'string' && typeof value.body === 'string'
      ? { title: value.title, body: value.body }
      : null;
  } catch {
    return null;
  }
}
