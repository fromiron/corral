import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, TerminalsApi, WorkspacesApi } from '@corral/client';
import {
  canonicalJson,
  type GitDiff,
  type GitDiffRequest,
  type GitSequenceState,
  type GitStatus,
  type UserGitTarget,
  type WorktreeCleanupReceipt,
} from '@corral/contracts';
import { type Db, openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import * as userGit from '../src/files/user-git.ts';
import { startCorralServer } from '../src/index.ts';
import type { GhResult } from '../src/pull-requests/gh.ts';

vi.setConfig({ testTimeout: 30_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllEnvs();
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
    { cwd },
  );
const indexHash = (cwd: string) =>
  createHash('sha256')
    .update(git(cwd, 'ls-files', '--stage', '-z'))
    .digest('hex');
const diffQuery = (input: GitDiffRequest) =>
  new URLSearchParams({
    target: JSON.stringify(input.target),
    side: input.side,
    path: input.path,
    head: input.head ?? '',
    indexHash: input.indexHash,
  });

async function fixture(
  serverOptions?: {
    clock?: FakeClock;
    timers?: FakeClock;
    gh?: (args: string[]) => Promise<GhResult>;
  },
  isolateGit = false,
  copyNames = ['A', 'B'],
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-user-git-http-'));
  if (isolateGit) {
    vi.stubEnv('HOME', root);
    vi.stubEnv('XDG_CONFIG_HOME', join(root, '.config'));
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  }
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  git(original, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(original, 'a.txt'), 'base\n');
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  const token = 'user-git-http-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    ...serverOptions,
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
  expect(login.status).toBe(204);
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
  const binding = await workspaces.bind('default', original);
  const copies: { sessionId: string; path: string; prefix: string; generation: number }[] = [];
  for (const name of copyNames) {
    const created = await repository.createSession({ projectId: 'default', title: `Git ${name}` });
    assert(created.ok);
    const sessionId = created.session.sessionId;
    const copy = await workspaces.createWorktree(sessionId);
    copies.push({
      sessionId,
      path: join(root, 'copies', binding.bindingId, sessionId),
      prefix: `/api/v1/sessions/${sessionId}/worktree/git`,
      generation: copy.copyGeneration,
    });
  }
  const prefix = '/api/v1/projects/default/workspace/git';
  const request = (path: string) => call(`${server.url}${path}`);
  const status = async (path: string): Promise<GitStatus> => {
    const result = await request(`${path}/status`);
    expect(result.status).toBe(200);
    return result.json();
  };
  const diff = async (path: string, input: GitDiffRequest): Promise<GitDiff> => {
    const result = await request(`${path}/diff?${diffQuery(input)}`);
    expect(result.status).toBe(200);
    return result.json();
  };
  return {
    root,
    original,
    prefix,
    copies,
    binding,
    request,
    status,
    diff,
    workspaces,
    repository,
    call,
    server,
  };
}

it('lists current branches and changed counts for active copies and keeps missing copies distinct', async () => {
  const s = await fixture();
  const [a, b] = s.copies;
  assert(a && b);
  const read = () => s.workspaces.projectWorktrees?.('default');
  const branch = git(a.path, 'branch', '--show-current').toString().trim();
  writeFileSync(join(a.path, 'a.txt'), 'changed\n');
  writeFileSync(join(a.path, 'new.txt'), 'new\n');
  git(a.path, 'add', 'a.txt');
  git(b.path, 'switch', '-q', '--detach');
  expect(await read()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        worktree: expect.objectContaining({ sessionId: a.sessionId }),
        git: { branch, changed: 2 },
      }),
      expect.objectContaining({
        worktree: expect.objectContaining({ sessionId: b.sessionId }),
        git: { branch: null, changed: 0 },
      }),
    ]),
  );
  renameSync(b.path, b.path + '-moved');
  unlinkSync(join(a.path, 'new.txt'));
  const rows = await read();
  expect(rows?.find((r) => r.worktree.sessionId === a.sessionId)?.git).toEqual({
    branch,
    changed: 1,
  });
  expect(rows?.find((r) => r.worktree.sessionId === b.sessionId)).toMatchObject({
    worktree: { missing: true },
    git: null,
  });
  const session = await s.repository.getSession(a.sessionId);
  assert(session);
  const saved = await s.repository.updateSession(a.sessionId, {
    expectedRevision: session.revision,
    archived: true,
  });
  assert(saved.ok);
  expect(await read()).toHaveLength(1);
  expect(await s.workspaces.projectWorktrees?.('assistant')).toEqual([]);
});

const supplied = { name: 'Project Person', email: 'person@example.test' };
const replacement = { name: 'Next Person', email: 'next@example.test' };
const gitUser = { name: 'Git Person', email: 'git@example.test' };
const gitAuthorView = (source: 'git' | 'remembered', author = supplied) => ({ source, author });
const noGitAuthor = { source: 'none', author: null };

async function authorFixture() {
  const f = await fixture({ clock: new FakeClock() }, true);
  const [copy, other] = f.copies;
  assert(copy && other);
  const read = (projectId = 'default') => f.workspaces.projectGitAuthor(projectId);
  const remember = (author = supplied, projectId = 'default') =>
    f.workspaces.rememberProjectGitAuthor(projectId, author);
  const commit = async (operationId: string, workingCopy = copy) => {
    writeFileSync(join(workingCopy.path, 'a.txt'), operationId);
    git(workingCopy.path, 'add', 'a.txt');
    const { target, head, indexHash } = await f.status(workingCopy.prefix);
    assert(target.kind === 'session');
    const { kind: _, ...scope } = target;
    return {
      kind: 'commit' as const,
      operationId,
      target: scope,
      expect: { head: head.oid, indexHash },
      staged: ['a.txt'],
      message: operationId,
      runHooks: false,
    };
  };
  const branch = git(other.path, 'branch', '--show-current').toString().trim();
  const start = async (kind: 'merge' | 'rebase', operationId: string) => ({
    ...sequenceBasis(await f.workspaces.gitSequence(copy.sessionId), operationId),
    kind,
    branch,
    branchCommit: git(other.path, 'rev-parse', 'HEAD').toString().trim(),
    runHooks: false,
  });
  const head = () => git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  const sequence = () => f.workspaces.gitSequence(copy.sessionId);
  return { ...f, copy, other, read, remember, commit, start, head, sequence };
}

function sequenceBasis(state: GitSequenceState, operationId: string) {
  return {
    operationId,
    target: state.target,
    expect: { head: state.head, indexHash: state.indexHash },
    sequenceIdentity: state.sequence?.identity ?? null,
    workingTreeHash: state.workingTreeHash,
  };
}

it('reads a complete configured identity, remembers an override per project, and leaves Git config alone', async () => {
  const f = await authorFixture();
  expect(await f.read()).toEqual(noGitAuthor);
  git(f.original, 'config', 'user.name', gitUser.name);
  expect(await f.read()).toEqual(noGitAuthor);
  git(f.original, 'config', 'user.email', gitUser.email);
  expect(await f.read()).toEqual(gitAuthorView('git', gitUser));
  const project = await f.repository.createProject({ name: 'Another project' });
  assert(project.ok);
  const otherId = project.project.projectId;
  writeFileSync(join(f.root, '.gitconfig'), '[user]\nname = Global\nemail = global@example.test\n');
  expect(await f.read(otherId)).toEqual(
    gitAuthorView('git', { name: 'Global', email: 'global@example.test' }),
  );
  expect(await f.remember()).toEqual(gitAuthorView('remembered'));
  expect(await f.remember(replacement, otherId)).toEqual(gitAuthorView('remembered', replacement));
  expect(await f.read()).toEqual(gitAuthorView('remembered'));
  expect(await f.read(otherId)).toEqual(gitAuthorView('remembered', replacement));
  expect(git(f.original, 'config', '--local', 'user.email').toString().trim()).toBe(gitUser.email);
  expect(readFileSync(join(f.root, '.gitconfig'), 'utf8')).toContain('global@example.test');
  await expect(f.read('missing')).rejects.toMatchObject({ status: 404, code: 'TARGET_NOT_FOUND' });
  await expect(f.remember(supplied, 'missing')).rejects.toMatchObject({
    status: 404,
    code: 'TARGET_NOT_FOUND',
  });
  await expect(f.remember({ name: ' ', email: 'x' })).rejects.toMatchObject({
    status: 400,
    code: 'SCHEMA_INVALID',
  });
  await expect(f.remember({ ...supplied, name: 'Test <Other>' })).rejects.toMatchObject({
    status: 400,
    code: 'SCHEMA_INVALID',
  });
  expect(await f.read()).toEqual(gitAuthorView('remembered'));
});

