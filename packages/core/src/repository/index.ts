import {
  AutoModelChoice,
  AutoRoute,
  type Clock,
  CommandError,
  type ComparisonOrigin,
  CorralDefinition,
  CorralDefinitionDraft,
  currentAutoModelChoice,
  type DelegationOrigin,
  HarnessBindingRef,
  Identifier,
  type ImageAttachment,
  ImageAttachments,
  MeetingConfig,
  MeetingHandoffOrigin,
  MeetingState,
  PermissionMode,
  type QueueDeliveryFailure,
  type QueuedSteeringReceipt,
  RecordedAutoReasoning,
  RecordedAutoRouteLevel,
  RoleSkillRef,
  RunInput,
  type RunReference,
  RunReferences,
  SESSION_TITLE_MAX,
  type SessionTriageView,
  STEER_TEXT_MAX,
  StartFrom,
  type TextAttachment,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { validTextAttachments } from '../attachments.ts';
import { canonicalJson } from '../canonical-json.ts';
import { definitionHash } from '../definition-hash.ts';
import { type AnswerLayout, readAnswerRequest } from '../interactions.ts';
import { type SessionResend, validResend } from '../usage-limit-resend.ts';

export * from './agent-library.ts';

// Saved Corrals. Changing what runs bumps definitionRevision; every revision stays readable.
// Work in progress may be saved: records hold the draft schema, runs compile the strict one.
// The browser uses this over localStorage until the local server replaces it (P2, PUT /corrals).

/** Projects group Corrals and their runs; records from before them belong here. */
export const DEFAULT_PROJECT_ID = 'default';

export interface ProjectSummary {
  pinnedAt?: string | null;
  projectId: string;
  /** Empty only for the default project, which Studio names in the reader's language. */
  name: string;
  description: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** Hidden from the switcher, never deleted. */
  archivedAt: string | null;
}

export interface ProjectChange {
  name?: string;
  description?: string;
  archived?: boolean;
  expectedRevision: number;
}

export type ProjectResult =
  | { ok: true; project: ProjectSummary }
  | {
      ok: false;
      error: 'not_found' | 'revision_conflict' | 'invalid' | 'storage_unavailable';
      message: string;
    };

/** What a person asked for in a session. */
export type SessionIntent = 'next' | 'queue' | 'steer' | 'explain';
export type SessionEntryState =
  | 'started'
  | 'queued'
  | 'sent'
  | 'refused'
  | 'undelivered'
  | 'dismissed';

export type SessionEntryDismissalReason =
  | 'removed'
  | 'edited'
  | 'another_run_ended'
  | 'newer_push'
  | 'base_changed'
  | 'watch_ended';
export interface SessionEntryDismissal {
  by: 'person' | 'corral';
  reason: SessionEntryDismissalReason;
}
const DISMISSALS: Record<SessionEntryDismissalReason, SessionEntryDismissal['by']> = {
  removed: 'person',
  edited: 'person',
  another_run_ended: 'corral',
  newer_push: 'corral',
  base_changed: 'corral',
  watch_ended: 'corral',
};
export const validDismissal = (value: unknown): value is SessionEntryDismissal => {
  const d = value as Partial<SessionEntryDismissal> | null;
  return (
    typeof d === 'object' &&
    d !== null &&
    Object.keys(d).length === 2 &&
    Object.hasOwn(DISMISSALS, d.reason ?? '') &&
    DISMISSALS[d.reason as SessionEntryDismissalReason] === d.by
  );
};

export type SessionEntrySteering = QueuedSteeringReceipt & { runId: string; commandId: string } & (
    | { status: 'accepted' }
    | { status: 'delivered'; modelCallId: string }
    | { status: 'not_delivered' | 'delivery_unknown'; reason: QueueDeliveryFailure }
  );

export interface SessionEntry {
  answerLayout?: AnswerLayout;
  goalContinuation?: string;
  steering?: SessionEntrySteering;
  dismissal?: SessionEntryDismissal;
  /** A handoff can only be launched through its pinned receipt, never generic entry retry. */
  meetingHandoff?: MeetingHandoffOrigin;
  harness?: HarnessBindingRef;
  permissionMode?: PermissionMode;
  images?: ImageAttachment[];
  attachments?: TextAttachment[];
  /** What the person pointed at with `@`; attachments and images keep their own fields. */
  references?: RunReference[];
  taskScope?: RunInput['taskScope'];
  verificationScope?: RunInput['verificationScope'];
  entryId: string;
  intent: SessionIntent;
  /** The immutable request, including any agent question quoted in a recovered answer. */
  text: string;
  createdAt: string;
  state: SessionEntryState;
  /** The run it started (next, explain) or went to (steer). */
  runId: string | null;
  executionId: string | null;
  /** Why it was refused or not delivered, in the runtime's words. */
  detail: string | null;
  refusal?: CommandError | null;
  /** The command it was sent as, so its receipt and Reins delivery can be looked up. */
  commandId?: string | null;
  /** The template an auto request ran with; absent for a chosen team. */
  auto?: SessionEntryAuto | null;
  /**
   * The start request of a new or next request. The server starts only an entry still
   * `queued` with it; absent means only a person can start a queued one.
   */
  start?: SessionEntryStart;
  /** The instruction this request was carried over from; it starts even without autoStart. */
  carriedFrom?: string;
  afterSetup?: true;
  resend?: SessionResend;
  pullRequest?: { number: number; headSha: string };
}

/**
 * What a `POST /runs/auto` body holds besides the request itself: the model and reasoning
 * choice, the team and the permission mode. The command, brief, conversation and references
 * come from the entry and the run it follows, and the session from the entry's session.
 */
export const SessionEntryStart = z.strictObject({
  invokedSkill: RoleSkillRef.optional(),
  harness: HarnessBindingRef.optional(),
  permissionMode: PermissionMode.optional(),
  taskScope: RunInput.shape.taskScope,
  verificationScope: RunInput.shape.verificationScope,
  choice: AutoModelChoice,
  mode: z.enum(['mock', 'live']),
  startFrom: StartFrom.optional(),
  /** the conversation lead alone, with the auto roster, or with a saved Corral's roles. */
  team: z
    .union([
      z.enum(['none', 'auto']),
      z.strictObject({ corralId: Identifier, flow: z.literal(true).optional() }),
    ])
    .optional(),
});
export type SessionEntryStart = z.infer<typeof SessionEntryStart>;

export const SessionEntryAuto = AutoRoute.pick({
  harness: true,
  template: true,
  source: true,
  reason: true,
  modelProfile: true,
  fallback: true,
})
  // Older entries only saved the template and chosen level.
  .partial({ reason: true, modelProfile: true })
  .extend({
    permissionMode: PermissionMode.optional(),
    reasoning: RecordedAutoRouteLevel.optional(),
    requestedReasoning: RecordedAutoReasoning.optional(),
    reasoningSource: z.enum(['model', 'local', 'fallback']).optional(),
  });
export type SessionEntryAuto = z.infer<typeof SessionEntryAuto>;

export interface SessionEntryChange {
  state: SessionEntryState;
  runId?: string | null;
  detail?: string | null;
  refusal?: CommandError | null;
  auto?: SessionEntryAuto | null;
  dismissal?: SessionEntryDismissal | null;
}

export interface WorkSession {
  collaborationStatus?: import('@corral/contracts').CollaborationStatus;
  readState?: import('@corral/contracts').SessionReadState;
  goalRevision?: number;
  goal?: import('@corral/contracts').ConversationGoalHead | null;
  queueSteeringOffers?: Record<string, QueueSteeringOffer>;
  sessionId: string;
  projectId: string;
  /** The team follow-ups run with; null means auto mode. */
  corralId: string | null;
  /** The model and reasoning auto mode uses; null until chosen. */
  auto: AutoModelChoice | null;
  title: string;
  /** True only until the first request names a session explicitly created without a user title. */
  autoTitle?: boolean;
  objective: string;
  /**
   * The completion criteria every request admitted in this session runs with, one line each.
   * Empty means the team's or the auto default, as without criteria. A meeting has none.
   * Stores always return it; only sessions saved in a browser before criteria existed lack it.
   */
  criteria?: string[];
  pinned: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  triage?: SessionTriageView;
  /** Whether the server starts the first queued request when the session's run ends. */
  autoStart: boolean;
  /**
   * The advisor that watches the conversation's answering role in runs started from now on; null
   * when off. Stores always return it; only sessions built by hand may lack it.
   */
  advisor?: SessionAdvisor | null;
  parentSessionId?: string | null;
  delegationOrigin?: DelegationOrigin | null;
  comparisonOrigin?: ComparisonOrigin | null;
  reviewPrOrigin?: import('@corral/contracts').ReviewPrOrigin | null;
  imported?: import('@corral/contracts').CliImportOrigin;
  entries: SessionEntry[];
  /** present only for a meeting; changed only by the meeting service. */
  meeting?: MeetingState;
}

/** The session's advisor setting (features/advisor.md, 계약): its model profile. */
export const SessionAdvisor = z.strictObject({ modelProfile: Identifier });
export type SessionAdvisor = z.infer<typeof SessionAdvisor>;

/** 0 to 20 lines of 1 to 200 characters each, trimmed; a blank line is refused, not stored. */
export const SESSION_CRITERIA_MAX = 20;
export const SESSION_CRITERION_MAX = 200;
export const SessionCriteria = z
  .array(z.string().trim().min(1).max(SESSION_CRITERION_MAX))
  .max(SESSION_CRITERIA_MAX);

export type SessionLocation = Pick<WorkSession, 'sessionId' | 'projectId'>;
export type SessionNavigation = Pick<
  WorkSession,
  | 'sessionId'
  | 'projectId'
  | 'title'
  | 'autoTitle'
  | 'pinned'
  | 'objective'
  | 'updatedAt'
  | 'archivedAt'
  | 'revision'
  | 'readState'
  | 'collaborationStatus'
  | 'parentSessionId'
  | 'triage'
  | 'delegationOrigin'
> & {
  meeting: boolean;
  hasContent: boolean;
  queued: boolean;
  started: string[];
};
export type ListedSession = WorkSession | SessionNavigation;

export interface StoredWorkSession extends WorkSession {
  reviewPrOrigin: import('@corral/contracts').ReviewPrOrigin | null;
}

export interface CreatePrReviewSessionResponse {
  session: StoredWorkSession;
  created: boolean;
}

export interface SessionChange {
  title?: string;
  objective?: string;
  /** replaces the session's completion criteria; [] clears them. */
  criteria?: string[];
  corralId?: string | null;
  auto?: AutoModelChoice | null;
  pinned?: boolean;
  archived?: boolean;
  autoStart?: boolean;
  /** turns the session's advisor on with a model, or off with null. */
  advisor?: SessionAdvisor | null;
  /** the meeting service's next state; a work session cannot become a meeting. */
  meeting?: MeetingState;
  expectedRevision: number;
}

export type SessionResult =
  | { ok: true; session: WorkSession }
  | {
      ok: false;
      error: 'not_found' | 'revision_conflict' | 'run_active' | 'invalid' | 'storage_unavailable';
      message: string;
    };

export interface NewSessionEntry {
  answerLayout?: AnswerLayout;
  meetingHandoff?: MeetingHandoffOrigin;
  harness?: HarnessBindingRef;
  permissionMode?: PermissionMode;
  images?: ImageAttachment[];
  attachments?: TextAttachment[];
  references?: RunReference[];
  taskScope?: RunInput['taskScope'];
  verificationScope?: RunInput['verificationScope'];
  intent: SessionIntent;
  text: string;
  state: SessionEntryState;
  runId?: string | null;
  executionId?: string | null;
  detail?: string | null;
  refusal?: CommandError | null;
  commandId?: string | null;
  auto?: SessionEntryAuto | null;
  start?: SessionEntryStart;
  carriedFrom?: string;
  afterSetup?: true;
  resend?: SessionResend;
  pullRequest?: { number: number; headSha: string };
}

export interface CorralRecord {
  corralId: string;
  projectId: string;
  name: string;
  definition: CorralDefinition;
  definitionRevision: number;
  definitionHash: string;
  updatedAt: string;
}

export interface CorralSummary {
  corralId: string;
  projectId: string;
  name: string;
  definitionRevision: number;
  nodeCount: number;
  updatedAt: string;
}

export const CorralCreateId = Identifier.regex(/^corral_.+/);

export interface SaveRequest {
  definition: CorralDefinition;
  /** null creates a new Corral; otherwise the revision this edit started from. */
  expectedDefinitionRevision: number | null;
  /** Claim the draft's own id on its first save. Absent for imports, which get a new id. */
  createId?: string;
  /** Where a new Corral goes; the default project when absent. Ignored on edits. */
  projectId?: string;
}

export type SaveResult =
  | { ok: true; record: CorralRecord; changed: { definition: boolean } }
  | {
      ok: false;
      error: 'revision_conflict' | 'not_found' | 'validation_error' | 'storage_unavailable';
      message: string;
    };

export interface SessionTitle {
  sessionId: string;
  title: string;
  archivedAt: string | null;
  meeting: boolean;
}

export interface CorralRepository {
  list(): Promise<CorralSummary[]>;
  get(corralId: string): Promise<CorralRecord | null>;
  /**
   * A saved revision as a runnable definition, as a run would read it; null when that revision
   * was never saved or is not runnable yet.
   */
  getRevision(corralId: string, definitionRevision: number): Promise<CorralDefinition | null>;
  save(request: SaveRequest): Promise<SaveResult>;
  duplicate(corralId: string, name: string): Promise<SaveResult>;
  remove(corralId: string): Promise<void>;
  /** The default project first, then the rest by name; archived ones included. */
  listProjects(): Promise<ProjectSummary[]>;
  createProject(input: { name: string; description?: string }): Promise<ProjectResult>;
  updateProject(projectId: string, change: ProjectChange): Promise<ProjectResult>;
  /** Moves a Corral; runs already started stay in the project they started in. */
  moveCorral(corralId: string, projectId: string): Promise<SaveResult>;
  /** Pinned first, then most recently active. */
  listSessions(projectId: string): Promise<WorkSession[]>;
  sessionInventory?(): Promise<SessionLocation[]>;
  navigationSessions?(): Promise<SessionNavigation[]>;
  listSessionTitles(projectId: string): Promise<SessionTitle[]>;
  getSession(sessionId: string): Promise<WorkSession | null>;
  createSession(input: NewSession): Promise<SessionResult>;
  updateSession(sessionId: string, change: SessionChange): Promise<SessionResult>;
  addSessionEntry(sessionId: string, entry: NewSessionEntry): Promise<SessionResult>;
  /** Only the state, run and detail of an entry change; its text never does. */
  updateSessionEntry(
    sessionId: string,
    entryId: string,
    change: SessionEntryChange,
  ): Promise<SessionResult>;
}

export const REQUEST_TEXT_MAX = 20_000;
const ENTRY_MAX = REQUEST_TEXT_MAX;
const ENTRIES_MAX = 1_000;

export interface NewSession {
  operationId?: string;
  projectId: string;
  title: string;
  autoTitle?: boolean;
  objective?: string;
  /** a work session's completion criteria; a meeting refuses any. */
  criteria?: string[];
  corralId?: string | null;
  /** creates a meeting with these participants. */
  meeting?: MeetingConfig;
}

const CRITERIA_INVALID = `Completion criteria have up to ${SESSION_CRITERIA_MAX} lines of 1 to ${SESSION_CRITERION_MAX} characters.`;
const MEETING_CRITERIA = 'A meeting has no completion criteria.';

export function planSessionCreate(
  input: NewSession,
  context: { now: string; sessionId: string },
): SessionResult {
  const criteria = SessionCriteria.safeParse(input.criteria ?? []);
  if (!criteria.success) return { ok: false, error: 'invalid', message: CRITERIA_INVALID };
  if (input.meeting !== undefined && criteria.data.length)
    return { ok: false, error: 'invalid', message: MEETING_CRITERIA };
  const objective = (input.objective ?? '').trim();
  // A session may start from its purpose alone; the title is then its first line.
  const title = (input.title.trim() || objective.split('\n')[0]?.slice(0, 60) || '').trim();
  if (!title || title.length > SESSION_TITLE_MAX)
    return {
      ok: false,
      error: 'invalid',
      message: `A session title has 1 to ${SESSION_TITLE_MAX} characters.`,
    };
  if (objective.length > ENTRY_MAX)
    return { ok: false, error: 'invalid', message: 'The session purpose is too long.' };
  const meeting = input.meeting === undefined ? undefined : MeetingConfig.safeParse(input.meeting);
  if (meeting && !meeting.success)
    return { ok: false, error: 'invalid', message: 'The meeting participants are not valid.' };
  if (meeting && input.corralId)
    return { ok: false, error: 'invalid', message: 'A meeting does not run a chosen team.' };
  return {
    ok: true,
    session: {
      reviewPrOrigin: null,
      sessionId: context.sessionId,
      projectId: input.projectId,
      corralId: input.corralId ?? null,
      auto: null,
      title,
      autoTitle: input.autoTitle === true,
      objective,
      criteria: criteria.data,
      pinned: false,
      revision: 1,
      createdAt: context.now,
      updatedAt: context.now,
      archivedAt: null,
      autoStart: true,
      advisor: null,
      entries: [],
      ...(meeting ? { meeting: { config: meeting.data, rounds: [], queued: null } } : {}),
    },
  };
}

function currentEntryStart(start: SessionEntryStart): SessionEntryStart {
  return { ...start, choice: currentAutoModelChoice(start.choice) };
}

export function restoreSessionChoices(session: WorkSession): StoredWorkSession {
  return {
    ...session,
    reviewPrOrigin: session.reviewPrOrigin ?? null,
    auto: session.auto ? currentAutoModelChoice(session.auto) : null,
    entries: session.entries.map((entry) =>
      entry.start && (entry.state === 'queued' || entry.state === 'undelivered')
        ? { ...entry, start: currentEntryStart(entry.start) }
        : entry,
    ),
  };
}

export function planSessionUpdate(
  current: WorkSession | null,
  sessionId: string,
  change: SessionChange,
  now: string,
): SessionResult {
  if (!current)
    return { ok: false, error: 'not_found', message: `Session ${sessionId} does not exist.` };
  if (current.revision !== change.expectedRevision)
    return {
      ok: false,
      error: 'revision_conflict',
      message: `This session was changed elsewhere (revision ${current.revision}). Reload first.`,
    };
  if (change.autoStart !== undefined && typeof change.autoStart !== 'boolean')
    return { ok: false, error: 'invalid', message: 'autoStart is true or false.' };
  if (
    change.advisor !== undefined &&
    change.advisor !== null &&
    !SessionAdvisor.safeParse(change.advisor).success
  )
    return { ok: false, error: 'invalid', message: 'The advisor names one model profile.' };
  const auto = change.auto ? AutoModelChoice.safeParse(change.auto) : null;
  if (auto && !auto.success)
    return { ok: false, error: 'invalid', message: 'The auto model choice is not valid.' };
  if (
    change.meeting !== undefined &&
    (!current.meeting || !MeetingState.safeParse(change.meeting).success)
  )
    return { ok: false, error: 'invalid', message: 'Only a meeting keeps a valid meeting state.' };
  if (current.meeting && change.corralId)
    return { ok: false, error: 'invalid', message: 'A meeting does not run a chosen team.' };
  const criteria =
    change.criteria === undefined ? undefined : SessionCriteria.safeParse(change.criteria);
  if (criteria && !criteria.success)
    return { ok: false, error: 'invalid', message: CRITERIA_INVALID };
  if (current.meeting && criteria?.data.length)
    return { ok: false, error: 'invalid', message: MEETING_CRITERIA };
  const title = change.title?.trim();
  if (title !== undefined && (!title || title.length > SESSION_TITLE_MAX))
    return {
      ok: false,
      error: 'invalid',
      message: `A session title has 1 to ${SESSION_TITLE_MAX} characters.`,
    };
  const pinOnly =
    change.pinned !== undefined &&
    Object.entries(change).every(
      ([key, value]) => value === undefined || key === 'pinned' || key === 'expectedRevision',
    );
  return {
    ok: true,
    session: {
      ...current,
      ...(title !== undefined ? { title, autoTitle: false } : {}),
      ...(change.objective !== undefined ? { objective: change.objective.trim() } : {}),
      ...(criteria ? { criteria: criteria.data } : {}),
      ...(change.corralId !== undefined ? { corralId: change.corralId } : {}),
      ...(change.auto !== undefined ? { auto: auto?.data ?? null } : {}),
      ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
      ...(change.pinned && current.triage?.settled
        ? {
            triage: {
              ...current.triage,
              settled: false,
              resurfaced: { reason: 'manual' as const, at: now },
            },
          }
        : {}),
      ...(change.autoStart !== undefined ? { autoStart: change.autoStart } : {}),
      ...(change.advisor !== undefined
        ? { advisor: change.advisor ? SessionAdvisor.parse(change.advisor) : null }
        : {}),
      ...(change.meeting !== undefined ? { meeting: MeetingState.parse(change.meeting) } : {}),
      ...(change.archived === undefined
        ? {}
        : { archivedAt: change.archived ? (current.archivedAt ?? now) : null }),
      revision: current.revision + 1,
      updatedAt: pinOnly ? current.updatedAt : now,
    },
  };
}

/** A new entry at the end; entries are not revision-checked, they only append. */
export function planSessionEntry(
  current: WorkSession | null,
  sessionId: string,
  entry: NewSessionEntry,
  context: { now: string; entryId: string },
): SessionResult {
  if (!current)
    return { ok: false, error: 'not_found', message: `Session ${sessionId} does not exist.` };
  if (current.meeting)
    return { ok: false, error: 'invalid', message: 'A meeting takes messages through its rounds.' };
  if (
    entry.meetingHandoff &&
    (!MeetingHandoffOrigin.safeParse(entry.meetingHandoff).success || entry.intent !== 'next')
  )
    return {
      ok: false,
      error: 'invalid',
      message: 'A handoff requires a valid source and next intent.',
    };
  if (
    entry.harness !== undefined &&
    (!HarnessBindingRef.safeParse(entry.harness).success ||
      !['next', 'queue'].includes(entry.intent))
  )
    return {
      ok: false,
      error: 'invalid',
      message: 'work style requires a next request and a pinned revision',
    };
  if (
    entry.permissionMode !== undefined &&
    (!PermissionMode.safeParse(entry.permissionMode).success ||
      !['next', 'queue'].includes(entry.intent))
  )
    return { ok: false, error: 'invalid', message: 'permission mode requires a next request' };
  // Images and references are for a new run: a new request and a next request carry them.
  if (
    entry.images &&
    (!ImageAttachments.safeParse(entry.images).success || !['next', 'queue'].includes(entry.intent))
  )
    return {
      ok: false,
      error: 'invalid',
      message: 'images require valid immutable references and next or queue intent',
    };
  if (
    entry.references &&
    (!['next', 'queue'].includes(entry.intent) ||
      !Array.isArray(entry.references) ||
      entry.references.some(
        (reference) =>
          reference?.kind === 'text_attachment' || reference?.kind === 'image_attachment',
      ) ||
      !RunReferences.safeParse(entryStartReferences(entry)).success)
  )
    return {
      ok: false,
      error: 'invalid',
      message: 'references require a valid start list and next or queue intent',
    };
  if (
    entry.attachments &&
    (!validTextAttachments(entry.attachments) || !['next', 'queue'].includes(entry.intent))
  )
    return {
      ok: false,
      error: 'invalid',
      message: 'text attachments require valid immutable content and next or queue intent',
    };
  if (
    !RunInput.pick({ taskScope: true, verificationScope: true }).safeParse({
      taskScope: entry.taskScope,
      verificationScope: entry.verificationScope,
    }).success
  )
    return { ok: false, error: 'invalid', message: 'invalid request scope' };
  // Ultra was removed; a request naming it is refused, not run without it.
  if ('qualityPreset' in entry || 'ultra' in entry)
    return {
      ok: false,
      error: 'invalid',
      message: 'Ultra was removed; a request cannot choose it',
    };
  if (entry.refusal != null && !CommandError.safeParse(entry.refusal).success)
    return { ok: false, error: 'invalid', message: 'invalid refusal diagnostics' };
  const start = entry.start === undefined ? undefined : SessionEntryStart.safeParse(entry.start);
  if (start && (!start.success || !['next', 'queue'].includes(entry.intent)))
    return {
      ok: false,
      error: 'invalid',
      message: 'a start request requires a valid new or queued request',
    };
  // The server starts with the snapshot; it must not run another permission than the one chosen.
  if (start?.success && (start.data.permissionMode ?? null) !== (entry.permissionMode ?? null))
    return {
      ok: false,
      error: 'invalid',
      message: 'a start request has the same permission mode as its request',
    };
  if (
    entry.carriedFrom !== undefined &&
    (typeof entry.carriedFrom !== 'string' || !entry.carriedFrom || entry.intent !== 'queue')
  )
    return { ok: false, error: 'invalid', message: 'a carried request requires a queued request' };
  if (
    entry.afterSetup !== undefined &&
    (entry.afterSetup !== true || entry.intent !== 'queue' || entry.state !== 'queued')
  )
    return { ok: false, error: 'invalid', message: 'only a new queued request waits for setup' };
  if (entry.resend !== undefined && (!validResend(entry.resend) || entry.intent !== 'queue'))
    return {
      ok: false,
      error: 'invalid',
      message: 'a resend requires a queued request and a time',
    };
  if (
    entry.pullRequest !== undefined &&
    (entry.intent !== 'queue' ||
      !Number.isSafeInteger(entry.pullRequest.number) ||
      entry.pullRequest.number < 1 ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(entry.pullRequest.headSha))
  )
    return { ok: false, error: 'invalid', message: 'a PR wake requires a queued request' };
  const text = entry.text.trim();
  if (!text || text.length > ENTRY_MAX)
    return { ok: false, error: 'invalid', message: `A request has 1 to ${ENTRY_MAX} characters.` };
  if (
    entry.answerLayout !== undefined &&
    (!['next', 'queue'].includes(entry.intent) ||
      entry.attachments ||
      entry.images ||
      entry.references ||
      entry.meetingHandoff ||
      !readAnswerRequest(text, entry.answerLayout))
  )
    return { ok: false, error: 'invalid', message: 'Invalid layout for a recovered answer.' };
  if (entry.commandId) {
    const previous = current.entries.find((value) => value.commandId === entry.commandId);
    if (previous) {
      const identity = (value: NewSessionEntry) =>
        canonicalJson({
          intent: value.intent,
          text: value.text.trim(),
          answerLayout: value.answerLayout ?? null,
          runId: value.runId ?? null,
          executionId: value.executionId ?? null,
          attachments: value.attachments ?? [],
          images: value.images ?? [],
          references: value.references ?? [],
          ...(value.permissionMode ? { permissionMode: value.permissionMode } : {}),
          ...(value.harness ? { harness: value.harness } : {}),
          taskScope: value.taskScope ?? null,
          verificationScope: value.verificationScope ?? null,
          meetingHandoff: value.meetingHandoff ?? null,
          start: value.start ? currentEntryStart(value.start) : null,
          carriedFrom: value.carriedFrom ?? null,
          afterSetup: value.afterSetup ?? null,
          resend: value.resend ?? null,
        });
      return identity(previous) === identity(entry)
        ? { ok: true, session: current }
        : {
            ok: false,
            error: 'invalid',
            message: 'this request entry was already recorded with different content',
          };
    }
  }
  // A directive is carried once, however many times its end is reported.
  if (entry.carriedFrom && current.entries.some((value) => value.carriedFrom === entry.carriedFrom))
    return { ok: true, session: current };
  if (entry.resend && current.entries.some((value) => value.resend?.runId === entry.resend?.runId))
    return { ok: true, session: current };
  if (current.entries.length >= ENTRIES_MAX)
    return { ok: false, error: 'invalid', message: 'This session is full; start a new one.' };
  const nameFromRequest =
    current.autoTitle && (entry.intent === 'next' || entry.intent === 'queue');
  return {
    ok: true,
    session: {
      ...current,
      ...(nameFromRequest
        ? {
            title: Array.from(text.split('\n')[0] ?? text)
              .slice(0, 60)
              .join('')
              .trim(),
            autoTitle: false,
            revision: current.revision + 1,
          }
        : {}),
      updatedAt: context.now,
      entries: [
        ...current.entries,
        {
          entryId: context.entryId,
          intent: entry.intent,
          text,
          ...(entry.answerLayout ? { answerLayout: entry.answerLayout } : {}),
          createdAt: context.now,
          state: entry.state,
          runId: entry.runId ?? null,
          executionId: entry.executionId ?? null,
          detail: entry.detail ?? null,
          ...(entry.refusal ? { refusal: CommandError.parse(entry.refusal) } : {}),
          commandId: entry.commandId ?? null,
          ...(entry.meetingHandoff
            ? { meetingHandoff: MeetingHandoffOrigin.parse(entry.meetingHandoff) }
            : {}),
          ...(entry.auto ? { auto: entry.auto } : {}),
          ...(start?.success ? { start: start.data } : {}),
          ...(entry.carriedFrom ? { carriedFrom: entry.carriedFrom } : {}),
          ...(entry.afterSetup ? { afterSetup: true as const } : {}),
          ...(entry.resend
            ? {
                resend: {
                  of: entry.resend.of,
                  runId: entry.resend.runId,
                  notBefore: entry.resend.notBefore,
                },
              }
            : {}),
          ...(entry.pullRequest
            ? {
                pullRequest: {
                  number: entry.pullRequest.number,
                  headSha: entry.pullRequest.headSha,
                },
              }
            : {}),
          ...(entry.permissionMode ? { permissionMode: entry.permissionMode } : {}),
          ...(entry.harness ? { harness: HarnessBindingRef.parse(entry.harness) } : {}),
          ...(entry.taskScope ? { taskScope: entry.taskScope } : {}),
          ...(entry.verificationScope ? { verificationScope: entry.verificationScope } : {}),
          ...(entry.attachments?.length
            ? { attachments: JSON.parse(canonicalJson(entry.attachments)) as TextAttachment[] }
            : {}),
          ...(entry.images?.length
            ? { images: JSON.parse(canonicalJson(entry.images)) as ImageAttachment[] }
            : {}),
          ...(entry.references?.length
            ? { references: JSON.parse(canonicalJson(entry.references)) as RunReference[] }
            : {}),
        },
      ],
    },
  };
}

export function queuedEntriesInStartOrder(session: WorkSession): SessionEntry[] {
  const all = session.entries.filter((entry) => entry.state === 'queued');
  const queued = all.filter((entry) => !entry.goalContinuation);
  return [
    ...all.filter((entry) => entry.goalContinuation),
    ...queued.filter((entry) => entry.resend),
    ...queued.filter((entry) => !entry.resend && entry.carriedFrom),
    ...queued.filter((entry) => !entry.resend && !entry.carriedFrom && entry.afterSetup),
    ...queued.filter((entry) => !entry.resend && !entry.carriedFrom && !entry.afterSetup),
  ];
}

/**
 * The references a request's run starts with: what the person pointed at, then its text
 * attachments, then its images. The server and a screen start a saved request with this one
 * list, so the same command has the same body (features/composer-flow.md "합류 대상").
 */
export function entryStartReferences(
  entry: Pick<SessionEntry, 'references' | 'attachments' | 'images'>,
): RunReference[] {
  return [...(entry.references ?? []), ...(entry.attachments ?? []), ...(entry.images ?? [])];
}

/** The queued request the server starts next. */
export function nextQueuedEntry(session: WorkSession): SessionEntry | undefined {
  return queuedEntriesInStartOrder(session)[0];
}

/** A saved queue item has one start identity across tabs; model/history changes cannot clone it. */
export function queuedSessionCommandId(sessionId: string, entry: SessionEntry): string {
  return (
    entry.commandId ??
    `queue_${bytesToHex(
      sha256(
        utf8ToBytes(
          canonicalJson({
            sessionId,
            entryId: entry.entryId,
            text: entry.text,
            attachments: entry.attachments ?? [],
            permissionMode: entry.permissionMode ?? null,
          }),
        ),
      ),
    )}`
  );
}

export interface QueueSteeringOffer {
  entryRevision: string;
  reason: ReturnType<typeof queueSteeringIneligible> | 'attachment_limit' | 'entry_starting';
}

export function queueEntryRevision(entry: SessionEntry): string {
  return bytesToHex(sha256(utf8ToBytes(canonicalJson(entry))));
}

export function queueSteeringOffer(
  sessionId: string,
  entry: SessionEntry,
  startState: (
    commandId: string,
  ) => 'entry_started' | 'entry_starting' | 'entry_not_waiting' | null,
  maxAttachmentBytes: number,
): QueueSteeringOffer {
  const reason =
    startState(queuedSessionCommandId(sessionId, entry)) ?? queueSteeringIneligible(entry);
  const bytes = entry.attachments?.reduce((sum, attachment) => sum + attachment.bytes, 0) ?? 0;
  return {
    entryRevision: queueEntryRevision(entry),
    reason: reason ?? (bytes > maxAttachmentBytes ? 'attachment_limit' : null),
  };
}

function queueSteeringIneligible(entry: SessionEntry) {
  if (entry.steering?.status === 'accepted' || entry.steering?.status === 'delivered')
    return 'entry_claimed';
  if (entry.state === 'started') return 'entry_started';
  if (entry.state === 'dismissed' && entry.dismissal?.reason === 'edited') return 'entry_edited';
  if (entry.state === 'dismissed' && entry.dismissal?.reason === 'removed') return 'entry_removed';
  if (entry.intent !== 'queue' || entry.state !== 'queued') return 'entry_not_waiting';
  if (entry.images?.length) return 'images_not_supported';
  if (entry.references?.length) return 'references_not_supported';
  if (
    entry.goalContinuation ||
    entry.taskScope ||
    entry.verificationScope ||
    entry.start?.taskScope ||
    entry.start?.verificationScope ||
    entry.start?.startFrom ||
    entry.afterSetup ||
    entry.resend ||
    entry.meetingHandoff ||
    entry.pullRequest ||
    entry.harness ||
    entry.start?.harness ||
    entry.start?.invokedSkill ||
    entry.permissionMode ||
    entry.start?.permissionMode
  )
    return 'run_only_request';
  if (entry.text.length > STEER_TEXT_MAX) return 'text_limit';
  if (entry.attachments?.length && !validTextAttachments(entry.attachments))
    return 'invalid_attachments';
  return null;
}

export function planSessionEntryUpdate(
  current: WorkSession | null,
  sessionId: string,
  entryId: string,
  change: SessionEntryChange,
  now: string,
): SessionResult {
  if (!current)
    return { ok: false, error: 'not_found', message: `Session ${sessionId} does not exist.` };
  if (change.refusal != null && !CommandError.safeParse(change.refusal).success)
    return { ok: false, error: 'invalid', message: 'invalid refusal diagnostics' };
  if (
    change.dismissal != null &&
    (change.state !== 'dismissed' || !validDismissal(change.dismissal))
  )
    return { ok: false, error: 'invalid', message: 'a dismissal names who dismissed and why' };
  const entry = current.entries.find((e) => e.entryId === entryId);
  if (!entry)
    return { ok: false, error: 'not_found', message: `Session ${sessionId} has no ${entryId}.` };
  if (
    entry.intent === 'queue' &&
    entry.state !== 'queued' &&
    !(
      entry.state !== 'started' &&
      entry.steering?.status !== 'accepted' &&
      entry.steering?.status !== 'delivered' &&
      change.state === 'started' &&
      change.runId
    )
  ) {
    const same = (['state', 'runId', 'detail', 'refusal', 'auto', 'dismissal'] as const).every(
      (key) =>
        change[key] === undefined ||
        canonicalJson(change[key] ?? null) === canonicalJson(entry[key] ?? null),
    );
    return same
      ? { ok: true, session: current }
      : {
          ok: false,
          error: 'revision_conflict',
          message: 'The queued request already has a different outcome. Refresh the session.',
        };
  }
  return {
    ok: true,
    session: {
      ...current,
      updatedAt: now,
      entries: current.entries.map((e) => (e.entryId === entryId ? changedEntry(e, change) : e)),
    },
  };
}

function changedEntry(
  { dismissal, ...entry }: SessionEntry,
  change: SessionEntryChange,
): SessionEntry {
  const kept = change.dismissal ?? (change.state === 'dismissed' ? dismissal : undefined);
  return {
    ...entry,
    state: change.state,
    ...(change.runId !== undefined ? { runId: change.runId } : {}),
    ...(change.detail !== undefined ? { detail: change.detail } : {}),
    ...(change.refusal !== undefined
      ? { refusal: change.refusal ? CommandError.parse(change.refusal) : null }
      : {}),
    ...(change.auto !== undefined ? { auto: change.auto } : {}),
    ...(kept ? { dismissal: kept } : {}),
  };
}

export const sessionTitle = (session: WorkSession): SessionTitle => ({
  sessionId: session.sessionId,
  title: session.title,
  archivedAt: session.archivedAt,
  meeting: Boolean(session.meeting),
});

export function sortSessions<T extends WorkSession>(sessions: T[]): T[] {
  return [...sessions].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.sessionId.localeCompare(b.sessionId),
  );
}

