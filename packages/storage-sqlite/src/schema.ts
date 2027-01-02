export const V1_SCHEMA = `
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1 CHECK (round >= 1),
  spec_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  projection_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id),
  session_id TEXT,
  UNIQUE(request_id, round)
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
  original_request_hash TEXT,
  PRIMARY KEY (scope, command_id)
) STRICT;

CREATE TABLE artifact_texts (
  run_id TEXT NOT NULL REFERENCES runs(id),
  artifact_version_id TEXT NOT NULL,
  text_body TEXT NOT NULL,
  PRIMARY KEY (run_id, artifact_version_id)
) STRICT;

CREATE TABLE effect_intents (
  effect_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT
) STRICT;

CREATE TRIGGER artifact_texts_no_update BEFORE UPDATE ON artifact_texts
BEGIN SELECT RAISE(ABORT, 'artifact_texts rows are immutable'); END;

CREATE TABLE imported_inputs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('document', 'source')),
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  text TEXT NOT NULL,
  url TEXT
) STRICT;

CREATE TRIGGER imported_inputs_no_update BEFORE UPDATE ON imported_inputs
BEGIN SELECT RAISE(ABORT, 'imported_inputs rows are immutable'); END;

CREATE TRIGGER imported_inputs_no_delete BEFORE DELETE ON imported_inputs
BEGIN SELECT RAISE(ABORT, 'imported_inputs rows are immutable'); END;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  permission_mode TEXT,
  permission_revision INTEGER NOT NULL DEFAULT 0,
  pinned_at TEXT,
  deleted_at TEXT
) STRICT;

CREATE INDEX runs_by_project ON runs (project_id, started_at DESC);

CREATE TABLE work_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  entries_json TEXT NOT NULL,
  choice_json TEXT CHECK (choice_json IS NULL OR (json_valid(choice_json) AND json_type(choice_json)='object')),
  auto_title INTEGER NOT NULL DEFAULT 0 CHECK(auto_title IN (0,1)),
  meeting_json TEXT,
  criteria_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(criteria_json) AND json_type(criteria_json) = 'array'),
  auto_start INTEGER NOT NULL DEFAULT 1 CHECK (auto_start IN (0,1)),
  advisor_json TEXT CHECK (advisor_json IS NULL OR (json_valid(advisor_json) AND json_type(advisor_json) = 'object')),
  parent_session_id TEXT,
  delegation_origin_json TEXT CHECK(json_valid(delegation_origin_json)),
  comparison_origin_json TEXT CHECK(json_valid(comparison_origin_json)),
  triage_json TEXT CHECK (triage_json IS NULL OR json_valid(triage_json)),
  triage_watermark TEXT,
  triage_evidence_at TEXT,
  triage_activity_watermark INTEGER NOT NULL DEFAULT 0,
  review_pr_origin_json TEXT CHECK(json_valid(review_pr_origin_json)),
  permission_mode TEXT,
  permission_revision INTEGER NOT NULL DEFAULT 0,
  permission_review_copy INTEGER NOT NULL DEFAULT 0 CHECK(permission_review_copy IN (0,1))
) STRICT;

CREATE TABLE work_requests (
  request_id TEXT PRIMARY KEY,
  pending INTEGER NOT NULL CHECK (pending IN (0,1)),
  current_run_id TEXT NOT NULL,
  indicator_json TEXT,
  session_id TEXT REFERENCES work_sessions(id) ON DELETE CASCADE,
  record_json TEXT NOT NULL CHECK (json_valid(record_json) AND json_extract(record_json,'$.requestId') IS request_id)
) STRICT;

CREATE INDEX work_requests_by_session ON work_requests (session_id) WHERE pending = 1;

CREATE INDEX work_sessions_by_project ON work_sessions (project_id, updated_at DESC);

CREATE INDEX runs_by_session ON runs (session_id);

CREATE TABLE workspace_bindings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id),
  root_path TEXT NOT NULL,
  is_git INTEGER NOT NULL CHECK (is_git IN (0, 1)),
  verify_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  setup_command TEXT,
  setup_revision INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE session_worktrees (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id),
  binding_id TEXT NOT NULL REFERENCES workspace_bindings(id),
  worktree_path TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  base_tree TEXT NOT NULL,
  reviewed_tree TEXT,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  reviewed_at TEXT,
  copy_generation INTEGER NOT NULL DEFAULT 1 CHECK(copy_generation >= 1),
  last_observed_branch TEXT,
  created_branch TEXT,
  checkout_commit TEXT GENERATED ALWAYS AS (base_commit) VIRTUAL,
  comparison_base_commit TEXT,
  pinned_head_tree TEXT,
  review_config_json TEXT,
  last_corral_rebase_json TEXT CHECK(json_valid(last_corral_rebase_json))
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
  ended_at TEXT,
  report_json TEXT
) STRICT;

CREATE INDEX verifications_by_session ON verifications (session_id, started_at);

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
  created_at TEXT NOT NULL,
  review_copy_generation INTEGER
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
  outcome TEXT NOT NULL CHECK (outcome IN ('planned', 'applied', 'skipped', 'conflict', 'failed', 'reverted', 'revert_conflict', 'uncertain')),
  detail TEXT,
  PRIMARY KEY (integration_id, path)
) STRICT;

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

CREATE TRIGGER harness_resources_no_update BEFORE UPDATE ON harness_resources
BEGIN SELECT RAISE(ABORT, 'harness_resources rows are immutable'); END;

CREATE TRIGGER harness_resources_no_delete BEFORE DELETE ON harness_resources
BEGIN SELECT RAISE(ABORT, 'harness_resources rows are immutable'); END;

CREATE TRIGGER harness_profile_revisions_no_update BEFORE UPDATE ON harness_profile_revisions
BEGIN SELECT RAISE(ABORT, 'harness_profile_revisions rows are immutable'); END;

CREATE TRIGGER harness_profile_revisions_no_delete BEFORE DELETE ON harness_profile_revisions
BEGIN SELECT RAISE(ABORT, 'harness_profile_revisions rows are immutable'); END;

CREATE TABLE project_tool_revisions (
  project_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  config_json TEXT NOT NULL,
  PRIMARY KEY (project_id, revision)
) STRICT;

CREATE TRIGGER project_tool_revisions_no_delete BEFORE DELETE ON project_tool_revisions
BEGIN SELECT RAISE(ABORT, 'project_tool_revisions rows are immutable'); END;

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

CREATE TABLE checkpoint_restores (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL
) STRICT;

CREATE TABLE input_images (
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  body BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id,id)
) STRICT;

CREATE TABLE "file_checkpoints" (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  run_id TEXT,
  kind TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  manifest_hash TEXT,
  state TEXT NOT NULL CHECK (state IN ('incomplete','ready','expired')),
  pinned INTEGER NOT NULL CHECK (pinned IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX checkpoints_by_session ON file_checkpoints(session_id,created_at);

CREATE UNIQUE INDEX checkpoint_run_boundary ON file_checkpoints(run_id,kind) WHERE kind IN ('before_run','after_run');

CREATE TABLE session_search_state_v1 (
  id TEXT PRIMARY KEY,
  cursor TEXT NOT NULL
) STRICT;

CREATE TABLE message_branches (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  source_run_id TEXT NOT NULL REFERENCES runs(id),
  artifact_id TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE REFERENCES work_sessions(id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE web_source_evidence (
  document_id TEXT PRIMARY KEY REFERENCES imported_inputs(id),
  metadata_json TEXT NOT NULL,
  raw_body BLOB NOT NULL
) STRICT;

CREATE TRIGGER web_source_evidence_no_update BEFORE UPDATE ON web_source_evidence
BEGIN SELECT RAISE(ABORT, 'web_source_evidence rows are immutable'); END;

CREATE TRIGGER web_source_evidence_no_delete BEFORE DELETE ON web_source_evidence
BEGIN SELECT RAISE(ABORT, 'web_source_evidence rows are immutable'); END;

CREATE TABLE command_operations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  request_hash TEXT NOT NULL,
  owner_json TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','completed','failed','cancelled','uncertain')),
  report_json TEXT,
  before_tree TEXT NOT NULL,
  after_tree TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX command_operations_session ON command_operations(session_id,created_at);

CREATE TABLE generated_media (
  run_id TEXT NOT NULL REFERENCES runs(id),
  version_id TEXT NOT NULL,
  effect_id TEXT NOT NULL,
  owner_json TEXT NOT NULL,
  descriptor_json TEXT NOT NULL,
  body BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(run_id, version_id),
  UNIQUE(run_id, effect_id)
) STRICT;

CREATE TRIGGER generated_media_immutable_update BEFORE UPDATE ON generated_media
    BEGIN SELECT RAISE(ABORT,'generated media is immutable'); END;

CREATE TABLE image_generation_operations (
  run_id TEXT NOT NULL REFERENCES runs(id),
  effect_id TEXT NOT NULL,
  identity_hash TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','completed','unknown')),
  result_json TEXT,
  PRIMARY KEY(run_id,effect_id)
) STRICT;

CREATE TABLE image_generation_profiles (
  profile_id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL
) STRICT;

CREATE TABLE harness_package_management (
  hash TEXT PRIMARY KEY REFERENCES harness_resources(hash),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'removed')),
  updated_at TEXT NOT NULL
);

CREATE TABLE skill_evaluations (
  id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  view_json TEXT NOT NULL
) STRICT;

CREATE TRIGGER skill_evaluations_terminal_immutable BEFORE UPDATE ON skill_evaluations
WHEN json_extract(OLD.view_json, '$.status') <> 'running'
BEGIN SELECT RAISE(ABORT, 'finished evaluations are immutable'); END;

CREATE TABLE workspace_access (
  owner_kind TEXT NOT NULL CHECK(owner_kind IN ('run','user')),
  owner_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  worktree_key TEXT NOT NULL,
  copy_generation INTEGER NOT NULL CHECK(copy_generation >= 1),
  writer INTEGER NOT NULL CHECK(writer IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('active','released','uncertain')),
  tree TEXT,
  PRIMARY KEY(owner_kind, owner_id)
) STRICT;

CREATE TABLE workbench_operations (
  operation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  target_json TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','succeeded','failed','cancelled','uncertain')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  git_author_order INTEGER
) STRICT;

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

CREATE TABLE model_attempts (
  attempt_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  record_json TEXT NOT NULL
) STRICT;

CREATE INDEX model_attempts_owner ON model_attempts(owner_id);

CREATE TABLE model_operations (
  operation_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  result_json TEXT
) STRICT;

CREATE TABLE model_attempt_events (
  seq INTEGER PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES model_attempts(attempt_id),
  record_json TEXT NOT NULL
) STRICT;

CREATE TRIGGER model_attempt_events_no_update BEFORE UPDATE ON model_attempt_events
BEGIN SELECT RAISE(ABORT, 'model_attempt_events rows are immutable'); END;

CREATE VIRTUAL TABLE session_search_v1 USING fts5(
  id UNINDEXED, session_id UNINDEXED, run_id UNINDEXED, entry_id UNINDEXED,
  artifact_id UNINDEXED, sequence UNINDEXED, kind UNINDEXED, normalized,
  source_text UNINDEXED, source_hash UNINDEXED, tokenize='trigram'
);

CREATE TABLE artifact_body_retention (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  retained_json TEXT NOT NULL
) STRICT;

CREATE TABLE conversation_turns (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  turn_json TEXT NOT NULL
) STRICT;

CREATE TRIGGER conversation_turns_no_update BEFORE UPDATE ON conversation_turns
BEGIN SELECT RAISE(ABORT, 'conversation_turns rows are immutable'); END;

CREATE TRIGGER artifact_texts_released BEFORE INSERT ON artifact_texts
WHEN EXISTS (SELECT 1 FROM artifact_body_retention WHERE run_id=NEW.run_id)
AND NOT EXISTS (SELECT 1 FROM artifact_body_retention, json_each(retained_json)
  WHERE run_id=NEW.run_id AND value=NEW.artifact_version_id)
BEGIN SELECT RAISE(ABORT, 'artifact body has been released'); END;

CREATE TRIGGER generated_media_released BEFORE INSERT ON generated_media
WHEN EXISTS (SELECT 1 FROM artifact_body_retention WHERE run_id=NEW.run_id)
AND NOT EXISTS (SELECT 1 FROM artifact_body_retention, json_each(retained_json)
  WHERE run_id=NEW.run_id AND value=NEW.version_id)
BEGIN SELECT RAISE(ABORT, 'artifact body has been released'); END;

CREATE TABLE "meeting_handoffs" (
  source_session_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  target_session_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (source_session_id, command_id)
) STRICT;

CREATE INDEX meeting_handoffs_target ON meeting_handoffs(target_session_id);

CREATE INDEX workspace_access_writer ON workspace_access(worktree_key)
  WHERE writer=1 AND state IN ('active','uncertain');

CREATE TABLE sub_session_commands (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  parent_session_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX work_sessions_by_parent
  ON work_sessions (parent_session_id) WHERE parent_session_id IS NOT NULL;

CREATE TABLE pull_request_watches (
  session_id TEXT PRIMARY KEY,
  branch TEXT NOT NULL,
  number INTEGER NOT NULL,
  url TEXT NOT NULL,
  base TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  failed_checks_json TEXT NOT NULL CHECK (json_valid(failed_checks_json)),
  conflicting INTEGER NOT NULL,
  review TEXT,
  remarks_seen INTEGER NOT NULL DEFAULT 0,
  remarks_now INTEGER NOT NULL DEFAULT 0,
  pending_entry TEXT,
  needs TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  copy_generation INTEGER,
  repository TEXT,
  associated_head_sha TEXT,
  comment_watch_json TEXT CHECK(comment_watch_json IS NULL OR json_valid(comment_watch_json))
) STRICT;

CREATE TRIGGER project_tool_revisions_no_update BEFORE UPDATE ON project_tool_revisions
BEGIN SELECT RAISE(ABORT, 'project_tool_revisions rows are immutable'); END;

CREATE TABLE proof_captures (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  scenario_revision INTEGER NOT NULL,
  block_json TEXT NOT NULL CHECK(json_valid(block_json))
) STRICT;

CREATE INDEX proof_captures_session ON proof_captures(session_id, id DESC);

CREATE TABLE proof_images (
  id TEXT PRIMARY KEY,
  capture INTEGER NOT NULL REFERENCES proof_captures(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE run_public_proofs (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  proof_json TEXT NOT NULL CHECK(json_valid(proof_json))
) STRICT;

CREATE INDEX run_public_proof_latest ON run_public_proofs(run_id,id DESC);

CREATE TABLE shared_config_trust (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  PRIMARY KEY(project_id,version_hash)
) STRICT;

CREATE TRIGGER shared_config_snapshot_immutable BEFORE UPDATE ON shared_config_trust
      BEGIN SELECT RAISE(ABORT,'shared config snapshots are immutable'); END;

CREATE TABLE shared_config_pins (
  project_id TEXT PRIMARY KEY,
  version_hash TEXT NOT NULL,
  FOREIGN KEY(project_id,version_hash) REFERENCES shared_config_trust(project_id,version_hash) ON DELETE CASCADE
) STRICT;

CREATE TABLE harness_proposals (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  proposal_id TEXT NOT NULL,
  document_json TEXT NOT NULL CHECK(json_valid(document_json)),
  PRIMARY KEY(session_id,proposal_id)
) STRICT;

CREATE TABLE external_agents (
  agent_id TEXT PRIMARY KEY,
  agent_json TEXT NOT NULL CHECK(json_valid(agent_json))
) STRICT;

CREATE TABLE project_pr_images (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE pull_request_upload_receipts (
  session_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  consent_fingerprint TEXT NOT NULL,
  repository TEXT NOT NULL,
  branch TEXT NOT NULL,
  commit_sha TEXT,
  urls_json TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, operation_id)
) STRICT;

CREATE TABLE pull_request_wake_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  next_head_sha TEXT,
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
  checks_json TEXT NOT NULL CHECK (json_valid(checks_json)),
  entry_id TEXT
) STRICT;

CREATE INDEX pull_request_wake_events_by_session
      ON pull_request_wake_events (session_id, event_id);

CREATE TABLE comparison_commands (
  command_id TEXT PRIMARY KEY,
  parent_session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  source_json TEXT CHECK(json_valid(source_json)),
  permission_json TEXT CHECK(json_valid(permission_json))
) STRICT;

CREATE UNIQUE INDEX work_sessions_delegation_origin
  ON work_sessions(parent_session_id, delegation_origin_json) WHERE delegation_origin_json IS NOT NULL;

CREATE INDEX run_events_by_recorded_at
      ON run_events (run_id, json_extract(event_json, '$.recordedAt'));

CREATE TABLE session_triage_observations (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('pr_merged', 'parent_merged', 'pr_attention')),
  source TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  copy_generation INTEGER,
  PRIMARY KEY (session_id, kind)
) STRICT;

CREATE TABLE session_triage_activity (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('failure', 'pr_attention'))
) STRICT;

CREATE TABLE imported_cli_sessions (
  source TEXT NOT NULL CHECK (source IN ('claude_code', 'codex')),
  native_session_id TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE REFERENCES work_sessions(id) ON DELETE CASCADE,
  origin_json TEXT NOT NULL CHECK (json_valid(origin_json)),
  messages_json TEXT NOT NULL CHECK (json_valid(messages_json)),
  PRIMARY KEY (source, native_session_id)
) STRICT;

CREATE TABLE pr_review_session_commands (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  command_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  session_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  origin_json TEXT NOT NULL CHECK(json_valid(origin_json)),
  title TEXT NOT NULL,
  created INTEGER NOT NULL,
  published INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(project_id,command_id)
) STRICT;

CREATE TABLE pr_review_refresh_receipts (
  operation_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  source_generation INTEGER NOT NULL,
  origin_json TEXT NOT NULL CHECK(json_valid(origin_json)),
  result_json TEXT
) STRICT;

CREATE UNIQUE INDEX pr_review_refresh_pending ON pr_review_refresh_receipts(session_id) WHERE result_json IS NULL;

CREATE TABLE pr_review_config_approvals (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  tree TEXT NOT NULL,
  digest TEXT NOT NULL
) STRICT;

CREATE TABLE pr_review_observations (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  view_json TEXT NOT NULL CHECK(json_valid(view_json))
) STRICT;

CREATE UNIQUE INDEX work_sessions_active_review_pr ON work_sessions(project_id,
      lower(json_extract(review_pr_origin_json,'$.repository')), json_extract(review_pr_origin_json,'$.number'))
      WHERE archived_at IS NULL AND review_pr_origin_json IS NOT NULL;

CREATE TABLE personal_permission_setting (
  id INTEGER PRIMARY KEY CHECK(id=1),
  permission_mode TEXT,
  permission_revision INTEGER NOT NULL DEFAULT 0,
  notification_mode TEXT NOT NULL DEFAULT 'off' CHECK(notification_mode IN ('off','notifications','sound','notifications-and-sound')),
  notification_revision INTEGER NOT NULL DEFAULT 0,
  notification_after TEXT
) STRICT;

CREATE TRIGGER run_events_no_update BEFORE UPDATE ON run_events
BEGIN SELECT RAISE(ABORT, 'run_events rows are immutable'); END;

CREATE TRIGGER run_events_no_delete BEFORE DELETE ON run_events
BEGIN SELECT RAISE(ABORT, 'run_events rows are immutable'); END;

CREATE TRIGGER conversation_turns_no_delete BEFORE DELETE ON conversation_turns
BEGIN SELECT RAISE(ABORT, 'conversation_turns rows are immutable'); END;

CREATE TRIGGER model_attempt_events_no_delete BEFORE DELETE ON model_attempt_events
BEGIN SELECT RAISE(ABORT, 'model_attempt_events rows are immutable'); END;

CREATE TABLE project_git_authors (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  latest_order INTEGER NOT NULL,
  saved_order INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  email TEXT,
  CHECK ((saved_order=0 AND name IS NULL AND email IS NULL) OR (saved_order BETWEEN 1 AND latest_order AND name IS NOT NULL AND email IS NOT NULL))
) STRICT;

CREATE TRIGGER order_project_git_author AFTER INSERT ON workbench_operations
    WHEN NEW.kind IN ('git.commit', 'git.merge', 'git.rebase', 'git.continue')
    BEGIN
      INSERT INTO project_git_authors(project_id, latest_order)
      VALUES (json_extract(NEW.target_json, '$.projectId'), 1)
      ON CONFLICT(project_id) DO UPDATE SET latest_order=latest_order+1;
      UPDATE workbench_operations SET git_author_order=(
        SELECT latest_order FROM project_git_authors WHERE project_id=json_extract(NEW.target_json, '$.projectId')
      ) WHERE operation_id=NEW.operation_id;
    END;

CREATE TRIGGER remember_project_git_author AFTER UPDATE OF state ON workbench_operations
    WHEN OLD.state IN ('running', 'uncertain') AND NEW.state='succeeded'
      AND NEW.kind IN ('git.commit', 'git.merge', 'git.rebase', 'git.continue')
      AND json_extract(NEW.result_json, '$.intent.author.source')='provided'
    BEGIN
      UPDATE project_git_authors SET saved_order=NEW.git_author_order,
        name=json_extract(NEW.result_json, '$.intent.author.name'),
        email=json_extract(NEW.result_json, '$.intent.author.email')
      WHERE project_id=json_extract(NEW.target_json, '$.projectId') AND saved_order<NEW.git_author_order;
    END;

CREATE TABLE conversation_grants (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  origin_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  approval_id TEXT NOT NULL,
  origin_event_id TEXT NOT NULL REFERENCES run_events(event_id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  policy_identity TEXT NOT NULL,
  target_identity TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target_json TEXT NOT NULL CHECK(json_valid(target_json)),
  granted_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','superseded','revoked')),
  PRIMARY KEY(session_id, origin_run_id, approval_id)
) STRICT;

CREATE UNIQUE INDEX active_conversation_grant ON conversation_grants
      (session_id, fingerprint, policy_identity, target_identity) WHERE state='active';

CREATE TABLE execution_review_scopes (
  scope_key TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  active_ref TEXT,
  session_id TEXT
) STRICT;

CREATE TABLE execution_review_versions (
  review_ref TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  review_hash TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  previous_ref TEXT,
  reviewed_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json))
) STRICT;

CREATE INDEX execution_versions_by_scope ON execution_review_versions(scope_key);

CREATE TRIGGER execution_review_immutable BEFORE UPDATE ON execution_review_versions
    BEGIN SELECT RAISE(ABORT,'execution review is immutable'); END;

CREATE TABLE execution_registered_sources (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  definition_hash TEXT NOT NULL,
  source TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  trusted_at TEXT,
  evidence_json TEXT,
  PRIMARY KEY(project_id,kind,entry_id,definition_hash)
) STRICT;

CREATE TABLE registered_launch_records (
  record_id TEXT PRIMARY KEY,
  session_id TEXT,
  operation_id TEXT,
  scope_key TEXT NOT NULL,
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  UNIQUE(session_id,operation_id)
) STRICT;

CREATE INDEX registered_launch_by_attempt ON registered_launch_records
    (session_id,json_extract(evidence_json,'$.owner.runId'),json_extract(evidence_json,'$.owner.executionId'),
     json_extract(evidence_json,'$.owner.attemptNo'),json_extract(evidence_json,'$.commandId'));

CREATE TABLE conversation_branch_drafts (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  session_id TEXT UNIQUE REFERENCES work_sessions(id) ON DELETE SET NULL,
  draft_json TEXT CHECK(draft_json IS NULL OR json_valid(draft_json)),
  context_json TEXT CHECK(context_json IS NULL OR json_valid(context_json)),
  binding_id TEXT,
  ready INTEGER NOT NULL CHECK(ready IN (0,1)),
  CHECK((session_id IS NOT NULL AND draft_json IS NOT NULL AND context_json IS NOT NULL) OR (session_id IS NULL AND draft_json IS NULL AND context_json IS NULL AND binding_id IS NULL AND ready=0))
) STRICT;

CREATE TRIGGER erase_conversation_branch_draft BEFORE DELETE ON work_sessions
    BEGIN
      UPDATE conversation_branch_drafts SET session_id=NULL,draft_json=NULL,context_json=NULL,binding_id=NULL,ready=0
        WHERE session_id=OLD.id;
    END;

CREATE TABLE result_copy_lineage (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  binding_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
  common_tree TEXT,
  initial_tree TEXT NOT NULL,
  lineage_json TEXT NOT NULL,
  PRIMARY KEY(session_id,generation)
) STRICT;

CREATE TABLE result_run_targets (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  target_json TEXT,
  lineage_json TEXT NOT NULL,
  comparison_json TEXT,
  project_id TEXT NOT NULL,
  observation_id TEXT NOT NULL UNIQUE,
  end_confirmed INTEGER NOT NULL DEFAULT 0,
  direct_json TEXT,
  original_id TEXT,
  copy_identity TEXT,
  start_tree TEXT,
  end_tree TEXT,
  owner_unconfirmed INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX result_runs_session ON result_run_targets(session_id);

CREATE TABLE result_check_targets (
  verification_id TEXT PRIMARY KEY REFERENCES verifications(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  workspace_json TEXT NOT NULL,
  generation INTEGER NOT NULL,
  copy_identity TEXT NOT NULL
) STRICT;

CREATE TABLE result_checkpoint_targets (
  checkpoint_id TEXT PRIMARY KEY REFERENCES file_checkpoints(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  copy_identity TEXT NOT NULL,
  baseline_seq INTEGER NOT NULL
) STRICT;

CREATE TABLE result_restore_targets (
  operation_id TEXT PRIMARY KEY REFERENCES checkpoint_restores(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL
) STRICT;

CREATE TABLE run_integration_decisions (
  decision_id TEXT PRIMARY KEY REFERENCES review_decisions(id) ON DELETE CASCADE,
  run_id TEXT,
  generation INTEGER NOT NULL
) STRICT;

CREATE TABLE run_integrations (
  id TEXT PRIMARY KEY REFERENCES integrations(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  request_hash TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  state TEXT NOT NULL,
  checkpoint_id TEXT,
  revert_json TEXT
) STRICT;

CREATE INDEX run_integrations_run ON run_integrations(run_id);

CREATE TABLE run_integration_preimages (
  integration_id TEXT NOT NULL REFERENCES run_integrations(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  bytes BLOB,
  PRIMARY KEY(integration_id,path)
) STRICT;

CREATE TABLE run_integration_baselines (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  original_id TEXT NOT NULL,
  through_observation INTEGER NOT NULL,
  path TEXT NOT NULL,
  image_json TEXT NOT NULL
) STRICT;

CREATE TABLE run_schedules (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json))
) STRICT;

CREATE TABLE scheduled_run_occurrences (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES run_schedules(id),
  occurrence_key TEXT NOT NULL,
  command_id TEXT NOT NULL UNIQUE,
  manual_id TEXT UNIQUE,
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
  occurrence_json TEXT NOT NULL CHECK(json_valid(occurrence_json)),
  preparation_json TEXT CHECK(json_valid(preparation_json)),
  admitted_target TEXT CHECK(admitted_target IN ('worktree','direct')),
  UNIQUE(schedule_id,occurrence_key)
) STRICT;

CREATE INDEX scheduled_run_history ON scheduled_run_occurrences(schedule_id);

CREATE INDEX scheduled_run_pending ON scheduled_run_occurrences(schedule_id)
    WHERE json_extract(occurrence_json,'$.outcome') IS NULL;

CREATE TABLE worktree_cleanup_receipts (
  command_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  session_id TEXT NOT NULL,
  copy_generation INTEGER NOT NULL CHECK(copy_generation > 0),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json))
) STRICT;

CREATE INDEX cleanup_receipts_project ON worktree_cleanup_receipts(project_id);

CREATE TABLE conversation_goals (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  goal_id TEXT NOT NULL,
  record TEXT NOT NULL CHECK(json_valid(record)),
  PRIMARY KEY(session_id,goal_id)
) STRICT;

CREATE TABLE run_interruptions (
  source_run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  details_json TEXT NOT NULL CHECK(json_valid(details_json)),
  status TEXT NOT NULL CHECK(status IN ('pending','continued','refused')),
  successor_run_id TEXT UNIQUE,
  decision_json TEXT CHECK(decision_json IS NULL OR json_valid(decision_json))
) STRICT;

CREATE TABLE run_recovery_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  revision INTEGER NOT NULL
) STRICT;

CREATE TABLE pull_request_comment_events (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('wake','stopped','skipped')),
  reason TEXT,
  sources_json TEXT CHECK(json_valid(sources_json)),
  entry_id TEXT,
  attachment_sha TEXT
) STRICT;

CREATE INDEX pull_request_comment_events_by_session ON pull_request_comment_events(session_id, id);

CREATE TABLE project_lifecycle_events (
  command_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  request TEXT NOT NULL CHECK(json_valid(request)),
  event TEXT NOT NULL CHECK(json_valid(event)),
  recorded_at TEXT NOT NULL
) STRICT;

CREATE INDEX project_lifecycle_by_project ON project_lifecycle_events(project_id,recorded_at);

CREATE TABLE session_visits (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  opened_at TEXT NOT NULL,
  through_event INTEGER NOT NULL
) STRICT;

CREATE INDEX conversation_terminals_by_time ON run_events (
      strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(event_json,'$.recordedAt')), run_id
    ) WHERE type='run.state_changed' AND json_extract(event_json,'$.payload.to') IN ('succeeded','failed');

CREATE INDEX conversation_terminals_by_run ON run_events(run_id)
      WHERE type='run.state_changed' AND json_extract(event_json,'$.payload.to') IN ('succeeded','failed');

CREATE TABLE run_tool_args (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id TEXT NOT NULL,
  args_json TEXT NOT NULL,
  truncated INTEGER NOT NULL CHECK (truncated IN (0, 1)),
  PRIMARY KEY (run_id, tool_call_id)
) STRICT;

CREATE TABLE run_file_reads (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id TEXT,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('observed', 'partial')),
  UNIQUE (run_id, path, content_hash)
) STRICT;

CREATE TABLE run_observations (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT,
  levels_json TEXT NOT NULL,
  tier_b_bytes INTEGER NOT NULL CHECK (tier_b_bytes >= 0),
  recorded_at TEXT NOT NULL
) STRICT;

CREATE INDEX run_observations_kept ON run_observations (session_id)
      WHERE tier_b_bytes > 0;

CREATE TABLE session_evidence_bytes (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  tier_b_bytes INTEGER NOT NULL CHECK (tier_b_bytes >= 0),
  last_activity_at TEXT NOT NULL
) STRICT;

CREATE INDEX session_evidence_bytes_by_activity ON session_evidence_bytes (last_activity_at);

CREATE TABLE evidence_releases (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  artifact_ids_json TEXT NOT NULL,
  released_bytes INTEGER NOT NULL CHECK (released_bytes >= 0),
  released_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('evidence_budget'))
) STRICT;

CREATE INDEX evidence_releases_by_run ON evidence_releases (run_id);

CREATE TABLE background_checks (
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

CREATE INDEX background_checks_open ON background_checks (state)
      WHERE state IN ('waiting', 'running');

CREATE INDEX background_checks_by_run ON background_checks (run_id);

CREATE TABLE comparison_members (
  command_id TEXT NOT NULL REFERENCES comparison_commands(command_id) ON DELETE CASCADE,
  side INTEGER NOT NULL CHECK (side >= 0),
  model_profile TEXT NOT NULL,
  session_id TEXT REFERENCES work_sessions(id) ON DELETE CASCADE,
  refusal_json TEXT CHECK (refusal_json IS NULL OR json_valid(refusal_json)),
  PRIMARY KEY (command_id, side)
) STRICT;

CREATE INDEX comparison_members_by_session ON comparison_members (session_id);

CREATE TABLE pr_block_inputs (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  end_tree TEXT NOT NULL,
  run_id TEXT NOT NULL,
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  input_hash TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (session_id, end_tree)
) STRICT;

CREATE INDEX pr_block_inputs_by_time ON pr_block_inputs (session_id, recorded_at);

CREATE TABLE project_pr_body (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE acp_sessions (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  acp_session_id TEXT NOT NULL,
  caps_json TEXT NOT NULL CHECK(json_valid(caps_json)),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE conversation_summaries (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  PRIMARY KEY (run_id, scope_hash)
);

CREATE TABLE conversation_files (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  files_json TEXT NOT NULL
);

CREATE TABLE meeting_budgets (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(json_valid(state)),
  PRIMARY KEY (session_id, message_id)
);

CREATE TABLE experience_candidate_states (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  candidate_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','dismissed')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id,candidate_id)
) STRICT;

CREATE TRIGGER erase_project_experience AFTER UPDATE OF deleted_at ON projects
    WHEN NEW.deleted_at IS NOT NULL
    BEGIN DELETE FROM experience_candidate_states WHERE project_id=NEW.id; END;

CREATE TABLE structural_scans (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  base_tree TEXT NOT NULL,
  head_tree TEXT NOT NULL,
  parser TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting','running','done','skipped')),
  attempt INTEGER NOT NULL DEFAULT 0,
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  UNIQUE(session_id,binding_id,generation,base_tree,head_tree,parser)
) STRICT;

CREATE INDEX structural_scans_waiting ON structural_scans(state) WHERE state='waiting';

CREATE TABLE session_recalls (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK(source IN ('answer','summary','meeting')),
  scope_hash TEXT NOT NULL,
  through_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  source_hash TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  normalized TEXT NOT NULL,
  UNIQUE(run_id,source,scope_hash)
) STRICT;

CREATE INDEX session_recalls_by_project ON session_recalls(project_id,session_id);

CREATE VIRTUAL TABLE session_recalls_fts USING fts5(normalized,content='session_recalls',content_rowid='id',tokenize='trigram');

CREATE TRIGGER index_session_recalls AFTER INSERT ON session_recalls
   BEGIN INSERT INTO session_recalls_fts(rowid,normalized) VALUES(new.id,new.normalized); END;

CREATE TRIGGER unindex_session_recalls AFTER DELETE ON session_recalls
   BEGIN INSERT INTO session_recalls_fts(session_recalls_fts,rowid,normalized) VALUES('delete',old.id,old.normalized); END;

CREATE TRIGGER archive_session_recalls AFTER UPDATE OF archived_at,project_id ON work_sessions
   WHEN NEW.archived_at IS NOT NULL OR NEW.project_id<>OLD.project_id
   BEGIN DELETE FROM session_recalls WHERE session_id=NEW.id; END;

CREATE TRIGGER erase_project_recalls AFTER UPDATE OF deleted_at,archived_at ON projects
   WHEN NEW.deleted_at IS NOT NULL OR NEW.archived_at IS NOT NULL
   BEGIN DELETE FROM session_recalls WHERE project_id=NEW.id; END;

CREATE TABLE acp_meeting_sessions (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES external_agents(agent_id) ON DELETE CASCADE,
  binding_hash TEXT NOT NULL,
  acp_session_id TEXT NOT NULL,
  protocol_version INTEGER NOT NULL CHECK(protocol_version IN (1,2)),
  last_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  PRIMARY KEY(session_id, participant_id)
) STRICT;

CREATE TABLE "proof_review_guides" (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK(scope_kind IN ('session','since_read')),
  locale TEXT NOT NULL CHECK(locale IN ('en','ko')),
  guide_json TEXT NOT NULL CHECK(json_valid(guide_json)),
  PRIMARY KEY(session_id, scope_kind, locale)
) STRICT;

CREATE TABLE conversation_completions (
  position INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  run_id TEXT,
  round_id TEXT,
  event_id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed')),
  CHECK ((run_id IS NOT NULL AND round_id IS NULL) OR (run_id IS NULL AND round_id IS NOT NULL AND outcome='failed'))
) STRICT;

CREATE INDEX completions_by_session ON conversation_completions(session_id, position);

CREATE INDEX completions_by_time ON conversation_completions(at);

CREATE TRIGGER record_run_completion AFTER INSERT ON run_events
WHEN NEW.type='run.state_changed'
    AND json_extract(NEW.event_json,'$.payload.to') IN ('succeeded','failed')
BEGIN
  INSERT INTO conversation_completions(session_id,run_id,event_id,at,outcome)
  SELECT s.id,r.id,NEW.event_id,strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(NEW.event_json,'$.recordedAt')),
    json_extract(NEW.event_json,'$.payload.to')
  FROM runs r JOIN work_sessions s ON s.id=r.session_id
  WHERE r.id=NEW.run_id AND coalesce(json_extract(r.snapshot_json,'$.aside'),0)=0 AND NOT (json_extract(r.snapshot_json,'$.meeting.blind') IS 1
    AND json_extract(r.snapshot_json,'$.meeting.messageRoundId') IS NOT NULL);
END;

CREATE TRIGGER record_meeting_completion AFTER UPDATE OF meeting_json ON work_sessions
WHEN NEW.meeting_json IS NOT NULL AND NEW.meeting_json IS NOT OLD.meeting_json
BEGIN
  INSERT INTO conversation_completions(session_id,run_id,round_id,event_id,at,outcome)
  SELECT NEW.id,e.run_id,
    CASE WHEN e.run_id IS NULL THEN json_extract(c.value,'$.basedOnRoundId') END,
    coalesce(e.event_id,json_extract(c.value,'$.basedOnRoundId')),
    strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(c.value,'$.completion.at')),
    json_extract(c.value,'$.completion.outcome')
  FROM json_each(NEW.meeting_json,'$.rounds') c
  LEFT JOIN run_events e ON e.run_id=json_extract(c.value,'$.completion.runId') AND e.type='run.state_changed'
    AND json_extract(e.event_json,'$.payload.to') IN ('succeeded','failed')
  WHERE json_extract(c.value,'$.kind')='synthesis'
    AND json_extract(c.value,'$.stoppedAt') IS NULL
    AND json_type(c.value,'$.completion')='object'
    AND (e.run_id IS NOT NULL OR json_type(c.value,'$.completion.runId')='null')
  ON CONFLICT(event_id) DO NOTHING;
END;

CREATE TABLE "pull_request_body_writes" (
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  repository TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  edits_at_head INTEGER NOT NULL DEFAULT 0 CHECK (edits_at_head >= 0),
  block_hash TEXT,
  input_hash TEXT,
  opened_json TEXT CHECK (opened_json IS NULL OR json_valid(opened_json)),
  state TEXT NOT NULL CHECK (state IN ('pending','written','no_markers','section_removed','body_write_denied','edited_listener')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, repository, number)
) STRICT;

CREATE TABLE session_creation_receipts (
  operation_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  session_id TEXT UNIQUE REFERENCES work_sessions(id) ON DELETE SET NULL
) STRICT;

INSERT INTO projects (id, name, description, revision, created_at, updated_at)
VALUES ('default', '', '', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO personal_permission_setting (id) VALUES (1);
INSERT INTO run_recovery_settings (id, enabled, revision) VALUES (1, 1, 0);
`;