it('refuses a commit before writing its tree, then records and reuses the identity of each admitted commit', async () => {
  const f = await authorFixture();
  const sessionId = f.copy.sessionId;
  const missing = await f.commit('missing_author');
  const objects = () =>
    readdirSync(join(f.original, '.git', 'objects'), { recursive: true }).sort();
  const initialObjects = objects();
  const denied = await f.workspaces.gitChange(sessionId, missing);
  expect(denied).toMatchObject({
    state: 'failed',
    result: { kind: 'error', code: 'GIT_AUTHOR_REQUIRED', reason: 'author_missing' },
  });
  expect(objects()).toEqual(initialObjects);
  expect(f.head()).toBe(missing.expect.head);
  git(f.original, 'config', 'user.name', gitUser.name);
  git(f.original, 'config', 'user.email', gitUser.email);
  const configured = await f.workspaces.gitChange(sessionId, {
    ...missing,
    operationId: 'from_git',
  });
  expect(configured).toMatchObject({
    state: 'succeeded',
    result: { intent: { author: { ...gitUser, source: 'git' } } },
  });
  expect(await f.read()).toEqual(gitAuthorView('git', gitUser));
  expect(await f.workspaces.gitChange(sessionId, missing)).toEqual(denied);
  git(f.original, 'config', 'author.name', 'Other Author');
  git(f.original, 'config', 'committer.name', 'Other Committer');
  const first = { ...(await f.commit('typed_author')), author: supplied };
  const recorded = await f.workspaces.gitChange(sessionId, first);
  expect(recorded).toMatchObject({
    state: 'succeeded',
    result: { intent: { author: { ...supplied, source: 'provided' } } },
  });
  expect(await f.read()).toEqual(gitAuthorView('remembered'));
  const next = await f.commit('from_project');
  const reused = await f.workspaces.gitChange(sessionId, next);
  expect(reused).toMatchObject({
    state: 'succeeded',
    requestHash: createHash('sha256').update(canonicalJson(next)).digest('hex'),
    result: { commit: f.head(), intent: { author: { ...supplied, source: 'remembered' } } },
  });
  expect(git(f.copy.path, 'log', '-1', '--format=%an <%ae>|%cn').toString().trim()).toBe(
    'Project Person <person@example.test>|Project Person',
  );
  const changed = { ...(await f.commit('changed_author')), author: replacement };
  expect(await f.workspaces.gitChange(sessionId, changed)).toMatchObject({ state: 'succeeded' });
  const latest = f.head();
  expect(await f.workspaces.gitChange(sessionId, next)).toEqual(reused);
  expect(await f.workspaces.gitChange(sessionId, first)).toEqual(recorded);
  await expect(
    f.workspaces.gitChange(sessionId, { ...first, author: replacement }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(f.head()).toBe(latest);
  expect(await f.read()).toEqual(gitAuthorView('remembered', replacement));
});

it.each(['PUT', 'commit in another worktree'] as const)(
  'preserves a newer Git author %s when an earlier commit is recovered',
  async (source) => {
    const f = await authorFixture();
    const command = { ...(await f.commit('late_commit')), author: supplied };
    const db = openDatabase(join(f.root, 'workspace', '.corral-state', 'corral.db'));
    try {
      db.exec(`CREATE TRIGGER lose_commit_receipt BEFORE UPDATE OF state ON workbench_operations
      WHEN NEW.operation_id='late_commit' AND NEW.state<>'running'
      BEGIN SELECT RAISE(ABORT, 'lost receipt'); END;`);
      await expect(f.workspaces.gitChange(f.copy.sessionId, command)).rejects.toMatchObject({
        code: 'STORAGE_UNAVAILABLE',
      });
      const committed = f.head();
      expect(committed).not.toBe(command.expect.head);
      expect(await f.read()).toEqual(noGitAuthor);
      if (source === 'PUT') await f.remember(replacement);
      else {
        const later = await f.commit('newer_commit', f.other);
        expect(
          await f.workspaces.gitChange(f.other.sessionId, { ...later, author: replacement }),
        ).toMatchObject({ state: 'succeeded' });
      }
      db.exec('DROP TRIGGER lose_commit_receipt');
      expect(await f.workspaces.gitOperation(f.copy.sessionId, command.operationId)).toMatchObject({
        state: 'succeeded',
        result: { commit: committed, intent: { author: { ...supplied, source: 'provided' } } },
      });
      expect(await f.read()).toEqual(gitAuthorView('remembered', replacement));
      expect(f.head()).toBe(committed);
    } finally {
      db.close();
    }
  },
);

it.each(['merge', 'rebase'] as const)(
  'requires an author before starting %s and returns the completed commit on a retry',
  async (kind) => {
    const f = await authorFixture();
    writeFileSync(join(f.other.path, 'topic.txt'), 'topic');
    git(f.other.path, 'add', 'topic.txt');
    git(f.other.path, 'commit', '-qm', 'topic');
    git(f.copy.path, 'commit', '--allow-empty', '-qm', 'local');
    const session = f.copy.sessionId;
    const initial = await f.sequence();
    const missing = await f.start(kind, 'missing_author');
    expect(await f.workspaces.changeGitSequence(session, missing)).toMatchObject({
      state: 'failed',
      result: { kind: 'error', error: { code: 'GIT_AUTHOR_REQUIRED' } },
    });
    expect(await f.sequence()).toEqual(initial);
    const command = { ...missing, operationId: 'with_author', author: supplied };
    const finished = await f.workspaces.changeGitSequence(session, command);
    const commit = f.head();
    expect(finished).toMatchObject({
      state: 'succeeded',
      result: {
        kind: 'applied',
        sequence: null,
        head: commit,
        intent: { author: { ...supplied, source: 'provided' } },
      },
    });
    expect(commit).not.toBe(initial.head);
    expect((await f.sequence()).sequence).toBeNull();
    expect(git(f.copy.path, 'log', '-1', '--format=%cn <%ce>').toString().trim()).toBe(
      'Project Person <person@example.test>',
    );
    if (kind === 'merge')
      expect(git(f.copy.path, 'show', '-s', '--format=%P', 'HEAD').toString().trim()).toBe(
        `${initial.head} ${command.branchCommit}`,
      );
    else
      expect(git(f.copy.path, 'log', '-1', '--format=%ae').toString().trim()).toBe(
        'fixture@example.test',
      );
    expect(await f.read()).toEqual(gitAuthorView('remembered'));
    await f.remember(replacement);
    expect(await f.workspaces.changeGitSequence(session, command)).toEqual(finished);
    expect(await f.workspaces.gitAdvancedOperation(session, command.operationId)).toEqual(finished);
    expect(f.head()).toBe(commit);
    expect(await f.read()).toEqual(gitAuthorView('remembered', replacement));
  },
);

it('keeps the admitted identity when the project author is edited during a merge', async () => {
  const f = await authorFixture();
  await f.remember();
  git(f.other.path, 'commit', '--allow-empty', '-qm', 'topic');
  git(f.copy.path, 'commit', '--allow-empty', '-qm', 'local');
  const command = { ...(await f.start('merge', 'merge_while_editing')), runHooks: true };
  const ready = join(f.root, 'merge-started');
  const release = join(f.root, 'merge-release');
  writeFileSync(
    join(f.original, '.git', 'hooks', 'pre-merge-commit'),
    `#!/bin/sh\ntouch "${ready}"\nwhile ! test -f "${release}"; do sleep 0.05; done\n`,
    { mode: 0o755 },
  );
  const pending = f.workspaces.changeGitSequence(f.copy.sessionId, command);
  try {
    await vi.waitFor(() => expect(readFileSync(ready, 'utf8')).toBe(''), { timeout: 10_000 });
    await f.remember(replacement);
  } finally {
    writeFileSync(release, '');
  }
  const receipt = await pending;
  expect(receipt).toMatchObject({
    state: 'succeeded',
    result: { intent: { author: { ...supplied, source: 'remembered' } } },
  });
  expect(git(f.copy.path, 'log', '-1', '--format=%ae').toString().trim()).toBe(supplied.email);
  expect(await f.workspaces.changeGitSequence(f.copy.sessionId, command)).toEqual(receipt);
  expect(await f.read()).toEqual(gitAuthorView('remembered', replacement));
});

it('keeps the previous project author when a running rebase is cancelled', async () => {
  const f = await authorFixture();
  await f.remember();
  git(f.other.path, 'commit', '--allow-empty', '-qm', 'topic');
  git(f.copy.path, 'commit', '--allow-empty', '-qm', 'local');
  const command = {
    ...(await f.start('rebase', 'cancel_rebase')),
    author: replacement,
    runHooks: true,
  };
  const marker = join(f.root, 'running');
  writeFileSync(
    join(f.original, '.git', 'hooks', 'pre-rebase'),
    `#!/bin/sh\ntouch "${marker}"\nexec sleep 30\n`,
    { mode: 0o755 },
  );
  const running = f.workspaces.changeGitSequence(f.copy.sessionId, command);
  try {
    await vi.waitFor(() => expect(readFileSync(marker, 'utf8')).toBe(''), { timeout: 10_000 });
    expect(await f.read()).toEqual(gitAuthorView('remembered'));
  } finally {
    await f.workspaces.cancelGitAdvanced(f.copy.sessionId, command.operationId);
  }
  expect(await running).toMatchObject({
    state: 'cancelled',
    result: { kind: 'error', error: { code: 'TARGET_TERMINAL' } },
  });
  expect(f.head()).toBe(command.expect.head);
  expect(await f.read()).toEqual(gitAuthorView('remembered'));
});

function deferWithUnconfirmedWrite(db: Db, sessionId: string, clock: FakeClock) {
  db.prepare(`INSERT INTO file_operations
    (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
    VALUES ('blocking_write',?,'run','exec','call','write','file','uncertain',?,?)`).run(
    sessionId,
    clock.nowIso(),
    clock.nowIso(),
  );
  clock.advance(1000);
  return () =>
    db
      .prepare("UPDATE file_operations SET state='applied',updated_at=? WHERE id='blocking_write'")
      .run(clock.nowIso());
}

async function watchedMergeFixture() {
  const clock = new FakeClock();
  let remote: () => Promise<GhResult> = async () => ({ code: 0, stdout: '[]' });
  const s = await fixture({
    clock,
    gh: async (args) => {
      if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
      return args[1] === 'list' ? remote() : { code: 1, stdout: '' };
    },
  });
  const [copy] = s.copies;
  assert(copy);
  git(s.original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(s.original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(s.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Watched work');
  const head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  const read = () => s.workspaces.pullRequest(copy.sessionId, true);
  const result = (state: 'OPEN' | 'MERGED'): GhResult => ({
    code: 0,
    stdout: JSON.stringify([
      {
        number: 17,
        url: 'https://github.com/acme/widgets/pull/17',
        state,
        isDraft: false,
        title: 'Watched work',
        headRefOid: head,
        baseRefName: 'main',
        updatedAt: clock.nowIso(),
        mergedAt: state === 'MERGED' ? clock.nowIso() : null,
        headRepositoryOwner: { login: 'acme' },
        headRepository: { name: 'widgets' },
      },
    ]),
  });
  remote = async () => result('OPEN');
  expect(await read()).toMatchObject({ kind: 'open' });
  return {
    ...s,
    copy,
    clock,
    read,
    result,
    triage: async () => (await s.repository.getSession(copy.sessionId))?.triage,
    setRemote: (next: () => Promise<GhResult>) => {
      remote = next;
    },
  };
}

it.each(['with a PR refresh', 'without a Git or PR refresh'])(
  'invalidates deferred PR merge evidence when the same worktree advances %s',
  async (refresh) => {
    const s = await watchedMergeFixture();
    const { sessionId, path, generation } = s.copy;
    const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
    const evidence = db.prepare(
      "SELECT copy_generation FROM session_triage_observations WHERE session_id=? AND kind='pr_merged'",
    );
    try {
      const confirmWrite = deferWithUnconfirmedWrite(db, sessionId, s.clock);
      const merged = s.result('MERGED');
      s.setRemote(async () => merged);
      await s.read();
      expect(evidence.get(sessionId)).toEqual({ copy_generation: generation });
      expect(await s.triage()).toBeUndefined();
      git(path, 'commit', '--allow-empty', '-qm', 'Work after the PR merged');
      if (refresh === 'with a PR refresh') await s.read();
      confirmWrite();
      if (refresh === 'without a Git or PR refresh')
        expect(await s.workspaces.sessionTriage()).toEqual([]);
      expect(await s.triage()).toBeUndefined();
      expect(evidence.get(sessionId)).toBeUndefined();
    } finally {
      db.close();
    }
  },
);

it('waits for a clean worktree before using a deferred PR merge of its HEAD', async () => {
  const s = await watchedMergeFixture();
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    const confirmWrite = deferWithUnconfirmedWrite(db, s.copy.sessionId, s.clock);
    s.setRemote(async () => s.result('MERGED'));
    await s.read();
    const uncommitted = join(s.copy.path, 'uncommitted.txt');
    writeFileSync(uncommitted, 'Still in progress');
    confirmWrite();
    expect(await s.triage()).toBeUndefined();
    unlinkSync(uncommitted);
    expect(await s.triage()).toMatchObject({ settled: true, reason: 'pr_merged' });
  } finally {
    db.close();
  }
});

it('invalidates deferred parent merge evidence when the same child is one commit ahead', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [parent] = s.copies;
  assert(parent);
  const { sessionId } = await s.workspaces.openSubSession(parent.sessionId, {
    commandId: 'open_child_for_deferred_merge',
    title: 'Child with more work',
  });
  const child = join(s.root, 'copies', s.binding.bindingId, sessionId);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  const evidence = db.prepare(
    "SELECT copy_generation FROM session_triage_observations WHERE session_id=? AND kind='parent_merged'",
  );
  try {
    const confirmWrite = deferWithUnconfirmedWrite(db, sessionId, clock);
    git(child, 'commit', '--allow-empty', '-qm', 'Merged child work');
    git(
      parent.path,
      'merge',
      '--ff-only',
      git(child, 'branch', '--show-current').toString().trim(),
    );
    expect(await s.workspaces.parentMerge(sessionId)).toMatchObject({ commits: 0 });
    expect(evidence.get(sessionId)).toEqual({ copy_generation: 1 });
    expect((await s.repository.getSession(sessionId))?.triage).toBeUndefined();
    git(child, 'commit', '--allow-empty', '-qm', 'New child work');
    expect(await s.workspaces.parentMerge(sessionId)).toMatchObject({ commits: 1 });
    confirmWrite();
    expect((await s.repository.getSession(sessionId))?.triage).toBeUndefined();
    expect(evidence.get(sessionId)).toBeUndefined();
  } finally {
    db.close();
  }
});

it('discards deferred parent merge evidence when the parent switches away from the child commit', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [parent] = s.copies;
  assert(parent);
  const { sessionId } = await s.workspaces.openSubSession(parent.sessionId, {
    commandId: 'open_child_for_parent_switch',
    title: 'Child after parent branch switch',
  });
  const child = join(s.root, 'copies', s.binding.bindingId, sessionId);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  const evidence = db.prepare(
    "SELECT observed_at FROM session_triage_observations WHERE session_id=? AND kind='parent_merged'",
  );
  try {
    const confirmWrite = deferWithUnconfirmedWrite(db, sessionId, clock);
    const parentBefore = git(parent.path, 'rev-parse', 'HEAD').toString().trim();
    git(child, 'commit', '--allow-empty', '-qm', 'Child commit');
    const childBranch = git(child, 'branch', '--show-current').toString().trim();
    git(parent.path, 'merge', '--ff-only', childBranch);
    expect(await s.workspaces.parentMerge(sessionId)).toMatchObject({ commits: 0 });
    const firstMerge = evidence.get(sessionId) as { observed_at: string } | undefined;
    expect(firstMerge).toBeDefined();

    clock.advance(1000);
    git(parent.path, 'checkout', '-qb', 'without-child', parentBefore);
    expect(await s.workspaces.parentMerge(sessionId)).toMatchObject({ commits: 1 });
    expect(evidence.get(sessionId)).toBeUndefined();

    clock.advance(1000);
    const added = await s.repository.addSessionEntry(sessionId, {
      intent: 'next',
      state: 'started',
      text: 'Follow up after branch switch',
    });
    expect(added.ok).toBe(true);
    clock.advance(1000);
    confirmWrite();
    clock.advance(1000);
    git(parent.path, 'merge', '--ff-only', childBranch);
    expect(await s.workspaces.parentMerge(sessionId)).toMatchObject({ commits: 0 });
    const secondMerge = evidence.get(sessionId) as { observed_at: string } | undefined;
    expect(secondMerge?.observed_at).toBeDefined();
    expect(secondMerge?.observed_at).not.toBe(firstMerge?.observed_at);
    expect((await s.repository.getSession(sessionId))?.triage).toMatchObject({
      settled: true,
      reason: 'parent_merged',
    });
  } finally {
    db.close();
  }
});

it('does not record PR merge evidence for a HEAD that advances during the remote query', async () => {
  const s = await watchedMergeFixture();
  const entered = new Gate();
  const returned = new Gate();
  const merged = s.result('MERGED');
  s.setRemote(async () => {
    entered.open();
    await returned.wait();
    return merged;
  });
  const read = s.read();
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    await entered.wait();
    git(s.copy.path, 'commit', '--allow-empty', '-qm', 'New HEAD while GitHub was queried');
    returned.open();
    expect(await read).toMatchObject({ kind: 'none', previous: { number: 17, state: 'merged' } });
    expect(
      db
        .prepare(
          "SELECT source FROM session_triage_observations WHERE session_id=? AND kind='pr_merged'",
        )
        .get(s.copy.sessionId),
    ).toBeUndefined();
    expect(await s.triage()).toBeUndefined();
  } finally {
    returned.open();
    db.close();
  }
});

it('auto-settles an approved conversation while its failed check stays in the recorded results', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [copy] = s.copies;
  assert(copy);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    db.prepare(`INSERT INTO verifications
      (id,session_id,command_id,command_json,tree,timed_out,output_tail,state,started_at,ended_at)
      VALUES ('check',?,'check','{"name":"Lint"}','tree',0,'','failed',?,?)`).run(
      copy.sessionId,
      clock.nowIso(),
      clock.nowIso(),
    );
    clock.advance(1000);
    db.prepare(`INSERT INTO review_decisions
      (id,session_id,from_tree,to_tree,decision,note,created_at)
      SELECT 'approval',session_id,base_tree,base_tree,'approved','',? FROM session_worktrees WHERE session_id=?`).run(
      clock.nowIso(),
      copy.sessionId,
    );
    expect(await s.workspaces.inbox('default')).toEqual([]);
    expect((await s.repository.getSession(copy.sessionId))?.triage).toMatchObject({
      settled: true,
      reason: 'proof_approved',
    });
  } finally {
    db.close();
  }
});

