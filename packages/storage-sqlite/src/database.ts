import Database from 'better-sqlite3';
import {
  SCHEMA,
  V1_SCHEMA,
  V2_ADDITIONS,
  V3_ADDITIONS,
  V4_ADDITIONS,
  V5_ADDITIONS,
  V6_ADDITIONS,
  V7_ADDITIONS,
  V8_ADDITIONS,
  V9_ADDITIONS,
  V10_ADDITIONS,
  V11_ADDITIONS,
  V12_ADDITIONS,
} from './schema.ts';
import { CURRENT_VERSION, MIN_MIGRATABLE_VERSION } from './schema-version.ts';

export type Db = Database.Database;

const APPLICATION_ID = 0x43524c50;
type Migrations = Readonly<Partial<Record<number, (db: Db) => undefined>>>;

function definition(sql: string) {
  return sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|\S/g)?.join(' ');
}

const migrations: Migrations = {
  2(db) {
    if (
      db
        .prepare("SELECT 1 FROM pragma_table_info('work_sessions') WHERE name = 'playbook_json'")
        .get()
    )
      db.exec('ALTER TABLE work_sessions DROP COLUMN playbook_json');
    db.exec(V2_ADDITIONS);
    const reference = new Database(':memory:');
    try {
      reference.exec(V1_SCHEMA + V2_ADDITIONS);
      const expected = reference.prepare<[], { type: string; name: string; sql: string }>(
        'SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL',
      );
      const find = db.prepare<[string, string], { sql: string }>(
        'SELECT sql FROM sqlite_schema WHERE type = ? AND name = ?',
      );
      for (const { type, name, sql } of expected.iterate()) {
        const actual = find.get(type, name);
        if (!actual || definition(actual.sql) !== definition(sql))
          throw new Error(`Unsupported Corral database schema: incompatible ${type} ${name}.`);
      }
    } finally {
      reference.close();
    }
  },
  3(db) {
    db.exec(V3_ADDITIONS);
  },
  4(db) {
    db.exec(V4_ADDITIONS);
  },
  5(db) {
    db.exec(V5_ADDITIONS);
  },
  6(db) {
    db.exec(V6_ADDITIONS);
  },
  7(db) {
    db.exec(V7_ADDITIONS);
  },
  8(db) {
    db.exec(V8_ADDITIONS);
  },
  9(db) {
    db.exec(V9_ADDITIONS);
  },
  10(db) {
    db.exec(V10_ADDITIONS);
  },
  11(db) {
    db.exec(V11_ADDITIONS);
  },
  12(db) {
    db.exec(V12_ADDITIONS);
  },
};

function storageVersion(db: Db, current: number) {
  const application = db.pragma('application_id', { simple: true });
  const version = Number(db.pragma('user_version', { simple: true }));
  if (application === APPLICATION_ID && version >= MIN_MIGRATABLE_VERSION && version <= current)
    return version;
  if (
    !db.readonly &&
    application === 0 &&
    version === 0 &&
    !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
  )
    return 0;
  throw new Error('Unsupported Corral database schema.');
}

export function initialize(db: Db, current: number = CURRENT_VERSION, steps = migrations) {
  const initial = storageVersion(db, current);
  if (initial === current) return;
  if (db.readonly)
    throw new Error(
      `Corral database v${initial} needs a writable upgrade to v${current} before reading history.`,
    );
  db.transaction(() => {
    const version = storageVersion(db, current);
    if (version === current) return;
    if (version === 0) {
      db.exec(SCHEMA);
      db.pragma(`application_id = ${APPLICATION_ID}`);
      db.pragma(`user_version = ${current}`);
      return;
    }
    for (let next = version + 1; next <= current; next++) {
      const migrate = steps[next];
      if (!migrate) throw new Error(`Missing Corral migration to v${next}.`);
      migrate(db);
      db.pragma(`user_version = ${next}`);
    }
    if (db.prepare('PRAGMA foreign_key_check').get())
      throw new Error('Corral migration failed the foreign key check.');
  }).immediate();
}

export function openReadOnlyDatabase(path: string): Db {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    initialize(db);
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
    initialize(db);
    db.pragma('journal_mode = WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
