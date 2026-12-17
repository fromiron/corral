import Database from 'better-sqlite3';
import { CANDIDATE_MIGRATION } from './candidate-migration.ts';
import { COMMAND_MIGRATION } from './command-migration.ts';
import { CONVERSATION_COMPLETIONS_MIGRATION } from './conversation-completions-migration.ts';
import { CORRAL_OPERATION_MIGRATION } from './corral-operation-migration.ts';
import { EXECUTION_REVIEW_MIGRATION } from './execution-review-migration.ts';
import { MEDIA_ARTIFACT_MIGRATION } from './media-migration.ts';
import { PACKAGE_MIGRATION } from './package-migration.ts';
import { cutOverPermissions } from './permission-cutover.ts';
import { SqliteProjectToolStore } from './project-tool-store.ts';
import { RUN_RESULT_MIGRATION } from './run-result-migration.ts';
import { RUN_SCHEDULES_MIGRATION, SCHEDULE_MIGRATION } from './schedule-migration.ts';
import { WORKBENCH_MIGRATION } from './workbench-migration.ts';

// One SQLite file per workspace. Durable settings follow the spike:
// WAL, foreign keys, FULL sync. Schema changes are numbered migrations recorded in
// `user_version`; a file from a newer build is refused, never "fixed" in place.

export type Db = Database.Database;

export interface Migration {
  name: string;
  sql: string;
  data?: (db: Db) => void;
}

const IMMUTABLE = (table: string) => `
CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT, '${table} rows are immutable'); END;
CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT, '${table} rows are immutable'); END;
`;

function addColumns(db: Db, table: string, columns: Record<string, string>) {
  const present = new Set(
    (db.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string }[]).map(
      (column) => column.name,
    ),
  );
  for (const [name, definition] of Object.entries(columns))
    if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

export const MIGRATIONS: readonly Migration[] = [
  {
    name: '0001_initial',
    sql: `
CREATE TABLE corrals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  definition_revision INTEGER NOT NULL CHECK (definition_revision >= 1),
  layout_revision INTEGER NOT NULL CHECK (layout_revision >= 1),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE definition_versions (
  corral_id TEXT NOT NULL REFERENCES corrals(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  definition_hash TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (corral_id, revision)
) STRICT;

CREATE TABLE layouts (
  corral_id TEXT NOT NULL REFERENCES corrals(id) ON DELETE CASCADE,
  layout_revision INTEGER NOT NULL,
  definition_revision INTEGER NOT NULL,
  layout_json TEXT NOT NULL,
  PRIMARY KEY (corral_id, layout_revision)
) STRICT;

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  corral_id TEXT NOT NULL,
  definition_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  projection_json TEXT NOT NULL,
  started_at TEXT NOT NULL
) STRICT;
CREATE INDEX runs_by_start ON runs (started_at DESC);

CREATE TABLE run_events (
  run_id TEXT NOT NULL REFERENCES runs(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  event_json TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) STRICT;

CREATE TABLE commands (
  scope TEXT NOT NULL,
  command_id TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id),
  payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  directive_id TEXT,
  PRIMARY KEY (scope, command_id)
) STRICT;

CREATE TABLE artifact_texts (
  run_id TEXT NOT NULL REFERENCES runs(id),
  artifact_version_id TEXT NOT NULL,
  text_body TEXT NOT NULL,
  PRIMARY KEY (run_id, artifact_version_id)
) STRICT;

-- Current state of effects, kept in the same transaction as the events that change it.
CREATE TABLE effect_intents (
  effect_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT
) STRICT;
${IMMUTABLE('run_events')}
${IMMUTABLE('artifact_texts')}
`,
  },
  {
    name: '0002_imported_inputs',
    sql: `
CREATE TABLE imported_inputs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('document', 'source')),
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  text TEXT NOT NULL,
  url TEXT
) STRICT;
${IMMUTABLE('imported_inputs')}
`,
  },
  {
    // projects group Corrals and runs. Existing rows join the default project; no
    // row of an immutable table is touched, and no id changes.
    name: '0003_projects',
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
) STRICT;
INSERT INTO projects (id, name, description, revision, created_at, updated_at, archived_at)
VALUES ('default', '', '', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL);
ALTER TABLE corrals ADD COLUMN project_id TEXT REFERENCES projects(id);
UPDATE corrals SET project_id = 'default';
ALTER TABLE runs ADD COLUMN project_id TEXT REFERENCES projects(id);
UPDATE runs SET project_id = 'default';
CREATE INDEX corrals_by_project ON corrals (project_id);
CREATE INDEX runs_by_project ON runs (project_id, started_at DESC);
`,
  },
  {
    // work sessions continue a purpose over several runs. A run names its session in
    // a new column; snapshots and events are untouched.
    name: '0004_sessions',
    sql: `
CREATE TABLE work_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  corral_id TEXT,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  entries_json TEXT NOT NULL
) STRICT;
CREATE INDEX work_sessions_by_project ON work_sessions (project_id, updated_at DESC);
ALTER TABLE runs ADD COLUMN session_id TEXT;
CREATE INDEX runs_by_session ON runs (session_id);
`,
  },
  {
    // a project's linked folder, sessions' managed worktrees, snapshots (git trees),
    // every file write the broker made, and verification results.
    name: '0005_workspaces',
    sql: `
CREATE TABLE workspace_bindings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id),
  root_path TEXT NOT NULL,
  is_git INTEGER NOT NULL CHECK (is_git IN (0, 1)),
  trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
  verify_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE session_worktrees (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id),
  binding_id TEXT NOT NULL REFERENCES workspace_bindings(id),
  worktree_path TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  base_tree TEXT NOT NULL,
  reviewed_tree TEXT,
  created_at TEXT NOT NULL,
  removed_at TEXT
) STRICT;
CREATE TABLE run_snapshots (
  run_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('start', 'end')),
  session_id TEXT NOT NULL,
  tree TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  PRIMARY KEY (run_id, phase)
) STRICT;
CREATE TABLE file_operations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('write', 'delete', 'move')),
  path TEXT NOT NULL,
  to_path TEXT,
  before_hash TEXT,
  after_hash TEXT,
  state TEXT NOT NULL CHECK (state IN ('planned', 'applied', 'failed', 'uncertain')),
  detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX file_operations_by_session ON file_operations (session_id, created_at);
CREATE TABLE verifications (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  command_json TEXT NOT NULL,
  tree TEXT NOT NULL,
  exit_code INTEGER,
  signal TEXT,
  timed_out INTEGER NOT NULL CHECK (timed_out IN (0, 1)),
  duration_ms INTEGER,
  output_tail TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'passed', 'failed', 'error')),
  started_at TEXT NOT NULL,
  ended_at TEXT
) STRICT;
CREATE INDEX verifications_by_session ON verifications (session_id, started_at);
`,
  },
  {
    // review comments fixed to two trees, review decisions, applying an approved
    // change set to the linked folder and reverting it, file by file.
    name: '0006_review',
    sql: `
ALTER TABLE session_worktrees ADD COLUMN reviewed_at TEXT;
CREATE TABLE review_comments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  from_tree TEXT NOT NULL,
  to_tree TEXT NOT NULL,
  path TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('before', 'after')),
  start_line INTEGER NOT NULL CHECK (start_line >= 1),
  end_line INTEGER NOT NULL CHECK (end_line >= start_line),
  quote TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'submitted', 'addressed', 'obsolete')),
  batch_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX review_comments_by_session ON review_comments (session_id, created_at);
