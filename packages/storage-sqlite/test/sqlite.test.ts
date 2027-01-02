import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkRequest } from '@corral/contracts';
import {
  Coordinator,
  emptyProjection,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import {
  describeCorralRepositoryContract,
  describeRunStoreContract,
  describeTransportContract,
} from '@corral/core/testing';
import {
  FakeClock,
  Gate,
  runRequest,
  runSnapshot,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialize } from '../src/database.ts';
import {
  deleteSessionRecords,
  openReadOnlyDatabase,
  openDatabase as openSqliteDatabase,
  previewSessionDeletion,
  SqliteCorralRepository,
  SqliteRunStore,
} from '../src/index.ts';
import {
  V1_SCHEMA,
  V2_ADDITIONS,
  V3_ADDITIONS,
  V4_ADDITIONS,
  V5_ADDITIONS,
  V6_ADDITIONS,
  V7_ADDITIONS,
  V8_ADDITIONS,
} from '../src/schema.ts';

const dirs: string[] = [];
const databases: Database.Database[] = [];
function trackDatabase(db: Database.Database) {
  databases.push(db);
  return db;
}
function openDatabase(path: string) {
  return trackDatabase(openSqliteDatabase(path));
}
function tempFile(name = 'corral.db') {
  const dir = mkdtempSync(join(tmpdir(), 'corral-sqlite-'));
  dirs.push(dir);
  return join(dir, name);
}
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repository(db: Database.Database, clock = new FakeClock()) {
  const ids = new SequentialIdFactory();
  return new SqliteCorralRepository(db, {
    clock,
    newProjectId: () => ids.next('run').replace('run', 'project'),
  });
}

describeRunStoreContract('sqlite', () => new SqliteRunStore(openDatabase(':memory:')), {
  recordsProject: true,
});
describeCorralRepositoryContract('sqlite', () => {
  const db = openDatabase(':memory:');
  const runs = new SqliteRunStore(db);
  return Object.assign(repository(db), {
    seedRun(sessionId: string, runId: string) {
      runs.insertRun({
        sessionId,
        runId,
        snapshot: runSnapshot({ requestId: 'request_' + runId }),
        projection: { ...emptyProjection(runId), status: 'succeeded' },
      });
    },
  });
});
describeTransportContract(
  'in-process over SQLite',
  (agents) =>
    new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents,
        store: new SqliteRunStore(openDatabase(':memory:')),
      }),
    ),
);

const settled = (p: RunProjection) =>
  ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status);

function legacyDatabase(file: string, additions: 'none' | 'indexes' | 'all' = 'none') {
  const db = trackDatabase(new Database(file));
  db.exec(V1_SCHEMA);
  db.pragma('application_id = 0x43524c50');
  db.pragma('user_version = 1');
  if (additions === 'all')
    db.exec(`CREATE TABLE IF NOT EXISTS run_check_revisions (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        config_revision INTEGER NOT NULL
      ) STRICT`);
  if (additions !== 'none')
    db.exec(`CREATE INDEX IF NOT EXISTS runs_waiting_by_session ON runs(session_id)
        WHERE status IN ('awaiting_user','paused');
      CREATE INDEX IF NOT EXISTS review_approvals_by_session ON review_decisions(session_id,created_at)
        WHERE decision='approved'`);
  return db;
}

function catalog(db: Database.Database) {
  return db
    .prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
    .all();
}

function rawState(db: Database.Database) {
  return {
    application: db.pragma('application_id', { simple: true }),
    version: db.pragma('user_version', { simple: true }),
    journal: db.pragma('journal_mode', { simple: true }),
    catalog: catalog(db),
    projects: db.prepare('SELECT * FROM projects').all(),
  };
}

const sessionCaptureTables = [
  'proof_visual_conditions',
  'proof_visual_snapshots',
  'proof_visual_run_variants',
  'proof_visual_diffs',
  'proof_session_capture_clock',
  'proof_auto_runs',
  'proof_auto_attempts',
];

async function captureSession(db: Database.Database) {
  const created = await repository(db).createSession({ projectId: 'default', title: 'Capture' });
  if (!created.ok) throw new Error(created.message);
  return created.session.sessionId;
}

