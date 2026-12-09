export const SCHEDULE_MIGRATION = {
  name: '0022_schedules',
  sql: `
CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  schedule_json TEXT NOT NULL
) STRICT;
CREATE TABLE scheduled_occurrences (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id),
  revision INTEGER NOT NULL,
  occurrence_key TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  occurrence_json TEXT NOT NULL,
  UNIQUE(schedule_id, revision, occurrence_key)
) STRICT;
CREATE INDEX scheduled_occurrences_schedule ON scheduled_occurrences(schedule_id);
CREATE TABLE schedule_import_operations (
  operation_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  revision TEXT NOT NULL
) STRICT;
`,
};

export const RUN_SCHEDULES_MIGRATION = {
  name: '0077_scheduled_runs',
  sql: `CREATE TABLE IF NOT EXISTS run_schedules (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, definition_json TEXT NOT NULL CHECK(json_valid(definition_json))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS scheduled_run_occurrences (
    id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL REFERENCES run_schedules(id),
    occurrence_key TEXT NOT NULL, command_id TEXT NOT NULL UNIQUE, manual_id TEXT UNIQUE,
    definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
    occurrence_json TEXT NOT NULL CHECK(json_valid(occurrence_json)),
    preparation_json TEXT CHECK(json_valid(preparation_json)),
    admitted_target TEXT CHECK(admitted_target IN ('worktree','direct')),
    UNIQUE(schedule_id,occurrence_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS scheduled_run_history ON scheduled_run_occurrences(schedule_id);
  CREATE INDEX IF NOT EXISTS scheduled_run_pending ON scheduled_run_occurrences(schedule_id)
    WHERE json_extract(occurrence_json,'$.outcome') IS NULL;`,
};
