import type {
  Clock,
  ProjectSessionTriage,
  SessionResurfaceReason,
  SessionSettleReason,
  SessionTriageView,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

type ObservationKind = 'pr_merged' | 'parent_merged' | 'pr_attention';
type Activity = { at: string; reason: SessionResurfaceReason };
type Evidence = { at: string; reason: Exclude<SessionSettleReason, 'manual'> };
interface SessionRow {
  revision: number;
  archived_at: string | null;
  triage_json: string | null;
  triage_watermark: string | null;
  triage_evidence_at: string | null;
}

export class SessionTriage {
  private readonly db: Db;
  private readonly clock: Clock;

  constructor(db: Db, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  private row(id: string) {
    return this.db
      .prepare(`
      SELECT revision, archived_at, triage_json, triage_watermark, triage_evidence_at
      FROM work_sessions WHERE id=?
    `)
      .get(id) as SessionRow | undefined;
  }

  read(id: string): SessionTriageView | null {
    const saved = this.row(id)?.triage_json;
    return saved ? (JSON.parse(saved) as SessionTriageView) : null;
  }

  observe(id: string, kind: ObservationKind, source: string, at: string) {
    this.db
      .prepare(`
      INSERT INTO session_triage_observations
      SELECT id, @kind, @source, @at FROM work_sessions WHERE id=@id
      ON CONFLICT(session_id, kind) DO UPDATE SET source=excluded.source, observed_at=excluded.observed_at
      WHERE excluded.source<>source AND excluded.observed_at>observed_at
    `)
      .run({ id, kind, source, at });
  }

  observePullRequestAttention(id: string, at: string) {
    const row = this.db
      .prepare(`
      SELECT number, head_sha, needs, remarks_now, review, conflicting, failed_checks_json
      FROM pull_request_watches WHERE session_id=? AND ended_at IS NULL AND needs IS NOT NULL
    `)
      .get(id);
    if (row) this.observe(id, 'pr_attention', JSON.stringify(row), at);
  }

  private evidence(id: string) {
    return this.db
      .prepare(`
      SELECT at, reason FROM (
        SELECT observed_at AS at, kind AS reason FROM session_triage_observations
        WHERE session_id=@id AND kind IN ('pr_merged', 'parent_merged')
        UNION ALL
        SELECT created_at, 'proof_approved' FROM (
          SELECT created_at, decision FROM review_decisions WHERE session_id=@id
          ORDER BY created_at DESC, rowid DESC LIMIT 1
        ) WHERE decision='approved'
      ) ORDER BY at DESC, reason LIMIT 1
    `)
      .get({ id }) as Evidence | undefined;
  }

  private activity(id: string, after: string) {
    return this.db
      .prepare(`
      SELECT at, reason FROM (
        SELECT json_extract(e.event_json,'$.recordedAt') AS at,
          CASE
            WHEN e.type IN ('user_input.requested','extension.ui_requested') THEN 'question'
            WHEN e.type IN ('approval.requested','approval.resolved') THEN 'approval'
            WHEN e.type='run.interrupted' OR
              (e.type='run.state_changed' AND json_extract(e.event_json,'$.payload.to')='failed')
              THEN 'failure'
            WHEN e.type='advice.admitted' OR
              (e.type='run.state_changed' AND json_extract(e.event_json,'$.payload.to')='awaiting_user')
              THEN 'attention'
            ELSE 'activity'
          END AS reason
        FROM runs r JOIN run_events e ON e.run_id=r.id
        WHERE r.session_id=@id AND json_extract(e.event_json,'$.recordedAt')>@after
        UNION ALL SELECT started_at, 'activity' FROM runs WHERE session_id=@id
        UNION ALL SELECT json_extract(entry.value,'$.createdAt'),
          CASE WHEN json_extract(entry.value,'$.pullRequest.number') IS NULL
            THEN 'activity' ELSE 'pr_attention' END
          FROM work_sessions s, json_each(s.entries_json) entry WHERE s.id=@id
        UNION ALL SELECT json_extract(round.value,'$.createdAt'), 'activity'
          FROM work_sessions s, json_each(s.meeting_json,'$.rounds') round WHERE s.id=@id
        UNION ALL SELECT observed_at, 'pr_attention' FROM session_triage_observations
          WHERE session_id=@id AND kind='pr_attention'
        UNION ALL SELECT updated_at, CASE state WHEN 'uncertain' THEN 'uncertain_write' ELSE 'failure' END
          FROM file_operations WHERE session_id=@id AND state IN ('uncertain', 'failed')
        UNION ALL SELECT f.updated_at, 'attention' FROM file_operations f
          JOIN session_worktrees w ON w.session_id=f.session_id AND w.removed_at IS NULL
          WHERE f.session_id=@id AND f.state='applied' AND f.created_at>coalesce(w.reviewed_at,'')
        UNION ALL SELECT op.updated_at, 'uncertain_terminal' FROM workbench_operations op
          JOIN workspace_access a ON a.owner_kind='user' AND a.owner_id=op.operation_id
          JOIN session_worktrees w ON w.session_id=a.session_id AND w.copy_generation=a.copy_generation
          WHERE a.session_id=@id AND w.removed_at IS NULL AND a.state='uncertain'
            AND op.kind='terminal' AND op.state='uncertain'
        UNION ALL SELECT ended_at, 'failure' FROM verifications
          WHERE session_id=@id AND state IN ('failed', 'error')
        UNION ALL SELECT updated_at, 'failure' FROM integrations
          WHERE session_id=@id AND state IN ('partial','conflict','failed')
        UNION ALL SELECT created_at, 'attention' FROM lsp_proposals
          WHERE session_id=@id AND state='pending'
        UNION ALL SELECT created_at, CASE decision WHEN 'approved' THEN 'approval' ELSE 'attention' END
          FROM review_decisions WHERE session_id=@id
      ) WHERE at>@after ORDER BY at DESC, reason='activity', reason LIMIT 1
    `)
      .get({ id, after }) as Activity | undefined;
  }

  private outstanding(id: string): boolean {
    return Boolean(
      this.db
        .prepare(`
      SELECT 1 WHERE EXISTS (
        SELECT 1 FROM runs WHERE session_id=@id AND status NOT IN ('succeeded','failed','cancelled','interrupted')
      ) OR EXISTS (
        SELECT 1 FROM work_sessions s, json_each(s.entries_json) entry
        WHERE s.id=@id AND json_extract(entry.value,'$.state')='queued'
      ) OR EXISTS (
        SELECT 1 FROM pull_request_watches WHERE session_id=@id AND ended_at IS NULL AND needs IS NOT NULL
      ) OR EXISTS (
        SELECT 1 FROM file_operations WHERE session_id=@id AND state='uncertain'
      ) OR EXISTS (
        SELECT 1 FROM workspace_access WHERE session_id=@id AND state='uncertain'
      ) OR EXISTS (
        SELECT 1 FROM lsp_proposals WHERE session_id=@id AND state='pending'
      )
    `)
        .get({ id }),
    );
  }

  private save(
    id: string,
    view: SessionTriageView,
    watermark: string,
    evidenceAt: string | null,
    updatedAt?: string,
  ) {
    this.db
      .prepare(`
      UPDATE work_sessions SET triage_json=?, triage_watermark=?, triage_evidence_at=?,
        revision=revision+1, updated_at=max(updated_at, coalesce(?, updated_at))
      WHERE id=?
    `)
      .run(JSON.stringify(view), watermark, evidenceAt, updatedAt ?? null, id);
  }

  set(id: string, settled: boolean, expectedRevision: number) {
    return this.db.transaction(() => {
      const row = this.row(id);
      if (!row) return { ok: false, error: 'TARGET_NOT_FOUND' } as const;
      if (row.revision !== expectedRevision)
        return { ok: false, error: 'REVISION_CONFLICT' } as const;
      const current = this.read(id);
      if (current?.settled === settled) return { ok: true, triage: current } as const;
      const now = this.clock.nowIso();
      const watermark = this.activity(id, now)?.at ?? now;
      const evidence = this.evidence(id);
      const triage: SessionTriageView = settled
        ? { settled, reason: evidence?.reason ?? 'manual', settledAt: now }
        : { ...current, settled, resurfaced: { reason: 'manual', at: now } };
      this.save(id, triage, watermark, evidence?.at ?? row.triage_evidence_at);
      return { ok: true, triage } as const;
    })();
  }

  refresh(id: string) {
    this.db.transaction(() => {
      const row = this.row(id);
      if (!row || row.archived_at) return;
      const current = this.read(id);
      const evidence = this.evidence(id);
      if (current?.settled && row.triage_watermark) {
        const activity = this.activity(id, row.triage_watermark);
        if (activity)
          this.save(
            id,
            { ...current, settled: false, resurfaced: activity },
            activity.at,
            evidence?.at ?? row.triage_evidence_at,
            activity.at,
          );
      } else if (
        evidence &&
        (!row.triage_evidence_at || evidence.at > row.triage_evidence_at) &&
        !this.outstanding(id) &&
        !this.activity(id, evidence.at)
      ) {
        const now = this.clock.nowIso();
        this.save(id, { settled: true, reason: evidence.reason, settledAt: now }, now, evidence.at);
      }
    })();
  }

  refreshList(projectId?: string) {
    const rows = this.db
      .prepare(`
      SELECT s.id FROM work_sessions s WHERE s.archived_at IS NULL
        AND (@projectId IS NULL OR s.project_id=@projectId)
        AND (
          json_extract(s.triage_json,'$.settled')=1 OR EXISTS (
            SELECT 1 FROM session_triage_observations o WHERE o.session_id=s.id
              AND o.kind IN ('pr_merged','parent_merged')
              AND o.observed_at>coalesce(s.triage_evidence_at,'')
          ) OR EXISTS (
            SELECT 1 FROM review_decisions d WHERE d.session_id=s.id AND d.decision='approved'
              AND d.created_at>coalesce(s.triage_evidence_at,'')
          )
        )
    `)
      .all({ projectId: projectId ?? null }) as { id: string }[];
    for (const row of rows) this.refresh(row.id);
  }

  list(projectId: string): ProjectSessionTriage[] {
    this.refreshList(projectId);
    const rows = this.db
      .prepare(`
      SELECT id AS sessionId,revision,updated_at AS updatedAt,triage_json
      FROM work_sessions WHERE project_id=? AND archived_at IS NULL AND triage_json IS NOT NULL
      ORDER BY id
    `)
      .all(projectId) as (Omit<ProjectSessionTriage, 'triage'> & { triage_json: string })[];
    return rows.map(({ triage_json, ...row }) => ({
      ...row,
      triage: JSON.parse(triage_json) as SessionTriageView,
    }));
  }
}
