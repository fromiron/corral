import {
  type CheckQueueEntry,
  type CheckQueueReason,
  type RunResultBundle,
  VerificationReport,
} from '@corral/contracts';
import { verificationReason } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';

const DIRECT_PREFIX = 'direct:';
const END_PREFIX = 'end:';
export const directRunTree = (runId: string) => DIRECT_PREFIX + runId;
export const repeatedRunTree = (runId: string) => END_PREFIX + runId;

export const resolvedChecks = `resolved_checks AS NOT MATERIALIZED (
  SELECT q.rowid seq, q.id, q.session_id, q.run_id, q.command_id, q.config_revision, q.fingerprint,
    q.state, q.reason, q.verification_id, q.attempts, q.enqueued_at, q.updated_at,
    CASE WHEN q.tree='${END_PREFIX}' || q.run_id THEN target.end_tree ELSE q.tree END tree
  FROM background_checks q LEFT JOIN result_run_targets target ON target.run_id=q.run_id
)`;

export const isBaseCheck = (queue: 'q' | 'prior' | 'shown' | 'background_checks') =>
  `EXISTS (SELECT 1 FROM result_run_targets target WHERE target.run_id=${queue}.run_id AND target.end_tree<>${queue}.tree)`;

export const SHOWN_VERIFICATION = `json_extract(report_json,'$.owner.kind') IS NOT 'direct_snapshot'
  AND json_extract(report_json,'$.owner.base') IS NOT 1 AND (coalesce(json_extract(report_json,'$.owner.kind'),'')!='background'
  OR id IN (SELECT verification_id FROM background_checks))`;