it('protects a detached commit until it is reachable from a retained ref', async () => {
  const s = await fixture();
  const [copy] = s.copies;
  assert(copy);
  git(copy.path, 'switch', '-q', '--detach');
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Only the detached HEAD retains this commit');
  const candidate = async () =>
    (await s.workspaces.worktreeCandidates('default')).find(
      (item) => item.sessionId === copy.sessionId,
    );
  expect(await candidate()).toMatchObject({
    branch: null,
    status: 'protected',
    reasons: [{ kind: 'detached_head' }],
  });
  git(copy.path, 'branch', 'keep-detached');
  expect(await candidate()).toMatchObject({ branch: null, status: 'reclaimable', reasons: [] });
});

it('updates branch search at confirmed application switch readback', async () => {
  const s = await fixture();
  const [copy] = s.copies;
  assert(copy);
  const before = await s.status(copy.prefix);
  assert(before.target.kind === 'session' && before.head.branch);
  git(copy.path, 'branch', 'fixture/app-switch-search');
  const { kind: _kind, ...target } = before.target;
  expect(
    await s.workspaces.gitChange(copy.sessionId, {
      operationId: 'switch_search',
      kind: 'switch',
      branch: 'fixture/app-switch-search',
      target,
      expect: { head: before.head.oid, indexHash: before.indexHash },
    }),
  ).toMatchObject({ state: 'succeeded' });
  expect(
    (await s.workspaces.searchSessions({ query: 'fixture/app-switch-search' })).hits,
  ).toContainEqual(
    expect.objectContaining({ sessionId: copy.sessionId, branch: 'fixture/app-switch-search' }),
  );
  expect((await s.workspaces.searchSessions({ query: before.head.branch })).hits).toEqual([]);
});

it('does not settle a fresh child switched to a historical parent branch', async () => {
  const s = await fixture();
  const [parent] = s.copies;
  assert(parent);
  git(parent.path, 'commit', '--allow-empty', '-qm', 'Parent work before the fork');
  const { sessionId } = await s.workspaces.openSubSession(parent.sessionId, {
    commandId: 'create_unchanged_child',
    title: 'Fresh child',
  });
  const child = join(s.root, 'copies', s.binding.bindingId, sessionId);
  git(child, 'switch', '-qc', 'fixture/historical', 'HEAD~1');
  await s.status(parent.prefix);
  expect((await s.repository.getSession(sessionId))?.triage).toBeUndefined();
});

it('uses watched copy and head identity and actual merge time for PR settle evidence', async () => {
  const clock = new FakeClock();
  let remote: unknown[] = [];
  const s = await fixture({
    clock,
    gh: async (args) => {
      if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
      return args[1] === 'list'
        ? { code: 0, stdout: JSON.stringify(remote) }
        : { code: 1, stdout: '' };
    },
  });
  const [copy] = s.copies;
  assert(copy);
  git(s.original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(s.original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(s.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Session head');
  const head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  const pr = (number: number, state: string, mergedAt: string | null, headRefOid = head) => ({
    number,
    state,
    mergedAt,
    headRefOid,
    title: 'Fixture PR',
    isDraft: false,
    baseRefName: 'main',
    url: `https://github.com/acme/widgets/pull/${number}`,
    updatedAt: clock.nowIso(),
    headRepositoryOwner: { login: 'acme' },
    headRepository: { name: 'widgets' },
  });
  const readPr = () => s.workspaces.pullRequest(copy.sessionId, true);
  const triage = async () => (await s.repository.getSession(copy.sessionId))?.triage;
  clock.advance(1000);
  remote = [pr(10, 'MERGED', '2025-01-01T00:00:00Z')];
  await readPr();
  expect(await triage()).toBeUndefined();

  remote = [pr(11, 'OPEN', null)];
  await readPr();
  clock.advance(1000);
  remote = [pr(11, 'MERGED', clock.nowIso(), 'f'.repeat(40))];
  await readPr();
  expect(await triage()).toBeUndefined();

  remote = [pr(12, 'OPEN', null)];
  await readPr();
  clock.advance(1000);
  const mergedAt = clock.nowIso();
  clock.advance(1000);
  await s.repository.addSessionEntry(copy.sessionId, {
    state: 'refused',
    intent: 'next',
    text: 'New request after the merge',
  });
  clock.advance(1000);
  remote = [pr(12, 'MERGED', mergedAt)];
  await readPr();
  expect(await triage()).toBeUndefined();

  remote = [pr(13, 'OPEN', null)];
  await readPr();
  const branch = git(copy.path, 'branch', '--show-current').toString().trim();
  await s.workspaces.removeWorktree(copy.sessionId, copy.generation);
  expect((await s.workspaces.createWorktree(copy.sessionId)).copyGeneration).toBeGreaterThan(
    copy.generation,
  );
  git(copy.path, 'switch', '-q', branch);
  clock.advance(1000);
  remote = [pr(13, 'MERGED', clock.nowIso())];
  await readPr();
  expect(await triage()).toBeUndefined();

  remote = [pr(14, 'OPEN', null)];
  await readPr();
  clock.advance(1000);
  remote = [pr(14, 'MERGED', clock.nowIso())];
  await readPr();
  expect(await triage()).toMatchObject({ settled: true, reason: 'pr_merged' });
});

it('searches the branch observed after a terminal switch and the PR stored by the watcher', async () => {
  const s = await fixture();
  const [copy] = s.copies;
  assert(copy);
  const before = await s.status(copy.prefix);
  assert(before.head.branch);
  const hits = async (query: string) => (await s.workspaces.searchSessions({ query })).hits;
  expect(await hits(before.head.branch)).toContainEqual(
    expect.objectContaining({ sessionId: copy.sessionId, branch: before.head.branch }),
  );
  git(copy.path, 'switch', '-qc', 'fixture/new-search-branch');
  await s.status(copy.prefix);
  expect((await hits(before.head.branch)).some((hit) => hit.sessionId === copy.sessionId)).toBe(
    false,
  );
  expect(await hits('fixture/new-search-branch')).toContainEqual(
    expect.objectContaining({ sessionId: copy.sessionId, branch: 'fixture/new-search-branch' }),
  );

  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    const url = 'https://github.com/example/example/pull/471';
    db.prepare(`INSERT INTO pull_request_watches
      (session_id,branch,number,url,base,head_sha,failed_checks_json,conflicting,started_at)
      VALUES (?, ?, 471, ?, 'main', 'head', '[]', 0, '2026-10-01T00:00:00.000Z')`).run(
      copy.sessionId,
      'fixture/new-search-branch',
      url,
    );
    for (const query of ['#471', url])
      expect(await hits(query)).toContainEqual(
        expect.objectContaining({ sessionId: copy.sessionId, pullRequest: { number: 471, url } }),
      );
    git(copy.path, 'switch', '-q', '--detach');
    await s.status(copy.prefix);
    expect(await hits('fixture/new-search-branch')).toEqual([]);
  } finally {
    db.close();
  }
});

it('classifies reclaim candidates from the real worktree and protections without deleting copies', async () => {
  const s = await fixture();
  const [protectedCopy, clean] = s.copies;
  assert(protectedCopy && clean);
  const base = await s.status(protectedCopy.prefix);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    writeFileSync(join(protectedCopy.path, 'dirty.txt'), 'local edits');
    db.prepare(`INSERT INTO workspace_access
      (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state,tree)
      VALUES ('run','fixture_writer',?,?,?,1,'active',NULL)`).run(
      protectedCopy.sessionId,
      protectedCopy.path,
      protectedCopy.generation,
    );
    db.prepare(`INSERT INTO file_operations
      (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
      VALUES ('write_fixture',?,'fixture_writer','exec','tool','write','a.txt','uncertain','now','now')`).run(
      protectedCopy.sessionId,
    );
    db.prepare(`INSERT INTO runs
      (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id)
      VALUES ('fixture_writer','request_writer','hash','{}','running',0,'{}','2026-11-16',?)`).run(
      protectedCopy.sessionId,
    );
    db.prepare(`INSERT INTO file_checkpoints
      (id,session_id,run_id,kind,manifest_json,manifest_hash,state,pinned,created_at)
      SELECT 'checkpoint',session_id,NULL,'manual','{"target":"working_copy"}',NULL,'ready',1,created_at
      FROM session_worktrees WHERE session_id=?`).run(protectedCopy.sessionId);
    const response = await s.request('/api/v1/projects/default/worktree-candidates');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: protectedCopy.sessionId,
          title: 'Git A',
          branch: base.head.branch,
          copyGeneration: protectedCopy.generation,
          status: 'protected',
          reasons: [
            expect.objectContaining({ kind: 'active_writer' }),
            expect.objectContaining({ kind: 'dirty', untracked: 1 }),
            expect.objectContaining({ kind: 'uncertain_write', count: 1 }),
            expect.objectContaining({ kind: 'active_run', count: 1 }),
            expect.objectContaining({ kind: 'retained_checkpoint', count: 1 }),
          ],
        }),
        expect.objectContaining({ sessionId: clean.sessionId, status: 'reclaimable', reasons: [] }),
      ]),
    );
    expect(readFileSync(join(protectedCopy.path, 'dirty.txt'), 'utf8')).toBe('local edits');
    expect(readFileSync(join(clean.path, 'a.txt'), 'utf8')).toBe('base\n');
    expect(git(protectedCopy.path, 'rev-parse', 'HEAD').toString().trim()).toBe(base.head.oid);
  } finally {
    db.close();
  }
});

it('records parent merge evidence when Git status reads a child commit into its parent', async () => {
  const s = await fixture();
  const [parent] = s.copies;
  assert(parent);
  const { sessionId } = await s.workspaces.openSubSession(parent.sessionId, {
    commandId: 'create_child',
    title: 'Child',
  });
  const read = async () => (await s.request(`/api/v1/sessions/${sessionId}`)).json();
  await s.status(parent.prefix);
  expect((await read()).triage).toBeUndefined();
  const child = join(s.root, 'copies', s.binding.bindingId, sessionId);
  writeFileSync(join(child, 'child.txt'), 'reviewed change');
  git(child, 'add', '.');
  git(child, 'commit', '-qm', 'Child work');
  const branch = git(child, 'branch', '--show-current').toString().trim();
  git(parent.path, 'merge', '--ff-only', branch);
  await s.status(parent.prefix);
  expect((await read()).triage).toMatchObject({ settled: true, reason: 'parent_merged' });
  const generation = (await s.workspaces.worktree(sessionId))!.copyGeneration;
  const kept = await reclaim(s, { sessionId, path: child, prefix: '', generation }, 'merged_child');
  expect(await kept.json()).toMatchObject({
    outcome: 'kept',
    reasons: expect.arrayContaining([expect.objectContaining({ kind: 'retained_checkpoint' })]),
  });
  expect(existsSync(child)).toBe(true);
});

it('notifies the session of a ready preview and its stop through the lifecycle stream', async () => {
  const s = await fixture();
  const [copy] = s.copies;
  assert(copy);
  writeFileSync(join(copy.path, 'preview.html'), '<title>Fixture preview</title>');
  const events: string[] = [];
  const close = s.workspaces.watchPreviews(copy.sessionId, {
    changed: () => events.push('changed'),
    error: () => events.push('failed'),
  });
  try {
    await vi.waitFor(() => expect(events).toEqual(['changed']));
    const preview = await s.workspaces.startPreview(copy.sessionId, { path: 'preview.html' });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(await s.workspaces.previews(copy.sessionId)).toEqual([
      expect.objectContaining({
        leaseId: preview.leaseId,
        provenance: 'live_worktree',
        owner: { kind: 'user' },
      }),
    ]);
    await s.workspaces.stopPreview(copy.sessionId, preview.leaseId);
    await vi.waitFor(() => expect(events).toEqual(['changed', 'changed', 'changed']));
    expect(
      (await s.workspaces.previews(copy.sessionId)).filter((item) => item.state === 'ready'),
    ).toEqual([]);
  } finally {
    close();
  }
});

