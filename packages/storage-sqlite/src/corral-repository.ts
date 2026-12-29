import { createHash } from 'node:crypto';
import {
  ASSISTANT_PROJECT_ID,
  type CliSessionSource,
  type Clock,
  canonicalJson,
  ImportedCliHistory,
} from '@corral/contracts';
import {
  type CorralRepository,
  type NewSession,
  type NewSessionEntry,
  type ProjectChange,
  type ProjectResult,
  type ProjectSummary,
  planProjectCreate,
  planProjectUpdate,
  planSessionCreate,
  planSessionEntry,
  planSessionEntryUpdate,
  planSessionUpdate,
  projectRefusal,
  type SessionChange,
  type SessionEntryChange,
  type SessionResult,
  type SessionTitle,
  type StoredWorkSession,
  sortProjects,
  sortSessions,
  type WorkSession,
} from '@corral/core';
import type { Db } from './database.ts';
import { unfinishedSessionRunIds } from './session-deletion.ts';
import { recordSessionTriageActivity } from './session-triage-activity.ts';

export const publishedWorkSessions = `(SELECT s.* FROM work_sessions s WHERE NOT EXISTS (
  SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=s.id AND d.ready=0))`;

export function ownsSessionRun(
  db: Db,
  sessionId: string,
  runId?: string | null,
  executionId?: string | null,
) {
  if (runId == null) return executionId == null;
  return !!db
    .prepare(`SELECT 1 FROM runs WHERE id=? AND session_id=?
    AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(projection_json,'$.executions') WHERE key=?))`)
    .get(runId, sessionId, executionId ?? null, executionId ?? null);
}

export class SqliteCorralRepository implements CorralRepository {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly newProjectId: () => string;
  private readonly sql;

  constructor(db: Db, options: { clock: Clock; newProjectId?: () => string }) {
    this.db = db;
    this.clock = options.clock;
    this.newProjectId = options.newProjectId ?? (() => `project_${globalThis.crypto.randomUUID()}`);
    const visibleProjects = 'SELECT * FROM projects WHERE deleted_at IS NULL';
    const visibleSessions = `SELECT work_sessions.*,
       (SELECT origin_json FROM imported_cli_sessions WHERE session_id = work_sessions.id) AS import_json
       FROM ${publishedWorkSessions} AS work_sessions`;
    const insertSession = `INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision,
           created_at, updated_at, archived_at, entries_json, choice_json, auto_title, meeting_json,
           criteria_json, auto_start, advisor_json)
         VALUES (@sessionId, @projectId, @title, @objective, @pinned, @revision,
           @createdAt, @updatedAt, @archivedAt, @entries, @choiceJson, @autoTitle, @meetingJson,
           @criteriaJson, @autoStartFlag, @advisorJson)`;
    this.sql = {
      projects: db.prepare(visibleProjects),
      project: db.prepare(`SELECT * FROM (${visibleProjects}) WHERE id = ?`),
      insertProject: db.prepare(
        `INSERT INTO projects (id, name, description, revision, created_at, updated_at,
           archived_at)
         VALUES (@projectId, @name, @description, @revision, @createdAt, @updatedAt, @archivedAt)
         ON CONFLICT (id) DO NOTHING`,
      ),
      updateProject: db.prepare(
        `UPDATE projects SET name=@name, description=@description, revision=@revision,
           updated_at=@updatedAt, archived_at=@archivedAt WHERE id=@projectId`,
      ),
      sessions: db.prepare(`${visibleSessions} WHERE project_id = ?`),
      sessionTitles: db.prepare(
        `SELECT id, title, archived_at, meeting_json IS NOT NULL AS meeting FROM ${publishedWorkSessions} AS work_sessions
           WHERE project_id = CAST(? AS TEXT) ORDER BY pinned DESC, updated_at DESC, id ASC`,
      ),
      session: db.prepare(`${visibleSessions} WHERE id = ?`),
      insertSession: db.prepare(`${insertSession} ON CONFLICT (id) DO NOTHING`),
      upsertSession: db.prepare(
        `${insertSession}
         ON CONFLICT (id) DO UPDATE SET title = excluded.title,
           choice_json = excluded.choice_json, auto_title = excluded.auto_title,
           meeting_json = excluded.meeting_json, criteria_json = excluded.criteria_json,
           auto_start = excluded.auto_start, advisor_json = excluded.advisor_json,
           objective = excluded.objective, pinned = excluded.pinned,
           revision = excluded.revision, updated_at = excluded.updated_at,
           archived_at = excluded.archived_at, entries_json = excluded.entries_json`,
      ),
      importedSession: db.prepare(
        'SELECT session_id FROM imported_cli_sessions WHERE source = ? AND native_session_id = ?',
      ),
      importedHistory: db.prepare(
        'SELECT origin_json, messages_json FROM imported_cli_sessions WHERE session_id = ?',
      ),
      insertImportedHistory: db.prepare(
        'INSERT INTO imported_cli_sessions (source, native_session_id, session_id, origin_json, messages_json) VALUES (?, ?, ?, ?, ?)',
      ),
    };
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return sortProjects((this.sql.projects.all() as ProjectRow[]).map(projectFromRow)).filter(
      ({ projectId }) => projectId !== ASSISTANT_PROJECT_ID,
    );
  }