describe('SQLite schema upgrades', () => {
  it.each(['none', 'indexes', 'all'] as const)(
    'preserves v1 sessions, events and recorded check revisions with %s of the additions',
    async (additions) => {
      const file = tempFile();
      const db = legacyDatabase(file, additions);
      const created = await repository(db).createSession({ projectId: 'default', title: 'Saved' });
      if (!created.ok) throw new Error(created.message);
      const store = new SqliteRunStore(db);
      const transport = new InProcessTransport(
        new Coordinator({
          clock: new FakeClock(),
          ids: new SequentialIdFactory(),
          agents: new ScriptedAgentAdapter({ turns: 1 }),
          store,
        }),
      );
      const { runId } = await transport.startRun(
        runRequest({ sessionId: created.session.sessionId }),
      );
      if (!runId) throw new Error('Run did not start');
      await waitForProjection(transport, runId, settled);
      const session = await repository(db).getSession(created.session.sessionId);
      expect(session).toMatchObject(created.session);
      const events = store.readEvents(runId, 0);
      if (additions === 'all')
        db.prepare('INSERT INTO run_check_revisions VALUES (?, 17)').run(runId);
      db.close();

      const upgraded = openDatabase(file);
      expect(upgraded.pragma('user_version', { simple: true })).toBe(12);
      expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
      expect(await repository(upgraded).getSession(created.session.sessionId)).toEqual(session);
      expect(new SqliteRunStore(upgraded).readEvents(runId, 0)).toEqual(events);
      expect(upgraded.prepare('SELECT * FROM run_check_revisions').all()).toEqual(
        additions === 'all' ? [{ run_id: runId, config_revision: 17 }] : [],
      );
    },
  );

  it('upgrades a v2 workspace without discarding existing orphaned drafts', () => {
    const file = tempFile();
    const db = legacyDatabase(file, 'all');
    db.pragma('user_version = 2');
    db.prepare(
      `INSERT INTO review_comments VALUES ('draft','deleted','a','b','path','after',1,1,'quote','body','draft',NULL,'t','t')`,
    ).run();
    db.close();
    expect(() => openReadOnlyDatabase(file)).toThrow(/writable.*upgrade/i);
    const upgraded = openDatabase(file);
    expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
    expect(upgraded.prepare('SELECT id FROM review_comments').pluck().all()).toEqual(['draft']);
    expect(upgraded.pragma('user_version', { simple: true })).toBe(12);
  });

  it('preserves v3 proof captures and adds the same strict tables as a fresh v12 database', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(V2_ADDITIONS + V3_ADDITIONS);
    db.pragma('user_version = 3');
    const sessionId = await captureSession(db);
    db.prepare(`INSERT INTO proof_captures VALUES (7, ?, 'checkout', 2, '{"title":"Before"}')`).run(
      sessionId,
    );
    const captures = db.prepare('SELECT * FROM proof_captures').all();
    db.close();

    const upgraded = openDatabase(file);
    expect(upgraded.pragma('user_version', { simple: true })).toBe(12);
    expect(upgraded.prepare('SELECT * FROM proof_captures').all()).toEqual(captures);
    expect(
      upgraded
        .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND strict=1")
        .pluck()
        .all(),
    ).toEqual(expect.arrayContaining([...sessionCaptureTables, 'project_auto_capture']));
    expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
  });

  it('drops the retired work_sessions.playbook_json column when migrating v1 to v2', async () => {
    const file = tempFile();
    const db = trackDatabase(new Database(file));
    const legacyV1 = V1_SCHEMA.replace(
      'project_id TEXT NOT NULL REFERENCES projects(id),\n  title TEXT NOT NULL,',
      "project_id TEXT NOT NULL REFERENCES projects(id),\n  playbook_json TEXT CHECK (playbook_json IS NULL OR (json_valid(playbook_json) AND json_type(playbook_json)='object')),\n  title TEXT NOT NULL,",
    );
    expect(legacyV1).not.toBe(V1_SCHEMA);
    db.exec(legacyV1);
    db.pragma('application_id = 0x43524c50');
    db.pragma('user_version = 1');
    const created = await repository(db).createSession({
      projectId: 'default',
      title: 'Legacy alpha session',
      objective: 'Keep history after dropping playbook_json',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    db.close();

    const upgraded = openDatabase(file);
    expect(upgraded.pragma('user_version', { simple: true })).toBe(12);
    expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
    expect(await repository(upgraded).getSession(created.session.sessionId)).toMatchObject({
      sessionId: created.session.sessionId,
      title: 'Legacy alpha session',
    });

    const brokenFile = tempFile();
    const broken = trackDatabase(new Database(brokenFile));
    broken.exec(legacyV1);
    broken.exec('ALTER TABLE work_requests DROP COLUMN indicator_json');
    broken.pragma('application_id = 0x43524c50');
    broken.pragma('user_version = 1');
    const beforeBroken = rawState(broken);
    broken.close();
    expect(() => openDatabase(brokenFile)).toThrow(/incompatible table work_requests/i);
    expect(rawState(trackDatabase(new Database(brokenFile, { readonly: true })))).toEqual(
      beforeBroken,
    );
  });

  it('requires a writable upgrade before reading history and never repairs the current version on reopen', () => {
    const file = tempFile();
    legacyDatabase(file).close();
    expect(() => trackDatabase(openReadOnlyDatabase(file))).toThrow(/writable.*upgrade/i);
    const upgraded = openDatabase(file);
    const before = rawState(upgraded);
    upgraded.close();
    const reader = trackDatabase(openReadOnlyDatabase(file));
    expect(reader.pragma('query_only', { simple: true })).toBe(1);
    expect(rawState(reader)).toEqual(before);
    reader.close();
    const current = openDatabase(file);
    expect(rawState(current)).toEqual(before);
    current.exec('DROP INDEX runs_waiting_by_session');
    current.close();
    expect(
      openDatabase(file)
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='runs_waiting_by_session'")
        .get(),
    ).toBeUndefined();
  });

  it.each([
    [
      'primary key',
      'CREATE TABLE run_check_revisions (run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, config_revision INTEGER NOT NULL) STRICT',
    ],
    [
      'foreign key',
      'CREATE TABLE run_check_revisions (run_id TEXT PRIMARY KEY REFERENCES runs(id), config_revision INTEGER NOT NULL) STRICT',
    ],
    [
      'strictness',
      'CREATE TABLE run_check_revisions (run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, config_revision INTEGER NOT NULL)',
    ],
    [
      'waiting predicate',
      "CREATE INDEX runs_waiting_by_session ON runs(session_id) WHERE status='paused'",
    ],
    [
      'approval predicate',
      "CREATE INDEX review_approvals_by_session ON review_decisions(session_id,created_at) WHERE decision='APPROVED'",
    ],
    ['obsolete work request shape', 'ALTER TABLE work_requests DROP COLUMN indicator_json'],
  ])('rejects v1 with an incompatible %s without modifying the file', (_reason, ddl) => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(ddl);
    const before = rawState(db);
    db.close();
    expect(() => openDatabase(file)).toThrow(/unsupported|incompatible/i);
    expect(rawState(trackDatabase(new Database(file, { readonly: true })))).toEqual(before);
  });

  it('rolls back added indexes and the version bump when a recorded revision is orphaned', () => {
    const file = tempFile();
    const db = legacyDatabase(file, 'all');
    db.pragma('foreign_keys = OFF');
    db.exec(`DROP INDEX runs_waiting_by_session;
      DROP INDEX review_approvals_by_session;
      INSERT INTO run_check_revisions VALUES ('missing', 19)`);
    const before = rawState(db);
    db.close();
    expect(() => openDatabase(file)).toThrow(/foreign key/i);
    const read = trackDatabase(new Database(file, { readonly: true }));
    expect(rawState(read)).toEqual(before);
    expect(read.prepare('SELECT * FROM run_check_revisions').all()).toEqual([
      { run_id: 'missing', config_revision: 19 },
    ]);
  });

  it.each(['missing', 'failed'])(
    'rolls back every step when an intermediate migration is %s',
    (problem) => {
      const file = tempFile();
      const db = legacyDatabase(file);
      const before = rawState(db);
      const steps = {
        2(database: Database.Database): undefined {
          database.exec("CREATE TABLE added(id INTEGER); UPDATE projects SET name='changed'");
        },
        3:
          problem === 'missing'
            ? undefined
            : (database: Database.Database) => {
                expect(database.pragma('user_version', { simple: true })).toBe(2);
                throw new Error('Injected migration error');
              },
        4() {
          throw new Error('Skipped an intermediate step');
        },
      };
      expect(() => initialize(db, 4, steps)).toThrow(
        problem === 'missing' ? /missing.*migration.*3/i : /injected migration error/i,
      );
      db.close();
      expect(rawState(trackDatabase(new Database(file, { readonly: true })))).toEqual(before);
    },
  );
});