const randomId = (prefix: string) =>
  `${prefix}_${(globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID().slice(0, 8)}`;

const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;

/** The default project as it exists before anyone renames it. */
export function defaultProject(now: string): ProjectSummary {
  return {
    projectId: DEFAULT_PROJECT_ID,
    name: '',
    description: '',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    pinnedAt: null,
  };
}

function checkProjectText(name: string | undefined, description: string | undefined) {
  if (name !== undefined && (name.length === 0 || name.length > NAME_MAX))
    return `A project name has 1 to ${NAME_MAX} characters.`;
  if (description !== undefined && description.length > DESCRIPTION_MAX)
    return `A project description has at most ${DESCRIPTION_MAX} characters.`;
  return null;
}

/** A new project, or why not. Names are trimmed; the same name may be used twice. */
export function planProjectCreate(
  input: { name: string; description?: string },
  context: { now: string; projectId: string },
): ProjectResult {
  const name = input.name.trim();
  const description = (input.description ?? '').trim();
  const problem = checkProjectText(name, description);
  if (problem) return { ok: false, error: 'invalid', message: problem };
  return {
    ok: true,
    project: {
      projectId: context.projectId,
      name,
      description,
      revision: 1,
      createdAt: context.now,
      updatedAt: context.now,
      archivedAt: null,
      pinnedAt: null,
    },
  };
}

