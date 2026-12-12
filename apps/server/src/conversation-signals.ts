import type {
  Clock,
  RunCompletionFact,
  RunCompletionPage,
  RunNotificationMode,
  RunNotificationSettings,
  SessionReadState,
  SessionSidebarState,
} from '@corral/contracts';
import {
  type CompletionBoundary,
  decodeCompletionCursor,
  emptyCompletionBoundary,
  encodeCompletionCursor,
  laterCompletionBoundary,
  type SessionLocation,
  type SessionNavigation,
} from '@corral/core';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';

const terminal = `e.type='run.state_changed' AND json_extract(e.event_json,'$.payload.to') IN ('succeeded','failed')
  AND coalesce(json_extract(r.snapshot_json,'$.aside'),0)=0`;
const terminalTime = "strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(e.event_json,'$.recordedAt'))";
const listedSession =
  's.archived_at IS NULL AND s.project_id IN (SELECT id FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL)';
const fromRuns = `FROM run_events e JOIN runs r ON r.id=e.run_id JOIN ${publishedWorkSessions} s ON s.id=r.session_id AND ${listedSession}`;
interface ReadRow extends Omit<SessionReadState, 'unread'> {
  revision: number;
  sessionId: string;
  unread: number;
}

export class ConversationSignals {
  private readonly db: Db;
  private readonly clock: Clock;
  constructor(db: Db, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  inventory() {
    return this.db
      .prepare<[], SessionLocation>(`
   SELECT s.id AS sessionId,s.project_id AS projectId
   FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id
   WHERE p.deleted_at IS NULL`)
      .all();
  }

  navigation(): SessionNavigation[] {
    const seen = new Map(this.rows(null, null, true).map((s) => [s.sessionId, s.readState]));
    type Row = SessionLocation & {
      revision: number;
      title: string;
      objective: string;
      autoTitle: number;
      pinned: number;
      updatedAt: string;
      meeting: number;
      parentSessionId: string | null;
      delegation: string | null;
      triage: string | null;
      hasContent: number;
      pending: string | null;
    };
    const rows = this.db
      .prepare<[], Row>(`
     SELECT s.id AS sessionId, s.project_id AS projectId,s.title,s.objective,s.revision,s.auto_title AS autoTitle,
       s.updated_at AS updatedAt,s.pinned,s.meeting_json IS NOT NULL AS meeting,s.parent_session_id AS parentSessionId,
       s.delegation_origin_json AS delegation,s.triage_json AS triage,
       (length(s.objective)>0 OR s.meeting_json IS NOT NULL OR json_array_length(s.entries_json)>0
         OR coalesce((SELECT json_extract(origin_json,'$.messageCount') FROM imported_cli_sessions WHERE session_id=s.id),0)>0) AS hasContent,
       CASE WHEN s.auto_start THEN (
        SELECT json_group_array(CASE WHEN json_extract(e.value,'$.state')='queued' THEN NULL ELSE json_extract(e.value,'$.runId') END)
        FROM json_each(s.entries_json) e
        WHERE json_extract(e.value,'$.state')='queued' OR
          (json_extract(e.value,'$.state')='started' AND json_extract(e.value,'$.runId') IS NOT NULL)
       ) END AS pending
     FROM ${publishedWorkSessions} s WHERE ${listedSession}
     ORDER BY s.pinned DESC,s.updated_at DESC,s.id`)
      .all();
    return rows.map(
      ({ meeting, pinned, autoTitle, hasContent, delegation, triage, pending, ...row }) => {
        const running: (string | null)[] = pending ? JSON.parse(pending) : [];
        return {
          ...row,
          meeting: Boolean(meeting),
          pinned: Boolean(pinned),
          autoTitle: Boolean(autoTitle),
          hasContent: Boolean(hasContent),
          archivedAt: null,
          delegationOrigin: delegation ? JSON.parse(delegation) : null,
          ...(triage ? { triage: JSON.parse(triage) } : {}),
          queued: running.includes(null),
          started: running.filter((id) => id !== null),
          readState: seen.get(row.sessionId),
        };
      },
    );
  }

  rows(
    projectId: string | null,
    sessionId: string | null = null,
    sidebar = false,
  ): SessionSidebarState[] {
    const scope = sessionId ? 's.id=?' : projectId ? 's.project_id=?' : '1';
    const value = sessionId ?? projectId;
    const active = sidebar ? `AND ${listedSession}` : '';
    const rows = this.db
      .prepare<string[], ReadRow>(`
      SELECT s.id AS sessionId,s.revision,v.opened_at AS openedAt,seen.run_id AS seenRunId,last.run_id AS latestRunId,
        coalesce(last.rowid,0)>coalesce(v.through_event,0) AS unread
      FROM ${publishedWorkSessions} s LEFT JOIN session_visits v ON v.session_id=s.id
      LEFT JOIN run_events seen ON seen.rowid=v.through_event
      LEFT JOIN run_events last ON last.rowid=(SELECT max(e.rowid) FROM runs r
        JOIN run_events e ON e.run_id=r.id WHERE r.session_id=s.id AND ${terminal})
      WHERE ${scope} ${active} ORDER BY s.id`)
      .all(...(value ? [value] : []));
    return rows.map(({ sessionId, revision, unread, ...rest }) => ({
      sessionId,
      revision,
      readState: { ...rest, unread: !!unread },
    }));
  }

  private completionPosition(id: string, runId: string) {
    return this.db
      .prepare<[string, string], { position: number }>(`
        SELECT e.rowid AS position FROM runs r JOIN run_events e ON e.run_id=r.id
        WHERE r.session_id=? AND r.id=? AND ${terminal} ORDER BY e.rowid DESC LIMIT 1`)
      .get(id, runId);
  }

  open(id: string, throughRunId: string | null) {
    return this.db.transaction(() => {
      if (!this.db.prepare(`SELECT 1 FROM ${publishedWorkSessions} WHERE id=?`).get(id))
        return null;
      const event =
        throughRunId === null ? { position: 0 } : this.completionPosition(id, throughRunId);
      if (!event) return null;
      this.db
        .prepare(`INSERT INTO session_visits(session_id,opened_at,through_event) VALUES(?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET opened_at=max(opened_at,excluded.opened_at),
          through_event=max(through_event,excluded.through_event)`)
        .run(id, this.clock.nowIso(), event.position);
      return this.rows(null, id)[0]!.readState;
    })();
  }

  markUnread(id: string, throughRunId: string) {
    return this.db.transaction(() => {
      const event = this.completionPosition(id, throughRunId);
      if (!event) return null;
      this.db
        .prepare(`UPDATE session_visits SET through_event=min(through_event, coalesce((
        SELECT max(e.rowid) FROM runs r JOIN run_events e ON e.run_id=r.id
        WHERE r.session_id=? AND e.rowid<? AND ${terminal}), 0)) WHERE session_id=?`)
        .run(id, event.position, id);
      return this.rows(null, id)[0]?.readState ?? null;
    })();
  }

  private latest(): CompletionBoundary {
    const latest = this.db
      .prepare<[], { at: string }>(`SELECT ${terminalTime} AS at ${fromRuns} WHERE ${terminal}
      ORDER BY ${terminalTime} DESC LIMIT 1`)
      .get();
    if (!latest) return emptyCompletionBoundary;
    const ties = this.db
      .prepare<[string], { id: string }>(`SELECT e.event_id AS id ${fromRuns}
      WHERE ${terminal} AND ${terminalTime}=? ORDER BY e.event_id`)
      .all(latest.at);
    return { at: latest.at, ids: ties.map((e) => e.id) };
  }

  settings(): RunNotificationSettings {
    return this.db
      .prepare<[], RunNotificationSettings>(
        'SELECT notification_mode AS mode,notification_revision AS revision FROM personal_permission_setting WHERE id=1',
      )
      .get()!;
  }

  save(mode: RunNotificationMode, expectedRevision: number) {
    return this.db.transaction(() => {
      const current = this.settings();
      if (current.revision !== expectedRevision) return null;
      if (current.mode === mode) return current;
      this.db
        .prepare(`UPDATE personal_permission_setting SET notification_mode=?,notification_revision=notification_revision+1,
        notification_after=CASE WHEN notification_mode='off' THEN ? ELSE notification_after END WHERE id=1`)
        .run(mode, current.mode === 'off' ? encodeCompletionCursor(this.latest()) : null);
      return this.settings();
    })();
  }

  completions(after?: CompletionBoundary): RunCompletionPage {
    return this.db.transaction(() => {
      const { mode, since } = this.db
        .prepare<[], { mode: RunNotificationMode; since: string | null }>(
          'SELECT notification_mode AS mode,notification_after AS since FROM personal_permission_setting WHERE id=1',
        )
        .get()!;
      const start = laterCompletionBoundary(
        after ?? emptyCompletionBoundary,
        since ? decodeCompletionCursor(since)! : emptyCompletionBoundary,
      );
      const end = laterCompletionBoundary(start, this.latest());
      const cursor = encodeCompletionCursor(end);
      if (mode === 'off' || after === undefined || !end.at) return { mode, cursor, facts: [] };
      const rows = this.db
        .prepare<[string], RunCompletionFact & { id: string; at: string }>(`
        SELECT r.session_id AS sessionId,r.id AS runId,json_extract(e.event_json,'$.payload.to') AS outcome,
          e.event_id AS id,${terminalTime} AS at ${fromRuns}
        WHERE ${terminal} AND ${terminalTime}>=?
        ORDER BY ${terminalTime},e.rowid`)
        .all(start.at ?? '');
      const known = new Set(start.ids);
      const facts = rows.flatMap(({ at, id, ...fact }) =>
        at === start.at && known.has(id) ? [] : [fact],
      );
      return { mode, cursor, facts };
    })();
  }
}