describe('SQLite automatic visual captures', () => {
  const tree = 'a'.repeat(40);

  function addRun(db: Database.Database, sessionId: string, runId: string) {
    new SqliteRunStore(db).insertRun({
      sessionId,
      runId,
      snapshot: runSnapshot({ requestId: `request_${runId}` }),
      projection: { ...emptyProjection(runId), status: 'succeeded' },
    });
    db.prepare(`INSERT INTO result_run_targets
      (run_id, session_id, source, lineage_json, project_id, observation_id)
      VALUES (?, ?, 'copy', '{}', 'default', ?)`).run(runId, sessionId, runId);
    db.prepare(`INSERT INTO proof_auto_runs
      (run_id, session_id, project_id, binding_id, copy_generation, run_end_tree, state, created_at, updated_at)
      VALUES (?, ?, 'default', 'binding', 1, ?, 'waiting', 't', 't')`).run(runId, sessionId, tree);
  }

  function addCondition(db: Database.Database, sessionId: string, id: number) {
    db.prepare(`INSERT INTO proof_visual_conditions
      (id, session_id, binding_id, copy_generation, browser_kind, browser_version, recipe_json)
      VALUES (?, ?, 'binding', 1, 'chromium', '132', ?)`).run(
      id,
      sessionId,
      JSON.stringify({ route: `/page/${id}` }),
    );
  }

  function addSnapshot(db: Database.Database, conditionId: number, id: 'base' | 'head') {
    db.prepare(`INSERT INTO proof_visual_snapshots
      (id, condition_id, tree, is_baseline, width, height, png_bytes, png_sha256, captured_at)
      VALUES (?, ?, ?, ?, 800, 600, 128, ?, 't')`).run(
      id,
      conditionId,
      id === 'base' ? 'b'.repeat(40) : tree,
      Number(id === 'base'),
      'f'.repeat(64),
    );
  }

  function addDiff(db: Database.Database, conditionId: number) {
    db.prepare(`INSERT INTO proof_visual_diffs
      (condition_id, base_id, head_id, algorithm_version, dimension_mismatch, changed_pixels, pixel_diff_ratio, created_at)
      VALUES (?, 'base', 'head', 1, 0, 0, 0, 't')`).run(conditionId);
  }

  function addAttempt(
    db: Database.Database,
    sessionId: string,
    runId: string,
    operationId: string,
    manual = false,
  ) {
    db.prepare(`INSERT INTO proof_auto_attempts
      (operation_id, run_id, session_id, binding_id, copy_generation, tree, conditions_hash, is_manual, state, started_at)
      VALUES (?, ?, ?, 'binding', 1, ?, 'same', ?, 'failed', 't')`).run(
      operationId,
      runId,
      sessionId,
      tree,
      Number(manual),
    );
  }

  it('preserves v4 snapshots and upgrades to the same schema as a fresh v12 database', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(V2_ADDITIONS + V3_ADDITIONS + V4_ADDITIONS);
    db.pragma('user_version = 4');
    addCondition(db, await captureSession(db), 1);
    addSnapshot(db, 1, 'head');
    const snapshots = db.prepare('SELECT * FROM proof_visual_snapshots').all();
    db.close();

    const upgraded = openDatabase(file);
    expect(upgraded.pragma('user_version', { simple: true })).toBe(12);
    expect(upgraded.prepare('SELECT * FROM proof_visual_snapshots').all()).toEqual(snapshots);
    expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
    expect(
      upgraded
        .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND strict=1")
        .pluck()
        .all(),
    ).toEqual(
      expect.arrayContaining([
        'proof_run_navigated_routes',
        'proof_route_memory',
        'proof_run_reference_images',
        'proof_visual_snapshot_signals',
        'proof_visual_run_route_sources',
      ]),
    );
  });

  it('preserves previous v7 screen observations without inventing a missing readiness signal', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(
      V2_ADDITIONS + V3_ADDITIONS + V4_ADDITIONS + V5_ADDITIONS + V6_ADDITIONS + V7_ADDITIONS,
    );
    db.pragma('user_version = 7');
    const id = await captureSession(db);
    addCondition(db, id, 1);
    addSnapshot(db, 1, 'base');
    db.exec(
      "INSERT INTO proof_visual_snapshot_signals(snapshot_id,blocked_write_requests) VALUES('base',2)",
    );
    db.close();
    const upgraded = openDatabase(file);
    expect(upgraded.prepare('SELECT * FROM proof_visual_snapshot_signals').get()).toMatchObject({
      snapshot_id: 'base',
      blocked_write_requests: 2,
      ready_missing: 0,
      captured_run_id: null,
    });
    expect(catalog(upgraded)).toEqual(catalog(openDatabase(':memory:')));
  });

  it('does not opt existing approvals into screen sharing or reset spent retries on upgrade', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(
      V2_ADDITIONS +
        V3_ADDITIONS +
        V4_ADDITIONS +
        V5_ADDITIONS +
        V6_ADDITIONS +
        V7_ADDITIONS +
        V8_ADDITIONS,
    );
    db.pragma('user_version = 8');
    addRun(db, await captureSession(db), 'old');
    db.exec(`INSERT INTO project_auto_capture VALUES ('default','binding','root','approved','hash','op','{}',1,'t');
      INSERT INTO proof_screen_retries VALUES ('old','call','t')`);
    db.close();
    const next = openDatabase(file);
    expect(
      next.prepare('SELECT guided_screens, approval_ref FROM project_auto_capture').get(),
    ).toEqual({ guided_screens: null, approval_ref: 'op' });
    expect(next.prepare('SELECT * FROM project_auto_capture_grants').all()).toEqual([
      {
        project_id: 'default',
        binding_id: 'binding',
        original_id: 'root',
        scope_hash: 'hash',
        approval_ref: 'op',
        approved_recipe_json: '{}',
        approved_at: 't',
      },
    ]);
    expect(next.prepare('SELECT * FROM proof_screen_retries').get()).toMatchObject({
      operation_id: 'call',
      guided: 0,
      call_count: 1,
    });
    expect(catalog(next)).toEqual(catalog(openDatabase(':memory:')));
  });

  it('preserves v6 sources and limits screen selection to one paid dispatch per run', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(V2_ADDITIONS + V3_ADDITIONS + V4_ADDITIONS + V5_ADDITIONS + V6_ADDITIONS);
    db.pragma('user_version = 6');
    const id = await captureSession(db);
    addRun(db, id, 'first');
    db.exec(
      "INSERT INTO proof_visual_run_route_sources VALUES('first','checkout','recent_capture')",
    );
    db.close();
    const next = openDatabase(file);
    expect(
      next.prepare('SELECT route_source FROM proof_visual_run_route_sources').pluck().get(),
    ).toBe('recent_capture');
    const dispatch = next.prepare(
      "INSERT INTO proof_screen_retries(run_id,operation_id,dispatched_at) VALUES('first',?,'now')",
    );
    dispatch.run('request1');
    expect(() => dispatch.run('request2')).toThrow(/UNIQUE/);
    next.exec("DELETE FROM runs WHERE id='first'");
    expect(next.prepare('SELECT * FROM proof_screen_retries').get()).toBeUndefined();
    expect(catalog(next)).toEqual(catalog(openDatabase(':memory:')));
  });

  it('preserves existing route sources when enabling recent captured screens on a v5 workspace', async () => {
    const file = tempFile();
    const db = legacyDatabase(file);
    db.exec(V2_ADDITIONS + V3_ADDITIONS + V4_ADDITIONS + V5_ADDITIONS);
    db.pragma('user_version = 5');
    const id = await captureSession(db);
    addRun(db, id, 'first');
    addRun(db, id, 'second');
    db.exec("INSERT INTO proof_visual_run_route_sources VALUES('first','checkout','direct_file')");
    db.close();
    const next = openDatabase(file);
    next.exec(
      "INSERT INTO proof_visual_run_route_sources(run_id,scenario_id,route_source) VALUES('second','checkout','recent_capture')",
    );
    expect(
      next
        .prepare('SELECT route_source FROM proof_visual_run_route_sources ORDER BY run_id')
        .pluck()
        .all(),
    ).toEqual(['direct_file', 'recent_capture']);
    expect(catalog(next)).toEqual(catalog(openDatabase(':memory:')));
  });

  it('remembers the latest route per project and cwd until the project is deleted', async () => {
    const db = openDatabase(':memory:');
    const other = await repository(db).createProject({ name: 'Other' });
    if (!other.ok) throw new Error(other.message);
    const save = db.prepare(`INSERT INTO proof_route_memory (project_id, cwd, route, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(project_id, cwd) DO UPDATE SET
        route = excluded.route, updated_at = excluded.updated_at`);
    save.run('default', 'web', '/', 't1');
    save.run('default', 'admin', '/login', 't1');
    save.run(other.project.projectId, 'web', '/other', 't1');
    save.run('default', 'web', '/checkout', 't2');
    expect(() => save.run('default', 'web', 'relative', 't3')).toThrow(/CHECK constraint failed/);
    expect(
      db
        .prepare(`SELECT cwd, route, updated_at FROM proof_route_memory
        WHERE project_id='default' ORDER BY cwd`)
        .all(),
    ).toEqual([
      { cwd: 'admin', route: '/login', updated_at: 't1' },
      { cwd: 'web', route: '/checkout', updated_at: 't2' },
    ]);
    db.exec("DELETE FROM projects WHERE id='default'");
    expect(db.prepare('SELECT route FROM proof_route_memory').pluck().all()).toEqual(['/other']);
  });

  it('removes navigation, reference images and route sources with their run or session', async () => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    const navigate = db.prepare(`INSERT INTO proof_run_navigated_routes
      (run_id, session_id, route, recorded_at) VALUES (?, ?, ?, 't')`);
    const hint = db.prepare(`INSERT INTO proof_run_preview_methods
      (run_id, session_id, method_json, recorded_at) VALUES (?, ?, '{"screen":{"route":"/checkout"}}', 't')`);
    const reference = db.prepare(`INSERT INTO proof_run_reference_images
      (run_id, session_id, evidence_id, route, recorded_at) VALUES (?, ?, 'image', ?, 't')`);
    const source = db.prepare(`INSERT INTO proof_visual_run_route_sources
      (run_id, scenario_id, route_source) VALUES (?, ?, ?)`);
    for (const runId of ['first', 'next']) {
      addRun(db, sessionId, runId);
      navigate.run(runId, sessionId, '/checkout');
      hint.run(runId, sessionId);
      reference.run(runId, sessionId, runId === 'first' ? null : '/checkout');
      source.run(runId, 'checkout', runId === 'first' ? 'agent_navigation' : 'saved_method');
    }
    expect(() => navigate.run('next', sessionId, 'relative')).toThrow(/CHECK constraint failed/);
    expect(() => reference.run('next', sessionId, '/checkout')).toThrow(/UNIQUE constraint failed/);
    expect(() => source.run('next', 'home', 'unknown')).toThrow(/CHECK constraint failed/);
    const tables = [
      'proof_run_navigated_routes',
      'proof_run_preview_methods',
      'proof_run_reference_images',
      'proof_visual_run_route_sources',
    ];
    db.exec("DELETE FROM runs WHERE id='first'");
    for (const table of tables)
      expect(db.prepare(`SELECT run_id FROM ${table}`).pluck().all(), table).toEqual(['next']);
    db.prepare('DELETE FROM work_sessions WHERE id=?').run(sessionId);
    for (const table of tables)
      expect(db.prepare(`SELECT 1 FROM ${table}`).get(), table).toBeUndefined();
  });

  it('keeps a nonnegative blocked request count until its snapshot is deleted', async () => {
    const db = openDatabase(':memory:');
    addCondition(db, await captureSession(db), 1);
    addSnapshot(db, 1, 'head');
    db.exec("INSERT INTO proof_visual_snapshot_signals (snapshot_id) VALUES ('head')");
    const count = db
      .prepare('SELECT blocked_external_requests FROM proof_visual_snapshot_signals')
      .pluck();
    expect(count.get()).toBe(0);
    const update = db.prepare(
      'UPDATE proof_visual_snapshot_signals SET blocked_external_requests=?',
    );
    update.run(3);
    expect(() => update.run(-1)).toThrow(/CHECK constraint failed/);
    expect(count.get()).toBe(3);
    db.exec("DELETE FROM proof_visual_snapshots WHERE id='head'");
    expect(count.get()).toBeUndefined();
  });

  it('rejects a diff when either snapshot belongs to a different condition', async () => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    addCondition(db, sessionId, 1);
    addCondition(db, sessionId, 2);
    addSnapshot(db, 1, 'base');
    addSnapshot(db, 2, 'head');
    expect(() => addDiff(db, 1)).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => addDiff(db, 2)).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('allows only one running capture per session until the active run finishes', async () => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    addRun(db, sessionId, 'first');
    addRun(db, sessionId, 'next');
    addRun(db, await captureSession(db), 'other');
    const start = db.prepare("UPDATE proof_auto_runs SET state='running' WHERE run_id=?");
    start.run('first');
    start.run('other');
    expect(() => start.run('next')).toThrow(/UNIQUE constraint failed: proof_auto_runs.session_id/);
    db.exec("UPDATE proof_auto_runs SET state='completed' WHERE run_id='first'");
    expect(start.run('next').changes).toBe(1);
  });

  it('suppresses a repeated automatic attempt only for the failed run and permits manual retries', async () => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    addRun(db, sessionId, 'first');
    addRun(db, sessionId, 'next');
    addAttempt(db, sessionId, 'first', 'auto');
    expect(() => addAttempt(db, sessionId, 'first', 'duplicate')).toThrow(
      /UNIQUE constraint failed: proof_auto_attempts.run_id/,
    );
    db.exec("UPDATE proof_auto_runs SET route_override='/checkout' WHERE run_id='first'");
    addAttempt(db, sessionId, 'first', 'manual', true);
    addAttempt(db, sessionId, 'next', 'retry');
    expect(
      db
        .prepare('SELECT operation_id FROM proof_auto_attempts ORDER BY operation_id')
        .pluck()
        .all(),
    ).toEqual(['auto', 'manual', 'retry']);
  });

  it.each([
    ['proof_run_navigated_routes', 'route', '/checkout'],
    ['proof_run_reference_images', 'evidence_id', 'image'],
  ])('invalidates session deletion after an insert into %s', async (table, column, value) => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    addRun(db, sessionId, 'run');
    const before = previewSessionDeletion(db, sessionId);
    db.prepare(`INSERT INTO ${table} (run_id, session_id, ${column}, recorded_at)
      VALUES ('run', ?, ?, 't')`).run(sessionId, value);
    const after = previewSessionDeletion(db, sessionId);
    if (!before || !after) throw new Error('Missing session deletion preview');

    expect.soft(after.revision).not.toBe(before.revision);
    expect(deleteSessionRecords(db, sessionId, before.revision, tempFile('copies'))).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(db.prepare(`SELECT run_id FROM ${table}`).pluck().all()).toEqual(['run']);
  });

  it('invalidates deletion after a new snapshot and cascades only session-owned captures', async () => {
    const db = openDatabase(':memory:');
    const sessionId = await captureSession(db);
    const copiesRoot = tempFile('copies');
    const revision = () => {
      const preview = previewSessionDeletion(db, sessionId);
      if (!preview) throw new Error('Missing session deletion preview');
      return preview.revision;
    };
    db.exec(`INSERT INTO project_auto_capture
      (project_id, binding_id, original_id, state, scope_hash, approval_ref, approved_recipe_json, revision, updated_at)
      VALUES ('default', 'binding', 'original', 'approved', 'scope', 'approval', '{}', 1, 't')`);
    db.prepare("INSERT INTO proof_session_capture_clock VALUES (?, 't', 'UTC', 'en-US', 't')").run(
      sessionId,
    );
    addRun(db, sessionId, 'run');
    addAttempt(db, sessionId, 'run', 'auto');
    addCondition(db, sessionId, 1);
    addSnapshot(db, 1, 'base');
    const before = revision();
    addSnapshot(db, 1, 'head');
    expect(revision()).not.toBe(before);
    expect(deleteSessionRecords(db, sessionId, before, copiesRoot)).toEqual({
      ok: false,
      error: 'conflict',
    });

    addDiff(db, 1);
    db.exec(`INSERT INTO proof_visual_run_variants
      (run_id, scenario_id, scenario_revision, ordinal, viewport_label, head_id)
      VALUES ('run', 'checkout', 1, 0, 'desktop', 'head')`);
    expect(deleteSessionRecords(db, sessionId, revision(), copiesRoot)).toEqual({ ok: true });
    for (const table of sessionCaptureTables)
      expect(db.prepare(`SELECT 1 FROM ${table}`).get(), table).toBeUndefined();
    expect(db.prepare('SELECT state FROM project_auto_capture').pluck().all()).toEqual([
      'approved',
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.exec("DELETE FROM projects WHERE id='default'");
    expect(db.prepare('SELECT 1 FROM project_auto_capture').get()).toBeUndefined();
  });
});

