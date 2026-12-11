import type { CheckQueueEntry } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

export const directRunTree = (runId: string) => 'direct:' + runId;

export const SHOWN_VERIFICATION = `(coalesce(json_extract(report_json,'$.owner.kind'),'')!='background'
  OR id IN (SELECT verification_id FROM background_checks))`;

export function readCheckQueue(
  db: Db,
  sessionId: string,
  runId: string | null,
  endTree: string | null,
): CheckQueueEntry[] {
  return db
    .prepare<[string, string | null, string | null], CheckQueueEntry>(
      `SELECT q.command_id commandId,
        coalesce(
          (SELECT json_extract(c.value,'$.name') FROM project_tool_revisions p, json_each(p.config_json,'$.checks') c
            WHERE p.project_id=s.project_id AND p.revision=q.config_revision
              AND json_extract(c.value,'$.id')=q.command_id LIMIT 1),
          (SELECT json_extract(v.command_json,'$.name') FROM verifications v
            WHERE v.session_id=q.session_id AND v.command_id=q.command_id ORDER BY v.rowid DESC LIMIT 1),
          q.command_id) name,
        q.state, q.reason, q.attempts
      FROM background_checks q JOIN work_sessions s ON s.id=q.session_id
      WHERE q.session_id=? AND q.state!='done' AND q.tree IN (?, ?) ORDER BY q.rowid`,
    )
    .all(sessionId, endTree, runId === null ? null : directRunTree(runId));
}
