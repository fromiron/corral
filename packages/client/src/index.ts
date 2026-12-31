import type {
  AcpRegistryCatalog,
  AssistantProfile,
  AssistantProposal,
  AssistantProposalView,
  CallChangeEvidence,
  CheckpointRestore,
  CheckpointRestorePlan,
  ComparisonSearch,
  ComparisonSearchResult,
  ContentSearch,
  ContentSearchResult,
  ContextPinRequest,
  CreateProposal,
  CreateRegressionEval,
  CreateSessionWorktree,
  DeploymentAction,
  DeploymentInspect,
  DeploymentList,
  DeploymentPlan,
  DeploymentStart,
  DeploymentView,
  DocumentCommand,
  DocumentOperation,
  ExperienceCandidate,
  ExternalAgentList,
  ExternalAgentLogin,
  ExternalAgentView,
  FileBrowseScope,
  FileCheckpoint,
  FileDocument,
  FileEditApply,
  FileEditDecision,
  FileEditInverse,
  FileEditOperation,
  FileEditPreview,
  FileEditPreviewResult,
  FileEditProposal,
  FileEditProposalSummary,
  FileEditReconcile,
  GitAdvancedOperation,
  GitAdvancedReconcile,
  GitAuthor,
  GitCommitMessageProposal,
  GitCommitMessageProposalRequest,
  GitConflict,
  GitConflictRequest,
  GitDiff,
  GitDiffRequest,
  GitHunks,
  GitHunksRequest,
  GitHunkWrite,
  GitOperation,
  GitSequenceCommand,
  GitSequenceState,
  GitStatus,
  GitWriteCommand,
  HarnessProposal,
  InstallAcpRegistryAgent,
  InstalledPet,
  MeetingAdoptDecisionRequest,
  MeetingBoardRequest,
  MeetingBot,
  MeetingBotBook,
  MeetingDecisionVersion,
  MeetingDecisionWithdrawal,
  MeetingHandoffReceipt,
  MeetingHandoffRequest,
  MeetingJudge,
  MeetingJudgeOption,
  MeetingJudgeUpdate,
  MeetingRediscussRequest,
  MeetingRoundRequest,
  MeetingTeam,
  MeetingView,
  MeetingWithdrawDecisionRequest,
  ModelChoice,
  NeedsYouItem,
  OpenPullRequest,
  PetDrawingRequest,
  PetFace,
  PrBodySettings,
  PrBodySettingsView,
  ProfileContextOverrides,
  ProfileContextPolicy,
  ProfileContextResolution,
  ProjectGitAuthor,
  ProjectInstructionSource,
  ProjectInstructionsPreview,
  ProjectInstructionsStatus,
  ProjectPullRequestFilter,
  ProjectPullRequestList,
  PullRequestDraft,
  PullRequestDraftRequest,
  PullRequestImagesConfig,
  PullRequestImagesInspection,
  PullRequestPushCheck,
  PullRequestSummary,
  PullRequestView,
  QueuedMeetingMessage,
  ReasoningCapabilities,
  RegisterExternalAgent,
  RegressionEval,
  RemoveMeetingItem,
  RestoreCheckpoint,
  SaveAssistant,
  SaveMeetingBot,
  SaveMeetingTeam,
  SecretResponseSubmission,
  SharedConfigStatus,
  SkillAdoption,
  SkillAdoptRequest,
  SkillEvaluationRequest,
  SkillEvaluationView,
  SkillFileComparison,
  SkillKey,
  SkillRollbackRequest,
  SkillUpdatePreview,
  SubSessionRequest,
  TaskCandidates,
  TaskStart,
  TerminalAck,
  TerminalControllerChange,
  TerminalCreate,
  TerminalIdentity,
  TerminalInput,
  TerminalList,
  TerminalResize,
  TerminalView,
  UserTaskView,
  WorkspaceStatus,
  WorkspaceTarget,
} from '@corral/contracts';
import { commandRecoveryRecord, sameRecoveryCommand } from '@corral/core';
import type { CommandRecovery, StartRecovery } from './recovery.ts';

export type {
  ComparisonSearch,
  ComparisonSearchMatch,
  ComparisonSearchResult,
  ContentSearch,
  ContentSearchMatch,
  ContentSearchResult,
  ContentSearchTarget,
  ContextPinRequest,
  DeploymentAction,
  DeploymentInspect,
  DeploymentList,
  DeploymentPlan,
  DeploymentStart,
  DeploymentView,
  DocumentCommand,
  DocumentOperation,
  DocumentVersion,
  FileBrowseScope,
  FileDocument,
  FileEditApply,
  FileEditDecision,
  FileEditInverse,
  FileEditOperation,
  FileEditOutcome,
  FileEditPreview,
  FileEditPreviewResult,
  FileEditProposal,
  FileEditProposalContent,
  FileEditProposalSummary,
  FileEditReconcile,
  GitAdvancedCommand,
  GitAdvancedIntent,
  GitAdvancedOperation,
  GitAdvancedReconcile,
  GitCommitMessageProposal,
  GitCommitMessageProposalRequest,
  GitConflict,
  GitConflictRequest,
  GitDiff,
  GitDiffRequest,
  GitFileSide,
  GitHead,
  GitHunks,
  GitHunksRequest,
  GitHunkWrite,
  GitOperation,
  GitSequence,
  GitSequenceCommand,
  GitSequenceState,
  GitStatus,
  GitStatusEntry,
  GitWriteCommand,
  ProposedTextFile,
  TaskCandidates,
  TaskStart,
  TerminalAck,
  TerminalControllerChange,
  TerminalCreate,
  TerminalIdentity,
  TerminalInput,
  TerminalList,
  TerminalResize,
  TerminalStreamMessage,
  TerminalView,
  UserGitTarget,
  UserTaskView,
  WorkspaceTarget,
} from '@corral/contracts';
export type {
  ModelCatalogMetadata,
  ModelImportCommit,
  ModelImportPreview,
  ModelImportSource,
} from './models-import.ts';
export type { StartPreviewInput, WorkspacePreview } from './preview.ts';
export { type CommandRecovery, createStartRecovery, type StartRecovery } from './recovery.ts';

import {
  type AgentHarnessPreview,
  CommandError,
  type CreateRunRequest,
  type ErrorCode,
  type HarnessBindingRef,
  type HarnessDefault,
  type HarnessDocumentDraft,
  type HarnessEntryKey,
  type HarnessEntryView,
  type HarnessManagementState,
  type HarnessPreview,
  type HarnessPreviewInput,
  type HarnessProfile,
  type HarnessProfileRevision,
  type HarnessProfileView,
  type HarnessPublish,
  type HarnessResource,
  type HarnessResourceView,
  type LspProposal,
  type LspProposalSummary,
  type ManagedHook,
  type McpServerDraft,
  PersonalPermissionSetting,
  type PortCandidate,
  type PreparationOutput,
  PreviewCandidateList,
  ProjectPermissionSetting,
  type ProjectToolConfig,
  type ProjectToolConfigRevision,
  type Receipt,
  RecoveryResponse,
  RecoverySettings,
  type RegisteredCheck,
  type RegisteredMcpServer,
  ReviewHistory,
  type ReviewOnce,
  type RunCommand,
  RunEvent,
  type RunReadiness,
  SessionPermissionSetting,
  type SnapshotVerifications,
  type StartSnapshotVerification,
  type StreamFrame,
  TerminalStreamMessage,
  type TextAttachment,
  type VerificationReport,
  type WorkCommand,
  WorkRequest,
  WorkReview,
} from '@corral/contracts';
import type {
  CancelStartRequest,
  CancelStartResult,
  CorralRepository,
  MeetingResult,
  NewSession,
  NewSessionEntry,
  ProjectChange,
  ProjectResult,
  ProjectSummary,
  RunArchive,
  RunSnapshot,
  RunSummary,
  RuntimeSnapshot,
  RuntimeTransport,
  SessionChange,
  SessionEntryChange,
  SessionLocation,
  SessionNavigation,
  SessionResult,
  SessionTitle,
  StartRunResult,
  StoredConversationTurn,
  TransportHandlers,
  WorkSession,
} from '@corral/core';

export type { SessionTitle };

// Studio's side of the local server. Same contracts as the in-process
// runtime: the transport runs the shared RuntimeTransport suite against a real server.
// Requests carry the session cookie (same origin); nothing here holds a credential.

export interface HttpOptions {
  /** Origin of the local server; '' in the browser (same origin). */
  baseUrl: string;
  /** Injected for tests and non-browser callers. */
  fetch?: typeof fetch;
  receiptTimeoutMs?: number;
}

const RECEIPT_TIMEOUT_MS = 30_000;

type ApiErrorCode =
  | ErrorCode
  | 'CHECK_COMMAND_NOT_FOUND'
  | 'SHARED_CONFIG_READ_ONLY'
  | 'WORKTREE_REQUIRED'
  | 'UNKNOWN';
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly retryAfterMs?: number;
  readonly owner?: CommandError['owner'];
  readonly reason?: string;
  readonly recovery?: CommandError['recovery'];

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    options: {
      retryAfterMs?: number;
      owner?: CommandError['owner'];
      reason?: string;
      recovery?: CommandError['recovery'];
    } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterMs = options.retryAfterMs;
    this.owner = options.owner;
    this.reason = options.reason;
    this.recovery = options.recovery;
  }
}

type NavigationRead = {
  controller: AbortController;
  callers: number;
  response: Promise<() => Response>;
};

const checkedSessions = new WeakMap<
  HttpOptions,
  {
    baseUrl: string;
    transport: typeof fetch;
    token: string | null;
  }
>();
const navigationReads = new WeakMap<
  HttpOptions,
  WeakMap<typeof fetch, Map<string, NavigationRead>>
>();
const navigationPath =
  /^\/(?:projects|runs|inbox|model-profiles|external-agents|terminals\/attention|sessions(?:\/[^/?]+(?:\/(?:worktree|terminals))?)?|projects\/[^/?]+\/(?:workspace|inbox))$/;

function callerError(failure: unknown) {
  if (failure instanceof DOMException) return new DOMException(failure.message, failure.name);
  if (failure instanceof Error)
    return Object.defineProperties(
      Object.setPrototypeOf(new Error(), Object.getPrototypeOf(failure)),
      Object.getOwnPropertyDescriptors(failure),
    );
  return failure;
}

export class Http {
  readonly baseUrl: string;
  private readonly receiptTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private csrfToken: string | null = null;
  private readonly pending: Map<string, NavigationRead>;

  constructor(options: HttpOptions) {
    this.receiptTimeoutMs = options.receiptTimeoutMs ?? RECEIPT_TIMEOUT_MS;
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    const transport = options.fetch ?? globalThis.fetch;
    this.fetchImpl = transport === globalThis.fetch ? transport.bind(globalThis) : transport;
    const checked = checkedSessions.get(options);
    if (checked?.transport === transport && checked.baseUrl === this.baseUrl)
      this.csrfToken = checked.token;
    let pools = navigationReads.get(options);
    if (!pools) {
      pools = new WeakMap();
      navigationReads.set(options, pools);
    }
    this.pending = pools.get(transport) ?? new Map();
    pools.set(transport, this.pending);
  }

  receiptSignal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.receiptTimeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = path !== '/session' && !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (needsCsrf && !this.csrfToken) {
      const session = await this.request('/session', { signal: init.signal });
      if (!session.ok) throw await apiError(session);
      const body = (await session.json()) as { csrfToken?: string };
      if (!body.csrfToken) throw new ApiError(403, 'SESSION_INVALID', 'session has no CSRF token');
      this.csrfToken = body.csrfToken;
    }
    const headers = new Headers(init.headers);
    if (needsCsrf && this.csrfToken) headers.set('x-corral-csrf', this.csrfToken);
    if (init.body !== undefined && !headers.has('content-type'))
      headers.set('content-type', 'application/json');
    headers.set('accept', headers.get('accept') ?? 'application/json');
    const url = `${this.baseUrl}/api/v1${path}`;
    const options = { ...init, headers, credentials: 'same-origin' } satisfies RequestInit;
    if (
      method === 'GET' &&
      headers.get('accept') === 'application/json' &&
      navigationPath.test(path.split('?')[0] ?? '') &&
      Object.keys(init).every((key) => ['method', 'headers', 'signal', 'credentials'].includes(key))
    ) {
      return this.navigationRead(url, options);
    }
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return this.fetchImpl(url, options);
    this.pending.clear();
    try {
      return await this.fetchImpl(url, options);
    } finally {
      this.pending.clear();
    }
  }

  private async navigationRead(url: string, options: RequestInit & { headers: Headers }) {
    const { signal } = options;
    signal?.throwIfAborted();
    const key = JSON.stringify([url, Array.from(options.headers)]);
    let read = this.pending.get(key);
    if (!read) {
      const controller = new AbortController();
      const response = this.fetchImpl(url, { ...options, signal: controller.signal }).then(
        async (received) => {
          await received.clone().arrayBuffer();
          return () => received.clone();
        },
      );
      const entry = { controller, callers: 0, response };
      this.pending.set(key, entry);
      const settled = () => {
        if (this.pending.get(key) === entry) this.pending.delete(key);
      };
      void response.then(settled, settled);
      read = entry;
    }
    const shared = read;
    shared.callers++;
    let onAbort: (() => void) | undefined;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      shared.callers--;
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    };
    try {
      const response = signal
        ? await Promise.race([
            shared.response,
            new Promise<never>((_, reject) => {
              onAbort = () => {
                release();
                if (!shared.callers) {
                  if (this.pending.get(key) === shared) this.pending.delete(key);
                  shared.controller.abort();
                }
                reject(signal.reason);
              };
              if (signal.aborted) onAbort();
              else signal.addEventListener('abort', onAbort, { once: true });
            }),
          ])
        : await shared.response;
      signal?.throwIfAborted();
      return response();
    } catch (failure) {
      throw signal?.aborted ? signal.reason : callerError(failure);
    } finally {
      release();
    }
  }

  async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.request(path, init);
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as T;
  }
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (value === null || !/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  const milliseconds = Number(value) * 1000;
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

async function apiError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as {
      error?: {
        code?: ApiErrorCode;
        message?: string;
        owner?: unknown;
        reason?: unknown;
        recovery?: unknown;
      };
      receipt?: {
        error?: {
          code?: ErrorCode;
          message?: string;
          owner?: unknown;
          reason?: unknown;
          recovery?: unknown;
        };
      };
    };
    const error = body.error ?? body.receipt?.error;
    return new ApiError(
      response.status,
      error?.code ?? 'UNKNOWN',
      error?.message ?? response.statusText,
      {
        retryAfterMs: retryAfterMs(response),
        recovery: CommandError.shape.recovery.safeParse(error?.recovery).data,
        owner: CommandError.shape.owner.safeParse(error?.owner).data,
        reason: typeof error?.reason === 'string' ? error.reason : undefined,
      },
    );
  } catch {
    return new ApiError(response.status, 'UNKNOWN', response.statusText, {
      retryAfterMs: retryAfterMs(response),
    });
  }
}

/** meeting rounds; the in-browser runtime passes its MeetingService instead. */
export interface MeetingsClient {
  setJudge?(sessionId: string, request: MeetingJudgeUpdate): Promise<MeetingResult>;
  board?(sessionId: string, request: MeetingBoardRequest): Promise<MeetingResult>;
  view(sessionId: string): Promise<MeetingView | null>;
  send(sessionId: string, request: MeetingRoundRequest): Promise<MeetingResult>;
  stop(sessionId: string, roundId: string): Promise<MeetingResult>;
  sendQueued(sessionId: string): Promise<MeetingResult>;
  dropQueued(sessionId: string): Promise<MeetingResult>;
  editQueued(sessionId: string, message: QueuedMeetingMessage): Promise<MeetingResult>;
  adopt(
    sessionId: string,
    request: MeetingAdoptDecisionRequest,
  ): Promise<MeetingMutationResult<{ decision: MeetingDecisionVersion }>>;
  withdraw(
    sessionId: string,
    request: MeetingWithdrawDecisionRequest,
  ): Promise<MeetingMutationResult<{ withdrawal: MeetingDecisionWithdrawal }>>;
}

type MeetingMutationResult<T> = ({ ok: true } & T) | Extract<MeetingResult, { ok: false }>;

const MEETING_ERRORS: Partial<Record<string, Extract<MeetingResult, { ok: false }>['error']>> = {
  TARGET_NOT_FOUND: 'not_found',
  RUN_ALREADY_ACTIVE: 'busy',
  IDEMPOTENCY_CONFLICT: 'conflict',
  STORAGE_UNAVAILABLE: 'storage_unavailable',
};

export class MeetingsApi implements MeetingsClient {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  async view(sessionId: string): Promise<MeetingView | null> {
    const response = await this.http.request(this.path(sessionId));
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as MeetingView;
  }
  setJudge(sessionId: string, request: MeetingJudgeUpdate) {
    return this.write(`${this.path(sessionId)}/judge`, 'PUT', request);
  }
  board(sessionId: string, request: MeetingBoardRequest) {
    return this.write(`${this.path(sessionId)}/board`, 'POST', request);
  }
  send(sessionId: string, request: MeetingRoundRequest) {
    return this.write(`${this.path(sessionId)}/rounds`, 'POST', request);
  }
  stop(sessionId: string, roundId: string) {
    return this.write(`${this.path(sessionId)}/rounds/${encodeURIComponent(roundId)}/stop`, 'POST');
  }
  sendQueued(sessionId: string) {
    return this.write(`${this.path(sessionId)}/queued/send`, 'POST');
  }
  dropQueued(sessionId: string) {
    return this.write(`${this.path(sessionId)}/queued`, 'DELETE');
  }
  editQueued(sessionId: string, message: QueuedMeetingMessage) {
    return this.write(`${this.path(sessionId)}/queued`, 'PATCH', message);
  }
  adopt(sessionId: string, request: MeetingAdoptDecisionRequest) {
    return this.write<{ decision: MeetingDecisionVersion }>(
      `${this.path(sessionId)}/decisions`,
      'POST',
      request,
    );
  }
  withdraw(sessionId: string, request: MeetingWithdrawDecisionRequest) {
    return this.write<{ withdrawal: MeetingDecisionWithdrawal }>(
      `${this.path(sessionId)}/decisions/withdraw`,
      'POST',
      request,
    );
  }
  private path(sessionId: string) {
    return `/sessions/${encodeURIComponent(sessionId)}/meeting`;
  }
  private async write<T = Omit<Extract<MeetingResult, { ok: true }>, 'ok'>>(
    path: string,
    method: string,
    body?: unknown,
  ): Promise<MeetingMutationResult<T>> {
    const response = await this.http.request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.ok) return (await response.json()) as MeetingMutationResult<T>;
    const error = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    return {
      ok: false,
      error:
        MEETING_ERRORS[error?.error?.code ?? ''] ??
        (response.status >= 500 || response.status === 408 ? 'storage_unavailable' : 'invalid'),
      message: error?.error?.message ?? `HTTP ${response.status}`,
    };
  }
}

