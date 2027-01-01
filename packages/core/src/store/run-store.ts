import type {
  AgentConfig,
  BranchedFrom,
  ContinuedConversation,
  ConversationGrant,
  ConversationTurn,
  EffectiveHarnessSnapshot,
  ExecutionPurpose,
  ImageAttachment,
  ImageGenerationProfile,
  MeetingHandoffOrigin,
  MeetingRunOrigin,
  ModelChoice,
  ModelProfileSnapshot,
  PermissionMode,
  PermissionModeSource,
  ProviderContinuationTarget,
  ProviderHandoffMetadata,
  Receipt,
  ResumedFrom,
  RunEvent,
  RunInput,
  RunLimits,
  RunReference,
  RunStatus,
  SkillRef,
  WorkRequest,
} from '@corral/contracts';
import { TERMINAL_WORK_PHASES } from '@corral/contracts';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { isTierBBody } from '../artifact-retention.ts';
import type { RunProjection } from '../projection.ts';

// Where committed run facts live. One commit = one transaction that writes
// the events, the updated projection (which carries effect intents), the command record and
// artifact bodies together, or nothing at all. Methods are synchronous: better-sqlite3 is, and
// the in-memory store must behave the same way so tests exercise the real commit path.

/** What a run was started with, fixed for its whole life. */
export interface RunSnapshot {
  invokedSkill?: SkillRef & { name: string };
  projectInstructionsRevision?: string;
  requestId: string;
  round: number;
  externalPolicy?: import('@corral/contracts').HarnessBindingRef;
  input: RunInput;
  main: AgentConfig;
  advisor?: AgentConfig;
  reviewer?: ModelChoice;
  limits: RunLimits;
  specHash: string;
  imageProfiles?: Record<string, ImageGenerationProfile>;
  permissionMode: PermissionMode;
  permissionModeSource: PermissionModeSource;
  recoveryOf?: import('@corral/contracts').RecoveryOf;
  resumedFrom?: ResumedFrom;
  branchedFrom?: BranchedFrom;
  /** Immutable version of the completion criteria the run started with. */
  criteriaVersionId: string;
  mode: 'mock' | 'live';
  /** What each model profile resolved to at start; the run never re-resolves. */
  models: Record<string, ModelProfileSnapshot>;
  /** Pinned harnesses by execution purpose. */
  harnesses?: Record<string, EffectiveHarnessSnapshot>;
  externalMcpSelections?: Record<string, NonNullable<EffectiveHarnessSnapshot['projectTools']>>;

  checks?: NonNullable<EffectiveHarnessSnapshot['projectTools']>;
  /** the meeting answer this Run is. */
  meeting?: MeetingRunOrigin;
  meetingHandoff?: MeetingHandoffOrigin;
  aside?: true;
  /** where this Run's copied session turns came from; the text is its own record. */
  conversation?: ContinuedConversation;
  authoredRequest?: string;
  requestReferences?: RunReference[];
  continuationTarget?: ProviderContinuationTarget;
  providerHandoff?: ProviderHandoffMetadata;
  startedAt: string;
}

export interface StoredRun {
  runId: string;
  snapshot: RunSnapshot;
  projection: RunProjection;
  /** The work session the run continues; kept beside the snapshot, not in it. */
  sessionId?: string | null;
}

export interface StoredCommand {
  /** Run ID, "*" for public starts or "*restart" for internal continuations. */
  scope: string;
  commandId: string;
  payloadHash: string;
  /** Original request identity, including refusals that have no run snapshot. */
  originalRequestHash?: string;
  receipt: Receipt;
  runId: string | null;
  directiveId: string | null;
}

export function workIndicator(work: WorkRequest | undefined) {
  if (!work) return undefined;
  const rules = work.options;
  if (!(rules.checkIds?.length || rules.reviewer || rules.userApproval || rules.goal))
    return undefined;
  const { phase, paused, revision } = work;
  return { phase, paused, revision };
}

export type RunListScope = { sessionId: string } | { runId: string };

