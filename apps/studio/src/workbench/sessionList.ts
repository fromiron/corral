import type { SessionEvidenceView } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import type { ListedSession, RunSummary, WorkSession } from '@corral/core';
import { type Presence, runPresence, sessionGroupOf, sessionPresence } from '@corral/react';
import { type SessionNode, sessionTree } from './sessionOrder.ts';

/** Each session's newest run, by start time. */
export function latestRunsBySession(runs: readonly RunSummary[]) {
  const latest = new Map<string, RunSummary>();
  for (const run of runs) {
    if (!run.sessionId) continue;
    const seen = latest.get(run.sessionId);
    if (!seen || run.startedAt > seen.startedAt) latest.set(run.sessionId, run);
  }
  return latest;
}

export function latestSessionRun(
  session: Pick<WorkSession, 'sessionId'>,
  runs: readonly RunSummary[],
) {
  let latest: RunSummary | undefined;
  for (const run of runs)
    if (run.sessionId === session.sessionId && (!latest || run.startedAt > latest.startedAt))
      latest = run;
  return latest;
}

/** A run of the run list as it shows: the list carries no executions or open requests. */
export function listedRunPresence(run: Pick<RunSummary, 'status'>) {
  return runPresence(run, [], []);
}

function requestPresence(run: RunSummary, shown = listedRunPresence(run)): Presence {
  return shown.kind === 'succeeded' && run.work?.phase === 'needs_revision'
    ? { ...shown, tone: 'danger', glyph: 'failed', labelKey: 'state.needs_revision' }
    : shown;
}

type FollowedRuns = ReadonlyMap<string, Presence>;

function presenceOf(
  session: ListedSession,
  latest: RunSummary | undefined,
  terminal: boolean,
  followed?: FollowedRuns,
  draft = false,
) {
  if (session.collaborationStatus)
    return listedRunPresence({ status: session.collaborationStatus });
  const run = latest ? requestPresence(latest, followed?.get(latest.runId)) : null;
  return sessionPresence(run, {
    terminalAttention: terminal,
    hasContent:
      draft ||
      ('hasContent' in session
        ? session.hasContent
        : Boolean(
            session.entries.length ||
              session.objective ||
              session.meeting ||
              session.imported?.messageCount,
          )),
  });
}

/**
 * Each session's state by the presence rule (docs/specs/features/presence.md), before any exit
 * grace: the newest run's state, or `ready`/`empty` without a run.
 */
export function sessionPresences(
  sessions: readonly ListedSession[],
  runs: readonly RunSummary[],
  drafts?: ReadonlySet<string>,
): Map<string, Presence> {
  return new Map(
    [...sessionLiveStates(sessions, runs, undefined, drafts)].map(([id, live]) => [
      id,
      live.presence,
    ]),
  );
}

/** A session's live state and the run it is of (none without a run). */
export interface LivePresence {
  draft?: boolean;
  presence: Presence;
  runId: string | null;
  unheld?: boolean;
}

const startsNext = (session: ListedSession, listed: ReadonlySet<string>) =>
  'started' in session
    ? session.queued || session.started.some((id) => !listed.has(id))
    : session.autoStart &&
      session.entries.some(
        (entry) =>
          entry.state === 'queued' ||
          (entry.state === 'started' && entry.runId !== null && !listed.has(entry.runId)),
      );

/** `sessionPresences` with each state's run, which the exit grace keys its holds by. */
export function sessionLiveStates(
  sessions: readonly ListedSession[],
  runs: readonly RunSummary[],
  followed?: FollowedRuns,
  drafts?: ReadonlySet<string>,
): Map<string, LivePresence> {
  const latest = latestRunsBySession(runs);
  const listed = new Set(runs.map((run) => run.runId));
  return new Map(
    sessions.map((session) => {
      const run = latest.get(session.sessionId);
      const draft = !!drafts?.has(session.sessionId);
      return [
        session.sessionId,
        {
          presence: presenceOf(session, run, false, followed, draft),
          draft,
          runId: run?.runId ?? null,
          unheld: Boolean(run && followed?.has(run.runId) && !startsNext(session, listed)),
        },
      ];
    }),
  );
}

const ENDED_OR_NONE = new Set<Presence['kind']>([
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
  'ready',
  'empty',
]);

/** Whether a session's newest run has not ended yet. */
export function sessionRunOpen(presence: Pick<Presence, 'kind'>) {
  return !ENDED_OR_NONE.has(presence.kind);
}

type SessionAttention = Pick<NeedsYouItem, 'kind' | 'sessionId' | 'terminalId'>;

export function uncertainSessionTerminal(sessionId: string, items: readonly SessionAttention[]) {
  return items.find((item) => item.kind === 'uncertain_terminal' && item.sessionId === sessionId)
    ?.terminalId;
}

/**
 * A session's group without the inbox: a terminal to check, else the group of its state.
 * `shown` is the state the screen holds through the exit grace; without it, the live state.
 */
export function sessionListState(
  session: ListedSession,
  runs: readonly RunSummary[],
  attention: readonly SessionAttention[] = [],
  shown?: Presence,
) {
  const terminal = Boolean(uncertainSessionTerminal(session.sessionId, attention));
  return sessionGroupOf(
    shown ?? presenceOf(session, latestSessionRun(session, runs), terminal),
    terminal,
  );
}

/** The project Sessions tab's groups, in display order (docs/specs/workbench.md). */
export const SESSION_GROUPS = [
  'attention',
  'running',
  'ready',
  'completed',
  'cancelled',
  'empty',
  'settled',
] as const;
export type SessionGroupId = (typeof SESSION_GROUPS)[number];