/** Saved decision handoffs use server receipts; reads never dispatch work. */
export class ConversationBranchesApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  points(
    sessionId: string,
    runId: string,
  ): Promise<import('@corral/contracts').BranchMessagePoints> {
    return this.http.json(
      `/sessions/${encodeURIComponent(sessionId)}/branch-points/${encodeURIComponent(runId)}`,
    );
  }
  open(
    sessionId: string,
    request: import('@corral/contracts').OpenBranchDraft,
  ): Promise<import('@corral/contracts').ConversationBranchDraft> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/branch-drafts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
  }
  read(sessionId: string): Promise<import('@corral/contracts').ConversationBranchDraft | null> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/branch-draft`);
  }
}

export class MeetingHandoffsApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  send(sessionId: string, request: MeetingHandoffRequest) {
    return this.request<{ handoff: MeetingHandoffReceipt }>(this.path(sessionId), request);
  }
  async receipt(
    sessionId: string,
    commandId: string,
  ): Promise<{ handoff: MeetingHandoffReceipt | null }> {
    const response = await this.http.request(this.path(sessionId, commandId));
    if (response.status === 404) return { handoff: null };
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as { handoff: MeetingHandoffReceipt | null };
  }
  list(sessionId: string) {
    return this.request<{ handoffs: MeetingHandoffReceipt[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/meeting-handoffs`,
    );
  }
  cancel(sessionId: string, commandId: string) {
    return this.request<{ handoff: MeetingHandoffReceipt }>(
      `${this.path(sessionId, commandId)}/cancel`,
      {},
    );
  }
  start(
    sessionId: string,
    commandId: string,
    request: { commandId: string; targetHasDraft: boolean },
  ) {
    return this.request<{ handoff: MeetingHandoffReceipt }>(
      `${this.path(sessionId, commandId)}/start`,
      request,
    );
  }
  rediscuss(sessionId: string, commandId: string, request: MeetingRediscussRequest) {
    return this.request<MeetingResult>(`${this.path(sessionId, commandId)}/rediscuss`, request);
  }
  private path(sessionId: string, commandId?: string) {
    return `/sessions/${encodeURIComponent(sessionId)}/meeting/handoffs${commandId ? `/${encodeURIComponent(commandId)}` : ''}`;
  }
  private async request<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.http.request(
      path,
      body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
    );
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as T;
  }
}

export interface AssistantClient {
  profile(): Promise<AssistantProfile | null>;
  save(request: SaveAssistant): Promise<AssistantProfile>;
  status(): Promise<WorkspaceStatus>;
  proposal(runId: string, callId: string): Promise<AssistantProposalView>;
  accept(
    runId: string,
    callId: string,
    proposal: AssistantProposal,
  ): Promise<AssistantProposalView>;
}

export class AssistantApi implements AssistantClient {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  async profile() {
    const { profile } = await this.http.json<{ profile: AssistantProfile | null }>('/assistant');
    return profile;
  }
  save(request: SaveAssistant): Promise<AssistantProfile> {
    return this.http.json('/assistant', { method: 'PUT', body: JSON.stringify(request) });
  }
  status(): Promise<WorkspaceStatus> {
    return this.http.json('/assistant/status');
  }
  proposal(runId: string, callId: string): Promise<AssistantProposalView> {
    return this.http.json(this.card(runId, callId));
  }
  accept(
    runId: string,
    callId: string,
    proposal: AssistantProposal,
  ): Promise<AssistantProposalView> {
    return this.http.json(this.card(runId, callId), {
      method: 'POST',
      body: JSON.stringify({ proposal }),
    });
  }
  private card(runId: string, callId: string) {
    return `/assistant/proposals/${encodeURIComponent(runId)}/${encodeURIComponent(callId)}`;
  }
}

export interface MeetingBotsClient {
  list(): Promise<MeetingBotBook>;
  saveBot(botId: string, request: SaveMeetingBot): Promise<MeetingBot>;
  removeBot(botId: string, request: RemoveMeetingItem): Promise<void>;
  saveTeam(teamId: string, request: SaveMeetingTeam): Promise<MeetingTeam>;
  removeTeam(teamId: string, request: RemoveMeetingItem): Promise<void>;
}

export class MeetingBotsApi implements MeetingBotsClient {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  list(): Promise<MeetingBotBook> {
    return this.http.json('/meeting-bots');
  }
  saveBot(botId: string, request: SaveMeetingBot): Promise<MeetingBot> {
    return this.http.json(`/meeting-bots/${encodeURIComponent(botId)}`, {
      method: 'PUT',
      body: JSON.stringify(request),
    });
  }
  removeBot(botId: string, request: RemoveMeetingItem) {
    return this.remove(`/meeting-bots/${encodeURIComponent(botId)}`, request);
  }
  saveTeam(teamId: string, request: SaveMeetingTeam): Promise<MeetingTeam> {
    return this.http.json(`/meeting-teams/${encodeURIComponent(teamId)}`, {
      method: 'PUT',
      body: JSON.stringify(request),
    });
  }
  removeTeam(teamId: string, request: RemoveMeetingItem) {
    return this.remove(`/meeting-teams/${encodeURIComponent(teamId)}`, request);
  }
  private async remove(path: string, request: RemoveMeetingItem) {
    const response = await this.http.request(path, {
      method: 'DELETE',
      body: JSON.stringify(request),
    });
    if (!response.ok) throw await apiError(response);
  }
}

export interface PetsClient {
  save(sheet: Blob): Promise<PetFace>;
  installed(): Promise<InstalledPet[]>;
  draw(request: PetDrawingRequest, signal: AbortSignal): Promise<Blob>;
}

export class PetsApi implements PetsClient {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  async save(sheet: Blob): Promise<PetFace> {
    const { face } = await this.http.json<{ face: PetFace }>('/meeting-pets', {
      method: 'POST',
      headers: { 'content-type': sheet.type },
      body: sheet,
    });
    return face;
  }
  async draw(request: PetDrawingRequest, signal: AbortSignal): Promise<Blob> {
    const response = await this.http.request('/pet-drawings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok) throw await apiError(response);
    return response.blob();
  }
  async installed(): Promise<InstalledPet[]> {
    return (await this.http.json<{ pets: InstalledPet[] }>('/codex-pets')).pets;
  }
}

export class RunModesApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  read(): Promise<{ workspaceId: string; modes: Record<string, 'mock' | 'live'> }> {
    return this.http.json('/run-modes');
  }
  async set(key: string, mode: 'mock' | 'live'): Promise<void> {
    await this.http.json('/run-modes', { method: 'PUT', body: JSON.stringify({ key, mode }) });
  }
}

/** The engine the server's path search answers with, and why it is not FFF. Never a path. */
export interface PathEngineStatus {
  engine: 'fff' | 'builtIn';
  reason?: 'loadFailed' | 'noBinary' | 'indexCap' | 'callFailed' | 'timeBudget';
}

export interface ServerHealth {
  ok: true;
  schemaVersion: string;
  version: string;
  backendSessionId: string;
  workspaceId?: string;
  /** Whether this server can run real models (signed in or not). */
  live: boolean;
  pathEngine: PathEngineStatus;
  /** Whether this host shares the Paddock (workbench.md 공유 개발 모드): a local host does. */
  sharedDevelopment: boolean;
}

/** The local server, if this page was served by one; null for the in-browser runtime. */
export async function probeServer(options: HttpOptions): Promise<ServerHealth | null> {
  try {
    const response = await new Http(options).request('/health');
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      return null;
    }
    const body = (await response.json()) as Partial<ServerHealth>;
    return body.ok === true ? (body as ServerHealth) : null;
  } catch {
    return null;
  }
}

/** Exchanges the running server's bootstrap token for a session cookie. */
export async function openSession(options: HttpOptions, token: string): Promise<boolean> {
  checkedSessions.delete(options);
  const response = await new Http(options).request('/session', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  return response.status === 204;
}

/** True when the session cookie is still accepted (a server restart ends sessions). */
export async function hasSession(options: HttpOptions): Promise<boolean> {
  const http = new Http(options);
  const checked = {
    baseUrl: http.baseUrl,
    transport: options.fetch ?? globalThis.fetch,
    token: null as string | null,
  };
  checkedSessions.set(options, checked);
  const response = await http.request('/session');
  if (!response.ok) return false;
  const body = (await response.json().catch(() => null)) as { csrfToken?: unknown } | null;
  if (typeof body?.csrfToken === 'string') checked.token = body.csrfToken;
  return true;
}

// ── runtime transport ────────────────────────────────────────────────────────

const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000];
const MAX_RECENT_RUN_RECORDS = 16;

export class HttpSseTransport implements RuntimeTransport {
  private readonly http: Http;
  private readonly recovery?: { commands: CommandRecovery; starts?: StartRecovery };
  private readonly pendingStartIds = new Map<string, string>();
  private readonly runRecords = new Map<string, Promise<RunSnapshot | null>>();

  constructor(
    options: HttpOptions,
    recovery?: { commands: CommandRecovery; starts?: StartRecovery },
  ) {
    this.http = new Http(options);
    this.recovery = recovery;
  }

  get commandRecovery(): CommandRecovery | undefined {
    return this.recovery?.commands;
  }

  private async recoverStart(
    path: string,
    request: { commandId: string },
  ): Promise<StartRunResult | null> {
    const starts = this.recovery?.starts;
    if (!starts) return null;
    starts.pending(path, request);
    const result = await this.getStartReceipt(request.commandId);
    if (result) starts.confirmed(request.commandId);
    return result;
  }