export interface RunSummary {
  work?: Pick<WorkRequest, 'phase' | 'revision' | 'paused'> | undefined;
  runId: string;
  status: RunStatus;
  requestId: string;
  round: number;
  startedAt: string;
  /**
   * The project the run started in, fixed at start. Null where the store does not
   * record it (the in-browser runtime): the project is unknown.
   */
  projectId: string | null;
  /** The work session it belongs to, or null. */
  sessionId: string | null;
  aside?: true;
  hasPendingInteractions?: true;
  manualReviewCount?: number;
}

export interface StoredConversationTurn extends ConversationTurn {
  artifactVersionId: string | null;
}

export interface StoredConversationSummary {
  summary: import('@corral/contracts').ConversationSummary;
  ledger: import('@corral/contracts').ConversationLedger;
}

export interface DraftConversationContext {
  turns: StoredConversationTurn[];
  results: {
    runId: string;
    artifactVersionId: string;
    name: string;
    version: number;
    text: string;
    image?: ImageAttachment;
  }[];
  runReferences: { runId: string; status: RunStatus }[];
}

export interface ConversationGrantKey {
  sessionId: string;
  fingerprint: string;
  policyIdentity: string;
  targetIdentity: string;
}

export interface StoredConversationGrant
  extends Omit<ConversationGrant, 'summary'>,
    ConversationGrantKey {
  summary?: string;
  originEventId: string;
  purpose: ExecutionPurpose;
}

export type GrantRetirement = 'revoked' | 'superseded';

export interface RunStore {
  getWorkRequest(requestId: string): WorkRequest | null;
  putWorkRequest(request: WorkRequest): void;
  listWorkRequests(): WorkRequest[];
  pendingWorkRequests(sessionId?: string): WorkRequest[];
  listConversationGrants(sessionId: string, fingerprint?: string): StoredConversationGrant[];
  putConversationGrant(grant: StoredConversationGrant): void;
  retireConversationGrant(
    sessionId: string,
    originRunId: string,
    approvalId: string,
    reason: GrantRetirement,
  ): boolean;
  getPublicProof?(runId: string): string | null;
  /** Runs `write` atomically; if it throws, nothing it wrote is kept. */
  transaction<T>(write: () => T): T;
  insertRun(run: StoredRun): void;
  saveProjection(runId: string, projection: RunProjection): void;
  appendEvents(runId: string, events: readonly RunEvent[]): void;
  putCommand(command: StoredCommand): void;
  confirmCancelCommand(command: StoredCommand): void;
  putArtifactText(runId: string, artifactVersionId: string, text: string): void;

  /** End body ownership. Later writes to discarded IDs are refused. */
  retainArtifactBodies(runId: string, retainedIds: readonly string[]): void;
  retainArtifactBodiesBatch?(byRun: ReadonlyMap<string, readonly string[]>): void;
  retainedArtifactBodies(runId: string): readonly string[] | null;
  listTierBBodies(runId: string): { id: string; bytes: number }[];
  putConversationTurn(runId: string, turn: StoredConversationTurn): void;
  getConversationTurn(runId: string): StoredConversationTurn | null;
  getConversationSummary(runId: string, scopeHash: string): StoredConversationSummary | null;
  putConversationSummary(runId: string, scopeHash: string, value: StoredConversationSummary): void;
  getConversationFiles(runId: string): StoredConversationSummary['ledger']['files'];
  putConversationFiles(runId: string, files: StoredConversationSummary['ledger']['files']): void;
  getRun(runId: string): StoredRun | null;
  /** Newest first. */
  listRuns(scope?: RunListScope): RunSummary[];
  hasRunResumedFrom?(runId: string): boolean;
  readEvents(runId: string, afterSeq: number, limit?: number): RunEvent[];
  readEventsByType?(
    runId: string,
    types: readonly RunEvent['type'][],
    afterSeq?: number,
  ): RunEvent[];
  getCommand(scope: string, commandId: string): StoredCommand | null;
  getArtifactText(runId: string, artifactVersionId: string): string | null;
  getArtifactBinary?(runId: string, artifactVersionId: string): Uint8Array | null;
}