export const V2_ADDITIONS = `
CREATE TABLE IF NOT EXISTS run_check_revisions (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        config_revision INTEGER NOT NULL
      ) STRICT;
CREATE INDEX IF NOT EXISTS runs_waiting_by_session ON runs(session_id)
        WHERE status IN ('awaiting_user','paused');
CREATE INDEX IF NOT EXISTS review_approvals_by_session ON review_decisions(session_id,created_at)
        WHERE decision='approved';
`;

export const V3_ADDITIONS = `
CREATE TABLE IF NOT EXISTS pending_session_cleanup (
  session_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  copies_root TEXT NOT NULL,
  paths_json TEXT NOT NULL CHECK(json_valid(paths_json) AND json_type(paths_json)='array')
) STRICT;
`;

export const V4_ADDITIONS = `
CREATE TABLE IF NOT EXISTS proof_visual_conditions (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL,
  copy_generation INTEGER NOT NULL CHECK(copy_generation >= 1),
  browser_kind TEXT NOT NULL CHECK(length(browser_kind) > 0),
  browser_version TEXT NOT NULL CHECK(length(browser_version) > 0),
  recipe_json TEXT NOT NULL CHECK(json_valid(recipe_json) AND json_type(recipe_json) = 'object'),
  UNIQUE(session_id, binding_id, copy_generation, browser_kind, browser_version, recipe_json)
) STRICT;

CREATE TABLE IF NOT EXISTS proof_visual_snapshots (
  id TEXT PRIMARY KEY,
  condition_id INTEGER NOT NULL REFERENCES proof_visual_conditions(id) ON DELETE CASCADE,
  tree TEXT NOT NULL CHECK(length(tree) IN (40, 64) AND tree NOT GLOB '*[^a-f0-9]*'),
  is_baseline INTEGER NOT NULL CHECK(is_baseline IN (0, 1)),
  stability TEXT NOT NULL DEFAULT 'stable' CHECK(stability IN ('stable', 'unstable')),
  width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 3840),
  height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 2160),
  png_bytes INTEGER NOT NULL CHECK(png_bytes > 0),
  png_sha256 TEXT NOT NULL CHECK(length(png_sha256) = 64),
  captured_at TEXT NOT NULL,
  UNIQUE(condition_id, tree),
  UNIQUE(condition_id, id)
) STRICT;

CREATE TABLE IF NOT EXISTS proof_visual_run_variants (
  run_id TEXT NOT NULL REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  scenario_revision INTEGER NOT NULL CHECK(scenario_revision > 0),
  scenario_name TEXT,
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 7),
  viewport_label TEXT NOT NULL,
  head_id TEXT NOT NULL REFERENCES proof_visual_snapshots(id) ON DELETE CASCADE,
  PRIMARY KEY(run_id, scenario_id, ordinal)
) STRICT;
CREATE INDEX IF NOT EXISTS proof_visual_variants_head ON proof_visual_run_variants(head_id);

CREATE TABLE IF NOT EXISTS proof_visual_diffs (
  condition_id INTEGER NOT NULL,
  base_id TEXT NOT NULL,
  head_id TEXT NOT NULL CHECK(head_id <> base_id),
  algorithm_version INTEGER NOT NULL CHECK(algorithm_version >= 1),
  dimension_mismatch INTEGER NOT NULL CHECK(dimension_mismatch IN (0, 1)),
  changed_pixels INTEGER,
  pixel_diff_ratio REAL,
  diff_id TEXT UNIQUE,
  diff_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY(base_id, head_id, algorithm_version),
  FOREIGN KEY(condition_id, base_id) REFERENCES proof_visual_snapshots(condition_id, id) ON DELETE CASCADE,
  FOREIGN KEY(condition_id, head_id) REFERENCES proof_visual_snapshots(condition_id, id) ON DELETE CASCADE,
  CHECK((diff_id IS NULL AND diff_bytes = 0) OR (diff_id IS NOT NULL AND diff_bytes > 0)),
  CHECK((dimension_mismatch = 1 AND changed_pixels IS NULL AND pixel_diff_ratio IS NULL AND diff_id IS NULL)
     OR (dimension_mismatch = 0 AND changed_pixels IS NOT NULL AND changed_pixels >= 0
         AND pixel_diff_ratio IS NOT NULL AND pixel_diff_ratio BETWEEN 0 AND 1))
) STRICT;
CREATE INDEX IF NOT EXISTS proof_visual_diffs_head ON proof_visual_diffs(head_id);

CREATE TABLE IF NOT EXISTS proof_session_capture_clock (
  session_id TEXT PRIMARY KEY REFERENCES work_sessions(id) ON DELETE CASCADE,
  fixed_time TEXT NOT NULL CHECK(length(fixed_time) > 0),
  timezone TEXT NOT NULL CHECK(length(timezone) > 0),
  locale TEXT NOT NULL CHECK(length(locale) > 0),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS project_auto_capture (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  binding_id TEXT,
  original_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('ask', 'approved', 'declined', 'off')),
  scope_hash TEXT,
  approval_ref TEXT,
  approved_recipe_json TEXT CHECK(approved_recipe_json IS NULL OR (json_valid(approved_recipe_json) AND json_type(approved_recipe_json) = 'object')),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  updated_at TEXT NOT NULL,
  CHECK (
    (state = 'approved' AND binding_id IS NOT NULL AND original_id IS NOT NULL
      AND scope_hash IS NOT NULL AND approval_ref IS NOT NULL AND approved_recipe_json IS NOT NULL)
    OR (state <> 'approved' AND scope_hash IS NULL AND approval_ref IS NULL AND approved_recipe_json IS NULL)
  )
) STRICT;

CREATE TABLE IF NOT EXISTS proof_auto_runs (
  run_id TEXT PRIMARY KEY REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL,
  copy_generation INTEGER NOT NULL CHECK(copy_generation >= 1),
  original_id TEXT,
  copy_identity TEXT,
  session_base_tree TEXT,
  run_start_tree TEXT,
  run_end_tree TEXT NOT NULL,
  approval_revision INTEGER,
  approval_ref TEXT,
  plan_json TEXT CHECK(plan_json IS NULL OR json_valid(plan_json)),
  state TEXT NOT NULL CHECK(state IN ('pending_discovery', 'waiting', 'running', 'completed', 'skipped', 'superseded', 'failed', 'cancelled', 'cleanup_unconfirmed')),
  skip_code TEXT,
  failure_stage TEXT,
  reason TEXT,
  route_override TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS proof_auto_runs_session_state ON proof_auto_runs(session_id, state, created_at);
CREATE INDEX IF NOT EXISTS proof_auto_runs_state_created ON proof_auto_runs(state, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS proof_auto_runs_one_running_per_session ON proof_auto_runs(session_id) WHERE state = 'running';

CREATE TABLE IF NOT EXISTS proof_auto_attempts (
  operation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES proof_auto_runs(run_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL,
  copy_generation INTEGER NOT NULL CHECK(copy_generation >= 1),
  tree TEXT NOT NULL CHECK(length(tree) IN (40, 64) AND tree NOT GLOB '*[^a-f0-9]*'),
  conditions_hash TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0 CHECK(is_manual IN (0, 1)),
  state TEXT NOT NULL CHECK(state IN ('running', 'completed', 'failed', 'cancelled', 'cleanup_unconfirmed')),
  failure_stage TEXT,
  reason TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS proof_auto_attempts_lookup ON proof_auto_attempts(session_id, binding_id, copy_generation, tree, conditions_hash);
CREATE UNIQUE INDEX IF NOT EXISTS proof_auto_attempts_auto_per_run ON proof_auto_attempts(run_id, tree, conditions_hash) WHERE is_manual = 0;
`;