describe('SQLite database', () => {
  it('refuses an unrelated SQLite file without changing its data or journal mode', () => {
    const path = tempFile('foreign.db');
    const unrelated = trackDatabase(new Database(path));
    unrelated.exec(
      'CREATE TABLE unrelated(id INTEGER PRIMARY KEY); INSERT INTO unrelated VALUES (42)',
    );
    const initial = unrelated.pragma('journal_mode', { simple: true });
    unrelated.close();
    expect(() => openDatabase(path)).toThrow(/unsupported|another/i);
    const check = trackDatabase(new Database(path, { readonly: true }));
    expect(check.pragma('journal_mode', { simple: true })).toBe(initial);
    expect(check.prepare('SELECT id FROM unrelated').all()).toEqual([{ id: 42 }]);
    expect(check.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([
      { name: 'unrelated' },
    ]);
  });
  it('replays the original session creation after restart without rewriting the session or reviving a deletion', async () => {
    const file = tempFile();
    const first = openDatabase(file);
    const repo = repository(first);
    const input = {
      operationId: 'initial_send',
      projectId: 'default',
      title: 'Conversation',
      autoTitle: true,
    };
    const made = await repo.createSession(input);
    if (!made.ok) throw new Error(made.message);
    const { sessionId, revision } = made.session;
    const changed = await repo.updateSession(sessionId, {
      expectedRevision: revision,
      title: 'Updated',
    });
    expect(changed.ok).toBe(true);
    first.close();
    const db = openDatabase(file);
    const reopened = repository(db);
    expect(await reopened.createSession(input)).toEqual(changed);
    expect(await reopened.createSession({ ...input, title: 'Another' })).toMatchObject({
      ok: false,
      error: 'revision_conflict',
    });
    expect(await reopened.listSessions('default')).toHaveLength(1);
    db.prepare('DELETE FROM work_sessions WHERE id=?').run(sessionId);
    expect(await reopened.createSession(input)).toMatchObject({ ok: false, error: 'not_found' });
    expect(await reopened.listSessions('default')).toHaveLength(0);
  });
  it('does not overwrite a project when its generated ID is already taken', async () => {
    const db = openDatabase(':memory:');
    const repo = new SqliteCorralRepository(db, {
      clock: new FakeClock(),
      newProjectId: () => 'project_same',
    });
    const first = await repo.createProject({ name: 'First' });
    expect(first.ok).toBe(true);
    expect((await repo.createProject({ name: 'Second' })).ok).toBe(false);
    expect((await repo.listProjects()).find((row) => row.projectId === 'project_same')?.name).toBe(
      'First',
    );
  });

  it('keeps sessions with identical UUID prefixes separate and refuses an exact collision', async () => {
    const db = openDatabase(':memory:');
    const repo = repository(db);
    const id = '00abc123-0000-4000-8000-111111111111';
    const uuid = vi.spyOn(globalThis.crypto, 'randomUUID');
    try {
      uuid.mockReturnValueOnce(id);
      const first = await repo.createSession({ projectId: 'default', title: 'First' });
      if (!first.ok) throw new Error(first.message);
      const saved = await repo.addSessionEntry(first.session.sessionId, {
        intent: 'queue',
        state: 'queued',
        text: 'Keep me',
      });
      if (!saved.ok) throw new Error(saved.message);
      uuid.mockReturnValueOnce('00abc123-2222-4000-8000-222222222222');
      const second = await repo.createSession({ projectId: 'default', title: 'Second' });
      if (!second.ok) throw new Error(second.message);
      expect(second.session.sessionId).not.toBe(first.session.sessionId);
      uuid.mockReturnValueOnce(id);
      expect((await repo.createSession({ projectId: 'default', title: 'Collision' })).ok).toBe(
        false,
      );
      expect(await repo.getSession(first.session.sessionId)).toEqual(saved.session);
    } finally {
      uuid.mockRestore();
    }
  });

  it('keeps pending automatic titles across restart', async () => {
    const file = tempFile();
    const original = openDatabase(file);
    const repo = repository(original);
    const created = await repo.createSession({
      projectId: 'default',
      title: 'New session',
      autoTitle: true,
    });
    if (!created.ok) throw new Error(created.message);
    original.close();
    const reopened = repository(openDatabase(file));
    expect((await reopened.getSession(created.session.sessionId))?.autoTitle).toBe(true);
    const named = await reopened.addSessionEntry(created.session.sessionId, {
      intent: 'next',
      text: 'A title after restart',
      state: 'started',
    });
    expect(named.ok && named.session.title).toBe('A title after restart');
  });

  it('initializes a new file with durable settings', () => {
    const db = openDatabase(tempFile());
    expect(db.pragma('application_id', { simple: true })).toBe(0x43524c50);
    expect(db.pragma('user_version', { simple: true })).toBe(12);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    db.close();
  });

  it('reopens a saved conversation goal with its round history', async () => {
    const file = tempFile();
    const db = openDatabase(file);
    const created = await repository(db).createSession({ projectId: 'default', title: 'Goal' });
    if (!created.ok) throw new Error(created.error);
    const record = JSON.stringify({
      head: { phase: 'stopped', roundNo: 1 },
      events: [{ type: 'goal.round_finished', payload: { verdict: 'met' } }],
    });
    db.prepare('INSERT INTO conversation_goals(session_id,goal_id,record) VALUES(?,?,?)').run(
      created.session.sessionId,
      'goal',
      record,
    );
    db.close();
    const reopened = openDatabase(file);
    expect(
      reopened
        .prepare('SELECT record FROM conversation_goals WHERE session_id=?')
        .pluck()
        .get(created.session.sessionId),
    ).toBe(record);
  });

  it('keeps a saved pin and project removal receipt through restart', async () => {
    const path = tempFile(),
      db = openDatabase(path);
    const project = await repository(db).createProject({ name: 'pinned project' });
    if (!project.ok) throw new Error();
    db.prepare('UPDATE projects SET pinned_at=?,deleted_at=? WHERE id=?').run(
      'pin',
      'remove',
      project.project.projectId,
    );
    db.prepare('INSERT INTO project_lifecycle_events VALUES (?,?,?,?,?)').run(
      'remove',
      project.project.projectId,
      '{}',
      '{"type":"project.deleted"}',
      'at',
    );
    db.close();
    const reopened = openDatabase(path);
    expect(
      reopened
        .prepare('SELECT pinned_at,deleted_at FROM projects WHERE id=?')
        .get(project.project.projectId),
    ).toEqual({ pinned_at: 'pin', deleted_at: 'remove' });
    expect(reopened.prepare('SELECT event FROM project_lifecycle_events').pluck().all()).toEqual([
      '{"type":"project.deleted"}',
    ]);
  });

  it.each(['application_id = 123', 'user_version = 0', 'user_version = 13', 'user_version = 999'])(
    'refuses %s for writing and read-only history without changes',
    (pragma) => {
      const file = tempFile();
      const db = legacyDatabase(file);
      db.pragma(pragma);
      const before = rawState(db);
      db.close();
      expect(() => openDatabase(file)).toThrow(/unsupported/i);
      expect(() => openReadOnlyDatabase(file)).toThrow(/unsupported/i);
      expect(rawState(trackDatabase(new Database(file, { readonly: true })))).toEqual(before);
    },
  );

  it('rejects edits to committed events and artifact bodies at the database level', () => {
    const db = openDatabase(':memory:');
    const store = new SqliteRunStore(db);
    describeOnce(store);
    expect(() => db.prepare("UPDATE run_events SET type = 'x'").run()).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM run_events').run()).toThrow(/immutable/);
    expect(() => db.prepare("UPDATE artifact_texts SET text_body = 'x'").run()).toThrow(
      /immutable/,
    );
  });
});

/** Commits one small run through a real coordinator. */
function describeOnce(store: SqliteRunStore) {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    store,
  });
  coordinator.startRun(runRequest({ commandId: 'cmd_once' }));
}