/** Store for tests and the in-browser runtime. Rolls back by restoring a copy on failure. */
export class InMemoryRunStore implements RunStore {
  private requests = new Map<string, WorkRequest>();
  private runs = new Map<string, StoredRun>();
  private events = new Map<string, RunEvent[]>();
  private commands = new Map<string, StoredCommand>();
  private artifacts = new Map<string, string>();
  private retainedBodies = new Map<string, readonly string[]>();
  private conversationTurns = new Map<string, StoredConversationTurn>();
  private conversationSummaries = new Map<string, StoredConversationSummary>();
  private conversationFiles = new Map<string, StoredConversationSummary['ledger']['files']>();
  private conversationGrants = new Map<
    string,
    { grant: StoredConversationGrant; state: 'active' | GrantRetirement }
  >();
  private depth = 0;

  transaction<T>(write: () => T): T {
    if (this.depth > 0) return write();
    const saved = {
      conversationGrants: new Map(this.conversationGrants),
      runs: new Map(this.runs),
      requests: new Map(this.requests),
      events: new Map([...this.events].map(([k, v]) => [k, [...v]])),
      commands: new Map(this.commands),
      artifacts: new Map(this.artifacts),
      retainedBodies: new Map(this.retainedBodies),
      conversationTurns: new Map(this.conversationTurns),
      conversationSummaries: new Map(this.conversationSummaries),
      conversationFiles: new Map(this.conversationFiles),
    };
    this.depth += 1;
    try {
      return write();
    } catch (error) {
      Object.assign(this, saved);
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  listConversationGrants(sessionId: string, fingerprint?: string) {
    return [...this.conversationGrants.values()]
      .filter(
        (row) =>
          row.state === 'active' &&
          row.grant.sessionId === sessionId &&
          (fingerprint === undefined || row.grant.fingerprint === fingerprint),
      )
      .map((row) => row.grant);
  }

  putConversationGrant(grant: StoredConversationGrant) {
    const id = JSON.stringify([grant.sessionId, grant.originRunId, grant.approvalId]);
    if (this.conversationGrants.has(id)) throw new Error('approval already recorded');
    this.conversationGrants.set(id, { grant, state: 'active' });
  }

  retireConversationGrant(
    sessionId: string,
    originRunId: string,
    approvalId: string,
    reason: GrantRetirement,
  ) {
    const id = JSON.stringify([sessionId, originRunId, approvalId]);
    const row = this.conversationGrants.get(id);
    if (row?.state === 'active') this.conversationGrants.set(id, { ...row, state: reason });
    return !!row;
  }

  getWorkRequest(requestId: string) {
    const request = this.requests.get(requestId);
    return request ? (JSON.parse(JSON.stringify(request)) as WorkRequest) : null;
  }

  putWorkRequest(request: WorkRequest) {
    this.requests.set(request.requestId, JSON.parse(JSON.stringify(request)));
  }

  pendingWorkRequests(sessionId?: string) {
    return [...this.requests.values()]
      .filter(
        (work) =>
          (!sessionId || work.sessionId === sessionId) && !TERMINAL_WORK_PHASES.has(work.phase),
      )
      .reverse()
      .map((work) => this.getWorkRequest(work.requestId)!);
  }

  listWorkRequests() {
    return [...this.requests.keys()].reverse().map((id) => this.getWorkRequest(id)!);
  }

  insertRun(run: StoredRun) {
    if (this.runs.has(run.runId)) throw new Error(`run ${run.runId} already exists`);
    this.runs.set(run.runId, run);
    this.events.set(run.runId, []);
  }

  saveProjection(runId: string, projection: RunProjection) {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`run ${runId} does not exist`);
    this.runs.set(runId, { ...run, projection });
  }

  appendEvents(runId: string, events: readonly RunEvent[]) {
    const log = this.events.get(runId);
    if (!log) throw new Error(`run ${runId} does not exist`);
    for (const event of events) {
      if (event.runSeq !== log.length + 1) throw new Error(`runSeq ${event.runSeq} is not next`);
      log.push(event);
    }
  }

  putCommand(command: StoredCommand) {
    const key = `${command.scope}\u0000${command.commandId}`;
    if (this.commands.has(key)) throw new Error(`command ${command.commandId} is already recorded`);
    this.commands.set(key, command);
  }

  confirmCancelCommand(command: StoredCommand) {
    const key = `${command.scope}\u0000${command.commandId}`;
    const previous = this.commands.get(key);
    if (
      previous?.payloadHash !== command.payloadHash ||
      previous.receipt.status !== 'accepted' ||
      previous.receipt.commandType !== 'cancel' ||
      previous.receipt.target !== command.receipt.target
    )
      throw new Error('Cancel receipt changed');
    this.commands.set(key, command);
  }

  putArtifactText(runId: string, artifactVersionId: string, text: string) {
    const retained = this.retainedBodies.get(runId);
    if (retained && !retained.includes(artifactVersionId))
      throw new Error('artifact body has been released');
    const key = `${runId}\u0000${artifactVersionId}`;
    if (this.artifacts.has(key))
      throw new Error(`artifact version ${artifactVersionId} is immutable`);
    this.artifacts.set(key, text);
  }

  retainArtifactBodies(runId: string, retainedIds: readonly string[]) {
    const previous = this.retainedBodies.get(runId);
    const before = previous ? new Set(previous) : null;
    const retained = before ? retainedIds.filter((id) => before.has(id)) : [...retainedIds];
    this.retainedBodies.set(runId, retained);
    const keep = new Set(retained);
    for (const key of this.artifacts.keys()) {
      if (key.startsWith(`${runId}\u0000`) && !keep.has(key.slice(runId.length + 1)))
        this.artifacts.delete(key);
    }
  }

  retainedArtifactBodies(runId: string): readonly string[] | null {
    return this.retainedBodies.get(runId) ?? null;
  }

  listTierBBodies(runId: string): { id: string; bytes: number }[] {
    const prefix = `${runId}\u0000`;
    return [...this.artifacts]
      .filter(([key]) => key.startsWith(prefix) && isTierBBody(key.slice(prefix.length)))
      .map(([key, text]) => ({
        id: key.slice(prefix.length),
        bytes: utf8ToBytes(text).length,
      }));
  }

  getConversationSummary(runId: string, scopeHash: string) {
    return this.conversationSummaries.get(`${runId}/${scopeHash}`) ?? null;
  }

  getConversationFiles(runId: string) {
    return this.conversationFiles.get(runId) ?? [];
  }

  putConversationFiles(runId: string, files: StoredConversationSummary['ledger']['files']) {
    if (!this.conversationFiles.has(runId))
      this.conversationFiles.set(runId, JSON.parse(JSON.stringify(files)));
  }

  putConversationSummary(runId: string, scopeHash: string, value: StoredConversationSummary) {
    const key = `${runId}/${scopeHash}`;
    if (!this.conversationSummaries.has(key))
      this.conversationSummaries.set(key, JSON.parse(JSON.stringify(value)));
  }

  putConversationTurn(runId: string, turn: StoredConversationTurn) {
    if (!this.conversationTurns.has(runId)) this.conversationTurns.set(runId, { ...turn });
  }

  getConversationTurn(runId: string) {
    const turn = this.conversationTurns.get(runId);
    return turn ? { ...turn } : null;
  }

  getRun(runId: string) {
    return this.runs.get(runId) ?? null;
  }

  /** Newest first. */
  listRuns(scope?: RunListScope): RunSummary[] {
    const runs: StoredRun[] = [];
    if (scope && 'runId' in scope) {
      const run = this.runs.get(scope.runId);
      if (run) runs.push(run);
    } else {
      for (const run of this.runs.values())
        if (!scope || run.sessionId === scope.sessionId) runs.push(run);
    }
    return runs.reverse().map((run) => ({
      runId: run.runId,
      status: run.projection.status,
      requestId: run.snapshot.requestId,
      round: run.snapshot.round,
      ...(this.requests.get(run.snapshot.requestId)?.currentRunId === run.runId
        ? { work: workIndicator(this.requests.get(run.snapshot.requestId)) }
        : {}),
      startedAt: run.snapshot.startedAt,
      projectId: null,
      sessionId: run.sessionId ?? null,
      ...(run.snapshot.aside ? { aside: true as const } : {}),
    }));
  }

  readEvents(runId: string, afterSeq: number, limit = Number.POSITIVE_INFINITY) {
    return (this.events.get(runId) ?? []).slice(afterSeq, afterSeq + limit);
  }

  getCommand(scope: string, commandId: string) {
    return this.commands.get(`${scope}\u0000${commandId}`) ?? null;
  }

  getArtifactText(runId: string, artifactVersionId: string) {
    return this.artifacts.get(`${runId}\u0000${artifactVersionId}`) ?? null;
  }
}