export const endCheckReports = `
  scoped_checks AS (
    SELECT t.run_id, v.command_id, v.id, v.state,
      CASE WHEN v.state='failed' AND json_extract(v.report_json,'$.state')='completed'
        AND json_extract(v.report_json,'$.verdict')='fail'
        THEN json_extract(v.report_json,'$.configRevision','$.fingerprint') END failed_launch,
      v.started_at, v.ended_at, v.rowid seq,
      q.config_revision IS NULL OR (
        q.config_revision IS json_extract(v.report_json,'$.configRevision')
        AND (q.fingerprint IS NULL OR q.fingerprint IS json_extract(v.report_json,'$.fingerprint'))
        AND (q.state<>'skipped' OR v.id IS q.verification_id OR (
          (q.fingerprint IS NOT NULL OR json_extract(v.report_json,'$.owner.kind') IS NOT 'background')
          AND (v.ended_at IS NULL OR v.ended_at>=q.updated_at)))
      ) matches_queue
    FROM targets t JOIN verifications v ON v.session_id=t.session_id AND v.tree=t.end_tree
    LEFT JOIN queued q ON q.run_id=t.run_id AND q.command_id=v.command_id AND q.n=1
    WHERE json_extract(v.report_json,'$.owner.kind') IS NOT 'direct_snapshot'
      AND json_extract(v.report_json,'$.owner.base') IS NOT 1 AND (
      coalesce(json_extract(v.report_json,'$.owner.kind'),'manual')='manual'
      OR (json_extract(v.report_json,'$.owner.kind')='execution' AND json_extract(v.report_json,'$.owner.runId')=t.run_id)
      OR EXISTS (SELECT 1 FROM resolved_checks shown WHERE shown.session_id=t.session_id AND shown.tree=t.end_tree
        AND shown.verification_id=v.id AND shown.state IN ('done','skipped')
        AND (q.state='skipped' OR q.fingerprint IS NULL OR shown.fingerprint=q.fingerprint)
        AND NOT ${isBaseCheck('shown')}))
  ), ranked_checks AS (
    SELECT *, row_number() OVER history n, matches_queue AND sum(matches_queue) OVER history=1 latest
    FROM scoped_checks
    WINDOW history AS (PARTITION BY run_id, command_id ORDER BY ended_at IS NULL DESC, started_at DESC, seq DESC)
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
    SELECT c.run_id, c.command_id, c.id, c.state, c.matches_queue, c.latest, CASE WHEN c.id=a.id OR (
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

export const endCheckQueue = `
  ${resolvedChecks},
  dropped_checks AS (
    SELECT DISTINCT t.run_id, t.session_id, json_extract(c.value,'$.commandId') command_id
    FROM targets t JOIN runs r ON r.id=t.run_id
      JOIN work_requests w ON w.request_id=r.request_id
      JOIN json_each(w.record_json,'$.checks') c
    WHERE (json_extract(c.value,'$.runId')=t.run_id OR json_extract(w.record_json,'$.currentRunId')=t.run_id)
      AND json_extract(c.value,'$.verdict')='unverified' AND json_extract(c.value,'$.advisory')='unavailable'
      AND json_extract(c.value,'$.verificationId') IS NULL
  ), queued AS (
    SELECT t.run_id, q.session_id, q.command_id, q.config_revision, q.fingerprint, q.updated_at, q.state, q.reason, q.attempts, q.seq,
      CASE WHEN q.state='skipped' THEN q.verification_id END verification_id,
      row_number() OVER (PARTITION BY t.run_id,q.command_id ORDER BY q.run_id=t.run_id DESC,q.seq DESC) n
    FROM targets t JOIN resolved_checks q ON q.session_id=t.session_id
      AND q.tree=coalesce(t.end_tree,'${DIRECT_PREFIX}' || t.run_id)
    LEFT JOIN run_check_revisions selected ON selected.run_id=t.run_id
    WHERE NOT ${isBaseCheck('q')} AND (t.run_id IS NULL OR q.config_revision=coalesce(selected.config_revision, (
      SELECT prior.config_revision FROM resolved_checks prior JOIN runs owner ON owner.id=prior.run_id
      WHERE prior.session_id=t.session_id AND prior.tree=q.tree AND NOT ${isBaseCheck('prior')}
        AND owner.rowid<=(SELECT rowid FROM runs WHERE id=t.run_id)
      ORDER BY owner.rowid DESC, prior.seq DESC LIMIT 1
    )))
  ), check_queue AS (
    SELECT q.*, q.state='skipped' AND d.command_id IS NOT NULL dropped
    FROM queued q LEFT JOIN dropped_checks d ON d.run_id=q.run_id AND d.command_id=q.command_id
    WHERE q.n=1 AND q.state<>'done'
    UNION ALL
    SELECT d.run_id, d.session_id, d.command_id, NULL, NULL, NULL, 'skipped', 'start_failed', 0, NULL, NULL, 1, 1
    FROM dropped_checks d WHERE NOT EXISTS (
      SELECT 1 FROM queued q WHERE q.run_id=d.run_id AND q.command_id=d.command_id
    )
  )`;

const checkName = `coalesce(
  (SELECT json_extract(c.value,'$.name') FROM project_tool_revisions p, json_each(p.config_json,'$.checks') c
    WHERE p.project_id=s.project_id AND p.revision=q.config_revision
      AND json_extract(c.value,'$.id')=q.command_id LIMIT 1),
  (SELECT json_extract(v.command_json,'$.name') FROM verifications v
    WHERE v.session_id=q.session_id AND v.command_id=q.command_id
      AND json_extract(v.report_json,'$.owner.kind') IS NOT 'direct_snapshot' ORDER BY v.rowid DESC LIMIT 1),
  q.command_id)`;

export function queuedCheckNames(db: Db, runId: string) {
  const rows = db
    .prepare<[string], { commandId: string; name: string }>(
      `WITH targets AS (SELECT run_id,session_id,end_tree FROM result_run_targets WHERE run_id=?), ${endCheckQueue}
       SELECT q.command_id commandId, ${checkName} name
       FROM queued q JOIN work_sessions s ON s.id=q.session_id WHERE q.n=1`,
    )
    .all(runId);
  return new Map(rows.map(({ commandId, name }) => [commandId, name]));
}

type QueueRecord = CheckQueueEntry & { dropped: number; verification_id: string | null };
function queueEntry({ dropped, verification_id, ...entry }: QueueRecord): CheckQueueEntry {
  return {
    ...entry,
    ...(verification_id ? { verificationId: verification_id } : {}),
    ...(dropped ? { advisory: 'unavailable' as const } : {}),
    ...(entry.reason?.startsWith(MISSING_PREFIX)
      ? {
          reason: 'command_not_found' as const,
          missingCommand: entry.reason.slice(MISSING_PREFIX.length),
        }
      : {}),
  };
}

export function skippedRunChecks(db: Db, runId: string) {
  return db
    .prepare<[string], QueueRecord>(
      `WITH targets AS (SELECT run_id,session_id,end_tree FROM result_run_targets WHERE run_id=?),
      ${endCheckQueue}, ${endCheckReports}
     SELECT q.command_id commandId, ${checkName} name, q.state, q.reason, q.attempts, q.dropped, q.verification_id
     FROM check_queue q JOIN work_sessions s ON s.id=q.session_id
     WHERE q.state='skipped' AND NOT EXISTS (
        SELECT 1 FROM end_checks c WHERE c.run_id=q.run_id AND c.command_id=q.command_id
          AND c.latest AND c.state IN ('running','passed','failed') AND c.advisory IS NOT 'unavailable'
     ) ORDER BY q.seq`,
    )
    .all(runId)
    .map(queueEntry);
}

export function readCheckQueue(
  db: Db,
  sessionId: string,
  runId: string | null,
  endTree: string | null,
): CheckQueueEntry[] {
  return db
    .prepare<[string, string | null, string | null], QueueRecord>(
      `WITH targets AS (SELECT ? session_id, ? run_id, ? end_tree), ${endCheckQueue}
       SELECT q.command_id commandId, ${checkName} name, q.state, q.reason, q.attempts, q.dropped, q.verification_id
       FROM check_queue q JOIN work_sessions s ON s.id=q.session_id ORDER BY q.seq`,
    )
    .all(sessionId, runId, endTree)
    .map(queueEntry);
}

export function readRunChecks(db: Db, sessionId: string, runId: string, tree: string | null) {
  const checkQueue = readCheckQueue(db, sessionId, runId, tree);
  const records = db
    .prepare<
      { sessionId: string; runId: string; tree: string | null },
      {
        name: string;
        report: string;
        advisory: RunResultBundle['checks'][number]['advisory'] | null;
        matchesQueue: number | null;
      }
    >(`WITH targets AS (SELECT @runId run_id, @sessionId session_id, @tree end_tree), ${endCheckQueue}, ${endCheckReports}
    SELECT json_extract(v.command_json,'$.name') name, json_set(v.report_json,'$.output.text','') report,
      c.advisory, c.matches_queue matchesQueue
    FROM verifications v LEFT JOIN end_checks c ON c.id=v.id
    WHERE v.session_id=@sessionId AND v.report_json IS NOT NULL AND json_extract(v.report_json,'$.owner.base') IS NOT 1
      AND json_extract(v.report_json,'$.owner.kind') IS NOT 'direct_snapshot'
      AND (c.id IS NOT NULL OR (json_extract(v.report_json,'$.owner.kind')='execution'
        AND json_extract(v.report_json,'$.owner.runId')=@runId))
    ORDER BY v.ended_at IS NULL, v.started_at, v.rowid`)
    .all({ sessionId, runId, tree });
  const checks: (Omit<RunResultBundle['checks'][number], 'qualifiesForRunEnd'> & {
    report: VerificationReport;
  })[] = [];
  for (const { name, report, advisory, matchesQueue } of records) {
    const r = VerificationReport.safeParse(JSON.parse(report)).data;
    if (!r) continue;
    const reason = verificationReason(r);
    checks.push({
      name,
      report: r,
      ...(advisory ? { advisory } : {}),
      verificationId: r.verificationId,
      commandId: r.commandId,
      configRevision: r.configRevision,
      fingerprint: r.fingerprint,
      tree: r.tree,
      state: r.state,
      verdict: r.verdict,
      ...(reason ? { reason } : {}),
      match: r.owner.kind === 'execution' && r.owner.runId === runId ? 'run' : 'end_tree',
      matchesFinalTree: r.tree === tree,
      ...(matchesQueue === 0 ? { matchesQueue: false as const } : {}),
    });
  }
  return { checks, checkQueue };
}
