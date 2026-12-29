import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceTarget } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { changeProject, projectTasks } from '../src/project-lifecycle.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

// Real child processes share CI workers; this is a runaway limit, not a latency assertion.
vi.setConfig({ testTimeout: 40_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

async function setup(scripts: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'corral-tasks-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  const port = await freePort();
  writeFileSync(
    join(original, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      scripts: {
        serve: 'node server.js',
        prepare: "node -e \"require('fs').writeFileSync('prepared','x')\"",
        ...scripts,
      },
    }),
  );
  writeFileSync(
    join(original, 'server.js'),
    `require('http').createServer((q,s)=>s.end('hello from task')).listen(${port},'127.0.0.1',()=>console.log('listening ${port} http://localhost:${port}/'));\n`,
  );
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default','t','',0,1,'x','x','[]')",
  ).run();
  const make = () =>
    new WorkspaceService({
      db,
      clock: new FakeClock(),
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
      hostId: 'host-test',
    });
  let service = make();
  cleanups.push(async () => {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.bind('default', original);
  const view = await service.createWorktree('s1', 'default');
  const target: WorkspaceTarget = {
    hostId: 'host-test',
    projectId: 'default',
    bindingId: view.bindingId,
    sessionId: 's1',
    copyGeneration: view.copyGeneration,
  };
  const copy = service.copyOf('s1')?.worktree;
  if (!copy) throw new Error('fixture copy missing');
  const output = async (operationId: string, text: string) =>
    vi.waitFor(() => expect(service.taskOutput('s1', operationId, 0)?.text ?? '').toContain(text), {
      timeout: 15_000,
    });
  return {
    get service() {
      return service;
    },
    restart: () => {
      // The old service is abandoned with its child running, as after a host crash.
      service = make();
    },
    db,
    root,
    copy,
    port,
    target,
    output,
  };
}

/** A real connection to the port, as the preview proxy makes before attesting. */
async function connection(port: number): Promise<Socket> {
  const socket = connect(port, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('error', reject);
  });
  cleanups.push(() => {
    socket.destroy();
  });
  return socket;
}

it.each([
  [0, 'succeeded'],
  [1, 'failed'],
] as const)('records a script that exits %i as %s', async (exitCode, state) => {
  const { service, target } = await setup({ check: `exit ${exitCode}` });
  const operationId = 'task_check';
  await service.startTask('s1', { operationId, target, script: 'check' });
  const task = await vi.waitUntil(
    async () =>
      (await service.tasks('s1')).find(
        (item) => item.operationId === operationId && item.state !== 'running',
      ),
    { timeout: 10_000 },
  );
  expect(task).toMatchObject({ state, exitCode, cleanupConfirmed: true });
});

it('lists scripts without running them, runs one on request, attests its port and stops it', async () => {
  const s = await setup();
  const candidates = await s.service.taskCandidates('s1');
  expect(candidates).toMatchObject({
    packageManager: 'npm',
    scripts: expect.arrayContaining([{ name: 'serve', command: 'node server.js' }]),
  });
  // Discovery is not execution: the prepare script did not run.
  expect(existsSync(join(s.copy, 'prepared'))).toBe(false);
  await expect(
    s.service.startTask('s1', { operationId: 'task_missing', target: s.target, script: 'nope' }),
  ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });

  const started = await s.service.startTask('s1', {
    operationId: 'task_serve',
    target: s.target,
    script: 'serve',
  });
  expect(started).toMatchObject({ operationId: 'task_serve', script: 'serve', state: 'running' });
  await s.output('task_serve', `listening ${s.port}`);
  expect((await s.service.tasks('s1')).map((task) => [task.operationId, task.state])).toEqual([
    ['task_serve', 'running'],
  ]);
  expect(s.service.previewCandidates.list('s1')).toMatchObject([
    {
      ownerKind: 'task',
      ownerId: 'task_serve',
      ownerLabel: 'serve',
      port: s.port,
      copyGeneration: s.target.copyGeneration,
    },
  ]);
  const socket = await connection(s.port);
  await vi.waitFor(
    async () => {
      expect(
        await s.service.attestCommandConnection('s1', 'task_serve', s.port, socket.localPort ?? 0),
      ).toBe(true);
    },
    { timeout: 10_000 },
  );

  // Another process's port is not this task's.
  const otherPort = await freePort();
  const other = spawn(process.execPath, [
    '-e',
    `require('net').createServer(()=>{}).listen(${otherPort},'127.0.0.1')`,
  ]);
  cleanups.push(() => {
    other.kill('SIGKILL');
  });
  await vi.waitFor(async () => {
    const probe = await connection(otherPort);
    expect(probe.localPort).toBeGreaterThan(0);
  });
  const foreign = await connection(otherPort);
  expect(
    await s.service.attestCommandConnection('s1', 'task_serve', otherPort, foreign.localPort ?? 0),
  ).toBe(false);

  // Strict mode: while the task holds the copy, a save is refused; after stop it goes through.
  const read = await s.service.readDocument('s1', 'a.txt');
  const save = (operationId: string) =>
    s.service.changeDocument('s1', {
      kind: 'save',
      operationId,
      target: s.target,
      path: 'a.txt',
      baseHash: read.version?.sha256 ?? hash('one\n'),
      text: 'two\n',
      editVersion: 1,
    });
  await expect(save('save_blocked')).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
  const stopped = await s.service.stopTask('s1', 'task_serve');
  expect(s.service.previewCandidates.list('s1')).toEqual([]);
  expect(stopped).toMatchObject({ state: 'cancelled', cleanupConfirmed: true });
  expect(await save('save_after')).toMatchObject({ state: 'succeeded' });
});