describe('SQLite session titles', () => {
  it('lists the titles to pin without reading any conversation entries', async () => {
    const db = openDatabase(':memory:');
    const repo = repository(db);
    const first = await repo.createSession({ projectId: 'default', title: 'First' });
    const second = await repo.createSession({ projectId: 'default', title: 'Second' });
    if (!first.ok || !second.ok) throw new Error('create failed');
    await repo.updateSession(second.session.sessionId, { pinned: true, expectedRevision: 1 });
    db.prepare("UPDATE work_sessions SET entries_json = '{'").run();
    await expect(repo.listSessions('default')).rejects.toThrow(/cannot be read/);
    expect(await repo.listSessionTitles('default')).toEqual([
      { sessionId: second.session.sessionId, title: 'Second', archivedAt: null, meeting: false },
      { sessionId: first.session.sessionId, title: 'First', archivedAt: null, meeting: false },
    ]);
  });
});

describe('Coordinator over a SQLite file', () => {
  it.each(['forced', 'unconfirmed'] as const)(
    'records cancellation evidence for %s worker termination',
    async (terminationMode) => {
      const store = new SqliteRunStore(openDatabase(tempFile()));
      const ready = new Gate();
      const exit = new Gate();
      const coordinator = new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async () => {
            ready.open();
            await exit.wait();
            return { outcome: 'cancelled', terminationMode };
          },
        }),
      });
      const { runId } = coordinator.startRun(runRequest());
      if (!runId) throw new Error('run failed to start');
      await ready.wait();
      const receipt = coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'stop',
        runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'stop' },
      });
      expect(receipt.status).toBe('accepted');
      exit.open();
      const final = await waitForProjection(new InProcessTransport(coordinator), runId, settled);
      const events = store.readEvents(runId, 0);
      const stopped = events.find((e) => e.type === 'execution.settled');
      expect(stopped?.payload.terminationMode).toBe(terminationMode);
      const confirmation = events.find((e) => e.type === 'cancel.confirmed');
      if (terminationMode === 'forced') {
        expect(final.status).toBe('cancelled');
        expect(confirmation?.payload).toMatchObject({
          forced: true,
          settlementRefs: [stopped?.eventId],
        });
      } else {
        expect(final.status).toBe('failed');
        expect(confirmation).toBeUndefined();
      }
    },
  );

  it('a new process marks the run interrupted and calls no agent', async () => {
    const file = tempFile();
    const gate = new Gate();
    const dbA = openDatabase(file);
    const first = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('a'),
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
      store: new SqliteRunStore(dbA),
      sessionId: 'backend_a',
    });
    const transportA = new InProcessTransport(first);
    const { runId } = await transportA.startRun(runRequest());
    await waitForProjection(transportA, runId ?? '', (p) =>
      Object.values(p.effects).some((e) => e.kind === 'model_request'),
    );
    const modelIntent =
      "SELECT status, outcome FROM effect_intents WHERE run_id=? AND kind='model_request'";
    expect(dbA.prepare(modelIntent).all(runId)).toEqual([{ status: 'admitted', outcome: null }]);
    // The process dies: its connection is gone; the late reply cannot record anything.
    dbA.close();
    gate.open();
    for (let i = 0; i < 100; i++) await Promise.resolve();

    let starts = 0;
    const dbB = openDatabase(file);
    const second = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('b'),
      agents: {
        start: async (...args) => {
          starts += 1;
          return new ScriptedAgentAdapter({ turns: 1 }).start(...args);
        },
      },
      store: new SqliteRunStore(dbB),
      sessionId: 'backend_b',
    });
    const projection = second.getSnapshot(runId ?? '').projection;
    expect(projection.status).toBe('interrupted');
    expect(projection.interruptedBy).toBe('backend_b');
    expect(dbB.prepare(modelIntent).all(runId)).toEqual([
      { status: 'settled', outcome: 'unknown' },
    ]);
    expect(starts).toBe(0);
    expect(first.admitting).toBe(false);
  });

  it('reads a finished run from a new process without any agent', async () => {
    const file = tempFile();
    const dbA = openDatabase(file);
    const transportA = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory('a'),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: new SqliteRunStore(dbA),
      }),
    );
    const { runId } = await transportA.startRun(runRequest());
    await waitForProjection(transportA, runId ?? '', settled);
    const { projection: done } = await transportA.getSnapshot(runId ?? '');
    expect(
      dbA
        .prepare(
          'SELECT effect_id AS id, kind, status, outcome FROM effect_intents WHERE run_id=? ORDER BY effect_id',
        )
        .all(runId),
    ).toEqual(
      Object.values(done.effects)
        .map(({ effectId: id, kind, status, outcome }) => ({ id, kind, status, outcome }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    dbA.close();

    const reader = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('b'),
      agents: {
        start: () => Promise.reject(new Error('no agent may run while reading')),
      },
      store: new SqliteRunStore(openDatabase(file)),
    });
    expect(reader.getSnapshot(runId ?? '').projection).toEqual(done);
    const output = done.output?.artifactVersionIds[0] ?? '';
    expect(reader.getArtifactText(runId ?? '', output)).toContain('Assistant (main) turn 1');
    expect(reader.listRuns().map((r) => [r.runId, r.status])).toEqual([[runId, 'succeeded']]);
  });
});

