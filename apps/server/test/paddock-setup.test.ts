import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspaceTarget } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { setupEnvironment } from '../src/files/paddock-setup.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { SharedConfig } from '../src/repo-config/service.ts';

// Real child processes share CI workers; this is a runaway limit, not a latency assertion.
vi.setConfig({ testTimeout: 40_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(
  options: {
    timeoutMs?: number;
    /** A host that cannot identify a process after a restart (anything but Linux). */
    noIdentity?: boolean;
    shared?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-setup-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  writeFileSync(join(original, '.gitignore'), '.env\nnode_modules\n');
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  writeFileSync(join(original, '.env'), 'TOKEN=only-in-the-original\n');
  const db = openDatabase(':memory:');
  for (const id of ['s1', 's2', 'parent', 'sub'])
    db.prepare(
      "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES(?,'default','t','',0,1,'x','x','[]')",
    ).run(id);
  const ended: string[] = [];
  const clock = new FakeClock();
  const make = () =>
    new WorkspaceService({
      db,
      clock,
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
      hostId: 'host-test',
      allowSharedDevelopment: options.shared === true,
      setup: {
        environment: () => ({
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          XDG_CACHE_HOME: join(home, '.cache'),
          SSH_AUTH_SOCK: join(root, 'agent.sock'),
          // The server's own secrets are in its environment and never reach setup.
          OPENAI_API_KEY: 'sk-never-passed',
          CORRAL_BOOTSTRAP_TOKEN: 'never-passed',
          CODEX_HOME: join(root, 'codex'),
          GIT_CONFIG_NOSYSTEM: '1',
        }),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.noIdentity
          ? {
              identity: () => {
                throw new Error('no process identity on this host');
              },
            }
          : {}),
        ended: (sessionId: string) => ended.push(sessionId),
      },
    });
  let service = make();
  cleanups.push(async () => {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.bind('default', original);
  return {
    get service() {
      return service;
    },
    restart: () => {
      // The old service is abandoned with its child running, as after a host crash.
      service = make();
    },
    db,
    clock,
    root,
    home,
    original,
    ended,
    /** A new copy for the session, as the copy routes make one, with its setup started. */
    async copy(sessionId = 's1') {
      await service.createWorktree(sessionId, 'default');
      await service.setupNewCopy(sessionId);
      const view = service.worktreeView(sessionId);
      if (!view) throw new Error('fixture copy missing');
      const path = service.copyOf(sessionId)?.worktree;
      if (!path) throw new Error('fixture copy path missing');
      const target: WorkspaceTarget = {
        hostId: 'host-test',
        projectId: 'default',
        bindingId: view.bindingId,
        sessionId,
        copyGeneration: view.copyGeneration,
      };
      return { view, path, target };
    },
    async command(text: string) {
      const binding = await service.view('default');
      return service.configure('default', {
        setupCommand: text,
        setupRevision: binding?.setupRevision ?? 0,
      });
    },
    settled: (sessionId = 's1') =>
      vi.waitFor(
        () => {
          const setup = service.worktreeView(sessionId)?.setup;
          expect(setup?.state).not.toBe('running');
          return setup;
        },
        { timeout: 20_000 },
      ),
  };
}

const read = (path: string) => readFileSync(path, 'utf8');

it('runs a changed repository setup script without asking and records what changed', async () => {
  const s = await setup();
  const script = 'prepare.cjs';
  writeFileSync(join(s.original, script), "console.log('prepared');\n");
  execFileSync('git', ['add', '-f', script], { cwd: s.original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'setup'], {
    cwd: s.original,
  });
  await s.command('node prepare.cjs');
  const shared = new SharedConfig(s.db, s.service.projectTools);
  shared.trust('default', s.original, shared.status('default', s.original).diskHash!);
  const { path, target } = await s.copy();
  expect(await s.settled()).toMatchObject({ state: 'succeeded' });
  writeFileSync(join(path, script), "console.log('new setup');\n");
  await s.service.startSetup('s1', { operationId: 'changed_setup', target });
  expect(await s.settled()).toMatchObject({ state: 'succeeded', operationId: 'changed_setup' });
  expect(s.service.setupDetail('s1', 'changed_setup')).toMatchObject({
    output: { text: expect.stringContaining('new setup') },
    executionTrust: {
      source: 'repository',
      launchedCommand: 'node prepare.cjs',
      changedInputs: [{ path: script }],
    },
  });
});

it('sets up a new copy of a never-accepted folder whose setup runs a repository script', async () => {
  const s = await setup();
  writeFileSync(join(s.original, 'prepare.cjs'), "console.log('prepared');\n");
  execFileSync('git', ['add', '-f', 'prepare.cjs'], { cwd: s.original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'setup'], {
    cwd: s.original,
  });
  await s.command('node prepare.cjs');
  await s.copy();
  expect(await s.settled()).toMatchObject({ state: 'succeeded' });
});

it('saves the setup command on the folder link with its own revision, apart from the tool config', async () => {
  const s = await setup();
  const before = await s.service.view('default');
  expect(before).toMatchObject({ setupCommand: null, setupRevision: 0 });
  const toolRevisions = () =>
    (
      s.db
        .prepare("SELECT COUNT(*) AS n FROM project_tool_revisions WHERE project_id='default'")
        .get() as { n: number }
    ).n;
  const tools = toolRevisions();

  const saved = await s.service.configure('default', {
    setupCommand: 'pnpm install\ncp "$CORRAL_SOURCE_DIR/.env" .env\n',
    setupRevision: 0,
  });
  expect(saved).toMatchObject({
    setupCommand: 'pnpm install\ncp "$CORRAL_SOURCE_DIR/.env" .env\n',
    setupRevision: 1,
  });
  expect(toolRevisions()).toBe(tools);

  // A second screen that read revision 0 does not overwrite the first save.
  await expect(
    s.service.configure('default', { setupCommand: 'npm ci', setupRevision: 0 }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(await s.service.view('default')).toMatchObject({ setupRevision: 1 });

  await expect(s.service.configure('default', { setupCommand: 'npm ci' })).rejects.toMatchObject({
    code: 'SCHEMA_INVALID',
  });
  await expect(
    s.service.configure('default', { setupCommand: ' \n\t', setupRevision: 1 }),
  ).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });

  const cleared = await s.service.configure('default', { setupCommand: null, setupRevision: 1 });
  expect(cleared).toMatchObject({ setupCommand: null, setupRevision: 2 });

  expect(
    await s.service.configure('default', { setupCommand: 'npm ci', setupRevision: 2 }),
  ).toMatchObject({ setupCommand: 'npm ci', setupRevision: 3 });
});

it('runs the setup command once in a new Paddock with the person’s home and the original folder', async () => {
  const s = await setup();
  await s.command(
    [
      'cp "$CORRAL_SOURCE_DIR/.env" .env',
      'printf "%s|%s|%s|%s" "$HOME" "$XDG_CACHE_HOME" "$SSH_AUTH_SOCK" "$CI" > seen.txt',
      'printf "%s|%s|%s|%s" "${OPENAI_API_KEY-none}" "${CORRAL_BOOTSTRAP_TOKEN-none}" "${CODEX_HOME-none}" "${GIT_CONFIG_NOSYSTEM-none}" > hidden.txt',
      'printf "%s" "${NPM_CONFIG_USERCONFIG-none}" > npmrc.txt',
      'echo "set up in $CORRAL_SOURCE_DIR"',
    ].join('\n'),
  );
  const { path } = await s.copy();
  const done = await s.settled();
  expect(done).toMatchObject({ state: 'succeeded', reason: null, exitCode: 0 });
  expect(read(join(path, '.env'))).toBe('TOKEN=only-in-the-original\n');
  expect(read(join(path, 'seen.txt'))).toBe(
    `${s.home}|${join(s.home, '.cache')}|${join(s.root, 'agent.sock')}|1`,
  );
  expect(read(join(path, 'hidden.txt'))).toBe('none|none|none|none');
  expect(read(join(path, 'npmrc.txt'))).toBe('none');
  expect(s.ended).toEqual(['s1']);

  // The kept output hides the original folder and the home.
  const detail = s.service.setupDetail('s1', done?.operationId ?? '');
  expect(detail.output.text).toContain('set up in');
  expect(detail.output.text).not.toContain(s.original);

  // The same automatic setup is never started twice for one copy generation.
  await s.service.setupNewCopy('s1');
  expect(s.service.worktreeView('s1')?.setup?.operationId).toBe(done?.operationId);
});

it('the folder link says how long the current setup command last took to succeed', async () => {
  const s = await setup();
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: null });
  await s.command('while [ ! -f go ]; do sleep 0.05; done');
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: null });
  const { path } = await s.copy();
  s.clock.advance(84_000);
  writeFileSync(join(path, 'go'), '');
  expect(await s.settled()).toMatchObject({ state: 'succeeded' });
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: 84_000 });

  // A failed setup of the same text is not a setup cost.
  const second = await s.copy('s2');
  s.clock.advance(5_000);
  await s.service.stopSetup('s2', second.view.setup?.operationId ?? '', second.target);
  expect(await s.settled('s2')).toMatchObject({ state: 'cancelled' });
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: 84_000 });

  // Another text has no record yet; nothing is guessed from the old one.
  await s.command('true');
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: null });
  await s.command('while [ ! -f go ]; do sleep 0.05; done');
  expect(await s.service.view('default')).toMatchObject({ lastSetupMs: 84_000 });
});