it('a check runs from its snapshot while a task holds the copy', async () => {
  const s = await setup();
  await s.service.configure('default', {
    ...checkVersion(await s.service.view('default')),
    verifyCommands: [
      {
        id: 'ok',
        name: 'OK',
        argv: [process.execPath, '--version'],
        timeoutMs: 10000,
      },
    ],
  });
  await s.service.startTask('s1', { operationId: 'task_a', target: s.target, script: 'serve' });
  await s.output('task_a', 'listening');
  const id = await s.service.verify('s1', 'default', 'ok');
  expect(await s.service.waitVerification(id)).toMatchObject({ state: 'completed' });
  await s.service.stopTask('s1', 'task_a');
});

it('after a restart, a task whose process group is gone is settled and frees the copy', async () => {
  const s = await setup();
  await s.service.startTask('s1', { operationId: 'task_r', target: s.target, script: 'serve' });
  await s.output('task_r', 'listening');
  const pid = (await s.service.tasks('s1'))[0]?.pid;
  expect(pid).toBeGreaterThan(0);
  const original = s.service.previewCandidates;
  const [observed] = original.list('s1');
  if (!observed) throw new Error('Missing task port before restart');
  const selected = {
    candidateId: observed.id,
    ownerKind: observed.ownerKind,
    copyGeneration: observed.copyGeneration,
  };
  s.restart();
  expect(s.service.previewCandidates.list('s1')).toEqual([]);
  expect(() => s.service.previewCandidates.require('s1', selected)).toThrow();
  // The process is still alive: the receipt stays unconfirmed and keeps the writer.
  expect((await s.service.tasks('s1'))[0]).toMatchObject({ state: 'uncertain' });
  process.kill(-(pid as number), 'SIGKILL');
  await vi.waitFor(
    async () => expect((await s.service.tasks('s1'))[0]).toMatchObject({ state: 'cancelled' }),
    { timeout: 15_000 },
  );
  await expect.poll(() => original.list('s1')).toEqual([]);
  expect(() => original.require('s1', selected)).toThrow();
  // The writer was returned.
  expect(
    await s.service.startTask('s1', {
      operationId: 'task_again',
      target: s.target,
      script: 'serve',
    }),
  ).toMatchObject({ state: 'running' });
  await s.output('task_again', 'listening');
  await s.service.stopTask('s1', 'task_again');
});

it('a session without a working copy has no task candidates, not an error', async () => {
  const s = await setup();
  await s.service.removeWorktree('s1');
  expect(await s.service.taskCandidates('s1')).toEqual({ packageManager: null, scripts: [] });
  expect(await s.service.tasks('s1')).toEqual([]);
});

