import {
  type Clock,
  CommandError,
  type ComparisonOrigin,
  type DelegationOrigin,
  HarnessBindingRef,
  type ImageAttachment,
  ImageAttachments,
  MeetingConfig,
  MeetingHandoffOrigin,
  MeetingState,
  ModelChoice,
  PermissionMode,
  type QueueDeliveryFailure,
  type QueuedSteeringReceipt,
  RunInput,
  type RunReference,
  RunReferences,
  SESSION_TITLE_MAX,
  type SessionTriageView,
  STEER_TEXT_MAX,
  type TextAttachment,
  WorkOptions,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { validTextAttachments } from '../attachments.ts';
import { canonicalJson } from '../canonical-json.ts';
import { type AnswerLayout, readAnswerRequest } from '../interactions.ts';
import type { TransportSignal } from '../transport.ts';
import { type SessionResend, validResend } from '../usage-limit-resend.ts';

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
  'started' | 'queued' | 'sent' | 'refused' | 'undelivered' | 'dismissed';

export type SessionEntryDismissalReason =
  'removed' | 'edited' | 'another_run_ended' | 'newer_push' | 'base_changed' | 'watch_ended';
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
  /** The command it was sent as, so its receipt and message delivery can be looked up. */
  commandId?: string | null;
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
  sentFrom?: string;
}

export const SessionEntryStart = WorkOptions;
export type SessionEntryStart = WorkOptions;

export interface SessionEntryChange {
  state: SessionEntryState;
  runId?: string | null;
  detail?: string | null;
  refusal?: CommandError | null;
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
  choice: ModelChoice | null;
  title: string;
  /** The session still has a placeholder or first-request title and may be named automatically. */
  autoTitle?: boolean;
  objective: string;
  /** Completion criteria pinned to each request on admission. */
  criteria?: string[];
  pinned: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  triage?: SessionTriageView;
  /** Start queued work when the whole preceding request has ended. */
  autoStart: boolean;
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

/** Advisors run on managed models only, independently of the main agent's reasoning. */
export const SessionAdvisor = ModelChoice.pick({ modelProfile: true, reasoning: true });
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
  choice?: ModelChoice | null;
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
  start?: SessionEntryStart;
  carriedFrom?: string;
  afterSetup?: true;
  resend?: SessionResend;
  pullRequest?: { number: number; headSha: string };
  sentFrom?: string;
}

export interface SessionTitle {
  sessionId: string;
  title: string;
  archivedAt: string | null;
  meeting: boolean;
}

export interface CorralRepository {
  /** The default project first, then the rest by name; archived ones included. */
  listProjects(): Promise<ProjectSummary[]>;
  createProject(input: { name: string; description?: string }): Promise<ProjectResult>;
  updateProject(projectId: string, change: ProjectChange): Promise<ProjectResult>;
  /** Pinned first, then most recently active. */
  listSessions(projectId: string): Promise<WorkSession[]>;
  sessionInventory?(): Promise<SessionLocation[]>;
  navigationSessions?(): Promise<SessionNavigation[]>;
  listSessionTitles(projectId: string): Promise<SessionTitle[]>;
  getSession(sessionId: string): Promise<WorkSession | null>;
  createSession(input: NewSession): Promise<SessionResult>;
  updateSession(sessionId: string, change: SessionChange): Promise<SessionResult>;
  addSessionEntry(
    sessionId: string,
    entry: NewSessionEntry,
    signal?: TransportSignal,
  ): Promise<SessionResult>;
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
  choice?: ModelChoice | null;
  /** creates a meeting with these participants. */
  meeting?: MeetingConfig;
}

const CRITERIA_INVALID = `Completion criteria have up to ${SESSION_CRITERIA_MAX} lines of 1 to ${SESSION_CRITERION_MAX} characters.`;
const MEETING_CRITERIA = 'A meeting has no completion criteria.';

const SessionDefaults = z.object({
  choice: ModelChoice.nullish(),
});
const invalidDefaults = {
  ok: false,
  error: 'invalid',
  message: 'Invalid model selection.',
} as const;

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
  const defaults = SessionDefaults.safeParse(input);
  if (!defaults.success) return invalidDefaults;
  return {
    ok: true,
    session: {
      reviewPrOrigin: null,
      sessionId: context.sessionId,
      projectId: input.projectId,
      choice: defaults.data.choice ?? null,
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
    return { ok: false, error: 'invalid', message: 'Invalid advisor model or reasoning setting.' };
  const defaults = SessionDefaults.safeParse(change);
  if (!defaults.success) return invalidDefaults;
  if (
    change.meeting !== undefined &&
    (!current.meeting || !MeetingState.safeParse(change.meeting).success)
  )
    return { ok: false, error: 'invalid', message: 'Only a meeting keeps a valid meeting state.' };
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
      ...(change.choice !== undefined ? { choice: defaults.data.choice ?? null } : {}),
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

const entryIdentity = (value: NewSessionEntry) =>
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
    start: value.start ?? null,
    carriedFrom: value.carriedFrom ?? null,
    afterSetup: value.afterSetup ?? null,
    resend: value.resend ?? null,
  });

export function queueSubmissionRevision(sessionId: string, entry: NewSessionEntry): string {
  const input = entryIdentity({ ...entry, runId: null, executionId: null });
  return bytesToHex(sha256(utf8ToBytes(canonicalJson([sessionId, entry.commandId, input]))));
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
      message: 'harness selection requires a next request and a pinned revision',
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
  if (entry.sentFrom !== undefined && (!entry.sentFrom || entry.intent !== 'queue'))
    return { ok: false, error: 'invalid', message: 'outside work requires a queued request' };
  const text = entry.text.trim();
  if (!text || (!entry.meetingHandoff && text.length > ENTRY_MAX))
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
      const same =
        entry.intent === 'queue' && entry.state === 'queued' && !entry.runId && !entry.executionId
          ? queueSubmissionRevision(sessionId, previous) ===
            queueSubmissionRevision(sessionId, entry)
          : entryIdentity(previous) === entryIdentity(entry);
      return same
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
    current.autoTitle &&
    (entry.intent === 'next' || entry.intent === 'queue') &&
    !current.entries.some((existing) => existing.intent === 'next' || existing.intent === 'queue');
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
            autoTitle: entry.start?.mode === 'live' && !entry.start.choice.externalAgent,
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
          ...(entry.sentFrom ? { sentFrom: entry.sentFrom } : {}),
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
  const queued = session.entries.filter((entry) => entry.state === 'queued');
  return [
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
    entry.start?.goal ||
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
    const same = (['state', 'runId', 'detail', 'refusal', 'dismissal'] as const).every(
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

export function projectRefusal(
  project: ProjectSummary | null | undefined,
  projectId: string,
): { ok: false; error: 'not_found'; message: string } | null {
  if (project && !project.archivedAt) return null;
  return {
    ok: false,
    error: 'not_found',
    message: project ? `Project ${projectId} is archived.` : `Project ${projectId} does not exist.`,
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

const PREFIX = 'corral:chat:';
const PROJECTS_KEY = `${PREFIX}projects`;
const SESSIONS_KEY = `${PREFIX}sessions`;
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
    return parsed as WorkSession[];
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
  return {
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
      if (refused) return refused;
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
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
