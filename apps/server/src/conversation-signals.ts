import {
  ASSISTANT_PROJECT_ID,
  type Clock,
  type CollaborationStatus,
  type CompletionRef,
  type RunCompletionFact,
  type RunCompletionPage,
  type RunNotificationMode,
  type RunNotificationSettings,
  type SessionReadState,
  type SessionSidebarState,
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
import { sidebarCheckFailures } from './workspace-status.ts';

const listedSession =
  's.archived_at IS NULL AND s.project_id IN (SELECT id FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL)';
const inSidebar = `${listedSession} AND s.project_id<>'${ASSISTANT_PROJECT_ID}'`;
const fromCompletions = `FROM conversation_completions e JOIN ${publishedWorkSessions} s ON s.id=e.session_id AND ${listedSession}`;
interface ReadRow extends Omit<SessionReadState, 'unread' | 'latestRoundId' | 'seenRoundId'> {
  result: CollaborationStatus | null;
  seenRoundId: string | null;
  latestRoundId: string | null;
  revision: number;
  sessionId: string;
  unread: number;
}

export class ConversationSignals {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly selectInventory;
  private readonly selectLatest;
  private readonly selectFailed;
  private readonly readQueries = new Map<string, ReturnType<ConversationSignals['prepareRows']>>();
  private readonly activeCollaboration: (id: string) => 'running' | 'cancelling' | undefined;
  constructor(
    db: Db,
    clock: Clock,
    activeCollaboration: (id: string) => 'running' | 'cancelling' | undefined,
  ) {
    this.activeCollaboration = activeCollaboration;
    this.db = db;
    this.clock = clock;
    this.selectFailed = db.prepare<[string], { sessionId: string; runId: string }>(
      sidebarCheckFailures,
    );
    this.selectLatest = db.prepare<[], { at: string }>(
      `SELECT e.at ${fromCompletions} ORDER BY e.at DESC LIMIT 1`,
    );
    this.selectInventory = db.prepare<[], SessionLocation>(`
      SELECT s.id AS sessionId,s.project_id AS projectId
      FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id
      WHERE p.deleted_at IS NULL`);
  }

  inventory() {
    return this.selectInventory.all();
  }

  sidebar(projectId: string | null): SessionSidebarState[] {
    const rows = this.rows(projectId, null, true);
    const ids = rows.flatMap(({ readState }) =>
      readState.latestRunId ? [readState.latestRunId] : [],
    );
    if (!ids.length) return rows;
    const failures = new Map(
      this.selectFailed.all(JSON.stringify(ids)).map(({ sessionId, runId }) => [sessionId, runId]),
    );
    for (const row of rows)
      if (failures.get(row.sessionId) === row.readState.latestRunId) row.checksFailed = true;
    return rows;
  }

  navigation(): SessionNavigation[] {
    const seen = new Map(
      this.rows(null, null, true).map(({ sessionId, revision: _revision, ...signals }) => [
        sessionId,
        signals,
      ]),
    );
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
        FROM jsonb_each(s.entries_json) e
        WHERE json_extract(e.value,'$.state')='queued' OR
          (json_extract(e.value,'$.state')='started' AND json_extract(e.value,'$.runId') IS NOT NULL)
       ) END AS pending
     FROM ${publishedWorkSessions} s WHERE ${inSidebar}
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
          ...seen.get(row.sessionId),
        };
      },
    );
  }

  private prepareRows(filter: string) {
    return this.db.prepare<string[], ReadRow>(`
      SELECT s.id AS sessionId,s.revision,v.opened_at AS openedAt,seen.run_id AS seenRunId,last.run_id AS latestRunId,
        seen.round_id AS seenRoundId,last.round_id AS latestRoundId,
        coalesce(last.position,0)>coalesce(v.through_event,0) AS unread,
        CASE WHEN json_extract(s.meeting_json,'$.rounds[#-1].kind')='synthesis' THEN
          CASE WHEN json_extract(s.meeting_json,'$.rounds[#-1].stoppedAt') IS NOT NULL OR EXISTS (
              SELECT 1 FROM meeting_budgets b WHERE b.session_id=s.id
              AND b.message_id=json_extract(s.meeting_json,'$.rounds[#-1].basedOnRoundId')
              AND json_extract(b.state,'$.stop') IS NOT NULL
            ) THEN 'cancelled'
            WHEN json_extract(s.meeting_json,'$.rounds[#-1].answers[0].state')='refused' THEN 'failed'
            WHEN json_type(s.meeting_json,'$.rounds[#-1].completion')='null' THEN 'interrupted'
            ELSE json_extract(s.meeting_json,'$.rounds[#-1].completion.outcome') END
        END AS result
      FROM ${publishedWorkSessions} s LEFT JOIN session_visits v ON v.session_id=s.id
      LEFT JOIN conversation_completions seen ON seen.position=v.through_event AND seen.session_id=s.id
      LEFT JOIN conversation_completions last ON last.position=(
        SELECT max(position) FROM conversation_completions WHERE session_id=s.id)
      WHERE ${filter} ORDER BY s.id`);
  }

  rows(
    projectId: string | null,
    sessionId: string | null = null,
    sidebar = false,
  ): SessionSidebarState[] {
    const scope = sessionId
      ? 's.id=CAST(? AS TEXT)'
      : projectId
        ? 's.project_id=CAST(? AS TEXT)'
        : '1';
    const value = sessionId ?? projectId;
    const filter = sidebar ? `${scope} AND ${inSidebar}` : scope;
    let query = this.readQueries.get(filter);
    if (!query) {
      query = this.prepareRows(filter);
      this.readQueries.set(filter, query);
    }
    const rows = value ? query.all(value) : query.all();
    return rows.map(
      ({
        sessionId,
        revision,
        unread,
        result,
        seenRoundId,
        latestRoundId,
        openedAt,
        seenRunId,
        latestRunId,
      }) => {
        const collaborationStatus = this.activeCollaboration(sessionId) ?? result;
        return {
          sessionId,
          revision,
          ...(collaborationStatus ? { collaborationStatus } : {}),
          readState: {
            openedAt,
            seenRunId,
            latestRunId,
            ...(seenRoundId ? { seenRoundId } : {}),
            ...(latestRoundId ? { latestRoundId } : {}),
            unread: !!unread,
          },
        };
      },
    );
  }

  private completionPosition(id: string, ref: CompletionRef) {
    const run = typeof ref === 'string';
    return this.db
      .prepare<[string, string], { position: number }>(`
        SELECT position FROM conversation_completions WHERE session_id=? AND ${run ? 'run_id' : 'round_id'}=?
        ORDER BY position DESC LIMIT 1`)
      .get(id, run ? ref : ref.roundId);
  }

  open(id: string, through: CompletionRef | null) {
    return this.db.transaction(() => {
      if (!this.db.prepare(`SELECT 1 FROM ${publishedWorkSessions} WHERE id=?`).get(id))
        return null;
      const event = through === null ? { position: 0 } : this.completionPosition(id, through);
      if (!event) return null;
      this.db
        .prepare(`INSERT INTO session_visits(session_id,opened_at,through_event) VALUES(?,?,?)
        ON CONFLICT(session_id) DO UPDATE SET opened_at=max(opened_at,excluded.opened_at),
          through_event=max(through_event,excluded.through_event)`)
        .run(id, this.clock.nowIso(), event.position);
      return this.rows(null, id)[0]!.readState;
    })();
  }

  markUnread(id: string, through: CompletionRef) {
    return this.db.transaction(() => {
      const event = this.completionPosition(id, through);
      if (!event) return null;
      this.db
        .prepare(`UPDATE session_visits SET through_event=min(through_event, coalesce((
        SELECT max(position) FROM conversation_completions WHERE session_id=? AND position<?), 0)) WHERE session_id=?`)
        .run(id, event.position, id);
      return this.rows(null, id)[0]?.readState ?? null;
    })();
  }

  private latest(): CompletionBoundary {
    const latest = this.selectLatest.get();
    if (!latest) return emptyCompletionBoundary;
    const ties = this.db
      .prepare<[string], { id: string }>(
        `SELECT e.event_id AS id ${fromCompletions} WHERE e.at=? ORDER BY e.event_id`,
      )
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

  completions(after?: CompletionBoundary, inApp = false): RunCompletionPage {
    return this.db.transaction(() => {
      const { mode, since } = this.db
        .prepare<[], { mode: RunNotificationMode; since: string | null }>(
          'SELECT notification_mode AS mode,notification_after AS since FROM personal_permission_setting WHERE id=1',
        )
        .get()!;
      const osStart = laterCompletionBoundary(
        after ?? emptyCompletionBoundary,
        since ? decodeCompletionCursor(since)! : emptyCompletionBoundary,
      );
      const facts: RunCompletionFact[] = [];
      const inAppFacts: RunCompletionFact[] = [];
      const page = (latest: CompletionBoundary): RunCompletionPage => ({
        mode,
        cursor: encodeCompletionCursor(laterCompletionBoundary(osStart, latest)),
        facts,
        ...(inApp ? { inAppFacts } : {}),
      });
      if (after === undefined || (mode === 'off' && !inApp)) return page(this.latest());
      const start = inApp ? after : osStart;
      const rows = this.db
        .prepare<
          [string],
          {
            sessionId: string;
            runId: string | null;
            roundId: string | null;
            outcome: RunCompletionFact['outcome'];
            id: string;
            at: string;
          }
        >(`
        SELECT e.session_id AS sessionId,e.run_id AS runId,e.round_id AS roundId,e.outcome,e.event_id AS id,e.at
        ${fromCompletions} WHERE e.at>=? ORDER BY e.at,e.position`)
        .all(start.at ?? '');
      const known = new Set(start.ids);
      const osKnown = new Set(osStart.ids);
      const latest: CompletionBoundary = { at: rows.at(-1)?.at ?? null, ids: [] };
      for (const { at, id, sessionId, runId, roundId, outcome } of rows) {
        if (at === latest.at) latest.ids.push(id);
        if (at === start.at && known.has(id)) continue;
        let fact: RunCompletionFact;
        if (runId) fact = { sessionId, runId, outcome, destination: 'brief' };
        else if (roundId) fact = { sessionId, runId: null, roundId, outcome: 'failed' };
        else continue;
        if (inApp) inAppFacts.push(fact);
        if (mode === 'off' || at < (osStart.at ?? '') || (at === osStart.at && osKnown.has(id)))
          continue;
        facts.push(fact);
      }
      latest.ids.sort();
      return page(latest);
    })();
  }
}
