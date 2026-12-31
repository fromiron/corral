import { once } from 'node:events';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpSseTransport, RestCorralRepository } from '@corral/client';
import { waitForProjection } from '@corral/core';
import { openDatabase, openReadOnlyDatabase, STORAGE_SCHEMA_VERSION } from '@corral/storage-sqlite';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { V1_SCHEMA } from '../../../packages/storage-sqlite/src/schema.ts';
import { type CorralServer, startCorralServer } from '../src/index.ts';

const directories: string[] = [];
const servers: CorralServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const directory of directories.splice(0)) {
    if (!relative(resolve(tmpdir()), resolve(directory)).startsWith('corral-restart-'))
      throw new Error('Unexpected cleanup target');
    rmSync(directory, { recursive: true, force: true });
  }
});

async function start(gate?: Gate, workspace = mkdtempSync(join(tmpdir(), 'corral-restart-'))) {
  directories.push(workspace);
  const token = 'desktop-restart-verification-token';
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: token,
    worktreeRoot: join(workspace, 'worktrees'),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      ...(gate ? { beforeReply: () => gate.wait() } : {}),
    }),
  });
  servers.push(server);
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const headers = {
    origin: server.url,
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    'content-type': 'application/json',
  };
  const call: typeof fetch = (url, init = {}) =>
    fetch(url, { ...init, headers: { ...headers, ...init.headers } });
  return { server, headers, call, workspace };
}

it('update restart refuses active work, then closes only after its normal completion', async () => {
  const gate = new Gate();
  const { server, call } = await start(gate);
  try {
    const client = { baseUrl: server.url, fetch: call };
    const created = await new RestCorralRepository(client).createSession({
      projectId: 'default',
      title: 'Restart test',
    });
    if (!created.ok) throw new Error(created.message);
    const transport = new HttpSseTransport(client);
    const started = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_restart_test',
      sessionId: created.session.sessionId,
      brief: 'Write a note.',
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
    if (!started.runId) throw new Error('Run did not start');
    expect(await server.closeIfIdle()).toBe(false);
    expect((await call(`${server.url}/api/v1/health`)).status).toBe(200);
    gate.open();
    await waitForProjection(transport, started.runId, (value) => value.status === 'succeeded');
    expect(await server.closeIfIdle()).toBe(true);
    await expect(call(`${server.url}/api/v1/health`)).rejects.toThrow();
  } finally {
    gate.open();
  }
});

it('a pending HTTP mutation blocks restart before the route can start a Run', async () => {
  const { server, headers, call, workspace } = await start();
  const body = JSON.stringify({ name: 'Still accepting work', description: '' });
  const url = new URL(`${server.url}/api/v1/projects`);
  const pending = request(url, {
    method: 'POST',
    headers: { ...headers, expect: '100-continue', 'content-length': Buffer.byteLength(body) },
  });
  const continued = once(pending, 'continue');
  const response = new Promise<number>((done, reject) => {
    pending.once('response', (reply) => {
      reply.resume();
      reply.once('end', () => done(reply.statusCode ?? 0));
    });
    pending.once('error', reject);
  });
  pending.flushHeaders();
  await continued;
  expect(await server.closeIfIdle()).toBe(false);
  pending.end(body);
  expect(await response).toBe(201);
  expect((await call(`${server.url}/api/v1/projects`)).status).toBe(200);
  const storageVersion = server.desktopStorageVersion();
  expect(storageVersion).toBe(STORAGE_SCHEMA_VERSION);
  expect(await server.closeIfIdle(true)).toBe(true);
  const backups = join(workspace, '.corral-state', 'update-backups');
  const names = readdirSync(backups);
  expect(names).toHaveLength(1);
  const snapshot = join(backups, names[0] ?? '');
  expect(JSON.parse(readFileSync(join(snapshot, 'snapshot.json'), 'utf8'))).toMatchObject({
    wireSchemaVersion: '0.1',
    storageVersion,
  });
  const database = openReadOnlyDatabase(join(snapshot, 'corral.db'));
  try {
    expect(
      database.prepare('SELECT name FROM projects WHERE name=?').get('Still accepting work'),
    ).toEqual({ name: 'Still accepting work' });
  } finally {
    database.close();
  }
});

it('a failed pre-update backup restores server admission and permits a later clean restart', async () => {
  const { server, call, workspace } = await start();
  const blocked = join(workspace, '.corral-state', 'update-backups');
  writeFileSync(blocked, 'A file prevents creating the backup directory.');
  await expect(server.closeIfIdle(true)).rejects.toThrow();
  const created = await call(`${server.url}/api/v1/projects`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Work after deferred update', description: '' }),
  });
  expect(created.status).toBe(201);
  expect(await (await call(`${server.url}/api/v1/projects`)).json()).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'Work after deferred update' })]),
  );
  rmSync(blocked);
  expect(await server.closeIfIdle(true)).toBe(true);
});

it('restores a pre-update v1 snapshot into a separate workspace and upgrades only the copy', async () => {
  const { server, call, workspace } = await start();
  const original = new RestCorralRepository({ baseUrl: server.url, fetch: call });
  const created = await original.createSession({
    projectId: 'default',
    title: 'Saved before upgrade',
  });
  if (!created.ok) throw new Error(created.message);
  const session = await original.getSession(created.session.sessionId);
  expect(session).toMatchObject(created.session);
  const state = join(workspace, '.corral-state');
  const config = JSON.stringify({ schemaVersion: '0.1' });
  writeFileSync(join(state, 'config.json'), config);
  const db = openDatabase(join(state, 'corral.db'));
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec(V1_SCHEMA);
    const originalObject = legacy.prepare('SELECT 1 FROM sqlite_schema WHERE name=?');
    const additions = db
      .prepare<[], { name: string; remove: string }>(`
      SELECT name, printf('DROP %s IF EXISTS "%w"', type, name) AS remove FROM sqlite_schema
      WHERE type IN ('table','index') AND sql IS NOT NULL ORDER BY rowid DESC`)
      .all();
    for (const { name, remove } of additions) if (!originalObject.get(name)) db.exec(remove);
    db.pragma('user_version = 1');
  } finally {
    legacy.close();
    db.close();
  }
  expect(server.desktopStorageVersion()).toBe(1);
  expect(await server.closeIfIdle(true)).toBe(true);
  const backups = join(state, 'update-backups');
  const snapshot = join(backups, readdirSync(backups)[0] ?? '');
  const metadata = JSON.parse(readFileSync(join(snapshot, 'snapshot.json'), 'utf8'));
  expect(metadata).toMatchObject({ storageVersion: 1, wireSchemaVersion: '0.1' });
  expect(readFileSync(join(snapshot, 'config.json'), 'utf8')).toBe(config);

  const recovery = join(workspace, 'recovery');
  const target = join(recovery, '.corral-state');
  mkdirSync(target, { recursive: true });
  for (const name of ['config.json', 'corral.db'])
    copyFileSync(join(snapshot, name), join(target, name));
  writeFileSync(join(target, 'workspace-id'), metadata.workspaceId);
  const restored = await start(undefined, recovery);
  expect(restored.server.desktopStorageVersion()).toBe(STORAGE_SCHEMA_VERSION);
  const repo = new RestCorralRepository({ baseUrl: restored.server.url, fetch: restored.call });
  expect(await repo.getSession(created.session.sessionId)).toEqual(session);
  expect(() => openReadOnlyDatabase(join(snapshot, 'corral.db'))).toThrow(/writable.*upgrade/i);
});