CREATE TABLE feedback_batches (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  intent TEXT NOT NULL CHECK (intent IN ('steer', 'next')),
  run_id TEXT,
  execution_id TEXT,
  text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sent', 'refused')),
  detail TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE review_decisions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  from_tree TEXT NOT NULL,
  to_tree TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'changes_requested')),
  note TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE integrations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  decision_id TEXT NOT NULL REFERENCES review_decisions(id),
  from_tree TEXT NOT NULL,
  to_tree TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('applying', 'applied', 'partial', 'conflict', 'reverted', 'failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE integration_files (
  integration_id TEXT NOT NULL REFERENCES integrations(id),
  path TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('write', 'delete')),
  expected_hash TEXT,
  after_hash TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('planned', 'applied', 'skipped', 'conflict', 'failed',
    'reverted', 'revert_conflict', 'uncertain')),
  detail TEXT,
  PRIMARY KEY (integration_id, path)
) STRICT;
`,
  },
  {
    name: '0007_personal_harness',
    sql: `
CREATE TABLE harness_resources (
  hash TEXT PRIMARY KEY,
  resource_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE harness_resource_trust (
  hash TEXT PRIMARY KEY REFERENCES harness_resources(hash),
  trusted_at TEXT
) STRICT;
CREATE TABLE harness_profile_revisions (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  profile_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision)
) STRICT;
CREATE TABLE harness_defaults (
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'project')),
  scope_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  profile_id TEXT,
  profile_revision INTEGER,
  PRIMARY KEY (scope, scope_id),
  FOREIGN KEY (profile_id, profile_revision) REFERENCES harness_profile_revisions(profile_id, revision)
) STRICT;
${IMMUTABLE('harness_resources')}
${IMMUTABLE('harness_profile_revisions')}
`,
  },
  {
    name: '0008_project_tools',
    sql: `
CREATE TABLE project_tool_revisions (
  project_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  config_json TEXT NOT NULL,
  PRIMARY KEY (project_id, revision)
) STRICT;
CREATE TABLE project_tool_trust (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('check', 'lsp')),
  tool_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  trusted_at TEXT,
  PRIMARY KEY (project_id, kind, tool_id, fingerprint)
) STRICT;
${IMMUTABLE('project_tool_revisions')}
`,
    data(db) {
      const rows = db
        .prepare('SELECT project_id, verify_json, updated_at FROM workspace_bindings')
        .all() as { project_id: string; verify_json: string; updated_at: string }[];
      for (const row of rows) {
        const store = new SqliteProjectToolStore(db, {
          nowIso: () => row.updated_at,
          monotonicMs: () => 0,
        });
        store.save(row.project_id, 0, { checks: JSON.parse(row.verify_json), lspServers: [] });
      }
    },
  },
  {
    name: '0009_verification_reports',
    sql: 'ALTER TABLE verifications ADD COLUMN report_json TEXT;',
  },
  {
    name: '0010_mcp_trust',
    sql: `
CREATE TABLE project_tool_trust_next (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('check', 'lsp', 'mcp')),
  tool_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  trusted_at TEXT,
  PRIMARY KEY (project_id, kind, tool_id, fingerprint)
) STRICT;
INSERT INTO project_tool_trust_next SELECT * FROM project_tool_trust;
DROP TABLE project_tool_trust;
ALTER TABLE project_tool_trust_next RENAME TO project_tool_trust;
`,
  },
  {
    name: '0011_lsp_proposals',
    sql: `
CREATE TABLE lsp_proposals (
 id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL,
 content_json TEXT NOT NULL,
 summary_json TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','applying','applied','partial','failed','stale','dismissed')),
 outcomes_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX lsp_proposals_by_session ON lsp_proposals(session_id,created_at);
`,
  },
  {
    name: '0012_harness_management',
    sql: `
CREATE TABLE harness_entry_management (
  hash TEXT NOT NULL REFERENCES harness_resources(hash),
  entry TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('skill','extension')),
  revision INTEGER NOT NULL,
  archived_at TEXT,
  successor_json TEXT,
  display_name TEXT,
  PRIMARY KEY(hash, entry, kind)
) STRICT;
CREATE TABLE harness_profile_management (
  profile_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  archived_at TEXT
) STRICT;
CREATE TABLE harness_management_receipts (
  operation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL
) STRICT;
`,
  },
  {
    // the model and reasoning an auto session uses; NULL until chosen.
    name: '0013_session_auto',
    sql: 'ALTER TABLE work_sessions ADD COLUMN auto_json TEXT;',
  },
  {
    name: '0014_auto_command_identity',
    sql: 'ALTER TABLE commands ADD COLUMN original_request_hash TEXT;',
  },
  {
    name: '0015_file_checkpoints',
    sql: `
CREATE TABLE file_checkpoints (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  run_id TEXT,
  kind TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  manifest_hash TEXT,
  state TEXT NOT NULL CHECK (state IN ('incomplete', 'ready', 'expired')),
  pinned INTEGER NOT NULL CHECK (pinned IN (0,1)),
  created_at TEXT NOT NULL,
  UNIQUE (run_id, kind)
) STRICT;
CREATE INDEX checkpoints_by_session ON file_checkpoints (session_id, created_at);
CREATE TABLE checkpoint_restores (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL
) STRICT;
`,
  },
  {
    name: '0016_input_images',
    sql: `CREATE TABLE input_images (
      session_id TEXT NOT NULL REFERENCES work_sessions(id), id TEXT NOT NULL,
      metadata_json TEXT NOT NULL, body BLOB NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (session_id,id)
    ) STRICT;`,
  },
  {
    name: '0017_runtime_file_checkpoints',
    sql: `CREATE TABLE file_checkpoints_next (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES work_sessions(id),
      run_id TEXT, kind TEXT NOT NULL, manifest_json TEXT NOT NULL, manifest_hash TEXT,
      state TEXT NOT NULL CHECK (state IN ('incomplete','ready','expired')),
      pinned INTEGER NOT NULL CHECK (pinned IN (0,1)), created_at TEXT NOT NULL
    ) STRICT;
    INSERT INTO file_checkpoints_next SELECT * FROM file_checkpoints;
    DROP TABLE file_checkpoints;
    ALTER TABLE file_checkpoints_next RENAME TO file_checkpoints;
    CREATE INDEX checkpoints_by_session ON file_checkpoints(session_id,created_at);
    CREATE UNIQUE INDEX checkpoint_run_boundary ON file_checkpoints(run_id,kind) WHERE kind IN ('before_run','after_run');`,
  },
  {
    name: '0018_private_session_search',
    sql: `CREATE VIRTUAL TABLE session_search_v1 USING fts5(
      id UNINDEXED, session_id UNINDEXED, run_id UNINDEXED, entry_id UNINDEXED,
      artifact_id UNINDEXED, sequence UNINDEXED, kind UNINDEXED, normalized,
      tokenize='trigram'
    );
    CREATE TABLE session_search_state_v1 (id TEXT PRIMARY KEY, cursor TEXT NOT NULL) STRICT;`,
  },
  {
    name: '0019_message_branches',
    sql: `CREATE TABLE message_branches (
      command_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
      source_run_id TEXT NOT NULL REFERENCES runs(id), artifact_id TEXT NOT NULL,
      session_id TEXT NOT NULL UNIQUE REFERENCES work_sessions(id), created_at TEXT NOT NULL
    ) STRICT;`,
  },
  {
    name: '0020_web_source_evidence',
    sql: `CREATE TABLE web_source_evidence (
      document_id TEXT PRIMARY KEY REFERENCES imported_inputs(id), metadata_json TEXT NOT NULL, raw_body BLOB NOT NULL
    ) STRICT;${IMMUTABLE('web_source_evidence')}`,
  },
  {
    name: '0021_run_access',
    sql: `CREATE TABLE run_access (
      run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, worktree_key TEXT NOT NULL,
      writer INTEGER NOT NULL CHECK(writer IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('active','released','uncertain')),
      tree TEXT
    ) STRICT;
    CREATE UNIQUE INDEX run_access_writer ON run_access(worktree_key)
      WHERE writer=1 AND state IN ('active','uncertain');`,
  },
  SCHEDULE_MIGRATION,
  COMMAND_MIGRATION,
  MEDIA_ARTIFACT_MIGRATION,
  PACKAGE_MIGRATION,
  CORRAL_OPERATION_MIGRATION,
  {
    name: '0027_skill_evaluations',
    sql: `
