import { statSync } from 'node:fs';
import type { RecoveryDecision, RecoveryReason, RunRecovery } from '@corral/contracts';
import { TERMINAL_EXECUTION_STATUSES } from '@corral/contracts';
import type { InterruptedWork, RestartContinuations, StoredRun, WorkSession } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { externalWorkerUnconfirmed } from './session-branches.ts';

export class RunContinuations implements RestartContinuations {
  private readonly db: Db;
  private readonly session: (id: string) => WorkSession | null;
  private readonly protectedRuns: () => readonly string[];
  private closed = false;
  readonly dispatch: RestartContinuations['dispatch'];

  constructor(
    db: Db,
    session: (id: string) => WorkSession | null,
    protectedRuns: () => readonly string[],
    admitting: () => boolean,
    dispatch: RestartContinuations['dispatch'],
  ) {
    this.db = db;
    this.session = session;
    this.protectedRuns = protectedRuns;
    const active = () => !this.closed && admitting() && db.open;
    this.dispatch = ({ sourceRunId, run }) => {
      if (!active() || this.pending(sourceRunId)[0]?.automaticReason === undefined) return;
      dispatch({
        sourceRunId,
        async run() {
          if (active()) await run();
        },
      });
    };
  }

  close() {
    this.closed = true;
  }

  settings() {
    const row = this.db
      .prepare<[], { enabled: number; revision: number }>(
        'SELECT enabled,revision FROM run_recovery_settings WHERE id=1',
      )
      .get()!;
    return { autoResumeInterruptedRuns: !!row.enabled, revision: row.revision };
  }

  set(enabled: boolean, revision: number) {
    const changed = this.db
      .prepare(
        'UPDATE run_recovery_settings SET enabled=?,revision=revision+1 WHERE id=1 AND revision=?',
      )
      .run(Number(enabled), revision);
    return changed.changes ? this.settings() : null;
  }

  private sessionReason(source: StoredRun): RecoveryReason | null {
    if (!this.settings().autoResumeInterruptedRuns) return 'disabled';
    if (!source.sessionId) return 'unsupported_interruption';
    const session = this.session(source.sessionId);
    if (!session) return 'target_gone';
    if (session.archivedAt) return 'conversation_archived';
    if (session.triage?.settled) return 'conversation_settled';
    if (session.entries.some((e) => e.resend?.runId === source.runId)) return 'retry_owned';
    if (
      this.db
        .prepare(`SELECT 1 FROM runs s JOIN runs r ON r.session_id=s.session_id AND r.rowid>s.rowid
      WHERE s.id=? AND json_extract(r.snapshot_json,'$.aside') IS NOT 1 LIMIT 1`)
        .get(source.runId) ||
      session.entries.some(
        (e) =>
          e.runId !== source.runId &&
          (e.intent === 'next' || e.intent === 'queue') &&
          e.state === 'queued' &&
          e.createdAt > source.snapshot.startedAt &&
          !e.resend,
      )
    )
      return 'superseded';
    return null;
  }

  capture(work: InterruptedWork, source: StoredRun) {
    const unconfirmed = source.projection.executionOrder.filter(
      (id) => !TERMINAL_EXECUTION_STATUSES.has(source.projection.executions[id]!.status),
    );
    const workerUnknown =
      work.trigger === 'server_restart' && externalWorkerUnconfirmed(source, unconfirmed);
    const reason =
      this.sessionReason(source) ?? work.reason ?? (workerUnknown ? 'admission_refused' : null);
    this.db
      .prepare(`INSERT OR IGNORE INTO run_interruptions(source_run_id,details_json,status)
      VALUES(?,?,'pending')`)
      .run(
        work.sourceRunId,
        JSON.stringify({ ...work, reason, sourceSeq: source.projection.lastSeq }),
      );
  }

  pending(id?: string): InterruptedWork[] {
    const query = "SELECT details_json FROM run_interruptions WHERE status='pending'";
    const records = id
      ? this.db
          .prepare(query + ' AND source_run_id=?')
          .pluck()
          .all(id)
      : this.db
          .prepare(query + ' ORDER BY rowid')
          .pluck()
          .all();
    return (records as string[]).map((text) => JSON.parse(text) as InterruptedWork);
  }

  read(id: string): RunRecovery | null {
    const row = this.db
      .prepare<[string], { decision_json: string | null; trigger: InterruptedWork['trigger'] }>(
        "SELECT decision_json,json_extract(details_json,'$.trigger') AS trigger FROM run_interruptions WHERE source_run_id=?",
      )
      .get(id);
    if (!row) return null;
    return row.decision_json
      ? (JSON.parse(row.decision_json) as RecoveryDecision)
      : { sourceRunId: id, trigger: row.trigger, status: 'pending' };
  }

  reason(source: StoredRun, trigger: InterruptedWork['trigger']): RecoveryReason | null {
    const reason = this.sessionReason(source);
    if (reason) return reason;
    if (trigger === 'server_restart' && this.protectedRuns().includes(source.runId))
      return 'admission_refused';
    const target = this.db
      .prepare<[string], { source: string | null; path: string | null }>(`SELECT t.source,
      CASE t.source WHEN 'worktree' THEN w.worktree_path WHEN 'pr_review' THEN w.worktree_path
        WHEN 'direct' THEN b.root_path WHEN 'none' THEN NULL ELSE coalesce(a.worktree_key,b.root_path) END AS path
      FROM runs r JOIN work_sessions s ON s.id=r.session_id
      LEFT JOIN result_run_targets t ON t.run_id=r.id
      LEFT JOIN workspace_bindings b ON b.project_id=s.project_id
        AND (t.target_json IS NULL OR b.id=json_extract(t.target_json,'$.bindingId'))
      LEFT JOIN session_worktrees w ON w.session_id=s.id AND w.binding_id=b.id AND w.removed_at IS NULL
        AND w.copy_generation=json_extract(t.target_json,'$.copyGeneration')
      LEFT JOIN workspace_access a ON a.owner_kind='run' AND a.owner_id=r.id WHERE r.id=?`)
      .get(source.runId);
    if (target?.source && target.source !== 'none' && !target.path) return 'target_gone';
    if (target?.path) {
      try {
        if (!statSync(target.path, { throwIfNoEntry: false })?.isDirectory()) return 'target_gone';
      } catch {
        return 'admission_refused';
      }
    }
    return null;
  }

  decide(decision: RecoveryDecision) {
    const successor = decision.status === 'continued' ? decision.successorRunId : null;
    const changed = this.db
      .prepare(`UPDATE run_interruptions SET status=?,successor_run_id=?,decision_json=?
      WHERE source_run_id=? AND status='pending'`)
      .run(decision.status, successor, JSON.stringify(decision), decision.sourceRunId);
    if (!changed.changes) throw new Error('interruption already decided');
  }
}
