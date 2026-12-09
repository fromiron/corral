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
  const owners = new Map<string, string>();
  const list = repository.listSessions.bind(repository),
    get = repository.getSession.bind(repository);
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
      owners.set(run.runId, run.sessionId);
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
  repository.listSessions = async (projectId) => {
    const [sessions] = await Promise.all([list(projectId), observe()]);
    return sessions.map(withRead);
  };
  repository.getSession = async (id) => {
    const session = await get(id);
    return session && withRead(session);
  };
  return {
    async sessionSidebar(projectId?: string) {
      const projects = projectId
        ? [projectId]
        : (await repository.listProjects()).filter((p) => !p.archivedAt).map((p) => p.projectId);
      const [sessions] = await Promise.all([
        Promise.all(projects.map((id) => list(id))),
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
      const session = await get(id);
      if (!session) throw new ApiError(404, 'TARGET_NOT_FOUND', 'Conversation not found');
      if (throughRunId && !positions.has(throughRunId)) {
        if (
          owners.get(throughRunId) !== id &&
          !session.entries.some((e) => e.runId === throughRunId)
        )
          await observe();
        if (
          owners.get(throughRunId) === id ||
          session.entries.some((e) => e.runId === throughRunId)
        ) {
          const snapshot = await transport.getSnapshot(throughRunId);
          completed(id, throughRunId, snapshot.projection.status);
        }
      }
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
      return {
        mode,
        cursor,
        facts:
          mode === 'off' || after === undefined
            ? []
            : facts.flatMap(({ at, ...fact }) =>
                at > (start.at ?? '') || (at === start.at && !known.has(fact.runId)) ? [fact] : [],
              ),
      };
    },
  };
}