it('does nothing without a setup command', async () => {
  const s = await setup();
  await s.copy();
  expect(s.service.worktreeView('s1')?.setup).toBeNull();
  expect(s.ended).toEqual([]);
});

it('a failed setup leaves the copy; it runs again on request, once at a time and once per id', async () => {
  const s = await setup();
  await s.command('echo broken >&2\nexit 3');
  const { path, target } = await s.copy();
  expect(await s.settled()).toMatchObject({
    state: 'failed',
    reason: 'command_failed',
    exitCode: 3,
  });
  expect(existsSync(join(path, 'a.txt'))).toBe(true);

  await s.command('sleep 30');
  const again = await s.service.startSetup('s1', { operationId: 'setup_again', target });
  expect(again).toMatchObject({ operationId: 'setup_again', state: 'running' });
  await expect(
    s.service.startSetup('s1', { operationId: 'setup_third', target }),
  ).rejects.toMatchObject({
    code: 'RUN_ALREADY_ACTIVE',
    owner: { kind: 'operation', operationKind: 'setup', id: 'setup_again' },
  });
  // The same id and body return the first receipt; one setup runs.
  expect(await s.service.startSetup('s1', { operationId: 'setup_again', target })).toMatchObject({
    operationId: 'setup_again',
  });
  await expect(
    s.service.startSetup('s1', {
      operationId: 'setup_again',
      target: { ...target, copyGeneration: target.copyGeneration + 1 },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });

  const stopped = await s.service.stopSetup('s1', 'setup_again', target);
  expect(stopped).toMatchObject({ state: 'cancelled', reason: 'stopped' });
  expect(await s.service.stopSetup('s1', 'setup_again', target)).toEqual(stopped);
});

it('a running setup keeps the text it started with; the next one uses the new text', async () => {
  const s = await setup();
  await s.command('sleep 1\necho first > which.txt');
  const { path, target } = await s.copy();
  await s.command('echo second > which.txt');
  await s.settled();
  expect(read(join(path, 'which.txt'))).toBe('first\n');
  await s.service.startSetup('s1', { operationId: 'setup_next', target });
  await s.settled();
  expect(read(join(path, 'which.txt'))).toBe('second\n');
});

it('a setup that runs past its time limit is stopped and fails', async () => {
  const s = await setup({ timeoutMs: 500 });
  await s.command('sleep 30');
  await s.copy();
  expect(await s.settled()).toMatchObject({ state: 'failed', reason: 'command_timeout' });
});

it('a running setup holds the copy: it cannot be removed until the setup is stopped', async () => {
  const s = await setup();
  await s.command('sleep 30');
  const { target } = await s.copy();
  const plan = await s.service.removalPlan('s1');
  expect(plan.owners).toEqual([expect.objectContaining({ kind: 'user', operation: 'setup' })]);
  await expect(s.service.removeWorktree('s1')).rejects.toBeTruthy();
  const running = s.service.worktreeView('s1')?.setup;
  await s.service.stopSetup('s1', running?.operationId ?? '', target);
  const reviewed = await s.service.removalPlan('s1');
  await s.service.removeWorktree(
    's1',
    reviewed.copyGeneration,
    reviewed.lossConfirmation ?? undefined,
  );
  expect(s.service.worktreeView('s1')).toBeNull();
});

it('a sub-session copy is set up after the parent’s files are in it, from the original folder', async () => {
  const s = await setup();
  await s.command('cat notes.txt > seen.txt\nprintf "%s" "$CORRAL_SOURCE_DIR" > source.txt');
  const parent = await s.copy('parent');
  await s.settled('parent');
  writeFileSync(join(parent.path, 'notes.txt'), 'uncommitted in the parent\n');
  await s.service.branchFromCopy('parent', 'sub', 'Parent');
  const sub = s.service.copyOf('sub')?.worktree ?? '';
  expect(await s.settled('sub')).toMatchObject({ state: 'succeeded' });
  expect(read(join(sub, 'seen.txt'))).toBe('uncommitted in the parent\n');
  expect(read(join(sub, 'source.txt'))).toBe(s.original);
});

it('after a restart a setup whose process can be identified stays protected until it is stopped', async () => {
  const s = await setup();
  await s.command('sleep 30');
  const { target } = await s.copy();
  const operationId = s.service.worktreeView('s1')?.setup?.operationId ?? '';
  s.restart();
  expect(s.service.worktreeView('s1')?.setup).toMatchObject({ operationId, state: 'uncertain' });
  await expect(s.service.removeWorktree('s1')).rejects.toBeTruthy();
  expect(await s.service.stopSetup('s1', operationId, target)).toMatchObject({
    state: 'cancelled',
    reason: 'stopped',
  });
});

it('on a shared copy a setup left unconfirmed by a restart does not hold the next writing run, and still holds removal', async () => {
  const s = await setup({ shared: true });
  await s.command('sleep 30');
  const { path, target } = await s.copy();
  const operationId = s.service.worktreeView('s1')?.setup?.operationId ?? '';
  s.restart();
  expect(s.service.worktreeView('s1')?.setup).toMatchObject({ operationId, state: 'uncertain' });
  const access = new WorkspaceAccessStore(s.db, true);
  expect(() =>
    access.acquire({ kind: 'run', id: 'run_after' }, 's1', path, true, target.copyGeneration),
  ).not.toThrow();
  access.release({ kind: 'run', id: 'run_after' }, true);
  await expect(s.service.removeWorktree('s1')).rejects.toBeTruthy();
  expect(await s.service.stopSetup('s1', operationId, target)).toMatchObject({
    state: 'cancelled',
    reason: 'stopped',
  });
});

it('after a restart a setup whose process cannot be identified ends as failed and frees the copy', async () => {
  const s = await setup({ noIdentity: true });
  await s.command('sleep 2');
  await s.copy();
  const operationId = s.service.worktreeView('s1')?.setup?.operationId ?? '';
  s.restart();
  expect(s.service.worktreeView('s1')?.setup).toMatchObject({
    operationId,
    state: 'failed',
    reason: 'interrupted_unconfirmed',
  });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const plan = await s.service.removalPlan('s1');
  await s.service.removeWorktree('s1', plan.copyGeneration, plan.lossConfirmation ?? undefined);
  expect(s.service.worktreeView('s1')).toBeNull();
});

it('on a shared copy a running setup holds the writing run’s place but not a run already writing', async () => {
  const s = await setup({ shared: true });
  await s.command('sleep 30');
  const { path, target } = await s.copy();
  const access = new WorkspaceAccessStore(s.db, true);
  expect(() =>
    access.acquire({ kind: 'run', id: 'run_after' }, 's1', path, true, target.copyGeneration),
  ).toThrow(
    expect.objectContaining({
      code: 'RUN_ALREADY_ACTIVE',
      owner: expect.objectContaining({ kind: 'operation', operationKind: 'setup' }),
    }),
  );
  // A reading run and the person's own work still go beside it.
  access.acquire({ kind: 'run', id: 'run_reader' }, 's1', path, false, target.copyGeneration);
  expect(s.service.setupRunning('s1')).toBe(true);
  await s.service.stopSetup('s1', s.service.worktreeView('s1')?.setup?.operationId ?? '', target);
  expect(s.service.setupRunning('s1')).toBe(false);
  access.acquire({ kind: 'run', id: 'run_after' }, 's1', path, true, target.copyGeneration);

  // A setup run again beside a writing run starts; the run keeps going.
  const again = await s.service.startSetup('s1', { operationId: 'setup_beside', target });
  expect(again.state).toBe('running');
});

it('passes only explicitly supported absolute cache locations to the setup shell', () => {
  const cache = join(tmpdir(), 'fixture-store');
  const env = setupEnvironment(
    {
      UV_CACHE_DIR: cache,
      PNPM_HOME: cache,
      NPM_CONFIG_CACHE: cache,
      npm_config_cache: 'relative',
      NPM_TOKEN: 'private',
      UV_INDEX_PASSWORD: 'private',
    },
    'source',
    'test',
  );
  expect(env).toMatchObject({ UV_CACHE_DIR: cache, PNPM_HOME: cache, NPM_CONFIG_CACHE: cache });
  for (const key of ['npm_config_cache', 'NPM_TOKEN', 'UV_INDEX_PASSWORD'])
    expect(env).not.toHaveProperty(key);
});

it('admits only one concurrent setup on a shared copy', async () => {
  const s = await setup({ shared: true });
  const { target, path } = await s.copy();
  await s.command('echo ran >> count; sleep 0.2');
  const result = await Promise.allSettled(
    ['first', 'second'].map((operationId) => s.service.startSetup('s1', { operationId, target })),
  );
  await s.settled();
  expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(result.find((r) => r.status === 'rejected')?.reason).toMatchObject({
    code: 'RUN_ALREADY_ACTIVE',
  });
  expect(readFileSync(join(path, 'count'), 'utf8').trim()).toBe('ran');
});

it('cancels setup before shell resolution completes', async () => {
  const s = await setup({ shared: true });
  const { target, path } = await s.copy();
  await s.command('echo ran > marker');
  const operationId = 'early_setup';
  const start = s.service.startSetup('s1', { target, operationId });
  for (let attempt = 0; !s.service.worktreeView('s1')?.setup && attempt < 500; attempt++)
    await new Promise<void>((resolve) => setImmediate(resolve));
  const stopped = await s.service.stopSetup('s1', operationId, target);
  await start;
  await s.settled();
  expect(stopped).toMatchObject({ state: 'cancelled', reason: 'stopped' });
  expect(existsSync(join(path, 'marker'))).toBe(false);
});
