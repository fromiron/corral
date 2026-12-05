import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test } from 'vitest';
import { listEvals, saveEval } from '../src/harness-diff/evals.ts';
import { HarnessProposals } from '../src/harness-diff/service.ts';

test('worktree proposals check actual target at apply and retain past evidence and receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proposal-'));
  const db = openDatabase(':memory:');
  try {
    db.prepare(
      "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('session_one','default','','',0,1,'2026','2026','[]')",
    ).run();
    const source = { kind: 'intervention', runId: 'run_one', directiveId: 'dir_one' } as const;
    const record = {
      sessionId: 'session_one',
      projection: {
        directives: { dir_one: { origin: 'user', status: 'delivered', text: 'keep tests' } },
      },
    };
    const before = JSON.stringify(record);
    let counter = 0;
    const service = new HarnessProposals({
      db,
      worktree: () => root,
      sharedItem: () => ({
        kind: 'skill',
        name: 'x',
        description: 'Test',
        content: 'Original',
        path: 'skills/x/SKILL.md',
      }),
      run: () => record as never,
      id: () => 'proposal_' + ++counter,
      now: () => new Date(0).toISOString(),
      harness: null as never,
      corrals: null as never,
    });
    const draft = (path: string) =>
      service.create('session_one', { source, target: { kind: 'worktree', path } });
    await expect(draft('../outside')).rejects.toThrow();
    const pinned = await service.create('session_one', {
      source,
      target: { kind: 'shared_config', path: 'skills/x/SKILL.md' },
    });
    await expect(service.apply('session_one', pinned.proposalId, 'readonly')).rejects.toMatchObject(
      { status: 409, code: 'SHARED_CONFIG_READ_ONLY' },
    );
    const p = await draft('rules.md');
    writeFileSync(join(root, 'rules.md'), 'edited');
    await expect(service.apply('session_one', p.proposalId, 'request')).rejects.toThrow(/changed/i);
    rmSync(join(root, 'rules.md'));
    await service.edit('session_one', p.proposalId, '');
    await expect(service.apply('session_one', p.proposalId, 'request')).rejects.toThrow();
    await service.edit('session_one', p.proposalId, 'keep tests');
    const applied = await service.apply('session_one', p.proposalId, 'request');
    expect(await service.apply('session_one', p.proposalId, 'request')).toEqual(applied);
    expect(readFileSync(join(root, 'rules.md'), 'utf8')).toBe('keep tests');
    const first = await draft('other.md'),
      second = await draft('other.md');
    const outcomes = await Promise.allSettled([
      service.apply('session_one', first.proposalId, 'first'),
      service.apply('session_one', second.proposalId, 'second'),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(JSON.stringify(record)).toBe(before);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('eval fixtures start unrun, reject traversal, symlinked parents and duplicate writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'eval-'));
  try {
    const fixture = {
      schemaVersion: 1,
      id: 'case-one',
      name: 'case',
      source: { sessionId: 's', runId: 'r' },
      whatWentWrong: 'missing test',
      passesWhen: 'test passes',
      status: 'not_run',
      createdAt: new Date(0).toISOString(),
    } as const;
    expect(() => saveEval(root, { ...fixture, id: '../outside' })).toThrow();
    mkdirSync(join(root, '.corral'));
    symlinkSync(tmpdir(), join(root, '.corral/evals'));
    expect(() => saveEval(root, fixture)).toThrow();
    rmSync(join(root, '.corral/evals'));
    saveEval(root, fixture);
    writeFileSync(join(root, '.corral/evals/corrupt.json'), '{');
    expect(listEvals(root)).toEqual([fixture]);
    expect(() => saveEval(root, fixture)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fork proposals draft only the changed role prompt rather than raw crew JSON diffs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'proposal-fork-'));
  const db = openDatabase(':memory:');
  try {
    db.prepare(
      "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('session_fork','default','','',0,1,'2026','2026','[]')",
    ).run();
    const baseRun = {
      sessionId: 'session_fork',
      projection: {},
      snapshot: {
        definition: {
          roles: [
            { id: 'worker', prompt: 'Old worker prompt' },
            { id: 'reviewer', prompt: 'Unchanged reviewer prompt' },
          ],
        },
      },
    };
    const forkedRun = {
      sessionId: 'session_fork',
      projection: { forkedFrom: { runId: 'run_base' } },
      snapshot: {
        definition: {
          roles: [
            { id: 'worker', prompt: 'Check edge cases before editing.' },
            { id: 'reviewer', prompt: 'Unchanged reviewer prompt' },
          ],
        },
      },
    };
    const crew = {
      corralId: 'crew_one',
      revision: 3,
      definition: {
        roles: [{ id: 'worker', prompt: 'Old worker prompt' }],
      },
    };
    let counter = 0;
    const service = new HarnessProposals({
      db,
      worktree: () => root,
      sharedItem: () => null,
      run: (id) => (id === 'run_base' ? baseRun : id === 'run_fork' ? forkedRun : null) as never,
      id: () => 'fork_proposal_' + ++counter,
      now: () => new Date(0).toISOString(),
      harness: null as never,
      corrals: { get: () => crew } as never,
    });
    const crewDraft = await service.create('session_fork', {
      source: { kind: 'fork', runId: 'run_fork', roleId: 'worker' },
      target: { kind: 'crew', corralId: 'crew_one', roleId: 'worker' },
    });
    expect(crewDraft.text).toBe('Check edge cases before editing.');
    expect(crewDraft.diff).not.toContain('crew.json');
    expect(crewDraft.alreadyPresent).toBe(false);

    const worktreeDraft = await service.create('session_fork', {
      source: { kind: 'fork', runId: 'run_fork', roleId: 'worker' },
      target: { kind: 'worktree', path: '.corral/skills/review/SKILL.md' },
    });
    expect(worktreeDraft.text).toBe('Check edge cases before editing.');
    expect(worktreeDraft.diff).not.toContain('crew.json');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
