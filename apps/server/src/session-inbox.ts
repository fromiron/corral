import type { NeedsYouItem } from '@corral/contracts';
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
  WHERE r.status IN ('awaiting_user','paused') AND NOT coalesce(json_extract(r.snapshot_json,'$.aside'),0)
  UNION ALL
  SELECT s.id, 'queued', NULL, NULL, NULL, json_extract(e.value,'$.createdAt'), e.key
  FROM listed s, json_each(s.entries_json) e WHERE json_extract(e.value,'$.state')='queued'
    AND (s.auto_start=0 OR NOT EXISTS (SELECT 1 FROM runs q WHERE q.session_id=s.id
      AND q.status NOT IN ('succeeded','failed','cancelled','interrupted')))
  UNION ALL
  SELECT f.session_id, 'uncertain_write', NULL, CAST(count(*) AS TEXT), NULL, max(f.updated_at), 0
  FROM file_operations f JOIN listed s ON s.id=f.session_id
  WHERE f.state='uncertain' GROUP BY f.session_id
  UNION ALL ${terminalWriters}`;

export function inboxQuery(terminalsOnly = false) {
  return `WITH listed AS (
    SELECT s.id,s.project_id,s.title,s.entries_json,s.auto_start FROM ${publishedWorkSessions} s
    JOIN projects p ON p.id=s.project_id AND p.archived_at IS NULL
    WHERE s.archived_at IS NULL AND (@sessionId IS NULL OR s.id=@sessionId)
      AND (@projectId IS NULL OR s.project_id=@projectId)
  ), items AS (${terminalsOnly ? terminalWriters : stoppedWork})
  SELECT s.project_id AS projectId, s.id AS sessionId, s.title AS sessionTitle, i.kind,
    i.run_id AS runId, i.detail, i.terminal_id AS terminalId, i.at, i.position
  FROM items i JOIN listed s ON s.id=i.session_id`;
}

export function readInbox(
  db: Db,
  scope: { projectId?: string; sessionId?: string; terminalsOnly?: boolean } = {},
): NeedsYouItem[] {
  const rows = db
    .prepare<
      Record<string, string | null>,
      Omit<NeedsYouItem, 'terminalId'> & { terminalId: string | null }
    >(`
    SELECT projectId,sessionId,sessionTitle,kind,runId,detail,terminalId FROM (${inboxQuery(scope.terminalsOnly)})
    ORDER BY projectId,sessionId,kind,position
  `)
    .all({ projectId: scope.projectId ?? null, sessionId: scope.sessionId ?? null });
  return rows.map(({ terminalId, ...item }) => (terminalId ? { ...item, terminalId } : item));
}