export const V5_ADDITIONS = `
CREATE TABLE IF NOT EXISTS proof_run_navigated_routes (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  route TEXT NOT NULL CHECK(length(route) > 0 AND substr(route, 1, 1) = '/'),
  recorded_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS proof_run_navigated_routes_run ON proof_run_navigated_routes(run_id, id DESC);
CREATE INDEX IF NOT EXISTS proof_run_navigated_routes_session ON proof_run_navigated_routes(session_id, id DESC);

CREATE TABLE IF NOT EXISTS proof_route_memory (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  route TEXT NOT NULL CHECK(length(route) > 0 AND substr(route, 1, 1) = '/'),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, cwd)
) STRICT;

CREATE TABLE IF NOT EXISTS proof_run_reference_images (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL,
  route TEXT CHECK(route IS NULL OR (length(route) > 0 AND substr(route, 1, 1) = '/')),
  recorded_at TEXT NOT NULL,
  UNIQUE(run_id, evidence_id)
) STRICT;
CREATE INDEX IF NOT EXISTS proof_run_reference_images_session ON proof_run_reference_images(session_id, id DESC);

CREATE TABLE IF NOT EXISTS proof_visual_snapshot_signals (
  snapshot_id TEXT PRIMARY KEY REFERENCES proof_visual_snapshots(id) ON DELETE CASCADE,
  blocked_external_requests INTEGER NOT NULL DEFAULT 0 CHECK(blocked_external_requests >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS proof_visual_run_route_sources (
  run_id TEXT NOT NULL REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  route_source TEXT NOT NULL CHECK(route_source IN ('direct_file', 'agent_navigation', 'component_import', 'saved_route', 'home_fallback', 'configured')),
  PRIMARY KEY(run_id, scenario_id)
) STRICT;
`;

