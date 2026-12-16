import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationReport } from '@corral/contracts';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { MIGRATIONS, migrate, openDatabase, recordSessionTriageActivity } from '../src/index.ts';

it('upgrades legacy copy ownership without losing uncertain reservations or its rollback backup', () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-workbench-migration-'));
  const file = join(directory, 'workspace.db');
  const backup = join(directory, 'before-upgrade.db');
  const legacy = new Database(file);
  let upgraded: Database.Database | undefined;
  let restored: Database.Database | undefined;
  try {
    for (const migration of MIGRATIONS.slice(0, 28)) {
      legacy.exec(migration.sql);
      migration.data?.(legacy);
    }
    legacy.pragma('user_version = 28');
    legacy.exec(`
      INSERT INTO work_sessions
        (id, project_id, corral_id, title, objective, pinned, revision, created_at, updated_at, entries_json)
        VALUES ('session_one', 'default', NULL, 'Example', '', 0, 1, 'x', 'x', '[]');
      INSERT INTO workspace_bindings
        (id, project_id, root_path, is_git, trusted, verify_json, created_at, updated_at)
        VALUES ('binding_one', 'default', '/example/original', 1, 1, '[]', 'x', 'x');
      INSERT INTO session_worktrees
        (session_id, binding_id, worktree_path, base_commit, base_tree, created_at)
        VALUES ('session_one', 'binding_one', '/example/copy', 'commit', 'base', 'x');
      INSERT INTO run_access (run_id, session_id, worktree_key, writer, state, tree) VALUES
        ('run_active', 'session_one', '/example/copy', 1, 'active', 'active_tree'),
        ('run_reader', 'session_one', '/example/copy', 0, 'active', 'reader_tree'),
        ('run_released', 'session_one', '/example/copy', 1, 'released', 'finished_tree'),
        ('run_uncertain', 'session_gone', '/example/gone', 1, 'uncertain', 'uncertain_tree');
    `);
    const before = legacy.prepare('SELECT * FROM run_access ORDER BY run_id').all();
    legacy.close();
    copyFileSync(file, backup);

    const db = openDatabase(file);
    upgraded = db;
    expect(upgraded.prepare('SELECT copy_generation FROM session_worktrees').get()).toEqual({
      copy_generation: 1,
    });
    expect(
      upgraded
        .prepare(`SELECT owner_id AS run_id, session_id, worktree_key, writer, state, tree
          FROM workspace_access WHERE owner_kind='run' ORDER BY owner_id`)
        .all(),
    ).toEqual(before);
    expect(upgraded.prepare('SELECT DISTINCT copy_generation FROM workspace_access').all()).toEqual(
      [{ copy_generation: 1 }],
    );
    expect(upgraded.prepare('SELECT COUNT(*) AS count FROM workbench_operations').get()).toEqual({
      count: 0,
    });

    restored = new Database(backup, { readonly: true });
    expect(restored.pragma('user_version', { simple: true })).toBe(28);
    expect(restored.prepare('SELECT * FROM run_access ORDER BY run_id').all()).toEqual(before);
    expect(
      restored.prepare("SELECT name FROM sqlite_master WHERE name='workspace_access'").get(),
    ).toBeUndefined();
  } finally {
    if (legacy.open) legacy.close();
    upgraded?.close();
    restored?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('preserves existing triage and worktree search data when adding durable provenance', () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-triage-migration-'));
  const path = join(directory, 'workspace.db');
  let db = new Database(path);
  try {
    const beforeProvenance = MIGRATIONS.findIndex(
      (migration) => migration.name === '0064_session_triage_provenance',
    );
    expect(beforeProvenance).toBeGreaterThan(0);
    for (const migration of MIGRATIONS.slice(0, beforeProvenance)) {
      db.exec(migration.sql);
      migration.data?.(db);
    }
    db.pragma(`user_version = ${beforeProvenance}`);
    const date = '2026-11-25T00:00:00.000Z';
    const triage = JSON.stringify({ settled: true, reason: 'manual', settledAt: date });
    db.prepare(`INSERT INTO work_sessions
      (id, project_id, title, objective, pinned, revision, created_at, updated_at,
        entries_json, triage_json, triage_watermark, triage_evidence_at)
      VALUES ('session', 'default', 'Legacy', '', 0, 1, ?, ?, '[]', ?, ?, ?)`).run(
      date,
      date,
      triage,
      date,
      date,
    );
    db.exec(`INSERT INTO workspace_bindings
        (id, project_id, root_path, is_git, trusted, verify_json, created_at, updated_at)
        VALUES ('binding', 'default', '/example/root', 1, 1, '[]', 'x', 'x');
      INSERT INTO session_worktrees
        (session_id, binding_id, worktree_path, base_commit, base_tree, created_at, copy_generation, last_observed_branch)
        VALUES ('session', 'binding', '/example/copy', 'commit', 'base', 'x', 2, 'branch-from-terminal');
      INSERT INTO session_triage_observations (session_id, kind, source, observed_at)
        VALUES ('session', 'parent_merged', 'previous-parent', '2026-11-25T00:00:00.000Z');`);
    db.close();
    db = openDatabase(path);
    expect(
      db
        .prepare(
          'SELECT triage_json,triage_watermark,triage_evidence_at,triage_activity_watermark FROM work_sessions',
        )
        .get(),
    ).toEqual({
      triage_json: triage,
      triage_watermark: date,
      triage_evidence_at: date,
      triage_activity_watermark: 0,
    });
    expect(
      db.prepare('SELECT last_observed_branch,created_branch FROM session_worktrees').get(),
    ).toEqual({
      last_observed_branch: 'branch-from-terminal',
      created_branch: null,
    });
    expect(db.prepare('SELECT copy_generation FROM session_triage_observations').get()).toEqual({
      copy_generation: null,
    });
    recordSessionTriageActivity(db, 'session', 'failure', date);
    db.close();
    db = openDatabase(path);
    recordSessionTriageActivity(db, 'session', 'failure', date);
    expect(
      db.prepare('SELECT sequence,recorded_at,reason FROM session_triage_activity').get(),
    ).toEqual({
      sequence: 2,
      recorded_at: date,
      reason: 'failure',
    });
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('worktree cleanup receipts survive reapplying their storage step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-cleanup-storage-'));
  const path = join(dir, 'workspace.db');
  try {
    const db = openDatabase(path);
    try {
      const index = MIGRATIONS.findIndex((m) => m.name.endsWith('_worktree_cleanup'));
      expect(index).toBeGreaterThan(0);
      for (const outcome of ['kept', 'removed']) {
        db.prepare(
          'INSERT INTO worktree_cleanup_receipts(command_id, project_id, session_id, copy_generation, receipt_json) VALUES(?,?,?,?,?)',
        ).run(outcome, 'default', 'session', 1, JSON.stringify({ outcome }));
      }
      db.pragma('user_version = ' + index);
    } finally {
      db.close();
    }
    const reopened = openDatabase(path);
    try {
      expect(
        reopened
          .prepare('SELECT command_id FROM worktree_cleanup_receipts ORDER BY command_id')
          .all(),
      ).toEqual([{ command_id: 'kept' }, { command_id: 'removed' }]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('drops the output expiry from stored check reports, whose output is kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-check-expiry-'));
  const path = join(dir, 'workspace.db');
  const at = '2026-11-01T00:00:00.000Z';
  const report = {
    verificationId: 'verification_old',
    owner: { kind: 'manual', sessionId: 'session' },
    sessionId: 'session',
    commandId: 'unit',
    configRevision: 1,
    fingerprint: 'f'.repeat(64),
    tree: 'a'.repeat(40),
    state: 'completed',
    verdict: 'pass',
    exitCode: 0,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    targetUnchanged: null,
    durationMs: 10,
    startedAt: at,
    endedAt: at,
    retainUntil: '2026-11-08T00:00:00.000Z',
    output: { text: 'KEPT OUTPUT', bytes: 11, hash: '0'.repeat(64), truncated: false },
  };
  try {
    const db = openDatabase(path);
    try {
      const index = MIGRATIONS.findIndex((m) => m.name.endsWith('_check_output_kept'));
      expect(index).toBeGreaterThan(0);
      db.prepare(
        `INSERT INTO verifications (id,session_id,command_id,command_json,tree,exit_code,signal,
           timed_out,duration_ms,output_tail,state,started_at,ended_at,report_json)
         VALUES (?,'session','unit','{}',?,0,NULL,0,10,'KEPT OUTPUT','passed',?,?,?)`,
      ).run(report.verificationId, report.tree, at, at, JSON.stringify(report));
      db.pragma(`user_version = ${index}`);
    } finally {
      db.close();
    }
    const reopened = openDatabase(path);
    try {
      const stored = reopened
        .prepare('SELECT report_json FROM verifications WHERE id=?')
        .pluck()
        .get(report.verificationId) as string;
      const { retainUntil: _dropped, ...kept } = report;
      expect(VerificationReport.parse(JSON.parse(stored))).toEqual(kept);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('preserves the stored guide across upgrade and keeps independent languages and ranges', () => {
  const db = new Database(':memory:');
  try {
    const prior = MIGRATIONS.findIndex((step) => step.name === '0102_acp_meeting_sessions') + 1;
    for (const step of MIGRATIONS.slice(0, prior)) {
      db.exec(step.sql);
      step.data?.(db);
    }
    db.pragma(`user_version = ${prior}`);
    db.exec(`
      INSERT INTO work_sessions
        (id, project_id, corral_id, title, objective, pinned, revision, created_at, updated_at, entries_json)
        VALUES ('session_one', 'default', NULL, 'Example', '', 0, 1, 'x', 'x', '[]');
      INSERT INTO proof_review_guides(session_id, guide_json)
        VALUES ('session_one', '{"guideId":"old"}');
    `);
    migrate(db);
    const save = db.prepare(
      "INSERT INTO proof_review_guides(session_id, scope_kind, locale, guide_json) VALUES ('session_one',?,?,?)",
    );
    save.run('session', 'ko', '{"guideId":"ko"}');
    save.run('since_read', 'en', '{"guideId":"delta"}');
    expect(
      db
        .prepare(
          "SELECT guide_json FROM proof_review_guides WHERE session_id='session_one' AND scope_kind='session' AND locale='en'",
        )
        .pluck()
        .get(),
    ).toBe('{"guideId":"old"}');
    db.exec("DELETE FROM work_sessions WHERE id='session_one'");
    expect(db.prepare('SELECT count(*) FROM proof_review_guides').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});