CREATE TABLE skill_evaluations (id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, view_json TEXT NOT NULL) STRICT;
CREATE TRIGGER skill_evaluations_terminal_immutable BEFORE UPDATE ON skill_evaluations
WHEN json_extract(OLD.view_json, '$.status') <> 'running'
BEGIN SELECT RAISE(ABORT, 'finished evaluations are immutable'); END;
`,
  },
  {
    name: '0028_session_auto_title',
    sql: 'ALTER TABLE work_sessions ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 0 CHECK(auto_title IN (0,1));',
  },
  WORKBENCH_MIGRATION,
  {
    name: '0030_file_edit_proposals',
    sql: `
CREATE TABLE file_edit_proposals (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0 CHECK(dismissed IN (0,1)),
  operation_id TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX file_edit_proposals_by_session ON file_edit_proposals(session_id,created_at);
CREATE INDEX file_edit_proposals_by_request ON file_edit_proposals(session_id,request_id);
CREATE TRIGGER file_edit_proposals_content_immutable
BEFORE UPDATE OF id,session_id,request_id,request_hash,content_json,content_hash,created_at
ON file_edit_proposals
BEGIN SELECT RAISE(ABORT, 'file edit proposal content is immutable'); END;
`,
  },
  {
    name: '0031_debug_trust',
    sql: `
CREATE TABLE project_tool_trust_next (
 project_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('check','lsp','mcp','debug')),
 tool_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 trusted_at TEXT,
 PRIMARY KEY(project_id,kind,tool_id,fingerprint)
) STRICT;
INSERT INTO project_tool_trust_next SELECT * FROM project_tool_trust;
DROP TABLE project_tool_trust;
ALTER TABLE project_tool_trust_next RENAME TO project_tool_trust;
`,
  },
  CANDIDATE_MIGRATION,
  {
    name: '0033_session_meeting',
    sql: 'ALTER TABLE work_sessions ADD COLUMN meeting_json TEXT;',
  },
  {
    name: '0034_meeting_handoffs',
    sql: `
CREATE TABLE meeting_handoffs (
  source_session_id TEXT NOT NULL REFERENCES work_sessions(id),
  command_id TEXT NOT NULL,
  target_session_id TEXT NOT NULL REFERENCES work_sessions(id),
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (source_session_id, command_id)
) STRICT;
CREATE INDEX meeting_handoffs_target ON meeting_handoffs(target_session_id);
`,
  },
  {
    name: '0035_model_attempts',
    sql: `
CREATE TABLE model_attempts (attempt_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, record_json TEXT NOT NULL) STRICT;
CREATE INDEX model_attempts_owner ON model_attempts(owner_id);
CREATE TABLE model_operations (operation_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result_json TEXT) STRICT;
CREATE TABLE model_attempt_events (seq INTEGER PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES model_attempts(attempt_id), record_json TEXT NOT NULL) STRICT;
${IMMUTABLE('model_attempt_events')}
`,
  },
  {
    name: '0036_session_search_sources',
    sql: `
DROP TABLE session_search_v1;
DELETE FROM session_search_state_v1;
CREATE VIRTUAL TABLE session_search_v1 USING fts5(
  id UNINDEXED, session_id UNINDEXED, run_id UNINDEXED, entry_id UNINDEXED,
  artifact_id UNINDEXED, sequence UNINDEXED, kind UNINDEXED, normalized,
  source_text UNINDEXED, source_hash UNINDEXED, tokenize='trigram'
);
`,
  },
  {
    name: '0037_artifact_body_lifetime',
    sql: `