type InboxKind = NeedsYouItem['kind'];

/**
 * Why a session needs attention: a terminal to check, the latest run's state that waits on the
 * person, or else a response item ('awaiting_user' stands for a decision, whose run waits).
 */
export type AttentionReason = 'uncertain_terminal' | 'awaiting_user' | 'paused' | 'uncertain_write';

export interface SessionGroupRow {
  draft: boolean;
  session: WorkSession;
  /** Why a row of the attention group is there, each once; else empty. */
  attention: AttentionReason[];
  state: Presence['kind'] | null;
  empty: boolean;
  children: SessionGroupRow[];
}

function attentionReasons(presence: Presence, has: ReadonlySet<InboxKind>): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  if (has.has('uncertain_terminal')) reasons.push('uncertain_terminal');
  // Without a terminal, only a state that waits on the person is in the attention group.
  if (sessionGroupOf(presence, false) === 'attention')
    reasons.push(presence.kind as AttentionReason);
  else {
    if (has.has('decision')) reasons.push('awaiting_user');
    if (has.has('uncertain_write')) reasons.push('uncertain_write');
  }
  return reasons;
}

/**
 * Each session in the first group whose rule it meets: something waits for the person, then a
 * run in progress, then the latest run (or none); a family sits in the first group any member
 * meets (docs/specs/features/sub-sessions.md). `shown` holds the states the screen keeps through
 * the exit grace; a session missing from it is live.
 */
export function sessionGroups(
  sessions: readonly WorkSession[],
  runs: RunSummary[],
  attention: readonly SessionAttention[],
  shown?: ReadonlyMap<string, Presence>,
  drafts?: ReadonlySet<string>,
): { id: SessionGroupId; rows: SessionGroupRow[]; count: number }[] {
  const live = sessionPresences(sessions, runs, drafts);
  const kinds = new Map<string, Set<InboxKind>>();
  for (const item of attention) {
    const seen = kinds.get(item.sessionId) ?? new Set<InboxKind>();
    seen.add(item.kind);
    kinds.set(item.sessionId, seen);
  }
  const own = (session: WorkSession) => {
    const has = kinds.get(session.sessionId) ?? new Set<InboxKind>();
    const presence = (shown?.get(session.sessionId) ?? live.get(session.sessionId)) as Presence;
    const state = sessionGroupOf(presence, has.has('uncertain_terminal'));
    const id: SessionGroupId =
      !session.archivedAt && session.triage?.settled
        ? 'settled'
        : state === 'attention' || has.size > 0
          ? 'attention'
          : state;
    return {
      id,
      kind: presence.kind,
      attention: id === 'attention' ? attentionReasons(presence, has) : [],
    };
  };
  const rank = (id: SessionGroupId) => SESSION_GROUPS.indexOf(id);
  const grouped = new Map<SessionGroupId, { rows: SessionGroupRow[]; count: number }>();
  const settled = (session: WorkSession) => !session.archivedAt && session.triage?.settled;
  for (const root of [
    ...sessionTree(sessions.filter((session) => !settled(session))),
    ...sessionTree(sessions.filter(settled)),
  ]) {
    let first: SessionGroupId = 'settled';
    let count = 0;
    type Built = {
      node: SessionNode<WorkSession>;
      mine: ReturnType<typeof own>;
      children: Built[];
    };
    const build = (node: SessionNode<WorkSession>): Built => {
      const mine = own(node.session);
      if (rank(mine.id) < rank(first)) first = mine.id;
      count += 1;
      return { node, mine, children: node.children.map(build) };
    };
    const built = build(root);
    const row = ({ node, mine, children }: Built): SessionGroupRow => ({
      session: node.session,
      draft: !!drafts?.has(node.session.sessionId),
      attention: mine.attention,
      state:
        mine.id === 'attention' ||
        (mine.id === first && (mine.id !== 'completed' || mine.kind === 'succeeded'))
          ? null
          : mine.kind,
      empty: mine.id === 'empty',
      children: children.map(row),
    });
    const group = grouped.get(first) ?? { rows: [], count: 0 };
    group.rows.push(row(built));
    group.count += count;
    grouped.set(first, group);
  }
  return SESSION_GROUPS.flatMap((id) => {
    const group = grouped.get(id);
    return group ? [{ id, ...group }] : [];
  });
}

/** A recorded fact a session row says (docs/specs/features/session-evidence.md). */
export type SessionFact =
  'checks_passed' | 'changed_after_checks' | 'approved' | 'changes_requested' | 'applied';

/**
 * What a session's latest check, decision and applying say on its row, in that order. Only the
 * good outcomes show: a failed check, a decision with writes after it and an applying that did
 * not finish are read in the result of the conversation's latest request, and a fact never
 * changes a session's group.
 */
export function sessionFacts(
  evidence: Pick<SessionEvidenceView, 'check' | 'decision' | 'integration'> | undefined,
): SessionFact[] {
  if (!evidence) return [];
  const facts: SessionFact[] = [];
  const { check, decision, integration } = evidence;
  if (check?.verdict === 'pass')
    facts.push(check.writesSince ? 'changed_after_checks' : 'checks_passed');
  if (decision && !decision.writesSince)
    facts.push(decision.decision === 'approved' ? 'approved' : 'changes_requested');
  if (integration === 'applied') facts.push('applied');
  return facts;
}
