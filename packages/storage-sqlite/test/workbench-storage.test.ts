import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationReport } from '@corral/contracts';
import { expect, it } from 'vitest';
import { openDatabase, recordSessionTriageActivity } from '../src/index.ts';

it('preserves existing triage and worktree search data across restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-triage-storage-'));
  const path = join(directory, 'workspace.db');
  let db = openDatabase(path);
  try {
    const date = '2026-11-25T00:00:00.000Z';
    const triage = JSON.stringify({ settled: true, reason: 'manual', settledAt: date });
    db.prepare(`INSERT INTO work_sessions
      (id, project_id, title, objective, pinned, revision, created_at, updated_at,
        entries_json, triage_json, triage_watermark, triage_evidence_at)
      VALUES ('session', 'default', 'Title', '', 0, 1, ?, ?, '[]', ?, ?, ?)`).run(
      date,
      date,
      triage,
      date,
      date,
    );
    db.exec(`INSERT INTO workspace_bindings
        (id, project_id, root_path, is_git, verify_json, created_at, updated_at)
        VALUES ('binding', 'default', '/example/root', 1, '[]', 'x', 'x');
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

it('worktree cleanup receipts survive restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-cleanup-storage-'));
  const path = join(dir, 'workspace.db');
  try {
    const db = openDatabase(path);
    try {
      for (const outcome of ['kept', 'removed']) {
        db.prepare(
          'INSERT INTO worktree_cleanup_receipts(command_id, project_id, session_id, copy_generation, receipt_json) VALUES(?,?,?,?,?)',
        ).run(outcome, 'default', 'session', 1, JSON.stringify({ outcome }));
      }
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

it('keeps check output in the saved report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-check-expiry-'));
  const path = join(dir, 'workspace.db');
  const at = '2026-11-01T00:00:00.000Z';
  const report = {
    verificationId: 'verification_unit',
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
    output: { text: 'KEPT OUTPUT', bytes: 11, hash: '0'.repeat(64), truncated: false },
  };
  try {
    const db = openDatabase(path);
    try {
      db.prepare(
        `INSERT INTO verifications (id,session_id,command_id,command_json,tree,exit_code,signal,
           timed_out,duration_ms,output_tail,state,started_at,ended_at,report_json)
         VALUES (?,'session','unit','{}',?,0,NULL,0,10,'KEPT OUTPUT','passed',?,?,?)`,
      ).run(report.verificationId, report.tree, at, at, JSON.stringify(report));
    } finally {
      db.close();
    }
    const reopened = openDatabase(path);
    try {
      const stored = reopened
        .prepare('SELECT report_json FROM verifications WHERE id=?')
        .pluck()
        .get(report.verificationId) as string;
      expect(VerificationReport.parse(JSON.parse(stored))).toEqual(report);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps independent guide languages and ranges until the conversation is deleted', () => {
  const db = openDatabase(':memory:');
  try {
    db.exec(`
      INSERT INTO work_sessions
        (id, project_id, title, objective, pinned, revision, created_at, updated_at, entries_json)
        VALUES ('session_one', 'default', 'Example', '', 0, 1, 'x', 'x', '[]');
    `);
    const save = db.prepare(
      "INSERT INTO proof_review_guides(session_id, scope_kind, locale, guide_json) VALUES ('session_one',?,?,?)",
    );
    save.run('session', 'en', '{"guideId":"en"}');
    save.run('session', 'ko', '{"guideId":"ko"}');
    save.run('since_read', 'en', '{"guideId":"delta"}');
    expect(
      db
        .prepare(
          "SELECT guide_json FROM proof_review_guides WHERE session_id='session_one' AND scope_kind='session' AND locale='en'",
        )
        .pluck()
        .get(),
    ).toBe('{"guideId":"en"}');
    db.exec("DELETE FROM work_sessions WHERE id='session_one'");
    expect(db.prepare('SELECT count(*) FROM proof_review_guides').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});