  returnCompaction(
    sessionId: string,
  ): Promise<{ offer: import('@corral/contracts').ReturnCompactionOffer | null }> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/return-compaction`);
  }

  async getStartReceipt(commandId: string, signal?: AbortSignal): Promise<StartRunResult | null> {
    const response = await this.http.request(`/start-commands/${encodeURIComponent(commandId)}`, {
      signal: this.http.receiptSignal(signal),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    const result = (await response.json()) as StartRunResult;
    if (result.receipt?.commandId !== commandId)
      throw new Error('Start receipt identity mismatch.');
    return result;
  }

  prepareRun(request: CreateRunRequest, signal?: AbortSignal): Promise<RunReadiness> {
    return this.http.json('/runs/prepare', {
      method: 'POST',
      body: JSON.stringify(request),
      signal: this.http.receiptSignal(signal),
    });
  }

  async startRun(request: CreateRunRequest, signal?: AbortSignal): Promise<StartRunResult> {
    const callerId = request.commandId;
    request = this.recovery?.starts?.prepare('/runs', request) ?? request;
    if (callerId !== request.commandId) this.pendingStartIds.set(callerId, request.commandId);
    try {
      const recovered = await this.recoverStart('/runs', request);
      if (recovered) return recovered;
      const response = await this.http.request('/runs', {
        method: 'POST',
        body: JSON.stringify(request),
        signal: this.http.receiptSignal(signal),
      });
      const body = (await response.json()) as StartRunResult;
      if (!body.receipt) {
        if (response.status >= 400 && response.status < 500)
          this.recovery?.starts?.confirmed(request.commandId);
        throw await apiErrorFrom(response, body);
      }
      if (body.receipt.commandId !== request.commandId)
        throw new Error('Start receipt identity mismatch.');
      this.recovery?.starts?.confirmed(request.commandId);
      return body;
    } finally {
      this.pendingStartIds.delete(callerId);
    }
  }

  async sendCommand(command: RunCommand): Promise<Receipt> {
    if (this.recovery) {
      const record = commandRecoveryRecord(command);
      const prior = this.recovery.commands
        .commands(command.runId)
        .find((candidate) => sameRecoveryCommand(commandRecoveryRecord(candidate), record));
      if (prior) command = { ...command, commandId: prior.commandId };
      this.recovery.commands.pending({ ...record, commandId: command.commandId });
      if (prior) {
        const receipt = await this.getReceipt(command.runId, command.commandId);
        if (receipt) {
          this.recovery.commands.confirmed(command.runId, command.commandId);
          return receipt;
        }
      }
    }
    const response = await this.http.request(
      `/runs/${encodeURIComponent(command.runId)}/commands`,
      {
        method: 'POST',
        body: JSON.stringify(command),
        signal: this.http.receiptSignal(),
      },
    );
    const body = (await response.json()) as Receipt & { error?: unknown };
    if (!('status' in body)) throw await apiErrorFrom(response, body);
    this.recovery?.commands.confirmed(command.runId, command.commandId);
    return body;
  }

  async sendSecretResponse(runId: string, submission: SecretResponseSubmission): Promise<Receipt> {
    const response = await this.http.request(
      `/runs/${encodeURIComponent(runId)}/secret-responses`,
      { method: 'POST', body: JSON.stringify(submission) },
    );
    const body = (await response.json()) as Receipt & { error?: unknown };
    if (!('status' in body)) throw await apiErrorFrom(response, body);
    return body;
  }

  async getReceipt(runId: string, commandId: string): Promise<Receipt | null> {
    const response = await this.http.request(
      `/runs/${encodeURIComponent(runId)}/commands/${encodeURIComponent(commandId)}`,
      { signal: this.http.receiptSignal() },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as Receipt;
  }

  getSnapshot(runId: string): Promise<RuntimeSnapshot> {
    return this.http.json(`/runs/${encodeURIComponent(runId)}/snapshot`, {
      signal: this.http.receiptSignal(),
    });
  }

  /** A question about a result as its own run in a session. */
  async startExplain(request: {
    commandId: string;
    sessionId: string;
    question: string;
    modelProfile: string;
    mode: 'mock' | 'live';
    startFrom?: { runId: string; artifactVersionId: string };
    aside?: true;
  }): Promise<StartRunResult> {
    request = this.recovery?.starts?.prepare('/runs/explain', request) ?? request;
    const recovered = await this.recoverStart('/runs/explain', request);
    if (recovered) return recovered;
    const response = await this.http.request('/runs/explain', {
      method: 'POST',
      body: JSON.stringify(request),
    });
    const body = (await response.json()) as Partial<StartRunResult> & { error?: ApiError };
    if (!body.receipt) throw await apiErrorFrom(response, body);
    this.recovery?.starts?.confirmed(request.commandId);
    return { runId: body.runId ?? null, receipt: body.receipt };
  }

  goalHistory(
    sessionId: string,
    goalId: string,
  ): Promise<Pick<import('@corral/core').GoalRecord, 'head' | 'events'>> {
    return this.http.json(
      `/sessions/${encodeURIComponent(sessionId)}/goals/${encodeURIComponent(goalId)}`,
    );
  }

  controlGoal(
    sessionId: string,
    command: import('@corral/contracts').GoalControl,
  ): Promise<{ receipt: Receipt; runId: string | null }> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/goal/commands`, {
      method: 'POST',
      body: JSON.stringify(command),
      signal: this.http.receiptSignal(),
    });
  }

  cancelStart({ commandId, ...body }: CancelStartRequest): Promise<CancelStartResult> {
    commandId = this.pendingStartIds.get(commandId) ?? commandId;
    return this.http.json(`/runs/${encodeURIComponent(commandId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: this.http.receiptSignal(),
    });
  }

  /** Where an HTML result opens as a sandboxed document; framed by Studio only. */
  previewUrl(runId: string, artifactVersionId: string): string {
    return `${this.http.baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/artifact-versions/${encodeURIComponent(artifactVersionId)}/preview`;
  }

  async getArtifactText(runId: string, artifactVersionId: string): Promise<string | null> {
    const response = await this.http.request(
      `/runs/${encodeURIComponent(runId)}/artifact-versions/${encodeURIComponent(artifactVersionId)}`,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    return ((await response.json()) as { text: string | null }).text;
  }

  async getConversationTurn(runId: string): Promise<StoredConversationTurn | null> {
    const response = await this.http.request(
      `/runs/${encodeURIComponent(runId)}/conversation-turn`,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    const turn = (await response.json()) as StoredConversationTurn;
    if (turn.runId !== runId)
      throw new Error('The conversation turn does not match the requested run.');
    return turn;
  }

  providerHandoff(runId: string): Promise<import('@corral/contracts').ProviderHandoffPacket> {
    return this.http.json(`/runs/${encodeURIComponent(runId)}/provider-handoff`);
  }

  listRuns(): Promise<RunSummary[]> {
    return this.http.json('/runs', { signal: this.http.receiptSignal() });
  }

  async reviewHistory(requestId: string): Promise<ReviewHistory> {
    return ReviewHistory.parse(
      await this.http.json(`/work-requests/${encodeURIComponent(requestId)}/reviews`),
    );
  }
  private async modelOperation<T>(
    path: string,
    input: ReviewOnce,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const request = { method: 'POST', body: JSON.stringify(input) };
    try {
      return await this.http.json<T>(path, { ...request, signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
      await this.http.json(path + '/cancel', request);
      throw signal.reason;
    }
  }
  async reviewOnce(
    requestId: string,
    input: ReviewOnce,
    signal?: AbortSignal,
  ): Promise<WorkReview> {
    return WorkReview.parse(
      await this.modelOperation(
        `/work-requests/${encodeURIComponent(requestId)}/reviews`,
        input,
        signal,
      ),
    );
  }
  async controlWork(command: WorkCommand): Promise<Receipt> {
    const response = await this.http.request(
      `/work-requests/${encodeURIComponent(command.requestId)}/commands`,
      { method: 'POST', body: JSON.stringify(command) },
    );
    const body = (await response.json()) as Receipt;
    if (!('status' in body)) throw await apiErrorFrom(response, body);
    return body;
  }

  async getWorkRequest(requestId: string): Promise<WorkRequest | null> {
    const response = await this.http.request(`/work-requests/${encodeURIComponent(requestId)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    return WorkRequest.parse(await response.json());
  }

  async getRunSnapshot(runId: string): Promise<RunSnapshot | null> {
    const cached = this.runRecords.get(runId);
    if (cached) return cached;
    const path = `/runs/${encodeURIComponent(runId)}/record`;
    const request = this.http.request(path).then(async (response) => {
      if (response.status === 404) return null;
      if (!response.ok) throw await apiError(response);
      return (await response.json()) as RunSnapshot;
    });
    // Both readers share the immutable response, including while its request is in flight.
    if (this.runRecords.size >= MAX_RECENT_RUN_RECORDS) {
      const oldest = this.runRecords.keys().next();
      if (!oldest.done) this.runRecords.delete(oldest.value);
    }
    this.runRecords.set(runId, request);
    let record: RunSnapshot | null = null;
    try {
      record = await request;
      return record;
    } finally {
      if (!record && this.runRecords.get(runId) === request) this.runRecords.delete(runId);
    }
  }

  exportRun(runId: string, options: { privateTranscript?: boolean } = {}): Promise<RunArchive> {
    return this.http.json(`/runs/${encodeURIComponent(runId)}/export`, {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  /**
   * SSE over fetch, so the cursor travels as Last-Event-ID on every reconnect. Events arrive
   * once and in order: duplicates are dropped and gaps reconnect at the committed cursor.
   */
  subscribe(runId: string, afterSeq: number, handlers: TransportHandlers): () => void {
    const controller = new AbortController();
    let lastSeq = afterSeq;
    let stopped = false;
    const stop = (error?: unknown) => {
      if (stopped) return;
      stopped = true;
      controller.abort();
      if (error !== undefined) handlers.onError?.(error);
    };

    const deliver = (event: RunEvent) => {
      if (event.runId !== runId) {
        stop(new Error('event belongs to a different run'));
        return;
      }
      if (event.runSeq <= lastSeq) return;
      if (event.runSeq !== lastSeq + 1) {
        throw new Error(`event gap: expected runSeq ${lastSeq + 1}, received ${event.runSeq}`);
      }
      lastSeq = event.runSeq;
      try {
        handlers.onEvent(event);
      } catch (error) {
        stop(error);
      }
    };

    const connect = async (attempt: number): Promise<void> => {
      try {
        const response = await this.http.request(
          `/runs/${encodeURIComponent(runId)}/events?after=${lastSeq}`,
          {
            headers: { accept: 'text/event-stream', 'last-event-id': String(lastSeq) },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) {
          stop(await apiError(response));
          return;
        }
        if (handlers.onSnapshot) {
          try {
            const snapshot = await this.http.json<RuntimeSnapshot>(
              `/runs/${encodeURIComponent(runId)}/snapshot`,
              { signal: controller.signal },
            );
            if (!stopped) handlers.onSnapshot(snapshot);
          } catch (error) {
            await response.body.cancel();
            throw error;
          }
        }
        await readEvents(
          response.body,
          deliver,
          (frame) => handlers.onFrame?.(frame),
          () => stopped,
        );
        // The server closed a healthy stream (restart, slow client): resume from lastSeq.
        if (!stopped) await reconnect(0);
      } catch (error) {
        if (stopped) return;
        if (error instanceof InvalidEventStream) {
          stop(error);
          return;
        }
        await reconnect(attempt, error);
      }
    };
    const reconnect = async (attempt: number, error?: unknown) => {
      const delay = RECONNECT_DELAYS_MS[attempt];
      if (delay === undefined) {
        stop(error ?? new Error('the event stream could not be resumed'));
        return;
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, delay);
        controller.signal.addEventListener('abort', finish, { once: true });
        if (stopped) finish();
      });
      if (!stopped) await connect(attempt + 1);
    };

    void connect(0);
    return () => stop();
  }
}

async function readEvents(
  body: ReadableStream<Uint8Array>,
  deliver: (event: RunEvent) => void,
  stream: (frame: StreamFrame) => void,
  stopped: () => boolean,
) {
  return readSse(
    body,
    (frame) => {
      if (frame.event === 'domain') {
        let event: RunEvent;
        try {
          event = RunEvent.parse(JSON.parse(frame.data));
        } catch {
          throw new InvalidEventStream('invalid domain event');
        }
        deliver(event);
      }
      if (frame.event === 'stream') stream(JSON.parse(frame.data) as StreamFrame);
    },
    stopped,
    true,
  );
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  receive: (frame: { event: string; data: string }) => void | Promise<void>,
  stopped: () => boolean,
  allowLargeDomain = false,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const limit = 2 * 1024 * 1024;
  let buffer = '';
  let carry = '';
  let trailingCR = 0;
  let bytes = 0;
  let domainLine: boolean | undefined;
  const append = (part: string, tail = '', cr = 0) => {
    const readingHeader = buffer.length < 128;
    buffer += part;
    if ((buffer.length + tail.length) * 3 + cr <= limit) return;
    if (allowLargeDomain) {
      if (domainLine === undefined || readingHeader) domainLine = singleDomainLine(buffer);
      else if (part.includes('\n')) domainLine = false;
      if (domainLine && ((tail === '\n' && cr <= 1) || !tail.includes('\n'))) {
        bytes = 0;
        return;
      }
    }
    bytes += encoder.encode(bytes ? part : buffer).byteLength;
    const tailBytes = cr + (tail ? encoder.encode(tail).byteLength : 0);
    if (bytes + tailBytes > limit)
      throw new InvalidEventStream('event stream frame exceeds the size limit');
  };
  try {
    while (!stopped()) {
      const { value, done } = await reader.read();
      if (done) return;
      const decoded = decoder.decode(value, { stream: true });
      if (!/[^\r]/.test(decoded) && !carry.includes('\r')) {
        trailingCR += decoded.length;
        append('', carry, trailingCR);
        continue;
      }
      let chunk = (carry + '\r'.repeat(trailingCR) + decoded).replaceAll('\r\n', '\n');
      let end = chunk.indexOf('\n\n');
      while (end >= 0 && !stopped()) {
        append(chunk.slice(0, end));
        const frame = parseFrame(buffer);
        buffer = '';
        bytes = 0;
        domainLine = undefined;
        chunk = chunk.slice(end + 2);
        if (frame) {
          const rendered = receive(frame);
          if (rendered) await rendered;
        }
        end = chunk.indexOf('\n\n');
      }
      const unresolved = chunk.indexOf('\r\n');
      let boundary = unresolved < 0 ? chunk.length : unresolved;
      while (chunk[boundary - 1] === '\r') boundary--;
      trailingCR = unresolved < 0 ? chunk.length - boundary : 0;
      if (chunk[boundary - 1] === '\n') boundary--;
      carry = chunk.slice(boundary, chunk.length - trailingCR);
      append(chunk.slice(0, boundary), carry, trailingCR);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

class InvalidEventStream extends Error {}

function singleDomainLine(block: string): boolean {
  // A committed record can exceed its HTTP input (patches contain before + after).
  const header = /^(?:id: \d+\n)?event: domain\ndata: /.exec(block.slice(0, 128));
  return !!header && block.indexOf('\n', header[0].length) === -1;
}

function previewCandidates(data: string): PortCandidate[] | undefined {
  try {
    const parsed = PreviewCandidateList.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data.candidates : undefined;
  } catch {
    return undefined;
  }
}

function parseFrame(block: string): { event: string; data: string } | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    if (field === 'data') data.push(value);
  }
  return data.length > 0 ? { event, data: data.join('\n') } : null;
}

async function apiErrorFrom(response: Response, body: unknown): Promise<ApiError> {
  const error = (body as { error?: { code?: ErrorCode; message?: string; owner?: unknown } }).error;
  return new ApiError(
    response.status,
    error?.code ?? 'UNKNOWN',
    error?.message ?? response.statusText,
    {
      retryAfterMs: retryAfterMs(response),
      owner: CommandError.shape.owner.safeParse(error?.owner).data,
    },
  );
}

/** User PTYs use authenticated HTTP controls and an output-only resumable stream. */
export class TerminalsApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  private path(sessionId: string, terminalId?: string) {
    return `/sessions/${encodeURIComponent(sessionId)}/terminals${terminalId === undefined ? '' : `/${encodeURIComponent(terminalId)}`}`;
  }
  list(sessionId: string): Promise<TerminalList> {
    return this.http.json(this.path(sessionId));
  }
  read(sessionId: string, terminalId: string): Promise<TerminalView> {
    return this.http.json(this.path(sessionId, terminalId));
  }
  create(sessionId: string, input: TerminalCreate): Promise<TerminalView> {
    return this.http.json(this.path(sessionId), { method: 'POST', body: JSON.stringify(input) });
  }
  control(
    sessionId: string,
    terminalId: string,
    input: TerminalControllerChange,
  ): Promise<TerminalView> {
    return this.http.json(`${this.path(sessionId, terminalId)}/control`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  input(sessionId: string, terminalId: string, input: TerminalInput): Promise<TerminalAck> {
    return this.http.json(`${this.path(sessionId, terminalId)}/input`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  resize(sessionId: string, terminalId: string, input: TerminalResize): Promise<TerminalAck> {
    return this.http.json(`${this.path(sessionId, terminalId)}/resize`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  stop(sessionId: string, terminalId: string, input: TerminalIdentity): Promise<TerminalView> {
    return this.http.json(`${this.path(sessionId, terminalId)}/stop`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  subscribe(
    sessionId: string,
    terminalId: string,
    cursor: { generation: string; after: number },
    handlers: {
      onEvent: (event: TerminalStreamMessage) => void | Promise<void>;
      onError?: (error: unknown) => void;
    },
  ): () => void {
    const controller = new AbortController();
    let lastSequence = cursor.after;
    let stopped = false;
    const stop = (error?: unknown) => {
      if (stopped) return;
      stopped = true;
      controller.abort();
      if (error !== undefined) handlers.onError?.(error);
    };
    const connect = async (attempt: number): Promise<void> => {
      let failure: unknown;
      try {
        const query = new URLSearchParams({
          generation: cursor.generation,
          after: String(lastSequence),
        });
        const response = await this.http.request(
          `${this.path(sessionId, terminalId)}/events?${query}`,
          {
            headers: { accept: 'text/event-stream', 'last-event-id': String(lastSequence) },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) return stop(await apiError(response));
        await readSse(
          response.body,
          async (frame) => {
            if (frame.event !== 'terminal') return;
            let event: TerminalStreamMessage;
            try {
              event = TerminalStreamMessage.parse(JSON.parse(frame.data));
            } catch {
              throw new InvalidEventStream('invalid terminal event');
            }
            const generation =
              event.type === 'status' ? event.terminal.generation : event.generation;
            if (
              generation !== cursor.generation ||
              (event.type === 'status' &&
                (event.terminal.terminalId !== terminalId ||
                  event.terminal.target.sessionId !== sessionId))
            )
              throw new InvalidEventStream('terminal event identity does not match');
            if (event.type !== 'status') {
              if (event.sequence <= lastSequence) return;
              if (event.sequence !== lastSequence + 1) throw new Error('terminal output gap');
            }
            try {
              await handlers.onEvent(event);
            } catch {
              throw new InvalidEventStream('terminal rendering failed');
            }
            if (event.type !== 'status') lastSequence = event.sequence;
          },
          () => stopped,
        );
        attempt = 0;
      } catch (error) {
        if (stopped) return;
        if (error instanceof InvalidEventStream) return stop(error);
        failure = error;
      }
      if (stopped) return;
      const delay = RECONNECT_DELAYS_MS[attempt];
      if (delay === undefined)
        return stop(failure ?? new Error('terminal stream could not be resumed'));
      handlers.onError?.(failure ?? new Error('terminal stream disconnected'));
      if (stopped) return;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, delay);
        controller.signal.addEventListener('abort', finish, { once: true });
        if (stopped) finish();
      });
      if (!stopped) await connect(attempt + 1);
    };
    void connect(0);
    return () => stop();
  }
}

// ── Corral repository ────────────────────────────────────────────────────────

export class RestCorralRepository implements CorralRepository {
  private readonly http: Http;

  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }

  listProjects(): Promise<ProjectSummary[]> {
    return this.http.json('/projects');
  }

  createProject(input: { name: string; description?: string }): Promise<ProjectResult> {
    return this.projectWrite('/projects', 'POST', input) as Promise<ProjectResult>;
  }

  updateProject(projectId: string, change: ProjectChange): Promise<ProjectResult> {
    return this.projectWrite(
      `/projects/${encodeURIComponent(projectId)}`,
      'PATCH',
      change,
    ) as Promise<ProjectResult>;
  }

  listSessions(projectId: string): Promise<WorkSession[]> {
    return this.http.json(`/sessions?projectId=${encodeURIComponent(projectId)}`);
  }

  sessionInventory(): Promise<SessionLocation[]> {
    return this.http.json('/sessions?view=inventory');
  }
  navigationSessions(): Promise<SessionNavigation[]> {
    return this.http.json('/sessions?view=navigation');
  }
  listSessionTitles(projectId: string): Promise<SessionTitle[]> {
    return this.http.json(`/sessions?projectId=${encodeURIComponent(projectId)}&view=titles`);
  }

  githubCandidates(
    sessionId: string,
    query = '',
  ): Promise<{ items: { kind: 'issue' | 'pull_request'; number: number; title: string }[] }> {
    return this.http.json(
      `/sessions/${encodeURIComponent(sessionId)}/github-candidates?q=${encodeURIComponent(query)}`,
    );
  }
  regenerateTitle(
    sessionId: string,
    command: { operationId: string; expectedRevision: number },
  ): Promise<{ title: string; revision: number }> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/regenerate-title`, {
      method: 'POST',
      body: JSON.stringify(command),
    });
  }

  promptSuggestion(
    sessionId: string,
    source: { kind: 'run' | 'round'; id: string },
    signal?: AbortSignal,
  ): Promise<{ text: string | null }> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/prompt-suggestion`, {
      method: 'POST',
      body: JSON.stringify({ kind: source.kind, id: source.id }),
      signal,
    });
  }

  async getSession(sessionId: string): Promise<WorkSession | null> {
    const response = await this.http.request(`/sessions/${encodeURIComponent(sessionId)}`, {
      signal: this.http.receiptSignal(),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as WorkSession;
  }

  projectTasks(
    id: string,
  ): Promise<{ revision: number; tasks: import('@corral/contracts').DefinedProjectTask[] }> {
    return this.http.json(`/projects/${encodeURIComponent(id)}/tasks`);
  }
  defineProjectTask(
    id: string,
    input: import('@corral/contracts').DefineProjectTask,
  ): Promise<{ revision: number; task: import('@corral/contracts').DefinedProjectTask }> {
    return this.http.json(`/projects/${encodeURIComponent(id)}/tasks`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  projectCommand(
    projectId: string,
    command: import('@corral/contracts').ProjectLifecycleCommand,
  ): Promise<import('@corral/contracts').ProjectLifecycleEvent> {
    return this.http.json(`/projects/${encodeURIComponent(projectId)}/commands`, {
      method: 'POST',
      body: JSON.stringify(command),
    });
  }
  createSession(input: NewSession): Promise<SessionResult> {
    return this.projectWrite('/sessions', 'POST', input) as Promise<SessionResult>;
  }

  scanCliSessions(projectId: string): Promise<import('@corral/contracts').CliImportScan> {
    return this.http.json(`/projects/${encodeURIComponent(projectId)}/cli-sessions/scan`, {
      method: 'POST',
    });
  }

  importCliSession(projectId: string, candidateId: string): Promise<WorkSession> {
    return this.http.json(`/projects/${encodeURIComponent(projectId)}/cli-sessions/import`, {
      method: 'POST',
      body: JSON.stringify({ candidateId }),
    });
  }

  importedHistory(sessionId: string): Promise<import('@corral/contracts').ImportedCliHistory> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/imported-history`);
  }

  updateSession(sessionId: string, change: SessionChange): Promise<SessionResult> {
    return this.projectWrite(
      `/sessions/${encodeURIComponent(sessionId)}`,
      'PATCH',
      change,
    ) as Promise<SessionResult>;
  }

  deletionPreview(sessionId: string): Promise<SessionDeletionSummary> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/deletion`);
  }

  /** 204 removes it. A repeated confirmed delete is 404 and is already done. A conflict throws. */
  async deleteSession(sessionId: string, body: SessionDeletionRequest): Promise<void> {
    const response = await this.http.request(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      body: JSON.stringify(body),
    });
    if (response.status === 204 || response.status === 404) return;
    throw await apiError(response);
  }

  addSessionEntry(
    sessionId: string,
    entry: NewSessionEntry,
    signal?: AbortSignal,
  ): Promise<SessionResult> {
    return this.projectWrite(
      `/sessions/${encodeURIComponent(sessionId)}/entries`,
      'POST',
      entry,
      this.http.receiptSignal(signal),
    ) as Promise<SessionResult>;
  }

  updateSessionEntry(
    sessionId: string,
    entryId: string,
    change: SessionEntryChange,
  ): Promise<SessionResult> {
    return this.projectWrite(
      `/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}`,
      'PATCH',
      change,
      this.http.receiptSignal(),
    ) as Promise<SessionResult>;
  }

  /** Same body, errors mapped like project writes (sessions and projects share codes). */
  private async projectWrite(
    path: string,
    method: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<ProjectResult | SessionResult> {
    let response: Response;
    try {
      response = await this.http.request(path, { method, body: JSON.stringify(body), signal });
    } catch (error) {
      return {
        ok: false,
        error: 'storage_unavailable',
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (response.ok) return (await response.json()) as ProjectResult | SessionResult;
    const error = await apiError(response);
    const kind =
      response.status === 404
        ? 'not_found'
        : error.code === 'RUN_ALREADY_ACTIVE'
          ? 'run_active'
          : response.status === 409
            ? 'revision_conflict'
            : response.status === 400
              ? 'invalid'
              : 'storage_unavailable';
    return { ok: false, error: kind, message: error.message };
  }
}

// ── models ───────────────────────────────────────────────────────────

export interface LoginView {
  state: 'waiting' | 'exchanging' | 'failed';
  /** The provider's sign-in page; opening it is the person's own step. */
  authUrl: string | null;
  /** The code to enter on that page, for a device-code sign-in. */
  userCode: string | null;
  error: string | null;
}

/** The category of an endpoint's last `/models` fetch: the list was read, or why it was not. */
export type EndpointCheckKind =
  | 'connected'
  | 'authentication'
  | 'rateLimit'
  | 'server'
  | 'redirect'
  | 'unsupported'
  | 'connection';

/** POST /model-auth/:providerId/models/refresh: the fetch's result and the list in use after it. */
export interface EndpointModelsView {
  kind: EndpointCheckKind;
  status: number | null;
  fetchedAt: string;
  /** Models of the endpoint the server can use now. */
  modelCount: number;
}

export interface ProviderAuthView {
  providerId: string;
  quotaRevision?: string;
  name: string;
  signedIn: boolean;
  method: 'oauth' | 'api_key' | 'none' | null;
  /** Ways this provider can be signed in to here. */
  methods: { oauth: boolean; apiKey: boolean };
  /** host[:port] of an OpenAI-compatible endpoint; null for built-in providers. */
  endpoint: string | null;
  /** A key was entered for another address than the one the workspace names now. */
  endpointChanged: boolean;
  subscription: boolean;
  expiresAt: string | null;
  signInFailed: boolean;
  login: LoginView | null;
  /** Where the sign-in comes from: Corral's own, or the Codex CLI login read only. */
  source: 'corral' | 'codex-cli' | 'environment' | null;
  /** True only when borrowed login permissions are verified private; false includes unknown. */
  permissionsOk: boolean;
  /** Models this connection can use now; 0 when it is not connected. */
  modelCount: number;
  /** An endpoint's last `/models` fetch; null for built-in providers and before any fetch. */
  modelFetch: Omit<EndpointModelsView, 'modelCount'> | null;
}

/** GET /local-ai: the local AI bundle for the settings panel's install. */
export interface LocalAiView {
  release: string;
  /** Display name of the meeting analysis model the bundle installs. */
  models: { meeting: string };
  state:
    | 'unsupported'
    | 'missing'
    | 'stale'
    | 'installing'
    | 'idle'
    | 'starting'
    | 'ready'
    | 'error';
  downloadBytes: number | null;
  progress: { received: number; total: number } | null;
  error: string | null;
  device: { requested: 'cpu' | 'gpu' | 'auto'; actual: 'cpu' | 'gpu' | null };
}

export interface ModelProfileView {
  profileId: string;
  /** A named profile from the config, or a model of a connected provider. */
  source: 'profile' | 'connection';
  provider: string;
  providerName: string;
  modelId: string;
  modelName: string | null;
  releaseDate?: string;
  available: boolean;
  disabled?: boolean;
  reasoning: boolean | null;
  imageInput?: boolean | null;
  reasoningCapabilities?: ReasoningCapabilities;
  contextWindow: number | null;
  contextPolicy?: ProfileContextPolicy;
  maxOutputTokens: number | null;
  method: 'oauth' | 'api_key' | 'none' | null;
  keyConfigured: boolean;
  /** Whether a subscription sign-in may use this model; null when no list is known. */
  subscriptionSupported: boolean | null;
}

/** A provider and its models, without credentials or sign-in status. */
export interface CatalogProvider {
  providerId: string;
  name: string;
  /** An OpenAI-compatible endpoint from the workspace config. */
  endpoint: boolean;
  methods: { oauth: boolean; apiKey: boolean };
  /** `cost`: list prices in USD per million tokens, for estimates. */
  models: {
    id: string;
    name: string;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
    /** Endpoint models only: each limit and ability with where it came from. */
    limits?: {
      contextWindow: SourcedValue<number>;
      maxOutput: SourcedValue<number>;
      reasoning: SourcedValue<boolean>;
      imageInput: SourcedValue<boolean>;
    };
  }[];
}

/**
 * One value of an endpoint model and its source, highest first: the config, Corral's known
 * values for the address, the endpoint's `/models`, models.dev, the defaults.
 */
export interface SourcedValue<T> {
  value: T;
  source: 'config' | 'known' | 'response' | 'catalog' | 'default';
}

export interface ProfileConfig extends ProfileContextOverrides {
  id: string;
  provider: string;
  model: string;
  workerIsolation?: 'linux-bwrap';
}

export interface EndpointConfig {
  id: string;
  name: string;
  baseUrl: string;
  access: 'api_key' | 'none';
  cacheRetention?: 'none' | 'short' | 'long';
  sessionAffinity?: 'headers' | 'headers-and-body';
  models: {
    id: string;
    name?: string;
    contextWindow?: number;
    maxOutput?: number;
    reasoning?: boolean;
    imageInput?: boolean;
  }[];
}

/** `.corral-state/config.json`'s model keys, with the revision a save must start from. */
export interface ModelContextWindow {
  provider: string;
  model: string;
  contextWindow: number;
}

export interface DecisionProvider {
  provider: string;
  name: string;
  models?: { id: string; name: string }[];
  dedicated: boolean;
  shared: boolean;
  canMove: boolean;
}

export interface ModelConfig {
  newMeetingJudge?: MeetingJudge;
  decisionProviders?: DecisionProvider[];
  disabledModels?: { provider: string; model: string }[];
  effectiveProfiles?: Record<string, ProfileContextResolution>;
  modelProfiles: ProfileConfig[];
  modelProviders: EndpointConfig[];
  modelContextWindows?: ModelContextWindow[];
  /** No profiles are configured; the defaults are in use. */
  usingDefaults: boolean;
  revision: string;
}

/** Sign-in status and model profiles. Answers carry status and expiry only, never tokens. */
export class ModelsApi {
  private readonly http: Http;

  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  usageSummary(
    query: import('@corral/contracts').UsageQuery,
    signal?: AbortSignal,
  ): Promise<import('@corral/contracts').UsageSummary> {
    const search = new URLSearchParams({ period: query.period, offset: String(query.offset) });
    if (query.provider) search.set('provider', query.provider);
    if (query.projectId) search.set('projectId', query.projectId);
    return this.http.json('/usage-summary?' + search, { signal });
  }
  requests(
    query: { before?: number; limit?: number; runId?: string; sessionId?: string } = {},
    signal?: AbortSignal,
  ): Promise<import('@corral/contracts').ModelAttemptPage> {
    const search = new URLSearchParams(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]): [string, string] => [key, String(value)]),
    );
    return this.http.json(`/model-attempts?${search}`, { signal });
  }

  meetingJudges(): Promise<MeetingJudgeOption[]> {
    return this.http.json('/meeting-judges');
  }
  setDecisionKey(
    provider: string,
    change: { key: string; accountId?: string } | { move: true } | null,
  ): Promise<DecisionProvider[]> {
    return this.http.json(
      `/model-auth/${encodeURIComponent(provider)}/decision-key`,
      change === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify(change) },
    );
  }
  newMeetingJudge(): Promise<{ choice: MeetingJudge | null; revision: string }> {
    return this.http.json('/settings/meeting-judge');
  }
  setNewMeetingJudge(
    choice: MeetingJudge | null,
    expectedRevision: string,
  ): Promise<{ choice: MeetingJudge | null; revision: string }> {
    return this.http.json('/settings/meeting-judge', {
      method: 'PUT',
      body: JSON.stringify({ choice, expectedRevision }),
    });
  }
  localAi(): Promise<LocalAiView> {
    return this.http.json('/local-ai');
  }
  installLocalAi(): Promise<LocalAiView> {
    return this.http.json('/local-ai/install', { method: 'POST' });
  }
  cancelLocalAiInstall(): Promise<LocalAiView> {
    return this.http.json('/local-ai/install', { method: 'DELETE' });
  }
  /** Deletes the meeting bundle. */
  removeLocalAi(): Promise<LocalAiView> {
    return this.http.json('/local-ai', { method: 'DELETE' });
  }
  /** Saves the meeting engine's device and stops its helper until the next computation. */
  setLocalAiDevice(device: 'cpu' | 'gpu' | 'auto'): Promise<LocalAiView> {
    return this.http.json('/local-ai/device', {
      method: 'PUT',
      body: JSON.stringify({ device }),
    });
  }
  newConversationModel(): Promise<{ choice: ModelChoice | null; revision: string }> {
    return this.http.json('/settings/new-conversation-model');
  }
  setNewConversationModel(
    choice: ModelChoice | null,
    expectedRevision: string,
  ): Promise<{ choice: ModelChoice | null; revision: string }> {
    return this.http.json('/settings/new-conversation-model', {
      method: 'PUT',
      body: JSON.stringify({ choice, expectedRevision }),
    });
  }
  profiles(): Promise<ModelProfileView[]> {
    return this.http.json('/model-profiles');
  }

  auth(): Promise<ProviderAuthView[]> {
    return this.http.json('/model-auth');
  }

  providerQuota(providerId: string): Promise<import('@corral/contracts').ProviderQuotaSnapshot> {
    return this.http.json(`/models/providers/${encodeURIComponent(providerId)}/quota`, {
      method: 'POST',
    });
  }

  startLogin(providerId: string): Promise<LoginView> {
    return this.http.json(`/model-auth/${encodeURIComponent(providerId)}/login`, {
      method: 'POST',
    });
  }

  /** The browser's final redirect URL, when the automatic callback could not complete. */
  async submitRedirect(providerId: string, url: string): Promise<boolean> {
    const response = await this.http.request(
      `/model-auth/${encodeURIComponent(providerId)}/login/callback`,
      { method: 'POST', body: JSON.stringify({ url }) },
    );
    return response.ok;
  }

  cancelLogin(providerId: string): Promise<ProviderAuthView[]> {
    return this.http.json(`/model-auth/${encodeURIComponent(providerId)}/login`, {
      method: 'DELETE',
    });
  }

  catalog(): Promise<CatalogProvider[]> {
    return this.http.json('/model-catalog');
  }

  importPreview(
    source: import('./models-import.ts').ModelImportSource,
    path?: string,
  ): Promise<import('./models-import.ts').ModelImportPreview> {
    return this.http.json('/model-imports/preview', {
      method: 'POST',
      body: JSON.stringify({ source, ...(path ? { path } : {}) }),
    });
  }

  importCommit(
    change: import('./models-import.ts').ModelImportCommit,
  ): Promise<
    Pick<ModelConfig, 'revision' | 'modelProfiles' | 'modelProviders'> & { keyFailures: string[] }
  > {
    return this.http.json('/model-imports/commit', {
      method: 'POST',
      body: JSON.stringify(change),
    });
  }

  catalogMetadata(): Promise<import('./models-import.ts').ModelCatalogMetadata | null> {
    return this.http.json('/model-catalog/metadata');
  }

  refreshCatalogMetadata(): Promise<import('./models-import.ts').ModelCatalogMetadata | null> {
    return this.http.json('/model-catalog/metadata/refresh', { method: 'POST' });
  }

  config(): Promise<ModelConfig> {
    return this.http.json('/model-config');
  }
  previewConfig(
    change: Pick<ModelConfig, 'modelProfiles' | 'modelProviders' | 'revision'>,
    signal?: AbortSignal,
  ): Promise<{ revision: string; effectiveProfiles: Record<string, ProfileContextResolution> }> {
    return this.http.json('/model-config/preview', {
      method: 'POST',
      body: JSON.stringify(change),
      ...(signal ? { signal } : {}),
    });
  }

  /** Saves profiles and endpoints; refused with field-named errors, never values. */
  saveConfig(
    change: Pick<ModelConfig, 'modelProfiles' | 'modelProviders' | 'revision'>,
  ): Promise<ModelConfig> {
    return this.http.json('/model-config', { method: 'PUT', body: JSON.stringify(change) });
  }

  setModelContextWindow(change: {
    revision: string;
    provider: string;
    model: string;
    contextWindow: number | null;
  }): Promise<{ modelContextWindows: ModelContextWindow[]; revision: string }> {
    return this.http.json('/model-context-window', {
      method: 'PUT',
      body: JSON.stringify(change),
    });
  }

  setModelAvailability(change: {
    revision: string;
    provider: string;
    models: string[];
    enabled: boolean;
  }): Promise<{ disabledModels: { provider: string; model: string }[]; revision: string }> {
    return this.http.json('/model-availability', { method: 'PUT', body: JSON.stringify(change) });
  }

  /**
   * Fetches an endpoint's `/models` again from the saved address. The revision is the config the
   * person is looking at; a changed config answers REVISION_CONFLICT and sends nothing.
   */
  refreshEndpointModels(providerId: string, revision: string): Promise<EndpointModelsView> {
    return this.http.json(`/model-auth/${encodeURIComponent(providerId)}/models/refresh`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
  }

  /** Stores an API key on the server; the answer never contains it. */
  setApiKey(providerId: string, key: string, revision?: string): Promise<ProviderAuthView[]> {
    return this.http.json(`/model-auth/${encodeURIComponent(providerId)}/api-key`, {
      method: 'PUT',
      body: JSON.stringify({ key, ...(revision ? { revision } : {}) }),
    });
  }

  logout(providerId: string): Promise<ProviderAuthView[]> {
    return this.http.json(`/model-auth/${encodeURIComponent(providerId)}`, { method: 'DELETE' });
  }
}

// ── work folders and file changes ──────────────────────────────────

export type { AgentHarnessPreview, HarnessPreview } from '@corral/contracts';

export interface McpProbeResult {
  executionTrust?: import('@corral/contracts').RegisteredExecutionRecord;
  operationId: string;
  configRevision: number;
  fingerprint: string;
  observedAt: string;
  tools: { name: string; title: string; description: string; schemaHash: string }[];
}

export class HarnessApi {
  registerPackageMcp(
    hash: string,
    contributionId: string,
    projectId: string,
    expectedRevision: number,
    operationId: string,
  ): Promise<import('@corral/contracts').ProjectToolConfigRevision> {
    return this.http.json(`/harness/packages/${encodeURIComponent(hash)}/mcp`, {
      method: 'POST',
      body: JSON.stringify({ contributionId, projectId, expectedRevision, operationId }),
    });
  }
  packages(): Promise<import('@corral/contracts').PackageView[]> {
    return this.http.json('/harness/packages');
  }
  reviewPackage(
    kind: 'local' | 'package',
    source: string,
    previousHash?: string,
  ): Promise<import('@corral/contracts').PackageReview> {
    return this.http.json('/harness/packages/review', {
      method: 'POST',
      body: JSON.stringify({ kind, source, ...(previousHash ? { previousHash } : {}) }),
    });
  }
  managePackage(
    hash: string,
    expectedRevision: number,
    status: 'enabled' | 'disabled' | 'removed',
    operationId: string,
  ): Promise<import('@corral/contracts').PackageView> {
    return this.http.json(`/harness/packages/${encodeURIComponent(hash)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedRevision, status, operationId }),
    });
  }
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  mcpAuthStatus(
    projectId: string,
    serverId: string,
  ): Promise<{
    state: 'ready' | 'missing' | 'not_required';
    kind: 'none' | 'bearer' | 'oauth';
    expiresAt?: number;
  }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/auth`,
    );
  }
  saveMcpBearer(
    projectId: string,
    serverId: string,
    fingerprint: string,
    token: string,
  ): ReturnType<HarnessApi['mcpAuthStatus']> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/auth`,
      { method: 'POST', body: JSON.stringify({ action: 'bearer', fingerprint, token }) },
    );
  }
  signInMcp(
    projectId: string,
    serverId: string,
    fingerprint: string,
  ): Promise<{ loginId: string; url: string }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/auth`,
      { method: 'POST', body: JSON.stringify({ action: 'sign_in', fingerprint }) },
    );
  }
  signOutMcp(
    projectId: string,
    serverId: string,
    fingerprint: string,
    configRevision?: number,
  ): ReturnType<HarnessApi['mcpAuthStatus']> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/auth`,
      { method: 'POST', body: JSON.stringify({ action: 'sign_out', fingerprint, configRevision }) },
    );
  }
  mcpLoginStatus(
    loginId: string,
  ): Promise<{ state: 'pending' | 'ready' | 'failed' | 'cancelled' }> {
    return this.http.json(`/harness/mcp-logins/${encodeURIComponent(loginId)}`);
  }
  cancelMcpLogin(loginId: string): Promise<{ ok: boolean }> {
    return this.http.json(`/harness/mcp-logins/${encodeURIComponent(loginId)}`, {
      method: 'DELETE',
    });
  }
  inspectMcpServer(
    projectId: string,
    serverId: string,
    options: { revision?: number; sessionId?: string } = {},
  ): Promise<{
    server: RegisteredMcpServer;
    configRevision: number;
    fingerprint: string;
    trustedAt: string | null;
  }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/launch?${new URLSearchParams(
        Object.entries(options)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]): [string, string] => [key, String(value)]),
      )}`,
    );
  }
  trustMcpServer(
    projectId: string,
    serverId: string,
    fingerprint: string,
    trusted: boolean,
    sessionId?: string,
  ): Promise<{ fingerprint: string; trustedAt: string | null }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/trust`,
      { method: 'PUT', body: JSON.stringify({ fingerprint, trusted, sessionId }) },
    );
  }
  resources(): Promise<HarnessResourceView[]> {
    return this.http.json('/harness/resources');
  }
  resource(hash: string): Promise<HarnessResourceView> {
    return this.http.json(`/harness/resources/${encodeURIComponent(hash)}`);
  }
  entries(): Promise<HarnessEntryView[]> {
    return this.http.json('/harness/entries');
  }
  previewMcpAdd(
    projectId: string,
    request: import('@corral/contracts').ProjectMcpAddPreviewRequest,
  ): Promise<import('@corral/contracts').ProjectMcpAddPreview> {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/mcp-add/preview`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }
  addProjectMcp(
    projectId: string,
    request: import('@corral/contracts').ProjectMcpAddRequest,
  ): Promise<import('@corral/contracts').ProjectMcpAddReceipt> {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/mcp-add`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }
  saveMcp(
    projectId: string,
    expectedRevision: number,
    operationId: string,
    draft: McpServerDraft,
    serverId?: string,
    expectedHash?: string,
  ): Promise<ProjectToolConfigRevision> {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/mcp`, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision, operationId, draft, serverId, expectedHash }),
    });
  }
  removeMcp(
    projectId: string,
    serverId: string,
    expectedRevision: number,
    operationId: string,
    restoreRevision?: number,
  ): Promise<ProjectToolConfigRevision> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/remove`,
      { method: 'POST', body: JSON.stringify({ expectedRevision, operationId, restoreRevision }) },
    );
  }
  mcpHistory(projectId: string): Promise<
    {
      server: RegisteredMcpServer;
      configRevision: number;
      canRestore: boolean;
      fingerprint: string | null;
    }[]
  > {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/mcp-history`);
  }
  mcpAddReceipts(
    projectId: string,
    serverId: string,
  ): Promise<{ receipts: import('@corral/contracts').ProjectMcpAddReceipt[] }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/add-receipts`,
    );
  }
  mcpUsages(
    projectId: string,
    serverId: string,
  ): Promise<
    {
      id: string;
      binding: HarnessBindingRef;
      scope: 'personal' | 'project' | 'role';
      name: string;
    }[]
  > {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/usages`,
    );
  }
  probeMcp(
    projectId: string,
    serverId: string,
    input: { operationId: string; configRevision: number; fingerprint: string; sessionId?: string },
  ): Promise<McpProbeResult> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/mcp-servers/${encodeURIComponent(serverId)}/probe`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }
  cancelMcpProbe(operationId: string): Promise<{ ok: boolean }> {
    return this.http.json(`/harness/mcp-probes/${encodeURIComponent(operationId)}`, {
      method: 'DELETE',
    });
  }
  skillPreview(candidate: SkillKey, baseline?: SkillKey): Promise<SkillUpdatePreview> {
    return this.http.json('/harness/skill-quality/preview', {
      method: 'POST',
      body: JSON.stringify({ candidate, baseline }),
    });
  }
  skillAdoptions(candidate: SkillKey): Promise<SkillAdoption[]> {
    return this.http.json('/harness/skill-quality/adoptions', {
      method: 'POST',
      body: JSON.stringify(candidate),
    });
  }
  skillFile(
    candidate: SkillKey,
    baseline: SkillKey | undefined,
    path: string,
  ): Promise<SkillFileComparison> {
    return this.http.json('/harness/skill-quality/file', {
      method: 'POST',
      body: JSON.stringify({ candidate, baseline, path }),
    });
  }
  skillEvaluations(candidate: SkillKey): Promise<SkillEvaluationView[]> {
    return this.http.json('/harness/skill-quality/history', {
      method: 'POST',
      body: JSON.stringify(candidate),
    });
  }
  evaluateSkill(request: SkillEvaluationRequest): Promise<SkillEvaluationView> {
    return this.http.json('/harness/skill-quality/evaluations', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }
  skillEvaluation(id: string): Promise<SkillEvaluationView> {
    return this.http.json(`/harness/skill-quality/evaluations/${encodeURIComponent(id)}`);
  }
  cancelSkillEvaluation(id: string): Promise<SkillEvaluationView> {
    return this.http.json(`/harness/skill-quality/evaluations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  adoptSkill(request: SkillAdoptRequest): Promise<SkillAdoption> {
    return this.http.json('/harness/skill-quality/adopt', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }
  rollbackSkill(request: SkillRollbackRequest): Promise<HarnessDefault> {
    return this.http.json('/harness/skill-quality/rollback', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }
  readEntry(key: HarnessEntryKey): Promise<{ content: string; hook: ManagedHook | null }> {
    return this.http.json('/harness/entries/read', { method: 'POST', body: JSON.stringify(key) });
  }
  reviewDocument(draft: HarnessDocumentDraft): ReturnType<HarnessApi['review']> {
    return this.http.json('/harness/documents/review', {
      method: 'POST',
      body: JSON.stringify(draft),
    });
  }
  cancelReview(reviewId: string): Promise<{ ok: boolean }> {
    return this.http.json(`/harness/reviews/${encodeURIComponent(reviewId)}`, { method: 'DELETE' });
  }
  archiveEntry(
    key: HarnessEntryKey,
    expectedRevision: number,
    archived: boolean,
    operationId: string,
  ): Promise<HarnessManagementState> {
    return this.http.json('/harness/entries/archive', {
      method: 'PUT',
      body: JSON.stringify({ key, expectedRevision, archived, operationId }),
    });
  }
  profileManagement(): Promise<HarnessProfileView[]> {
    return this.http.json('/harness/profile-management');
  }
  archiveProfile(
    profileId: string,
    expectedRevision: number,
    archived: boolean,
    operationId: string,
  ): Promise<HarnessManagementState> {
    return this.http.json(`/harness/profile-management/${encodeURIComponent(profileId)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedRevision, archived, operationId }),
    });
  }
  publish(
    input: HarnessPublish,
  ): Promise<{ profile: HarnessProfileRevision; target: HarnessDefault | null }> {
    return this.http.json('/harness/publish', { method: 'POST', body: JSON.stringify(input) });
  }
  projectTools(projectId: string): Promise<ProjectToolConfigRevision | null> {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/tools`);
  }
  saveProjectTools(
    projectId: string,
    expectedRevision: number,
    config: ProjectToolConfig,
  ): Promise<ProjectToolConfigRevision> {
    return this.http.json(`/harness/projects/${encodeURIComponent(projectId)}/tools`, {
      method: 'PUT',
      body: JSON.stringify({ expectedRevision, config }),
    });
  }
  inspectProjectTool(
    projectId: string,
    kind: 'check' | 'lsp',
    commandId: string,
  ): Promise<{
    command: RegisteredCheck;
    configRevision: number;
    fingerprint: string;
    trustedAt: string | null;
  }> {
    return this.http.json(
      `/harness/projects/${encodeURIComponent(projectId)}/${kind === 'check' ? 'checks' : 'lsp-servers'}/${encodeURIComponent(commandId)}/launch`,
    );
  }
  profiles(): Promise<HarnessProfileRevision[]> {
    return this.http.json('/harness/profiles');
  }
  profile(binding: HarnessBindingRef): Promise<HarnessProfileRevision> {
    return this.http.json(
      `/harness/profiles/${encodeURIComponent(binding.profileId)}/${binding.revision}`,
    );
  }
  review(
    kind: 'local' | 'package' | 'pi-home' | 'builtin',
    source: string,
  ): Promise<{ reviewId: string; resource: HarnessResource }> {
    return this.http.json('/harness/reviews', {
      method: 'POST',
      body: JSON.stringify(kind === 'pi-home' ? { kind } : { kind, source }),
    });
  }
  install(reviewId: string): Promise<HarnessResourceView> {
    return this.http.json('/harness/resources', {
      method: 'POST',
      body: JSON.stringify({ reviewId }),
    });
  }
  trust(hash: string, trusted: boolean): Promise<HarnessResourceView> {
    return this.http.json(`/harness/resources/${encodeURIComponent(hash)}/trust`, {
      method: 'PUT',
      body: JSON.stringify({ trusted }),
    });
  }
  save(
    profileId: string,
    expectedRevision: number,
    profile: HarnessProfile,
  ): Promise<HarnessProfileRevision> {
    return this.http.json(`/harness/profiles/${encodeURIComponent(profileId)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedRevision, profile }),
    });
  }
  preview(
    binding: HarnessBindingRef,
    projectId: string,
    runOverride?: HarnessBindingRef,
  ): Promise<HarnessPreview>;
  preview(
    agent: HarnessPreviewInput,
    projectId: string,
    runOverride?: HarnessBindingRef,
  ): Promise<AgentHarnessPreview>;
  preview(
    input: HarnessBindingRef | HarnessPreviewInput,
    projectId: string,
    runOverride?: HarnessBindingRef,
  ): Promise<AgentHarnessPreview> {
    const selection =
      'profileId' in input
        ? { binding: input }
        : {
            purpose: input.purpose,
            target: input.target,
            binding: input.harness,
            skills: input.skills,
            mcpTools: input.mcpTools,
          };
    return this.http.json('/harness/preview', {
      method: 'POST',
      body: JSON.stringify({ ...selection, projectId, runOverride }),
    });
  }
  default(scope: HarnessDefault['scope'], scopeId: string): Promise<HarnessDefault> {
    return this.http.json(`/harness/defaults/${scope}/${encodeURIComponent(scopeId)}`);
  }
  setDefault(current: HarnessDefault, binding: HarnessBindingRef | null): Promise<HarnessDefault> {
    return this.http.json(
      `/harness/defaults/${current.scope}/${encodeURIComponent(current.scopeId)}`,
      { method: 'PUT', body: JSON.stringify({ expectedRevision: current.revision, binding }) },
    );
  }
}

export type VerifyCommand = RegisteredCheck;

export interface WorkspaceBindingView {
  bindingId: string;
  projectId: string;
  path: string;
  isGit: boolean;
  verifyCommands: VerifyCommand[];
  checksRevision: number;
  setupCommand: string | null;
  setupRevision: number;
  lastSetupMs: number | null;
  status: { branch: string | null; head: string | null; changed: number } | null;
  missing: boolean;
}

export interface ParentMerge {
  parentSessionId: string;
  branch: string | null;
  commits: number | null;
  parentPaddock: boolean;
}

export interface WorktreeView {
  sessionId: string;
  bindingId: string;
  copyGeneration: number;
  baseCommit: string;
  createdAt: string;
  removedAt: string | null;
  reviewed: boolean;
  missing: boolean;
  setup: PaddockSetup | null;
}

export interface PaddockSetup {
  operationId: string;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'uncertain';
  reason:
    | 'command_failed'
    | 'command_timeout'
    | 'launch_failed'
    | 'stopped'
    | 'interrupted'
    | 'interrupted_unconfirmed'
    | null;
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
}
export interface PaddockSetupDetail extends PaddockSetup {
  target: WorkspaceTarget;
  output: { text: string; truncated: boolean };
}

export interface SessionDeletionSummary {
  sessionId: string;
  revision: number;
  title: string;
  meeting: boolean;
  archived: boolean;
  runs: number;
  messages: number;
  unfinishedRunIds: string[];
  generatedMedia: number;
  inputImages: number;
  handoffs: {
    commandId: string;
    direction: 'outgoing' | 'incoming';
    otherSessionId: string;
    otherTitle: string;
    otherDeleted: boolean;
  }[];
  checkpoints: number;
  /** Restore points of the linked source folder that go with the session. */
  sourceCheckpoints: number;
  /** Applies still in the source folder that Corral could revert until the session is gone. */
  revertibleIntegrations: number;
  reviewDecisions: number;
  reviewComments: number;
  verifications: number;
  copyGeneration: number | null;
  /** The working-copy removal summary when a copy is still live; browser drafts are absent. */
  workingCopy: CopyRemovalPlan | null;
}

export interface SessionDeletionRequest {
  expectedRevision: number;
  copyGeneration?: number;
  lossConfirmation?: string;
}

export interface CopyRemovalPlan {
  lossConfirmation?: string | null;
  sessionId: string;
  bindingId: string;
  copyGeneration: number;
  missing: boolean;
  branch?: string | null;
  /** Changes in the copy's own Git state; null when they could not be read. */
  git: { staged: number; unstaged: number; untracked: number; unmerged: number } | null;
  owners: {
    kind: 'run' | 'user';
    id: string;
    state: 'active' | 'uncertain';
    writer: boolean;
    operation?: string;
  }[];
  draftComments: number;
  uncertainWrites: number;
  openRuns: string[];
}

export type ChangeScopeQuery =
  | { kind: 'session' }
  | { kind: 'review' }
  | { kind: 'run'; runId: string }
  | { kind: 'call'; runId: string; toolCallId: string }
  | { kind: 'runs'; runId: string; otherRunId: string }
  | { kind: 'commit'; commit: string }
  | { kind: 'branch'; baseRef: string };

export interface FileChangeView {
  commandWindow?: true;
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'type_changed';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /** `mixed`: Corral changed the file and something else changed it afterwards. */
  provenance: 'managed_agent' | 'mixed' | 'external_observed' | 'pulled_in' | 'unknown';
  beforeBlob: string | null;
  afterBlob: string | null;
  runs?: string[];
  outsideRuns?: boolean;
}

export interface ChangeSetView {
  callEvidence?: CallChangeEvidence;
  from: string | null;
  to: string | null;
  unavailable: string | null;
  files: FileChangeView[];
  hashOnly?: { path: string; beforeHash: string | null; afterHash: string | null }[];
  runs?: string[];
  reviewComparison?: {
    copyGeneration: number;
    origin: {
      headSha: string;
      baseRefName: string;
      baseSha: string;
      mergeBase: string;
    };
  };
}

export type FileSideView =
  | { kind: 'absent' }
  | { kind: 'text'; text: string }
  | { kind: 'binary'; bytes: number }
  | { kind: 'too_large'; bytes: number };

export interface PathSearchView {
  items: { path: string; kind: 'file' | 'folder' }[];
  truncated: boolean;
}

export interface FileListView {
  files: { path: string; bytes: number }[];
  truncated: boolean;
}

export type {
  SnapshotVerifications,
  SnapshotVerificationView,
  StartSnapshotVerification,
} from '@corral/contracts';

export interface VerificationResultView {
  executionTrust?: import('@corral/contracts').RegisteredExecutionRecord;
  verificationId: string;
  commandId: string;
  name: string;
  argv: string[];
  tree: string;
  state: 'running' | 'passed' | 'failed' | 'error';
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number | null;
  output: string;
  startedAt: string;
  endedAt: string | null;
  stale: boolean;
  /** This check's registered command changed since it ran; absent from older servers. */
  configChanged?: boolean;
  report?: VerificationReport | null;
}

export type BriefReportView = Pick<
  VerificationResultView,
  'verificationId' | 'durationMs' | 'output'
> & {
  report?: Pick<VerificationReport, 'sourceHead'> | null;
};

export type BriefScenarioView = Pick<
  import('@corral/contracts').VisualScenarioConfig,
  'scenarioId' | 'revision' | 'name'
>;

export interface BriefLine {
  line: number;
  text: string;
}

export interface BriefExcerpt {
  path: string;
  before: BriefLine[];
  after: BriefLine[];
  partial: boolean;
}

type ScreenState = NonNullable<
  import('@corral/contracts').ProofBriefAutoCapture['missedScreens']
>[number];

export type BriefScreenGap = Pick<ScreenState, 'reason' | 'viewports' | 'previousOnly'> & {
  state: 'pending' | 'approval' | 'missed' | 'identical' | 'not_captured';
  reached?: { captureId: string; width: number; height: number };
};

export type BriefValueRow = {
  label: string;
  before?: string;
  after?: string;
  source?: BriefLine & { path: string; side: 'base' | 'head' };
};

export type BriefPart = Pick<
  import('@corral/contracts').BriefPlanBlock,
  'id' | 'caption' | 'emphasis'
> &
  (
    | {
        kind: 'screen';
        view: 'change' | 'compare' | 'before' | 'after';
        screen: Pick<ScreenState, 'route' | 'actions' | 'ready' | 'focus'>;
        pairs: import('@corral/contracts').VisualCapturePair[];
        gap?: BriefScreenGap;
        fallback?: BriefPart;
      }
    | { kind: 'values'; rows: BriefValueRow[] }
    | { kind: 'code'; path: string; excerpt: BriefExcerpt | null }
    | { kind: 'diagram'; block: import('@corral/contracts').DiagramDiffBlock }
    | { kind: 'text'; text: string }
  );

export function hasBriefEvidence(part: BriefPart): boolean {
  switch (part.kind) {
    case 'screen':
      return part.fallback ? hasBriefEvidence(part.fallback) : part.pairs.length > 0;
    case 'values':
      return part.rows.some(({ source }) => !!source);
    case 'code':
      return !!part.excerpt;
    case 'diagram':
      return part.block.fileBindings.length > 0;
    case 'text':
      return false;
  }
}

export interface BriefComposition {
  title: string;
  summary?: string;
  sections: {
    title?: string;
    text?: string;
    columns: number;
    cells: { column: [number, number]; row: [number, number]; part: BriefPart }[];
  }[];
}

export interface BriefChapter {
  runId: string;
  number: number;
  title: string;
  files: { total: number; later: number; gone: number };
  part?: BriefPart;
  sources?: BriefPresentation['sources'];
}

export interface BriefPresentation {
  composition?: BriefComposition;
  chapters?: BriefChapter[];
  uncovered?: { paths: string[]; count: number };
  excerpts: BriefExcerpt[];
  explanation?: string;
  sources: (BriefLine & { path: string; side: 'base' | 'head' })[];
  provisional: boolean;
  combined?: true;
  recentEdits?: { runId: string; number: number }[];
  ownerUnconfirmed?: true;
  run?: { runId: string; status: import('@corral/contracts').RunStatus; matches: boolean };
}

export interface ProofBriefDetails {
  target?: WorkspaceTarget;
  worktree?: WorktreeView;
  presentation?: BriefPresentation;
  captureCandidateAvailable?: boolean;
  workingHead: string | null;
  reports: BriefReportView[];
  scenarios: BriefScenarioView[];
  files?: FileChangeView[];
}

export interface FileOperationView {
  id: string;
  run_id: string;
  tool_call_id?: string | null;
  /** The execution whose broker call wrote it; absent from older servers. */
  execution_id?: string;
  kind: string;
  path: string;
  to_path: string | null;
  state: 'planned' | 'applied' | 'failed' | 'uncertain';
  detail: string | null;
  created_at: string;
}

export interface WorktreeCommandView {
  id: string;
  run_id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'uncertain';
  cwd: string;
  shellId: string;
  mode?: 'foreground' | 'service';
  command: string | null;
  created_at: string;
  updated_at: string;
}

export type PermissionSettingScope =
  | { kind: 'personal' }
  | { kind: 'project'; projectId: string }
  | { kind: 'conversation'; sessionId: string; target?: 'worktree' };
export type PermissionSettingView<S extends PermissionSettingScope> = S extends {
  kind: 'conversation';
}
  ? SessionPermissionSetting
  : S extends { kind: 'project' }
    ? ProjectPermissionSetting
    : PersonalPermissionSetting;
export class PermissionSettingsApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  grants(sessionId: string): Promise<{ grants: import('@corral/contracts').ConversationGrant[] }> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/permission-grants`);
  }
  async revokeGrant(sessionId: string, originRunId: string, approvalId: string): Promise<void> {
    const response = await this.http.request(
      `/sessions/${encodeURIComponent(sessionId)}/permission-grants/${encodeURIComponent(originRunId)}/${encodeURIComponent(approvalId)}`,
      { method: 'DELETE' },
    );
    if (!response.ok) throw await apiError(response);
  }
  forScope<S extends PermissionSettingScope>(scope: S) {
    const path =
      scope.kind === 'personal'
        ? '/settings/permission-mode'
        : scope.kind === 'project'
          ? `/projects/${encodeURIComponent(scope.projectId)}/permission-mode`
          : `/sessions/${encodeURIComponent(scope.sessionId)}/permission-mode${scope.target ? '?target=worktree' : ''}`;
    const schema =
      scope.kind === 'conversation'
        ? SessionPermissionSetting
        : scope.kind === 'project'
          ? ProjectPermissionSetting
          : PersonalPermissionSetting;
    const request = async (init?: RequestInit) =>
      schema.parse(await this.http.json(path, init)) as PermissionSettingView<S>;
    return {
      path,
      read: () => request(),
      save: (input: import('@corral/contracts').SetPermissionMode) =>
        request({ method: 'POST', body: JSON.stringify(input) }),
    };
  }
}

export type ResumeInterruptedRequest = import('@corral/contracts').ResumeInterruptedWork &
  (
    | Pick<import('@corral/contracts').ResumeRuntimeRequest, 'checkpointId' | 'manifestHash'>
    | { checkpointId?: never; manifestHash?: never }
  );
export class RunRecoveryApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  async read(runId: string) {
    return RecoveryResponse.parse(
      await this.http.json(`/runs/${encodeURIComponent(runId)}/recovery`),
    );
  }
  async settings() {
    return RecoverySettings.parse(await this.http.json('/settings/recovery'));
  }
  async save(expectedRevision: number, autoResumeInterruptedRuns: boolean) {
    return RecoverySettings.parse(
      await this.http.json('/settings/recovery', {
        method: 'PUT',
        body: JSON.stringify({ expectedRevision, autoResumeInterruptedRuns }),
      }),
    );
  }
  resume(sourceRunId: string, command: ResumeInterruptedRequest): Promise<StartRunResult> {
    return this.http.json(`/runs/${encodeURIComponent(sourceRunId)}/resume-runtime`, {
      method: 'POST',
      body: JSON.stringify(command),
    });
  }
}

