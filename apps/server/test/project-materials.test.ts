import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { spawnOwnedProcess } from '../src/processes/owned-process.ts';
import { ProjectClones } from '../src/projects/clones.ts';
import { ProjectMaterials } from '../src/projects/materials.ts';
import { registerProjectRoutes } from '../src/projects/routes.ts';

const roots: string[] = [];
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-project-test-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('explicit material snapshots survive edit, deletion and restart', () => {
  const root = temp();
  const store = new ProjectMaterials(root);
  const first = store.save('project_a', {
    name: 'Instructions',
    kind: 'instructions',
    text: 'Read carefully',
  });
  const snapshot = store.attachment('project_a', first.id, 1);
  expect(snapshot.text).toBe('Read carefully');
  expect(() => store.save('project_a', { ...first, text: 'stale', expectedRevision: 0 })).toThrow();
  store.save('project_a', { ...first, text: 'Updated', expectedRevision: 1 });
  store.remove('project_a', first.id, 2);
  expect(store.list('project_a')).toEqual([]);
  expect(new ProjectMaterials(root).attachment('project_a', first.id, 1)).toEqual(snapshot);
  expect(() => store.attachment('project_b', first.id, 1)).toThrow();
});

it('actual clone refuses overwrite and stays separate from project trust', async () => {
  const root = temp();
  const source = temp();
  execFileSync('git', ['init', '-q'], { cwd: source });
  writeFileSync(join(source, 'hello.txt'), 'hello\n');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial'],
    { cwd: source },
  );
  const store = new ProjectClones(root);
  const destination = join(root, 'checkout');
  const started = store.start({ commandId: 'clone_test', source, destination });
  expect(store.start({ commandId: 'clone_test', source, destination }).id).toBe(started.id);
  const completed = await store.wait(started.id);
  expect(completed.state).toBe('completed');
  expect(completed.cleanupConfirmed).toBe(true);
  expect(readFileSync(join(destination, 'hello.txt'), 'utf8')).toBe('hello\n');
  expect(() => store.start({ commandId: 'clone_other', source, destination })).toThrow(/exists/);
  expect(existsSync(join(destination, '.git'))).toBe(true);
}, 30000);

it('returns the destination refusal over HTTP before creating a clone operation', async () => {
  const root = temp();
  const app = Fastify();
  registerProjectRoutes(app, { root, repository: { listProjects: async () => [] } });
  const file = join(root, 'occupied');
  writeFileSync(file, 'mine');
  try {
    for (const [destination, status, code] of [
      [file, 409, 'GIT_CLONE_DESTINATION_EXISTS'],
      [join(file, 'checkout'), 422, 'GIT_CLONE_DESTINATION_UNWRITABLE'],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/project-clones',
        payload: {
          commandId: 'private_command',
          source: 'https://example.invalid/org/repo',
          destination,
        },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ error: { code, message: expect.any(String) } });
      expect(response.body).not.toContain(root);
    }
    expect((await app.inject('/api/v1/project-clones')).json()).toEqual({ operations: [] });
    expect(readFileSync(file, 'utf8')).toBe('mine');
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/v1/project-clones',
      payload: {
        commandId: 'not_found',
        source: join(root, 'absent'),
        destination: join(root, 'copy'),
      },
    });
    expect(accepted.statusCode).toBe(200);
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/project-clones',
      payload: {
        commandId: 'not_found',
        source: join(root, 'absent'),
        destination: join(root, 'other'),
      },
    });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toEqual({
      code: 'IDEMPOTENCY_CONFLICT',
      message: expect.any(String),
    });
    expect(changed.body).not.toContain(root);
    expect(existsSync(join(root, 'other'))).toBe(false);
    await vi.waitFor(
      async () => {
        const [operation] = (await app.inject('/api/v1/project-clones')).json().operations;
        expect(operation).toMatchObject({
          state: 'failed',
          partialDirectory: true,
          cleanupConfirmed: true,
          error: {
            code: 'GIT_CLONE_REPOSITORY_NOT_FOUND',
            detail: { phase: 'clone', exitCode: 128 },
          },
        });
        expect(JSON.stringify(operation.error)).not.toContain(root);
        expect(operation).not.toHaveProperty('directoryIdentity');
        expect(operation).not.toHaveProperty('requestHash');
      },
      { timeout: 10_000 },
    );
  } finally {
    await app.close();
  }
});

it.each([
  [
    "fatal: could not read Username for 'https://secret.invalid': terminal prompts disabled",
    'GIT_CLONE_AUTH_REQUIRED',
  ],
  ['git@secret.invalid: Permission denied (publickey).', 'GIT_CLONE_AUTH_REQUIRED'],
  ["fatal: repository '/private/source' does not exist", 'GIT_CLONE_REPOSITORY_NOT_FOUND'],
  ['remote: Repository not found.', 'GIT_CLONE_REPOSITORY_NOT_FOUND'],
  [
    'ssh: Could not resolve hostname secret.invalid: Name or service not known',
    'GIT_CLONE_NETWORK_FAILED',
  ],
  [
    "fatal: could not create work tree dir '/private/place': Permission denied",
    'GIT_CLONE_DESTINATION_UNWRITABLE',
  ],
  ['remote: an unexpected private diagnostic', 'GIT_CLONE_FAILED'],
])(
  'classifies a Git clone failure and retains only redacted details (%s)',
  async (diagnostic, code) => {
    const root = temp();
    const stderr = new PassThrough();
    const child = new ChildProcess();
    child.stderr = stderr;
    const store = new ProjectClones(root, { spawn: () => child, newId: () => 'fixed' });
    const input = {
      commandId: 'private_command',
      source: join(root, 'absent-private-repo'),
      destination: join(root, 'copy'),
    };
    const operation = store.start(input);
    const done = store.wait(operation.id);
    const offset = Math.floor(diagnostic.length / 2);
    stderr.write('remote: bearer PRIVATE_CREDENTIAL_AND_ARGUMENTS\n');
    stderr.write(diagnostic.slice(0, offset));
    stderr.end(diagnostic.slice(offset));
    child.emit('close', 128);
    const result = await done;
    expect(result).toMatchObject({
      id: 'clone_fixed',
      state: 'failed',
      partialDirectory: true,
      cleanupConfirmed: true,
      error: { code, detail: { phase: 'clone', exitCode: 128, diagnostic: expect.any(String) } },
    });
    for (const forbidden of [
      'secret.invalid',
      '/private/',
      'PRIVATE_CREDENTIAL',
      'unexpected private diagnostic',
      input.source,
      input.commandId,
    ])
      expect(JSON.stringify([result.error, result.progress])).not.toContain(forbidden);
    expect(store.start(input)).toEqual(result);
    expect(new ProjectClones(root).get(operation.id).error).toEqual(result.error);
  },
);