  async createProject(input: { name: string; description?: string }): Promise<ProjectResult> {
    const planned = planProjectCreate(input, {
      now: this.clock.nowIso(),
      projectId: this.newProjectId(),
    });
    if (planned.ok && !this.sql.insertProject.run(planned.project).changes)
      return { ok: false, error: 'revision_conflict', message: 'Project ID already in use.' };
    return planned;
  }

  async updateProject(projectId: string, change: ProjectChange): Promise<ProjectResult> {
    return this.db.transaction(() => {
      const planned = planProjectUpdate(
        this.project(projectId),
        projectId,
        change,
        this.clock.nowIso(),
      );
      if (planned.ok) this.sql.updateProject.run(planned.project);
      return planned;
    })();
  }

  async listSessions(projectId: string): Promise<StoredWorkSession[]> {
    return sortSessions((this.sql.sessions.all(projectId) as SessionRow[]).map(sessionFromRow));
  }

  async listSessionTitles(projectId: string): Promise<SessionTitle[]> {
    return (
      this.sql.sessionTitles.all(projectId) as {
        id: string;
        title: string;
        archived_at: string | null;
        meeting: number;
      }[]
    ).map((row) => ({
      sessionId: row.id,
      title: row.title,
      archivedAt: row.archived_at,
      meeting: row.meeting === 1,
    }));
  }

  async getSession(sessionId: string): Promise<StoredWorkSession | null> {
    return this.session(sessionId);
  }

  async createSession(input: NewSession): Promise<SessionResult> {
    return this.db.transaction((): SessionResult => {
      const refused = projectRefusal(this.project(input.projectId), input.projectId);
      if (refused) return refused;
      const hash = input.operationId
        ? createHash('sha256').update(canonicalJson(input)).digest('hex')
        : null;
      if (input.operationId) {
        const prior = this.db
          .prepare(
            'SELECT request_hash,session_id FROM session_creation_receipts WHERE operation_id=?',
          )
          .get(input.operationId) as
          | { request_hash: string; session_id: string | null }
          | undefined;
        if (prior) {
          if (prior.request_hash !== hash)
            return {
              ok: false,
              error: 'revision_conflict',
              message: 'This creation key was used with different input.',
            };
          const session = prior.session_id ? this.session(prior.session_id) : null;
          if (!session || session.projectId !== input.projectId)
            return {
              ok: false,
              error: 'not_found',
              message: 'The created conversation is no longer in this project.',
            };
          return { ok: true, session };
        }
      }
      const result = this.writeSession(
        this.sql.insertSession,
        planSessionCreate(input, { now: this.clock.nowIso(), sessionId: this.newId('session') }),
      );
      if (result.ok && input.operationId)
        this.db
          .prepare(
            'INSERT INTO session_creation_receipts(operation_id,request_hash,session_id) VALUES (?,?,?)',
          )
          .run(input.operationId, hash, result.session.sessionId);
      return result;
    })();
  }

  importedSession(source: CliSessionSource, nativeSessionId: string) {
    const row = this.sql.importedSession.get(source, nativeSessionId) as
      | { session_id: string }
      | undefined;
    return row ? this.session(row.session_id) : null;
  }

  importedHistory(sessionId: string): ImportedCliHistory | null {
    const row = this.sql.importedHistory.get(sessionId) as
      | {
          origin_json: string;
          messages_json: string;
        }
      | undefined;
    return row
      ? ImportedCliHistory.parse({
          origin: JSON.parse(row.origin_json),
          messages: JSON.parse(row.messages_json),
        })
      : null;
  }

