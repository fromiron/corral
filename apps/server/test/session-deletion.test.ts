import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { directCheckpointDirectory } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';

// Lets a test make the final record delete refuse, as a run that started after the checks would.
const storage = vi.hoisted(() => ({ refuseOnce: false, blockedPath: '' }));
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return {
    ...fs,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (storage.blockedPath && args[0] === storage.blockedPath)
        throw new Error('checkpoint is busy');
      return fs.rmSync(...args);
    },
  };
});
vi.mock('@corral/storage-sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@corral/storage-sqlite')>();
  return {
    ...actual,
    deleteSessionRecords: (...args: Parameters<typeof actual.deleteSessionRecords>) => {
      if (!storage.refuseOnce) return actual.deleteSessionRecords(...args);
      storage.refuseOnce = false;
      return { ok: false, error: 'unfinished', runIds: ['run_late'] };
    },
  };
});

const require = createRequire(
  new URL('../../../packages/storage-sqlite/package.json', import.meta.url),
);
const Database = require('better-sqlite3') as new (
  path: string,
) => {
  prepare(sql: string): { run(...args: unknown[]): unknown };
  close(): void;
};

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.restoreAllMocks();
  storage.refuseOnce = false;
  storage.blockedPath = '';
});

async function signedIn(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const token = `${prefix}fixture-0123456789abcdef0123`;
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
  return {
    root,
    server,
    call,
    repository: new RestCorralRepository({ baseUrl: server.url, fetch: call }),
  };
}

it('requires a generation before dispatching manual copy removal', async () => {
  const { server, call, repository } = await signedIn('manual-generation');
  const created = await repository.createSession({ projectId: 'default', title: 'Review removal' });
  assert(created.ok);
  const remove = vi
    .spyOn(WorkspaceService.prototype, 'removeWorktree')
    .mockResolvedValue(undefined);
  try {
    const res = await call(
      server.url + '/api/v1/sessions/' + created.session.sessionId + '/worktree',
      { method: 'DELETE' },
    );
    expect(res.status).toBe(400);
    expect(remove).not.toHaveBeenCalled();
    expect((await repository.getSession(created.session.sessionId))?.title).toBe('Review removal');
  } finally {
    remove.mockRestore();
  }
});

it('deletes a session only after the confirmed copy generation, and a repeat is done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-session-delete-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  execFileSync('git', ['add', '.'], { cwd: original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: original,
  });
  const token = 'session-deletion-http-fixture-0123456789ab';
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
  const created = await repository.createSession({ projectId: 'default', title: 'Gone' });
  const other = await repository.createSession({ projectId: 'default', title: 'Stays' });
  assert(created.ok && other.ok);
  const sessionId = created.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const binding = readdirSync(join(root, 'copies')).find((name) => name !== 'checks');
  assert(binding);
  const copy = join(root, 'copies', binding, sessionId);
  writeFileSync(join(copy, 'dirty.txt'), 'dirty\n');
  const preview = await call(`${server.url}/api/v1/sessions/${sessionId}/deletion`);
  expect(preview.status).toBe(200);
  const body = (await preview.json()) as {
    revision: number;
    runs: number;
    workingCopy: {
      copyGeneration: number;
      lossConfirmation: string;
      git: { untracked: number } | null;
    } | null;
  };
  expect(body.revision).toBe(created.session.revision);
  expect(body.workingCopy?.copyGeneration).toBe(1);
  expect(body.workingCopy?.git?.untracked).toBeGreaterThan(0);
  expect(body.workingCopy?.lossConfirmation).toMatch(/^[0-9a-f]{64}$/);
  const remove = (payload: unknown) =>
    call(`${server.url}/api/v1/sessions/${sessionId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  const missingGeneration = await remove({ expectedRevision: body.revision });
  expect(missingGeneration.status).toBe(409);
  expect(((await missingGeneration.json()) as { error: { code: string } }).error.code).toBe(
    'REVISION_CONFLICT',
  );
  expect(existsSync(join(copy, 'dirty.txt'))).toBe(true);
  const wrongGeneration = await remove({ expectedRevision: body.revision, copyGeneration: 9 });
  expect(wrongGeneration.status).toBe(409);
  expect(existsSync(join(copy, 'dirty.txt'))).toBe(true);
  const db = new Database(join(root, 'workspace', '.corral-state', 'corral.db'));
  db.prepare(
    `INSERT INTO workspace_access
       (owner_kind, owner_id, session_id, worktree_key, copy_generation, writer, state, tree)
     VALUES ('user', 'op_hold', ?, ?, 1, 0, 'active', NULL)`,
  ).run(sessionId, realpathSync(copy));
  db.close();
  const held = await remove({ expectedRevision: body.revision, copyGeneration: 1 });
  expect(held.status, await held.clone().text()).toBe(409);
  expect((await repository.getSession(sessionId))?.sessionId).toBe(sessionId);
  expect(existsSync(join(copy, 'dirty.txt'))).toBe(true);
  const release = new Database(join(root, 'workspace', '.corral-state', 'corral.db'));
  release.prepare("DELETE FROM workspace_access WHERE owner_id='op_hold'").run();
  release.close();
  const removed = await remove({
    expectedRevision: body.revision,
    copyGeneration: 1,
    lossConfirmation: body.workingCopy?.lossConfirmation,
  });
  expect(removed.status, await removed.text()).toBe(204);
  expect(existsSync(copy)).toBe(false);
  expect(await repository.getSession(sessionId)).toBeNull();
  expect((await repository.getSession(other.session.sessionId))?.title).toBe('Stays');
  const again = await remove({ expectedRevision: body.revision, copyGeneration: 1 });
  expect(again.status).toBe(404);
  await repository.deleteSession(sessionId, { expectedRevision: body.revision, copyGeneration: 1 });
  await expect(
    repository.deleteSession(other.session.sessionId, { expectedRevision: body.revision + 1 }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await repository.getSession(other.session.sessionId))?.title).toBe('Stays');
});

it('refuses to delete a session while one of its runs is unfinished', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-session-open-'));
  const token = 'session-deletion-open-run-fixture-0123456789';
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
  const repository = new RestCorralRepository({ baseUrl: server.url, fetch: call });
  const created = await repository.createSession({ projectId: 'default', title: 'Busy' });
  assert(created.ok);
  const db = new Database(join(root, 'workspace', '.corral-state', 'corral.db'));
  db.prepare(
    `INSERT INTO runs
       (id, request_id, spec_hash, snapshot_json, status, last_seq, projection_json,
        started_at, project_id, session_id)
     VALUES ('run_open', 'request_open', 'hash', '{}', 'running', 0, '{}', ?, 'default', ?)`,
  ).run('2026-11-12T00:00:00.000Z', created.session.sessionId);
  db.close();
  const refused = await call(`${server.url}/api/v1/sessions/${created.session.sessionId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: created.session.revision }),
  });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
    'RUN_ALREADY_ACTIVE',
  );
  expect((await repository.getSession(created.session.sessionId))?.title).toBe('Busy');
});

