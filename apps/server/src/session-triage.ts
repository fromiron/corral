import type {
  Clock,
  ProjectSessionTriage,
  SessionResurfaceReason,
  SessionSettleReason,
  SessionTriageView,
} from '@corral/contracts';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';
import {
  effectiveReviewDecisions,
  recordedCopyApplication,
} from './files/effective-review-decisions.ts';
import { inboxQuery, readInbox } from './session-inbox.ts';

type ObservationKind = Exclude<SessionSettleReason, 'manual' | 'proof_approved'>;
type Activity = { at: string; reason: SessionResurfaceReason };
type MergeEvidence = {
  at: string;
  reason: ObservationKind;
  source: string;
  copyGeneration: number;
};
type Evidence = MergeEvidence | { at: string; reason: 'proof_approved' };
type VerifyMerge = (
  id: string,
  target: { head: string; copyGeneration: number; reason: ObservationKind },
) => Promise<'current' | 'stale' | 'blocked'>;
interface SessionRow {
  revision: number;
  pinned: number;
  archived_at: string | null;
  triage_json: string | null;
  triage_watermark: string | null;
  triage_activity_watermark: number;
  triage_evidence_at: string | null;
}

const triageOf = (row: SessionRow | undefined): SessionTriageView | null =>
  row?.triage_json ? JSON.parse(row.triage_json) : null;

export class SessionTriage {
  private readonly selectSession;
  private readonly selectRefresh;
  private readonly selectTriage;
  private readonly selectEvidence;
  private readonly selectActivity;
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly undoable = new Map<string, SessionRow>();
  private readonly verifyMerge?: VerifyMerge;
  private readonly shares: boolean;

  constructor(db: Db, clock: Clock, verifyMerge?: VerifyMerge, shares = false) {
    this.db = db;
    this.clock = clock;
    this.verifyMerge = verifyMerge;
    this.shares = shares;
    this.selectEvidence = this.prepareEvidence();
    this.selectActivity = this.prepareActivity();
    this.selectRefresh = db.prepare<{ projectId: string | null }, { id: string }>(`
      SELECT s.id FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL
      WHERE s.archived_at IS NULL
        AND (@projectId IS NULL AND p.archived_at IS NULL OR s.project_id=@projectId)
        AND (
          json_extract(s.triage_json,'$.settled')=1 OR EXISTS (
            SELECT 1 FROM session_triage_observations o
            JOIN session_worktrees w ON w.session_id=o.session_id AND w.copy_generation=o.copy_generation
            WHERE o.session_id=s.id AND o.kind IN ('pr_merged','parent_merged') AND w.removed_at IS NULL
              AND o.observed_at>coalesce(s.triage_evidence_at,'')
          ) OR EXISTS (
            SELECT 1 FROM ${effectiveReviewDecisions} d WHERE d.session_id=s.id AND d.decision='approved'
              AND d.created_at>coalesce(s.triage_evidence_at,'')
          )
        )
    `);
    this.selectTriage = db.prepare<
      { projectId: string | null },
      Omit<ProjectSessionTriage, 'triage'> & { triage_json: string }
    >(`
      SELECT s.id AS sessionId,s.revision,s.updated_at AS updatedAt,s.triage_json
      FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL
      WHERE (@projectId IS NULL AND p.archived_at IS NULL OR s.project_id=@projectId)
        AND s.archived_at IS NULL AND s.triage_json IS NOT NULL
      ORDER BY s.id
    `);
    this.selectSession = db.prepare<[string], SessionRow>(`
      SELECT revision, pinned, archived_at, triage_json, triage_watermark, triage_activity_watermark,
        triage_evidence_at
      FROM work_sessions WHERE id=?
    `);
  }

  read(id: string): SessionTriageView | null {
    return triageOf(this.selectSession.get(id));
  }

  observe(id: string, kind: ObservationKind, source: string, at: string, generation: number) {
    this.db
      .prepare(`
      INSERT INTO session_triage_observations (session_id, kind, source, observed_at, copy_generation)
      SELECT session_id, @kind, @source, @at, copy_generation FROM session_worktrees
      WHERE session_id=@id AND copy_generation=@generation AND removed_at IS NULL
      ON CONFLICT(session_id, kind) DO UPDATE SET source=excluded.source,
        observed_at=excluded.observed_at, copy_generation=excluded.copy_generation
      WHERE excluded.copy_generation IS NOT copy_generation
        OR (excluded.source<>source AND excluded.observed_at>observed_at)
    `)
      .run({ id, kind, source, at, generation });
  }