  createImportedSession(input: {
    projectId: string;
    title: string;
    nativeSessionId: string;
    history: ImportedCliHistory;
  }): SessionResult {
    return this.db.transaction((): SessionResult => {
      const insertImportedHistory = this.sql.insertImportedHistory;
      const { projectId, title, nativeSessionId } = input;
      const history = ImportedCliHistory.parse(input.history);
      const existing = this.importedSession(history.origin.source, nativeSessionId);
      if (existing)
        return existing.projectId === projectId
          ? { ok: true, session: existing }
          : { ok: false, error: 'not_found', message: 'no matching CLI session in this project' };
      const refused = projectRefusal(this.project(projectId), projectId);
      if (refused) return refused;
      const result = this.writeSession(
        this.sql.insertSession,
        planSessionCreate(
          { projectId, title },
          {
            now: history.origin.importedAt,
            sessionId: this.newId('session'),
          },
        ),
      );
      if (!result.ok) return result;
      insertImportedHistory.run(
        history.origin.source,
        nativeSessionId,
        result.session.sessionId,
        JSON.stringify(history.origin),
        JSON.stringify(history.messages),
      );
      const session = this.session(result.session.sessionId);
      if (!session) throw new Error('imported session was not saved');
      return { ok: true, session };
    })();
  }

  activeReview(projectId: string, repository: string, number: number) {
    const id = this.db
      .prepare(`SELECT id FROM work_sessions WHERE project_id=? AND archived_at IS NULL
      AND lower(json_extract(review_pr_origin_json,'$.repository'))=lower(?) AND json_extract(review_pr_origin_json,'$.number')=?`)
      .pluck()
      .get(projectId, repository, number) as string | undefined;
    return id ? this.session(id) : null;
  }

  async updateSession(
    sessionId: string,
    change: SessionChange,
    isStartingWork?: () => boolean,
  ): Promise<SessionResult> {
    return this.db.transaction((): SessionResult => {
      const previous = this.session(sessionId);
      const result = planSessionUpdate(previous, sessionId, change, this.clock.nowIso());
      if (!result.ok) return result;
      if (
        change.archived === true &&
        !previous?.archivedAt &&
        (unfinishedSessionRunIds(this.db, sessionId).length || isStartingWork?.())
      )
        return {
          ok: false,
          error: 'run_active',
          message: 'This conversation still has active work.',
        };
      if (
        previous?.archivedAt &&
        !result.session.archivedAt &&
        previous.reviewPrOrigin &&
        this.activeReview(
          previous.projectId,
          previous.reviewPrOrigin.repository,
          previous.reviewPrOrigin.number,
        )
      )
        return {
          ok: false,
          error: 'revision_conflict',
          message: 'An active review session already exists for this PR',
        };
      if (change.pinned && previous?.triage?.settled)
        this.db
          .prepare('UPDATE work_sessions SET triage_json=? WHERE id=?')
          .run(JSON.stringify(result.session.triage), sessionId);
      if (change.pinned === false && previous?.pinned)
        this.db
          .prepare(`UPDATE work_sessions SET triage_evidence_at=nullif(max(
          coalesce(triage_evidence_at,''),
          coalesce((SELECT max(observed_at) FROM session_triage_observations WHERE session_id=@id),''),
          coalesce((SELECT max(created_at) FROM review_decisions WHERE session_id=@id AND decision='approved'),'')
        ),'') WHERE id=@id`)
          .run({ id: sessionId });
      return this.saveSession(result);
    })();
  }

  async addSessionEntry(sessionId: string, entry: NewSessionEntry): Promise<SessionResult> {
    return this.db.transaction(() => {
      const now = this.clock.nowIso();
      const current = this.session(sessionId);
      const planned = planSessionEntry(current, sessionId, entry, {
        now,
        entryId: this.newId('entry'),
      });
      if (!planned.ok || planned.session === current) return planned;
      const saved = this.saveEntry(planned, planned.session.entries.at(-1)!);
      if (saved.ok && (entry.state === 'refused' || entry.state === 'undelivered'))
        recordSessionTriageActivity(this.db, sessionId, 'failure', now);
      return saved;
    })();
  }

  async updateSessionEntry(
    sessionId: string,
    entryId: string,
    change: SessionEntryChange,
  ): Promise<SessionResult> {
    return this.updateSessionEntryNow(sessionId, entryId, change);
  }

  updateSessionEntryNow(
    sessionId: string,
    entryId: string,
    change: SessionEntryChange,
  ): SessionResult {
    return this.db.transaction(() => {
      const current = this.session(sessionId);
      const now = this.clock.nowIso();
      const planned = planSessionEntryUpdate(current, sessionId, entryId, change, now);
      if (!planned.ok || planned.session === current) return planned;
      const saved = this.saveEntry(
        planned,
        planned.session.entries.find((entry) => entry.entryId === entryId)!,
      );
      if (
        saved.ok &&
        (change.state === 'refused' || change.state === 'undelivered') &&
        current?.entries.find((entry) => entry.entryId === entryId)?.state !== change.state
      )
        recordSessionTriageActivity(this.db, sessionId, 'failure', now);
      return saved;
    })();
  }