export class SchedulesApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  private path(scheduleId: string) {
    return '/schedules/' + encodeURIComponent(scheduleId);
  }
  list(): Promise<{ schedules: import('@corral/contracts').Schedule[] }> {
    return this.http.json('/schedules');
  }
  create(
    draft: import('@corral/contracts').CreateScheduleRequest,
  ): Promise<import('@corral/contracts').Schedule> {
    return this.http.json('/schedules', {
      method: 'POST',
      body: JSON.stringify(draft),
      signal: this.http.receiptSignal(),
    });
  }
  update(
    scheduleId: string,
    expectedRevision: number,
    draft: import('@corral/contracts').ScheduleDraft,
  ): Promise<import('@corral/contracts').Schedule> {
    return this.http.json(this.path(scheduleId), {
      method: 'PUT',
      body: JSON.stringify({ expectedRevision, draft }),
    });
  }
  setEnabled(
    scheduleId: string,
    expectedRevision: number,
    enabled: boolean,
  ): Promise<import('@corral/contracts').Schedule> {
    return this.http.json(this.path(scheduleId) + (enabled ? '/resume' : '/pause'), {
      method: 'POST',
      body: JSON.stringify({ expectedRevision }),
    });
  }
  async remove(scheduleId: string, expectedRevision: number): Promise<void> {
    const response = await this.http.request(this.path(scheduleId), {
      method: 'DELETE',
      body: JSON.stringify({ expectedRevision }),
    });
    if (!response.ok) throw await apiError(response);
  }
  runNow(
    scheduleId: string,
    command: { commandId: string; expectedRevision: number },
  ): Promise<import('@corral/contracts').ScheduledOccurrence> {
    return this.http.json(this.path(scheduleId) + '/run', {
      method: 'POST',
      body: JSON.stringify(command),
      signal: this.http.receiptSignal(),
    });
  }
  occurrences(
    scheduleId: string,
    page: { limit?: number; before?: string } = {},
  ): Promise<{
    occurrences: import('@corral/contracts').ScheduledOccurrence[];
    nextCursor: string | null;
  }> {
    const query = new URLSearchParams();
    if (page.limit !== undefined) query.set('limit', String(page.limit));
    if (page.before !== undefined) query.set('before', page.before);
    return this.http.json(this.path(scheduleId) + '/occurrences' + (query.size ? '?' + query : ''));
  }
}