it('reads only bounded project scripts, without launching a manager or changing the task launcher', async () => {
  const s = await setup({ test: 'echo original' });
  const root = join(s.root, 'original');
  const path = join(root, 'package.json');
  const write = (scripts: Record<string, string>, packageManager?: string) =>
    writeFileSync(path, JSON.stringify({ scripts, packageManager }));
  const read = () => s.service.checkCandidates('default');
  const empty = (reason: string) => ({
    bindingId: s.target.bindingId,
    checksRevision: 0,
    packageManager: null,
    candidates: [],
    reason,
  });
  const launches = vi.fn();
  const processes = channel('child_process.spawn');
  processes.subscribe(launches);
  try {
    write(
      {
        lint: 'eslint .',
        'test:ci': 'vitest run',
        'test:coverage': 'vitest --run --coverage',
        'test:interactive': 'vitest',
        'test:local': 'vitest src',
        'build:preview': 'vite preview',
        'test:watch': 'vitest',
        'test:dev': 'vitest run',
        'lint:fix': 'eslint .',
        'check=bad': 'echo',
        'test:\nextra': 'echo',
        'test:\u2028bad': 'echo',
        'test:serve': 'node app',
        'check:ci': 'pnpm run deploy',
        'build:ci': 'npm publish',
        'lint:ci': 'eslint --fix .',
        'test:unit': 'jest --watchAll',
        'build:prod': 'prettier --write src',
        'test:release': 'jest',
        test: 'jest',
        pretest: 'pnpm deploy',
        build: 'tsc',
        postbuild: 'npm run release',
        typecheck: 'tsc --noEmit',
        check: 'vitest --watch',
        start: 'node app',
      },
      'bun@1.2.0',
    );
    expect(await read()).toEqual({
      bindingId: s.target.bindingId,
      checksRevision: 0,
      packageManager: 'bun',
      candidates: ['lint', 'test:ci', 'test:coverage', 'typecheck'].map((name) => ({
        name,
        argv: ['bun', 'run', name],
      })),
    });
    write({ test: 'echo one' });
    expect(await read()).toEqual(empty('manager_ambiguous'));
    writeFileSync(join(root, 'yarn.lock'), '');
    expect(await read()).toMatchObject({
      packageManager: 'yarn',
      candidates: [{ name: 'test', argv: ['yarn', 'run', 'test'] }],
    });
    write({ test: 'echo one' }, 'unknown@4');
    expect(await read()).toEqual(empty('manager_ambiguous'));
    write({ test: 'echo one' }, 'pnpm@12.2.1');
    expect(await read()).toEqual(empty('manager_ambiguous'));
    writeFileSync(join(root, 'pnpm-lock.yaml'), '');
    write({ test: 'echo one' });
    expect(await read()).toEqual(empty('manager_ambiguous'));
    rmSync(join(root, 'pnpm-lock.yaml'));
    rmSync(join(root, 'yarn.lock'));
    writeFileSync(join(root, 'package-lock.json'), '');
    writeFileSync(join(root, 'npm-shrinkwrap.json'), '');
    write(
      Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`test:unit-${i}`, 'jest --ci'])),
    );
    expect((await read()).candidates).toHaveLength(10);
    write({ test: 'x'.repeat(512 * 1024) });
    expect(await read()).toEqual(empty('manifest_unavailable'));
    writeFileSync(
      path,
      Buffer.concat([Buffer.from('{"scripts":{"test":"'), Buffer.of(0xff), Buffer.from('"}}')]),
    );
    expect(await read()).toEqual(empty('manifest_unavailable'));
    rmSync(path);
    symlinkSync(join(s.copy, 'package.json'), path);
    expect(await read()).toEqual(empty('manifest_unavailable'));
    expect(launches).not.toHaveBeenCalled();
    expect(s.service.projectTools.latest('default')).toBeNull();
  } finally {
    processes.unsubscribe(launches);
  }
  expect(await s.service.taskCandidates('s1')).toMatchObject({
    packageManager: 'npm',
    scripts: expect.arrayContaining([{ name: 'test', command: 'echo original' }]),
  });
});

it('cancels an admitted task while resolving its shell', async () => {
  const s = await setup();
  const command = {
    type: 'define_task' as const,
    commandId: 'project_task',
    name: 'create',
    command: 'echo ran > marker',
    expectedRevision: projectTasks(s.db, 'default')!.revision,
  };
  expect(changeProject(s.db, new FakeClock(), 'default', command).ok).toBe(true);
  const operationId = 'early_stop';
  const start = s.service.startTask('s1', {
    operationId,
    script: command.name,
    target: s.target,
    projectTaskId: command.commandId,
  });
  const stop = await s.service.stopTask('s1', operationId);
  await start;
  await s.service.previewProcessCompletion(operationId, 's1', 'task');
  expect(stop).toMatchObject({ state: 'cancelled', cleanupConfirmed: true });
  expect(existsSync(join(s.copy, 'marker'))).toBe(false);
});

it('replays manual system checks and refuses another command with the same operation ID', async () => {
  const s = await setup();
  s.service.configureProjectTools('default', 0, {
    checks: ['one', 'two'].map((id) => ({
      id,
      name: id,
      argv: [process.execPath, '--version'],
      timeoutMs: 5000,
    })),
    lspServers: [],
  });
  const verify = (command: string) => s.service.verify('s1', 'default', command, 'manual_check');
  const first = await verify('one');
  await s.service.waitVerification(first);
  expect(await verify('one')).toBe(first);
  await expect(verify('two')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(s.service.verifications('s1', null)).toHaveLength(1);
  expect(s.service.verifications('s1', null)[0]).not.toHaveProperty('executionTrust');
});