export const V6_ADDITIONS = `
CREATE TABLE proof_visual_run_route_sources_v6 (
  run_id TEXT NOT NULL REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  route_source TEXT NOT NULL CHECK(route_source IN ('direct_file', 'agent_navigation', 'component_import', 'recent_capture', 'saved_route', 'home_fallback', 'configured')),
  PRIMARY KEY(run_id, scenario_id)
) STRICT;
INSERT INTO proof_visual_run_route_sources_v6 SELECT run_id, scenario_id, route_source FROM proof_visual_run_route_sources;
DROP TABLE proof_visual_run_route_sources;
ALTER TABLE proof_visual_run_route_sources_v6 RENAME TO proof_visual_run_route_sources;
`;

export const V7_ADDITIONS = `
CREATE TABLE proof_screen_retries (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL UNIQUE,
  dispatched_at TEXT NOT NULL
) STRICT;

ALTER TABLE proof_visual_snapshot_signals ADD COLUMN blocked_write_requests INTEGER NOT NULL DEFAULT 0 CHECK(blocked_write_requests >= 0);
ALTER TABLE proof_visual_snapshot_signals ADD COLUMN stopped_before_action INTEGER NOT NULL DEFAULT 0 CHECK(stopped_before_action IN (0,1));

CREATE TABLE proof_visual_run_route_sources_v7 (
  run_id TEXT NOT NULL REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  route_source TEXT NOT NULL CHECK(route_source IN ('direct_file', 'agent_navigation', 'component_import', 'recent_capture', 'saved_route', 'home_fallback', 'configured', 'agent_proposal', 'agent_retry')),
  screen_json TEXT CHECK(screen_json IS NULL OR (json_valid(screen_json) AND json_type(screen_json)='object')),
  PRIMARY KEY(run_id, scenario_id)
) STRICT;
INSERT INTO proof_visual_run_route_sources_v7(run_id, scenario_id, route_source) SELECT run_id, scenario_id, route_source FROM proof_visual_run_route_sources;
DROP TABLE proof_visual_run_route_sources;
ALTER TABLE proof_visual_run_route_sources_v7 RENAME TO proof_visual_run_route_sources;
`;