export class WorktreeCleanupApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  settings(): Promise<import('@corral/contracts').WorktreeCleanupSettings> {
    return this.http.json('/settings/worktree-cleanup');
  }
  save(
    input: import('@corral/contracts').WorktreeCleanupSettings,
  ): Promise<import('@corral/contracts').WorktreeCleanupSettings> {
    return this.http.json('/settings/worktree-cleanup', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }
  remove(
    projectId: string,
    sessionId: string,
    input: import('@corral/contracts').ReclaimWorktree,
  ): Promise<import('@corral/contracts').WorktreeCleanupReceipt> {
    return this.http.json(
      '/projects/' +
        encodeURIComponent(projectId) +
        '/worktree-candidates/' +
        encodeURIComponent(sessionId) +
        '/remove',
      { method: 'POST', body: JSON.stringify(input) },
    );
  }
  receipts(
    projectId: string,
    sessionId?: string,
  ): Promise<import('@corral/contracts').WorktreeCleanupReceipt[]> {
    const path = '/projects/' + encodeURIComponent(projectId) + '/worktree-cleanup/receipts';
    return this.http.json(
      sessionId === undefined ? path : path + '?' + new URLSearchParams({ sessionId }),
    );
  }
}

export interface ProjectCloneOperation {
  id: string;
  commandId: string;
  destination: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  progress: string;
  error?: import('@corral/contracts').GitCloneFailure;
  cleanupConfirmed: boolean;
  partialDirectory: boolean;
}
export class ProjectClonesApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  list(): Promise<{ operations: ProjectCloneOperation[] }> {
    return this.http.json('/project-clones');
  }
  start(input: {
    commandId: string;
    source: string;
    destination: string;
  }): Promise<{ operation: ProjectCloneOperation }> {
    return this.http.json('/project-clones', { method: 'POST', body: JSON.stringify(input) });
  }
  cancel(operationId: string): Promise<{ operation: ProjectCloneOperation }> {
    return this.http.json(`/project-clones/${encodeURIComponent(operationId)}/cancel`, {
      method: 'POST',
      body: '{}',
    });
  }
  removePartial(operationId: string): Promise<{ operation: ProjectCloneOperation }> {
    return this.http.json(`/project-clones/${encodeURIComponent(operationId)}/remove-partial`, {
      method: 'POST',
      body: '{}',
    });
  }
}