export function planProjectUpdate(
  current: ProjectSummary | null,
  projectId: string,
  change: ProjectChange,
  now: string,
): ProjectResult {
  if (!current)
    return { ok: false, error: 'not_found', message: `Project ${projectId} does not exist.` };
  if (current.revision !== change.expectedRevision)
    return {
      ok: false,
      error: 'revision_conflict',
      message: `This project was changed elsewhere (revision ${current.revision}). Reload first.`,
    };
  if (change.archived && current.projectId === DEFAULT_PROJECT_ID)
    return { ok: false, error: 'invalid', message: 'The default project cannot be archived.' };
  const name = change.name?.trim();
  const description = change.description?.trim();
  const problem = checkProjectText(name, description);
  if (problem) return { ok: false, error: 'invalid', message: problem };
  return {
    ok: true,
    project: {
      ...current,
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(change.archived === undefined
        ? {}
        : { archivedAt: change.archived ? (current.archivedAt ?? now) : null }),
      revision: current.revision + 1,
      updatedAt: now,
    },
  };
}

/** Corrals are made in, and moved to, existing projects that are not archived. */
export function projectRefusal(
  project: ProjectSummary | null | undefined,
  projectId: string,
): SaveResult | null {
  if (project && !project.archivedAt) return null;
  return {
    ok: false,
    error: 'not_found',
    message: project ? `Project ${projectId} is archived.` : `Project ${projectId} does not exist.`,
  };
}

