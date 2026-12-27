import Database from 'better-sqlite3';
import { SCHEMA } from './schema.ts';

export type Db = Database.Database;

const APPLICATION_ID = 0x43524c50;
const SCHEMA_VERSION = 1;

function initialize(db: Db, writable: boolean) {
  const application = db.pragma('application_id', { simple: true });
  const version = db.pragma('user_version', { simple: true });
  if (application === APPLICATION_ID && version === SCHEMA_VERSION) return;
  if (
    !writable ||
    application !== 0 ||
    version !== 0 ||
    db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
  ) {
    throw new Error('Unsupported Corral database schema. Choose a new workspace.');
  }
  db.transaction(() => {
    db.exec(SCHEMA);
    db.pragma(`application_id = ${APPLICATION_ID}`);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}

export function openReadOnlyDatabase(path: string): Db {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    initialize(db, false);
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
    db.pragma('foreign_keys = ON');
    db.pragma('synchronous = FULL');
    db.pragma('busy_timeout = 2000');
    initialize(db, true);
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS run_check_revisions (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        config_revision INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS runs_waiting_by_session ON runs(session_id)
        WHERE status IN ('awaiting_user','paused');
      CREATE INDEX IF NOT EXISTS review_approvals_by_session ON review_decisions(session_id,created_at)
        WHERE decision='approved';
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
