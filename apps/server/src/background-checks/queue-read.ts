import type { CheckQueueEntry, CheckQueueReason } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

export const directRunTree = (runId: string) => 'direct:' + runId;

export const isBaseCheck = (queue: 'q' | 'background_checks') =>
  `EXISTS (SELECT 1 FROM result_run_targets target WHERE target.run_id=${queue}.run_id AND target.end_tree<>${queue}.tree)`;

export const SHOWN_VERIFICATION = `json_extract(report_json,'$.owner.base') IS NOT 1 AND (coalesce(json_extract(report_json,'$.owner.kind'),'')!='background'
  OR id IN (SELECT verification_id FROM background_checks))`;

export const endCheckReports = `
  ranked_checks AS (
    SELECT t.run_id, v.command_id, v.id, v.state,
      CASE WHEN v.state='failed' AND json_extract(v.report_json,'$.state')='completed'
        AND json_extract(v.report_json,'$.verdict')='fail'
        THEN json_extract(v.report_json,'$.configRevision','$.fingerprint') END failed_launch,
      row_number() OVER (PARTITION BY t.run_id, v.command_id ORDER BY v.ended_at DESC NULLS FIRST, v.rowid DESC) n
    FROM targets t JOIN verifications v ON v.session_id=t.session_id AND v.tree=t.end_tree
    WHERE json_extract(v.report_json,'$.owner.base') IS NOT 1 AND (
      coalesce(json_extract(v.report_json,'$.owner.kind'),'manual')='manual'
      OR (json_extract(v.report_json,'$.owner.kind')='execution' AND json_extract(v.report_json,'$.owner.runId')=t.run_id)
      OR EXISTS (SELECT 1 FROM background_checks q WHERE q.session_id=t.session_id AND q.tree=t.end_tree
        AND q.verification_id=v.id AND q.state='done' AND NOT ${isBaseCheck('q')}))
  ), advised_checks AS (
    SELECT original.*, json_extract(c.value,'$.advisory') advisory
    FROM targets t JOIN runs r ON r.id=t.run_id
      JOIN work_requests w ON w.request_id=r.request_id
      JOIN json_each(w.record_json,'$.checks') c
      JOIN ranked_checks original ON original.run_id=t.run_id AND original.id=json_extract(c.value,'$.verificationId')
    WHERE json_extract(c.value,'$.runId')=t.run_id AND json_extract(c.value,'$.tree')=t.end_tree
      AND json_extract(c.value,'$.commandId')=original.command_id AND json_extract(c.value,'$.advisory') IS NOT NULL
      AND (json_extract(c.value,'$.advisory')='unavailable' OR
        (json_extract(c.value,'$.verdict')='fail' AND original.failed_launch=json_extract(c.value,'$.configRevision','$.fingerprint')))
  ), end_checks AS (
    SELECT c.run_id, c.id, c.state, c.n=1 latest, CASE WHEN c.id=a.id OR (
      a.advisory<>'unavailable' AND c.n<a.n AND c.failed_launch=a.failed_launch AND NOT EXISTS (
        SELECT 1 FROM ranked_checks intervening
        WHERE intervening.run_id=c.run_id AND intervening.command_id=c.command_id
          AND intervening.n BETWEEN c.n+1 AND a.n-1 AND intervening.failed_launch IS NOT a.failed_launch
      )) THEN a.advisory END advisory
    FROM ranked_checks c LEFT JOIN advised_checks a ON a.run_id=c.run_id AND a.command_id=c.command_id
  )`;

const MISSING_PREFIX = 'command_not_found:';

export function queueReason(reason: CheckQueueReason | null, missingCommand?: string) {
  return reason === 'command_not_found' && missingCommand
    ? MISSING_PREFIX + missingCommand
    : reason;
}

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
      WHERE q.session_id=? AND NOT ${isBaseCheck('q')} AND q.state!='done' AND q.tree IN (?, ?) ORDER BY q.rowid`,
    )
    .all(sessionId, endTree, runId === null ? null : directRunTree(runId))
    .map((entry) =>
      entry.reason?.startsWith(MISSING_PREFIX)
        ? {
            ...entry,
            reason: 'command_not_found',
            missingCommand: entry.reason.slice(MISSING_PREFIX.length),
          }
        : entry,
    );
}
