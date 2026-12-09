import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { PreviewCandidateList } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import { startCorralServer } from '../src/index.ts';

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });

it('a task started over HTTP is previewed through its owned port, then stopped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-task-http-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  const foreign = createServer((socket) => socket.resume());
  await new Promise<void>((resolve) => foreign.listen(0, '127.0.0.1', resolve));
  const address = foreign.address();
  assert(address && typeof address === 'object');
  cleanups.push(() => new Promise<void>((resolve) => foreign.close(() => resolve())));
  const port = await freePort();
  writeFileSync(
    join(original, 'package.json'),
    JSON.stringify({ scripts: { dev: 'node server.js' } }),
  );
  writeFileSync(
    join(original, 'server.js'),
    `require('http').createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('<h1>hello from task</h1>')}).listen(${port},'127.0.0.1',()=>console.log('ready http://localhost:${port}/ http://localhost:${address.port}/'));\n`,
  );
  execFileSync('git', ['add', '.'], { cwd: original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: original,
  });
  const token = 'user-tasks-http-fixture-0123456789abcdef';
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
  await workspaces.configure('default', { trusted: true });
  const created = await repository.createSession({ projectId: 'default', title: 'Tasks' });
  assert(created.ok);
  const sessionId = created.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const document = await workspaces.readDocument(sessionId, 'server.js');

  const listed = await workspaces.tasks(sessionId);
  expect(listed.candidates.scripts).toEqual([{ name: 'dev', command: 'node server.js' }]);
  expect(listed.tasks).toEqual([]);
  const path = server.url + '/api/v1/projects/default/tasks';
  const before = await call(path);
  expect(before.status).toBe(200);
  const initial = (await before.json()) as { revision: number; tasks: unknown[] };
  expect(initial.tasks).toEqual([]);
  const definition = {
    commandId: 'define_person_task',
    expectedRevision: initial.revision,
    name: 'dev',
    command: 'echo person-defined-task',
  };
  const define = async () => {
    const r = await call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(definition),
    });
    expect(r.ok).toBe(true);
    return (await r.json()) as {
      task: { taskId: string; name: string; command: string };
      revision: number;
    };
  };
  const added = await define();
  expect(await define()).toEqual(added);
  expect(await (await call(path)).json()).toEqual({
    revision: added.revision,
    tasks: [added.task],
  });
  expect((await workspaces.tasks(sessionId)).tasks).toHaveLength(0);
  expect(JSON.parse(readFileSync(join(original, 'package.json'), 'utf8')).scripts).toEqual({
    dev: 'node server.js',
  });
  const other = await repository.createProject({ name: 'Other' });
  assert(other.ok);
  expect(
    await (
      await call(server.url + '/api/v1/projects/' + other.project.projectId + '/tasks')
    ).json(),
  ).toMatchObject({ tasks: [] });
  const foreignTask = await call(
    server.url + '/api/v1/projects/' + other.project.projectId + '/tasks',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...definition,
        commandId: 'foreign_task',
        expectedRevision: other.project.revision,
      }),
    },
  );
  expect(foreignTask.ok).toBe(true);
  await expect(
    workspaces.startTask(sessionId, {
      operationId: 'foreign_start',
      target: document.target,
      script: 'dev',
      projectTaskId: 'foreign_task',
    }),
  ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  expect((await workspaces.tasks(sessionId)).candidates.projectTasks).toEqual([added.task]);
  const launch = {
    operationId: 'manual_project_task',
    target: document.target,
    script: 'dev',
    projectTaskId: added.task.taskId,
  };
  await workspaces.startTask(sessionId, launch);
  await vi.waitFor(
    async () =>
      expect(
        (await workspaces.tasks(sessionId)).tasks.find((t) => t.operationId === launch.operationId)
          ?.state,
      ).toBe('succeeded'),
    { timeout: 10000 },
  );
  expect((await workspaces.taskOutput(sessionId, launch.operationId)).text).toContain(
    'person-defined-task',
  );
  expect((await workspaces.startTask(sessionId, launch)).state).toBe('succeeded');
  const previews = `${server.url}/api/v1/sessions/${sessionId}/previews`;
  const events = await call(`${previews}/events`, { signal: AbortSignal.timeout(30000) });
  if (!events.body) throw new Error('Missing preview events');
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  cleanups.unshift(() => reader.cancel());
  let pending = '';
  const snapshot = async () => {
    while (!pending.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Preview events ended');
      pending += value;
    }
    const end = pending.indexOf('\n\n');
    const frame = pending.slice(0, end);
    pending = pending.slice(end + 2);
    expect(frame).toMatch(/^event: workspace\.preview\ndata: /);
    return PreviewCandidateList.parse(JSON.parse(frame.slice(frame.indexOf('data: ') + 6)));
  };
  expect(await snapshot()).toEqual({ candidates: [] });
  const db = openDatabase(join(root, 'workspace', '.corral', 'corral.db'));
  try {
    const receipts = new WorkbenchOperations(db, new FakeClock());
    const terminalId = 'terminal_private_id';
    receipts.admit(
      {
        operationId: terminalId,
        target: document.target,
        kind: 'terminal',
        requestHash: 'terminal',
      },
      join(root, 'copies', document.target.bindingId, sessionId),
    );
    for (const reason of ['terminal_active', 'terminal_cleanup_unconfirmed']) {
      const blocked = await call(`${server.url}/api/v1/sessions/${sessionId}/worktree/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId: 'task_http', target: document.target, script: 'dev' }),
      });
      expect(blocked.status).toBe(409);
      const payload = await blocked.json();
      expect(payload).toEqual({
        error: { code: 'RUN_ALREADY_ACTIVE', reason, message: expect.any(String) },
      });
      expect(JSON.stringify(payload)).not.toContain(terminalId);
      expect(receipts.get('task_http')).toBeUndefined();
      if (reason === 'terminal_active') receipts.finish(terminalId, 'uncertain', {});
    }
    receipts.reconcileTerminal(terminalId, {});
  } finally {
    db.close();
  }
  const task = await workspaces.startTask(sessionId, {
    operationId: 'task_http',
    target: document.target,
    script: 'dev',
  });
  expect(task).toMatchObject({ state: 'running', script: 'dev' });
  await vi.waitFor(
    async () =>
      expect((await workspaces.taskOutput(sessionId, 'task_http')).text).toContain('ready'),
    { timeout: 15_000 },
  );
  await snapshot();
  const detected = await snapshot();
  const [candidate, unowned] = detected.candidates;
  assert(candidate && unowned);
  expect(candidate).toMatchObject({
    ownerId: 'task_http',
    ownerKind: 'task',
    port,
    copyGeneration: document.target.copyGeneration,
  });
  expect(await (await call(`${previews}/candidates`)).json()).toEqual(detected);
  const openCandidate = (selected = candidate) =>
    call(previews, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        candidateId: selected.id,
        copyGeneration: selected.copyGeneration,
        ownerKind: selected.ownerKind,
      }),
    });
  expect(unowned.port).toBe(address.port);
  const denied = await openCandidate(unowned);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ code: 'CAPABILITY_DENIED' });
  const opened = await openCandidate();
  expect(opened.status).toBe(201);
  expect(await opened.json()).toMatchObject({ operationId: 'task_http', port, state: 'ready' });
  const preview = await call(`${server.url}/api/v1/sessions/${sessionId}/previews`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operationId: 'task_http', port }),
  });
  expect(preview.status).toBe(201);
  const view = (await preview.json()) as { leaseId: string; url: string; state: string };
  expect(view.state).toBe('ready');
  // The proxy answers only the preview's own credential, as the Studio frame sends it.
  expect((await fetch(view.url)).status).toBe(403);
  const target = await server.desktopPreviewTarget(sessionId, view.leaseId);
  if (!target) throw new Error('The ready preview has no desktop target.');
  expect(await (await fetch(target.url, { headers: target.headers })).text()).toContain(
    'hello from task',
  );
  expect(await workspaces.stopTask(sessionId, 'task_http')).toMatchObject({ state: 'cancelled' });
  expect(await (await call(`${previews}/candidates`)).json()).toEqual({ candidates: [] });
  let current = await snapshot();
  while (current.candidates.length) current = await snapshot();
  const late = await openCandidate();
  expect(late.status).toBe(403);
  expect(await late.json()).toMatchObject({ code: 'CAPABILITY_DENIED' });
});
