import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { GitWriteCommand, WorkspaceTarget } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import * as gitProcess from '../src/files/git.ts';
import { WorkspaceService } from '../src/files/service.ts';
import * as gitWrite from '../src/files/user-git-write.ts';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import * as pty from '../src/processes/pty-session.ts';

// Real Git subprocesses share CI workers; this is a runaway limit, not a latency assertion.
vi.setConfig({ testTimeout: 30_000 });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A trusted project cloned from a local bare remote, with one managed copy. */
async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-git-remote-'));
  const home = join(root, 'home');
  execFileSync('mkdir', ['-p', home]);
  vi.stubEnv('HOME', home);
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=f@e.test', ...args], {
      cwd,
      env,
    })
      .toString()
      .trim();
  const remote = join(root, 'remote.git');
  const seed = join(root, 'seed');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main', seed);
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'first');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-q', 'origin', 'main');
  const original = join(root, 'original');
  git(root, 'clone', '-q', remote, original);
  git(original, 'config', 'user.name', 'Person');
  git(original, 'config', 'user.email', 'person@example.test');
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
  const status = () => service.gitStatus({ kind: 'session', id: 's1' });
  const expectOf = async () => {
    const current = await status();
    return { head: current.head.oid, indexHash: current.indexHash };
  };
  let counter = 0;
  const run = async (body: Record<string, unknown>) =>
    service.changeGit('s1', {
      operationId: `op_${++counter}`,
      target,
      expect: await expectOf(),
      ...body,
    } as GitWriteCommand);
  /** A commit made in the copy itself, through the P13 path. */
  const commitFile = async (name: string, text: string) => {
    writeFileSync(join(copy, name), text);
    await run({
      kind: 'stage',
      paths: [name],
      workingHashes: [
        (await status()).entries.find((entry) => entry.path === name)?.workingHash ?? null,
      ],
    });
    return run({ kind: 'commit', message: `edit ${name}`, staged: [name], runHooks: false });
  };
  /** Someone else pushes to the remote. */
  const pushElsewhere = (name: string) => {
    const other = join(root, `other-${name}`);
    git(root, 'clone', '-q', remote, other);
    writeFileSync(join(other, name), 'elsewhere\n');
    git(other, 'add', '.');
    git(other, 'commit', '-qm', `elsewhere ${name}`);
    git(other, 'push', '-q', 'origin', 'HEAD:main');
  };
  return {
    get service() {
      return service;
    },
    openService: make,
    restart: async () => {
      await service.dispose();
      service = make();
    },
    db,
    root,
    remote,
    original,
    copy,
    target,
    status,
    expectOf,
    run,
    commitFile,
    pushElsewhere,
    git,
  };
}

