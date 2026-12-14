import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { createEditorLauncher } from '../../desktop/src/editor-launcher.ts';
import * as gitCommands from '../src/files/git.ts';
import { startCorralServer } from '../src/index.ts';

// archiving keeps the copy; removing it is shown first and pinned to its generation.
vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

function initRepository(path: string, text: string) {
  execFileSync('git', ['init', '-q', path]);
  writeFileSync(join(path, 'a.txt'), text);
  execFileSync('git', ['add', '.'], { cwd: path });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: path,
  });
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-copy-life-'));
  const original = join(root, 'original');
  initRepository(original, 'one\n');
  const token = 'copy-lifecycle-http-fixture-0123456789ab';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
  });
  cleanups.push(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', cookie);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const created = await repository.createSession({ projectId: 'default', title: 'Copy' });
  assert(created.ok);
  const sessionId = created.session.sessionId;
  const copy = await workspaces.createWorktree(sessionId);
  return { root, original, server, call, repository, workspaces, created, sessionId, copy };
}

it('requires a new removal preview after the same dirty file changes again', async () => {
  const { root, copy, workspaces, sessionId } = await setup();
  const file = join(root, 'copies', copy.bindingId, sessionId, 'notes.txt');
  writeFileSync(file, 'first');
  const first = await workspaces.removalPlan(sessionId);
  writeFileSync(file, 'other');
  const second = await workspaces.removalPlan(sessionId);
  expect(first.git).toEqual(second.git);
  expect(first.lossConfirmation).toBeTypeOf('string');
  expect(second.lossConfirmation).not.toEqual(first.lossConfirmation);
  await expect(
    workspaces.removeWorktree(sessionId, copy.copyGeneration, first.lossConfirmation!),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(readFileSync(file, 'utf8')).toBe('other');
});

it('keeps a replacement repository outside the reviewed removal scope', async () => {
  const { root, copy, workspaces, sessionId } = await setup();
  const path = join(root, 'copies', copy.bindingId, sessionId);
  renameSync(path, join(root, 'displaced-copy'));
  initRepository(path, 'separate repository\n');
  expect((await workspaces.removalPlan(sessionId)).lossConfirmation).toBeNull();
  expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('separate repository\n');
});

it('archiving keeps the copy, and a removal for an old generation is refused over HTTP', async () => {
  const { root, repository, workspaces, created, sessionId } = await setup();
  const archived = await repository.updateSession(sessionId, {
    archived: true,
    expectedRevision: created.session.revision,
  });
  assert(archived.ok);
  const copy = await workspaces.worktree(sessionId);
  expect(copy).toMatchObject({ copyGeneration: 1, missing: false });
  const plan = await workspaces.removalPlan(sessionId);
  expect(plan).toMatchObject({ copyGeneration: 1, git: { staged: 0, untracked: 0 }, owners: [] });
  await workspaces.removeWorktree(sessionId, 1);
  await workspaces.createWorktree(sessionId);
  await expect(workspaces.removeWorktree(sessionId, 1)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  const again = await workspaces.worktree(sessionId);
  expect(again).toMatchObject({ copyGeneration: 2, missing: false });
  expect(existsSync(join(root, 'copies'))).toBe(true);
});

it('only gives the desktop host the current copy, with no fallback to the original', async () => {
  const { root, server, call, workspaces, sessionId, copy } = await setup();
  const path = realpathSync.native(join(root, 'copies', copy.bindingId, sessionId));
  const resolveTarget = () =>
    server.desktopEditorTarget(sessionId, copy.copyGeneration, copy.bindingId);
  await expect(resolveTarget()).resolves.toEqual({ ok: true, path });
  const response = await call(`${server.url}/api/v1/sessions/${sessionId}/worktree`);
  expect(response.ok).toBe(true);
  expect(await response.json()).toEqual({ worktree: copy });
  await workspaces.removeWorktree(sessionId, copy.copyGeneration);
  await expect(resolveTarget()).resolves.toEqual({ ok: false, reason: 'worktree_missing' });
  const replacement = await workspaces.createWorktree(sessionId);
  await expect(resolveTarget()).resolves.toEqual({ ok: false, reason: 'generation_mismatch' });
  await expect(
    server.desktopEditorTarget(sessionId, replacement.copyGeneration, replacement.bindingId),
  ).resolves.toEqual({
    ok: true,
    path,
  });
});

it('refuses a copy whose directory was removed, replaced, or redirected to the original', async () => {
  const { root, original, server, sessionId, copy } = await setup();
  const path = join(root, 'copies', copy.bindingId, sessionId);
  const resolveTarget = () =>
    server.desktopEditorTarget(sessionId, copy.copyGeneration, copy.bindingId);
  renameSync(path, join(root, 'displaced'));
  const refusal = { ok: false, reason: 'worktree_missing' };
  await expect(resolveTarget()).resolves.toEqual(refusal);
  mkdirSync(path);
  await expect(resolveTarget()).resolves.toEqual(refusal);
  rmSync(path, { recursive: true });
  symlinkSync(original, path, 'junction');
  await expect(resolveTarget()).resolves.toEqual(refusal);
});

it('refuses both desktop actions after a different binding reuses the same generation', async () => {
  const { root, server, workspaces, sessionId, copy } = await setup();
  const nextRepository = join(root, 'next-repository');
  initRepository(nextRepository, 'two\n');
  await workspaces.removeWorktree(sessionId, copy.copyGeneration);
  await workspaces.unbind('default');
  await workspaces.bind('default', nextRepository);
  const nextCopy = await workspaces.createWorktree(sessionId);
  expect(copy.copyGeneration).toBe(1);
  expect(nextCopy.copyGeneration).toBe(copy.copyGeneration);
  expect(nextCopy.bindingId).not.toBe(copy.bindingId);

  const executable = join(root, 'code');
  const spawn = vi.fn(async () => {});
  const reveal = vi.fn(async () => '');
  const launcher = createEditorLauncher({
    resolveTarget: server.desktopEditorTarget,
    detect: () => ({ executable }),
    spawn,
    reveal,
    preferences: {},
    persistPreferences: () => true,
  });
  const oldResults = await Promise.all([
    launcher.openWorktree(sessionId, 'vscode', copy.copyGeneration, copy.bindingId),
    launcher.revealWorktree(sessionId, copy.copyGeneration, copy.bindingId),
  ]);
  const refused = { ok: false, reason: 'generation_mismatch' };
  expect(oldResults).toEqual([refused, refused]);
  expect(spawn).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();

  const path = realpathSync.native(join(root, 'copies', nextCopy.bindingId, sessionId));
  await expect(
    launcher.openWorktree(sessionId, 'vscode', nextCopy.copyGeneration, nextCopy.bindingId),
  ).resolves.toEqual({ ok: true });
  await expect(
    launcher.revealWorktree(sessionId, nextCopy.copyGeneration, nextCopy.bindingId),
  ).resolves.toEqual({ ok: true });
  expect(spawn).toHaveBeenCalledExactlyOnceWith(
    executable,
    [path],
    expect.objectContaining({ shell: false }),
  );
  expect(reveal).toHaveBeenCalledExactlyOnceWith(path);
});

async function sourceFixture() {
  const s = await setup();
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['--no-optional-locks', '-c', 'user.name=t', '-c', 'user.email=t@e', ...args],
      { cwd: s.original, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trimEnd();
  git('config', 'core.autocrlf', 'false');
  const created = await s.repository.createSession({
    projectId: 'default',
    title: 'Current edits',
  });
  assert(created.ok);
  const id = created.session.sessionId;
  const root = join(s.root, 'copies', s.copy.bindingId, id);
  const create = (baseRef?: string) =>
    s.workspaces.createWorktree(id, { source: 'working_tree', ...(baseRef ? { baseRef } : {}) });
  const put = (path: string, text: string) => writeFileSync(join(s.original, path), text);
  return { ...s, git, id, destination: root, create, put };
}

it('captures staged, unstaged, deleted and untracked state before setup without touching the source index', async () => {
  const { original, id, destination, create, put, git, workspaces, repository, root, copy } =
    await sourceFixture();
  put('.gitignore', 'ignored.txt\n');
  put('deleted.txt', 'old\n');
  put('staged-deletion.txt', 'old\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  put('a.txt', 'staged\n');
  put('added.txt', 'first\n');
  git('add', 'a.txt', 'added.txt');
  git('rm', '-q', 'staged-deletion.txt');
  put('a.txt', 'current\n');
  put('added.txt', 'second\n');
  rmSync(join(original, 'deleted.txt'));
  put('새 파일.txt', 'untracked\n');
  put('ignored.txt', 'ignored');
  put('.env.local', 'synthetic');
  put('private.pem', 'test');
  mkdirSync(join(original, '.corral'));
  put('.corral/local', 'test');
  mkdirSync(join(original, 'node_modules'));
  put('node_modules/file.txt', 'ignored');
  const before = git('status', '--porcelain=v2', '-z', '-uall');
  const index = readFileSync(join(original, '.git', 'index'));
  const head = git('rev-parse', 'HEAD');
  const clean = await repository.createSession({ projectId: 'default', title: 'Clean' });
  assert(clean.ok);
  await workspaces.createWorktree(clean.session.sessionId);
  expect(
    readFileSync(join(root, 'copies', copy.bindingId, clean.session.sessionId, 'a.txt'), 'utf8'),
  ).toBe('one\n');
  await workspaces.configure('default', {
    setupCommand: 'git show :a.txt > setup-staged.txt',
    setupRevision: 0,
  });
  const made = await create();
  expect(made.baseCommit).toBe(head);
  await vi.waitFor(
    async () => expect((await workspaces.worktree(id))?.setup?.state).toBe('succeeded'),
    { timeout: 12000 },
  );
  const staged = (name: string) =>
    execFileSync('git', ['show', ':' + name], { cwd: destination, encoding: 'utf8' });
  expect(staged('a.txt')).toBe('staged\n');
  expect(staged('added.txt')).toBe('first\n');
  expect(staged('deleted.txt')).toBe('old\n');
  expect(readFileSync(join(destination, 'setup-staged.txt'), 'utf8').trim()).toBe('staged');
  for (const [file, text] of [
    ['a.txt', 'current\n'],
    ['added.txt', 'second\n'],
    ['새 파일.txt', 'untracked\n'],
  ] as const)
    expect(readFileSync(join(destination, file), 'utf8')).toBe(text);
  for (const path of [
    'ignored.txt',
    'deleted.txt',
    'staged-deletion.txt',
    '.env.local',
    'private.pem',
    '.corral/local',
    'node_modules/file.txt',
  ])
    expect(existsSync(join(destination, path)), path).toBe(false);
  expect(
    execFileSync('git', ['diff', '--cached', '--name-status', '--no-renames'], {
      cwd: destination,
      encoding: 'utf8',
    }).trim(),
  ).toBe(git('diff', '--cached', '--name-status', '--no-renames'));
  expect(git('status', '--porcelain=v2', '-z', '-uall')).toBe(before);
  expect(git('rev-parse', 'HEAD')).toBe(head);
  expect(readFileSync(join(original, '.git', 'index'))).toEqual(index);
  expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('current\n');
  const brief = await workspaces.proofBrief(id);
  expect(
    execFileSync('git', ['show', brief.baseTree + ':a.txt'], { cwd: original, encoding: 'utf8' }),
  ).toBe('current\n');
  expect(brief.headTree).not.toBe(brief.baseTree);
  const initialPlan = await workspaces.wholeCopyPlan!(id);
  expect(initialPlan.files.map((f) => f.path)).toEqual(['setup-staged.txt']);
  writeFileSync(join(destination, 'a.txt'), 'change in copy');
  expect((await workspaces.wholeCopyPlan!(id)).files).toContainEqual(
    expect.objectContaining({ path: 'a.txt', outcome: 'apply' }),
  );
  put('a.txt', 'later source edit');
  expect((await workspaces.wholeCopyPlan!(id)).files).toContainEqual(
    expect.objectContaining({ path: 'a.txt', outcome: 'conflict', reason: 'original_changed' }),
  );
  await expect(create()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it.each([
  'source_head',
  'intent_to_add',
  'nested_repository',
  'dirty_submodule',
  'git_filter',
  'git_operation',
  'hidden_index',
  'snapshot_limit',
] as const)(
  'refuses an unsafe dirty source (%s) before creating the copy or running setup',
  async (reason) => {
    const { original, id, destination, create, put, git, workspaces, root } = await sourceFixture();
    let ref: string | undefined;
    switch (reason) {
      case 'source_head':
        git('branch', 'earlier');
        ref = 'refs/heads/earlier';
        put('a.txt', 'changed');
        git('commit', '-qam', 'next');
        break;
      case 'intent_to_add':
        put('intent', 'not staged');
        git('add', '-N', 'intent');
        break;
      case 'nested_repository':
        initRepository(join(original, 'nested'), 'private');
        break;
      case 'dirty_submodule':
        initRepository(join(root, 'sub'), 'private');
        git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', join(root, 'sub'), 'sub');
        git('commit', '-qm', 'module');
        put('sub/a.txt', 'submodule edit');
        break;
      case 'git_filter':
        put('.gitattributes', 'a.txt filter=unsafe\n');
        put('a.txt', 'never run a filter');
        git('config', 'filter.unsafe.clean', 'echo touched > filter-ran');
        break;
      case 'git_operation':
        put('.git/MERGE_HEAD', git('rev-parse', 'HEAD') + '\n');
        break;
      case 'hidden_index':
        git('update-index', '--assume-unchanged', 'a.txt');
        put('a.txt', 'invisible');
        break;
      case 'snapshot_limit':
        put('large', '');
        truncateSync(join(original, 'large'), 257 * 1024 * 1024);
        break;
    }
    await workspaces.configure('default', {
      setupCommand: 'echo unexpected > called',
      setupRevision: 0,
    });
    const index = readFileSync(join(original, '.git', 'index'));
    await expect(create(ref)).rejects.toMatchObject({ reason });
    expect(existsSync(destination)).toBe(false);
    expect(existsSync(join(original, 'filter-ran'))).toBe(false);
    expect(await workspaces.worktree(id)).toBeNull();
    expect(readFileSync(join(original, '.git', 'index'))).toEqual(index);
  },
);

it('leaves no unregistered worktree or branch when the captured baseline cannot be pinned', async () => {
  const { destination, id, create, put, git, workspaces, original } = await sourceFixture();
  put('a.txt', 'only local\n');
  const branches = git('branch', '--list', 'corral/*');
  git('update-ref', 'refs/corral/' + id + '/base/occupied', 'HEAD');
  await expect(create()).rejects.toThrow();
  expect(await workspaces.worktree(id)).toBeNull();
  expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('only local\n');
  expect(existsSync(destination)).toBe(false);
  expect(git('branch', '--list', 'corral/*')).toBe(branches);
});

it('refuses a changed source during restoration and preserves the newer work in the original', async () => {
  const { destination, create, git, put, original, id, workspaces } = await sourceFixture();
  put('a.txt', 'first');
  const before = git('branch', '--list', 'corral/*');
  const command = gitCommands.git;
  const change = vi.spyOn(gitCommands, 'git').mockImplementation(async (cwd, args, options) => {
    const result = await command(cwd, args, options);
    if (cwd === destination && args[0] === 'checkout-index') put('a.txt', 'newer');
    return result;
  });
  try {
    await expect(create()).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
      reason: 'source_changed',
    });
    expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('newer');
    expect(await workspaces.worktree(id)).toBeNull();
    expect(git('branch', '--list', 'corral/*')).toBe(before);
    expect(existsSync(destination)).toBe(false);
  } finally {
    change.mockRestore();
  }
});
