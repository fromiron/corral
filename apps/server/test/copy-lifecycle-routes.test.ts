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
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { createEditorLauncher } from '../../desktop/src/editor-launcher.ts';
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