  observeHead(id: string, head: string | null, generation: number) {
    this.db
      .prepare(`
      DELETE FROM session_triage_observations WHERE session_id=@id AND copy_generation=@generation
        AND kind IN ('pr_merged', 'parent_merged')
        AND (@suffix IS NULL OR substr(source, -length(@suffix))<>@suffix)
    `)
      .run({ id, generation, suffix: head === null ? null : `:${head}` });
  }

  clearParentMerge(id: string, parentId: string) {
    const prefix = `${parentId}:`;
    this.db
      .prepare(`
      DELETE FROM session_triage_observations
      WHERE session_id=@id AND kind='parent_merged'
        AND substr(source, 1, length(@prefix))=@prefix
    `)
      .run({ id, prefix });
  }

  private prepareEvidence() {
    return this.db.prepare<{ id: string }, Evidence>(`
      SELECT at, reason, source, copyGeneration FROM (
        SELECT o.observed_at AS at, o.kind AS reason, o.source, o.copy_generation AS copyGeneration
        FROM session_triage_observations o
        JOIN session_worktrees w ON w.session_id=o.session_id AND w.copy_generation=o.copy_generation
        WHERE o.session_id=CAST(@id AS TEXT) AND o.kind IN ('pr_merged', 'parent_merged') AND w.removed_at IS NULL
        UNION ALL
        SELECT d.created_at, 'proof_approved', NULL, NULL FROM (
          SELECT * FROM ${effectiveReviewDecisions} WHERE session_id=CAST(@id AS TEXT)
          ORDER BY created_at DESC, rowid DESC LIMIT 1
        ) d
        LEFT JOIN run_integration_decisions g ON g.decision_id=d.id
        LEFT JOIN ${recordedCopyApplication} c ON c.session_id=CAST(@id AS TEXT)
        WHERE d.decision='approved'
          AND (g.run_id IS NULL OR d.id=c.decision_id OR d.to_tree=(
            SELECT end_tree FROM result_run_targets WHERE session_id=CAST(@id AS TEXT)
              AND json_extract(target_json,'$.copyGeneration')=c.copy_generation
            ORDER BY rowid DESC LIMIT 1))
          AND (g.generation IS NULL OR g.generation=c.copy_generation)
          AND (d.review_copy_generation IS NULL OR d.review_copy_generation=c.copy_generation)
          AND d.to_tree=CASE WHEN c.session_id IS NULL THEN d.from_tree ELSE c.original_tree END
      ) ORDER BY at DESC, reason
    `);
  }

  private prepareActivity() {
    return this.db.prepare<
      {
        id: string;
        after: string;
        sequence: number | null;
        sessionId: string;
        projectId: null;
        alreadyApproved: number;
      },
      Activity
    >(`
      WITH observed(at, reason) AS (
        SELECT json_extract(e.event_json,'$.recordedAt'),
          CASE WHEN e.type IN ('user_input.requested','extension.ui_requested') THEN 'question'
            WHEN e.type IN ('approval.requested','approval.resolved') THEN 'approval'
            WHEN e.type='run.interrupted' OR json_extract(e.event_json,'$.payload.to')='failed' THEN 'failure'
            ELSE 'attention' END
        FROM runs r JOIN run_events e ON e.run_id=r.id
        WHERE r.session_id=CAST(@id AS TEXT) AND json_extract(e.event_json,'$.recordedAt')>@after AND (
          e.type IN ('user_input.requested','extension.ui_requested','approval.requested','approval.resolved','run.interrupted')
          OR (e.type='run.state_changed' AND json_extract(e.event_json,'$.payload.to') IN ('awaiting_user','paused','failed')
            AND coalesce(json_extract(e.event_json,'$.payload.reasonCode'),'') NOT GLOB 'review_recipe:*'))
          AND NOT EXISTS (SELECT 1 FROM run_interruptions i WHERE i.source_run_id=r.id
            AND json_extract(i.details_json,'$.reason')='conversation_settled'
            AND e.seq>json_extract(i.details_json,'$.sourceSeq'))
        UNION ALL SELECT started_at, 'activity' FROM runs WHERE session_id=CAST(@id AS TEXT)
        UNION ALL SELECT json_extract(entry.value,'$.createdAt'), 'activity'
          FROM work_sessions s, jsonb_each(s.entries_json) entry WHERE s.id=CAST(@id AS TEXT)
          AND (json_extract(entry.value,'$.pullRequest.number') IS NULL OR json_extract(entry.value,'$.state')='queued')
        UNION ALL SELECT json_extract(round.value,'$.createdAt'), 'activity'
          FROM work_sessions s, jsonb_each(s.meeting_json,'$.rounds') round WHERE s.id=CAST(@id AS TEXT)
        UNION ALL SELECT at, kind FROM (${inboxQuery({ shares: this.shares })})
          WHERE kind IN ('uncertain_write','uncertain_terminal')
        UNION ALL SELECT created_at, CASE decision WHEN 'approved' THEN 'approval' ELSE 'attention' END
          FROM ${effectiveReviewDecisions} WHERE session_id=CAST(@id AS TEXT)
            AND NOT (@alreadyApproved AND decision='approved')
      )
      SELECT at, reason FROM (
        SELECT at, reason FROM observed WHERE at>@after
        UNION ALL SELECT recorded_at, reason FROM session_triage_activity
          WHERE session_id=CAST(@id AS TEXT) AND reason='failure' AND (recorded_at>@after OR sequence>@sequence)
      ) ORDER BY at DESC, reason='activity', reason LIMIT 1
    `);
  }