it('refuses a late conflict at the record step and permits a newly confirmed deletion', async () => {
  const { server, call, repository } = await signedIn('corral-session-late-');
  const created = await repository.createSession({ projectId: 'default', title: 'Late start' });
  assert(created.ok);
  const { sessionId, revision } = created.session;
  const remove = () =>
    call(`${server.url}/api/v1/sessions/${sessionId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: revision }),
    });
  storage.refuseOnce = true;
  const refused = await remove();
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
    'RUN_ALREADY_ACTIVE',
  );
  expect((await repository.getSession(sessionId))?.title).toBe('Late start');
  expect((await remove()).status).toBe(204);
});

it.each(['running', 'awaiting_user'])(
  'protects a %s run from session archive and permits restore after it ends',
  async (status) => {
    const { root, server, call, repository } = await signedIn('corral-session-archive-');
    const created = await repository.createSession({
      projectId: 'default',
      title: 'Active conversation',
    });
    assert(created.ok);
    const { sessionId, revision } = created.session;
    const db = new Database(join(root, 'workspace', '.corral-state', 'corral.db'));
    try {
      db.prepare(
        `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
        projection_json, started_at, project_id, session_id)
       VALUES ('run_open', 'request_open', 'hash', '{}', ?, 0, '{}', '2026-11-12', 'default', ?)`,
      ).run(status, sessionId);
      const archive = (expectedRevision: number) =>
        call(`${server.url}/api/v1/sessions/${sessionId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ archived: true, expectedRevision }),
        });
      const refused = await archive(revision);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
      expect(await repository.getSession(sessionId)).toMatchObject({ archivedAt: null, revision });
      expect(await (await archive(revision + 1)).json()).toMatchObject({
        error: { code: 'REVISION_CONFLICT' },
      });
      expect(
        db
          .prepare("UPDATE runs SET status='succeeded' WHERE id='run_open' AND status=?")
          .run(status),
      ).toMatchObject({ changes: 1 });
      expect((await archive(revision)).status).toBe(200);
      const archived = await repository.getSession(sessionId);
      expect(archived?.archivedAt).toBeTruthy();
      assert(archived);
      expect(
        await repository.updateSession(sessionId, {
          archived: false,
          expectedRevision: archived.revision,
        }),
      ).toMatchObject({ ok: true });
      expect(await repository.getSession(sessionId)).toMatchObject({ archivedAt: null });
    } finally {
      db.close();
    }
  },
);

it.each(['retry', 'restart'])(
  'finishes pending checkpoint cleanup on %s after committing deletion',
  async (recovery) => {
    const { root, server, call, repository } = await signedIn('corral-pending-delete-');
    const created = await repository.createSession({ projectId: 'default', title: 'Checkpoints' });
    assert(created.ok);
    const { sessionId } = created.session;
    const preview = await repository.deletionPreview(sessionId);
    const directory = directCheckpointDirectory(join(root, 'copies'), sessionId);
    mkdirSync(directory, { recursive: true });
    const body = join(directory, 'snapshot');
    writeFileSync(body, 'pending');
    const remove = (expectedRevision = preview.revision) =>
      call(server.url + '/api/v1/sessions/' + sessionId, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision }),
      });
    storage.blockedPath = directory;
    expect((await remove()).status).toBe(503);
    expect(await repository.getSession(sessionId)).toBeNull();
    expect(existsSync(body)).toBe(true);
    storage.blockedPath = '';
    if (recovery === 'retry') {
      expect((await remove(preview.revision + 1)).status).toBe(409);
      expect(existsSync(body)).toBe(true);
      expect((await remove()).status).toBe(204);
      expect((await remove()).status).toBe(404);
    } else {
      await server.close();
      const reopened = await startCorralServer({
        workspace: join(root, 'workspace'),
        worktreeRoot: join(root, 'copies'),
        bootstrapToken: 'reopen-checkpoint-0123456789abcdef',
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        port: 0,
      });
      await reopened.close();
    }
    expect(existsSync(body)).toBe(false);
  },
);