/** The same Corral in another project; revisions do not change. */
export function planMove(
  current: CorralRecord | null,
  corralId: string,
  projectId: string,
  now: string,
): SaveResult {
  if (!current)
    return { ok: false, error: 'not_found', message: `Corral ${corralId} does not exist.` };
  return {
    ok: true,
    record: { ...current, projectId, updatedAt: now },
    changed: { definition: false },
  };
}

/** Default first, then by name, then by id. */
export function sortProjects(projects: ProjectSummary[]): ProjectSummary[] {
  return [...projects].sort((a, b) =>
    a.projectId === DEFAULT_PROJECT_ID
      ? -1
      : b.projectId === DEFAULT_PROJECT_ID
        ? 1
        : Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)) ||
          a.name.localeCompare(b.name) ||
          a.projectId.localeCompare(b.projectId),
  );
}

/** The subset of Web Storage this repository needs; tests pass a Map-backed store. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'corral:v1:';
const INDEX_KEY = `${PREFIX}index`;
const PROJECTS_KEY = `${PREFIX}projects`;
const SESSIONS_KEY = `${PREFIX}sessions`;
const recordKey = (corralId: string) => `${PREFIX}corral:${corralId}`;
// Every saved definition revision stays readable: reference Teams and runs name one.
const revisionKey = (corralId: string, revision: number) =>
  `${PREFIX}definition:${corralId}:${revision}`;

const StoredRecord = z.strictObject({
  corralId: z.string().min(1),
  // Records saved before projects have none: they belong to the default project.
  projectId: z.string().min(1).default(DEFAULT_PROJECT_ID),
  name: z.string(),
  definition: CorralDefinitionDraft,
  definitionRevision: z.int().min(1),
  definitionHash: z.string(),
  updatedAt: z.string(),
});

const StoredCorralLimits = CorralDefinition.shape.limits
  .extend({
    maxModelCalls: z.unknown().optional(),
    maxOutputTokens: z.unknown().optional(),
    maxOutputTokensPerCall: z.unknown().optional(),
    modelTimeoutMs: z.unknown().optional(),
    runDeadlineMs: z.unknown().optional(),
  })
  .transform(
    ({
      maxModelCalls: _maxModelCalls,
      maxOutputTokens: _maxOutputTokens,
      maxOutputTokensPerCall: _maxOutputTokensPerCall,
      modelTimeoutMs: _modelTimeoutMs,
      runDeadlineMs: _runDeadlineMs,
      ...limits
    }) => limits,
  );
export const StoredCorralDefinitionDraft = CorralDefinitionDraft.extend({
  limits: StoredCorralLimits,
});
export const StoredCorralDefinition = CorralDefinition.extend({ limits: StoredCorralLimits });
const LegacyStoredRecord = StoredRecord.extend({ definition: StoredCorralDefinitionDraft });
const LegacyBrowserRecord = LegacyStoredRecord.extend({
  layout: z.unknown().optional(),
  layoutRevision: z.unknown().optional(),
}).transform(({ layout: _layout, layoutRevision: _layoutRevision, ...record }) => record);

/** Validates a stored record; storage adapters call it so bad rows fail loudly. */
export function parseCorralRecord(
  value: unknown,
  corralId: string,
  storage: 'sqlite' | 'browser' = 'sqlite',
): CorralRecord {
  const parsed = StoredRecord.safeParse(value);
  if (parsed.success) return parsed.data;
  const legacySchema = storage === 'browser' ? LegacyBrowserRecord : LegacyStoredRecord;
  const legacy = legacySchema.safeParse(value);
  if (!legacy.success) throw new Error(`Saved Corral ${corralId} cannot be read.`);
  return { ...legacy.data, definitionHash: definitionHash(legacy.data.definition) };
}