  private activity(
    id: string,
    after: string,
    sequence: number | null = null,
    alreadyApproved = false,
  ) {
    return this.selectActivity.get({
      id,
      after,
      sequence,
      sessionId: id,
      projectId: null,
      alreadyApproved: Number(alreadyApproved),
    });
  }

  private outstanding(id: string): boolean {
    const active = this.db
      .prepare(`
      SELECT 1 FROM runs WHERE session_id=? AND status NOT IN ('succeeded','failed','cancelled','interrupted') LIMIT 1
    `)
      .get(id);
    return Boolean(active) || readInbox(this.db, { sessionId: id, shares: this.shares }).length > 0;
  }

  private save(
    id: string,
    view: SessionTriageView,
    watermark: string,
    evidenceAt: string | null,
    updatedAt?: string,
    pinned?: boolean,
  ) {
    this.db
      .prepare(`
      UPDATE work_sessions SET triage_json=@view, pinned=coalesce(@pinned,pinned),
        triage_watermark=max(coalesce(triage_watermark,''), @watermark),
        triage_activity_watermark=coalesce((
          SELECT sequence FROM session_triage_activity WHERE session_id=@id
        ),0),
        triage_evidence_at=nullif(max(coalesce(triage_evidence_at,''), coalesce(@evidenceAt,'')),''),
        revision=revision+1, updated_at=max(updated_at, coalesce(@updatedAt, updated_at))
      WHERE id=@id
    `)
      .run({
        id,
        view: JSON.stringify(view),
        watermark,
        evidenceAt,
        updatedAt: updatedAt ?? null,
        pinned: pinned === undefined ? null : Number(pinned),
      });
  }

  set(id: string, settled: boolean, expectedRevision: number) {
    const result = this.db.transaction(() => {
      const row = this.selectSession.get(id);
      if (!row) return { ok: false, error: 'TARGET_NOT_FOUND' } as const;
      if (row.revision !== expectedRevision)
        return { ok: false, error: 'REVISION_CONFLICT' } as const;
      const current = triageOf(row);
      if (current?.settled === settled) return { ok: true, triage: current } as const;
      const now = this.clock.nowIso();
      const watermark = this.activity(id, now)?.at ?? now;
      const [evidence] = this.selectEvidence.all({ id });
      const triage: SessionTriageView = settled
        ? { settled, reason: 'manual', settledAt: now }
        : { ...current, settled, resurfaced: { reason: 'manual', at: now } };
      this.save(
        id,
        triage,
        watermark,
        evidence?.at ?? row.triage_evidence_at,
        undefined,
        settled ? false : undefined,
      );
      return { ok: true, triage, before: row } as const;
    })();
    if (result.ok && result.before) {
      if (settled) {
        this.undoable.set(id, result.before);
        return { ok: true, triage: result.triage, undoRevision: expectedRevision + 1 } as const;
      }
      this.undoable.delete(id);
    }
    return result.ok ? ({ ok: true, triage: result.triage } as const) : result;
  }