-- Idempotent: a rewound schema version may apply this again.
DROP TRIGGER IF EXISTS artifact_texts_no_delete;
CREATE TABLE IF NOT EXISTS artifact_body_retention (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  retained_json TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS conversation_turns (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  turn_json TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS conversation_turns_no_update BEFORE UPDATE ON conversation_turns
BEGIN SELECT RAISE(ABORT, 'conversation_turns rows are immutable'); END;
CREATE TRIGGER IF NOT EXISTS conversation_turns_no_delete BEFORE DELETE ON conversation_turns
BEGIN SELECT RAISE(ABORT, 'conversation_turns rows are immutable'); END;
CREATE TRIGGER IF NOT EXISTS artifact_texts_released BEFORE INSERT ON artifact_texts
WHEN EXISTS (SELECT 1 FROM artifact_body_retention WHERE run_id=NEW.run_id)
AND NOT EXISTS (SELECT 1 FROM artifact_body_retention, json_each(retained_json)
  WHERE run_id=NEW.run_id AND value=NEW.artifact_version_id)
BEGIN SELECT RAISE(ABORT, 'artifact body has been released'); END;
CREATE TRIGGER IF NOT EXISTS generated_media_released BEFORE INSERT ON generated_media
WHEN EXISTS (SELECT 1 FROM artifact_body_retention WHERE run_id=NEW.run_id)
AND NOT EXISTS (SELECT 1 FROM artifact_body_retention, json_each(retained_json)
  WHERE run_id=NEW.run_id AND value=NEW.version_id)
BEGIN SELECT RAISE(ABORT, 'artifact body has been released'); END;
`,
  },
  {
    name: '0038_artifact_search_lifetime',
    sql: `
-- Old event-derived search rows may contain copies of bodies already released.
-- Ordinary conversation entry rows remain; event rows rebuild from current readable sources.
DELETE FROM session_search_v1 WHERE substr(id,1,6)='event:';
DELETE FROM session_search_state_v1 WHERE substr(id,1,4)='run:';
`,
  },
  {
    name: '0039_drop_layouts',
    sql: `
-- The team editor lays teams out from their structure; saved node positions are gone.
DROP TABLE IF EXISTS layouts;
`,
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(corrals)').all() as { name: string }[];
      if (columns.some((column) => column.name === 'layout_revision'))
        db.exec('ALTER TABLE corrals DROP COLUMN layout_revision');
    },
  },
  {
    // a work session's completion criteria, one line per item; existing sessions have none.
    name: '0040_session_criteria',
    sql: '-- the column is added below, once, so running this step again changes nothing.',
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(work_sessions)').all() as { name: string }[];
      if (!columns.some((column) => column.name === 'criteria_json'))
        db.exec(`ALTER TABLE work_sessions ADD COLUMN criteria_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(criteria_json) AND json_type(criteria_json) = 'array')`);
    },
  },
  {
    // A deleted session must leave the other side of a handoff in place.
    name: '0041_meeting_handoff_survives_session',
    sql: `
CREATE TABLE meeting_handoffs_next (
  source_session_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  target_session_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (source_session_id, command_id)
) STRICT;
INSERT INTO meeting_handoffs_next
  SELECT source_session_id, command_id, target_session_id, request_hash, payload_json
  FROM meeting_handoffs;
DROP TABLE meeting_handoffs;
ALTER TABLE meeting_handoffs_next RENAME TO meeting_handoffs;
CREATE INDEX meeting_handoffs_target ON meeting_handoffs(target_session_id);
`,
  },
  {
    // whether the server starts a session's queue when its run ends; existing sessions do.
    name: '0042_session_auto_start',
    sql: '-- the column is added below, once, so running this step again changes nothing.',
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(work_sessions)').all() as { name: string }[];
      if (!columns.some((column) => column.name === 'auto_start'))
        db.exec(`ALTER TABLE work_sessions ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 1
  CHECK (auto_start IN (0,1))`);
    },
  },
  {
    // execution rows the person opened; an advice item for that execution leaves the inbox.
    name: '0043_execution_views',
    sql: `CREATE TABLE IF NOT EXISTS execution_views (
  run_id TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  PRIMARY KEY (run_id, execution_id)
) STRICT;`,
  },
  {
    // the advisor a session's conversation runs with; null when off, as for existing sessions.
    name: '0044_session_advisor',
    sql: '-- the column is added below, once, so running this step again changes nothing.',
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(work_sessions)').all() as { name: string }[];
      if (!columns.some((column) => column.name === 'advisor_json'))
        db.exec(`ALTER TABLE work_sessions ADD COLUMN advisor_json TEXT
  CHECK (advisor_json IS NULL OR (json_valid(advisor_json) AND json_type(advisor_json) = 'object'))`);
    },
  },
  {
    // A local host shares the Paddock: several owners may hold a copy as writers at once. The
    // single writer of a server without sharing is kept by admission, not by the index.
    name: '0045_shared_copy_writers',
    sql: `DROP INDEX IF EXISTS workspace_access_writer;
CREATE INDEX workspace_access_writer ON workspace_access(worktree_key)
  WHERE writer=1 AND state IN ('active','uncertain');`,
  },
  {
    // The development mode is gone, and nothing settles its owners any more: they are deleted with
    // the copy access they held.
    name: '0046_development_mode_removed',
    sql: `DELETE FROM workspace_access WHERE owner_kind='user'
  AND owner_id IN (SELECT operation_id FROM workbench_operations WHERE kind='development');
DELETE FROM workbench_operations WHERE kind='development';`,
  },
  {
    name: '0047_agent_library',
    sql: `
CREATE TABLE IF NOT EXISTS library_agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  role_json TEXT NOT NULL CHECK (json_valid(role_json) AND json_type(role_json) = 'object'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  operation_id TEXT NOT NULL,
  creation_role_json TEXT NOT NULL CHECK (json_valid(creation_role_json) AND json_type(creation_role_json) = 'object'),
  UNIQUE (project_id, operation_id)
) STRICT;
CREATE INDEX IF NOT EXISTS library_agents_by_project ON library_agents (project_id, created_at, id);
`,
  },
  {
    name: '0048_sub_sessions',
    sql: `
CREATE TABLE IF NOT EXISTS sub_session_commands (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  parent_session_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
`,
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(work_sessions)').all() as { name: string }[];
      if (!columns.some((column) => column.name === 'parent_session_id'))
        db.exec('ALTER TABLE work_sessions ADD COLUMN parent_session_id TEXT');
      db.exec(`CREATE INDEX IF NOT EXISTS work_sessions_by_parent
  ON work_sessions (parent_session_id) WHERE parent_session_id IS NOT NULL`);
    },
  },
  {
    name: '0049_pull_request_watches',
    sql: `
CREATE TABLE IF NOT EXISTS pull_request_watches (
  session_id TEXT PRIMARY KEY,
  branch TEXT NOT NULL,
  number INTEGER NOT NULL,
  url TEXT NOT NULL,
  base TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  failed_checks_json TEXT NOT NULL CHECK (json_valid(failed_checks_json)),
  conflicting INTEGER NOT NULL,
  wakes INTEGER NOT NULL DEFAULT 0,
  review TEXT,
  remarks_seen INTEGER NOT NULL DEFAULT 0,
  remarks_now INTEGER NOT NULL DEFAULT 0,
  pending_entry TEXT,
  needs TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
) STRICT;
`,
  },
  {
    name: '0050_setup_command',
    sql: '',
    data(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(workspace_bindings)').all() as { name: string }[]).map(
          (column) => column.name,
        ),
      );
      if (!columns.has('setup_command'))
        db.exec('ALTER TABLE workspace_bindings ADD COLUMN setup_command TEXT');
      if (!columns.has('setup_revision'))
        db.exec(
          'ALTER TABLE workspace_bindings ADD COLUMN setup_revision INTEGER NOT NULL DEFAULT 0',
        );
    },
  },
  {
    name: '0051_vault_operations_removed',
    sql: 'DROP TABLE IF EXISTS corral_operations;\nDROP TABLE IF EXISTS schedule_import_operations;',
  },
  {
    name: '0052_voice_attempts_removed',
    sql: `
DROP TRIGGER model_attempt_events_no_delete;
DELETE FROM model_attempt_events WHERE attempt_id IN
  (SELECT attempt_id FROM model_attempts WHERE json_extract(record_json, '$.intent.purpose') = 'voice'
    OR json_extract(record_json, '$.intent.owner.kind') = 'voice');
DELETE FROM model_attempts WHERE json_extract(record_json, '$.intent.purpose') = 'voice'
  OR json_extract(record_json, '$.intent.owner.kind') = 'voice';
CREATE TRIGGER model_attempt_events_no_delete BEFORE DELETE ON model_attempt_events
BEGIN SELECT RAISE(ABORT, 'model_attempt_events rows are immutable'); END;
`,
  },
  {
    name: '0053_debugger_removed',
    sql: `DROP TRIGGER project_tool_revisions_no_update;
UPDATE project_tool_revisions
  SET config_json=json_remove(config_json,'$.debugAdapters','$.debugConfigurations')
  WHERE json_type(config_json,'$.debugAdapters') IS NOT NULL
    OR json_type(config_json,'$.debugConfigurations') IS NOT NULL;
CREATE TRIGGER project_tool_revisions_no_update BEFORE UPDATE ON project_tool_revisions
BEGIN SELECT RAISE(ABORT, 'project_tool_revisions rows are immutable'); END;
DELETE FROM workspace_access WHERE owner_kind='user'
  AND owner_id IN (SELECT operation_id FROM workbench_operations WHERE kind='debug');
DELETE FROM workbench_operations WHERE kind='debug';`,
  },
  {
    name: '0054_fork_branches',
    sql: `CREATE TABLE IF NOT EXISTS fork_branches (
  origin_run_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (origin_run_id, session_id)
) STRICT;
CREATE INDEX IF NOT EXISTS fork_branches_by_session ON fork_branches (session_id);`,
  },
  {
    name: '0055_retire_original_schedule_tables',
    sql: 'DROP TABLE IF EXISTS scheduled_occurrences; DROP TABLE IF EXISTS schedules;',
  },
  {
    name: '0056_proof_captures',
    sql: `CREATE TABLE IF NOT EXISTS proof_captures (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      scenario_id TEXT NOT NULL,
      scenario_revision INTEGER NOT NULL,
      block_json TEXT NOT NULL CHECK(json_valid(block_json))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS proof_captures_session ON proof_captures(session_id, id DESC);
    CREATE TABLE IF NOT EXISTS proof_images (
      id TEXT PRIMARY KEY,
      capture INTEGER NOT NULL REFERENCES proof_captures(id) ON DELETE CASCADE
    ) STRICT;`,
  },
  {
    name: '0057_run_public_proof',
    sql: `CREATE TABLE IF NOT EXISTS run_public_proofs (
      id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      proof_json TEXT NOT NULL CHECK(json_valid(proof_json))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS run_public_proof_latest ON run_public_proofs(run_id,id DESC);`,
  },
  {
    name: '0058_shared_config_harness_external_agents',
    sql: `CREATE TABLE IF NOT EXISTS shared_config_trust (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version_hash TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
      PRIMARY KEY(project_id,version_hash)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS shared_config_snapshot_immutable BEFORE UPDATE ON shared_config_trust
      BEGIN SELECT RAISE(ABORT,'shared config snapshots are immutable'); END;
    CREATE TABLE IF NOT EXISTS shared_config_pins (
      project_id TEXT PRIMARY KEY,
      version_hash TEXT NOT NULL,
      FOREIGN KEY(project_id,version_hash) REFERENCES shared_config_trust(project_id,version_hash) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS harness_proposals (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      proposal_id TEXT NOT NULL,
      document_json TEXT NOT NULL CHECK(json_valid(document_json)),
      PRIMARY KEY(session_id,proposal_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS external_agents (
      agent_id TEXT PRIMARY KEY, agent_json TEXT NOT NULL CHECK(json_valid(agent_json))
    ) STRICT;`,
  },
  {
    name: '0059_pull_request_images',
    sql: `CREATE TABLE IF NOT EXISTS project_pr_images (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      config_json TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pull_request_upload_receipts (
      session_id TEXT NOT NULL, operation_id TEXT NOT NULL, consent_fingerprint TEXT NOT NULL,
      repository TEXT NOT NULL, branch TEXT NOT NULL, commit_sha TEXT, urls_json TEXT NOT NULL,
      status TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (session_id, operation_id)
    ) STRICT;`,
  },
  {
    name: '0060_proof_review_guides',
    sql: `CREATE TABLE IF NOT EXISTS proof_review_guides (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
      guide_json TEXT NOT NULL CHECK(json_valid(guide_json))
    ) STRICT;`,
  },
  {
    name: '0061_pull_request_wake_events',
    sql: `CREATE TABLE IF NOT EXISTS pull_request_wake_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL, number INTEGER NOT NULL, at TEXT NOT NULL,
      outcome TEXT NOT NULL, reason TEXT NOT NULL, head_sha TEXT NOT NULL, next_head_sha TEXT,
      changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
      checks_json TEXT NOT NULL CHECK (json_valid(checks_json)),
      entry_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pull_request_wake_events_by_session
      ON pull_request_wake_events (session_id, event_id);`,
  },
  {
    name: '0062_sub_session_delegation_origin',
    sql: `CREATE TABLE IF NOT EXISTS comparison_commands (
  command_id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  source_json TEXT CHECK(json_valid(source_json))
) STRICT;`,
    data: (db) => {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(work_sessions)').all() as { name: string }[]).map(
          (column) => column.name,
        ),
      );
      if (!columns.has('delegation_origin_json'))
        db.exec(
          'ALTER TABLE work_sessions ADD COLUMN delegation_origin_json TEXT CHECK(json_valid(delegation_origin_json))',
        );
      if (!columns.has('comparison_origin_json'))
        db.exec(
          'ALTER TABLE work_sessions ADD COLUMN comparison_origin_json TEXT CHECK(json_valid(comparison_origin_json))',
        );
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS work_sessions_delegation_origin
  ON work_sessions(parent_session_id, delegation_origin_json) WHERE delegation_origin_json IS NOT NULL`);
    },
  },
  {
    name: '0063_session_triage_and_branch_search',
    sql: `CREATE INDEX IF NOT EXISTS run_events_by_recorded_at
      ON run_events (run_id, json_extract(event_json, '$.recordedAt'));
    CREATE TABLE IF NOT EXISTS session_triage_observations (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('pr_merged', 'parent_merged', 'pr_attention')),
      source TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      PRIMARY KEY (session_id, kind)
    ) STRICT;`,
    data: (db) => {
      const columnsOf = (table: string) =>
        new Set(
          (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
            (column) => column.name,
          ),
        );
      if (!columnsOf('session_worktrees').has('last_observed_branch'))
        db.exec('ALTER TABLE session_worktrees ADD COLUMN last_observed_branch TEXT');
      const sessionColumns = columnsOf('work_sessions');
      if (!sessionColumns.has('triage_json'))
        db.exec(
          'ALTER TABLE work_sessions ADD COLUMN triage_json TEXT CHECK (triage_json IS NULL OR json_valid(triage_json))',
        );
      if (!sessionColumns.has('triage_watermark'))
        db.exec('ALTER TABLE work_sessions ADD COLUMN triage_watermark TEXT');
      if (!sessionColumns.has('triage_evidence_at'))
        db.exec('ALTER TABLE work_sessions ADD COLUMN triage_evidence_at TEXT');
    },
  },
  {
    name: '0064_session_triage_provenance',
    sql: `CREATE TABLE IF NOT EXISTS session_triage_activity (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      recorded_at TEXT NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('failure', 'pr_attention'))
    ) STRICT;`,
    data: (db) => {
      const columnsOf = (table: string) =>
        new Set(
          (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
            (column) => column.name,
          ),
        );
      if (!columnsOf('work_sessions').has('triage_activity_watermark'))
        db.exec(
          'ALTER TABLE work_sessions ADD COLUMN triage_activity_watermark INTEGER NOT NULL DEFAULT 0',
        );
      if (!columnsOf('session_worktrees').has('created_branch'))
        db.exec('ALTER TABLE session_worktrees ADD COLUMN created_branch TEXT');
      if (!columnsOf('session_triage_observations').has('copy_generation'))
        db.exec('ALTER TABLE session_triage_observations ADD COLUMN copy_generation INTEGER');
      const watchColumns = columnsOf('pull_request_watches');
      if (!watchColumns.has('copy_generation'))
        db.exec('ALTER TABLE pull_request_watches ADD COLUMN copy_generation INTEGER');
      if (!watchColumns.has('repository'))
        db.exec('ALTER TABLE pull_request_watches ADD COLUMN repository TEXT');
      if (!watchColumns.has('associated_head_sha'))
        db.exec('ALTER TABLE pull_request_watches ADD COLUMN associated_head_sha TEXT');
    },
  },
  {
    name: '0065_imported_cli_sessions',
    sql: `CREATE TABLE IF NOT EXISTS imported_cli_sessions (
      source TEXT NOT NULL CHECK (source IN ('claude_code', 'codex')),
      native_session_id TEXT NOT NULL,
      session_id TEXT NOT NULL UNIQUE REFERENCES work_sessions(id) ON DELETE CASCADE,
      origin_json TEXT NOT NULL CHECK (json_valid(origin_json)),
      messages_json TEXT NOT NULL CHECK (json_valid(messages_json)),
      PRIMARY KEY (source, native_session_id)
    ) STRICT;`,
  },
  {
    name: '0066_pr_review_sessions',
    sql: `CREATE TABLE IF NOT EXISTS pr_review_session_commands (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, command_id TEXT NOT NULL,
      request_hash TEXT NOT NULL, session_id TEXT NOT NULL, binding_id TEXT NOT NULL,
      origin_json TEXT NOT NULL CHECK(json_valid(origin_json)), title TEXT NOT NULL, created INTEGER NOT NULL,
      published INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project_id,command_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pr_review_refresh_receipts (
      operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      source_generation INTEGER NOT NULL, origin_json TEXT NOT NULL CHECK(json_valid(origin_json)), result_json TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS pr_review_refresh_pending ON pr_review_refresh_receipts(session_id) WHERE result_json IS NULL;
    CREATE TABLE IF NOT EXISTS pr_review_config_approvals (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE, tree TEXT NOT NULL, digest TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pr_review_observations (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE, view_json TEXT NOT NULL CHECK(json_valid(view_json))
    ) STRICT;`,
    data: (db) => {
      addColumns(db, 'work_sessions', {
        review_pr_origin_json: 'TEXT CHECK(json_valid(review_pr_origin_json))',
      });
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS work_sessions_active_review_pr ON work_sessions(project_id,
      lower(json_extract(review_pr_origin_json,'$.repository')), json_extract(review_pr_origin_json,'$.number'))
      WHERE archived_at IS NULL AND review_pr_origin_json IS NOT NULL`);
      addColumns(db, 'session_worktrees', {
        checkout_commit: 'TEXT GENERATED ALWAYS AS (base_commit) VIRTUAL',
        comparison_base_commit: 'TEXT',
        pinned_head_tree: 'TEXT',
        review_config_json: 'TEXT',
      });
      addColumns(db, 'review_decisions', { review_copy_generation: 'INTEGER' });
    },
  },
  {
    name: '0067_worktree_rebase_lease',
    sql: '',
    data: (db) =>
      addColumns(db, 'session_worktrees', {
        last_corral_rebase_json: 'TEXT CHECK(json_valid(last_corral_rebase_json))',
      }),
  },
  {
    name: '0068_run_branch_worktrees',
    sql: `CREATE TABLE IF NOT EXISTS run_branch_worktrees (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, split_id TEXT NOT NULL, arm_index INTEGER NOT NULL,
      label TEXT NOT NULL, path TEXT NOT NULL UNIQUE, setup_id TEXT NOT NULL UNIQUE,
      split_commit TEXT NOT NULL, commit_hash TEXT,
      state TEXT NOT NULL CHECK(state IN ('creating','active','sealed','removed','uncertain')),
      PRIMARY KEY(run_id,split_id,arm_index)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_branch_joins (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, split_id TEXT NOT NULL,
      gate_json TEXT NOT NULL, target_json TEXT NOT NULL,
      outcome TEXT, operation_id TEXT,
      PRIMARY KEY(run_id,split_id)
    ) STRICT;`,
    data: (db) => addColumns(db, 'file_operations', { workspace_ref_json: 'TEXT' }),
  },
  {
    name: '0069_permission_settings',
    sql: `CREATE TABLE IF NOT EXISTS personal_permission_setting (
      id INTEGER PRIMARY KEY CHECK(id=1), permission_mode TEXT,
      permission_revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    INSERT OR IGNORE INTO personal_permission_setting(id) VALUES(1);`,
    data: (db) => {
      const permission = {
        permission_mode: 'TEXT',
        permission_revision: 'INTEGER NOT NULL DEFAULT 0',
      };
      addColumns(db, 'projects', permission);
      addColumns(db, 'work_sessions', {
        ...permission,
        permission_review_copy: 'INTEGER NOT NULL DEFAULT 0 CHECK(permission_review_copy IN (0,1))',
      });
      addColumns(db, 'comparison_commands', {
        permission_json: 'TEXT CHECK(json_valid(permission_json))',
      });
      cutOverPermissions(db);
    },
  },
  {
    name: '0070_project_git_authors',
    sql: `CREATE TABLE IF NOT EXISTS project_git_authors (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      latest_order INTEGER NOT NULL,
      saved_order INTEGER NOT NULL DEFAULT 0,
      name TEXT, email TEXT,
      CHECK ((saved_order=0 AND name IS NULL AND email IS NULL) OR
        (saved_order BETWEEN 1 AND latest_order AND name IS NOT NULL AND email IS NOT NULL))
    ) STRICT;`,
    data: (db) => {
      addColumns(db, 'workbench_operations', { git_author_order: 'INTEGER' });
      db.exec(`CREATE TRIGGER IF NOT EXISTS order_project_git_author AFTER INSERT ON workbench_operations
    WHEN NEW.kind IN ('git.commit', 'git.merge', 'git.rebase', 'git.continue')
    BEGIN
      INSERT INTO project_git_authors(project_id, latest_order)
      VALUES (json_extract(NEW.target_json, '$.projectId'), 1)
      ON CONFLICT(project_id) DO UPDATE SET latest_order=latest_order+1;
      UPDATE workbench_operations SET git_author_order=(
        SELECT latest_order FROM project_git_authors WHERE project_id=json_extract(NEW.target_json, '$.projectId')
      ) WHERE operation_id=NEW.operation_id;
    END;
    CREATE TRIGGER IF NOT EXISTS remember_project_git_author AFTER UPDATE OF state ON workbench_operations
    WHEN OLD.state IN ('running', 'uncertain') AND NEW.state='succeeded'
      AND NEW.kind IN ('git.commit', 'git.merge', 'git.rebase', 'git.continue')
      AND json_extract(NEW.result_json, '$.intent.author.source')='provided'
    BEGIN
      UPDATE project_git_authors SET saved_order=NEW.git_author_order,
        name=json_extract(NEW.result_json, '$.intent.author.name'),
        email=json_extract(NEW.result_json, '$.intent.author.email')
      WHERE project_id=json_extract(NEW.target_json, '$.projectId') AND saved_order<NEW.git_author_order;
    END;`);
    },
  },
  {
    name: '0071_conversation_grants',
    sql: `CREATE TABLE IF NOT EXISTS conversation_grants (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      origin_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL, origin_event_id TEXT NOT NULL REFERENCES run_events(event_id) ON DELETE CASCADE,
      role_id TEXT NOT NULL, policy_identity TEXT NOT NULL, target_identity TEXT NOT NULL,
      fingerprint TEXT NOT NULL, target_json TEXT NOT NULL CHECK(json_valid(target_json)),
      granted_at TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','superseded','revoked')),
      PRIMARY KEY(session_id, origin_run_id, approval_id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_conversation_grant ON conversation_grants
      (session_id, fingerprint, policy_identity, target_identity) WHERE state='active';`,
  },
  EXECUTION_REVIEW_MIGRATION,
  {
    name: '0073_conversation_branch_drafts',
    sql: `CREATE TABLE IF NOT EXISTS conversation_branch_drafts (
      command_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
      session_id TEXT UNIQUE REFERENCES work_sessions(id) ON DELETE SET NULL,
      draft_json TEXT CHECK(draft_json IS NULL OR json_valid(draft_json)),
      context_json TEXT CHECK(context_json IS NULL OR json_valid(context_json)),
      binding_id TEXT, ready INTEGER NOT NULL CHECK(ready IN (0,1)),
      CHECK((session_id IS NOT NULL AND draft_json IS NOT NULL AND context_json IS NOT NULL) OR
        (session_id IS NULL AND draft_json IS NULL AND context_json IS NULL AND binding_id IS NULL AND ready=0))
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS erase_conversation_branch_draft BEFORE DELETE ON work_sessions
    BEGIN
      UPDATE conversation_branch_drafts SET session_id=NULL,draft_json=NULL,context_json=NULL,binding_id=NULL,ready=0
        WHERE session_id=OLD.id;
    END;`,
  },
  RUN_RESULT_MIGRATION,
  RUN_SCHEDULES_MIGRATION,
  {
    name: '0076_worktree_cleanup',
    sql: `CREATE TABLE IF NOT EXISTS worktree_cleanup_receipts (
      command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      session_id TEXT NOT NULL, copy_generation INTEGER NOT NULL CHECK(copy_generation > 0),
      receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS cleanup_receipts_project ON worktree_cleanup_receipts(project_id);`,
  },
  {
    name: '0077_conversation_goals',
    sql: `CREATE TABLE IF NOT EXISTS conversation_goals(
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      goal_id TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
      PRIMARY KEY(session_id,goal_id)
    ) STRICT;`,
  },
  {
    name: '0078_interrupted_work',
    sql: `CREATE TABLE IF NOT EXISTS run_interruptions (
      source_run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      details_json TEXT NOT NULL CHECK(json_valid(details_json)),
      status TEXT NOT NULL CHECK(status IN ('pending','continued','refused')),
      successor_run_id TEXT UNIQUE,
      decision_json TEXT CHECK(decision_json IS NULL OR json_valid(decision_json))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_recovery_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      revision INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO run_recovery_settings VALUES(1,1,0);`,
  },
  {
    name: '0079_pull_request_comment_watches',
    sql: `CREATE TABLE IF NOT EXISTS pull_request_comment_events (
      id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      number INTEGER NOT NULL, head_sha TEXT NOT NULL, at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('wake','stopped','skipped')), reason TEXT,
      sources_json TEXT CHECK(json_valid(sources_json)), entry_id TEXT, attachment_sha TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pull_request_comment_events_by_session ON pull_request_comment_events(session_id, id);`,
    data: (db) =>
      addColumns(db, 'pull_request_watches', {
        comment_watch_json:
          'TEXT CHECK(comment_watch_json IS NULL OR json_valid(comment_watch_json))',
      }),
  },
  {
    name: '0080_project_lifecycle',
    sql: `CREATE TABLE IF NOT EXISTS project_lifecycle_events(
      command_id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),
      request TEXT NOT NULL CHECK(json_valid(request)),event TEXT NOT NULL CHECK(json_valid(event)),recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS project_lifecycle_by_project ON project_lifecycle_events(project_id,recorded_at);`,
    data: (db) => addColumns(db, 'projects', { pinned_at: 'TEXT', deleted_at: 'TEXT' }),
  },
  {
    name: '0081_conversation_read_signals',
    sql: `CREATE TABLE IF NOT EXISTS session_visits (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
      opened_at TEXT NOT NULL, through_event INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conversation_terminals_by_time ON run_events (
      strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(event_json,'$.recordedAt')), run_id
    ) WHERE type='run.state_changed' AND json_extract(event_json,'$.payload.to') IN ('succeeded','failed');
    CREATE INDEX IF NOT EXISTS conversation_terminals_by_run ON run_events(run_id)
      WHERE type='run.state_changed' AND json_extract(event_json,'$.payload.to') IN ('succeeded','failed');`,
    data: (db) =>
      addColumns(db, 'personal_permission_setting', {
        notification_mode:
          "TEXT NOT NULL DEFAULT 'off' CHECK(notification_mode IN ('off','notifications','sound','notifications-and-sound'))",
        notification_revision: 'INTEGER NOT NULL DEFAULT 0',
        notification_after: 'TEXT',
      }),
  },
  {
    name: '0082_run_less_integrations',
    sql: `ALTER TABLE run_integrations ALTER COLUMN run_id DROP NOT NULL;
          ALTER TABLE run_integration_decisions ALTER COLUMN run_id DROP NOT NULL;`,
  },
  {
    name: '0083_pull_request_wakes_unlimited',
    sql: `DELETE FROM pull_request_wake_events WHERE reason='wake_limit';
          UPDATE pull_request_watches SET needs=NULL WHERE needs='wakes_stopped';`,
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(pull_request_watches)').all() as {
        name: string;
      }[];
      if (columns.some((column) => column.name === 'wakes'))
        db.exec('ALTER TABLE pull_request_watches DROP COLUMN wakes');
    },
  },
  {
    name: '0084_owner_unconfirmed',
    sql: '',
    data: (db) =>
      addColumns(db, 'result_run_targets', { owner_unconfirmed: 'INTEGER NOT NULL DEFAULT 0' }),
  },
  {
    name: '0085_no_folder_trust',
    sql: `DROP TABLE IF EXISTS project_tool_trust;
          DROP TABLE IF EXISTS execution_review_launches;
          DELETE FROM scheduled_run_occurrences
            WHERE json_extract(occurrence_json, '$.reason') = 'folder_untrusted';`,
    data: (db) => {
      const columns = db.prepare('PRAGMA table_info(workspace_bindings)').all() as {
        name: string;
      }[];
      if (columns.some((column) => column.name === 'trusted'))
        db.exec('ALTER TABLE workspace_bindings DROP COLUMN trusted');
    },
  },
  {
    name: '0086_evidence',
    sql: `CREATE TABLE IF NOT EXISTS run_tool_args (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      tool_call_id TEXT NOT NULL,
      args_json TEXT NOT NULL,
      truncated INTEGER NOT NULL CHECK (truncated IN (0, 1)),
      PRIMARY KEY (run_id, tool_call_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_file_reads (
      id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      tool_call_id TEXT,
      path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('observed', 'partial')),
      UNIQUE (run_id, path, content_hash)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS run_observations (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      session_id TEXT,
      levels_json TEXT NOT NULL,
      tier_b_bytes INTEGER NOT NULL CHECK (tier_b_bytes >= 0),
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS run_observations_kept ON run_observations (session_id)
      WHERE tier_b_bytes > 0;
    CREATE TABLE IF NOT EXISTS session_evidence_bytes (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
      tier_b_bytes INTEGER NOT NULL CHECK (tier_b_bytes >= 0),
      last_activity_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS session_evidence_bytes_by_activity ON session_evidence_bytes (last_activity_at);
    CREATE TABLE IF NOT EXISTS evidence_releases (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      artifact_ids_json TEXT NOT NULL,
      released_bytes INTEGER NOT NULL CHECK (released_bytes >= 0),
      released_at TEXT NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('evidence_budget'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS evidence_releases_by_run ON evidence_releases (run_id);`,
  },
  {
    name: '0087_check_output_kept',
    sql: `UPDATE verifications SET report_json=json_remove(report_json,'$.retainUntil')
          WHERE json_type(report_json,'$.retainUntil') IS NOT NULL;`,
  },
  {
    name: '0088_background_checks',
    sql: `CREATE TABLE IF NOT EXISTS background_checks (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
      tree TEXT NOT NULL,
      command_id TEXT NOT NULL,
      config_revision INTEGER NOT NULL,
      fingerprint TEXT,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'done', 'skipped')),
      reason TEXT,
      verification_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      enqueued_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (session_id, tree, command_id, config_revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS background_checks_open ON background_checks (state)
      WHERE state IN ('waiting', 'running');
    CREATE INDEX IF NOT EXISTS background_checks_by_run ON background_checks (run_id);`,
  },
  {
    name: '0089_comparison_members',
    sql: `CREATE TABLE IF NOT EXISTS comparison_members (
      command_id TEXT NOT NULL REFERENCES comparison_commands(command_id) ON DELETE CASCADE,
      side INTEGER NOT NULL CHECK (side >= 0),
      model_profile TEXT NOT NULL,
      session_id TEXT REFERENCES work_sessions(id) ON DELETE CASCADE,
      refusal_json TEXT CHECK (refusal_json IS NULL OR json_valid(refusal_json)),
      PRIMARY KEY (command_id, side)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS comparison_members_by_session ON comparison_members (session_id);`,
  },
  {
    name: '0090_pr_block_inputs',
    sql: `CREATE TABLE IF NOT EXISTS pr_block_inputs (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      end_tree TEXT NOT NULL,
      run_id TEXT NOT NULL,
      input_json TEXT NOT NULL CHECK (json_valid(input_json)),
      input_hash TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (session_id, end_tree)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pr_block_inputs_by_time ON pr_block_inputs (session_id, recorded_at);`,
  },
  {
    name: '0091_pull_request_body_writes',
    sql: `CREATE TABLE IF NOT EXISTS pull_request_body_writes (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      head_sha TEXT NOT NULL,
      edits_at_head INTEGER NOT NULL DEFAULT 0 CHECK (edits_at_head >= 0),
      block_hash TEXT,
      input_hash TEXT,
      opened_json TEXT CHECK (opened_json IS NULL OR json_valid(opened_json)),
      state TEXT NOT NULL CHECK (state IN
        ('pending','written','no_markers','section_removed','body_write_denied','edited_listener')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, number)
    ) STRICT;`,
  },
  {
    name: '0092_project_pr_body',
    sql: `CREATE TABLE IF NOT EXISTS project_pr_body (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      config_json TEXT NOT NULL CHECK (json_valid(config_json)),
      updated_at TEXT NOT NULL
    ) STRICT;`,
  },
  {
    name: '0093_acp_driver',
    sql: `UPDATE external_agents SET agent_json=json_set(
      json_remove(agent_json,'$.accessLevel','$.writeCheckPassed'),
      '$.probeState','not_checked','$.detectedVersion',NULL,'$.authMethods',NULL,
      '$.lastCheckedAt',NULL,'$.diagnostics',NULL)
    WHERE json_extract(agent_json,'$.preset') IS NOT 'agy-acp';`,
  },
  {
    name: '0094_acp_sessions',
    sql: `CREATE TABLE IF NOT EXISTS acp_sessions (
      session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      acp_session_id TEXT NOT NULL,
      caps_json TEXT NOT NULL CHECK(json_valid(caps_json)),
      updated_at TEXT NOT NULL
    ) STRICT;`,
  },
  {
    name: '0095_restore_antigravity',
    sql: `UPDATE external_agents SET agent_json=json_set(
      json_remove(agent_json,'$.accessLevel','$.writeCheckPassed'),
      '$.probeState','not_checked','$.detectedVersion',NULL,'$.authMethods',NULL,
      '$.lastCheckedAt',NULL,'$.diagnostics',NULL)
    WHERE json_extract(agent_json,'$.preset') IS 'agy-acp';`,
  },
  {
    name: '0096_conversation_summaries',
    sql: `CREATE TABLE IF NOT EXISTS conversation_summaries (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      scope_hash TEXT NOT NULL, summary_json TEXT NOT NULL,
      PRIMARY KEY (run_id, scope_hash)
    );
    CREATE TABLE IF NOT EXISTS conversation_files (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, files_json TEXT NOT NULL
    );`,
  },
  {
    name: '0098_meeting_budgets',
    sql: `CREATE TABLE IF NOT EXISTS meeting_budgets (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(json_valid(state)),
      PRIMARY KEY (session_id, message_id)
    );`,
  },
  {
    name: '0099_experience_candidate_states',
    sql: `CREATE TABLE IF NOT EXISTS experience_candidate_states (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      candidate_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active','dismissed')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY(project_id,candidate_id)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS erase_project_experience AFTER UPDATE OF deleted_at ON projects
    WHEN NEW.deleted_at IS NOT NULL
    BEGIN DELETE FROM experience_candidate_states WHERE project_id=NEW.id; END;`,
  },
  {
    name: '0100_structural_scans',
    sql: `CREATE TABLE IF NOT EXISTS structural_scans (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      binding_id TEXT NOT NULL, generation INTEGER NOT NULL,
      base_tree TEXT NOT NULL, head_tree TEXT NOT NULL, parser TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('waiting','running','done','skipped')),
      attempt INTEGER NOT NULL DEFAULT 0,
      result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
      UNIQUE(session_id,binding_id,generation,base_tree,head_tree,parser)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS structural_scans_waiting ON structural_scans(state) WHERE state='waiting';`,
  },
  {
    name: '0101_session_recalls',
    sql: `CREATE TABLE IF NOT EXISTS session_recalls (
    id INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('answer','summary','meeting')),
    scope_hash TEXT NOT NULL,
    through_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
    source_hash TEXT NOT NULL,excerpt TEXT NOT NULL,normalized TEXT NOT NULL,
    UNIQUE(run_id,source,scope_hash)
   ) STRICT;
   CREATE INDEX IF NOT EXISTS session_recalls_by_project ON session_recalls(project_id,session_id);
   CREATE VIRTUAL TABLE IF NOT EXISTS session_recalls_fts USING fts5(normalized,content='session_recalls',content_rowid='id',tokenize='trigram');
   CREATE TRIGGER IF NOT EXISTS index_session_recalls AFTER INSERT ON session_recalls
   BEGIN INSERT INTO session_recalls_fts(rowid,normalized) VALUES(new.id,new.normalized); END;
   CREATE TRIGGER IF NOT EXISTS unindex_session_recalls AFTER DELETE ON session_recalls
   BEGIN INSERT INTO session_recalls_fts(session_recalls_fts,rowid,normalized) VALUES('delete',old.id,old.normalized); END;
   CREATE TRIGGER IF NOT EXISTS archive_session_recalls AFTER UPDATE OF archived_at,project_id ON work_sessions
   WHEN NEW.archived_at IS NOT NULL OR NEW.project_id<>OLD.project_id
   BEGIN DELETE FROM session_recalls WHERE session_id=NEW.id; END;
   CREATE TRIGGER IF NOT EXISTS erase_project_recalls AFTER UPDATE OF deleted_at,archived_at ON projects
   WHEN NEW.deleted_at IS NOT NULL OR NEW.archived_at IS NOT NULL
   BEGIN DELETE FROM session_recalls WHERE project_id=NEW.id; END;`,
  },
  {
    name: '0102_acp_meeting_sessions',
    sql: `CREATE TABLE IF NOT EXISTS acp_meeting_sessions (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES external_agents(agent_id) ON DELETE CASCADE,
      binding_hash TEXT NOT NULL,
      acp_session_id TEXT NOT NULL,
      protocol_version INTEGER NOT NULL CHECK(protocol_version IN (1,2)),
      last_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      PRIMARY KEY(session_id, participant_id)
    ) STRICT;`,
  },
  {
    name: '0103_review_guide_scopes',
    sql: `CREATE TABLE scoped_review_guides (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      scope_kind TEXT NOT NULL CHECK(scope_kind IN ('session','since_read')),
      locale TEXT NOT NULL CHECK(locale IN ('en','ko')),
      guide_json TEXT NOT NULL CHECK(json_valid(guide_json)),
      PRIMARY KEY(session_id, scope_kind, locale)
    ) STRICT;
    INSERT INTO scoped_review_guides
      SELECT session_id, 'session', 'en', guide_json FROM proof_review_guides;
    DROP TABLE proof_review_guides;
    ALTER TABLE scoped_review_guides RENAME TO proof_review_guides;`,
  },
  CONVERSATION_COMPLETIONS_MIGRATION,
  {
    name: '0105_repository_body_writes',
    sql: `CREATE TABLE repository_body_writes (
      session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
      repository TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      head_sha TEXT NOT NULL,
      edits_at_head INTEGER NOT NULL DEFAULT 0 CHECK (edits_at_head >= 0),
      block_hash TEXT,
      input_hash TEXT,
      opened_json TEXT CHECK (opened_json IS NULL OR json_valid(opened_json)),
      state TEXT NOT NULL CHECK (state IN
        ('pending','written','no_markers','section_removed','body_write_denied','edited_listener')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, repository, number)
    ) STRICT;
    INSERT INTO repository_body_writes
      SELECT b.session_id, coalesce(lower(w.repository), ''), b.number, b.head_sha,
        b.edits_at_head, b.block_hash, b.input_hash, b.opened_json, b.state, b.updated_at
      FROM pull_request_body_writes b LEFT JOIN pull_request_watches w
        ON w.session_id=b.session_id AND w.number=b.number AND w.head_sha=b.head_sha
        AND lower(w.url)='https://github.com/' || lower(w.repository) || '/pull/' || b.number;
    DROP TABLE pull_request_body_writes;
    ALTER TABLE repository_body_writes RENAME TO pull_request_body_writes;`,
  },
  {
    name: '0106_session_creation_receipts',
    sql: `CREATE TABLE IF NOT EXISTS session_creation_receipts (
      operation_id TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      session_id TEXT UNIQUE REFERENCES work_sessions(id) ON DELETE SET NULL
    ) STRICT;`,
  },
];

/** History queries must neither recover active runs nor migrate the workspace. */
export function openReadOnlyDatabase(path: string): Db {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version < 1 || version > MIGRATIONS.length)
      throw new Error('unsupported history database schema');
    db.pragma('query_only = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openDatabase(path: string): Db {
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    db.pragma('busy_timeout = 2000');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function migrate(db: Db) {
  const current = Number(db.pragma('user_version', { simple: true }));
  if (current > MIGRATIONS.length) {
    throw new Error(
      `This database was written by a newer Corral (schema ${current}); this build reads up to ${MIGRATIONS.length}.`,
    );
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    const migration = MIGRATIONS[version] as Migration;
    db.transaction(() => {
      db.exec(migration.sql);
      migration.data?.(db);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
}