/**
 * The revision rules every repository applies: what a save produces from the
 * current record, or why it is refused. Pure, so every storage adapter means the same thing.
 */
export function planSave(
  current: CorralRecord | null,
  request: SaveRequest,
  context: {
    now: string;
    newCorralId: () => string;
    firstDefinitionHash: (corralId: string) => string | null;
  },
): SaveResult {
  const { createId, definition, expectedDefinitionRevision } = request;
  if (
    createId !== undefined &&
    (expectedDefinitionRevision !== null ||
      !CorralCreateId.safeParse(createId).success ||
      createId !== definition.id)
  ) {
    return {
      ok: false,
      error: 'validation_error',
      message: 'createId must match the draft’s Corral ID and is only valid on the first save.',
    };
  }
  if (expectedDefinitionRevision === null) {
    const projectId = request.projectId ?? DEFAULT_PROJECT_ID;
    if (createId === undefined || !current) {
      return planCreate(definition, createId ?? context.newCorralId(), context.now, projectId);
    }
    if (current.projectId === projectId) {
      const firstHash =
        current.definitionRevision === 1
          ? current.definitionHash
          : context.firstDefinitionHash(createId);
      if (firstHash === null) {
        return {
          ok: false,
          error: 'storage_unavailable',
          message: 'The first saved Corral revision cannot be read.',
        };
      }
      if (firstHash === definitionHash(definition)) {
        return { ok: true, record: current, changed: { definition: false } };
      }
    }
    return {
      ok: false,
      error: 'revision_conflict',
      message: 'This Corral ID already belongs to a different first save.',
    };
  }
  if (!current)
    return {
      ok: false,
      error: 'not_found',
      message: `Corral ${request.definition.id} does not exist.`,
    };
  if (current.definitionRevision !== request.expectedDefinitionRevision) {
    return {
      ok: false,
      error: 'revision_conflict',
      message: `This Corral was saved elsewhere (revision ${current.definitionRevision}). Reload before saving.`,
    };
  }
  const hash = definitionHash(request.definition);
  if (hash === current.definitionHash) {
    return { ok: true, record: current, changed: { definition: false } };
  }
  const record: CorralRecord = {
    ...current,
    name: request.definition.name,
    definition: request.definition,
    definitionRevision: current.definitionRevision + 1,
    definitionHash: hash,
    updatedAt: context.now,
  };
  return { ok: true, record, changed: { definition: true } };
}

