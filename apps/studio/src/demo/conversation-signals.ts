import { ApiError } from '@corral/client';
import {
  type Clock,
  type CollaborationStatus,
  type CompletionRef,
  completionKey,
  type RunCompletionFact,
  type RunCompletionPage,
  type RunNotificationMode,
  type SessionReadState,
  type SessionTriageView,
} from '@corral/contracts';
import {
  type CorralRepository,
  decodeCompletionCursor,
  emptyCompletionBoundary,
  encodeCompletionCursor,
  laterCompletionBoundary,
  type RuntimeTransport,
  type SessionChange,
  type SessionResult,
  type WorkSession,
} from '@corral/core';

export function demoConversationSignals(
  repository: CorralRepository,
  transport: RuntimeTransport,
  clock: Pick<Clock, 'nowIso'>,
  active?: (id: string) => 'running' | 'cancelling' | undefined,
) {
  const visits = new Map<string, { openedAt: string; through: number }>();
  const triages = new Map<string, SessionTriageView>();
  const undos = new Map<
    string,
    { revision: number; previous: SessionTriageView | null; previousPinned: boolean }
  >();
  const facts: (RunCompletionFact & { at: string })[] = [];
  let tail = emptyCompletionBoundary;
  const positions = new Map<string, number>();
  let mode: RunNotificationMode = 'off',
    revision = 0,
    since = emptyCompletionBoundary;
  const identity = (fact: RunCompletionFact) => fact.runId ?? fact.roundId;
  const position = (fact: RunCompletionFact) => positions.get(completionKey(fact.runId ?? fact))!;
  function completed(fact: RunCompletionFact) {
    const key = completionKey(fact.runId ?? fact);
    if (positions.has(key)) return;
    const at = clock.nowIso();
    facts.push({ ...fact, at });
    tail = laterCompletionBoundary(tail, { at, ids: [identity(fact)] });
    positions.set(key, facts.length);
  }
  async function observe(selected?: WorkSession[]) {
    const runs = (await transport.listRuns()).toReversed();
    const sessions =
      selected ??
      (
        await Promise.all(
          (await repository.listProjects()).map((p) => repository.listSessions(p.projectId)),
        )
      ).flat();
    const listed = new Map(sessions.map((s) => [s.sessionId, s]));
    const ordinary = new Set<string>();
    const outcomes = new Map<string, 'succeeded' | 'failed'>();
    for (const { sessionId, meeting } of sessions) {
      for (const round of meeting?.rounds ?? []) {
        if (
          !round.collaboration ||
          (round.kind === 'synthesis' && round.completion === undefined && !round.stoppedAt)
        ) {
          for (const answer of round.answers) if (answer.runId) ordinary.add(answer.runId);
        } else if (round.kind === 'synthesis' && !round.stoppedAt && round.completion) {
          const { runId, outcome } = round.completion;
          if (runId) outcomes.set(runId, outcome);
          else if (round.basedOnRoundId)
            completed({ sessionId, runId: null, roundId: round.basedOnRoundId, outcome: 'failed' });
        }
      }
    }
    for (const { sessionId, runId, aside, status } of runs) {
      if (!sessionId || aside || !listed.has(sessionId)) continue;
      if (listed.get(sessionId)?.meeting && !ordinary.has(runId) && !outcomes.has(runId)) continue;
      const outcome = outcomes.get(runId) ?? status;
      if (outcome === 'succeeded' || outcome === 'failed') completed({ sessionId, runId, outcome });
    }
  }
  function read(id: string): SessionReadState {
    const visit = visits.get(id);
    const latest = facts.findLast((fact) => fact.sessionId === id);
    const seen = facts[(visit?.through ?? 0) - 1];
    return {
      openedAt: visit?.openedAt ?? null,
      seenRunId: seen?.runId ?? null,
      latestRunId: latest?.runId ?? null,
      ...(seen?.runId === null ? { seenRoundId: seen.roundId } : {}),
      ...(latest?.runId === null ? { latestRoundId: latest.roundId } : {}),
      unread: !!latest && position(latest) > (visit?.through ?? 0),
    };
  }
  function state(session: WorkSession) {
    const last = session.meeting?.rounds.at(-1);
    const result: CollaborationStatus | undefined =
      last?.kind !== 'synthesis'
        ? undefined
        : last.stoppedAt
          ? 'cancelled'
          : last.completion === null
            ? 'interrupted'
            : last.completion?.outcome;
    const collaborationStatus = active?.(session.sessionId) ?? result;
    return {
      readState: read(session.sessionId),
      ...(collaborationStatus ? { collaborationStatus } : {}),
    };
  }
  const withRead = (session: WorkSession) => ({
    ...session,
    ...(triages.has(session.sessionId) ? { triage: triages.get(session.sessionId)! } : {}),
    ...state(session),
  });
  const conflict = () => new ApiError(409, 'REVISION_CONFLICT', 'Reload the conversation');
  async function current(id: string, expectedRevision: number) {
    const session = await repository.getSession(id);
    if (!session) throw new ApiError(404, 'TARGET_NOT_FOUND', 'Conversation not found');
    if (session.revision !== expectedRevision) throw conflict();
    return session;
  }
  async function advance(id: string, expectedRevision: number, pinned: boolean) {
    const result = await repository.updateSession(id, { expectedRevision, pinned });
    if (!result.ok) {
      if (result.error === 'not_found') throw new ApiError(404, 'TARGET_NOT_FOUND', result.message);
      throw conflict();
    }
    return result.session.revision;
  }
  return {
    sessionReads: {
      async updateSession(id: string, change: SessionChange): Promise<SessionResult> {
        const result = await repository.updateSession(id, change);
        if (!result.ok) return result;
        const previous = triages.get(id);
        if (change.pinned && previous?.settled)
          triages.set(id, {
            ...previous,
            settled: false,
            resurfaced: { reason: 'manual', at: clock.nowIso() },
          });
        undos.delete(id);
        return { ...result, session: withRead(result.session) };
      },
      async listSessions(projectId: string) {
        const sessions = await repository.listSessions(projectId);
        if (sessions.length) await observe(sessions);
        return sessions.map(withRead);
      },
      async getSession(id: string) {
        const session = await repository.getSession(id);
        if (!session) return null;
        await observe([session]);
        return withRead(session);
      },
    },
    async sessionTriage(projectId?: string) {
      const rows = await Promise.all(
        [...triages].map(async ([sessionId, triage]) => {
          const session = await repository.getSession(sessionId);
          return session && !session.archivedAt && (!projectId || session.projectId === projectId)
            ? [{ sessionId, revision: session.revision, updatedAt: session.updatedAt, triage }]
            : [];
        }),
      );
      return rows.flat();
    },
    async sessionSidebar(projectId?: string) {
      const all = await repository.listProjects();
      if (projectId && !all.some((p) => p.projectId === projectId))
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'Project not found');
      const projects = all.filter(
        (p) => !p.archivedAt && (!projectId || p.projectId === projectId),
      );
      const sessions = (
        await Promise.all(projects.map((p) => repository.listSessions(p.projectId)))
      ).flat();
      await observe(sessions);
      return sessions
        .filter((s) => !s.archivedAt)
        .map((s) => ({
          sessionId: s.sessionId,
          revision: s.revision,
          ...state(s),
        }));
    },
    async markSessionOpened(id: string, ref: CompletionRef | null) {
      const session = await repository.getSession(id);
      if (!session) throw new ApiError(404, 'TARGET_NOT_FOUND', 'Conversation not found');
      await observe([session]);
      const through = ref ? positions.get(completionKey(ref)) : 0;
      if (through === undefined || (through > 0 && facts[through - 1]?.sessionId !== id))
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'Completed Run not found');
      visits.set(id, {
        openedAt: clock.nowIso(),
        through: Math.max(through, visits.get(id)?.through ?? 0),
      });
      return read(id);
    },
    async markSessionUnread(id: string, ref: CompletionRef) {
      const session = await repository.getSession(id);
      if (!session) throw new ApiError(404, 'TARGET_NOT_FOUND', 'Conversation not found');
      await observe([session]);
      const through = positions.get(completionKey(ref));
      if (!through || facts[through - 1]?.sessionId !== id)
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'Completed Run not found');
      const visit = visits.get(id);
      if (visit && visit.through >= through) {
        const previous = facts.slice(0, through - 1).findLast((f) => f.sessionId === id);
        visits.set(id, { ...visit, through: previous ? position(previous) : 0 });
      }
      return read(id);
    },
    async settleSession(
      id: string,
      { settled, expectedRevision }: { settled: boolean; expectedRevision: number },
    ) {
      const session = await current(id, expectedRevision);
      const previous = triages.get(id) ?? session.triage ?? null;
      if (previous?.settled === settled) return previous;
      const revision = await advance(id, expectedRevision, settled ? false : session.pinned);
      const at = clock.nowIso();
      const triage: SessionTriageView = settled
        ? { settled, reason: 'manual', settledAt: at }
        : { ...previous, settled, resurfaced: { reason: 'manual', at } };
      triages.set(id, triage);
      if (settled) {
        undos.set(id, { revision, previous, previousPinned: session.pinned });
        return { ...triage, undoRevision: revision };
      }
      undos.delete(id);
      return triage;
    },
    async undoSessionSettle(id: string, expectedRevision: number) {
      await current(id, expectedRevision);
      const token = undos.get(id);
      if (!token || token.revision !== expectedRevision) throw conflict();
      const revision = await advance(id, expectedRevision, token.previousPinned);
      if (token.previous) triages.set(id, token.previous);
      else triages.delete(id);
      undos.delete(id);
      return { revision, triage: token.previous };
    },
    async runNotificationSettings() {
      return { mode, revision };
    },
    async setRunNotificationMode(next: RunNotificationMode, expectedRevision: number) {
      await observe();
      if (revision !== expectedRevision)
        throw new ApiError(409, 'REVISION_CONFLICT', 'Reload the notification setting');
      if (mode !== next) {
        if (mode === 'off') since = tail;
        mode = next;
        revision++;
      }
      return { mode, revision };
    },
    async runCompletions(
      after?: string,
      options?: { inApp?: boolean },
    ): Promise<RunCompletionPage> {
      const given = after === undefined ? emptyCompletionBoundary : decodeCompletionCursor(after);
      if (!given) throw new ApiError(400, 'SCHEMA_INVALID', 'Invalid completion cursor');
      await observe();
      const osStart = laterCompletionBoundary(given, since);
      const page: RunCompletionPage = {
        mode,
        cursor: encodeCompletionCursor(laterCompletionBoundary(osStart, tail)),
        facts: [],
        ...(options?.inApp ? { inAppFacts: [] } : {}),
      };
      if (after === undefined || (mode === 'off' && !options?.inApp)) return page;
      const start = options?.inApp ? given : osStart;
      const known = new Set(start.ids);
      const fresh = facts.filter(
        (fact) =>
          fact.at > (start.at ?? '') || (fact.at === start.at && !known.has(identity(fact))),
      );
      const active = new Set(
        (await repository.listProjects()).filter((p) => !p.archivedAt).map((p) => p.projectId),
      );
      const visible = await Promise.all(
        fresh.map(async (fact) => {
          const session = await repository.getSession(fact.sessionId);
          return session && !session.archivedAt && active.has(session.projectId) ? [fact] : [];
        }),
      );
      const osKnown = new Set(osStart.ids);
      for (const { at, ...fact } of visible.flat()) {
        page.inAppFacts?.push(fact);
        if (
          page.mode !== 'off' &&
          (at > (osStart.at ?? '') || (at === osStart.at && !osKnown.has(identity(fact))))
        )
          page.facts.push(fact);
      }
      return page;
    },
  };
}
