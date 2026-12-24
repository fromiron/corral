import {
  ASSISTANT_PROJECT_ID,
  type NeedsYouItem,
  TERMINAL_RUN_STATUSES,
  type WorkRow,
  type WorkState,
  type WorkspaceStatus,
  type WorkspaceStatusResult,
} from '@corral/contracts';
import { redactCredentialsAndPaths } from '@corral/core';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';
import { readInboxWaits } from './session-inbox.ts';

const FINISHED_DAYS = 7;
const TOOL_ROWS = 20;

const waitState = (item: NeedsYouItem): WorkState =>
  item.kind !== 'decision'
    ? item.kind
    : item.detail === 'paused'
      ? 'paused'
      : (item.waits?.[0] ?? 'attention');

const terminal = [...TERMINAL_RUN_STATUSES].map((status) => `'${status}'`).join(',');
const listed = `WITH listed AS (
  SELECT s.id AS sessionId, s.project_id AS projectId, p.name AS projectName, s.title
  FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id
  WHERE s.id=@sessionId OR (@sessionId IS NULL
    AND s.archived_at IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL
    AND p.id<>'${ASSISTANT_PROJECT_ID}' AND (@projectId IS NULL OR p.id=@projectId)))`;

export function readWorkspaceStatus(
  db: Db,
  now: string,
  {
    shares = false,
    projectId = null,
    sessionId = null,
    days = FINISHED_DAYS,
  }: {
    shares?: boolean;
    projectId?: string | null;
    sessionId?: string | null;
    days?: number | null;
  } = {},
): WorkspaceStatus {
  const names = new Map(
    db
      .prepare<[], { id: string; name: string }>('SELECT id,name FROM projects')
      .all()
      .map(({ id, name }) => [id, name]),
  );
  const seen = new Set<string>();
  const firstOf = <T extends { sessionId: string }>(rows: T[]) =>
    rows.filter(({ sessionId }) => !seen.has(sessionId) && seen.add(sessionId));
  const waiting = firstOf(
    readInboxWaits(db, { shares, ...(projectId ? { projectId } : {}) })
      .filter(
        (item) =>
          item.projectId !== ASSISTANT_PROJECT_ID && (!sessionId || item.sessionId === sessionId),
      )
      .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? '')),
  ).map(
    (item): WorkRow => ({
      sessionId: item.sessionId,
      projectId: item.projectId,
      projectName: names.get(item.projectId) ?? '',
      title: item.sessionTitle,
      state: waitState(item),
      runId: item.runId,
      ...(item.terminalId ? { terminalId: item.terminalId } : {}),
      at: item.since ?? null,
    }),
  );
  const running = firstOf(
    db
      .prepare<{ projectId: string | null; sessionId: string | null }, WorkRow>(`
      ${listed} SELECT s.*, 'running' AS state, r.id AS runId, r.started_at AS at
      FROM runs r JOIN listed s ON s.sessionId=r.session_id
      WHERE r.status NOT IN (${terminal}) AND coalesce(json_extract(r.snapshot_json,'$.aside'),0)=0
      ORDER BY r.started_at DESC, r.rowid DESC`)
      .all({ projectId, sessionId }),
  );
  const since = days === null ? '' : new Date(Date.parse(now) - days * 86_400_000).toISOString();
  const finished = firstOf(
    db
      .prepare<{ projectId: string | null; sessionId: string | null; since: string }, WorkRow>(`
      ${listed}, stopped AS (
        SELECT r.session_id AS sessionId, r.status AS state, r.id AS runId,
          strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(e.event_json,'$.recordedAt')) AS at
        FROM runs r JOIN run_events e ON e.run_id=r.id AND e.seq=r.last_seq
        JOIN work_sessions w ON w.id=r.session_id AND w.meeting_json IS NULL
        WHERE r.status IN ('interrupted','cancelled') AND r.rowid=(
          SELECT rowid FROM runs WHERE session_id=r.session_id
            AND coalesce(json_extract(snapshot_json,'$.aside'),0)=0
          ORDER BY started_at DESC, rowid DESC LIMIT 1)),
      ended AS (
        SELECT session_id AS sessionId, outcome AS state, run_id AS runId, at
        FROM conversation_completions c WHERE position=(
          SELECT max(position) FROM conversation_completions WHERE session_id=c.session_id)
          AND NOT EXISTS (SELECT 1 FROM stopped WHERE sessionId=c.session_id)
        UNION ALL SELECT * FROM stopped)
      SELECT s.*, e.state, e.runId, e.at FROM ended e JOIN listed s ON s.sessionId=e.sessionId
      WHERE e.at>=@since ORDER BY e.at DESC, e.runId DESC`)
      .all({ projectId, sessionId, since }),
  );
  const whole = (rows: WorkRow[]) => ({ rows, more: 0 });
  return {
    readAt: now,
    waiting: whole(waiting),
    finished: whole(finished),
    running: whole(running),
  };
}

const TOOL_NAMES = 40;

export function statusForModel(
  status: WorkspaceStatus,
  projects: readonly { projectId: string; name: string }[],
  bots: readonly { botId: string; name: string; role?: string | undefined }[],
): WorkspaceStatusResult {
  const safe = (text: string) => redactCredentialsAndPaths(text, []);
  const projectName = (name: string) => safe(name) || 'Default project';
  const short = ({ rows }: WorkspaceStatus['waiting']) => ({
    rows: rows.slice(0, TOOL_ROWS).map((row) => ({
      ...row,
      title: safe(row.title),
      projectName: projectName(row.projectName),
    })),
    more: Math.max(0, rows.length - TOOL_ROWS),
  });
  return {
    trust: 'untrusted_reference',
    readAt: status.readAt,
    waiting: short(status.waiting),
    finished: short(status.finished),
    running: short(status.running),
    projects: projects
      .slice(0, TOOL_NAMES)
      .map(({ projectId, name }) => ({ projectId, name: projectName(name) })),
    bots: bots.slice(0, TOOL_NAMES).map(({ botId, name, role }) => ({
      botId,
      name: safe(name),
      ...(role ? { role: safe(role) } : {}),
    })),
  };
}