  private saveEntry(
    result: Extract<SessionResult, { ok: true }>,
    entry: WorkSession['entries'][number],
  ): SessionResult {
    if (!ownsSessionRun(this.db, result.session.sessionId, entry.runId, entry.executionId))
      return {
        ok: false,
        error: 'not_found',
        message: 'No such run or execution in this session.',
      };
    return this.saveSession(result);
  }

  private newId(prefix: string) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }

  /** Synchronous for services that atomically bind a session change to a durable receipt. */
  saveSession(result: SessionResult): SessionResult {
    return this.writeSession(this.sql.upsertSession, result);
  }

  private writeSession(
    statement: typeof this.sql.upsertSession,
    result: SessionResult,
  ): SessionResult {
    if (!result.ok) return result;
    const s = result.session;
    const saved = statement.run({
      ...s,
      pinned: s.pinned ? 1 : 0,
      autoTitle: s.autoTitle ? 1 : 0,
      entries: JSON.stringify(s.entries),
      choiceJson: s.choice ? JSON.stringify(s.choice) : null,
      meetingJson: s.meeting ? JSON.stringify(s.meeting) : null,
      criteriaJson: JSON.stringify(s.criteria ?? []),
      autoStartFlag: s.autoStart === false ? 0 : 1,
      advisorJson: s.advisor ? JSON.stringify(s.advisor) : null,
    });
    if (!saved.changes)
      return { ok: false, error: 'revision_conflict', message: 'Session ID already in use.' };
    return result;
  }

  /** Synchronous read for the same database transaction as saveSession. */
  session(sessionId: string): StoredWorkSession | null {
    const row = this.sql.session.get(sessionId) as SessionRow | undefined;
    return row ? sessionFromRow(row) : null;
  }

  private project(projectId: string): ProjectSummary | null {
    const row = this.sql.project.get(projectId) as ProjectRow | undefined;
    return row ? projectFromRow(row) : null;
  }
}

interface ProjectRow {
  pinned_at: string | null;
  id: string;
  name: string;
  description: string;
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

interface SessionRow {
  id: string;
  project_id: string;
  title: string;
  objective: string;
  pinned: number;
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  entries_json: string;
  choice_json: string | null;
  auto_title: number;
  meeting_json: string | null;
  criteria_json: string;
  auto_start: number;
  advisor_json: string | null;
  parent_session_id: string | null;
  delegation_origin_json: string | null;
  comparison_origin_json: string | null;
  triage_json: string | null;
  review_pr_origin_json: string | null;
  import_json?: string | null;
}

function sessionFromRow(row: SessionRow): StoredWorkSession {
  return {
    reviewPrOrigin: row.review_pr_origin_json ? readJson(row.review_pr_origin_json, row.id) : null,
    sessionId: row.id,
    projectId: row.project_id,
    title: row.title,
    autoTitle: row.auto_title === 1,
    objective: row.objective,
    criteria: readJson(row.criteria_json, row.id),
    pinned: row.pinned === 1,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    autoStart: row.auto_start !== 0,
    advisor: row.advisor_json === null ? null : readJson(row.advisor_json, row.id),
    parentSessionId: row.parent_session_id,
    delegationOrigin:
      row.delegation_origin_json === null ? null : readJson(row.delegation_origin_json, row.id),
    comparisonOrigin:
      row.comparison_origin_json === null ? null : readJson(row.comparison_origin_json, row.id),
    ...(row.triage_json
      ? { triage: readJson<WorkSession['triage']>(row.triage_json, row.id) }
      : {}),
    ...(row.import_json
      ? { imported: readJson<WorkSession['imported']>(row.import_json, row.id) }
      : {}),
    entries: readJson(row.entries_json, row.id),
    choice: row.choice_json === null ? null : readJson(row.choice_json, row.id),
    ...(row.meeting_json === null ? {} : { meeting: readJson(row.meeting_json, row.id) }),
  };
}

function projectFromRow(row: ProjectRow): ProjectSummary {
  return {
    projectId: row.id,
    pinnedAt: row.pinned_at,
    name: row.name,
    description: row.description,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  };
}

function readJson<T = unknown>(text: string, sessionId: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Saved conversation ${sessionId} cannot be read.`);
  }
}
