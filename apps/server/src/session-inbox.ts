import type { NeedsYouItem, RunEvent } from '@corral/contracts';
import { REQUEST_EVENT_TYPES, type RunProjection, requestWaits } from '@corral/core';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';

const terminalWriters = `
  SELECT a.session_id, 'uncertain_terminal' AS kind, NULL AS run_id, NULL AS detail,
    o.operation_id AS terminal_id, o.updated_at AS at, o.rowid AS position
  FROM workspace_access a INDEXED BY workspace_access_writer
  JOIN workbench_operations o ON a.owner_kind='user' AND a.owner_id=o.operation_id AND o.kind='terminal'
  JOIN session_worktrees w ON w.session_id=a.session_id AND w.copy_generation=a.copy_generation
    AND w.removed_at IS NULL
  JOIN listed s ON s.id=a.session_id
  JOIN workspace_bindings b ON b.id=w.binding_id AND b.project_id=s.project_id
  WHERE a.writer=1 AND a.state IN ('active','uncertain') AND a.state='uncertain'
    AND json_extract(o.target_json,'$.sessionId')=a.session_id
    AND json_extract(o.target_json,'$.copyGeneration')=a.copy_generation
    AND json_extract(o.target_json,'$.bindingId')=w.binding_id
    AND json_extract(o.target_json,'$.projectId')=s.project_id`;

const stoppedWork = `
  SELECT r.session_id, 'decision' AS kind, r.id AS run_id,
    CASE WHEN r.status='paused' THEN 'paused' END AS detail, NULL AS terminal_id,
    r.started_at AS at, r.rowid AS position
  FROM runs r JOIN listed s ON s.id=r.session_id
  WHERE r.status IN ('awaiting_user','paused') AND NOT coalesce(json_extract(r.snapshot_json,'$.aside'),0)`;

const unconfirmedOutcomes = `
  UNION ALL
  SELECT f.session_id, 'uncertain_write', NULL, CAST(count(*) AS TEXT), NULL, max(f.updated_at), 0
  FROM file_operations f JOIN listed s ON s.id=f.session_id
  WHERE f.state='uncertain' GROUP BY f.session_id
  UNION ALL ${terminalWriters}`;

export function inboxQuery({ terminalsOnly = false, shares = false } = {}) {
  const items = terminalsOnly
    ? terminalWriters
    : shares
      ? stoppedWork
      : stoppedWork + unconfirmedOutcomes;
  return `WITH listed AS (
    SELECT s.id,s.project_id,s.title FROM ${publishedWorkSessions} s
    JOIN projects p ON p.id=s.project_id AND p.archived_at IS NULL
    WHERE s.archived_at IS NULL AND (@sessionId IS NULL OR s.id=@sessionId)
      AND (@projectId IS NULL OR s.project_id=@projectId)
  ), items AS (${items})
  SELECT s.project_id AS projectId, s.id AS sessionId, s.title AS sessionTitle, i.kind,
    i.run_id AS runId, i.detail, i.terminal_id AS terminalId, i.at, i.position
  FROM items i JOIN listed s ON s.id=i.session_id`;
}

type InboxScope = {
  projectId?: string;
  sessionId?: string;
  terminalsOnly?: boolean;
  shares?: boolean;
};

function prepareInbox(db: Db, scope: InboxScope) {
  return db.prepare<
    Record<string, string | null>,
    Omit<NeedsYouItem, 'terminalId' | 'since'> & { terminalId: string | null; since: string }
  >(`
    SELECT projectId,sessionId,sessionTitle,kind,runId,detail,terminalId,at AS since FROM (${inboxQuery(scope)})
    ORDER BY projectId,sessionId,kind,position
  `);
}

const statements = new WeakMap<
  Db,
  Partial<Record<'terminals' | 'shared' | 'all', ReturnType<typeof prepareInbox>>>
>();

export function readInbox(db: Db, scope: InboxScope = {}): NeedsYouItem[] {
  let queries = statements.get(db);
  if (!queries) {
    queries = {};
    statements.set(db, queries);
  }
  const mode = scope.terminalsOnly ? 'terminals' : scope.shares ? 'shared' : 'all';
  queries[mode] ??= prepareInbox(db, scope);
  const rows = queries[mode].all({
    projectId: scope.projectId ?? null,
    sessionId: scope.sessionId ?? null,
  });
  return rows.map(({ terminalId, since, ...item }) => ({
    ...item,
    ...(terminalId ? { terminalId } : {}),
    ...(item.kind === 'decision' ? {} : { since }),
  }));
}

const requestTypes = REQUEST_EVENT_TYPES.map((type) => `'${type}'`).join(',');

export function readInboxWaits(db: Db, scope: InboxScope = {}) {
  const items = readInbox(db, scope);
  if (!items.some((item) => item.kind === 'decision')) return items;
  const projection = db.prepare<[string], { json: string }>(
    'SELECT projection_json AS json FROM runs WHERE id=?',
  );
  const requests = db.prepare<[string], { json: string }>(
    `SELECT event_json AS json FROM run_events WHERE run_id=? AND type IN (${requestTypes}) ORDER BY seq`,
  );
  const paused = db.prepare<[string], { at: string }>(`
    SELECT json_extract(event_json,'$.recordedAt') AS at FROM run_events
    WHERE run_id=? AND type='run.state_changed' AND json_extract(event_json,'$.payload.to')='paused'
    ORDER BY seq DESC LIMIT 1`);
  return items.map((item): NeedsYouItem => {
    if (item.kind !== 'decision' || !item.runId) return item;
    if (item.detail === 'paused') {
      const since = paused.get(item.runId)?.at;
      return since ? { ...item, since } : item;
    }
    const run = projection.get(item.runId);
    const events = requests.all(item.runId).map(({ json }) => JSON.parse(json) as RunEvent);
    const waiting = requestWaits(events, run ? (JSON.parse(run.json) as RunProjection) : null);
    return waiting ? { ...item, ...waiting } : item;
  });
}