it('reads project history and working diffs with no session copy and leaves the source untouched', async () => {
  const { workspaces, original } = await fixture(undefined, true, []);
  const scope = { kind: 'project', id: 'default' } as const;
  const file = join(original, 'a.txt');
  writeFileSync(file, 'committed\n');
  git(original, 'commit', '-qam', 'Update the plan');
  writeFileSync(file, 'staged\n');
  git(original, 'add', 'a.txt');
  writeFileSync(file, 'working\n');
  const index = readFileSync(join(original, '.git', 'index'));
  const before = git(original, 'worktree', 'list', '--porcelain');
  const commit = git(original, 'rev-parse', 'HEAD').toString().trim();

  const binding = await workspaces.binding(scope.id);
  const status = await workspaces.gitStatus(scope);
  expect(status.target).toMatchObject({ kind: 'project', bindingId: binding?.bindingId });
  expect(
    await workspaces.gitDiff(scope, {
      target: status.target,
      side: 'unstaged',
      path: 'a.txt',
      head: status.head.oid,
      indexHash: status.indexHash,
    }),
  ).toMatchObject({ before: { text: 'staged\n' }, after: { text: 'working\n' } });
  const history = await workspaces.gitCommits?.(scope, { offset: 0 });
  expect(history?.commits[0]).toMatchObject({ sha: commit, subject: 'Update the plan' });
  const changes = await workspaces.gitComparison?.(scope, { commit });
  assert(changes?.kind === 'files');
  expect(changes.files).toMatchObject([{ path: 'a.txt', status: 'modified' }]);
  const patch = await workspaces.gitComparison?.(scope, {
    commit,
    from: changes.from,
    to: changes.to,
    path: 'a.txt',
  });
  expect(patch).toMatchObject({
    kind: 'patch',
    patch: expect.stringContaining('-base\n+committed\n'),
  });
  expect(readFileSync(file, 'utf8')).toBe('working\n');
  expect(readFileSync(join(original, '.git', 'index'))).toEqual(index);
  expect(git(original, 'worktree', 'list', '--porcelain')).toEqual(before);
});

it('discovers the original and two copies and reads each real index and worktree separately', async () => {
  const s = await fixture();
  const places = [
    { path: s.original, prefix: s.prefix, label: 'original' },
    ...s.copies.map((copy, index) => ({ ...copy, label: `copy-${index}` })),
  ];
  const targets: UserGitTarget[] = [];
  for (const place of places) {
    writeFileSync(join(place.path, 'a.txt'), `${place.label} index\n`);
    git(place.path, 'add', '--', 'a.txt');
    writeFileSync(join(place.path, 'a.txt'), `${place.label} worktree\n`);
    const view = await s.status(place.prefix);
    targets.push(view.target);
    expect(view.head.oid).toBe(git(place.path, 'rev-parse', 'HEAD').toString().trim());
    expect(view.indexHash).toBe(indexHash(place.path));
    expect(view.entries).toContainEqual(
      expect.objectContaining({ path: 'a.txt', indexStatus: 'M', worktreeStatus: 'M' }),
    );
    const common = {
      target: view.target,
      path: 'a.txt',
      head: view.head.oid,
      indexHash: view.indexHash,
    };
    expect(await s.diff(place.prefix, { ...common, side: 'staged' })).toMatchObject({
      kind: 'diff',
      target: view.target,
      before: { kind: 'text', text: 'base\n' },
      after: { kind: 'text', text: `${place.label} index\n` },
    });
    expect(await s.diff(place.prefix, { ...common, side: 'unstaged' })).toMatchObject({
      kind: 'diff',
      before: { kind: 'text', text: `${place.label} index\n` },
      after: { kind: 'text', text: `${place.label} worktree\n` },
    });
    expect(readFileSync(join(place.path, 'a.txt'), 'utf8')).toBe(`${place.label} worktree\n`);
    expect(indexHash(place.path)).toBe(view.indexHash);
  }
  expect(targets[0]).toMatchObject({
    kind: 'project',
    projectId: 'default',
    bindingId: s.binding.bindingId,
  });
  for (const [index, copy] of s.copies.entries())
    expect(targets[index + 1]).toMatchObject({
      kind: 'session',
      sessionId: copy.sessionId,
      bindingId: s.binding.bindingId,
      copyGeneration: copy.generation,
    });
  expect(new Set(targets.map((target) => JSON.stringify(target))).size).toBe(3);
});

