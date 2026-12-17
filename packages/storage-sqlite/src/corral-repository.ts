import { createHash } from 'node:crypto';
import {
  type CliSessionSource,
  type Clock,
  type CorralDefinition,
  canonicalJson,
  ImportedCliHistory,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  type CorralRecord,
  type CorralRepository,
  type CorralSummary,
  DEFAULT_PROJECT_ID,
  type DefinitionSource,
  definitionHash,
  type NewSession,
  type NewSessionEntry,
  type ProjectChange,
  type ProjectResult,
  type ProjectSummary,
  parseCorralRecord,
  planDuplicate,
  planMove,
  planProjectCreate,
  planProjectUpdate,
  planSave,
  planSessionCreate,
  planSessionEntry,
  planSessionEntryUpdate,
  planSessionUpdate,
  projectRefusal,
  restoreSessionChoices,
  type SaveRequest,
  type SaveResult,
  type SessionChange,
  type SessionEntryChange,
  type SessionResult,
  type SessionTitle,
  StoredCorralDefinition,
  StoredCorralDefinitionDraft,
  type StoredWorkSession,
  sortProjects,
  sortSessions,
  type WorkSession,
} from '@corral/core';
import type { Db } from './database.ts';
import { recordSessionTriageActivity } from './session-triage-activity.ts';

export const publishedWorkSessions = `(SELECT s.* FROM work_sessions s WHERE NOT EXISTS (
  SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=s.id AND d.ready=0))`;

export class SqliteCorralRepository implements CorralRepository, DefinitionSource {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly newCorralId: () => string;
  private readonly newProjectId: () => string;
  private readonly sql;