it('reports a vanished clone working directory when spawning the installed Git returns ENOENT', async () => {
  const root = temp();
  const parent = mkdtempSync(join(root, 'destination-'));
  const store = new ProjectClones(root, {
    spawn(executable, args = [], options = {}) {
      renameSync(parent, parent + '-moved');
      return spawn(executable, args, options);
    },
  });
  const op = store.start({
    commandId: 'vanished',
    source: join(root, 'local-source'),
    destination: join(parent, 'copy'),
  });
  const failed = await store.wait(op.id);
  expect(failed).toMatchObject({
    state: 'failed',
    error: {
      code: 'GIT_CLONE_DESTINATION_UNWRITABLE',
      detail: { phase: 'clone', exitCode: null, diagnostic: 'ENOENT' },
    },
  });
  expect(JSON.stringify(failed.error)).not.toContain(parent);
});

it('distinguishes an unavailable Git executable and a timed-out process from a person cancelling', async () => {
  const root = temp();
  let child = new ChildProcess();
  let expire = () => {};
  const store = new ProjectClones(root, {
    spawn: () => child,
    timers: {
      after: (_ms, callback) => {
        expire = callback;
        return () => {};
      },
    },
  });
  const start = (name: string) =>
    store.start({
      commandId: name,
      source: join(root, 'absent-private-repo'),
      destination: join(root, name),
    });
  const missing = start('missing');
  child.emit('error', Object.assign(new Error('private spawn diagnostic'), { code: 'ENOENT' }));
  expect(await store.wait(missing.id)).toMatchObject({
    state: 'failed',
    error: { code: 'GIT_NOT_INSTALLED' },
  });
  child = new ChildProcess();
  const slow = start('slow');
  expire();
  child.emit('close', null);
  expect(await store.wait(slow.id)).toMatchObject({
    state: 'failed',
    cleanupConfirmed: true,
    error: { code: 'GIT_CLONE_TIMEOUT' },
  });
});

it('URL credentials are refused before any destination is created', () => {
  const root = temp();
  const store = new ProjectClones(root);
  const destination = join(root, 'checkout');
  expect(() =>
    store.start({ commandId: 'bad', source: 'https://user:secret@example.com/repo', destination }),
  ).toThrow(/credential/);
  expect(existsSync(destination)).toBe(false);
});

it('an empty repository clones without creating an initial commit', async () => {
  const root = temp();
  const source = temp();
  execFileSync('git', ['init', '-q'], { cwd: source });
  const store = new ProjectClones(root);
  const destination = join(root, 'empty');
  const op = store.start({ commandId: 'empty_clone', source, destination });
  expect((await store.wait(op.id)).state).toBe('completed');
  expect(() =>
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: destination, stdio: 'pipe' }),
  ).toThrow();
}, 30000);

it('cancellation confirms process cleanup before removing only its partial directory', async () => {
  const root = temp();
  const source = temp();
  execFileSync('git', ['init', '-q'], { cwd: source });
  const store = new ProjectClones(root);
  const destination = join(root, 'partial');
  const started = store.start({ commandId: 'cancel_test', source, destination });
  expect(() =>
    store.start({ commandId: 'cancel_test', source, destination: join(root, 'other') }),
  ).toThrow();
  store.cancel(started.id);
  const cancelled = await store.wait(started.id);
  expect(cancelled.state).toBe('cancelled');
  expect(cancelled.error?.code).toBe('GIT_CLONE_CANCELLED');
  expect(cancelled.cleanupConfirmed).toBe(true);
  expect(existsSync(destination)).toBe(true);
  await store.removePartial(started.id);
  expect(existsSync(destination)).toBe(false);
}, 30000);

it('refuses checkout if a file appeared during clone transfer', async () => {
  const root = temp();
  const source = temp();
  const destination = join(root, 'copy');
  execFileSync('git', ['init', '-q'], { cwd: source });
  writeFileSync(join(source, 'a.txt'), 'tracked');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: source,
  });
  const store = new ProjectClones(root, {
    spawn(...args) {
      if (args[1]?.includes('read-tree')) writeFileSync(join(destination, 'a.txt'), 'unsaved');
      return spawnOwnedProcess(...args);
    },
  });
  try {
    const started = store.start({ commandId: 'collision', source, destination });
    expect((await store.wait(started.id)).state).toBe('failed');
    expect(readFileSync(join(destination, 'a.txt'), 'utf8')).toBe('unsaved');
  } finally {
    await store.close();
  }
});
