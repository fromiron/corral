export const RUN_RESULT_MIGRATION = {
  name: '0074_run_results',
  sql: `
CREATE TABLE IF NOT EXISTS result_copy_lineage (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL, binding_id TEXT NOT NULL, original_id TEXT NOT NULL,
  common_tree TEXT, initial_tree TEXT NOT NULL, lineage_json TEXT NOT NULL, PRIMARY KEY(session_id,generation)
) STRICT;
CREATE TABLE IF NOT EXISTS result_run_targets (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  source TEXT NOT NULL, target_json TEXT, lineage_json TEXT NOT NULL, comparison_json TEXT,
  original_id TEXT, start_tree TEXT, end_tree TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS result_runs_session ON result_run_targets(session_id);
CREATE TABLE IF NOT EXISTS result_restore_targets (
  operation_id TEXT PRIMARY KEY REFERENCES checkpoint_restores(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS run_integration_decisions (
  decision_id TEXT PRIMARY KEY REFERENCES review_decisions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL, generation INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS run_integrations (
  id TEXT PRIMARY KEY REFERENCES integrations(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL, request_hash TEXT NOT NULL, plan_json TEXT NOT NULL,
  state TEXT NOT NULL, checkpoint_id TEXT, revert_json TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS run_integrations_run ON run_integrations(run_id);
CREATE TABLE IF NOT EXISTS run_integration_preimages (
  integration_id TEXT NOT NULL REFERENCES run_integrations(id) ON DELETE CASCADE,
  path TEXT NOT NULL, bytes BLOB, PRIMARY KEY(integration_id,path)
) STRICT;
CREATE TABLE IF NOT EXISTS run_integration_baselines (
  seq INTEGER PRIMARY KEY, integration_id TEXT NOT NULL REFERENCES run_integrations(id) ON DELETE CASCADE,
  path TEXT NOT NULL, image_json TEXT NOT NULL
) STRICT;
`,
};
