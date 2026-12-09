import { ApiError } from '@corral/client';
import type {
  Clock,
  RunCompletionFact,
  RunNotificationMode,
  SessionReadState,
} from '@corral/contracts';
import {
  type CorralRepository,
  decodeCompletionCursor,
  emptyCompletionBoundary,
  encodeCompletionCursor,
  laterCompletionBoundary,
  type RuntimeTransport,
  type WorkSession,
} from '@corral/core';

export function demoConversationSignals(
  repository: CorralRepository,
  transport: RuntimeTransport,
  clock: Pick<Clock, 'nowIso'>,
) {
  const visits = new Map<string, { openedAt: string; through: number }>();
  const facts: (RunCompletionFact & { at: string })[] = [];
  let tail = emptyCompletionBoundary;
  const positions = new Map<string, number>();
  let mode: RunNotificationMode = 'off',
    revision = 0,
    since = emptyCompletionBoundary;
  function completed(sessionId: string, runId: string, status: string) {
    if ((status === 'succeeded' || status === 'failed') && !positions.has(runId)) {
      const at = clock.nowIso();
      facts.push({ sessionId, runId, outcome: status, at });
      tail = laterCompletionBoundary(tail, { at, ids: [runId] });
      positions.set(runId, facts.length);
    }
  }
  async function observe() {
    for (const run of (await transport.listRuns()).toReversed()) {
      if (!run.sessionId || run.aside) continue;
      completed(run.sessionId, run.runId, run.status);
    }
  }
  function read(id: string): SessionReadState {
    const visit = visits.get(id);
    const latest = facts.findLast((fact) => fact.sessionId === id);
    return {
      openedAt: visit?.openedAt ?? null,
      seenRunId: facts[(visit?.through ?? 0) - 1]?.runId ?? null,
      latestRunId: latest?.runId ?? null,
      unread: !!latest && positions.get(latest.runId)! > (visit?.through ?? 0),
    };
  }
  const withRead = (session: WorkSession) => ({ ...session, readState: read(session.sessionId) });
  return {
    sessionReads: {
      async listSessions(projectId: string) {
        const sessions = await repository.listSessions(projectId);
        if (sessions.length) await observe();
        return sessions.map(withRead);
      },
      async getSession(id: string) {
        const session = await repository.getSession(id);
        if (!session) return null;
        await observe();
        return withRead(session);
      },
    },
    async sessionSidebar(projectId?: string) {
      const all = await repository.listProjects();
      if (projectId && !all.some((p) => p.projectId === projectId))
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'Project not found');
      const projects = all.filter(
        (p) => !p.archivedAt && (!projectId || p.projectId === projectId),
      );
      const [sessions] = await Promise.all([
        Promise.all(projects.map((p) => repository.listSessions(p.projectId))),
        observe(),
      ]);
      return sessions
        .flat()
        .filter((s) => !s.archivedAt)
        .map((s) => ({
          sessionId: s.sessionId,
          revision: s.revision,
          readState: read(s.sessionId),
        }));
    },
    async markSessionOpened(id: string, throughRunId: string | null) {
      const session = await repository.getSession(id);
      if (!session) throw new ApiError(404, 'TARGET_NOT_FOUND', 'Conversation not found');
      await observe();
      const through = throughRunId ? positions.get(throughRunId) : 0;
      if (through === undefined || (through > 0 && facts[through - 1]?.sessionId !== id))
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'Completed Run not found');
      visits.set(id, {
        openedAt: clock.nowIso(),
        through: Math.max(through, visits.get(id)?.through ?? 0),
      });
      return read(id);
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
    async runCompletions(after?: string) {
      const given = after === undefined ? emptyCompletionBoundary : decodeCompletionCursor(after);
      if (!given) throw new ApiError(400, 'SCHEMA_INVALID', 'Invalid completion cursor');
      await observe();
      const start = laterCompletionBoundary(given, since);
      const cursor = encodeCompletionCursor(laterCompletionBoundary(start, tail));
      const known = new Set(start.ids);
      if (mode === 'off' || after === undefined) return { mode, cursor, facts: [] };
      const fresh = facts.filter(
        (fact) => fact.at > (start.at ?? '') || (fact.at === start.at && !known.has(fact.runId)),
      );
      const active = new Set(
        (await repository.listProjects()).filter((p) => !p.archivedAt).map((p) => p.projectId),
      );
      const visible = await Promise.all(
        fresh.map(async ({ at: _at, ...fact }) => {
          const session = await repository.getSession(fact.sessionId);
          return session && !session.archivedAt && active.has(session.projectId) ? [fact] : [];
        }),
      );
      return { mode, cursor, facts: visible.flat() };
    },
  };
}