/** A copy under a new id, starting again at revision 1. */
export function planDuplicate(
  source: CorralRecord | null,
  corralId: string,
  name: string,
  context: { now: string; newCorralId: () => string },
): SaveResult {
  if (!source)
    return { ok: false, error: 'not_found', message: `Corral ${corralId} does not exist.` };
  return planCreate(
    { ...source.definition, name },
    context.newCorralId(),
    context.now,
    source.projectId,
  );
}

function planCreate(
  definition: CorralDefinition,
  corralId: string,
  now: string,
  projectId: string,
): SaveResult {
  const owned = { ...definition, id: corralId };
  const record: CorralRecord = {
    corralId,
    projectId,
    name: owned.name,
    definition: owned,
    definitionRevision: 1,
    definitionHash: definitionHash(owned),
    updatedAt: now,
  };
  return { ok: true, record, changed: { definition: true } };
}

const StoredProject = z.strictObject({
  pinnedAt: z.string().nullable().optional(),
  projectId: z.string().min(1),
  name: z.string(),
  description: z.string(),
  revision: z.int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable(),
});

// Browsers and Node 24 both have Web Crypto; core does not compile against the DOM types.
const newProjectIdDefault = () =>
  `project_${(globalThis as unknown as { crypto: { randomUUID(): string } }).crypto.randomUUID().slice(0, 8)}`;