export const V8_ADDITIONS = `
ALTER TABLE proof_visual_snapshot_signals ADD COLUMN ready_missing INTEGER NOT NULL DEFAULT 0 CHECK(ready_missing IN (0,1));
ALTER TABLE proof_visual_snapshot_signals ADD COLUMN captured_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL;
`;

export const V9_ADDITIONS = `
ALTER TABLE project_auto_capture ADD COLUMN guided_screens INTEGER CHECK(guided_screens IN (0,1));
ALTER TABLE proof_auto_runs ADD COLUMN guide_started_at TEXT;
ALTER TABLE proof_screen_retries ADD COLUMN guided INTEGER NOT NULL DEFAULT 0 CHECK(guided IN (0,1));
ALTER TABLE proof_screen_retries ADD COLUMN call_count INTEGER NOT NULL DEFAULT 1 CHECK(call_count BETWEEN 1 AND 6 AND (guided OR call_count=1));

CREATE TABLE proof_screen_stops (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  route TEXT NOT NULL,
  width INTEGER NOT NULL CHECK(width>0),
  height INTEGER NOT NULL CHECK(height>0),
  png_bytes INTEGER NOT NULL CHECK(png_bytes>0),
  png_sha256 TEXT NOT NULL
) STRICT;
CREATE INDEX proof_screen_stops_session ON proof_screen_stops(session_id);
`;