describe('read-only history', () => {
  it('opens records without modifying a running run', () => {
    const file = tempFile();
    const writable = openDatabase(file);
    describeOnce(new SqliteRunStore(writable));
    const before = writable.prepare('SELECT status, last_seq FROM runs').all();
    const reader = trackDatabase(openReadOnlyDatabase(file));
    expect(new SqliteRunStore(reader).listRuns()).toHaveLength(1);
    expect(() => reader.prepare("UPDATE runs SET status = 'interrupted'").run()).toThrow();
    expect(writable.prepare('SELECT status, last_seq FROM runs').all()).toEqual(before);
    reader.close();
    writable.close();
  });
});

describe('projects in SQLite', () => {
  it('persists a request with its project and verification choices across rounds', async () => {
    const file = tempFile();
    const db = openDatabase(file);
    const repo = repository(db);
    const store = new SqliteRunStore(db);
    const project = await repo.createProject({ name: 'Team workspace' });
    if (!project.ok) throw new Error(project.message);
    const { projectId } = project.project;
    const session = await repo.createSession({ projectId, title: 'Revisit' });
    if (!session.ok) throw new Error(session.message);
    const { sessionId } = session.session;
    const { commandId, options, input } = runRequest();
    const request = WorkRequest.parse({
      requestId: 'request_one',
      sessionId,
      commandId,
      input,
      options: { ...options, checkIds: ['login'] },
      revision: 1,
      round: 1,
      runIds: ['run_a'],
      currentRunId: 'run_a',
      phase: 'working',
      paused: false,
      maxContinuations: 1,
      remainingContinuations: 1,
    });
    const insert = (record: WorkRequest) => {
      const { currentRunId: runId, requestId, round } = record;
      store.putWorkRequest(record);
      store.insertRun({
        runId,
        sessionId,
        projection: emptyProjection(runId),
        snapshot: runSnapshot({ requestId, round }),
      });
    };
    store.transaction(() => insert(request));
    const next = WorkRequest.parse({
      ...request,
      revision: 2,
      round: 2,
      remainingContinuations: 0,
      currentRunId: 'run_b',
      runIds: ['run_a', 'run_b'],
    });
    expect(() =>
      store.transaction(() => {
        insert(next);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(store.getWorkRequest(request.requestId)).toEqual(request);
    expect(store.getRun('run_b')).toBeNull();
    store.transaction(() => insert(next));
    db.close();
    const reopened = new SqliteRunStore(openDatabase(file));
    expect(reopened.listWorkRequests()).toEqual([next]);
    expect(reopened.getWorkRequest(request.requestId)?.options.checkIds).toEqual(['login']);
    const summaries = reopened.listRuns();
    expect(
      summaries.map(({ projectId, sessionId, round, requestId, runId }) => ({
        projectId,
        sessionId,
        round,
        requestId,
        runId,
      })),
    ).toEqual([
      {
        projectId,
        sessionId,
        requestId: request.requestId,
        round: 2,
        runId: 'run_b',
      },
      {
        projectId,
        sessionId,
        requestId: request.requestId,
        round: 1,
        runId: 'run_a',
      },
    ]);
  });

  it('puts runs without sessions in the default project', async () => {
    const db = openDatabase(':memory:');
    const transport = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: new SqliteRunStore(db),
      }),
    );
    const { runId } = await transport.startRun(runRequest({ commandId: 'cmd_inline' }));
    await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    expect(new SqliteRunStore(db).listRuns()[0]?.projectId).toBe('default');
  });
});