it('starts the copy on its own branch, makes another, switches, fetches, fast-forwards and pushes', async () => {
  const s = await setup();
  const start = await s.status();
  expect(start.head).toMatchObject({ detached: false, branch: expect.stringMatching(/^corral\//) });
  expect(start.remotes).toEqual(['origin']);
  expect(await s.run({ kind: 'branch', name: 'feature/one' })).toMatchObject({
    kind: 'git.branch',
    state: 'succeeded',
  });
  const attached = await s.status();
  expect(attached.head).toMatchObject({
    branch: 'feature/one',
    detached: false,
    oid: start.head.oid,
  });
  expect(attached.branches).toEqual(expect.arrayContaining(['feature/one', 'main']));
  // The original keeps its own branch and index.
  expect(s.git(s.original, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');

  await s.commitFile('b.txt', 'bee\n');
  expect(
    await s.run({ kind: 'push', remote: 'origin', branch: 'feature/one', runHooks: false }),
  ).toMatchObject({ kind: 'git.push', state: 'succeeded' });
  expect(s.git(s.remote, 'rev-parse', 'refs/heads/feature/one')).toBe(
    s.git(s.copy, 'rev-parse', 'HEAD'),
  );

  s.pushElsewhere('c.txt');
  expect(await s.run({ kind: 'fetch', remote: 'origin' })).toMatchObject({ state: 'succeeded' });
  // Back to a fresh branch at origin/main, then fast-forward it.
  s.git(s.original, 'branch', 'track', 'refs/remotes/origin/main~1');
  expect(await s.run({ kind: 'switch', branch: 'track' })).toMatchObject({ state: 'succeeded' });
  expect((await s.status()).head.branch).toBe('track');
  expect(await s.run({ kind: 'pull', remote: 'origin', branch: 'main' })).toMatchObject({
    kind: 'git.pull',
    state: 'succeeded',
  });
  expect(s.git(s.copy, 'rev-parse', 'HEAD')).toBe(s.git(s.remote, 'rev-parse', 'refs/heads/main'));
});

it('establishes the upstream on the first successful push and preserves an existing upstream', async () => {
  const s = await setup();
  const branch = s.git(s.copy, 'branch', '--show-current');
  const push = { kind: 'push', remote: 'origin', branch, runHooks: true } as const;
  expect((await s.status()).head.upstream).toBeNull();
  await s.commitFile('publish.txt', 'ready\n');
  const hook = join(s.original, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  expect(await s.run(push)).toMatchObject({ state: 'failed' });
  expect((await s.status()).head.upstream).toBeNull();
  rmSync(hook);
  const command = {
    ...push,
    operationId: 'publish_with_upstream',
    expect: await s.expectOf(),
    target: s.target,
  };
  const receipt = await s.service.changeGit('s1', command);
  expect(receipt).toMatchObject({ state: 'succeeded' });
  expect(s.git(s.copy, 'rev-parse', '--symbolic-full-name', '@{upstream}')).toBe(
    `refs/remotes/origin/${branch}`,
  );
  await s.restart();
  const afterRestart = await s.status();
  expect(afterRestart.head.upstream).toEqual({ name: `origin/${branch}`, ahead: 0, behind: 0 });
  expect(afterRestart.pushRemotes).toEqual([
    { remote: 'origin', defaultBranch: 'main', firstPushCommitCount: null },
  ]);
  s.git(s.copy, 'branch', '--set-upstream-to=origin/main', branch);
  expect(await s.service.changeGit('s1', command)).toEqual(receipt);
  expect(await s.run(push)).toMatchObject({ state: 'succeeded' });
  expect((await s.status()).head.upstream).toMatchObject({
    name: 'origin/main',
    ahead: 1,
    behind: 0,
  });
});

it('counts a first push to a cached default branch even when another branch contains the commits', async () => {
  const s = await setup();
  s.git(s.original, 'switch', '-q', '-c', 'other-worktree');
  s.git(s.copy, 'switch', '-q', 'main');
  s.git(s.copy, 'branch', '--unset-upstream');
  s.git(s.copy, 'commit', '--allow-empty', '-qm', 'shared commit');
  s.git(s.copy, 'push', '-q', 'origin', 'HEAD:refs/heads/other/topic');
  const shared = await s.status();
  expect(shared.head.upstream).toBeNull();
  expect
    .soft(shared.pushRemotes)
    .toEqual([{ remote: 'origin', defaultBranch: 'main', firstPushCommitCount: 1 }]);
  s.git(s.copy, 'commit', '--allow-empty', '-qm', 'local commit');
  expect((await s.status()).pushRemotes).toEqual([
    { remote: 'origin', defaultBranch: 'main', firstPushCommitCount: 2 },
  ]);
});

it('counts only local-side commits when a first-push destination is ahead or diverged', async () => {
  const s = await setup();
  const branch = s.git(s.copy, 'branch', '--show-current');
  s.pushElsewhere('remote.txt');
  s.git(s.remote, 'branch', branch, 'main');
  s.git(s.copy, 'fetch', '-q', 'origin');
  const behind = await s.status();
  expect(behind.head.upstream).toBeNull();
  expect(behind.pushRemotes?.[0]?.firstPushCommitCount).toBe(0);
  s.git(s.copy, 'commit', '--allow-empty', '-qm', 'diverged local commit');
  s.git(s.copy, 'push', '-q', 'origin', 'HEAD:refs/heads/other/topic');
  const diverged = await s.status();
  expect(diverged.head.upstream).toBeNull();
  expect(diverged.pushRemotes?.[0]?.firstPushCommitCount).toBe(1);
  expect(await s.run({ kind: 'push', remote: 'origin', branch, runHooks: false })).toMatchObject({
    state: 'failed',
    result: { reason: 'non_fast_forward' },
  });
});

it('counts first-push commits against all cached branches of each remote without contacting it', async () => {
  const s = await setup();
  s.git(s.copy, 'remote', 'add', 'fork', s.remote);
  s.git(s.copy, 'fetch', '-q', 'fork', 'refs/heads/main:refs/remotes/fork/main');
  s.git(s.copy, 'remote', 'add', 'unfetched', s.remote);
  expect((await s.status()).pushRemotes).toContainEqual(
    expect.objectContaining({ remote: 'origin', firstPushCommitCount: 0 }),
  );
  s.git(s.copy, 'commit', '--allow-empty', '-qm', 'known on another origin branch');
  s.git(s.copy, 'push', '-q', 'origin', 'HEAD:refs/heads/other/topic');
  s.git(s.copy, 'commit', '--allow-empty', '-qm', 'local only');
  const marker = join(s.root, 'contacted-remote');
  writeFileSync(
    join(s.root, 'git-remote-corralstatuscheck'),
    `#!/bin/sh\ntouch "${marker}"\nexit 1\n`,
    { mode: 0o755 },
  );
  vi.stubEnv('PATH', `${s.root}${delimiter}${process.env.PATH}`);
  for (const remote of ['origin', 'fork', 'unfetched'])
    s.git(s.copy, 'remote', 'set-url', remote, 'corralstatuscheck::offline');
  const status = await s.status();
  expect(status.pushRemotes).toEqual([
    expect.objectContaining({ remote: 'fork', firstPushCommitCount: 2 }),
    { remote: 'origin', firstPushCommitCount: 1, defaultBranch: 'main' },
    { remote: 'unfetched', firstPushCommitCount: null, defaultBranch: null },
  ]);
  expect(existsSync(marker)).toBe(false);
  s.git(s.copy, 'switch', '-q', '--detach');
  expect((await s.status()).pushRemotes?.map((remote) => remote.firstPushCommitCount)).toEqual([
    null,
    null,
    null,
  ]);
  s.git(s.copy, 'switch', '-q', '--orphan', 'unborn-push');
  expect((await s.status()).pushRemotes?.map((remote) => remote.firstPushCommitCount)).toEqual([
    null,
    null,
    null,
  ]);
});

it('reads a remote default by its local symbolic ref and distinguishes unknown and no remotes', async () => {
  const s = await setup();
  s.git(s.copy, 'push', '-q', 'origin', 'HEAD:refs/heads/release/stable');
  s.git(s.remote, 'symbolic-ref', 'HEAD', 'refs/heads/release/stable');
  s.git(s.copy, 'remote', 'set-head', 'origin', '--auto');
  s.git(s.remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  expect((await s.status()).pushRemotes).toEqual([
    { remote: 'origin', defaultBranch: 'release/stable', firstPushCommitCount: 0 },
  ]);
  s.git(s.copy, 'remote', 'set-head', 'origin', '--delete');
  expect((await s.status()).pushRemotes).toEqual([
    { remote: 'origin', defaultBranch: null, firstPushCommitCount: 0 },
  ]);
  s.git(s.copy, 'remote', 'remove', 'origin');
  expect((await s.status()).pushRemotes).toEqual([]);
  const run = gitProcess.git;
  vi.spyOn(gitProcess, 'git').mockImplementation((root, args, options) =>
    args.length === 1 && args[0] === 'remote'
      ? Promise.reject(new gitProcess.GitError('remote listing unavailable', 128))
      : run(root, args, options),
  );
  const partial = await s.status();
  expect(partial.head.oid).toBe(s.git(s.copy, 'rev-parse', 'HEAD'));
  expect(partial).not.toHaveProperty('pushRemotes');
});

it('refuses non-fast-forward, bad names, a branch checked out elsewhere, an unknown remote and a dirty switch', async () => {
  const s = await setup();
  expect(await s.run({ kind: 'branch', name: 'bad..name' })).toMatchObject({
    state: 'failed',
    result: { code: 'SCHEMA_INVALID' },
  });
  // main is checked out in the original.
  expect(await s.run({ kind: 'switch', branch: 'main' })).toMatchObject({
    state: 'failed',
    result: { reason: 'branch_in_use' },
  });
  await s.run({ kind: 'branch', name: 'work' });
  await s.commitFile('b.txt', 'mine\n');
  s.pushElsewhere('c.txt');
  expect(await s.run({ kind: 'fetch', remote: 'origin' })).toMatchObject({ state: 'succeeded' });
  const head = s.git(s.copy, 'rev-parse', 'HEAD');
  expect(await s.run({ kind: 'pull', remote: 'origin', branch: 'main' })).toMatchObject({
    state: 'failed',
    result: { reason: 'non_fast_forward' },
  });
  expect(s.git(s.copy, 'rev-parse', 'HEAD')).toBe(head);
  // The remote branch moved past this copy; pushing is refused, never forced.
  expect(
    await s.run({ kind: 'push', remote: 'origin', branch: 'work', runHooks: false }),
  ).toMatchObject({ state: 'succeeded' });
  const pushed = s.git(s.copy, 'rev-parse', 'HEAD');
  s.git(s.copy, 'update-ref', 'refs/heads/work', 'HEAD~1');
  s.git(s.copy, 'reset', '-q', '--hard');
  await s.commitFile('e.txt', 'diverged\n');
  expect(
    await s.run({ kind: 'push', remote: 'origin', branch: 'work', runHooks: false }),
  ).toMatchObject({ state: 'failed', result: { reason: 'non_fast_forward' } });
  expect(s.git(s.remote, 'rev-parse', 'refs/heads/work')).toBe(pushed);
  expect(await s.run({ kind: 'fetch', remote: 'nowhere' })).toMatchObject({
    state: 'failed',
    result: { reason: 'remote_unavailable' },
  });
  // A remote that refuses the push.
  const hook = join(s.remote, 'hooks', 'pre-receive');
  writeFileSync(hook, '#!/bin/sh\necho "no pushes today" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  await s.run({ kind: 'branch', name: 'fresh' });
  expect(
    await s.run({ kind: 'push', remote: 'origin', branch: 'fresh', runHooks: false }),
  ).toMatchObject({ state: 'failed' });
  // Tracked changes block a switch.
  s.git(s.original, 'branch', 'other', 'refs/remotes/origin/main');
  writeFileSync(join(s.copy, 'a.txt'), 'edited\n');
  expect(await s.run({ kind: 'switch', branch: 'other' })).toMatchObject({
    state: 'failed',
    result: { reason: 'dirty_tree' },
  });
  expect((await s.status()).head.branch).toBe('fresh');
});

it('a push whose receipt was not recorded is read back from the remote after a restart', async () => {
  const s = await setup();
  await s.run({ kind: 'branch', name: 'once' });
  await s.commitFile('b.txt', 'bee\n');
  const command: GitWriteCommand = {
    kind: 'push',
    operationId: 'lost_push',
    target: s.target,
    expect: await s.expectOf(),
    remote: 'origin',
    branch: 'once',
    runHooks: false,
  };
  vi.spyOn(WorkbenchOperations.prototype, 'finish').mockImplementation(() => {
    throw new Error('disk full');
  });
  await expect(s.service.changeGit('s1', command)).rejects.toMatchObject({
    code: 'STORAGE_UNAVAILABLE',
  });
  vi.restoreAllMocks();
  await s.restart();
  expect(await s.service.changeGit('s1', command)).toMatchObject({ state: 'succeeded' });
  expect(s.git(s.remote, 'rev-parse', 'refs/heads/once')).toBe(s.git(s.copy, 'rev-parse', 'HEAD'));
});

it('an active terminal writer blocks a switch', async () => {
  const s = await setup();
  await s.run({ kind: 'branch', name: 'busy' });
  s.git(s.original, 'branch', 'free', 'refs/remotes/origin/main');
  const ops = new WorkbenchOperations(
    // The same database the service uses.
    (s.service as unknown as { db: ConstructorParameters<typeof WorkbenchOperations>[0] }).db,
    new FakeClock(),
  );
  ops.admit(
    { operationId: 'terminal_x', target: s.target, kind: 'terminal', requestHash: 'h' },
    s.copy,
  );
  await expect(s.run({ kind: 'switch', branch: 'free' })).rejects.toMatchObject({
    code: 'RUN_ALREADY_ACTIVE',
  });
  expect((await s.status()).head.branch).toBe('busy');
});

async function rebaseFixture(
  options: { terminal?: boolean; conflict?: boolean; unpublishedCommit?: boolean } = {},
) {
  const s = await setup();
  const branch = 'topic';
  s.git(s.copy, 'switch', '-qc', branch);
  const file = options.conflict ? 'a.txt' : 'topic.txt';
  writeFileSync(join(s.copy, file), 'topic\n');
  s.git(s.copy, 'add', file);
  s.git(s.copy, 'commit', '-qm', 'topic');
  s.git(s.copy, 'push', '-q', 'origin', branch);
  const before = s.git(s.copy, 'rev-parse', 'HEAD');
  if (options.unpublishedCommit) {
    writeFileSync(join(s.copy, 'local.txt'), 'local\n');
    s.git(s.copy, 'add', 'local.txt');
    s.git(s.copy, 'commit', '-qm', 'local before rebase');
  }
  const beforeHead = s.git(s.copy, 'rev-parse', 'HEAD');
  writeFileSync(join(s.original, 'a.txt'), 'new base\n');
  s.git(s.original, 'commit', '-qam', 'new base');
  const basis = async (operationId: string) => {
    const state = await s.service.gitSequence('s1');
    return {
      operationId,
      target: s.target,
      expect: { head: state.head, indexHash: state.indexHash },
      workingTreeHash: state.workingTreeHash,
      sequenceIdentity: state.sequence?.identity ?? null,
    };
  };
  if (options.terminal) s.git(s.copy, 'rebase', 'main');
  else {
    const result = await s.service.changeGitSequence('s1', {
      kind: 'rebase',
      ...(await basis('rebase_topic')),
      branch: 'main',
      branchCommit: s.git(s.original, 'rev-parse', 'HEAD'),
      runHooks: false,
    });
    expect(result).toMatchObject({
      state: 'succeeded',
      result: { kind: options.conflict ? 'conflicted' : 'applied' },
    });
    if (options.conflict) {
      writeFileSync(join(s.copy, file), 'resolved\n');
      s.git(s.copy, 'add', file);
      expect(
        await s.service.changeGitSequence('s1', {
          kind: 'continue',
          ...(await basis('continue_topic')),
          runHooks: false,
        }),
      ).toMatchObject({ state: 'succeeded', result: { kind: 'applied' } });
    }
  }
  const head = () => s.git(s.copy, 'rev-parse', 'HEAD');
  const remoteHead = () => s.git(s.remote, 'rev-parse', 'refs/heads/topic');
  const push = (expectedRemoteOid = before, submittedHead = head()) =>
    s.run({
      kind: 'push',
      remote: 'origin',
      branch,
      runHooks: false,
      lease: { expectedRemoteOid, submittedHead },
    });
  const teammatePush = () => {
    const other = join(s.root, 'teammate');
    s.git(s.root, 'clone', '-qb', branch, s.remote, other);
    s.git(other, 'commit', '-q', '--allow-empty', '-m', 'teammate');
    s.git(other, 'push', '-q', 'origin', branch);
    return remoteHead();
  };
  return {
    ...s,
    get service() {
      return s.service;
    },
    before,
    beforeHead,
    head,
    push,
    remoteHead,
    teammatePush,
  };
}

it('lease push is ineligible when the branch tracks a non-origin remote', async () => {
  const s = await rebaseFixture();
  expect((await s.status()).rewrittenPush?.eligible).toBe(true);
  s.git(s.copy, 'remote', 'add', 'fork', s.remote);
  s.git(s.copy, 'fetch', '-q', 'fork');
  s.git(s.copy, 'branch', '--set-upstream-to', 'fork/topic', 'topic');
  const status = await s.status();
  expect(status.head.upstream?.name).toBe('fork/topic');
  expect(status.rewrittenPush).toBeNull();
  expect(
    await s.run({
      kind: 'push',
      remote: 'fork',
      branch: 'topic',
      runHooks: false,
      lease: { expectedRemoteOid: s.before, submittedHead: s.head() },
    }),
  ).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  expect(await s.push()).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  expect(s.remoteHead()).toBe(s.before);
});

it('lease push offers a newly fetched incorporated OID and requires confirming it', async () => {
  const s = await rebaseFixture({ unpublishedCommit: true });
  s.git(s.copy, 'branch', '--set-upstream-to', 'origin/topic', 'topic');
  const confirmed = (await s.status()).rewrittenPush;
  expect(confirmed).toMatchObject({ eligible: true, expectedRemoteOid: s.before });

  s.git(s.copy, 'push', '-q', 'origin', `${s.beforeHead}:refs/heads/topic`);
  s.git(s.copy, 'fetch', '-q', 'origin');
  const current = (await s.status()).rewrittenPush;
  expect(current).toMatchObject({ eligible: true, expectedRemoteOid: s.beforeHead });
  expect(await s.push(confirmed?.expectedRemoteOid, confirmed?.submittedHead)).toMatchObject({
    state: 'failed',
    result: { code: 'REVISION_CONFLICT' },
  });
  expect(s.remoteHead()).toBe(s.beforeHead);
  expect(await s.push(current?.expectedRemoteOid, current?.submittedHead)).toMatchObject({
    state: 'succeeded',
  });
  expect(s.remoteHead()).toBe(s.head());
});

it('lease push refuses a fetched teammate commit and preserves the remote branch', async () => {
  const s = await rebaseFixture();
  const teammate = s.teammatePush();
  s.git(s.copy, 'fetch', '-q', 'origin');
  expect(await s.push(teammate)).toMatchObject({
    state: 'failed',
    result: {
      code: 'CAPABILITY_DENIED',
      reason: 'remote_ahead_unincorporated',
      message: '원격에 이 워크트리에 없는 커밋이 있습니다. 먼저 가져오세요.',
    },
  });
  expect(s.remoteHead()).toBe(teammate);
  expect((await s.status()).rewrittenPush).toMatchObject({
    eligible: false,
    reason: 'remote_ahead_unincorporated',
  });
});

it('lease push refuses a raced remote update even without a fetch', async () => {
  const s = await rebaseFixture();
  const confirmed = (await s.status()).rewrittenPush;
  expect(confirmed?.eligible).toBe(true);
  const teammate = s.teammatePush();
  expect(await s.push(confirmed?.expectedRemoteOid, confirmed?.submittedHead)).toMatchObject({
    state: 'failed',
    result: { code: 'REVISION_CONFLICT' },
  });
  expect(s.remoteHead()).toBe(teammate);
});

it.each([false, true])(
  'lease push accepts additional commits after a Corral rebase (conflict %s)',
  async (conflict) => {
    const s = await rebaseFixture({ conflict });
    s.git(s.copy, 'commit', '-q', '--allow-empty', '-m', 'after rebase');
    await s.restart();
    expect((await s.status()).rewrittenPush).toMatchObject({
      eligible: true,
      expectedRemoteOid: s.before,
      submittedHead: s.head(),
      remoteCommitCount: 1,
    });
    expect(await s.push()).toMatchObject({ state: 'succeeded' });
    expect(s.remoteHead()).toBe(s.head());
  },
);

it('lease push refuses a terminal rebase and a terminal reset away from a recorded rebase', async () => {
  const external = await rebaseFixture({ terminal: true });
  expect(await external.push()).toMatchObject({
    state: 'failed',
    result: { code: 'CAPABILITY_DENIED' },
  });
  const s = await rebaseFixture();
  s.git(s.copy, 'reset', '-q', '--hard', 'main');
  s.git(s.copy, 'commit', '-q', '--allow-empty', '-m', 'different history');
  expect(await s.push()).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  expect(s.remoteHead()).toBe(s.before);
});

it('lease push refuses the actual remote default branch and a PR review session', async () => {
  const s = await rebaseFixture();
  s.git(s.remote, 'symbolic-ref', 'HEAD', 'refs/heads/topic');
  expect(await s.push()).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  s.git(s.remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  s.db.prepare("UPDATE work_sessions SET review_pr_origin_json='{}' WHERE id='s1'").run();
  expect((await s.status()).rewrittenPush).toBeNull();
  await expect(s.push()).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect(s.remoteHead()).toBe(s.before);
});

it('lease push refuses tags, mirror, multiple or changed push destinations, and an active sequencer', async () => {
  const s = await rebaseFixture();
  for (const [key, value] of [
    ['push.followTags', 'true'],
    ['remote.origin.mirror', 'true'],
    ['remote.origin.push', 'refs/tags/*:refs/tags/*'],
    ['remote.origin.pushurl', s.original],
  ] as const) {
    s.git(s.copy, 'config', key, value);
    expect(await s.push()).toMatchObject({
      state: 'failed',
      result: { code: 'CAPABILITY_DENIED' },
    });
    s.git(s.copy, 'config', '--unset-all', key);
  }
  s.git(s.copy, 'config', '--add', 'remote.origin.pushurl', s.remote);
  s.git(s.copy, 'config', '--add', 'remote.origin.pushurl', s.original);
  expect(await s.push()).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  s.git(s.copy, 'config', '--unset-all', 'remote.origin.pushurl');
  s.git(s.copy, 'update-ref', 'CHERRY_PICK_HEAD', s.before);
  expect(await s.push()).toMatchObject({ state: 'failed', result: { code: 'CAPABILITY_DENIED' } });
  expect(s.remoteHead()).toBe(s.before);
});

it('lease push refuses an uncertain writer', async () => {
  const s = await rebaseFixture();
  const ops = new WorkbenchOperations(s.db, new FakeClock());
  ops.admit(
    { operationId: 'writer', target: s.target, kind: 'terminal', requestHash: 'h' },
    s.copy,
  );
  ops.finish('writer', 'uncertain', {});
  expect((await s.status()).rewrittenPush).toBeNull();
  await expect(s.push()).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect(s.remoteHead()).toBe(s.before);
});

it.each(['submitted', 'expected', 'unrelated'] as const)(
  'lease push reconciles a lost receipt with %s remote OID after HEAD moves',
  async (observed) => {
    const s = await rebaseFixture();
    const submittedHead = s.head();
    const command = {
      kind: 'push' as const,
      operationId: 'lost_lease',
      target: s.target,
      expect: await s.expectOf(),
      remote: 'origin',
      branch: 'topic',
      runHooks: false,
      lease: { expectedRemoteOid: s.before, submittedHead },
    };
    vi.spyOn(WorkbenchOperations.prototype, 'finish').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(s.service.changeGit('s1', command)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    vi.restoreAllMocks();
    s.git(s.copy, 'commit', '-q', '--allow-empty', '-m', 'later');
    if (observed === 'expected') s.git(s.remote, 'update-ref', 'refs/heads/topic', s.before);
    if (observed === 'unrelated') s.teammatePush();
    writeFileSync(join(s.git(s.copy, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
    s.git(s.remote, 'update-ref', 'refs/heads/archive/refs/heads/topic', s.before);
    const beforeRead = s.remoteHead();
    await s.restart();
    const receipt = await s.service.changeGit('s1', command);
    if (observed === 'submitted')
      expect(receipt).toMatchObject({ state: 'succeeded', result: { head: submittedHead } });
    else expect(receipt.state).toBe(observed === 'expected' ? 'failed' : 'uncertain');
    expect(s.remoteHead()).toBe(beforeRead);
  },
);

it.each([true, false])(
  'keeps the validated lease destination through launch and restart (repoint origin and rewrite URLs: %s)',
  async (repoint) => {
    const s = await rebaseFixture();
    const tracking = () => s.git(s.copy, 'rev-parse', 'refs/remotes/origin/topic');
    expect(tracking()).toBe(s.before);
    const replacement = join(s.root, 'replacement.git');
    s.git(s.root, 'clone', '-q', '--bare', s.remote, replacement);
    const hook = s.git(
      s.copy,
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'hooks/pre-push',
    );
    writeFileSync(hook, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\n');
    chmodSync(hook, 0o755);
    const command: GitWriteCommand = {
      kind: 'push',
      operationId: 'pinned',
      target: s.target,
      expect: await s.expectOf(),
      remote: 'origin',
      branch: 'topic',
      runHooks: true,
      lease: { expectedRemoteOid: s.before, submittedHead: s.head() },
    };
    if (repoint) {
      const update = WorkbenchOperations.prototype.updateRunning;
      vi.spyOn(WorkbenchOperations.prototype, 'updateRunning').mockImplementationOnce(function (
        this: WorkbenchOperations,
        id,
        result,
      ) {
        s.git(s.copy, 'remote', 'set-url', 'origin', replacement);
        s.git(s.copy, 'config', '--add', 'remote.origin.pushurl', replacement);
        s.git(s.copy, 'config', `url.${replacement}.insteadOf`, s.remote);
        s.git(s.copy, 'config', `url.${replacement}.pushInsteadOf`, s.remote);
        return update.call(this, id, result);
      });
    }
    vi.spyOn(WorkbenchOperations.prototype, 'finish').mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(s.service.changeGit('s1', command)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    vi.restoreAllMocks();
    expect(s.git(replacement, 'rev-parse', 'refs/heads/topic')).toBe(s.before);
    expect(s.remoteHead()).toBe(s.head());
    expect(tracking()).toBe(repoint ? s.before : s.head());
    expect(readFileSync(`${hook}.args`, 'utf8').trimEnd().split('\n')).toEqual([
      'origin',
      s.remote,
    ]);
    await s.restart();
    expect(await s.service.resolveGitOperation('s1', 'pinned')).toMatchObject({
      state: 'succeeded',
    });
  },
);

it.runIf(process.platform === 'linux')(
  'retains the restarted push writer at the expected OID until process cleanup is confirmed',
  async () => {
    const s = await rebaseFixture();
    const hook = s.git(
      s.copy,
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'hooks/pre-push',
    );
    writeFileSync(
      hook,
      '#!/bin/sh\ntouch "$0.ready"\nwhile [ ! -e "$0.release" ]; do sleep 0.05; done\n',
    );
    chmodSync(hook, 0o755);
    const operationId = 'slow_push';
    const pushing = s.service.changeGit('s1', {
      kind: 'push',
      operationId,
      target: s.target,
      expect: await s.expectOf(),
      remote: 'origin',
      branch: 'topic',
      runHooks: true,
      lease: { expectedRemoteOid: s.before, submittedHead: s.head() },
    });
    let recovered: WorkspaceService | undefined;
    const ownerState = () =>
      s.db.prepare('SELECT state FROM workspace_access WHERE owner_id=?').pluck().get(operationId);
    try {
      await vi.waitFor(() => expect(existsSync(hook + '.ready')).toBe(true), { timeout: 10000 });
      recovered = s.openService();
      expect(s.remoteHead()).toBe(s.before);
      const cleanup = vi.spyOn(pty, 'cleanupPtySession').mockResolvedValue(false);
      const receipt = await recovered.resolveGitOperation('s1', operationId);
      expect(receipt.state).toBe('uncertain');
      expect(receipt.result).not.toHaveProperty('destinationUrl');
      expect(ownerState()).toBe('uncertain');
      await vi.waitFor(
        () =>
          expect(cleanup).toHaveBeenCalledWith(
            expect.objectContaining({ owner: operationId }),
            expect.anything(),
          ),
        { timeout: 10000 },
      );
      cleanup.mockRestore();
      writeFileSync(hook + '.release', '');
      await pushing;
      expect((await recovered.resolveGitOperation('s1', operationId)).state).toBe('succeeded');
      expect(s.remoteHead()).toBe(s.head());
      expect(ownerState()).toBe('released');
    } finally {
      writeFileSync(hook + '.release', '');
      await pushing;
      await recovered?.dispose();
    }
  },
);

it('allows another worktree read while status awaits the remote default branch', async () => {
  const s = await rebaseFixture();
  const entered = new Gate(),
    release = new Gate();
  const read = gitWrite.readPinnedRemote;
  vi.spyOn(gitWrite, 'readPinnedRemote').mockImplementationOnce(async (...args) => {
    entered.open();
    await release.wait();
    return read(...args);
  });
  const status = s.status();
  await entered.wait();
  const completed = Promise.all([s.service.gitSequence('s1'), s.status()]);
  try {
    const [sequence, secondStatus] = await completed;
    expect(sequence.head).toBe(s.head());
    expect(secondStatus.rewrittenPush?.eligible).toBe(true);
  } finally {
    release.open();
    await status;
  }
});