it('refuses foreign target identities and a stale index without reading another copy', async () => {
  const s = await fixture();
  const copy = s.copies[0];
  assert(copy);
  const view = await s.status(copy.prefix);
  assert(view.target.kind === 'session');
  const request: GitDiffRequest = {
    target: view.target,
    side: 'staged',
    path: 'a.txt',
    head: view.head.oid,
    indexHash: view.indexHash,
  };
  for (const target of [
    { ...view.target, hostId: 'different-host' },
    { ...view.target, bindingId: 'different-binding' },
    { ...view.target, copyGeneration: view.target.copyGeneration + 1 },
  ]) {
    const response = await s.request(`${copy.prefix}/diff?${diffQuery({ ...request, target })}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  }
  writeFileSync(join(copy.path, 'a.txt'), 'new staged content\n');
  git(copy.path, 'add', '--', 'a.txt');
  const stale = await s.request(`${copy.prefix}/diff?${diffQuery(request)}`);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('base\n');
  expect(readFileSync(join(copy.path, 'a.txt'), 'utf8')).toBe('new staged content\n');
});

it('rejects malformed queries and traversal while preserving an encoded Unicode/newline path', async () => {
  const s = await fixture();
  const path = "공백 이름\n'quoted'.txt";
  writeFileSync(join(s.original, path), 'untracked UTF-8\n');
  writeFileSync(join(s.root, 'outside.txt'), 'outside secret fixture\n');
  const view = await s.status(s.prefix);
  expect(view.entries).toContainEqual(expect.objectContaining({ kind: 'untracked', path }));
  const request: GitDiffRequest = {
    target: view.target,
    side: 'untracked',
    path,
    head: view.head.oid,
    indexHash: view.indexHash,
  };
  expect(await s.diff(s.prefix, request)).toMatchObject({
    kind: 'diff',
    path,
    before: { kind: 'absent' },
    after: { kind: 'text', text: 'untracked UTF-8\n' },
  });
  for (const patch of [{ target: '{' }, { side: 'invalid' }, { indexHash: 'invalid' }]) {
    const query = diffQuery(request);
    for (const [name, value] of Object.entries(patch)) query.set(name, value);
    const response = await s.request(`${s.prefix}/diff?${query}`);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('outside secret fixture');
  }
  const traversal = await s.request(
    `${s.prefix}/diff?${diffQuery({ ...request, path: '../outside.txt' })}`,
  );
  expect(traversal.status).toBe(403);
  const traversalError = await traversal.json();
  expect(traversalError).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
  expect(JSON.stringify(traversalError)).not.toContain('outside secret fixture');
  expect((await s.request(`${s.prefix}/status?unknown=true`)).status).toBe(400);
});

it('refuses parent repository discovery after the bound original loses its Git root', async () => {
  const s = await fixture();
  git(s.root, 'init', '-q');
  writeFileSync(join(s.root, 'parent.txt'), 'parent repository must stay separate\n');
  git(s.root, 'add', '--', 'parent.txt');
  git(s.root, 'commit', '-qm', 'parent');
  renameSync(join(s.original, '.git'), join(s.root, 'original-git-backup'));
  const response = await s.request(`${s.prefix}/status`);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
});

it('stages through the client with a readable receipt, only in the addressed copy', async () => {
  const f = await fixture();
  const [a, b] = f.copies;
  assert(a && b);
  writeFileSync(join(a.path, 'a.txt'), 'changed in A\n');
  writeFileSync(join(b.path, 'a.txt'), 'changed in B\n');
  const before = await f.status(a.prefix);
  assert(before.target.kind === 'session');
  const { kind: _kind, ...target } = before.target;
  const command = {
    kind: 'stage' as const,
    workingHashes: [before.entries.find((entry) => entry.path === 'a.txt')?.workingHash ?? null],
    operationId: 'http_stage',
    target,
    expect: { head: before.head.oid, indexHash: before.indexHash },
    paths: ['a.txt'],
  };
  const { workingHashes: _hashes, ...legacy } = command;
  expect(
    await f.workspaces.gitChange(a.sessionId, { ...legacy, operationId: 'legacy_stage' }),
  ).toMatchObject({ state: 'failed', result: { code: 'REVISION_CONFLICT' } });
  expect(indexHash(a.path)).toBe(before.indexHash);
  const receipt = await f.workspaces.gitChange(a.sessionId, command);
  expect(receipt).toMatchObject({ kind: 'git.stage', state: 'succeeded' });
  expect(await f.workspaces.gitOperation(a.sessionId, 'http_stage')).toEqual(receipt);
  expect((await f.status(a.prefix)).entries[0]).toMatchObject({ path: 'a.txt', indexStatus: 'M' });
  // The other copy and the original keep their own index.
  expect((await f.status(b.prefix)).entries[0]).toMatchObject({
    indexStatus: '.',
    worktreeStatus: 'M',
  });
  expect(indexHash(f.original)).toBe((await f.status(f.prefix)).indexHash);
  const post = (path: string, body: unknown) =>
    f.call(`${f.server.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (await post(`${b.prefix}/operations`, { ...command, operationId: 'wrong_session' })).status,
  ).toBe(400);
  expect((await post(`${a.prefix}/operations`, { ...command, paths: [] })).status).toBe(400);
  // The linked original has no write route.
  expect((await post(`${f.prefix}/operations`, command)).status).toBe(404);
});

it('reviews and stages one real index hunk through the scoped HTTP boundary', async () => {
  const f = await fixture();
  const [a, b] = f.copies;
  assert(a && b);
  const base = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n') + '\n';
  writeFileSync(join(a.path, 'a.txt'), base);
  git(a.path, 'add', '--', 'a.txt');
  git(a.path, 'commit', '-qm', 'hunk base');
  const edited = base.replace('line 3\n', 'first edit\n').replace('line 26\n', 'second edit\n');
  writeFileSync(join(a.path, 'a.txt'), edited);
  const before = await f.status(a.prefix);
  assert(before.target.kind === 'session');
  const input: GitDiffRequest = {
    target: before.target,
    side: 'unstaged',
    path: 'a.txt',
    head: before.head.oid,
    indexHash: before.indexHash,
  };
  const response = await f.request(`${a.prefix}/hunks?${diffQuery(input)}`);
  expect(response.status).toBe(200);
  const hunks = await response.json();
  expect(hunks).toMatchObject({ kind: 'hunks', target: before.target, path: 'a.txt' });
  expect(hunks.hunks).toHaveLength(2);
  const { kind: _kind, ...target } = before.target;
  const command = {
    kind: 'stage_hunks',
    operationId: 'http_hunk',
    target,
    expect: { head: before.head.oid, indexHash: before.indexHash },
    path: 'a.txt',
    identity: hunks.identity,
    hunkIds: [hunks.hunks[0].id],
  };
  const post = (path: string, body: unknown) =>
    f.call(`${f.server.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await post(`${b.prefix}/advanced-operations`, command)).status).toBe(400);
  expect(
    (await post(`${a.prefix}/advanced-operations`, { ...command, patch: 'untrusted' })).status,
  ).toBe(400);
  const applied = await post(`${a.prefix}/advanced-operations`, command);
  expect(applied.status).toBe(200);
  const receipt = await applied.json();
  expect(receipt).toMatchObject({ state: 'succeeded', kind: 'git.stage_hunks' });
  expect(await (await post(`${a.prefix}/advanced-operations`, command)).json()).toEqual(receipt);
  expect(await (await f.request(`${a.prefix}/advanced-operations/http_hunk`)).json()).toEqual(
    receipt,
  );
  expect(git(a.path, 'show', ':a.txt').toString()).toBe(base.replace('line 3\n', 'first edit\n'));
  expect(readFileSync(join(a.path, 'a.txt'), 'utf8')).toBe(edited);
  expect(readFileSync(join(b.path, 'a.txt'), 'utf8')).toBe('base\n');
  expect(readFileSync(join(f.original, 'a.txt'), 'utf8')).toBe('base\n');
  const sequence = await f.request(`${a.prefix}/sequence`);
  expect(sequence.status).toBe(200);
  expect(await sequence.json()).toMatchObject({ target, sequence: null, conflicts: [] });
  expect((await f.request(`${a.prefix}/sequence?root=/tmp`)).status).toBe(400);
  expect((await f.request(`${a.prefix}/conflict?target=broken`)).status).toBe(400);
});

it('merges the observed head and leaves branch deletion, which needs this copy’s own push, to its own command', async () => {
  let branch = '',
    head = '',
    base = '',
    state = 'OPEN',
    siblingState = 'OPEN',
    outcome = 'SUCCESS',
    mergeable = 'MERGEABLE';
  let children = true;
  const writes: string[][] = [];
  const number = 14,
    repository = 'acme/widgets',
    url = 'https://github.com/acme/widgets/pull/14';
  const f = await fixture(
    {
      clock: new FakeClock(),
      gh: async (args) => {
        if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
        if (args[1] === 'list' && args.includes('--base'))
          return { code: 0, stdout: JSON.stringify(children ? [{ number: 19 }] : []) };
        if (args[1] === 'list' || (args[1] === 'view' && args[0] === 'pr')) {
          const pr = {
            number,
            url,
            state,
            title: 'Opened elsewhere',
            isDraft: false,
            headRefName: branch,
            headRefOid: head,
            baseRefName: 'main',
            baseRefOid: base,
            headRepositoryOwner: { login: 'acme' },
            headRepository: { name: 'widgets' },
            mergeable,
            statusCheckRollup: [{ conclusion: outcome, status: 'COMPLETED' }],
            updatedAt: '2026-01-01T00:00:00Z',
          };
          const other = {
            ...pr,
            number: number + 1,
            url: 'https://github.com/acme/widgets/pull/15',
            state: siblingState,
            baseRefName: 'release',
            updatedAt: '2025-12-01T00:00:00Z',
          };
          const wanted = args[args.indexOf('--state') + 1];
          const response =
            args[1] === 'list'
              ? [pr, other].filter((row) => wanted !== 'open' || row.state === 'OPEN')
              : args[2] === String(other.number)
                ? other
                : pr;
          return { code: 0, stdout: JSON.stringify(response) };
        }
        if (args.includes('PUT')) {
          writes.push(args);
          state = 'MERGED';
          return { code: 0, stdout: 'a'.repeat(40) };
        }
        if (args.includes('graphql')) {
          writes.push(args);
          return { code: 0, stdout: '{}' };
        }
        if (args[0] === 'repo')
          return {
            code: 0,
            stdout: JSON.stringify({ id: 'repo_id', defaultBranchRef: { name: 'main' } }),
          };
        return { code: 1, stdout: '' };
      },
    },
    true,
  );
  const copy = f.copies[0]!;
  const remote = join(f.root, 'bare.git');
  execFileSync('git', ['init', '--bare', '-q', remote]);
  const ssh = join(f.root, 'transport.sh');
  writeFileSync(
    ssh,
    `case "$*" in *git-receive-pack*) exec git-receive-pack '${remote}';; *git-upload-pack*) exec git-upload-pack '${remote}';; *) exit 1;; esac\n`,
  );
  git(f.original, 'config', 'core.sshCommand', `sh '${ssh}'`);
  git(f.original, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(f.original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(f.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  base = git(f.original, 'rev-parse', 'HEAD').toString().trim();
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Session change');
  head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  branch = git(copy.path, 'branch', '--show-current').toString().trim();
  const target = {
    repository,
    number,
    copyGeneration: copy.generation,
    head: { branch, commit: head },
    base: { branch: 'main', commit: base },
  };
  const request = async (action: string, operationId: string, value = target) => {
    const res = await f.call(
      f.server.url + '/api/v1/sessions/' + copy.sessionId + '/pull-request/' + action,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId, target: value }),
      },
    );
    return { status: res.status, body: await res.json() };
  };
  const view = () => f.workspaces.pullRequest(copy.sessionId, true);
  const mergedElsewhere = async () => {
    [state, siblingState] = ['MERGED', 'CLOSED'];
    const read = await view();
    [state, siblingState] = ['OPEN', 'OPEN'];
    return read;
  };
  expect(await view()).toMatchObject({ mergeTarget: target });
  expect(await mergedElsewhere()).not.toHaveProperty('deleteTarget');
  const status = await f.status(copy.prefix);
  assert(status.target.kind === 'session');
  const { kind: _kind, ...workspace } = status.target;
  git(copy.path, 'push', '-q', remote, 'HEAD:refs/heads/' + branch);
  const noOp = await f.workspaces.gitChange(copy.sessionId, {
    operationId: 'noop_push',
    kind: 'push',
    remote: 'origin',
    branch,
    runHooks: false,
    target: workspace,
    expect: { head, indexHash: status.indexHash },
  });
  expect(noOp).toMatchObject({ state: 'succeeded' });
  expect(noOp.result).not.toHaveProperty('pushed');
  expect(await mergedElsewhere()).not.toHaveProperty('deleteTarget');
  git(copy.path, 'commit', '--allow-empty', '-qm', 'A new session push');
  head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  target.head.commit = head;
  const push = await f.workspaces.gitChange(copy.sessionId, {
    operationId: 'confirmed_push',
    kind: 'push',
    remote: 'origin',
    branch,
    runHooks: false,
    target: workspace,
    expect: { head, indexHash: status.indexHash },
  });
  expect(push.state).toBe('succeeded');
  expect(
    git(remote, 'rev-parse', 'refs/heads/' + branch)
      .toString()
      .trim(),
  ).toBe(head);
  expect.soft(await view()).toMatchObject({ mergeTarget: target });
  expect(await mergedElsewhere()).toMatchObject({ kind: 'none', deleteTarget: target });
  expect(
    await request('merge', 'different_pr', {
      ...target,
      number: number + 1,
      base: { branch: 'release', commit: base },
    }),
  ).toMatchObject({ status: 409, body: { error: { reason: 'pr_changed' } } });
  expect(writes).toEqual([]);
  outcome = 'FAILURE';
  expect
    .soft((await request('merge', 'red')).body)
    .toMatchObject({ error: { reason: 'checks_not_passed' } });
  outcome = 'SUCCESS';
  mergeable = 'UNKNOWN';
  expect
    .soft((await request('merge', 'unknown')).body)
    .toMatchObject({ error: { reason: 'not_mergeable' } });
  mergeable = 'MERGEABLE';
  expect
    .soft(
      (
        await request('merge', 'moved', {
          ...target,
          base: { branch: 'main', commit: 'b'.repeat(40) },
        })
      ).body,
    )
    .toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  expect(writes).toEqual([]);
  const [one, two] = await Promise.all([
    request('merge', 'merge_once'),
    request('merge', 'merge_once'),
  ]);
  expect(one).toEqual({ status: 200, body: { number, url, mergeCommit: 'a'.repeat(40) } });
  expect(two).toEqual(one);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toContain('sha=' + head);
  expect(await request('merge', 'merge_once')).toEqual(one);
  expect((await request('merge', 'merge_once', { ...target, number: 23 })).status).toBe(409);
  expect((await request('delete-branch', 'has_child')).body).toMatchObject({
    error: { reason: 'branch_is_base' },
  });
  expect(writes).toHaveLength(1);
  children = false;
  expect(await request('delete-branch', 'sibling_open')).toMatchObject({
    status: 403,
    body: { error: { code: 'CAPABILITY_DENIED', reason: 'branch_in_use' } },
  });
  expect(writes).toHaveLength(1);
  siblingState = 'CLOSED';
  expect((await request('delete-branch', 'delete_once')).body).toEqual({ number, branch });
  expect((await request('delete-branch', 'delete_once')).body).toEqual({ number, branch });
  expect(writes).toHaveLength(2);
});

it('offers a merge with no checks and without this copy’s push, and none while a check fails or runs', async () => {
  let branch = '',
    head = '',
    base = '';
  let checks: unknown[] = [];
  const writes: string[][] = [];
  const number = 14,
    repository = 'acme/widgets',
    url = 'https://github.com/acme/widgets/pull/14';
  const pr = () => ({
    number,
    url,
    state: 'OPEN',
    title: 'Pushed by the agent',
    isDraft: false,
    headRefName: branch,
    headRefOid: head,
    baseRefName: 'main',
    baseRefOid: base,
    headRepositoryOwner: { login: 'acme' },
    headRepository: { name: 'widgets' },
    mergeable: 'MERGEABLE',
    statusCheckRollup: checks,
    updatedAt: '2026-01-01T00:00:00Z',
  });
  const f = await fixture(
    {
      clock: new FakeClock(),
      gh: async (args) => {
        if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
        if (args[1] === 'list') return { code: 0, stdout: JSON.stringify([pr()]) };
        if (args[1] === 'view' && args[0] === 'pr')
          return { code: 0, stdout: JSON.stringify(pr()) };
        if (args.includes('PUT')) {
          writes.push(args);
          return { code: 0, stdout: 'c'.repeat(40) };
        }
        return { code: 1, stdout: '' };
      },
    },
    true,
  );
  const copy = f.copies[0]!;
  git(f.original, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(f.original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(f.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  base = git(f.original, 'rev-parse', 'HEAD').toString().trim();
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Pushed from a shell');
  head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  branch = git(copy.path, 'branch', '--show-current').toString().trim();
  const target = {
    repository,
    number,
    copyGeneration: copy.generation,
    head: { branch, commit: head },
    base: { branch: 'main', commit: base },
  };
  const merge = async (operationId: string) => {
    const res = await f.call(
      `${f.server.url}/api/v1/sessions/${copy.sessionId}/pull-request/merge`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId, target }),
      },
    );
    return { status: res.status, body: await res.json() };
  };
  const view = () => f.workspaces.pullRequest(copy.sessionId, true);
  expect.soft(await view()).toMatchObject({ kind: 'open', mergeTarget: target });
  const blocking = [
    { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '' },
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'StatusContext', context: 'ci/build', state: 'PENDING' },
  ];
  for (const [index, check] of blocking.entries()) {
    checks = [
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
      check,
    ];
    expect.soft(await view()).not.toHaveProperty('mergeTarget');
    expect
      .soft(await merge(`blocked_${index}`))
      .toMatchObject({ status: 403, body: { error: { reason: 'checks_not_passed' } } });
  }
  checks = [
    {
      __typename: 'CheckRun',
      name: 'test',
      workflowName: 'CI',
      status: 'COMPLETED',
      conclusion: 'CANCELLED',
      startedAt: '2026-01-01T00:00:00Z',
      completedAt: '2026-01-01T00:01:00Z',
    },
    {
      __typename: 'CheckRun',
      name: 'test',
      workflowName: 'CI',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      startedAt: '2026-01-01T00:01:00Z',
      completedAt: '2026-01-01T00:04:00Z',
    },
    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED' },
  ];
  expect.soft(await view()).toMatchObject({
    pr: { checks: { passed: 2, failed: 0, pending: 0 } },
    mergeTarget: target,
  });
  expect(writes).toEqual([]);
  checks = [];
  expect(await merge('unchecked')).toEqual({
    status: 200,
    body: { number, url, mergeCommit: 'c'.repeat(40) },
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toContain(`sha=${head}`);
});

it('lists branch candidates and pins a new copy and its apply baseline to the selected history', async () => {
  const f = await fixture({ clock: new FakeClock() }, true);
  const initial = git(f.original, 'rev-parse', 'HEAD').toString().trim();
  git(f.original, 'switch', '-qc', 'feature-base');
  writeFileSync(join(f.original, 'feature.txt'), 'feature only\n');
  git(f.original, 'add', '.');
  git(f.original, 'commit', '-qm', 'Feature base');
  const selected = git(f.original, 'rev-parse', 'HEAD').toString().trim(),
    tree = git(f.original, 'rev-parse', 'HEAD^{tree}').toString().trim();
  git(f.original, 'update-ref', 'refs/remotes/origin/feature-base', selected);
  git(f.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature-base');
  git(f.original, 'switch', '--detach', initial);
  git(f.original, 'tag', 'ambiguous', selected);
  const result = await f.repository.createSession({ projectId: 'default', title: 'Chosen branch' });
  assert(result.ok);
  const id = result.session.sessionId;
  const post = async (body: unknown) =>
    f.call(f.server.url + '/api/v1/sessions/' + id + '/worktree', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const refs = await f.request(f.prefix + '/refs?limit=2');
  expect.soft(refs.status).toBe(200);
  if (refs.ok) {
    const rows: { ref: string; commit: string }[] = [];
    let page = await refs.json();
    while (true) {
      expect(page.refs.length).toBeLessThanOrEqual(2);
      rows.push(...page.refs);
      if (page.nextOffset === null) break;
      page = await (await f.request(f.prefix + '/refs?limit=2&offset=' + page.nextOffset)).json();
    }
    expect(rows).toContainEqual({ ref: 'refs/heads/feature-base', commit: selected });
    expect(rows).toContainEqual({ ref: 'refs/remotes/origin/feature-base', commit: selected });
    expect(rows.some((r) => r.ref.endsWith('/HEAD') || r.ref.startsWith('refs/tags'))).toBe(false);
  }
  for (const [ref, code] of [
    ['HEAD~1', 'SCHEMA_INVALID'],
    ['refs/tags/ambiguous', 'SCHEMA_INVALID'],
    ['refs/heads/missing', 'TARGET_NOT_FOUND'],
  ]) {
    const invalid = await post({ baseRef: ref });
    expect(await invalid.json()).toMatchObject({ error: { code } });
    expect(await f.workspaces.worktree(id)).toBeNull();
  }
  const made = await post({ baseRef: 'refs/remotes/origin/feature-base' });
  expect(made.status).toBe(201);
  expect(await made.json()).toMatchObject({ worktree: { baseCommit: selected } });
  const path = join(f.root, 'copies', f.binding.bindingId, id);
  expect(readFileSync(join(path, 'feature.txt'), 'utf8')).toBe('feature only\n');
  git(f.original, 'update-ref', 'refs/remotes/origin/feature-base', initial);
  expect((await f.workspaces.worktree(id))?.baseCommit).toBe(selected);
  const db = openDatabase(join(f.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    expect(
      db
        .prepare('SELECT common_tree,initial_tree FROM result_copy_lineage WHERE session_id=?')
        .get(id),
    ).toEqual({
      initial_tree: tree,
      common_tree: git(f.original, 'rev-parse', initial + '^{tree}')
        .toString()
        .trim(),
    });
  } finally {
    db.close();
  }
});

it.each([false, true])(
  'rebases a divergent pull onto its fetched tracking commit, including conflict resolution (%s)',
  async (conflicts) => {
    const f = await fixture({ clock: new FakeClock() }, true);
    const copy = f.copies[0]!,
      remote = join(f.root, 'remote.git');
    git(f.original, 'init', '--bare', '-q', remote);
    git(f.original, 'remote', 'add', 'origin', remote);
    git(f.original, 'push', '-q', 'origin', 'HEAD:refs/heads/release');
    const branch = git(copy.path, 'branch', '--show-current').toString().trim();
    git(copy.path, 'branch', '--set-upstream-to', 'origin/release', branch);
    git(copy.path, 'branch', 'origin/release', 'HEAD');
    writeFileSync(join(f.original, conflicts ? 'a.txt' : 'remote.txt'), 'upstream\n');
    git(f.original, 'add', '.');
    git(f.original, 'commit', '-qm', 'Remote');
    git(f.original, 'push', '-q', 'origin', 'HEAD:refs/heads/release');
    const upstream = git(f.original, 'rev-parse', 'HEAD').toString().trim();
    writeFileSync(join(copy.path, 'a.txt'), 'local\n');
    git(copy.path, 'add', '.');
    git(copy.path, 'commit', '-qm', 'Local');
    const before = await f.workspaces.gitSequence(copy.sessionId);
    const cmd = {
      kind: 'pull' as const,
      operationId: 'ff_pull',
      target: before.target,
      expect: { head: before.head, indexHash: before.indexHash },
      remote: 'origin',
      branch: 'release',
    };
    const pull = await f.workspaces.gitChange(copy.sessionId, cmd);
    const ref = 'refs/remotes/origin/release';
    expect.soft(pull).toMatchObject({
      state: 'failed',
      result: { reason: 'non_fast_forward', rebaseTarget: { ref, commit: upstream } },
    });
    const sequence = await f.workspaces.gitSequence(copy.sessionId);
    expect.soft(sequence).toMatchObject({ upstream: { ref, commit: upstream } });
    const start = {
      ...sequenceBasis(sequence, 'rebase_remote'),
      kind: 'rebase' as const,
      branchSource: 'remote_tracking' as const,
      branch: ref,
      branchCommit: upstream,
      runHooks: false,
      author: supplied,
    };
    const stale = await f.workspaces.changeGitSequence(copy.sessionId, {
      ...start,
      operationId: 'stale_remote',
      branchCommit: before.head!,
    });
    expect(stale).toMatchObject({
      state: 'failed',
      result: { error: { code: 'REVISION_CONFLICT' } },
    });
    const out = await f.workspaces.changeGitSequence(copy.sessionId, start);
    expect(out).toMatchObject({
      state: 'succeeded',
      result: { kind: conflicts ? 'conflicted' : 'applied' },
    });
    if (conflicts) {
      writeFileSync(join(copy.path, 'a.txt'), 'resolved\n');
      git(copy.path, 'add', 'a.txt');
      const stopped = await f.workspaces.gitSequence(copy.sessionId);
      const end = await f.workspaces.changeGitSequence(copy.sessionId, {
        ...sequenceBasis(stopped, 'finish_remote'),
        kind: 'continue',
        runHooks: false,
      });
      expect(end).toMatchObject({
        state: 'succeeded',
        result: { kind: 'applied', sequence: null },
      });
    }
    expect(git(copy.path, 'rev-parse', 'HEAD^').toString().trim()).toBe(upstream);
    expect(await f.workspaces.gitChange(copy.sessionId, cmd)).toEqual(pull);
    expect(await f.workspaces.changeGitSequence(copy.sessionId, start)).toEqual(out);
  },
);

it('pages pinned commits and compares the first parent or a selected ref with a literal path and whitespace mode', async () => {
  const f = await fixture({ clock: new FakeClock() }, true);
  const copy = f.copies[0]!;
  const read = async (
    endpoint: string,
    params: Record<string, string> = {},
    prefix = copy.prefix,
  ) => {
    const res = await f.request(prefix + '/' + endpoint + '?' + new URLSearchParams(params));
    return { status: res.status, body: await res.json() };
  };
  const base = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  git(copy.path, 'branch', 'comparison-base', base);
  writeFileSync(join(copy.path, 'a.txt'), '  base\n');
  writeFileSync(join(copy.path, '[feature].txt'), 'feature\n');
  git(copy.path, 'add', '.');
  git(copy.path, 'commit', '-qm', 'Feature');
  const head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  const commits = await read('commits', { limit: '1' });
  expect(commits).toMatchObject({
    status: 200,
    body: { head, commits: [{ sha: head, subject: 'Feature' }], nextOffset: 1 },
  });
  git(copy.path, 'commit', '--allow-empty', '-qm', 'New after page one');
  expect(await read('commits', { head, offset: '1', limit: '1' })).toMatchObject({
    body: { commits: [{ sha: base }], nextOffset: null },
  });
  const localBranch = git(copy.path, 'branch', '--show-current').toString().trim();
  git(copy.path, 'switch', '-qc', 'incoming', base);
  writeFileSync(join(copy.path, 'incoming.txt'), 'incoming\n');
  git(copy.path, 'add', 'incoming.txt');
  git(copy.path, 'commit', '-qm', 'Incoming');
  git(copy.path, 'switch', '-q', localBranch);
  git(copy.path, 'merge', '--no-ff', '-qm', 'Merge incoming', 'incoming');
  const merge = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
  expect((await read('comparison', { commit: merge })).body.files).toMatchObject([
    { path: 'incoming.txt', status: 'added' },
  ]);
  const byCommit = { commit: head };
  const full = await read('comparison', byCommit);
  expect(full.body.files.map((file: { path: string }) => file.path).sort()).toEqual([
    '[feature].txt',
    'a.txt',
  ]);
  const compact = await read('comparison', { ...byCommit, ignoreWhitespace: '1', limit: '1' });
  expect(compact.body).toMatchObject({
    kind: 'files',
    files: [{ path: '[feature].txt', additions: 1 }],
    nextOffset: null,
  });
  const patch = await read('comparison', {
    ...byCommit,
    path: '[feature].txt',
    from: compact.body.from,
    to: compact.body.to,
  });
  expect(patch.body).toMatchObject({
    kind: 'patch',
    patch: expect.stringContaining('+feature'),
    truncated: false,
  });
  expect((await read('comparison', { commit: base }, f.prefix)).body.files).toMatchObject([
    { path: 'a.txt', status: 'added' },
  ]);
  writeFileSync(join(copy.path, 'untracked.txt'), 'not committed');
  const basis = { baseRef: 'refs/heads/incoming', ignoreWhitespace: '1' };
  const staged = git(copy.path, 'write-tree').toString();
  const branch = await read('comparison', { ...basis, limit: '1' });
  expect(branch.body).toMatchObject({
    kind: 'files',
    files: [{ path: '[feature].txt' }],
    nextOffset: 1,
  });
  expect(
    (
      await read('comparison', {
        ...basis,
        from: branch.body.from,
        to: branch.body.to,
        offset: '1',
        limit: '1',
      })
    ).body.files,
  ).toMatchObject([{ path: 'untracked.txt' }]);
  writeFileSync(join(copy.path, 'untracked.txt'), 'later');
  expect(
    (
      await read('comparison', {
        ...basis,
        from: branch.body.from,
        to: branch.body.to,
        path: 'untracked.txt',
      })
    ).status,
  ).toBe(409);
  expect(git(copy.path, 'write-tree').toString()).toBe(staged);
  expect((await read('comparison', { baseRef: 'HEAD~1' })).status).toBe(400);
  expect((await read('comparison', { ...byCommit, path: '../outside' })).status).not.toBe(200);
  writeFileSync(join(copy.path, 'binary.bin'), Buffer.from([0, 1, 2]));
  writeFileSync(join(copy.path, 'large.txt'), 'line\n'.repeat(90000));
  expect((await read('comparison', { ...basis, path: 'binary.bin' })).body).toMatchObject({
    kind: 'patch',
    binary: true,
  });
  const large = await read('comparison', { ...basis, path: 'large.txt' });
  expect(large.body.truncated).toBe(true);
  expect(Buffer.byteLength(large.body.patch)).toBeLessThanOrEqual(256 * 1024);
});

it('resumes only PR creation after push succeeded and the server restarts, using the three original step receipts', async () => {
  let failed = true,
    uncertain = false,
    creates = 0,
    open = false,
    branch = '',
    head = '';
  const gh = async (args: string[]): Promise<GhResult> => {
    if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
    if (args[1]?.includes('/commits/')) return { code: 0, stdout: head };
    if (args[1]?.includes('/compare/')) return { code: 0, stdout: base };
    if (args[1] === 'create') {
      creates++;
      if (uncertain) return { code: 'timeout', stdout: '' };
      if (failed) return { code: 1, stdout: '', stderr: 'HTTP 422: refused' };
      open = true;
      return { code: 0, stdout: 'https://github.com/acme/widgets/pull/29' };
    }
    if (args[1] === 'list')
      return {
        code: 0,
        stdout: JSON.stringify(
          open
            ? [
                {
                  number: 29,
                  url: 'https://github.com/acme/widgets/pull/29',
                  title: 'Ship',
                  state: 'OPEN',
                  isDraft: false,
                  headRefName: branch,
                  headRefOid: head,
                  baseRefName: 'main',
                  headRepositoryOwner: { login: 'acme' },
                  headRepository: { name: 'widgets' },
                  updatedAt: '2026-01-01T00:00:00Z',
                },
              ]
            : [],
        ),
      };
    return { code: 1, stdout: '' };
  };
  const f = await fixture({ clock: new FakeClock(), gh }, true),
    copy = f.copies[0]!;
  const base = git(f.original, 'rev-parse', 'HEAD').toString().trim();
  const remote = join(f.root, 'ship.git');
  git(f.original, 'init', '--bare', '-q', remote);
  const ssh = join(f.root, 'ship-transport.sh');
  writeFileSync(
    ssh,
    `case "$*" in *git-receive-pack*) exec git-receive-pack '${remote}';; *git-upload-pack*) exec git-upload-pack '${remote}';; *) exit 1;; esac\n`,
  );
  git(f.original, 'config', 'core.sshCommand', `sh '${ssh}'`);
  git(f.original, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(f.original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(f.original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  branch = git(copy.path, 'branch', '--show-current').toString().trim();
  const ids = { commitId: 'ship_commit', pushId: 'ship_push', prId: 'ship_pr' };
  const suffix =
    '/api/v1/sessions/' + copy.sessionId + '/worktree/git/ship?' + new URLSearchParams(ids);
  expect
    .soft(await (await f.request(suffix)).json())
    .toEqual({ commit: null, push: null, pr: null });
  writeFileSync(join(copy.path, 'carried.txt'), 'staged\n');
  git(copy.path, 'add', 'carried.txt');
  writeFileSync(join(copy.path, 'left.txt'), 'private unstaged text\n');
  const status = await f.status(copy.prefix);
  assert(status.target.kind === 'session');
  const { kind: _, ...target } = status.target;
  const commit = await f.workspaces.gitChange(copy.sessionId, {
    kind: 'commit',
    operationId: ids.commitId,
    target,
    expect: { head: status.head.oid, indexHash: status.indexHash },
    staged: ['carried.txt'],
    message: 'Ship',
    runHooks: false,
    author: supplied,
  });
  expect(commit.state).toBe('succeeded');
  const committed = await f.status(copy.prefix);
  head = committed.head.oid!;
  expect(git(copy.path, 'ls-tree', '--name-only', head).toString()).not.toContain('left.txt');
  const push = await f.workspaces.gitChange(copy.sessionId, {
    kind: 'push',
    operationId: ids.pushId,
    target,
    expect: { head, indexHash: committed.indexHash },
    remote: 'origin',
    branch,
    runHooks: false,
  });
  expect(push.state).toBe('succeeded');
  const draft = await f.workspaces.pullRequestDraft(copy.sessionId, { operationId: 'ship_draft' });
  const request = {
    operationId: ids.prId,
    head: draft.head,
    base: draft.base,
    repository: draft.repository,
    mergeBase: draft.mergeBase,
    title: 'Ship',
    body: 'Private PR body',
  };
  await expect(f.workspaces.openPullRequest(copy.sessionId, request)).rejects.toMatchObject({
    code: 'POLICY_ERROR',
  });
  expect(creates).toBe(1);
  await f.server.close();
  const token = 'ship-restart-0123456789abcdef0123456789';
  const second = await startCorralServer({
    workspace: join(f.root, 'workspace'),
    worktreeRoot: join(f.root, 'copies'),
    bootstrapToken: token,
    port: 0,
    clock: new FakeClock(),
    gh,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
  });
  try {
    const login = await fetch(second.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: second.url, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ token }),
    });
    const headers = {
      origin: second.url,
      'content-type': 'application/json',
      cookie: login.headers.get('set-cookie')!.split(';')[0]!,
      'x-corral-csrf': login.headers.get('x-corral-csrf')!,
      connection: 'close',
    };
    const read = async () => (await fetch(second.url + suffix, { headers })).json();
    const retry = async (body: unknown) =>
      fetch(second.url + '/api/v1/sessions/' + copy.sessionId + '/pull-request', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    const stopped = await read();
    expect(stopped).toMatchObject({
      commit: { state: 'succeeded', head },
      push: { state: 'succeeded', head },
      pr: { operationId: ids.prId, state: 'failed', code: 'POLICY_ERROR' },
    });
    expect(JSON.stringify(stopped)).not.toContain('Private PR body');
    failed = false;
    expect((await retry(request)).status).toBe(200);
    expect(await read()).toMatchObject({
      commit: stopped.commit,
      push: stopped.push,
      pr: { state: 'succeeded', number: 29, url: 'https://github.com/acme/widgets/pull/29' },
    });
    expect((await retry(request)).status).toBe(200);
    expect((await retry({ ...request, title: 'Another request' })).status).toBe(409);
    expect(creates).toBe(2);
    open = false;
    uncertain = true;
    const lost = { ...request, operationId: 'ship_lost' };
    expect((await (await retry(lost)).json()).error.code).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect((await (await retry(lost)).json()).error.code).toBe('REQUEST_OUTCOME_UNKNOWN');
    expect((await retry({ ...lost, title: 'Changed' })).status).toBe(409);
    open = true;
    expect(await (await retry(lost)).json()).toMatchObject({ pr: { number: 29, headSha: head } });
    open = false;
    expect(await (await retry(lost)).json()).toMatchObject({ pr: { number: 29, headSha: head } });
    expect(creates).toBe(3);
    const outsider = await fetch(
      second.url + suffix.replace(copy.sessionId, f.copies[1]!.sessionId),
      { headers },
    );
    expect(await outsider.json()).toEqual({ commit: null, push: null, pr: null });
    expect(
      git(remote, 'rev-parse', 'refs/heads/' + branch)
        .toString()
        .trim(),
    ).toBe(head);
    expect(await second.closeIfIdle()).toBe(true);
  } finally {
    await second.close();
  }
});

type CleanupFixture = Awaited<ReturnType<typeof fixture>>;
const off = {
  worktreeOnDelete: false,
  worktreeOnMerge: false,
  worktreeAfterDays: null as number | null,
  worktreeSettledAfterDays: null as number | null,
  worktreeUnchanged: false,
};
const day = 86_400_000;
const settingsPath = '/api/v1/settings/worktree-cleanup';
const ledgerPath = '/api/v1/projects/default/worktree-cleanup/receipts';
const cleanupHttp = (s: CleanupFixture, url: string, body: unknown, method = 'POST') =>
  s.call(s.server.url + url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
async function cleanupRules(s: CleanupFixture, rules: Partial<typeof off>) {
  const read = await s.request(settingsPath);
  expect(read.status).toBe(200);
  const current = await read.json();
  const saved = await cleanupHttp(
    s,
    settingsPath,
    { revision: current.revision, rules: { ...off, ...rules } },
    'PUT',
  );
  expect(saved.status).toBe(200);
  return saved.json();
}
function reclaim(s: CleanupFixture, copy: CleanupFixture['copies'][number], commandId: string) {
  return cleanupHttp(
    s,
    '/api/v1/projects/default/worktree-candidates/' + copy.sessionId + '/remove',
    {
      commandId,
      copyGeneration: copy.generation,
    },
  );
}
async function cleanupReceipt(
  s: CleanupFixture,
  sessionId: string,
  match: Record<string, unknown>,
) {
  await vi.waitFor(
    async () => {
      const read = await s.request(ledgerPath);
      expect(read.status).toBe(200);
      expect(await read.json()).toContainEqual(expect.objectContaining({ sessionId, ...match }));
    },
    { timeout: 15000 },
  );
}

it('worktree cleanup defaults off, uses the settings revision and sweeps inactive copies on the timer', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock, timers: clock });
  const [copy] = s.copies;
  assert(copy);
  clock.advance(40 * day);
  const defaults = await s.request(settingsPath);
  expect(defaults.status).toBe(200);
  const start = await defaults.json();
  expect(start.rules).toEqual(off);
  expect(await (await s.request(ledgerPath)).json()).toEqual([]);
  expect(existsSync(copy.path)).toBe(true);
  await s.repository.addSessionEntry(copy.sessionId, {
    intent: 'next',
    state: 'started',
    text: 'Continue locally',
  });
  await cleanupRules(s, { worktreeAfterDays: 2 });
  await cleanupReceipt(s, copy.sessionId, { outcome: 'kept', reasons: [{ kind: 'not_due' }] });
  expect(
    (await cleanupHttp(s, settingsPath, { revision: start.revision, rules: off }, 'PUT')).status,
  ).toBe(409);
  clock.advance(3 * day);
  await cleanupReceipt(s, copy.sessionId, {
    outcome: 'removed',
    trigger: 'automatic',
    rule: 'inactive',
  });
  expect(existsSync(copy.path)).toBe(false);
  expect((await s.repository.getSession(copy.sessionId))?.title).toBe('Git A');
}, 60000);

it('worktree cleanup keeps a pinned copy after repository startup', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const copy = s.copies[0]!;
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    const session = await s.repository.getSession(copy.sessionId);
    assert(session);
    await s.workspaces.settleSession(copy.sessionId, {
      settled: true,
      expectedRevision: session.revision,
    });
    const settled = await s.repository.getSession(copy.sessionId);
    assert(settled?.triage?.settled);
    const pinned = await s.repository.updateSession(copy.sessionId, {
      pinned: true,
      expectedRevision: settled.revision,
    });
    assert(pinned.ok);
    const restarted = new SqliteCorralRepository(db, { clock });
    expect(await restarted.getSession(copy.sessionId)).toMatchObject({
      pinned: true,
      triage: { settled: false, reason: 'manual' },
    });
  } finally {
    db.close();
  }
  clock.advance(3 * day);
  await cleanupRules(s, { worktreeSettledAfterDays: 2 });
  await cleanupReceipt(s, copy.sessionId, { outcome: 'kept', reasons: [{ kind: 'not_settled' }] });
  expect(existsSync(copy.path)).toBe(true);
});

it.each(['settled', 'unchanged'] as const)(
  'worktree cleanup removes a %s copy and keeps its conversation and Git evidence',
  async (rule) => {
    const clock = new FakeClock();
    const s = await fixture({ clock });
    const [copy, active] = s.copies;
    assert(copy && active);
    const session = await s.repository.getSession(copy.sessionId);
    assert(session);
    await s.workspaces.settleSession(copy.sessionId, {
      settled: true,
      expectedRevision: session.revision,
    });
    const head = git(copy.path, 'rev-parse', 'HEAD').toString().trim();
    git(copy.path, 'update-ref', 'refs/corral/evidence/fixture', head);
    git(copy.path, 'config', 'core.excludesFile', join(s.root, 'excludes'));
    writeFileSync(join(s.root, 'excludes'), '.env\n');
    writeFileSync(join(copy.path, '.env'), 'fixture\n');
    clock.advance(3 * day);
    await cleanupRules(
      s,
      rule === 'settled' ? { worktreeSettledAfterDays: 2 } : { worktreeUnchanged: true },
    );
    await cleanupReceipt(s, copy.sessionId, { outcome: 'removed', trigger: 'automatic', rule });
    expect(existsSync(copy.path)).toBe(false);
    expect(existsSync(active.path)).toBe(true);
    expect(git(s.original, 'rev-parse', 'refs/corral/evidence/fixture').toString().trim()).toBe(
      head,
    );
    expect(await s.repository.getSession(copy.sessionId)).toMatchObject({
      sessionId: copy.sessionId,
    });
  },
  60000,
);

it('worktree cleanup acts on the observed merged PR of the current generation', async () => {
  const s = await watchedMergeFixture();
  s.setRemote(async () => s.result('MERGED'));
  await s.read();
  await cleanupRules(s, { worktreeOnMerge: true });
  await cleanupReceipt(s, s.copy.sessionId, { outcome: 'removed', rule: 'pr_merged' });
  expect(existsSync(s.copy.path)).toBe(false);
  expect((await s.repository.getSession(s.copy.sessionId))?.sessionId).toBe(s.copy.sessionId);
}, 60000);

it('worktree cleanup on deletion keeps a dirty conversation, then removes its clean copy and keeps the project receipt', async () => {
  const s = await fixture({ clock: new FakeClock() });
  const [copy] = s.copies;
  assert(copy);
  const del = async (expectedRevision?: number) => {
    const revision =
      expectedRevision ?? (await s.repository.deletionPreview(copy.sessionId)).revision;
    return cleanupHttp(
      s,
      '/api/v1/sessions/' + copy.sessionId,
      { expectedRevision: revision },
      'DELETE',
    );
  };
  expect((await del()).status).toBe(409);
  await cleanupRules(s, { worktreeOnDelete: true });
  writeFileSync(join(copy.path, 'mine'), 'untracked');
  expect((await del()).status).toBe(409);
  await cleanupReceipt(s, copy.sessionId, {
    outcome: 'kept',
    rule: 'conversation_deleted',
    reasons: [expect.objectContaining({ kind: 'dirty', untracked: 1 })],
  });
  expect(existsSync(copy.path)).toBe(true);
  unlinkSync(join(copy.path, 'mine'));
  const before = await s.repository.deletionPreview(copy.sessionId);
  const recorded = await s.repository.addSessionEntry(copy.sessionId, {
    intent: 'next',
    state: 'refused',
    text: 'Preserve this entry',
  });
  assert(recorded.ok);
  expect((await del(before.revision)).status).toBe(409);
  expect(existsSync(copy.path)).toBe(true);
  expect((await s.repository.getSession(copy.sessionId))?.entries).toEqual(
    recorded.session.entries,
  );
  expect((await del()).status).toBe(204);
  await cleanupReceipt(s, copy.sessionId, { outcome: 'removed', rule: 'conversation_deleted' });
  expect(existsSync(copy.path)).toBe(false);
  expect((await s.request('/api/v1/sessions/' + copy.sessionId)).status).toBe(404);
}, 60000);

it('worktree cleanup candidate command replays one receipt and a stale generation cannot remove the replacement', async () => {
  const s = await fixture({ clock: new FakeClock() });
  const [copy, other] = s.copies;
  assert(copy && other);
  expect(await s.workspaces.worktreeCandidates('default')).toContainEqual(
    expect.objectContaining({ sessionId: copy.sessionId, status: 'reclaimable' }),
  );
  const first = await reclaim(s, copy, 'clean_once');
  expect(first.status).toBe(200);
  const receipt = await first.json();
  expect(receipt).toMatchObject({
    commandId: 'clean_once',
    copyGeneration: copy.generation,
    trigger: 'manual',
    rule: 'candidate',
    outcome: 'removed',
    reasons: [],
  });
  await s.workspaces.createWorktree(copy.sessionId);
  expect(await (await reclaim(s, copy, 'clean_once')).json()).toEqual(receipt);
  expect((await reclaim(s, copy, 'clean_stale')).status).toBe(409);
  expect((await reclaim(s, other, 'clean_once')).status).toBe(409);
  expect(existsSync(copy.path)).toBe(true);
  expect(
    (await (await s.request(ledgerPath)).json()).filter(
      (entry: { commandId: string }) => entry.commandId === 'clean_once',
    ),
  ).toEqual([receipt]);
}, 60000);

it.each([
  'modified',
  'untracked',
  'running',
  'awaiting_user',
  'terminal',
  'uncertain_write',
  'draft_comment',
  'retained_checkpoint',
  'detached_head',
  'read_failed',
  'missing',
  'active_reader',
  'active_writer',
  'uncertain_owner',
] as const)(
  'worktree cleanup rechecks and records %s added after the candidate list was read',
  async (protection) => {
    const clock = new FakeClock();
    const s = await fixture({ clock });
    const [copy] = s.copies;
    assert(copy);
    const { path, sessionId, generation } = copy;
    expect(await s.workspaces.worktreeCandidates('default')).toContainEqual(
      expect.objectContaining({ sessionId, status: 'reclaimable' }),
    );
    const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
    let reason: Record<string, unknown> = { kind: protection };
    try {
      if (protection === 'modified' || protection === 'untracked') {
        writeFileSync(join(path, protection === 'modified' ? 'a.txt' : 'mine.txt'), 'keep');
        reason = { kind: 'dirty', [protection === 'modified' ? 'unstaged' : 'untracked']: 1 };
      } else if (protection === 'running' || protection === 'awaiting_user') {
        db.prepare(
          "INSERT INTO runs(id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES('busy','request_busy','hash','{}',?,0,'{}',?,?)",
        ).run(protection, clock.nowIso(), sessionId);
        reason = { kind: 'active_run' };
      } else if (protection === 'terminal') {
        const status = await s.status(copy.prefix);
        assert(status.target.kind === 'session');
        const { kind: _kind, ...target } = status.target;
        const opened = await cleanupHttp(s, '/api/v1/sessions/' + sessionId + '/terminals', {
          operationId: 'busy_terminal',
          target,
          shellId: 'bash',
          cols: 80,
          rows: 24,
        });
        expect(opened.ok).toBe(true);
        reason = { kind: 'active_writer', operation: 'terminal' };
      } else if (protection === 'uncertain_write') {
        db.prepare(
          "INSERT INTO file_operations(id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at) VALUES('file',?,'r','e','t','write','a.txt','uncertain',?,?)",
        ).run(sessionId, clock.nowIso(), clock.nowIso());
      } else if (protection === 'draft_comment') {
        db.prepare(
          "INSERT INTO review_comments(id,session_id,from_tree,to_tree,path,side,start_line,end_line,quote,body,state,created_at,updated_at) VALUES('draft',?,'from','to','a.txt','after',1,1,'','','draft',?,?)",
        ).run(sessionId, clock.nowIso(), clock.nowIso());
      } else if (protection === 'retained_checkpoint') {
        db.prepare(
          "INSERT INTO file_checkpoints(id,session_id,kind,manifest_json,state,pinned,created_at) VALUES('cp',?,'manual','{}','ready',1,?)",
        ).run(sessionId, clock.nowIso());
      } else if (protection === 'detached_head') {
        git(path, 'switch', '-q', '--detach');
        git(path, 'commit', '--allow-empty', '-qm', 'only here');
      } else if (protection === 'read_failed') {
        renameSync(join(path, '.git'), join(path, '.git-fixture'));
      } else if (protection === 'missing') {
        renameSync(path, path + '-fixture');
      } else {
        db.prepare(
          "INSERT INTO workspace_access(owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state) VALUES('user','owner',?,?,?,?,?)",
        ).run(
          sessionId,
          path,
          generation,
          protection === 'active_reader' ? 0 : 1,
          protection === 'uncertain_owner' ? 'uncertain' : 'active',
        );
      }
      const response = await reclaim(s, copy, 'claim_after_read');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        outcome: 'kept',
        reasons: expect.arrayContaining([expect.objectContaining(reason)]),
      });
      await cleanupReceipt(s, sessionId, { outcome: 'kept', copyGeneration: generation });
      expect(existsSync(protection === 'missing' ? path + '-fixture' : path)).toBe(true);
    } finally {
      db.close();
    }
  },
  60000,
);

it('worktree cleanup automatic idle rules keep edited and untracked files with the reason on record', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [edited, untracked] = s.copies;
  assert(edited && untracked);
  writeFileSync(join(edited.path, 'a.txt'), 'retained edit');
  writeFileSync(join(untracked.path, 'new.txt'), 'retained untracked');
  clock.advance(4 * day);
  await cleanupRules(s, { worktreeAfterDays: 2 });
  for (const [copy, counts] of [
    [edited, { unstaged: 1 }],
    [untracked, { untracked: 1 }],
  ] as const) {
    await cleanupReceipt(s, copy.sessionId, {
      trigger: 'automatic',
      rule: 'inactive',
      outcome: 'kept',
      reasons: [expect.objectContaining({ kind: 'dirty', ...counts })],
    });
  }
  expect(readFileSync(join(edited.path, 'a.txt'), 'utf8')).toBe('retained edit');
  expect(readFileSync(join(untracked.path, 'new.txt'), 'utf8')).toBe('retained untracked');
}, 60000);

it('worktree cleanup checks the current remote default before removing a settled clean branch', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [copy] = s.copies;
  assert(copy);
  const remote = join(s.root, 'fixture-remote.git');
  git(s.original, 'clone', '--bare', '--quiet', s.original, remote);
  git(s.original, 'remote', 'add', 'origin', remote);
  git(copy.path, 'commit', '--allow-empty', '-qm', 'Not on remote');
  const session = await s.repository.getSession(copy.sessionId);
  assert(session);
  await s.workspaces.settleSession(copy.sessionId, {
    settled: true,
    expectedRevision: session.revision,
  });
  clock.advance(day);
  await cleanupRules(s, { worktreeUnchanged: true });
  await cleanupReceipt(s, copy.sessionId, { outcome: 'kept', reasons: [{ kind: 'new_commits' }] });
  expect(existsSync(copy.path)).toBe(true);
  const branch = git(s.original, 'symbolic-ref', 'HEAD').toString().trim();
  git(remote, 'fetch', '-q', copy.path, 'HEAD:' + branch);
  await cleanupRules(s, { worktreeUnchanged: true });
  await cleanupReceipt(s, copy.sessionId, { rule: 'unchanged', outcome: 'removed' });
}, 60000);

it('worktree cleanup evaluates the child separately using its settled parent and keeps the retained starting checkpoint', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [parent] = s.copies;
  assert(parent);
  const { sessionId } = await s.workspaces.openSubSession(parent.sessionId, {
    commandId: 'child_copy',
    title: 'Child',
  });
  const session = await s.repository.getSession(parent.sessionId);
  assert(session);
  await s.workspaces.settleSession(parent.sessionId, {
    settled: true,
    expectedRevision: session.revision,
  });
  clock.advance(2 * day);
  await cleanupRules(s, { worktreeSettledAfterDays: 1 });
  await cleanupReceipt(s, sessionId, {
    rule: 'settled',
    outcome: 'kept',
    reasons: expect.arrayContaining([expect.objectContaining({ kind: 'retained_checkpoint' })]),
  });
  expect(await s.repository.getSession(sessionId)).toMatchObject({
    parentSessionId: parent.sessionId,
  });
  expect(await s.workspaces.worktree(sessionId)).toBeTruthy();
}, 60000);

it('worktree cleanup keeps the copy when its rule is turned off during the final inspection', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock });
  const [copy] = s.copies;
  assert(copy);
  clock.advance(3 * day);
  const entered = new Gate();
  const done = new Gate();
  const read = userGit.readUserGitStatus;
  const capture = vi
    .spyOn(userGit, 'readUserGitStatus')
    .mockImplementation(async (root, options) => {
      if (root === copy.path) {
        entered.open();
        await done.wait();
      }
      return read(root, options);
    });
  try {
    await cleanupRules(s, { worktreeAfterDays: 1 });
    await entered.wait();
    await cleanupRules(s, {});
    done.open();
    await cleanupReceipt(s, copy.sessionId, {
      outcome: 'kept',
      rule: 'inactive',
      reasons: [{ kind: 'rule_disabled' }],
    });
    expect(existsSync(copy.path)).toBe(true);
  } finally {
    done.open();
    capture.mockRestore();
  }
}, 60000);

it('multiple live terminals have separate input and output while cleanup sees one hold until the last close', async () => {
  const s = await fixture({ clock: new FakeClock() });
  const [copy] = s.copies;
  assert(copy);
  const id = copy.sessionId;
  const terminals = new TerminalsApi({ baseUrl: s.server.url, fetch: s.call });
  const { target } = await terminals.list(id);
  assert(target);
  const create = async (operationId: string) => {
    const view = await terminals.create(id, {
      operationId,
      target,
      shellId: 'bash',
      cols: 80,
      rows: 24,
    });
    await vi.waitFor(
      async () => expect((await terminals.read(id, operationId)).state).toBe('running'),
      { timeout: 20000 },
    );
    return view;
  };
  const first = await create('term_z');
  const second = await create('term_a');
  expect((await terminals.list(id)).terminals.map((t) => t.terminalId)).toEqual([
    'term_z',
    'term_a',
  ]);
  expect(first.generation).not.toBe(second.generation);
  expect(
    await terminals.create(id, {
      operationId: 'term_a',
      target,
      shellId: 'bash',
      cols: 80,
      rows: 24,
    }),
  ).toMatchObject({ generation: second.generation });
  const streams: (() => void)[] = [];
  try {
    const output = new Map<string, string>();
    const send = async (term: typeof first, marker: string) => {
      const identity = { target, generation: term.generation };
      streams.push(
        terminals.subscribe(
          id,
          term.terminalId,
          { generation: term.generation, after: 0 },
          {
            onEvent(message) {
              if (message.type === 'output')
                output.set(term.terminalId, (output.get(term.terminalId) ?? '') + message.data);
            },
          },
        ),
      );
      const controlled = await terminals.control(id, term.terminalId, {
        ...identity,
        attachmentId: 'local_view',
        expectedGeneration: 0,
        action: 'claim',
        takeover: false,
      });
      await terminals.input(id, term.terminalId, {
        ...identity,
        attachmentId: 'local_view',
        controllerGeneration: controlled.controllerGeneration,
        sequence: 1,
        data: "printf '\\nTERM=%s\\n' " + marker + '\r',
      });
      await vi.waitFor(
        () => expect(output.get(term.terminalId)).toContain('\r\nTERM=' + marker + '\r\n'),
        { timeout: 20000 },
      );
    };
    await send(first, 'left');
    const held = async (commandId: string, holder: string) => {
      const r = await reclaim(s, copy, commandId);
      expect(await r.json()).toMatchObject({
        outcome: 'kept',
        reasons: [{ kind: 'active_writer', operation: 'terminal', ownerId: holder }],
      });
    };
    await held('two_terminals', first.terminalId);
    expect(
      (await terminals.stop(id, first.terminalId, { target, generation: first.generation })).state,
    ).toBe('exited');
    await held('one_terminal', second.terminalId);
    await send(second, 'right');
    expect(output.get(first.terminalId)).not.toContain('TERM=right');
    expect(output.get(second.terminalId)).not.toContain('TERM=left');
    expect(
      (await terminals.stop(id, second.terminalId, { target, generation: second.generation }))
        .state,
    ).toBe('exited');
    expect(await (await reclaim(s, copy, 'terminals_gone')).json()).toMatchObject({
      outcome: 'removed',
      reasons: [],
    });
    expect(existsSync(copy.path)).toBe(false);
  } finally {
    for (const stop of streams) stop();
  }
}, 90000);

it('reads the removed generation of one session beyond the project receipt limit and never attributes a replacement to the old rule', async () => {
  const clock = new FakeClock();
  const s = await fixture({ clock, timers: clock });
  const [copy, other] = s.copies;
  assert(copy && other);
  const own = ledgerPath + '?sessionId=' + encodeURIComponent(copy.sessionId);
  clock.advance(8 * day);
  await cleanupRules(s, { worktreeAfterDays: 7 });
  await cleanupReceipt(s, copy.sessionId, { outcome: 'removed', rule: 'inactive' });
  const removed = (await (await s.request(ledgerPath)).json()).find(
    (r: WorktreeCleanupReceipt) => r.sessionId === copy.sessionId,
  );
  assert(removed);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    const add = db.prepare(
      'INSERT INTO worktree_cleanup_receipts(command_id,project_id,session_id,copy_generation,receipt_json) VALUES(?,?,?,?,?)',
    );
    for (let n = 0; n < 101; n++) {
      const record = {
        ...removed,
        sessionId: other.sessionId,
        commandId: `later-${n}`,
        outcome: 'kept',
        reasons: [{ kind: 'not_due' }],
      };
      add.run(
        record.commandId,
        'default',
        other.sessionId,
        other.generation,
        JSON.stringify(record),
      );
    }
    expect(await (await s.request(ledgerPath)).json()).toHaveLength(100);
    expect(await (await s.request(own)).json()).toEqual([removed]);
    expect(await (await s.request(ledgerPath + '?sessionId=never-created')).json()).toEqual([]);
    await cleanupRules(s, {});
    const replacement = await s.workspaces.createWorktree(copy.sessionId);
    expect(replacement.copyGeneration).toBeGreaterThan(copy.generation);
    expect(await (await s.request(own)).json()).toEqual([]);
    await s.workspaces.removeWorktree(copy.sessionId, replacement.copyGeneration);
    expect(await (await s.request(own)).json()).toEqual([]);
  } finally {
    db.close();
  }
});
