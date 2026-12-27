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
import { isBaseCheck } from './background-checks/queue-read.ts';
import { recordedCopyApplication } from './files/effective-review-decisions.ts';
import { FILES_KEPT } from './pull-requests/block-inputs.ts';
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

type WorkResult = NonNullable<WorkRow['result']>;
type RecordedResult = Omit<WorkResult, 'unapplied'> & { runId: string; unapplied: number | null };

function finishedResults(db: Db, rows: WorkRow[]) {
  const ids = rows.flatMap(({ runId }) => (runId ? [runId] : []));
  if (!ids.length) return rows;
  const results = db
    .prepare<[string], RecordedResult>(`
    WITH targets AS (
      SELECT t.* FROM json_each(?) selected JOIN result_run_targets t ON t.run_id=selected.value
      WHERE t.end_confirmed=1 AND t.source<>'none'
    ), reports AS (
      SELECT t.run_id, v.command_id,
        CASE WHEN v.state='running' THEN 'waiting'
          WHEN v.state='failed' THEN 'fail'
          WHEN v.state='passed' THEN 'pass'
          ELSE 'partial' END standing,
        row_number() OVER (PARTITION BY t.run_id, v.command_id ORDER BY v.started_at DESC, v.rowid DESC) n
      FROM targets t JOIN verifications v ON v.session_id=t.session_id AND v.tree=t.end_tree
      WHERE json_extract(v.report_json,'$.owner.base') IS NOT 1 AND (
        coalesce(json_extract(v.report_json,'$.owner.kind'),'manual')='manual'
        OR (json_extract(v.report_json,'$.owner.kind')='execution' AND json_extract(v.report_json,'$.owner.runId')=t.run_id)
        OR EXISTS (SELECT 1 FROM background_checks q WHERE q.session_id=t.session_id AND q.tree=t.end_tree
          AND q.verification_id=v.id AND NOT ${isBaseCheck('q')}))
        AND NOT EXISTS (SELECT 1 FROM work_requests w, json_each(w.record_json,'$.checks') c
          WHERE w.session_id=t.session_id AND json_extract(c.value,'$.verificationId')=v.id
            AND json_extract(c.value,'$.advisory')='already_failing')
    ), checks AS (
      SELECT run_id, standing FROM reports WHERE n=1
      UNION ALL
      SELECT t.run_id, CASE WHEN q.state='skipped' THEN 'skipped' ELSE 'waiting' END
      FROM targets t JOIN background_checks q ON q.session_id=t.session_id AND q.tree=t.end_tree
      WHERE q.state<>'done' AND NOT ${isBaseCheck('q')}
    ), standing AS (
      SELECT run_id, CASE
        WHEN max(standing='fail') THEN 'fail'
        WHEN max(standing='waiting') THEN 'waiting'
        WHEN max(standing='partial') OR (max(standing='pass') AND max(standing='skipped')) THEN 'partial'
        WHEN max(standing='pass') THEN 'pass'
      END checks FROM checks GROUP BY run_id
    )
    SELECT t.run_id runId, standing.checks,
      CASE WHEN t.source='direct' AND json_extract(t.direct_json,'$.incomplete')=0
        AND json_array_length(t.direct_json,'$.files')>0 THEN json_array_length(t.direct_json,'$.files')
        WHEN t.start_tree=t.end_tree THEN 0
        WHEN p.run_id=t.run_id AND json_extract(p.input_json,'$.files.state')='ready'
          THEN coalesce(json_extract(p.input_json,'$.attempt.value.this.files'),
            CASE WHEN json_array_length(p.input_json,'$.files.value')<${FILES_KEPT}
              THEN json_array_length(p.input_json,'$.files.value') END)
      END changedFiles,
      CASE WHEN t.owner_unconfirmed=1 THEN NULL
        WHEN t.source='direct' AND json_extract(t.direct_json,'$.incomplete')=0
          AND json_array_length(t.direct_json,'$.files')>0 THEN 0
        WHEN t.source<>'worktree' OR t.end_tree IS NULL OR c.removed_at IS NOT NULL THEN NULL
        WHEN json_extract(s.triage_json,'$.settled') AND json_extract(s.triage_json,'$.reason') IN ('pr_merged','parent_merged') THEN 0
        WHEN c.original_tree IS NOT NULL THEN c.original_tree<>t.end_tree
        WHEN c.attempted_tree=t.end_tree THEN 1
      END unapplied
    FROM targets t JOIN work_sessions s ON s.id=t.session_id
    LEFT JOIN standing ON standing.run_id=t.run_id
    LEFT JOIN pr_block_inputs p ON p.session_id=t.session_id AND p.end_tree=t.end_tree
    LEFT JOIN ${recordedCopyApplication} c ON c.session_id=t.session_id
      AND c.copy_generation=json_extract(t.target_json,'$.copyGeneration')
  `)
    .all(JSON.stringify(ids));
  const byRun = new Map(
    results.map(({ runId, changedFiles, checks, unapplied }) => [
      runId,
      { changedFiles, checks, unapplied: unapplied === null ? null : Boolean(unapplied) },
    ]),
  );
  for (const row of rows) {
    const result = row.runId && byRun.get(row.runId);
    if (result) row.result = result;
  }
  const priority = (row: WorkRow) =>
    Number(row.result?.checks === 'fail' || row.result?.unapplied === true);
  return rows.sort((a, b) => priority(b) - priority(a));
}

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
    finished: whole(finishedResults(db, finished)),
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
