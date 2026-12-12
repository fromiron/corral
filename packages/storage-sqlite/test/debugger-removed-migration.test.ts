import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { MIGRATIONS, migrate, SqliteProjectToolStore } from '../src/index.ts';

it('a database that held debugger configurations, trust and receipts opens with the copy free', () => {
  const db = new Database(':memory:');
  try {
    const before = MIGRATIONS.findIndex((migration) => migration.name === '0050_setup_command') + 1;
    expect(before).toBeGreaterThan(0);
    for (const migration of MIGRATIONS.slice(0, before)) {
      db.exec(migration.sql);
      migration.data?.(db);
    }
    db.pragma(`user_version = ${before}`);
    const check = { id: 'test', name: 'Test', argv: ['pnpm', 'test'], timeoutMs: 60000 };
    db.prepare(
      'INSERT INTO project_tool_revisions (project_id, revision, config_json) VALUES (?, ?, ?)',
    ).run(
      'project',
      1,
      JSON.stringify({
        checks: [check],
        lspServers: [],
        debugAdapters: [{ id: 'js', name: 'JS', argv: ['node', 'dap.js'], timeoutMs: 60000 }],
        debugConfigurations: [],
        projectId: 'project',
        revision: 1,
        hash: 'a'.repeat(64),
        createdAt: '2026-12-05T00:00:00.000Z',
      }),
    );
    const trust = db.prepare(
      "INSERT INTO project_tool_trust (project_id,kind,tool_id,fingerprint,trusted_at) VALUES ('project',?,?,'f','x')",
    );
    trust.run('debug', 'js');
    trust.run('check', 'test');
    const operation = db.prepare(`INSERT INTO workbench_operations
      (operation_id,request_hash,target_json,kind,state,result_json,created_at,updated_at)
      VALUES(?,'h','{}',?,?,NULL,'x','x')`);
    const access = db.prepare(`INSERT INTO workspace_access
      (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state,tree)
      VALUES('user',?,'session','/copy',1,1,?,NULL)`);
    operation.run('debug_uncertain', 'debug', 'uncertain');
    access.run('debug_uncertain', 'uncertain');
    operation.run('task', 'task', 'running');
    access.run('task', 'active');
    migrate(db);
    const stored = new SqliteProjectToolStore(db, {
      nowIso: () => '2026-12-05T00:00:00.000Z',
      monotonicMs: () => 0,
    }).latest('project');
    expect(stored?.checks).toEqual([check]);
    expect(stored).not.toHaveProperty('debugAdapters');
    expect(stored?.hash).toBe('a'.repeat(64));
    expect(() => db.prepare("UPDATE project_tool_revisions SET config_json='{}'").run()).toThrow(
      'project_tool_revisions rows are immutable',
    );
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('project_tool_trust','execution_review_launches')",
        )
        .all(),
    ).toEqual([]);
    expect(
      (db.prepare('PRAGMA table_info(workspace_bindings)').all() as { name: string }[]).map(
        (column) => column.name,
      ),
    ).not.toContain('trusted');
    expect(db.prepare('SELECT operation_id FROM workbench_operations').all()).toEqual([
      { operation_id: 'task' },
    ]);
    expect(db.prepare('SELECT owner_id FROM workspace_access').all()).toEqual([
      { owner_id: 'task' },
    ]);
  } finally {
    db.close();
  }
});