export function createKeyValueCorralRepository(
  store: KeyValueStore,
  options: {
    clock: Clock;
    newCorralId: () => string;
    newProjectId?: () => string;
    newSessionId?: () => string;
  },
): CorralRepository {
  const newSessionId = options.newSessionId ?? (() => randomId('session'));
  const readSessions = (): WorkSession[] => {
    const raw = store.getItem(SESSIONS_KEY);
    if (raw === null) return [];
    const parsed = safeJson(raw);
    if (!Array.isArray(parsed)) throw new Error('The saved session list cannot be read.');
    // Sessions saved before auto mode have no choice yet.
    // Sessions saved before autoStart start their queue, as new ones do.
    return (parsed as WorkSession[]).map((x) =>
      restoreSessionChoices({
        ...x,
        autoStart: x.autoStart ?? true,
        advisor: x.advisor ?? null,
      }),
    );
  };
  const findSession = (sessionId: string) =>
    readSessions().find((x) => x.sessionId === sessionId) ?? null;
  const writeSession = (result: SessionResult): SessionResult => {
    if (!result.ok) return result;
    try {
      const others = readSessions().filter((x) => x.sessionId !== result.session.sessionId);
      store.setItem(SESSIONS_KEY, JSON.stringify([...others, result.session]));
      return result;
    } catch (error) {
      return {
        ok: false,
        error: 'storage_unavailable',
        message: `Could not save: ${String(error)}`,
      };
    }
  };
  const newProjectId = options.newProjectId ?? newProjectIdDefault;
  // Projects live in one key; the default project exists even before anything is written.
  const readProjects = (): ProjectSummary[] => {
    const raw = store.getItem(PROJECTS_KEY);
    const parsed = raw === null ? [] : z.array(StoredProject).safeParse(safeJson(raw)).data;
    if (!parsed) throw new Error('The saved project list cannot be read.');
    return parsed.some((p) => p.projectId === DEFAULT_PROJECT_ID)
      ? parsed
      : [defaultProject(options.clock.nowIso()), ...parsed];
  };
  const writeProject = (project: ProjectSummary): ProjectResult => {
    try {
      const others = readProjects().filter((p) => p.projectId !== project.projectId);
      store.setItem(PROJECTS_KEY, JSON.stringify([...others, project]));
      return { ok: true, project };
    } catch (error) {
      return {
        ok: false,
        error: 'storage_unavailable',
        message: `Could not save: ${String(error)}`,
      };
    }
  };
  const findProject = (projectId: string) =>
    readProjects().find((p) => p.projectId === projectId) ?? null;
  const readIndex = (): string[] => {
    const raw = store.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed = z.array(z.string()).safeParse(safeJson(raw));
    if (!parsed.success) throw new Error('The saved Corral list cannot be read.');
    return parsed.data;
  };
  const read = (corralId: string): CorralRecord | null => {
    const raw = store.getItem(recordKey(corralId));
    return raw === null ? null : parseCorralRecord(safeJson(raw), corralId, 'browser');
  };
  const firstDefinitionHash = (corralId: string): string | null => {
    const raw = store.getItem(revisionKey(corralId, 1));
    if (raw === null) return null;
    const draft = StoredCorralDefinitionDraft.safeParse(safeJson(raw));
    return draft.success ? definitionHash(draft.data) : null;
  };
  const write = (record: CorralRecord, previous: CorralRecord | null = null): SaveResult | null => {
    try {
      if (previous) {
        const key = revisionKey(previous.corralId, previous.definitionRevision);
        if (store.getItem(key) === null) store.setItem(key, JSON.stringify(previous.definition));
      }
      store.setItem(
        revisionKey(record.corralId, record.definitionRevision),
        JSON.stringify(record.definition),
      );
      const index = readIndex();
      if (!index.includes(record.corralId))
        store.setItem(INDEX_KEY, JSON.stringify([...index, record.corralId]));
      // Publish the record last: a retry must not see success before history and list exist.
      store.setItem(recordKey(record.corralId), JSON.stringify(record));
      return null;
    } catch (error) {
      return {
        ok: false,
        error: 'storage_unavailable',
        message: `Could not save: ${String(error)}`,
      };
    }
  };

  const context = () => ({
    now: options.clock.nowIso(),
    newCorralId: options.newCorralId,
    firstDefinitionHash,
  });
  const persist = (result: SaveResult, previous: CorralRecord | null = null): SaveResult =>
    result.ok && result.changed.definition ? (write(result.record, previous) ?? result) : result;

  return {
    async list() {
      return readIndex()
        .map(read)
        .filter((r): r is CorralRecord => r !== null)
        .map((r) => ({
          corralId: r.corralId,
          projectId: r.projectId,
          name: r.name,
          definitionRevision: r.definitionRevision,
          nodeCount: r.definition.nodes.length,
          updatedAt: r.updatedAt,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
    },

    async get(corralId) {
      return read(corralId);
    },

    async getRevision(corralId, definitionRevision) {
      const current = read(corralId);
      if (current && definitionRevision > current.definitionRevision) return null;
      const raw = store.getItem(revisionKey(corralId, definitionRevision));
      if (raw !== null) return StoredCorralDefinition.safeParse(safeJson(raw)).data ?? null;
      return current?.definitionRevision === definitionRevision
        ? (CorralDefinition.safeParse(current.definition).data ?? null)
        : null;
    },

    async save(request) {
      if (request.expectedDefinitionRevision === null) {
        const projectId = request.projectId ?? DEFAULT_PROJECT_ID;
        const refused = projectRefusal(findProject(projectId), projectId);
        if (refused) return refused;
      }
      const current =
        request.expectedDefinitionRevision === null && request.createId === undefined
          ? null
          : read(request.definition.id);
      return persist(planSave(current, request, context()), current);
    },

    async duplicate(corralId, name) {
      return persist(planDuplicate(read(corralId), corralId, name, context()));
    },

    async remove(corralId) {
      store.removeItem(recordKey(corralId));
      store.setItem(INDEX_KEY, JSON.stringify(readIndex().filter((id) => id !== corralId)));
    },

    async listProjects() {
      return sortProjects(readProjects());
    },

    async createProject(input) {
      const planned = planProjectCreate(input, {
        now: options.clock.nowIso(),
        projectId: newProjectId(),
      });
      return planned.ok ? writeProject(planned.project) : planned;
    },

    async updateProject(projectId, change) {
      const planned = planProjectUpdate(
        findProject(projectId),
        projectId,
        change,
        options.clock.nowIso(),
      );
      return planned.ok ? writeProject(planned.project) : planned;
    },

    async listSessions(projectId) {
      return sortSessions(readSessions().filter((x) => x.projectId === projectId));
    },

    async listSessionTitles(projectId) {
      return sortSessions(readSessions().filter((x) => x.projectId === projectId)).map(
        sessionTitle,
      );
    },

    async getSession(sessionId) {
      return findSession(sessionId);
    },

    async createSession(input) {
      const refused = projectRefusal(findProject(input.projectId), input.projectId);
      if (refused && !refused.ok)
        return { ok: false, error: 'not_found', message: refused.message };
      return writeSession(
        planSessionCreate(input, { now: options.clock.nowIso(), sessionId: newSessionId() }),
      );
    },

    async updateSession(sessionId, change) {
      const session = findSession(sessionId);
      const at =
        session && Object.keys(change).every((key) => key === 'expectedRevision')
          ? session.updatedAt
          : options.clock.nowIso();
      return writeSession(planSessionUpdate(session, sessionId, change, at));
    },

    async addSessionEntry(sessionId, entry) {
      return writeSession(
        planSessionEntry(findSession(sessionId), sessionId, entry, {
          now: options.clock.nowIso(),
          entryId: randomId('entry'),
        }),
      );
    },

    async updateSessionEntry(sessionId, entryId, change) {
      return writeSession(
        planSessionEntryUpdate(
          findSession(sessionId),
          sessionId,
          entryId,
          change,
          options.clock.nowIso(),
        ),
      );
    },

    async moveCorral(corralId, projectId) {
      const refused = projectRefusal(findProject(projectId), projectId);
      if (refused) return refused;
      const moved = planMove(read(corralId), corralId, projectId, options.clock.nowIso());
      return moved.ok ? (write(moved.record) ?? moved) : moved;
    },
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