  constructor(
    db: Db,
    options: { clock: Clock; newCorralId: () => string; newProjectId?: () => string },
  ) {
    this.db = db;
    this.clock = options.clock;
    this.newCorralId = options.newCorralId;
    this.newProjectId =
      options.newProjectId ?? (() => `project_${globalThis.crypto.randomUUID().slice(0, 8)}`);
    db.prepare(`UPDATE work_sessions
      SET triage_json=json_set(triage_json, '$.settled', json('false'),
        '$.resurfaced', json_object('reason','manual','at',?)), revision=revision+1
      WHERE pinned=1 AND json_extract(triage_json,'$.settled')=1`).run(this.clock.nowIso());
    const tables = new Set(
      db
        .prepare<[], string>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('imported_cli_sessions','conversation_branch_drafts','project_lifecycle_events')",
        )
        .pluck()
        .all(),
    );
    const hasImportedSessions = tables.has('imported_cli_sessions');
    const visibleProjects = tables.has('project_lifecycle_events')
      ? 'SELECT * FROM projects WHERE deleted_at IS NULL'
      : 'SELECT *, NULL AS pinned_at FROM projects';
    const sessionRows = tables.has('conversation_branch_drafts')
      ? publishedWorkSessions
      : 'work_sessions';
    const reviewOrigin = db
      .prepare(
        "SELECT 1 FROM pragma_table_info('work_sessions') WHERE name='review_pr_origin_json'",
      )
      .get()
      ? 'review_pr_origin_json'
      : 'NULL';
    const importOrigin = hasImportedSessions
      ? '(SELECT origin_json FROM imported_cli_sessions WHERE session_id = work_sessions.id)'
      : 'NULL';
    this.sql = {
      list: db.prepare(
        `SELECT c.id, c.name, c.definition_revision, c.updated_at,
           c.project_id, d.definition_json
         FROM corrals c JOIN definition_versions d
           ON d.corral_id = c.id AND d.revision = c.definition_revision
         ORDER BY c.updated_at DESC, c.name`,
      ),
      corral: db.prepare(
        `SELECT c.id, c.name, c.definition_revision, c.updated_at,
           c.project_id, d.definition_json, d.definition_hash
         FROM corrals c
         JOIN definition_versions d ON d.corral_id = c.id AND d.revision = c.definition_revision
         WHERE c.id = ?`,
      ),
      definition: db.prepare(
        'SELECT definition_json FROM definition_versions WHERE corral_id = ? AND revision = ?',
      ),
      upsertCorral: db.prepare(
        `INSERT INTO corrals (id, name, definition_revision, updated_at, project_id)
         VALUES (@id, @name, @definitionRevision, @updatedAt, @projectId)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name,
           definition_revision = excluded.definition_revision, updated_at = excluded.updated_at,
           project_id = excluded.project_id`,
      ),
      insertDefinition: db.prepare(
        `INSERT INTO definition_versions (corral_id, revision, definition_hash, definition_json,
           created_at) VALUES (?, ?, ?, ?, ?)`,
      ),
      remove: db.prepare('DELETE FROM corrals WHERE id = ?'),
      projects: db.prepare(visibleProjects),
      project: db.prepare(`SELECT * FROM (${visibleProjects}) WHERE id = ?`),
      upsertProject: db.prepare(
        `INSERT INTO projects (id, name, description, revision, created_at, updated_at,
           archived_at)
         VALUES (@projectId, @name, @description, @revision, @createdAt, @updatedAt, @archivedAt)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name,
           description = excluded.description, revision = excluded.revision,
           updated_at = excluded.updated_at, archived_at = excluded.archived_at`,
      ),
      moveCorral: db.prepare('UPDATE corrals SET project_id = ?, updated_at = ? WHERE id = ?'),
      sessions: db.prepare(
        `SELECT id, project_id, corral_id, title, objective, pinned, revision, created_at,
           updated_at, archived_at, entries_json, auto_json, auto_title, meeting_json, criteria_json,
           auto_start, advisor_json, parent_session_id, delegation_origin_json, comparison_origin_json, triage_json,
           ${reviewOrigin} AS review_pr_origin_json, ${importOrigin} AS import_json
           FROM ${sessionRows} AS work_sessions WHERE project_id = ?`,
      ),
      sessionTitles: db.prepare(
        `SELECT id, title, archived_at, meeting_json IS NOT NULL AS meeting FROM ${sessionRows} AS work_sessions
           WHERE project_id = ? ORDER BY pinned DESC, updated_at DESC, id ASC`,
      ),
      activeRun: db.prepare(
        `SELECT 1 FROM runs WHERE session_id = ? AND status NOT IN (${[...TERMINAL_RUN_STATUSES]
          .map(() => '?')
          .join(',')}) LIMIT 1`,
      ),
      session: db.prepare(
        `SELECT id, project_id, corral_id, title, objective, pinned, revision, created_at,
           updated_at, archived_at, entries_json, auto_json, auto_title, meeting_json, criteria_json,
           auto_start, advisor_json, parent_session_id, delegation_origin_json, comparison_origin_json, triage_json,
           ${reviewOrigin} AS review_pr_origin_json, ${importOrigin} AS import_json
           FROM ${sessionRows} AS work_sessions WHERE id = ?`,
      ),
      upsertSession: db.prepare(
        `INSERT INTO work_sessions (id, project_id, corral_id, title, objective, pinned, revision,
           created_at, updated_at, archived_at, entries_json, auto_json, auto_title, meeting_json,
           criteria_json, auto_start, advisor_json)
         VALUES (@sessionId, @projectId, @corralId, @title, @objective, @pinned, @revision,
           @createdAt, @updatedAt, @archivedAt, @entries, @auto, @autoTitle, @meetingJson,
           @criteriaJson, @autoStartFlag, @advisorJson)
         ON CONFLICT (id) DO UPDATE SET corral_id = excluded.corral_id, title = excluded.title,
           auto_json = excluded.auto_json, auto_title = excluded.auto_title,
           meeting_json = excluded.meeting_json, criteria_json = excluded.criteria_json,
           auto_start = excluded.auto_start, advisor_json = excluded.advisor_json,
           objective = excluded.objective, pinned = excluded.pinned,
           revision = excluded.revision, updated_at = excluded.updated_at,
           archived_at = excluded.archived_at, entries_json = excluded.entries_json`,
      ),
      importedSession: hasImportedSessions
        ? db.prepare(
            'SELECT session_id FROM imported_cli_sessions WHERE source = ? AND native_session_id = ?',
          )
        : null,
      importedHistory: hasImportedSessions
        ? db.prepare(
            'SELECT origin_json, messages_json FROM imported_cli_sessions WHERE session_id = ?',
          )
        : null,
      insertImportedHistory: hasImportedSessions
        ? db.prepare(
            'INSERT INTO imported_cli_sessions (source, native_session_id, session_id, origin_json, messages_json) VALUES (?, ?, ?, ?, ?)',
          )
        : null,
    };
  }

  async list(): Promise<CorralSummary[]> {
    const rows = this.sql.list.all() as {
      id: string;
      name: string;
      definition_revision: number;
      updated_at: string;
      project_id: string | null;
      definition_json: string;
    }[];
    return rows.map((row) => ({
      corralId: row.id,
      projectId: row.project_id ?? DEFAULT_PROJECT_ID,
      name: row.name,
      definitionRevision: row.definition_revision,
      nodeCount: readJson<{ nodes?: unknown[] }>(row.definition_json, row.id).nodes?.length ?? 0,
      updatedAt: row.updated_at,
    }));
  }

  async get(corralId: string): Promise<CorralRecord | null> {
    return this.read(corralId);
  }

  async getRevision(corralId: string, definitionRevision: number) {
    return this.getDefinition(corralId, definitionRevision);
  }

  async save(request: SaveRequest): Promise<SaveResult> {
    return this.db.transaction(() => this.saveRequest(request)).immediate();
  }

  private saveRequest(request: SaveRequest): SaveResult {
    if (request.expectedDefinitionRevision === null) {
      const projectId = request.projectId ?? DEFAULT_PROJECT_ID;
      const refused = projectRefusal(this.project(projectId), projectId);
      if (refused) return refused;
    }
    const current =
      request.expectedDefinitionRevision === null && request.createId === undefined
        ? null
        : this.read(request.definition.id);
    return this.persist(planSave(current, request, this.context()));
  }

  async duplicate(corralId: string, name: string): Promise<SaveResult> {
    return this.db.transaction(() =>
      this.persist(planDuplicate(this.read(corralId), corralId, name, this.context())),
    )();
  }

  async remove(corralId: string): Promise<void> {
    this.sql.remove.run(corralId);
  }

  async listProjects(): Promise<ProjectSummary[]> {
    return sortProjects((this.sql.projects.all() as ProjectRow[]).map(projectFromRow));
  }

  async createProject(input: { name: string; description?: string }): Promise<ProjectResult> {
    const planned = planProjectCreate(input, {
      now: this.clock.nowIso(),
      projectId: this.newProjectId(),
    });
    if (planned.ok) this.sql.upsertProject.run(planned.project);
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
      if (planned.ok) this.sql.upsertProject.run(planned.project);
      return planned;
    })();
  }

  async moveCorral(corralId: string, projectId: string): Promise<SaveResult> {
    return this.db.transaction(() => {
      const refused = projectRefusal(this.project(projectId), projectId);
      if (refused) return refused;
      const moved = planMove(this.read(corralId), corralId, projectId, this.clock.nowIso());
      if (moved.ok) this.sql.moveCorral.run(projectId, moved.record.updatedAt, corralId);
      return moved;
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
      if (refused && !refused.ok)
        return { ok: false, error: 'not_found', message: refused.message };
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
      const result = this.saveSession(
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
    const row = this.sql.importedSession?.get(source, nativeSessionId) as
      | { session_id: string }
      | undefined;
    return row ? this.session(row.session_id) : null;
  }

  importedHistory(sessionId: string): ImportedCliHistory | null {
    const row = this.sql.importedHistory?.get(sessionId) as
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
      if (!insertImportedHistory)
        throw new Error('imported CLI sessions require a migrated database');
      const { projectId, title, nativeSessionId } = input;
      const history = ImportedCliHistory.parse(input.history);
      const existing = this.importedSession(history.origin.source, nativeSessionId);
      if (existing)
        return existing.projectId === projectId
          ? { ok: true, session: existing }
          : { ok: false, error: 'not_found', message: 'no matching CLI session in this project' };
      const refused = projectRefusal(this.project(projectId), projectId);
      if (refused && !refused.ok)
        return { ok: false, error: 'not_found', message: refused.message };
      const result = this.saveSession(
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
        (this.sql.activeRun.get(sessionId, ...TERMINAL_RUN_STATUSES) || isStartingWork?.())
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
      const saved = this.saveSession(
        planSessionEntry(current, sessionId, entry, {
          now,
          entryId: this.newId('entry'),
        }),
      );
      if (
        saved.ok &&
        saved.session !== current &&
        (entry.state === 'refused' || entry.state === 'undelivered')
      )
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
      const saved = this.saveSession(
        planSessionEntryUpdate(current, sessionId, entryId, change, now),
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

  private newId(prefix: string) {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }

  /** Synchronous for services that atomically bind a session change to a durable receipt. */
  saveSession(result: SessionResult): SessionResult {
    if (!result.ok) return result;
    const s = result.session;
    this.sql.upsertSession.run({
      ...s,
      pinned: s.pinned ? 1 : 0,
      autoTitle: s.autoTitle ? 1 : 0,
      entries: JSON.stringify(s.entries),
      auto: s.auto ? JSON.stringify(s.auto) : null,
      meetingJson: s.meeting ? JSON.stringify(s.meeting) : null,
      criteriaJson: JSON.stringify(s.criteria ?? []),
      autoStartFlag: s.autoStart === false ? 0 : 1,
      advisorJson: s.advisor ? JSON.stringify(s.advisor) : null,
    });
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

  /** A saved revision as a runnable definition, or null if it is missing or unfinished. */
  getDefinition(corralId: string, definitionRevision: number): CorralDefinition | null {
    const row = this.sql.definition.get(corralId, definitionRevision) as
      | { definition_json: string }
      | undefined;
    if (!row) return null;
    const parsed = StoredCorralDefinition.safeParse(readJson(row.definition_json, corralId));
    return parsed.success ? parsed.data : null;
  }

  private context() {
    return {
      now: this.clock.nowIso(),
      newCorralId: this.newCorralId,
      firstDefinitionHash: this.firstDefinitionHash,
    };
  }

  private readonly firstDefinitionHash = (corralId: string): string | null => {
    const row = this.sql.definition.get(corralId, 1) as { definition_json: string } | undefined;
    if (!row) return null;
    const parsed = StoredCorralDefinitionDraft.safeParse(readJson(row.definition_json, corralId));
    return parsed.success ? definitionHash(parsed.data) : null;
  };

  private read(corralId: string): CorralRecord | null {
    const row = this.sql.corral.get(corralId) as
      | {
          id: string;
          name: string;
          definition_revision: number;
          updated_at: string;
          project_id: string | null;
          definition_json: string;
          definition_hash: string;
        }
      | undefined;
    if (!row) return null;
    return parseCorralRecord(
      {
        corralId: row.id,
        projectId: row.project_id ?? DEFAULT_PROJECT_ID,
        name: row.name,
        definition: readJson(row.definition_json, row.id),
        definitionRevision: row.definition_revision,
        definitionHash: row.definition_hash,
        updatedAt: row.updated_at,
      },
      row.id,
    );
  }

  private persist(result: SaveResult): SaveResult {
    if (!result.ok || !result.changed.definition) return result;
    const { record } = result;
    this.sql.upsertCorral.run({
      id: record.corralId,
      name: record.name,
      definitionRevision: record.definitionRevision,
      updatedAt: record.updatedAt,
      projectId: record.projectId,
    });
    this.sql.insertDefinition.run(
      record.corralId,
      record.definitionRevision,
      record.definitionHash,
      JSON.stringify(record.definition),
      record.updatedAt,
    );
    return result;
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
  corral_id: string | null;
  title: string;
  objective: string;
  pinned: number;
  revision: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  entries_json: string;
  auto_json: string | null;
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
  return restoreSessionChoices({
    reviewPrOrigin: row.review_pr_origin_json ? readJson(row.review_pr_origin_json, row.id) : null,
    sessionId: row.id,
    projectId: row.project_id,
    corralId: row.corral_id,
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
    auto: row.auto_json === null ? null : readJson(row.auto_json, row.id),
    ...(row.meeting_json === null ? {} : { meeting: readJson(row.meeting_json, row.id) }),
  });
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

function readJson<T = unknown>(text: string, corralId: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Saved Corral ${corralId} cannot be read.`);
  }
}