export const V10_ADDITIONS = `
CREATE TABLE proof_run_preview_methods (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES work_sessions(id) ON DELETE CASCADE,
  method_json TEXT NOT NULL CHECK(json_valid(method_json) AND json_type(method_json)='object'),
  recorded_at TEXT NOT NULL
) STRICT;
CREATE INDEX proof_run_preview_methods_run ON proof_run_preview_methods(run_id,id DESC);

CREATE TABLE proof_launch_methods (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  binding_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
  launch_json TEXT NOT NULL CHECK(json_valid(launch_json) AND json_type(launch_json)='object')
) STRICT;

CREATE TABLE proof_screen_methods (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  screen_key TEXT NOT NULL,
  screen_json TEXT NOT NULL CHECK(json_valid(screen_json) AND json_type(screen_json)='object'),
  PRIMARY KEY(project_id,scope_hash,screen_key)
) STRICT;

CREATE TABLE proof_visual_run_route_sources_v10 (
  run_id TEXT NOT NULL REFERENCES result_run_targets(run_id) ON DELETE CASCADE,
  scenario_id TEXT NOT NULL,
  route_source TEXT NOT NULL CHECK(route_source IN ('direct_file', 'agent_navigation', 'component_import', 'recent_capture', 'saved_route', 'home_fallback', 'configured', 'agent_proposal', 'agent_retry', 'saved_method')),
  screen_json TEXT CHECK(screen_json IS NULL OR (json_valid(screen_json) AND json_type(screen_json)='object')),
  PRIMARY KEY(run_id, scenario_id)
) STRICT;
INSERT INTO proof_visual_run_route_sources_v10 SELECT * FROM proof_visual_run_route_sources;
DROP TABLE proof_visual_run_route_sources;
ALTER TABLE proof_visual_run_route_sources_v10 RENAME TO proof_visual_run_route_sources;
`;

