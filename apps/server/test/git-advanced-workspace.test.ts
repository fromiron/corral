import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitHunkWrite, GitSequenceState } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import * as gitSequence from '../src/files/user-git-sequence.ts';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllEnvs();
});
const base = `${Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
const first = base.replace('line 2\n', 'first change\n');
const both = first.replace('line 27\n', 'second change\n');
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const basis = (state: GitSequenceState, operationId: string) => ({
  operationId,
  target: state.target,
  expect: { head: state.head, indexHash: state.indexHash },
  sequenceIdentity: state.sequence?.identity ?? null,
  workingTreeHash: state.workingTreeHash,
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-git-advanced-workspace-'));
  const home = join(root, 'home');
  mkdirSync(home);
  vi.stubEnv('HOME', home);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
    ).toString();
  const original = join(root, 'original');
  git(root, 'init', '-q', '-b', 'main', original);
  writeFileSync(join(original, 'a.txt'), 'base\n');
  writeFileSync(join(original, 'hunks.txt'), base);
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'base');
  git(original, 'switch', '-qc', 'topic');
  writeFileSync(join(original, 'a.txt'), 'topic\n');
  git(original, 'commit', '-qam', 'topic');
  git(original, 'switch', '-q', 'main');
  writeFileSync(join(original, 'a.txt'), 'main\n');
  git(original, 'commit', '-qam', 'main');
  git(original, 'config', 'user.name', 'Person');
  git(original, 'config', 'user.email', 'person@example.test');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default','t','',0,1,'x','x','[]')",
  ).run();
  const makeService = () =>
    new WorkspaceService({
      db,
      clock: new FakeClock(),
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
      hostId: 'host',
      allowSharedDevelopment: true,
    });
  let service = makeService();
  cleanups.push(async () => {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.bind('default', original);
  const view = await service.createWorktree('s1', 'default');
  const target = {
    hostId: 'host',
    projectId: 'default',
    bindingId: view.bindingId,
    sessionId: 's1',
    copyGeneration: view.copyGeneration,
  };
  const copy = service.copyOf('s1')?.worktree;
  if (!copy) throw new Error('fixture copy missing');
  git(copy, 'switch', '-qc', 'work');
  const status = () => service.gitStatus({ kind: 'session', id: 's1' });
  const selection = async (operationId: string): Promise<GitHunkWrite> => {
    const state = await status();
    const view = await service.gitHunks('s1', {
      target: { ...target, kind: 'session' },
      path: 'hunks.txt',
      side: 'unstaged',
      head: state.head.oid,
      indexHash: state.indexHash,
    });
    if (view.kind !== 'hunks' || !view.hunks[0]) throw new Error('expected hunks');
    expect(view.hunks).toHaveLength(2);
    return {
      operationId,
      target,
      kind: 'stage_hunks',
      path: 'hunks.txt',
      expect: { head: state.head.oid, indexHash: state.indexHash },
      identity: view.identity,
      hunkIds: [view.hunks[0].id],
    };
  };
  return {
    get service() {
      return service;
    },
    restart: async () => {
      await service.dispose();
      service = makeService();
    },
    db,
    copy,
    original,
    target,
    git,
    status,
    selection,
  };
}

it('admits selected hunks on a shared copy, deduplicates them and refuses a foreign target', async () => {
  const s = await setup();
  writeFileSync(join(s.copy, 'hunks.txt'), both);
  const command = await s.selection('stage_selected');
  const staged = await s.service.changeGitHunks('s1', command);
  expect(staged).toMatchObject({
    kind: 'git.stage_hunks',
    state: 'succeeded',
    result: { kind: 'applied' },
  });
  expect(await s.service.changeGitHunks('s1', command)).toEqual(staged);
  expect(s.git(s.copy, 'show', ':hunks.txt')).toBe(first);
  expect(readFileSync(join(s.copy, 'hunks.txt'), 'utf8')).toBe(both);
  await expect(
    s.service.changeGitHunks('s1', {
      ...command,
      operationId: 'foreign',
      target: { ...s.target, hostId: 'foreign' },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await s.service.gitSequence('s1')).sequence).toBeNull();
  expect(s.git(s.original, 'status', '--porcelain')).toBe('');
});

it('records a real merge conflict, exposes three sides and continues after an ordinary save and stage', async () => {
  const s = await setup();
  const initial = await s.service.gitSequence('s1');
  const topic = initial.localBranches.find((branch) => branch.name === 'topic');
  if (!topic) throw new Error('fixture topic missing');
  const command = {
    kind: 'merge' as const,
    ...basis(initial, 'merge_topic'),
    branch: topic.name,
    branchCommit: topic.oid,
    runHooks: false,
    author: { name: 'Review Person', email: 'review@example.test' },
  };
  const merged = await s.service.changeGitSequence('s1', command);
  expect(merged).toMatchObject({
    kind: 'git.merge',
    state: 'succeeded',
    result: {
      kind: 'conflicted',
      cleanupConfirmed: true,
      intent: { author: { ...command.author, source: 'provided' } },
    },
  });
  expect(await s.service.changeGitSequence('s1', command)).toEqual(merged);
  const state = await s.service.gitSequence('s1');
  expect(state).toMatchObject({
    conflicts: ['a.txt'],
    ownerOperationId: 'merge_topic',
    sequence: { kind: 'merge' },
  });
  const conflict = await s.service.gitConflict('s1', {
    target: s.target,
    path: 'a.txt',
    head: state.head,
    indexHash: state.indexHash,
    sequenceIdentity: state.sequence?.identity ?? null,
  });
  expect(conflict).toMatchObject({
    base: { kind: 'text', text: 'base\n' },
    ours: { kind: 'text', text: 'main\n' },
    theirs: { kind: 'text', text: 'topic\n' },
  });
  expect(
    await s.service.changeGitSequence('s1', {
      kind: 'continue',
      ...basis(state, 'unresolved_continue'),
      runHooks: false,
    }),
  ).toMatchObject({ state: 'failed', result: { error: { code: 'CAPABILITY_DENIED' } } });
  const current = readFileSync(join(s.copy, 'a.txt'), 'utf8');
  expect(
    await s.service.changeDocument('s1', {
      kind: 'save',
      operationId: 'save_resolution',
      target: s.target,
      path: 'a.txt',
      baseHash: hash(current),
      text: 'resolved\n',
      editVersion: 1,
    }),
  ).toMatchObject({ state: 'succeeded' });
  const status = await s.status();
  expect(
    await s.service.changeGit('s1', {
      kind: 'stage',
      workingHashes: [status.entries.find((entry) => entry.path === 'a.txt')?.workingHash ?? null],
      operationId: 'stage_resolution',
      target: s.target,
      expect: { head: status.head.oid, indexHash: status.indexHash },
      paths: ['a.txt'],
    }),
  ).toMatchObject({ state: 'succeeded' });
  writeFileSync(join(s.original, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  const rejected = await s.service.changeGitSequence('s1', {
    kind: 'continue',
    ...basis(await s.service.gitSequence('s1'), 'rejected_continue'),
    runHooks: true,
    author: { name: 'Failed Continue', email: 'failed@example.test' },
  });
  expect(rejected).toMatchObject({
    state: 'failed',
    result: { kind: 'error', error: { code: 'POLICY_ERROR' } },
  });
  expect(await s.service.gitAuthors.read('default')).toEqual({
    source: 'remembered',
    author: command.author,
  });
  const continued = await s.service.changeGitSequence('s1', {
    kind: 'continue',
    ...basis(await s.service.gitSequence('s1'), 'continue_merge'),
    runHooks: false,
  });
  expect(continued, continued.result.error?.message).toMatchObject({
    state: 'succeeded',
    result: {
      kind: 'applied',
      sequence: null,
      head: s.git(s.copy, 'rev-parse', 'HEAD').trim(),
      intent: { author: { ...command.author, source: 'remembered' } },
    },
  });
  expect((await s.service.gitSequence('s1')).sequence).toBeNull();
  expect(s.git(s.copy, 'show', 'HEAD:a.txt')).toBe('resolved\n');
  expect(s.git(s.copy, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(
    3,
  );
  expect(s.git(s.copy, 'log', '-1', '--format=%an <%ae>').trim()).toBe(
    'Review Person <review@example.test>',
  );
  expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('main\n');
});

it.each(['original merge', 'independent merge', 'restored original HEAD'] as const)(
  'reconciles an interrupted clean merge only for the original operation: %s',
  async (observed) => {
    const s = await setup();
    const git = (...args: string[]) => s.git(s.copy, ...args).trim();
    s.git(s.original, 'commit', '--allow-empty', '-qm', 'ahead');
    const state = await s.service.gitSequence('s1');
    if (!state.head) throw new Error('fixture HEAD missing');
    const command = {
      ...basis(state, 'interrupted_merge'),
      kind: 'merge' as const,
      branch: 'main',
      branchCommit: git('rev-parse', 'main'),
      author: { name: 'Fixture', email: 'fixture@example.test' },
      runHooks: false,
    };
    s.db.exec(`CREATE TRIGGER interrupt_merge BEFORE UPDATE ON workbench_operations
      WHEN NEW.operation_id='interrupted_merge' AND json_extract(NEW.result_json, '$.head') IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'lost merge readback'); END;`);
    await expect(s.service.changeGitSequence('s1', command)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    s.db.exec('DROP TRIGGER interrupt_merge');
    const mergedHead = git('rev-parse', 'HEAD');
    expect(git('show', '-s', '--format=%P', 'HEAD')).toBe(`${state.head} ${command.branchCommit}`);
    expect(s.service.gitAdvancedOperation('s1', command.operationId).result.head).toBeUndefined();
    if (observed === 'independent merge') {
      const other = git(
        'commit-tree',
        'HEAD^{tree}',
        '-p',
        state.head,
        '-p',
        command.branchCommit,
        '-m',
        'independent',
      );
      git('update-ref', '-m', 'external merge', 'HEAD', other, mergedHead);
    }
    if (observed === 'restored original HEAD')
      git('update-ref', '-m', 'external restore', 'HEAD', state.head, mergedHead);
    const reflog = () => git('reflog', 'show', '--format=%H %gs', 'HEAD');
    const beforeRecovery = reflog();
    await s.restart();
    const owner = () =>
      s.db.prepare('SELECT state FROM workspace_access WHERE owner_id=?').get(command.operationId);
    expect(owner()).toEqual({ state: 'uncertain' });
    const restartGit = vi.spyOn(gitSequence, 'startGitSequence');
    const receipt = await s.service.reconcileGitAdvanced('s1', {
      target: s.target,
      operationId: command.operationId,
    });
    if (observed === 'original merge') {
      expect(receipt).toMatchObject({
        state: 'succeeded',
        result: {
          kind: 'applied',
          head: mergedHead,
          sequence: null,
          intent: { author: { ...command.author, source: 'provided' } },
        },
      });
      expect(owner()).toEqual({ state: 'released' });
      expect(await s.service.gitAuthors.read('default')).toEqual({
        source: 'remembered',
        author: command.author,
      });
    } else {
      expect(receipt.state).toBe('uncertain');
      expect(owner()).toEqual({ state: 'uncertain' });
      expect(await s.service.gitAuthors.read('default')).toMatchObject({ source: 'git' });
    }
    expect(await s.service.changeGitSequence('s1', command)).toEqual(receipt);
    expect(reflog()).toBe(beforeRecovery);
    expect(restartGit).not.toHaveBeenCalled();
  },
);

it('keeps a lost hunk receipt uncertain without replay, reconciles its index and refuses an external sequence', async () => {
  const s = await setup();
  writeFileSync(join(s.copy, 'hunks.txt'), both);
  const command = await s.selection('lost_hunk_receipt');
  s.db.exec(
    "CREATE TRIGGER fail_hunk_receipt BEFORE UPDATE ON workbench_operations WHEN NEW.operation_id='lost_hunk_receipt' AND NEW.state='succeeded' BEGIN SELECT RAISE(ABORT, 'fixture receipt unavailable'); END",
  );
  expect(await s.service.changeGitHunks('s1', command)).toMatchObject({ state: 'uncertain' });
  s.db.exec('DROP TRIGGER fail_hunk_receipt');
  expect(s.git(s.copy, 'show', ':hunks.txt')).toBe(first);
  expect(s.service.gitAdvancedOperation('s1', command.operationId)).toMatchObject({
    state: 'uncertain',
  });
  expect(
    s.db.prepare('SELECT state FROM workspace_access WHERE owner_id=?').get(command.operationId),
  ).toEqual({ state: 'uncertain' });
  expect(await s.service.changeGitHunks('s1', command)).toMatchObject({ state: 'uncertain' });
  expect(s.git(s.copy, 'show', ':hunks.txt')).toBe(first);
  expect(
    await s.service.reconcileGitAdvanced('s1', {
      target: s.target,
      operationId: command.operationId,
    }),
  ).toMatchObject({ state: 'succeeded', result: { kind: 'applied' } });
  expect(
    s.db.prepare('SELECT state FROM workspace_access WHERE owner_id=?').get(command.operationId),
  ).toEqual({ state: 'released' });
  writeFileSync(join(s.copy, 'hunks.txt'), first);
  s.git(s.copy, 'commit', '-qm', 'selected hunk');
  expect(() => s.git(s.copy, 'merge', '--no-edit', 'topic')).toThrow();
  writeFileSync(join(s.copy, 'a.txt'), 'external resolution\n');
  s.git(s.copy, 'add', 'a.txt');
  const external = await s.service.gitSequence('s1');
  expect(external).toMatchObject({ ownerOperationId: null, sequence: { kind: 'merge' } });
  expect(
    await s.service.changeGitSequence('s1', {
      kind: 'continue',
      ...basis(external, 'external_continue'),
      runHooks: false,
    }),
  ).toMatchObject({ state: 'failed', result: { error: { code: 'CAPABILITY_DENIED' } } });
  expect((await s.service.gitSequence('s1')).sequence?.identity).toBe(external.sequence?.identity);
  expect(readFileSync(join(s.copy, 'a.txt'), 'utf8')).toBe('external resolution\n');
  const operations = new WorkbenchOperations(s.db, new FakeClock());
  const abortId = 'uncertain_abort';
  const pending = {
    kind: 'pending',
    intent: {
      command: { kind: 'abort', ...basis(external, abortId), confirmed: true },
      sequenceBefore: external.sequence,
    },
    cleanupConfirmed: true,
  };
  operations.admit(
    { operationId: abortId, target: s.target, kind: 'git.abort', requestHash: 'fixture' },
    s.copy,
    pending,
  );
  operations.finish(abortId, 'uncertain', pending);
  s.git(s.copy, 'merge', '--quit');
  expect((await s.service.gitSequence('s1')).sequence).toBeNull();
  expect(
    await s.service.reconcileGitAdvanced('s1', { target: s.target, operationId: abortId }),
  ).toMatchObject({ state: 'uncertain' });
  expect(s.git(s.copy, 'show', ':a.txt')).toBe('external resolution\n');
});