it('preserves the private incomplete prefix across a process restart without creating a result', async () => {
  const file = tempFile();
  const dbA = openDatabase(file);
  let host!: import('@corral/contracts').AgentHost;
  const writer = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory('prefix-a'),
    store: new SqliteRunStore(dbA),
    agents: {
      async start(_input, bound) {
        host = bound;
        return { cancel: async () => {}, waitForSettlement: () => new Promise(() => {}) };
      },
    },
  });
  const { runId } = writer.startRun(runRequest({ commandId: 'prefix-start' }));
  if (!runId) throw new Error('missing run');
  for (let i = 0; i < 100; i++) await Promise.resolve();
  const permit = await host.prepareModelRequest();
  host.streamText({
    modelCallId: permit.modelCallId,
    chunkIndex: 0,
    text: '**Saved before restart**',
  });
  dbA.close();
  const reader = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory('prefix-b'),
    store: new SqliteRunStore(openDatabase(file)),
    agents: {
      start: async () => {
        throw new Error('no replayed agent');
      },
    },
  });
  const snapshot = reader.getSnapshot(runId);
  expect(snapshot.projection.status).toBe('interrupted');
  expect(snapshot.partialOutputs?.[permit.modelCallId]).toEqual({
    text: '**Saved before restart**',
    next: 1,
    truncated: false,
  });
  expect(snapshot.projection.output).toBeNull();
  expect(snapshot.projection.modelCalls[permit.modelCallId]?.responseRef).toBeNull();
  expect(Object.values(snapshot.projection.artifacts)).toHaveLength(0);
});