  undo(id: string, expectedRevision: number) {
    const result = this.db.transaction(() => {
      const current = this.selectSession.get(id);
      if (!current) return { ok: false, error: 'TARGET_NOT_FOUND' } as const;
      const previous = this.undoable.get(id);
      if (
        !previous ||
        current.revision !== expectedRevision ||
        previous.revision + 1 !== expectedRevision
      )
        return { ok: false, error: 'REVISION_CONFLICT' } as const;
      this.db
        .prepare(`UPDATE work_sessions SET pinned=?,triage_json=?,triage_watermark=?,triage_activity_watermark=?,
        triage_evidence_at=?,revision=revision+1 WHERE id=?`)
        .run(
          previous.pinned,
          previous.triage_json,
          previous.triage_watermark,
          previous.triage_activity_watermark,
          previous.triage_evidence_at,
          id,
        );
      return { ok: true, revision: expectedRevision + 1, triage: this.read(id) } as const;
    })();
    if (result.ok) this.undoable.delete(id);
    return result;
  }

  async refresh(id: string) {
    const candidates = this.refreshObserved(id);
    if (!candidates) return;
    const checked: (MergeEvidence & { valid: boolean })[] = [];
    for (const merge of candidates) {
      const head = /:([0-9a-f]{40}|[0-9a-f]{64})$/.exec(merge.source)?.[1];
      const state = !this.verifyMerge
        ? 'blocked'
        : head
          ? await this.verifyMerge(id, {
              head,
              copyGeneration: merge.copyGeneration,
              reason: merge.reason,
            })
          : 'stale';
      checked.push({ ...merge, valid: state === 'current' });
      if (state === 'current') break;
      if (state === 'stale')
        this.db
          .prepare(`
      DELETE FROM session_triage_observations WHERE session_id=@id AND kind=@reason
        AND source=@source AND observed_at=@at AND copy_generation=@copyGeneration
    `)
          .run({ id, ...merge });
    }
    this.refreshObserved(id, checked);
  }

  private refreshObserved(id: string, checked?: (MergeEvidence & { valid: boolean })[]) {
    return this.db.transaction(() => {
      const row = this.selectSession.get(id);
      if (!row || row.archived_at) return;
      const current = triageOf(row);
      const fromApproval = current?.settled && current.reason === 'proof_approved';
      const observations = this.selectEvidence.all({ id });
      const evidence = observations[0];
      if (row.pinned) {
        if (current?.settled) {
          const at = this.clock.nowIso();
          this.save(
            id,
            { ...current, settled: false, resurfaced: { reason: 'manual', at } },
            at,
            evidence?.at ?? row.triage_evidence_at,
          );
        } else if (evidence && (!row.triage_evidence_at || evidence.at > row.triage_evidence_at)) {
          this.db
            .prepare('UPDATE work_sessions SET triage_evidence_at=? WHERE id=?')
            .run(evidence.at, id);
        }
        return;
      }
      const result = (merge: MergeEvidence) =>
        checked?.find(
          (item) =>
            item.reason === merge.reason &&
            item.source === merge.source &&
            item.at === merge.at &&
            item.copyGeneration === merge.copyGeneration,
        );
      if (current?.settled && row.triage_watermark) {
        let activity = this.activity(
          id,
          row.triage_watermark,
          row.triage_activity_watermark,
          fromApproval,
        );
        if (
          !activity &&
          fromApproval &&
          !observations.some((item) => item.reason === 'proof_approved')
        ) {
          const merges = observations.filter((item) => item.reason !== 'proof_approved');
          if (!checked && merges.length) return merges;
          const remaining = merges.find((merge) => result(merge)?.valid);
          if (remaining) {
            this.save(
              id,
              { ...current, reason: remaining.reason },
              row.triage_watermark,
              remaining.at,
            );
            return;
          }
          if (merges.some((merge) => !result(merge))) return;
          activity = { reason: 'proof_withdrawn', at: this.clock.nowIso() };
        }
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
        if (evidence.reason !== 'proof_approved') {
          if (!checked) return [evidence];
          if (!result(evidence)?.valid) return;
        }
        const now = this.clock.nowIso();
        this.save(id, { settled: true, reason: evidence.reason, settledAt: now }, now, evidence.at);
      }
    })();
  }

  async refreshList(projectId?: string) {
    const rows = this.selectRefresh.all({ projectId: projectId ?? null });
    for (const row of rows) await this.refresh(row.id);
  }

  async list(projectId?: string): Promise<ProjectSessionTriage[]> {
    await this.refreshList(projectId);
    const rows = this.selectTriage.all({ projectId: projectId ?? null });
    return rows.map(({ triage_json, ...row }) => ({
      ...row,
      triage: JSON.parse(triage_json) as SessionTriageView,
    }));
  }
}