export const V11_ADDITIONS = `
ALTER TABLE proof_visual_diffs ADD COLUMN changed_regions_json TEXT CHECK(changed_regions_json IS NULL OR json_type(changed_regions_json)='array');
`;

export const V12_ADDITIONS = `
CREATE TABLE project_auto_capture_grants (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope_hash TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
  approval_ref TEXT NOT NULL,
  approved_recipe_json TEXT NOT NULL CHECK(json_type(approved_recipe_json)='object'),
  approved_at TEXT NOT NULL,
  PRIMARY KEY(project_id, scope_hash)
) STRICT;
INSERT INTO project_auto_capture_grants
 SELECT project_id,scope_hash,binding_id,original_id,approval_ref,approved_recipe_json,updated_at
 FROM project_auto_capture WHERE state='approved';
ALTER TABLE proof_auto_runs ADD COLUMN once_approval_ref TEXT;
ALTER TABLE proof_auto_runs ADD COLUMN once_scope_hash TEXT;
ALTER TABLE proof_auto_runs ADD COLUMN once_recipe_json TEXT CHECK(once_recipe_json IS NULL OR json_type(once_recipe_json)='object');
ALTER TABLE proof_auto_runs ADD COLUMN once_guided INTEGER NOT NULL DEFAULT 0 CHECK(once_guided IN (0,1));
ALTER TABLE proof_visual_diffs ADD COLUMN focus_region_json TEXT CHECK(focus_region_json IS NULL OR json_type(focus_region_json)='object');
ALTER TABLE proof_run_reference_images ADD COLUMN kind TEXT NOT NULL DEFAULT 'reference' CHECK(kind IN ('reference','live_preview','head_only'));
ALTER TABLE proof_run_reference_images ADD COLUMN focus TEXT;
ALTER TABLE proof_run_reference_images ADD COLUMN tree TEXT;
ALTER TABLE proof_run_reference_images ADD COLUMN width INTEGER;
ALTER TABLE proof_run_reference_images ADD COLUMN height INTEGER;
ALTER TABLE proof_run_reference_images ADD COLUMN focus_region_json TEXT CHECK(focus_region_json IS NULL OR json_type(focus_region_json)='object');
`;

export const SCHEMA =
  V1_SCHEMA +
  V2_ADDITIONS +
  V3_ADDITIONS +
  V4_ADDITIONS +
  V5_ADDITIONS +
  V6_ADDITIONS +
  V7_ADDITIONS +
  V8_ADDITIONS +
  V9_ADDITIONS +
  V10_ADDITIONS +
  V11_ADDITIONS +
  V12_ADDITIONS;