export class ProjectAutomationApi {
  private readonly http: Http;
  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  private send<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return this.http.json(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  githubWork(
    input: import('@corral/contracts').GitHubWorkQuery,
  ): Promise<import('@corral/contracts').GitHubWorkList> {
    const query = new URLSearchParams({ kind: input.kind, state: input.state });
    if (input.repository) query.set('repository', input.repository);
    if (input.after) query.set('after', input.after);
    return this.send('/github/work?' + query);
  }
  githubItem(
    projectId: string,
    input: import('@corral/contracts').GitHubDetailQuery,
  ): Promise<import('@corral/contracts').GitHubWorkDetail> {
    const query = new URLSearchParams({
      kind: input.kind,
      repository: input.repository,
      number: String(input.number),
    });
    if (input.expectedViewer) query.set('expectedViewer', input.expectedViewer);
    return this.send('/projects/' + encodeURIComponent(projectId) + '/github-item?' + query);
  }
  listProjectPullRequests(
    projectId: string,
    filter: ProjectPullRequestFilter,
  ): Promise<ProjectPullRequestList> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pull-requests?filter=${filter}`);
  }
  createPrReviewSession(
    projectId: string,
    input: import('@corral/contracts').CreatePrReviewSessionRequest,
  ): Promise<import('@corral/core').CreatePrReviewSessionResponse> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/pr-review-sessions`,
      'POST',
      input,
    );
  }
  refreshPrReviewSession(
    sessionId: string,
    input: import('@corral/contracts').RefreshPrReviewSessionRequest,
  ): Promise<{ session: import('@corral/core').StoredWorkSession; copyGeneration: number }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/pr-review/refresh`, 'POST', input);
  }
  reviewSharedConfig(sessionId: string): Promise<import('@corral/contracts').SharedConfigStatus> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/shared-config`);
  }
  registeredExecutions(runId: string): Promise<{
    executions: NonNullable<import('@corral/contracts').SharedConfigStatus['executions']>;
  }> {
    return this.send(`/runs/${encodeURIComponent(runId)}/registered-executions`);
  }
  previewSharedRegistration(
    projectId: string,
    candidate: import('@corral/contracts').SharedRegistrationPreview,
  ): Promise<import('@corral/contracts').SharedConfigStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/shared-config`, 'POST', candidate);
  }
  revokeReviewSharedConfig(
    sessionId: string,
  ): Promise<import('@corral/contracts').SharedConfigStatus> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/shared-config/revoke`, 'POST', {});
  }
  trustReviewSharedConfig(
    sessionId: string,
    expectedHash: string,
  ): Promise<import('@corral/contracts').SharedConfigStatus> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/shared-config/trust`, 'POST', {
      expectedHash,
    });
  }
  prImages(
    projectId: string,
  ): Promise<{ config: PullRequestImagesConfig; originRepository: string | null }> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pr-images`);
  }
  savePrImages(
    projectId: string,
    config: PullRequestImagesConfig,
  ): Promise<{ config: PullRequestImagesConfig; inspection: PullRequestImagesInspection }> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pr-images`, 'PUT', config);
  }
  checkPrImages(
    projectId: string,
  ): Promise<{ config: PullRequestImagesConfig; inspection: PullRequestImagesInspection }> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pr-images/check`, 'POST', {});
  }
  prBody(projectId: string): Promise<PrBodySettingsView> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pr-body`);
  }
  savePrBody(projectId: string, settings: PrBodySettings): Promise<PrBodySettingsView> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/pr-body`, 'PUT', settings);
  }
  projectInstructions(projectId: string): Promise<ProjectInstructionsStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/instructions`);
  }
  previewProjectInstructions(
    projectId: string,
    source: ProjectInstructionSource,
  ): Promise<ProjectInstructionsPreview> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/instructions/preview`, 'POST', {
      source,
    });
  }
  trustProjectInstructions(
    projectId: string,
    source: ProjectInstructionSource,
    expectedHash: string,
  ): Promise<ProjectInstructionsStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/instructions/trust`, 'POST', {
      source,
      expectedHash,
    });
  }
  revokeProjectInstructions(
    projectId: string,
    revision: string,
  ): Promise<ProjectInstructionsStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/instructions/revoke`, 'POST', {
      revision,
    });
  }
  sharedConfig(projectId: string): Promise<SharedConfigStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/shared-config`);
  }
  trustSharedConfig(projectId: string, expectedHash: string): Promise<SharedConfigStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/shared-config/trust`, 'POST', {
      expectedHash,
    });
  }
  revokeSharedConfig(projectId: string): Promise<SharedConfigStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/shared-config/revoke`, 'POST', {});
  }
  listExperienceCandidates(
    projectId: string,
    includeDismissed = false,
  ): Promise<ExperienceCandidate[]> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/experience-candidates${includeDismissed ? '?includeDismissed=1' : ''}`,
    );
  }
  dismissExperienceCandidate(projectId: string, candidateId: string): Promise<ExperienceCandidate> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/experience-candidates/${encodeURIComponent(candidateId)}/dismiss`,
      'POST',
      {},
    );
  }
  restoreExperienceCandidate(projectId: string, candidateId: string): Promise<ExperienceCandidate> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/experience-candidates/${encodeURIComponent(candidateId)}/restore`,
      'POST',
      {},
    );
  }
  harnessProposals(sessionId: string): Promise<HarnessProposal[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/harness-proposals`);
  }
  createHarnessProposal(sessionId: string, input: CreateProposal): Promise<HarnessProposal> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/harness-proposals`, 'POST', input);
  }
  editHarnessProposal(
    sessionId: string,
    proposalId: string,
    text: string,
  ): Promise<HarnessProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/harness-proposals/${encodeURIComponent(proposalId)}`,
      'PATCH',
      { text },
    );
  }
  applyHarnessProposal(
    sessionId: string,
    proposalId: string,
    clientRequestId: string,
  ): Promise<HarnessProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/harness-proposals/${encodeURIComponent(proposalId)}/apply`,
      'POST',
      { clientRequestId },
    );
  }
  dismissHarnessProposal(sessionId: string, proposalId: string): Promise<HarnessProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/harness-proposals/${encodeURIComponent(proposalId)}/dismiss`,
      'POST',
      {},
    );
  }
  regressionEvals(sessionId: string): Promise<RegressionEval[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/regression-evals`);
  }
  createRegressionEval(sessionId: string, input: CreateRegressionEval): Promise<RegressionEval> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/regression-evals`, 'POST', input);
  }
  externalAgents(includePath = false): Promise<ExternalAgentList> {
    return this.send(`/external-agents${includePath ? '?onPath=1' : ''}`);
  }
  externalAgentRegistry(): Promise<AcpRegistryCatalog> {
    return this.send(`/external-agents/registry`);
  }
  installExternalAgent(input: InstallAcpRegistryAgent): Promise<ExternalAgentView> {
    return this.send(`/external-agents/registry/install`, 'POST', input);
  }
  registerExternalAgent(input: RegisterExternalAgent): Promise<ExternalAgentView> {
    return this.send(`/external-agents`, 'POST', input);
  }
  updateExternalAgent(agentId: string, command: string[]): Promise<ExternalAgentView> {
    return this.configureExternalAgent(agentId, { command });
  }
  configureExternalAgent(
    agentId: string,
    input: import('@corral/contracts').UpdateExternalAgent,
  ): Promise<ExternalAgentView> {
    return this.send(`/external-agents/${encodeURIComponent(agentId)}`, 'PATCH', input);
  }
  removeExternalAgent(agentId: string): Promise<{ removed: boolean }> {
    return this.send(`/external-agents/${encodeURIComponent(agentId)}`, 'DELETE');
  }
  checkExternalAgent(agentId: string): Promise<ExternalAgentView> {
    return this.send(`/external-agents/${encodeURIComponent(agentId)}/check`, 'POST', {});
  }
  loginExternalAgent(agentId: string): Promise<ExternalAgentLogin> {
    return this.send(`/external-agents/${encodeURIComponent(agentId)}/login`, 'POST', {});
  }
  discoverExternalAgentCatalog(agentId: string): Promise<ExternalAgentView> {
    return this.send(
      `/external-agents/${encodeURIComponent(agentId)}/discover-catalog`,
      'POST',
      {},
    );
  }
  sharedScenarioLaunch(
    projectId: string,
    scenarioId: string,
  ): Promise<import('@corral/contracts').SharedScenarioLaunch | null> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/shared-config/scenarios/${encodeURIComponent(scenarioId)}/launch`,
    );
  }
  setSharedScenarioTrust(
    projectId: string,
    scenarioId: string,
    fingerprint: string,
    trusted: boolean,
  ): Promise<import('@corral/contracts').SharedScenarioLaunch> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/shared-config/scenarios/${encodeURIComponent(scenarioId)}/launch`,
      'POST',
      { fingerprint, trusted },
    );
  }
}

function checkChangesPath(sessionId: string, runId: string, verificationId: string) {
  return (
    '/sessions/' +
    encodeURIComponent(sessionId) +
    '/runs/' +
    encodeURIComponent(runId) +
    '/checks/' +
    encodeURIComponent(verificationId) +
    '/changes'
  );
}

/** Folders, working copies, changes and checks on the local server. */
export class WorkspacesApi {
  private readonly http: Http;

  constructor(options: HttpOptions) {
    this.http = new Http(options);
  }
  registerInteractiveCanvas(registration: {
    html: string;
  }): Promise<import('@corral/contracts').InteractiveCanvas> {
    return this.send('/interactive-canvases', 'POST', registration);
  }
  releaseInteractiveCanvas(id: string): Promise<void> {
    return this.send(`/interactive-canvases/${encodeURIComponent(id)}`, 'DELETE');
  }
  proofBrief(
    sessionId: string,
    locale?: import('@corral/contracts').ReviewGuideLocale,
    options?: { readOnly: true; includeDetails?: true; runId?: string },
  ): Promise<import('@corral/contracts').ProofBriefView & { details?: ProofBriefDetails }> {
    const query = new URLSearchParams();
    if (locale) query.set('locale', locale);
    if (options?.readOnly) query.set('readOnly', 'true');
    if (options?.includeDetails) query.set('includeDetails', 'true');
    if (options?.runId !== undefined) query.set('runId', options.runId);
    return this.send(`${this.s(sessionId)}/proof-brief` + (query.size ? '?' + query : ''));
  }
  projectAutoCapture?(
    projectId: string,
  ): Promise<import('@corral/contracts').ProjectAutoCaptureStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/auto-capture`);
  }
  decideProjectAutoCapture?(
    projectId: string,
    body: import('@corral/contracts').ProjectAutoCaptureDecisionRequest,
  ): Promise<import('@corral/contracts').ProjectAutoCaptureStatus> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/auto-capture`, 'POST', body);
  }
  retryProofAutoCapture?(
    sessionId: string,
    body: import('@corral/contracts').ProofAutoCaptureRetryRequest,
  ): Promise<import('@corral/contracts').ProofBriefAutoCapture> {
    return this.send(`${this.s(sessionId)}/proof/auto-capture/retry`, 'POST', body);
  }
  generateReviewGuide(
    sessionId: string,
    input?: import('@corral/contracts').ReviewGuideRequest,
  ): Promise<import('@corral/contracts').ReviewGuideView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/proof-brief/review-guide`,
      'POST',
      input,
    );
  }
  reviewGuideFile(
    sessionId: string,
    { line, endLine, ...anchor }: import('@corral/contracts').ReviewGuideFileRequest,
  ): Promise<import('@corral/contracts').ReviewGuideFileView> {
    const query = new URLSearchParams(anchor);
    if (line !== undefined) query.set('line', String(line));
    if (endLine !== undefined) query.set('endLine', String(endLine));
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/proof-brief/review-guide/file?${query}`,
    );
  }
  proofCaptureOptions(
    sessionId: string,
    signal?: AbortSignal,
    runId?: string,
  ): Promise<import('@corral/contracts').ProofCaptureOptions> {
    const query = runId ? '?runId=' + encodeURIComponent(runId) : '';
    return this.http.json(`${this.s(sessionId)}/proof-brief/capture-options${query}`, { signal });
  }
  captureProofBriefOnce(
    sessionId: string,
    input: import('@corral/contracts').ProofCaptureOnceRequest,
    signal?: AbortSignal,
  ): Promise<import('@corral/contracts').VisualCompareBlock> {
    return this.http.json(`${this.s(sessionId)}/proof-brief/capture-once`, {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    });
  }
  captureProofBrief(
    sessionId: string,
    scenarioId: string,
    operationId?: string,
    authState?: import('@corral/contracts').ProofCaptureRequest['authState'],
    signal?: AbortSignal,
  ): Promise<import('@corral/contracts').VisualCompareBlock> {
    return this.http.json(`${this.s(sessionId)}/proof-brief/capture`, {
      method: 'POST',
      body: JSON.stringify({ scenarioId, operationId, authState }),
      signal,
    });
  }
  forgetProofSignIn(sessionId: string, scenarioId: string, profileId: string): Promise<void> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/proof-brief/auth/${encodeURIComponent(scenarioId)}/${encodeURIComponent(profileId)}`,
      'DELETE',
    );
  }
  proofCaptureImageUrl(sessionId: string, captureId: string): string {
    return `${this.http.baseUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/proof-brief/captures/${encodeURIComponent(captureId)}/image`;
  }
  commands(sessionId: string): Promise<WorktreeCommandView[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/processes`);
  }
  commandReport(
    sessionId: string,
    operationId: string,
  ): Promise<import('@corral/contracts').CommandReport> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(operationId)}`,
    );
  }
  commandOutput(
    sessionId: string,
    operationId: string,
    offset = 0,
  ): Promise<{ text: string; nextOffset: number; bytes?: number; truncated: boolean }> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(operationId)}/output?offset=${offset}`,
    );
  }
  stopCommand(
    sessionId: string,
    operationId: string,
  ): Promise<import('@corral/contracts').CommandReport> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(operationId)}/stop`,
      'POST',
    );
  }
  previews(sessionId: string): Promise<import('./preview.ts').WorkspacePreview[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/previews`);
  }
  previewCandidates(sessionId: string): Promise<PortCandidate[]> {
    return this.send<PreviewCandidateList>(
      `/sessions/${encodeURIComponent(sessionId)}/previews/candidates`,
    ).then((list) => list.candidates);
  }
  watchPreviews(
    sessionId: string,
    handlers: {
      changed: (candidates?: PortCandidate[]) => void;
      error: () => void;
    },
  ): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    const connect = async () => {
      try {
        const response = await this.http.request(
          `/sessions/${encodeURIComponent(sessionId)}/previews/events`,
          { signal, headers: { accept: 'text/event-stream' } },
        );
        if (!response.ok || !response.body) throw await apiError(response);
        await readSse(
          response.body,
          (frame) => {
            if (frame.event === 'workspace.preview')
              handlers.changed(previewCandidates(frame.data));
          },
          () => signal.aborted,
        );
      } finally {
        if (!signal.aborted) handlers.error();
      }
    };
    void connect().catch(() => {});
    return () => controller.abort();
  }
  startPreview(
    sessionId: string,
    input: import('./preview.ts').StartPreviewInput,
  ): Promise<import('./preview.ts').WorkspacePreview> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/previews`, 'POST', input);
  }
  stopPreview(sessionId: string, leaseId: string): Promise<void> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/previews/${encodeURIComponent(leaseId)}`,
      'DELETE',
    );
  }
  uploadImage(
    sessionId: string,
    name: string,
    body: Blob,
    signal?: AbortSignal,
  ): Promise<import('@corral/contracts').ImageAttachment> {
    return this.http.json(
      `/sessions/${encodeURIComponent(sessionId)}/images?${new URLSearchParams({ name })}`,
      { method: 'POST', headers: { 'content-type': 'image/png' }, body, signal },
    );
  }
  async imageBlob(sessionId: string, imageId: string): Promise<Blob> {
    const response = await this.http.request(
      `/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(imageId)}`,
    );
    if (!response.ok) throw await apiError(response);
    return response.blob();
  }
  imageUrl(sessionId: string, imageId: string): string {
    return `${this.http.baseUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(imageId)}`;
  }

  private async send<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await this.http.request(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw await apiError(response);
    return (response.status === 204 ? null : await response.json()) as T;
  }

  async binding(projectId: string): Promise<WorkspaceBindingView | null> {
    const p = encodeURIComponent(projectId);
    return (await this.send<{ binding: WorkspaceBindingView | null }>(`/projects/${p}/workspace`))
      .binding;
  }
  private browsePath(scope: FileBrowseScope) {
    const id = encodeURIComponent(scope.id);
    return scope.kind === 'project' ? `/projects/${id}/workspace` : `/sessions/${id}/worktree`;
  }
  gitShipProgress?(
    sessionId: string,
    ids: import('@corral/contracts').GitShipQuery,
  ): Promise<import('@corral/contracts').GitShipProgress> {
    const query = new URLSearchParams({ commitId: ids.commitId, pushId: ids.pushId });
    if (ids.prId) query.set('prId', ids.prId);
    return this.send(`${this.s(sessionId)}/worktree/git/ship?${query}`);
  }
  gitCommits?(
    scope: FileBrowseScope,
    input: Partial<import('@corral/contracts').GitCommitPageQuery> = {},
  ): Promise<import('@corral/contracts').GitCommitPage> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(input))
      if (value !== undefined) query.set(key, String(value));
    return this.send(`${this.browsePath(scope)}/git/commits?${query}`);
  }
  gitComparison?(
    scope: FileBrowseScope,
    input: import('@corral/contracts').GitComparisonInput,
  ): Promise<import('@corral/contracts').GitComparisonView> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(input))
      if (value !== undefined)
        query.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
    return this.send(`${this.browsePath(scope)}/git/comparison?${query}`);
  }
  gitRefs?(
    scope: FileBrowseScope,
    offset = 0,
    limit = 50,
  ): Promise<import('@corral/contracts').GitRefPage> {
    return this.send(`${this.browsePath(scope)}/git/refs?offset=${offset}&limit=${limit}`);
  }
  gitStatus(scope: FileBrowseScope): Promise<GitStatus> {
    return this.send(`${this.browsePath(scope)}/git/status`);
  }
  gitDiff(scope: FileBrowseScope, input: GitDiffRequest): Promise<GitDiff> {
    const query = new URLSearchParams({
      target: JSON.stringify(input.target),
      side: input.side,
      path: input.path,
      head: input.head ?? '',
      indexHash: input.indexHash,
    });
    return this.send(`${this.browsePath(scope)}/git/diff?${query}`);
  }
  listFiles(scope: FileBrowseScope, path = ''): Promise<FileListView> {
    return this.send(`${this.browsePath(scope)}/files?${new URLSearchParams({ path })}`);
  }
  /** files and folders whose path matches `query`, best first; names only. */
  searchFiles(
    scope: FileBrowseScope,
    query: string,
    limit = 20,
    signal?: AbortSignal,
  ): Promise<PathSearchView> {
    return this.http.json(
      `${this.browsePath(scope)}/search?${new URLSearchParams({ q: query, limit: String(limit) })}`,
      signal ? { signal } : {},
    );
  }
  searchContents(
    sessionId: string,
    input: ContentSearch,
    signal?: AbortSignal,
  ): Promise<ContentSearchResult> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/worktree/search-contents`, {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    });
  }
  readFile(scope: FileBrowseScope, path: string): Promise<{ path: string; content: FileSideView }> {
    return this.send(`${this.browsePath(scope)}/file?${new URLSearchParams({ path })}`);
  }
  readDocument(sessionId: string, path: string): Promise<FileDocument> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/document?${new URLSearchParams({ path })}`,
    );
  }
  fileEditProposals(sessionId: string): Promise<FileEditProposalSummary[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals`);
  }
  previewFileEdits(
    sessionId: string,
    input: FileEditPreview,
    signal?: AbortSignal,
  ): Promise<FileEditPreviewResult> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals`, {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    });
  }
  fileEditProposal(sessionId: string, proposalId: string): Promise<FileEditProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals/${encodeURIComponent(proposalId)}`,
    );
  }
  applyFileEdits(
    sessionId: string,
    proposalId: string,
    input: FileEditApply,
  ): Promise<FileEditOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals/${encodeURIComponent(proposalId)}/apply`,
      'POST',
      input,
    );
  }
  dismissFileEdits(
    sessionId: string,
    proposalId: string,
    input: FileEditDecision,
  ): Promise<FileEditProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals/${encodeURIComponent(proposalId)}/dismiss`,
      'POST',
      input,
    );
  }
  inverseFileEdits(
    sessionId: string,
    proposalId: string,
    input: FileEditInverse,
  ): Promise<FileEditProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-proposals/${encodeURIComponent(proposalId)}/inverse`,
      'POST',
      input,
    );
  }
  fileEditOperation(sessionId: string, operationId: string): Promise<FileEditOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-operations/${encodeURIComponent(operationId)}`,
    );
  }
  reconcileFileEdits(sessionId: string, input: FileEditReconcile): Promise<FileEditOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/edit-operations/reconcile`,
      'POST',
      input,
    );
  }
  deployments(sessionId: string): Promise<DeploymentList> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/deployments`);
  }
  inspectDeployment(sessionId: string, input: DeploymentInspect): Promise<DeploymentPlan> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/deployments/inspect`,
      'POST',
      input,
    );
  }
  startDeployment(sessionId: string, input: DeploymentStart): Promise<DeploymentView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/deployments`,
      'POST',
      input,
    );
  }
  deployment(sessionId: string, operationId: string): Promise<DeploymentView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/deployments/${encodeURIComponent(operationId)}`,
    );
  }
  checkDeployment(
    sessionId: string,
    operationId: string,
    input: DeploymentAction,
  ): Promise<DeploymentView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/deployments/${encodeURIComponent(operationId)}/check`,
      'POST',
      input,
    );
  }
  stopDeployment(
    sessionId: string,
    operationId: string,
    input: DeploymentAction,
  ): Promise<DeploymentView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/deployments/${encodeURIComponent(operationId)}/stop`,
      'POST',
      input,
    );
  }
  /** Package scripts a person may start, and the session's tasks. */
  tasks(sessionId: string): Promise<{ candidates: TaskCandidates; tasks: UserTaskView[] }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/tasks`);
  }
  startTask(sessionId: string, input: TaskStart): Promise<UserTaskView> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/tasks`, 'POST', input);
  }
  taskOutput(
    sessionId: string,
    operationId: string,
    offset = 0,
  ): Promise<{ text: string; nextOffset: number; bytes: number; truncated: boolean }> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/tasks/${encodeURIComponent(operationId)}/output?offset=${offset}`,
    );
  }
  stopTask(sessionId: string, operationId: string): Promise<UserTaskView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/tasks/${encodeURIComponent(operationId)}/stop`,
      'POST',
    );
  }
  startSetup(
    sessionId: string,
    input: { operationId: string; target: WorkspaceTarget },
  ): Promise<PaddockSetup> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/setup`, 'POST', input);
  }
  stopSetup(
    sessionId: string,
    operationId: string,
    target: WorkspaceTarget,
  ): Promise<PaddockSetup> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/setup/${encodeURIComponent(operationId)}/stop`,
      'POST',
      { target },
    );
  }
  setup(sessionId: string, operationId: string): Promise<PaddockSetupDetail> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/setup/${encodeURIComponent(operationId)}`,
    );
  }
  proposeCommitMessage?(
    sessionId: string,
    request: GitCommitMessageProposalRequest,
    signal?: AbortSignal,
  ): Promise<GitCommitMessageProposal> {
    return this.http.json(`${this.s(sessionId)}/worktree/git/commit-message-proposal`, {
      method: 'POST',
      body: JSON.stringify(request),
      ...(signal && { signal }),
    });
  }
  /** Stage, unstage or commit in a managed copy; a retry reads the same receipt (P13). */
  gitChange(sessionId: string, command: GitWriteCommand): Promise<GitOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/operations`,
      'POST',
      command,
    );
  }
  gitOperation(sessionId: string, operationId: string): Promise<GitOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/operations/${encodeURIComponent(operationId)}`,
    );
  }
  cancelGitOperation(sessionId: string, operationId: string): Promise<GitOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/operations/${encodeURIComponent(operationId)}/cancel`,
      'POST',
    );
  }
  gitHunks(sessionId: string, input: GitHunksRequest): Promise<GitHunks> {
    const query = new URLSearchParams({
      target: JSON.stringify(input.target),
      side: input.side,
      path: input.path,
      head: input.head ?? '',
      indexHash: input.indexHash,
    });
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/git/hunks?${query}`);
  }
  gitSequence(sessionId: string): Promise<GitSequenceState> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/git/sequence`);
  }
  projectGitAuthor(projectId: string): Promise<ProjectGitAuthor> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/git-author`);
  }
  rememberProjectGitAuthor(
    projectId: string,
    author: GitAuthor,
  ): Promise<{ source: 'remembered'; author: GitAuthor }> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/git-author`, 'PUT', author);
  }
  gitConflict(sessionId: string, input: GitConflictRequest): Promise<GitConflict> {
    const query = new URLSearchParams({
      target: JSON.stringify(input.target),
      path: input.path,
      head: input.head ?? '',
      indexHash: input.indexHash,
      sequenceIdentity: input.sequenceIdentity ?? '',
    });
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/git/conflict?${query}`);
  }
  changeGitHunks(sessionId: string, command: GitHunkWrite): Promise<GitAdvancedOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/advanced-operations`,
      'POST',
      command,
    );
  }
  changeGitSequence(sessionId: string, command: GitSequenceCommand): Promise<GitAdvancedOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/advanced-operations`,
      'POST',
      command,
    );
  }
  gitAdvancedOperation(sessionId: string, operationId: string): Promise<GitAdvancedOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/advanced-operations/${encodeURIComponent(operationId)}`,
    );
  }
  reconcileGitAdvanced(
    sessionId: string,
    input: GitAdvancedReconcile,
  ): Promise<GitAdvancedOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/advanced-operations/reconcile`,
      'POST',
      input,
    );
  }
  cancelGitAdvanced(sessionId: string, operationId: string): Promise<GitAdvancedOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/git/advanced-operations/${encodeURIComponent(operationId)}/cancel`,
      'POST',
      {},
    );
  }
  changeDocument(sessionId: string, command: DocumentCommand): Promise<DocumentOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/documents`,
      'POST',
      command,
    );
  }
  documentOperation(sessionId: string, operationId: string): Promise<DocumentOperation> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/worktree/document-operations/${encodeURIComponent(operationId)}`,
    );
  }
  async bind(projectId: string, path: string): Promise<WorkspaceBindingView> {
    const p = encodeURIComponent(projectId);
    return (
      await this.send<{ binding: WorkspaceBindingView }>(`/projects/${p}/workspace`, 'PUT', {
        path,
      })
    ).binding;
  }
  checkCandidates(projectId: string): Promise<import('@corral/contracts').ProjectCheckCandidates> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/workspace/check-candidates`);
  }
  async configure(
    projectId: string,
    change: import('@corral/contracts').WorkspaceConfiguration,
  ): Promise<WorkspaceBindingView> {
    const p = encodeURIComponent(projectId);
    return (
      await this.send<{ binding: WorkspaceBindingView }>(
        `/projects/${p}/workspace`,
        'PATCH',
        change,
      )
    ).binding;
  }
  unbind(projectId: string): Promise<null> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/workspace`, 'DELETE');
  }
  async projectWorktrees?(projectId: string, signal?: AbortSignal) {
    const response = await this.http.json<{
      worktrees: {
        worktree: WorktreeView;
        git: { branch: string | null; changed: number } | null;
      }[];
    }>(`/projects/${encodeURIComponent(projectId)}/worktrees`, { signal });
    return response.worktrees;
  }
  async worktree(sessionId: string): Promise<WorktreeView | null> {
    const s = encodeURIComponent(sessionId);
    return (await this.send<{ worktree: WorktreeView | null }>(`/sessions/${s}/worktree`)).worktree;
  }
  async createWorktree(sessionId: string, options?: CreateSessionWorktree): Promise<WorktreeView> {
    const s = encodeURIComponent(sessionId);
    return (await this.send<{ worktree: WorktreeView }>(`/sessions/${s}/worktree`, 'POST', options))
      .worktree;
  }
  openSubSession(parentId: string, request: SubSessionRequest): Promise<{ sessionId: string }> {
    return this.send(`/sessions/${encodeURIComponent(parentId)}/sub-sessions`, 'POST', request);
  }
  compareLaunch(
    parentId: string,
    request: import('@corral/contracts').CompareLaunchRequest,
  ): Promise<import('@corral/contracts').CompareLaunchResult> {
    return this.send(`/sessions/${encodeURIComponent(parentId)}/compare-launch`, 'POST', request);
  }
  attemptGroups?(sessionId: string): Promise<import('@corral/contracts').AttemptGroup[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/attempt-groups`);
  }
  parentMerge(sessionId: string): Promise<ParentMerge> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/parent-merge`);
  }
  pullRequestWatch?(
    sessionId: string,
  ): Promise<import('@corral/contracts').PullRequestCommentWatch> {
    return this.send(`${this.s(sessionId)}/pull-request/watch`);
  }
  setPullRequestWatch?(
    sessionId: string,
    input: import('@corral/contracts').SetPullRequestWatch,
  ): Promise<import('@corral/contracts').PullRequestCommentWatch> {
    return this.send(`${this.s(sessionId)}/pull-request/watch`, 'PUT', input);
  }
  private readPr<T>(sessionId: string, view: string, input: object): Promise<T> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(input))
      if (value !== undefined) query.set(key, String(value));
    return this.send(`${this.s(sessionId)}/pull-request/${view}?${query}`);
  }
  pullRequestDetail(
    sessionId: string,
    input: import('@corral/contracts').PullRequestDetailQuery,
  ): Promise<import('@corral/contracts').PullRequestDetail> {
    return this.readPr(sessionId, 'detail', input);
  }
  pullRequestTimeline(
    sessionId: string,
    input: import('@corral/contracts').PullRequestTimelineQuery,
  ): Promise<import('@corral/contracts').PullRequestTimeline> {
    return this.readPr(sessionId, 'timeline', input);
  }
  pullRequestDiff(
    sessionId: string,
    input: import('@corral/contracts').PullRequestDiffQuery,
  ): Promise<import('@corral/contracts').PullRequestDiff> {
    return this.readPr(sessionId, 'diff', input);
  }
  pullRequestCheckLog(
    sessionId: string,
    input: import('@corral/contracts').PullRequestCheckLogQuery,
  ): Promise<import('@corral/contracts').PullRequestCheckLog> {
    return this.readPr(sessionId, 'check-log', input);
  }
  rerunPullRequestChecks(
    sessionId: string,
    input: import('@corral/contracts').RerunPullRequestChecks,
  ): Promise<import('@corral/contracts').PullRequestChecksRerun> {
    return this.send(`${this.s(sessionId)}/pull-request/checks/rerun`, 'POST', input);
  }
  refreshPullRequestEvidenceBlock(
    sessionId: string,
    input: import('@corral/contracts').RefreshPrEvidenceBlock,
  ): Promise<import('@corral/contracts').PrEvidenceBlockResult> {
    return this.send(`${this.s(sessionId)}/pull-request/evidence-block/refresh`, 'POST', input);
  }
  addPullRequestEvidenceBlock?(
    sessionId: string,
    number: number,
  ): Promise<{ state: import('@corral/contracts').PrBodyWriteState }> {
    return this.send(`${this.s(sessionId)}/pull-request/evidence-block`, 'POST', { number });
  }
  pullRequest(sessionId: string, remote: boolean): Promise<PullRequestView> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/pull-request${remote ? '?remote=1' : ''}`,
    );
  }
  pullRequestPassive(sessionId: string): Promise<PullRequestView> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/pull-request?passive=1`);
  }
  async pullRequestDraft(
    sessionId: string,
    request: PullRequestDraftRequest,
    signal?: AbortSignal,
  ): Promise<PullRequestDraft> {
    const response = await this.http.request(
      `/sessions/${encodeURIComponent(sessionId)}/pull-request/draft`,
      { method: 'POST', body: JSON.stringify(request), ...(signal ? { signal } : {}) },
    );
    if (!response.ok) throw await apiError(response);
    return (await response.json()) as PullRequestDraft;
  }
  mergePullRequest?(
    sessionId: string,
    command: import('@corral/contracts').PullRequestMergeCommand,
  ): Promise<import('@corral/contracts').MergedPullRequest> {
    return this.send(`${this.s(sessionId)}/pull-request/merge`, 'POST', command);
  }
  deletePullRequestBranch?(
    sessionId: string,
    command: import('@corral/contracts').PullRequestMergeCommand,
  ): Promise<import('@corral/contracts').DeletedPullRequestBranch> {
    return this.send(`${this.s(sessionId)}/pull-request/delete-branch`, 'POST', command);
  }
  openPullRequest(
    sessionId: string,
    request: OpenPullRequest,
  ): Promise<{ pr: PullRequestSummary }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/pull-request`, 'POST', request);
  }
  checkPullRequestPush(sessionId: string, request: PullRequestPushCheck): Promise<{ ok: true }> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/pull-request/push-check`,
      'POST',
      request,
    );
  }
  removeWorktree(sessionId: string, generation: number, lossConfirmation?: string): Promise<null> {
    const query = new URLSearchParams({ generation: String(generation) });
    if (lossConfirmation) query.set('lossConfirmation', lossConfirmation);
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree?${query}`, 'DELETE');
  }
  /** What removing the copy would lose; reads only. */
  removalPlan(sessionId: string): Promise<CopyRemovalPlan> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/worktree/removal`);
  }
  worktreeCandidates(projectId: string): Promise<import('@corral/contracts').WorktreeCandidate[]> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/worktree-candidates`);
  }
  sessionSidebar(projectId?: string): Promise<import('@corral/contracts').SessionSidebarState[]> {
    return this.send(
      '/sessions?view=sidebar' + (projectId ? '&projectId=' + encodeURIComponent(projectId) : ''),
    );
  }
  markSessionOpened(
    sessionId: string,
    through: import('@corral/contracts').CompletionRef | null,
  ): Promise<import('@corral/contracts').SessionReadState> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/opened`,
      'POST',
      through && typeof through === 'object'
        ? { throughRoundId: through.roundId }
        : { throughRunId: through },
    );
  }
  markSessionUnread(
    sessionId: string,
    through: import('@corral/contracts').CompletionRef,
  ): Promise<import('@corral/contracts').SessionReadState> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/unread`,
      'POST',
      typeof through === 'object' ? { throughRoundId: through.roundId } : { throughRunId: through },
    );
  }
  undoSessionSettle(
    sessionId: string,
    expectedRevision: number,
  ): Promise<import('@corral/contracts').UndoneSettle> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/triage/undo`, 'POST', {
      expectedRevision,
    });
  }
  runNotificationSettings(): Promise<import('@corral/contracts').RunNotificationSettings> {
    return this.send('/settings/run-notifications');
  }
  setRunNotificationMode(
    mode: import('@corral/contracts').RunNotificationMode,
    expectedRevision: number,
  ): Promise<import('@corral/contracts').RunNotificationSettings> {
    return this.send('/settings/run-notifications', 'PUT', { mode, expectedRevision });
  }
  runCompletions(
    after?: string,
    options?: { inApp?: boolean },
  ): Promise<import('@corral/contracts').RunCompletionPage> {
    const query = new URLSearchParams();
    if (after !== undefined) query.set('after', after);
    if (options?.inApp) query.set('inApp', '1');
    return this.send('/notifications/run-completions' + (query.size ? '?' + query : ''));
  }
  settleSession(
    sessionId: string,
    change: { settled: boolean; expectedRevision: number },
  ): Promise<import('@corral/contracts').SettledSession> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/triage`, 'PATCH', change);
  }
  sessionTriage(projectId?: string): Promise<import('@corral/contracts').ProjectSessionTriage[]> {
    return this.send(
      projectId === undefined
        ? '/sessions/triage'
        : `/projects/${encodeURIComponent(projectId)}/session-triage`,
    );
  }
  changes(sessionId: string, scope: ChangeScopeQuery, group?: 'run'): Promise<ChangeSetView> {
    const { kind, ...params } = scope;
    const query = new URLSearchParams({ scope: kind, ...params });
    if (group && Object.keys(params).length === 0) query.set('group', group);
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/changes?${query}`);
  }
  hunks(
    sessionId: string,
    input: import('@corral/contracts').HunkRequest,
  ): Promise<import('@corral/contracts').HunkSet> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/hunks/preview`, 'POST', input);
  }
  planHunks(
    sessionId: string,
    input: import('@corral/contracts').HunkPlanRequest,
  ): Promise<CheckpointRestorePlan> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/hunks/plan`, 'POST', input);
  }
  stepStartForkPreview(
    request: CreateRunRequest,
  ): Promise<{ eligible: true } | { eligible: false; error: CommandError }> {
    return this.send('/runs/fork/preview', 'POST', request);
  }
  branchPreview(
    point: import('@corral/contracts').MessageBranchPoint,
  ): Promise<import('@corral/contracts').MessageBranchPreview> {
    return this.send('/runs/branch/preview', 'POST', point);
  }
  branchMessage(
    request: import('@corral/contracts').MessageBranchRequest,
  ): Promise<StartRunResult & { sessionId: string | null }> {
    return this.send('/runs/branch', 'POST', request);
  }
  messageBranches(
    runId: string,
    artifactId: string,
  ): Promise<{ sessionId: string; runId: string | null; title: string }[]> {
    return this.send(
      `/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/branches`,
    );
  }
  searchSessions(
    request: import('@corral/contracts').SessionSearchRequest,
  ): Promise<import('@corral/contracts').SessionSearchResult> {
    return this.send('/sessions/search', 'POST', request);
  }
  rebuildSessionSearch(): Promise<null> {
    return this.send('/sessions/search/rebuild', 'POST', {});
  }
  runtimeCheckpoints(runId: string): Promise<import('@corral/contracts').RuntimeCheckpointView[]> {
    return this.send(`/runs/${encodeURIComponent(runId)}/runtime-checkpoints`);
  }
  async runtimeCheckpointContext(
    runId: string,
    checkpointId: string,
  ): Promise<Record<string, unknown>[] | null> {
    const response = await this.http.request(
      `/runs/${encodeURIComponent(runId)}/runtime-checkpoints/${encodeURIComponent(checkpointId)}/context`,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw await apiError(response);
    const body = (await response.json()) as
      | { bodyAvailable: true; context: { messages: Record<string, unknown>[] } }
      | { bodyAvailable: false };
    return body.bodyAvailable ? body.context.messages : null;
  }
  externalAgentDetail(
    runId: string,
    executionId: string,
    agent: number,
  ): Promise<import('@corral/contracts').ExternalAgentDetail | null> {
    return this.send(
      `/runs/${encodeURIComponent(runId)}/executions/${encodeURIComponent(executionId)}/collaborators/${agent}`,
    );
  }
  runEvidence(runId: string): Promise<import('@corral/contracts').RunEvidence> {
    return this.send(`/runs/${encodeURIComponent(runId)}/evidence`);
  }
  resumeRuntime(
    request: import('@corral/contracts').ResumeRuntimeRequest,
  ): Promise<StartRunResult> {
    const { sourceRunId, ...body } = request;
    return this.send(`/runs/${encodeURIComponent(sourceRunId)}/resume-runtime`, 'POST', body);
  }
  checkpoints(
    sessionId: string,
  ): Promise<{ checkpoints: FileCheckpoint[]; restores: CheckpointRestore[] }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/checkpoints`);
  }
  captureCheckpoint(
    sessionId: string,
    input: { checkpointId: string; label: string },
  ): Promise<FileCheckpoint> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/checkpoints`, 'POST', input);
  }
  pinCheckpoint(sessionId: string, checkpointId: string, pinned: boolean): Promise<null> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/checkpoints/pin`, 'POST', {
      checkpointId,
      pinned,
    });
  }
  pruneCheckpoints(sessionId: string): Promise<{ expired: string[] }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/checkpoints/prune`, 'POST', {});
  }
  planCheckpointRestore(
    sessionId: string,
    checkpointId: string,
    manifestHash: string,
  ): Promise<CheckpointRestorePlan> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/checkpoints/plan`, 'POST', {
      checkpointId,
      manifestHash,
    });
  }
  restoreCheckpoint(sessionId: string, input: RestoreCheckpoint): Promise<CheckpointRestore> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/checkpoints/restore`,
      'POST',
      input,
    );
  }
  fileVersions(
    sessionId: string,
    from: string,
    to: string,
    path: string,
  ): Promise<{ path: string; before: FileSideView; after: FileSideView }> {
    const query = new URLSearchParams({ from, to, path }).toString();
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/changes/file?${query}`);
  }
  searchComparison(
    sessionId: string,
    input: ComparisonSearch,
    signal?: AbortSignal,
  ): Promise<ComparisonSearchResult> {
    return this.http.json(`/sessions/${encodeURIComponent(sessionId)}/review/search`, {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    });
  }
  sessionTitles(projectId: string): Promise<SessionTitle[]> {
    return this.send(`/sessions?projectId=${encodeURIComponent(projectId)}&view=titles`);
  }
  pinContext(sessionId: string, input: ContextPinRequest): Promise<{ attachment: TextAttachment }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/context-pin`, 'POST', input);
  }
  lspProposals(sessionId: string): Promise<LspProposalSummary[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/lsp-proposals`);
  }
  lspProposal(sessionId: string, id: string): Promise<LspProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/lsp-proposals/${encodeURIComponent(id)}`,
    );
  }
  applyLspProposal(sessionId: string, id: string, hash: string): Promise<LspProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/lsp-proposals/${encodeURIComponent(id)}/apply`,
      'POST',
      { hash },
    );
  }
  dismissLspProposal(sessionId: string, id: string, hash: string): Promise<LspProposal> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/lsp-proposals/${encodeURIComponent(id)}/dismiss`,
      'POST',
      { hash },
    );
  }
  markReviewed(
    sessionId: string,
    expected?: import('@corral/contracts').MarkBriefRead,
  ): Promise<null> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/reviewed`, 'POST', expected);
  }
  verifications(sessionId: string): Promise<VerificationResultView[]> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/verifications`);
  }
  snapshotVerifications(sessionId: string): Promise<SnapshotVerifications> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/snapshot-verifications`);
  }
  startSnapshotVerification(
    sessionId: string,
    body: StartSnapshotVerification,
  ): Promise<{ verificationId: string }> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/snapshot-verifications`,
      'POST',
      body,
    );
  }
  preparationOutput(sessionId: string, verificationId: string): Promise<PreparationOutput> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/verifications/${encodeURIComponent(verificationId)}/preparation-output`,
    );
  }
  cancelVerification(sessionId: string, verificationId: string): Promise<void> {
    return this.send(
      `/sessions/${encodeURIComponent(sessionId)}/verifications/${encodeURIComponent(verificationId)}/cancel`,
      'POST',
      {},
    );
  }
  verify(
    sessionId: string,
    commandId: string,
    operationId?: string,
  ): Promise<{ verificationId: string }> {
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/verifications`, 'POST', {
      commandId,
      operationId,
    });
  }
  fileOperations(
    sessionId: string,
    filter?: { runId: string; toolCallId?: string },
  ): Promise<FileOperationView[]> {
    const query = filter ? `?${new URLSearchParams(filter)}` : '';
    return this.send(`/sessions/${encodeURIComponent(sessionId)}/file-operations${query}`);
  }

  // comments, decisions, applying, reverting, inbox.
  private s(sessionId: string) {
    return `/sessions/${encodeURIComponent(sessionId)}`;
  }
  comments(sessionId: string): Promise<ReviewCommentView[]> {
    return this.send(`${this.s(sessionId)}/comments`);
  }
  addComment(
    sessionId: string,
    comment: Omit<ReviewCommentView, 'commentId' | 'state' | 'batchId' | 'createdAt'>,
  ): Promise<ReviewCommentView> {
    return this.send(`${this.s(sessionId)}/comments`, 'POST', comment);
  }
  setCommentState(
    sessionId: string,
    commentId: string,
    state: 'addressed' | 'obsolete' | 'draft' | 'deleted',
  ): Promise<null> {
    return this.send(`${this.s(sessionId)}/comments/${encodeURIComponent(commentId)}`, 'PATCH', {
      state,
    });
  }
  async feedbackText(
    sessionId: string,
    commentIds: string[],
    options: { withChange?: boolean } = {},
  ): Promise<string> {
    return (
      await this.send<{ text: string }>(`${this.s(sessionId)}/feedback/text`, 'POST', {
        commentIds,
        ...options,
      })
    ).text;
  }
  recordFeedback(
    sessionId: string,
    batch: {
      commandId?: string;
      commentIds: string[];
      intent: 'steer' | 'next';
      runId: string | null;
      executionId: string | null;
      text: string;
      sent: boolean;
      detail: string | null;
    },
  ): Promise<{ batchId: string }> {
    return this.send(`${this.s(sessionId)}/feedback`, 'POST', batch);
  }
  decisions(sessionId: string): Promise<ReviewDecisionView[]> {
    return this.send(`${this.s(sessionId)}/decisions`);
  }
  decide(
    sessionId: string,
    decision: import('@corral/contracts').ReviewDecisionRequest,
  ): Promise<{ decisionId: string }> {
    return this.send(`${this.s(sessionId)}/decisions`, 'POST', decision);
  }
  runResultBundle?(
    sessionId: string,
    runId: string,
    options?: { scope: 'run' },
  ): Promise<import('@corral/contracts').RunResultBundle> {
    const query = options?.scope === 'run' ? '?scope=run' : '';
    return this.send(
      `${this.s(sessionId)}/runs/${encodeURIComponent(runId)}/result-bundle${query}`,
    );
  }
  changesSinceCheck?(
    sessionId: string,
    runId: string,
    verificationId: string,
  ): Promise<{ from: string; to: string; files: FileChangeView[] }> {
    return this.send(checkChangesPath(sessionId, runId, verificationId));
  }
  fileSinceCheck?(
    sessionId: string,
    runId: string,
    verificationId: string,
    path: string,
  ): Promise<{ before: FileSideView; after: FileSideView }> {
    return this.send(
      checkChangesPath(sessionId, runId, verificationId) + '?path=' + encodeURIComponent(path),
    );
  }
  wholeCopyPlan?(
    sessionId: string,
    runId?: string,
  ): Promise<import('@corral/contracts').WholeCopyPlan> {
    const query = runId === undefined ? '' : `?runId=${encodeURIComponent(runId)}`;
    return this.send(`${this.s(sessionId)}/integration-plan${query}`);
  }
  applyWholeCopy?(
    sessionId: string,
    command: import('@corral/contracts').WholeCopyApply,
  ): Promise<import('@corral/contracts').RunIntegrationReceipt> {
    return this.send(`${this.s(sessionId)}/integrations`, 'POST', command);
  }
  runIntegration?(
    sessionId: string,
    id: string,
  ): Promise<import('@corral/contracts').RunIntegrationReceipt> {
    return this.send(`${this.s(sessionId)}/integrations/${encodeURIComponent(id)}`);
  }
  runIntegrationRevert?(
    sessionId: string,
    operationId: string,
  ): Promise<import('@corral/contracts').RunIntegrationRevert | null> {
    return this.send(`${this.s(sessionId)}/integrations/${encodeURIComponent(operationId)}/revert`);
  }
  revertRunIntegration?(
    sessionId: string,
    id: string,
  ): Promise<import('@corral/contracts').RunIntegrationRevert> {
    return this.send(`${this.s(sessionId)}/integrations/${encodeURIComponent(id)}/revert`, 'POST');
  }
  integrationPlan(sessionId: string, decisionId: string): Promise<IntegrationPlanFile[]> {
    return this.send(
      `${this.s(sessionId)}/integration-plan?decisionId=${encodeURIComponent(decisionId)}`,
    );
  }
  integrate(sessionId: string, decisionId: string): Promise<IntegrationResultView> {
    return this.send(`${this.s(sessionId)}/integrations`, 'POST', { decisionId });
  }
  integrations(sessionId: string): Promise<IntegrationResultView[]> {
    return this.send(`${this.s(sessionId)}/integrations`);
  }
  revert(sessionId: string, integrationId: string): Promise<IntegrationResultView> {
    return this.send(
      `${this.s(sessionId)}/integrations/${encodeURIComponent(integrationId)}/revert`,
      'POST',
    );
  }
  /** The linked folder as Git sees it: HEAD → working tree, read only. */
  folderChanges(projectId: string): Promise<ChangeSetView & { staged: string[] }> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/workspace/changes`);
  }
  folderFileVersions(
    projectId: string,
    path: string,
  ): Promise<{ path: string; before: FileSideView; after: FileSideView }> {
    return this.send(
      `/projects/${encodeURIComponent(projectId)}/workspace/changes/file?path=${encodeURIComponent(path)}`,
    );
  }
  runSnapshots(
    sessionId: string,
  ): Promise<{ runId: string; phase: 'start' | 'end'; tree: string }[]> {
    return this.send(`${this.s(sessionId)}/run-snapshots`);
  }
  inbox(projectId: string): Promise<NeedsYouItem[]> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/inbox`);
  }
  allInbox?(): Promise<NeedsYouItem[]> {
    return this.send('/inbox');
  }
  /** Each unarchived session's latest recorded check, decision and applying; read only. */
  sessionEvidence(projectId: string): Promise<SessionEvidenceView[]> {
    return this.send(`/projects/${encodeURIComponent(projectId)}/session-evidence`);
  }
}

export interface ReviewCommentView {
  commentId: string;
  from: string;
  to: string;
  path: string;
  side: 'before' | 'after';
  startLine: number;
  endLine: number;
  quote: string;
  body: string;
  state: 'draft' | 'submitted' | 'addressed' | 'obsolete';
  batchId: string | null;
  createdAt: string;
}

export interface ReviewDecisionView {
  decisionId: string;
  from: string;
  to: string;
  decision: 'approved' | 'changes_requested';
  note: string;
  createdAt: string;
  stale: boolean;
}

export interface IntegrationPlanFile {
  path: string;
  action: 'write' | 'delete';
  outcome: 'apply' | 'skip' | 'conflict';
  reason: string | null;
}

export interface IntegrationResultView {
  integrationId: string;
  decisionId: string;
  state: 'applying' | 'applied' | 'partial' | 'conflict' | 'reverted' | 'failed' | 'uncertain';
  createdAt: string;
  runId?: string | null;
  files: { path: string; action: string; outcome: string; detail: string | null }[];
}

/** A session's latest recorded check, decision and applying, without text, paths or output. */
export interface SessionEvidenceView {
  sessionId: string;
  /** Present only when the latest check completed. */
  check: {
    /** The configured check's name, as recorded when it ran. */
    name: string;
    verdict: 'pass' | 'fail' | 'inconclusive' | 'not_evaluated';
    /** An applied file write was recorded after the check started. */
    writesSince: boolean;
  } | null;
  decision: {
    decision: 'approved' | 'changes_requested';
    /** An applied file write was recorded after the decision. */
    writesSince: boolean;
  } | null;
  integration: IntegrationResultView['state'] | null;
}
export { type ParsedGoalCommand, parseGoalCommand } from '@corral/contracts';
