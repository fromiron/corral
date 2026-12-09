export const EXECUTION_REVIEW_MIGRATION = {
  name: '0072_execution_content_reviews',
  sql: `CREATE TABLE IF NOT EXISTS execution_review_scopes (
    scope_key TEXT PRIMARY KEY, binding_id TEXT NOT NULL, revision INTEGER NOT NULL, active_ref TEXT, session_id TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS execution_review_versions (
    review_ref TEXT PRIMARY KEY, scope_key TEXT NOT NULL, review_hash TEXT NOT NULL,
    content_hash TEXT NOT NULL, previous_ref TEXT, reviewed_at TEXT NOT NULL, snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS execution_versions_by_scope ON execution_review_versions(scope_key);
  CREATE TRIGGER IF NOT EXISTS execution_review_immutable BEFORE UPDATE ON execution_review_versions
    BEGIN SELECT RAISE(ABORT,'execution review is immutable'); END;
  CREATE TABLE IF NOT EXISTS execution_registered_sources (
    project_id TEXT NOT NULL, kind TEXT NOT NULL, entry_id TEXT NOT NULL, definition_hash TEXT NOT NULL,
    source TEXT NOT NULL, scope_key TEXT NOT NULL, trusted_at TEXT, evidence_json TEXT,
    PRIMARY KEY(project_id,kind,entry_id,definition_hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS execution_review_launches (
    review_ref TEXT PRIMARY KEY, scope_key TEXT NOT NULL, scope_revision INTEGER NOT NULL,
    owner_key TEXT NOT NULL UNIQUE, tree TEXT NOT NULL, digest TEXT NOT NULL, launch_json TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','consumed'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS registered_launch_records (
    record_id TEXT PRIMARY KEY, session_id TEXT, operation_id TEXT, scope_key TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), UNIQUE(session_id,operation_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS registered_launch_by_attempt ON registered_launch_records
    (session_id,json_extract(evidence_json,'$.owner.runId'),json_extract(evidence_json,'$.owner.executionId'),
     json_extract(evidence_json,'$.owner.attemptNo'),json_extract(evidence_json,'$.commandId'));`,
};
