import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PR_BODY_SETTINGS,
  PR_BLOCK_END,
  PR_BLOCK_START,
  type PrBlockInput,
} from '@corral/contracts';
import { openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RecordedChecks, recordedTesting } from '../src/pull-requests/evidence.ts';
import { type GhResult, parseGitHubRemote } from '../src/pull-requests/gh.ts';
import {
  type PullRequestDeps,
  type PullRequestDraftInput,
  PullRequestService,
} from '../src/pull-requests/service.ts';
import { PullRequestWatcher, readWatchedPullRequest } from '../src/pull-requests/watch.ts';

// docs/specs/features/pull-requests.md: the PR row's facts, the draft and the open command, with
// real Git copies and an injected gh.

vi.setConfig({ testTimeout: 30000 });

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-pr-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

type Call = { args: string[]; body?: string };

const missingHead = {
  code: 1,
  stdout: '',
  stderr: 'gh: No commit found for SHA: topic (HTTP 422)',
};
const OBSERVED_AT = '2026-12-07T09:30:00.000Z';

/** A repository whose origin is GitHub, a session copy on its own branch, and a fake gh. */
function fixture(
  options: {
    remote?: string;
    originHead?: boolean;
    sessionId?: string;
    observe?: PullRequestDeps['observe'];
    evidence?: PullRequestDeps['evidence'];
    wakeLog?: PullRequestDeps['wakeLog'];
    parentOf?: PullRequestDeps['parentOf'];
    left?: PullRequestDeps['left'];
    ancestorsOf?: PullRequestDeps['ancestorsOf'];
    watched?: PullRequestDeps['watched'];
    blockInput?: PullRequestDeps['blockInput'];
    bodySettings?: PullRequestDeps['bodySettings'];
    recordOpened?: PullRequestDeps['recordOpened'];
    projectOf?: PullRequestDeps['projectOf'];
    remoteHead?: boolean;
    viewer?: () => GhResult;
    start?: { createdBranch: string; baseCommit: string };
  } = {},
) {
  const root = temp();
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'first');
  git(root, 'remote', 'add', 'origin', options.remote ?? 'git@github.com:acme/widgets.git');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (options.originHead !== false)
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const copy = join(temp(), 'copy');
  git(root, 'worktree', 'add', '-q', '-b', 'corral/login-fix-abc123', copy, 'HEAD');
  const commit = (name: string, subject: string) => {
    writeFileSync(join(copy, name), `${subject}\n`);
    git(copy, 'add', name);
    git(copy, 'commit', '-q', '-m', subject);
    return git(copy, 'rev-parse', 'HEAD');
  };
  const calls: Call[] = [];
  const copies = new Map<string, string>([[options.sessionId ?? 's1', copy]]);
  let prs: Record<string, unknown>[] = [];
  let gh: (args: string[]) => GhResult | Promise<GhResult> = (args) => {
    if (args[0] === 'pr' && args[1] === 'list') {
      const state = args[args.indexOf('--state') + 1];
      const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
      const listed = (state === 'open' ? prs.filter((pr) => pr.state === 'OPEN') : prs).filter(
        (pr) => head === null || pr.headRefName === undefined || pr.headRefName === head,
      );
      return {
        code: 0,
        stdout: JSON.stringify(listed.map((pr) => ({ headRefName: head, ...pr }))),
      };
    }
    if (args[0] === 'pr' && args[1] === 'create') {
      const pr = {
        number: 12,
        url: 'https://github.com/acme/widgets/pull/12',
        state: 'OPEN',
        isDraft: false,
        title: args[args.indexOf('--title') + 1],
        headRefOid: git(copy, 'rev-parse', 'HEAD'),
        baseRefName: args[args.indexOf('--base') + 1],
        updatedAt: '2026-11-25T12:00:00Z',
        statusCheckRollup: [],
        reviewDecision: '',
        mergeable: 'MERGEABLE',
        headRefName: args[args.indexOf('--head') + 1],
        headRepositoryOwner: { login: 'acme' },
        headRepository: { name: 'widgets' },
      };
      prs = [...prs, pr];
      return { code: 0, stdout: `${pr.url}\n` };
    }
    if (args[0] === 'repo' && args[1] === 'view')
      return { code: 0, stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    if (options.remoteHead && args[0] === 'api' && args.at(-1) === '.sha')
      return { code: 0, stdout: `${git(copy, 'rev-parse', 'HEAD')}\n` };
    if (args[1]?.includes('/commits/')) return missingHead;
    if (args[1]?.includes('/compare/')) {
      const branch = args[1].split('/compare/')[1]?.split('...')[0];
      if (!branch) throw new Error('Missing comparison base');
      const base = git(
        copy,
        'merge-base',
        `refs/remotes/origin/${decodeURIComponent(branch)}`,
        'HEAD',
      );
      return { code: 0, stdout: `${base} ${git(copy, 'rev-parse', `${base}^{tree}`)}` };
    }
    return { code: 1, stdout: '' };
  };
  const dataDir = temp();
  const drafter = vi.fn(
    async (
      _input: PullRequestDraftInput,
      _context: { signal: AbortSignal; operationId: string; sessionId: string },
    ) => null as { title: string; body: string; model?: string } | null,
  );
  const deps: PullRequestDeps = {
    copyOf: (sessionId) => {
      const worktree = copies.get(sessionId);
      return worktree ? { worktree, root, copyGeneration: 1, ...options.start } : null;
    },
    ...(options.ancestorsOf ? { ancestorsOf: options.ancestorsOf } : {}),
    ...(options.observe ? { observe: options.observe } : {}),
    ...(options.evidence ? { evidence: options.evidence } : {}),
    ...(options.wakeLog ? { wakeLog: options.wakeLog } : {}),
    ...(options.parentOf ? { parentOf: options.parentOf } : {}),
    ...(options.left ? { left: options.left } : {}),
    ...(options.watched ? { watched: options.watched } : {}),
    ...(options.blockInput ? { blockInput: options.blockInput } : {}),
    ...(options.bodySettings ? { bodySettings: options.bodySettings } : {}),
    ...(options.recordOpened ? { recordOpened: options.recordOpened } : {}),
    ...(options.projectOf ? { projectOf: options.projectOf } : {}),
    now: () => OBSERVED_AT,
    gh: async (args) => {
      const bodyFile = args.includes('--body-file') ? args[args.indexOf('--body-file') + 1] : null;
      calls.push({ args, ...(bodyFile ? { body: readFileSync(bodyFile, 'utf8') } : {}) });
      if (args[1] === 'user' && args.at(-1) === '.node_id')
        return options.viewer?.() ?? { code: 0, stdout: '101' };
      return gh(args);
    },
    draft: drafter,
    dataDir,
  };
  let service = new PullRequestService(deps);
  return {
    root,
    copy,
    copies,
    commit,
    calls,
    get service() {
      return service;
    },
    restart: () => {
      service = new PullRequestService(deps);
    },
    drafter,
    dataDir,
    setPrs: (value: Record<string, unknown>[]) => {
      prs = value;
    },
    setGh: (fn: typeof gh) => {
      gh = fn;
    },
  };
}

const BRANCH = 'corral/login-fix-abc123';

const pendingBlock = (head: string) =>
  [PR_BLOCK_START, `Corral evidence pending · head ${head.slice(0, 7)}`, PR_BLOCK_END].join('\n');
const digestOf = (text: string) => createHash('sha256').update(text).digest('hex');
const blockIn = (body: string) =>
  body.slice(body.indexOf(PR_BLOCK_START), body.indexOf(PR_BLOCK_END) + PR_BLOCK_END.length);
const storedInput = (tree: string, over: Partial<PrBlockInput> = {}): PrBlockInput => ({
  v: 1,
  asOf: '2026-12-07T09:00:00.000Z',
  testing: {
    state: 'ready',
    value: { tree, checks: [{ label: 'typecheck', verdict: 'passed', elsewhere: null }] },
  },
  proofBrief: { state: 'missing', reason: 'not_recorded' },
  attempt: { state: 'missing', reason: 'no_group' },
  files: { state: 'missing', reason: 'not_recorded' },
  claims: { state: 'missing', reason: 'not_reported' },
  howItRan: { state: 'missing', reason: 'not_recorded' },
  summaryOrigin: null,
  ...over,
});
const PARENT = 'corral/parent-def456';

/** An open PR as the repository-wide list names it: same repository unless a fork owner is given. */
const stacked = (number: number, base: string, head: string, owner = 'acme', name = 'widgets') => ({
  ...pr('OPEN', number, { baseRefName: base, headRefOid: `${number}`.padStart(40, 'a') }),
  headRefName: head,
  headRepositoryOwner: { login: owner },
  headRepository: { name },
});
const listing =
  (all: readonly Record<string, unknown>[]) =>
  (args: string[]): GhResult => {
    if (args[1] !== 'list') return { code: 1, stdout: '' };
    const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const head = flag('--head');
    const base = flag('--base');
    const found = all.filter(
      (item) =>
        (!head || item.headRefName === head) &&
        (!base || item.baseRefName === base) &&
        (flag('--state') !== 'open' || item.state === 'OPEN'),
    );
    return { code: 0, stdout: JSON.stringify(found.slice(0, Number(flag('--limit')))) };
  };
const stackList = (calls: Call[]) =>
  calls.filter((call) => call.args[1] === 'list' && !call.args.includes('--head'));

/** A sub-session whose parent copy is on PARENT, two parent commits ahead of main. */
function subSession(
  options: { published?: boolean; decision?: boolean; observe?: PullRequestDeps['observe'] } = {},
) {
  const fork = { parentSessionId: 'p1', parentTitle: 'Login rework', forkCommit: '', baseTree: '' };
  const f = fixture({
    ...(options.observe ? { observe: options.observe } : {}),
    parentOf: async (id) => (id === 's1' ? fork : null),
    ancestorsOf: async (id) =>
      id === 's1'
        ? [
            {
              sessionId: 'p1',
              title: 'Login rework',
              decision: options.decision ? { decision: 'approved', stale: false } : null,
            },
          ]
        : [],
  });
  f.commit('p1.txt', 'Parent one');
  fork.forkCommit = f.commit('p2.txt', 'Parent two');
  fork.baseTree = git(f.copy, 'rev-parse', 'HEAD^{tree}');
  git(f.root, 'branch', PARENT, fork.forkCommit);
  if (options.published !== false)
    git(f.root, 'update-ref', `refs/remotes/origin/${PARENT}`, fork.forkCommit);
  const parentCopy = join(temp(), 'parent');
  git(f.root, 'worktree', 'add', '-q', parentCopy, PARENT);
  f.copies.set('p1', parentCopy);
  const own = f.commit('own.txt', 'Sub-session own');
  return { f, fork, own };
}

const pr = (state: 'OPEN' | 'MERGED' | 'CLOSED', number: number, extra = {}) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  state,
  isDraft: false,
  title: `PR ${number}`,
  headRefOid: '0'.repeat(40),
  baseRefName: 'main',
  updatedAt: `2026-11-2${number % 10}T00:00:00Z`,
  statusCheckRollup: [],
  reviewDecision: '',
  mergeable: 'UNKNOWN',
  headRepositoryOwner: { login: 'acme' },
  headRepository: { name: 'widgets' },
  ...extra,
});

const opening = (
  f: ReturnType<typeof fixture>,
  commit: string,
  extra: { operationId: string; title?: string; body?: string },
) => ({
  title: 't',
  body: '',
  head: { branch: BRANCH, commit },
  base: 'main',
  repository: 'acme/widgets',
  mergeBase: git(f.root, 'rev-parse', 'refs/remotes/origin/main'),
  ...extra,
});

describe('GitHub remotes', () => {
  it('reads owner and name from the three GitHub forms, and nothing else', () => {
    for (const url of [
      'https://github.com/acme/widgets.git',
      'https://github.com/acme/widgets',
      'git@github.com:acme/widgets.git',
      'ssh://git@github.com/acme/widgets.git',
    ])
      expect(parseGitHubRemote(url)).toEqual({ owner: 'acme', name: 'widgets' });
    for (const url of [
      'https://gitlab.com/acme/widgets.git',
      'https://github.example.com/acme/widgets.git',
      'https://github.com/acme',
      '/srv/git/widgets.git',
    ])
      expect(parseGitHubRemote(url)).toBeNull();
  });
});

describe('the PR row', () => {
  it('redacts author titles and never shares cached observations across sign-ins', async () => {
    let viewer: GhResult = { code: 0, stdout: '101' };
    const f = fixture({ viewer: () => viewer });
    const headRefOid = f.commit('a', 'Change');
    const show = (title: string) =>
      f.setPrs([pr('OPEN', 7, { title, headRefOid, headRefName: BRANCH })]);
    show(`Private /home/fixture/file ghp_${'a'.repeat(36)}`);
    const first = await f.service.view('s1', true);
    expect(first.kind).toBe('open');
    if (first.kind !== 'open') throw new Error('Missing PR');
    expect(first.pr.title).toContain('Private');
    expect(first.pr.title).not.toMatch(/ghp_|\/home\/fixture/);
    viewer = { code: 0, stdout: '202' };
    show('New account');
    expect(await f.service.view('s1', false)).toMatchObject({ pr: { title: 'New account' } });
    viewer = { code: 4, stdout: '' };
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'gh_signed_out' });
    expect(await f.service.view('s1', false)).toMatchObject({ kind: 'gh_signed_out' });
    viewer = { code: 0, stdout: '202' };
    show('Signed back in');
    expect(await f.service.view('s1', false)).toMatchObject({ pr: { title: 'Signed back in' } });
  });

  it('does not publish inherited develop commits before the first session commit and respects a chosen remote base', async () => {
    const start = { createdBranch: BRANCH, baseCommit: '' };
    const f = fixture({ start, remoteHead: true });
    start.baseCommit = f.commit('upstream.txt', 'Develop only');
    git(f.root, 'update-ref', 'refs/remotes/origin/develop', start.baseCommit);
    writeFileSync(join(f.copy, 'local.txt'), 'not committed yet');
    const early = opening(f, start.baseCommit, { operationId: 'early' });
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'hidden',
      reason: 'nothing_to_open',
    });
    expect(await f.service.checkPush('s1', early)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    expect(await f.service.open('s1', early)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    expect(f.calls.some(({ args }) => args[1] === 'create')).toBe(false);
    const head = f.commit('local.txt', 'Session change');
    const draft = await f.service.draft('s1', {
      operationId: 'develop_draft',
      base: 'develop',
      signal: new AbortController().signal,
    });
    expect(draft).toMatchObject({
      base: 'develop',
      mergeBase: start.baseCommit,
      head: { commit: head },
    });
    expect(draft.body).toContain('Session change');
    expect(draft.body).not.toContain('Develop only');
    const request = {
      ...opening(f, head, { operationId: 'develop_open' }),
      base: 'develop',
      mergeBase: draft.mergeBase,
    };
    expect(await f.service.checkPush('s1', request)).toEqual({ ok: true });
    expect(await f.service.open('s1', request)).toMatchObject({
      ok: true,
      pr: { baseRefName: 'develop' },
    });
  });

  it('rejects a selected base with no new commits, an alias, the current branch or a withdrawn tracking ref', async () => {
    const f = fixture();
    const head = f.commit('file.txt', 'Session change');
    git(f.root, 'update-ref', 'refs/remotes/origin/develop', head);
    git(f.root, 'update-ref', 'refs/remotes/origin/' + BRANCH, head);
    git(f.root, 'symbolic-ref', 'refs/remotes/origin/alias', 'refs/remotes/origin/main');
    const request = {
      ...opening(f, head, { operationId: 'empty' }),
      base: 'develop',
      mergeBase: head,
    };
    expect(await f.service.checkPush('s1', request)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    expect(await f.service.open('s1', request)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    for (const base of ['alias', BRANCH]) {
      await expect(
        f.service.draft('s1', {
          base,
          operationId: 'unsupported',
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
    }
    git(f.root, 'update-ref', '-d', 'refs/remotes/origin/develop');
    expect(await f.service.checkPush('s1', request)).toMatchObject({
      ok: false,
      reason: 'base_unavailable',
    });
    expect(f.calls.some(({ args }) => args[1] === 'create')).toBe(false);
  });

  it('offers push and open for unpushed commits, and open once the branch is on the remote', async () => {
    const f = fixture();
    f.commit('b.txt', 'Fix the login check');
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'none',
      branch: 'corral/login-fix-abc123',
      base: 'main',
      action: 'push_and_open',
      previous: null,
    });
    git(f.copy, 'update-ref', 'refs/remotes/origin/corral/login-fix-abc123', 'HEAD');
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'none', action: 'open' });
    git(f.copy, 'commit', '-q', '--allow-empty', '-m', 'local only');
    expect(await f.service.view('s1', true)).toMatchObject({ action: 'push_and_open' });
  });

  it('sends the person to Git when the remote branch is ahead', async () => {
    const f = fixture();
    const first = f.commit('b.txt', 'one');
    f.commit('c.txt', 'two');
    git(f.copy, 'update-ref', 'refs/remotes/origin/corral/login-fix-abc123', 'HEAD');
    git(f.copy, 'reset', '-q', '--hard', first);
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'none', action: 'sync' });
  });

  it('shows an open PR, with push when HEAD is ahead of its head commit', async () => {
    const f = fixture();
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([
      pr('OPEN', 12, {
        headRefOid: pushed,
        statusCheckRollup: [
          { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
          { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' },
          { __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' },
          { __typename: 'StatusContext', state: 'SUCCESS' },
        ],
        reviewDecision: 'CHANGES_REQUESTED',
        mergeable: 'CONFLICTING',
      }),
    ]);
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'open',
      push: false,
      pr: {
        number: 12,
        state: 'open',
        checks: { passed: 2, failed: 1, pending: 1 },
        review: 'changes_requested',
        conflicting: true,
      },
    });
    f.commit('c.txt', 'two');
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'open', push: true });
  });

  it('offers Git sync for an open PR after its local history was rewritten', async () => {
    const f = fixture();
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 12, { headRefOid: pushed })]);
    git(f.copy, 'reset', '-q', '--hard', 'HEAD~1');
    f.commit('b.txt', 'rewritten');
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'open',
      push: false,
      sync: true,
    });
  });

  it('offers a new PR after the last one merged, naming the merged one', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([pr('CLOSED', 3), pr('MERGED', 7)]);
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'none',
      action: 'push_and_open',
      previous: { number: 7, state: 'merged' },
    });
  });

  it('has no row when nothing is ahead and no PR was ever opened', async () => {
    const f = fixture();
    expect(await f.service.view('s1', true)).toEqual({
      kind: 'hidden',
      reason: 'nothing_to_open',
      branch: BRANCH,
    });
  });

  it('names a missing or signed-out gh only when there is something to open', async () => {
    const f = fixture();
    f.setGh(() => ({ code: 'missing', stdout: '' }));
    expect(await f.service.view('s1', true)).toEqual({
      kind: 'hidden',
      reason: 'nothing_to_open',
      branch: BRANCH,
    });
    f.commit('b.txt', 'one');
    expect(await f.service.view('s1', true)).toEqual({ kind: 'gh_missing', branch: BRANCH });
    f.setGh(() => ({ code: 4, stdout: '' }));
    expect(await f.service.view('s1', true)).toEqual({ kind: 'gh_signed_out', branch: BRANCH });
    f.setGh(() => ({ code: 1, stdout: '' }));
    expect(await f.service.view('s1', true)).toEqual({ kind: 'read_failed', branch: BRANCH });
  });

  it.each(['screen', 'passive'] as const)(
    'keeps the login remedy on a %s PR read',
    async (source) => {
      const f = fixture();
      f.commit('change', 'unpushed work');
      const read = () => f.service.view('s1', source === 'screen', source);
      f.setGh(() => ({
        code: 1,
        stdout: '',
        stderr: 'To get started with GitHub CLI, please run:  gh auth login',
      }));
      expect(await read()).toEqual({ kind: 'gh_signed_out', branch: BRANCH });
      f.setGh((args) =>
        args[0] === 'api'
          ? { code: 1, stdout: '', stderr: 'gh: Bad credentials (HTTP 401)' }
          : {
              code: 1,
              stdout: '',
              stderr: 'GraphQL: Could not resolve to a Repository with the name acme/widgets.',
            },
      );
      expect(await read()).toEqual({ kind: 'gh_signed_out', branch: BRANCH });
      f.setGh(() => ({ code: 1, stdout: '', stderr: 'HTTP 403: rate limit exceeded' }));
      expect(await read()).toEqual({ kind: 'read_failed', branch: BRANCH });
    },
  );

  it('says which commit GitHub has as the head, when it read it, and the copy’s own HEAD', async () => {
    const f = fixture({
      wakeLog: (sessionId, number) =>
        sessionId === 's1' && number === 12
          ? [
              {
                at: OBSERVED_AT,
                number: 12,
                outcome: 'woke',
                reason: 'new_change',
                headSha: 'a'.repeat(40),
                nextHeadSha: null,
                changes: ['checks_failed'],
                checks: ['test'],
              },
            ]
          : [],
    });
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 12, { headRefOid: pushed })]);
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'open',
      head: pushed,
      observedAt: OBSERVED_AT,
      pr: { number: 12, headSha: pushed },
      wakes: [{ outcome: 'woke', checks: ['test'] }],
    });
    const local = f.commit('c.txt', 'two');
    const stale = await f.service.view('s1', false, 'passive');
    expect(stale).toMatchObject({ kind: 'open', head: local, pr: { headSha: pushed } });
  });

  it.each(['list', 'create'])(
    'reports signed-out gh 2.106.1 responses from PR %s',
    async (command) => {
      const f = fixture();
      const commit = f.commit('change', 'new commit');
      const auth = { code: 1, stdout: '', stderr: 'HTTP 401: Requires authentication' };
      f.setGh((args) =>
        args[1] === command
          ? auth
          : args[1]?.includes('/commits/')
            ? missingHead
            : { code: 0, stdout: '[]' },
      );
      if (command === 'list') {
        expect(await f.service.view('s1', true)).toEqual({ kind: 'gh_signed_out', branch: BRANCH });
        return;
      }
      expect(await f.service.open('s1', opening(f, commit, { operationId: 'open' }))).toMatchObject(
        { ok: false, code: 'CAPABILITY_DENIED', reason: 'gh_signed_out' },
      );
    },
  );

  it('hides the row for a non-GitHub remote, a detached copy, the default branch or no Paddock', async () => {
    expect(
      await fixture({ remote: 'https://gitlab.com/acme/widgets.git' }).service.view('s1', true),
    ).toEqual({ kind: 'hidden', reason: 'not_github', branch: BRANCH });
    const detached = fixture();
    git(detached.copy, 'checkout', '-q', '--detach');
    expect(await detached.service.view('s1', true)).toEqual({ kind: 'hidden', reason: 'detached' });
    const onMain = fixture();
    git(onMain.copy, 'checkout', '-q', '-b', 'main-copy');
    git(onMain.root, 'checkout', '-q', '--detach');
    git(onMain.copy, 'checkout', '-q', 'main');
    expect(await onMain.service.view('s1', true)).toEqual({
      kind: 'hidden',
      reason: 'default_branch',
      branch: 'main',
    });
    expect(await onMain.service.view('nobody', true)).toEqual({
      kind: 'hidden',
      reason: 'no_paddock',
    });
  });

  it('knows the repository by its configured URL, whatever insteadOf rewrites it to', async () => {
    const f = fixture({ remote: 'https://github.com/acme/widgets.git' });
    git(
      f.root,
      'config',
      'url./srv/mirror/widgets.git.insteadOf',
      'https://github.com/acme/widgets.git',
    );
    f.commit('b.txt', 'one');
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'none', base: 'main' });
  });

  it('reads the default branch with gh when origin/HEAD is unknown', async () => {
    const f = fixture({ originHead: false });
    f.commit('b.txt', 'one');
    expect(await f.service.view('s1', true)).toMatchObject({ base: 'main' });
    expect(f.calls.some((call) => call.args[0] === 'repo' && call.args[1] === 'view')).toBe(true);
  });

  it('reads GitHub on a local read that has nothing kept for this branch', async () => {
    const f = fixture();
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 12, { headRefOid: pushed })]);
    expect(await f.service.view('s1', false)).toMatchObject({ kind: 'open', pr: { number: 12 } });
    git(f.copy, 'checkout', '-q', '-b', 'corral/other-def456');
    f.setPrs([pr('OPEN', 14, { headRefOid: pushed })]);
    expect(await f.service.view('s1', false)).toMatchObject({ kind: 'open', pr: { number: 14 } });
  });

  it('without origin/HEAD and without gh, names gh only for unpushed commits', async () => {
    const f = fixture({ originHead: false });
    f.setGh(() => ({ code: 'missing', stdout: '' }));
    expect(await f.service.view('s1', true)).toEqual({
      kind: 'hidden',
      reason: 'nothing_to_open',
      branch: BRANCH,
    });
    f.commit('b.txt', 'one');
    expect(await f.service.view('s1', true)).toEqual({ kind: 'gh_missing', branch: BRANCH });
  });

  it('reads passively without telling the watch, even when it has to ask GitHub', async () => {
    const observe = vi.fn();
    const f = fixture({ observe });
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 12, { headRefOid: pushed, comments: [{}] })]);
    expect(await f.service.view('s1', false, 'passive')).toMatchObject({
      kind: 'open',
      pr: { number: 12 },
    });
    expect(f.calls.filter((call) => call.args[1] === 'list')).toHaveLength(1);
    await f.service.view('s1', false, 'passive');
    expect(f.calls.filter((call) => call.args[1] === 'list')).toHaveLength(1);
    expect(observe).not.toHaveBeenCalled();
    await f.service.view('s1', true);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls[0]?.[3]).toBe('screen');
  });

  it('tells the watch which branch the copy is on before a screen or server read, never on a passive one', async () => {
    const left = vi.fn();
    const f = fixture({ left });
    f.commit('b.txt', 'one');
    await f.service.view('s1', true);
    expect(left.mock.calls).toEqual([['s1', BRANCH]]);
    git(f.copy, 'checkout', '-q', '--detach');
    await f.service.view('s1', false, 'passive');
    expect(left).toHaveBeenCalledTimes(1);
    await f.service.view('s1', true, 'server');
    expect(left.mock.calls.at(-1)).toEqual(['s1', null]);
    git(f.root, 'checkout', '-q', '--detach');
    git(f.copy, 'checkout', '-q', 'main');
    await f.service.view('s1', false);
    expect(left.mock.calls.at(-1)).toEqual(['s1', 'main']);
    expect(left).toHaveBeenCalledTimes(3);
  });

  it('keeps the last GitHub read for local reads, and runs gh only when asked', async () => {
    const f = fixture();
    const pushed = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 12, { headRefOid: pushed })]);
    await f.service.view('s1', true);
    const before = f.calls.filter((call) => call.args[0] === 'pr').length;
    f.commit('c.txt', 'two');
    expect(await f.service.view('s1', false)).toMatchObject({ kind: 'open', push: true });
    expect(f.calls.filter((call) => call.args[0] === 'pr').length).toBe(before);
  });

  it('passes the repository and never a working folder to gh', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    await f.service.view('s1', true);
    const list = f.calls.find((call) => call.args[0] === 'pr' && call.args[1] === 'list');
    expect(list?.args).toEqual(
      expect.arrayContaining(['--repo', 'acme/widgets', '--head', 'corral/login-fix-abc123']),
    );
  });
});

describe('the lineage rail', () => {
  const read = async (f: ReturnType<typeof fixture>) => {
    const view = await f.service.view('s1', true);
    return 'lineage' in view ? view.lineage : undefined;
  };

  it('places a PR in a complete linear stack, linked to the PR it sits on', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([
      stacked(41, 'main', 'corral/a'),
      stacked(42, 'corral/a', BRANCH),
      stacked(43, BRANCH, 'corral/c'),
    ]);
    const lineage = await read(f);
    expect(lineage?.stack).toMatchObject({
      status: 'linear',
      root: 'main',
      openBelow: false,
      openAbove: false,
      position: 2,
      total: 3,
      observedAt: OBSERVED_AT,
    });
    const layers = lineage?.stack.layers ?? [];
    expect(layers.map((layer) => [layer.pr?.number, layer.current])).toEqual([
      [41, false],
      [42, true],
      [43, false],
    ]);
    expect(layers[layers.findIndex((layer) => layer.current) - 1]?.pr?.number).toBe(41);
    expect(stackList(f.calls)[0]?.args).toEqual(
      expect.arrayContaining(['--repo', 'acme/widgets', '--state', 'open', '--limit', '100']),
    );
  });

  it('counts only the PRs of the stack: the top of main ← #41 ← #42 is 2/2', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([stacked(41, 'main', 'corral/a'), stacked(42, 'corral/a', BRANCH)]);
    expect((await read(f))?.stack).toMatchObject({ status: 'linear', position: 2, total: 2 });
  });

  it.each([
    [
      'a second PR stacked on the branch below',
      [
        stacked(41, 'main', 'corral/a'),
        stacked(42, 'corral/a', BRANCH),
        stacked(50, 'corral/a', 'corral/z'),
      ],
      { status: 'forked', openBelow: false, openAbove: false },
    ],
    [
      'two PRs stacked on this one',
      [
        stacked(42, 'main', BRANCH),
        stacked(43, BRANCH, 'corral/c'),
        stacked(44, BRANCH, 'corral/d'),
      ],
      { status: 'forked', openBelow: false, openAbove: true },
    ],
    [
      'a cycle',
      [stacked(42, 'corral/x', BRANCH), stacked(60, BRANCH, 'corral/x')],
      { status: 'cycle', openBelow: true, openAbove: true },
    ],
    [
      'a base branch with no open PR',
      [stacked(42, 'corral/a', BRANCH)],
      { status: 'broken', root: 'corral/a', openBelow: true },
    ],
    [
      'the only link coming from a fork',
      [stacked(41, 'main', 'corral/a', 'someone', 'widgets'), stacked(42, 'corral/a', BRANCH)],
      { status: 'broken', root: 'corral/a', openBelow: true },
    ],
    [
      'the only link coming from another repository of the same owner',
      [stacked(41, 'main', 'corral/a', 'acme', 'gadgets'), stacked(42, 'corral/a', BRANCH)],
      { status: 'broken', root: 'corral/a', openBelow: true },
    ],
  ])('never claims a position for %s', async (_, prs, expected) => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs(prs);
    expect((await read(f))?.stack).toMatchObject({ ...expected, position: null, total: null });
  });

  it('says the list was cut short instead of placing a PR in a stack it could not read whole', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    const others = Array.from({ length: 98 }, (_, i) => stacked(100 + i, 'main', `corral/o${i}`));
    f.setPrs([stacked(41, 'main', 'corral/a'), stacked(42, 'corral/a', BRANCH), ...others]);
    expect((await read(f))?.stack).toMatchObject({
      status: 'truncated',
      openAbove: true,
      position: null,
      total: null,
    });
  });

  it('says the list was cut short even for a PR that looks alone on it', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    const others = Array.from({ length: 99 }, (_, i) => stacked(100 + i, 'main', `corral/o${i}`));
    f.setPrs([stacked(42, 'main', BRANCH), ...others]);
    expect((await read(f))?.stack).toMatchObject({
      status: 'truncated',
      root: 'main',
      openAbove: true,
      layers: [{ branch: BRANCH, pr: { number: 42 }, current: true }],
      position: null,
    });
  });

  it('says the list was cut short when this branch’s PR fell outside it', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    const others = Array.from({ length: 100 }, (_, i) => stacked(100 + i, 'main', `corral/o${i}`));
    f.setGh(listing([...others, stacked(21, 'main', BRANCH)]));
    expect((await read(f))?.stack).toMatchObject({
      status: 'truncated',
      root: 'main',
      openAbove: true,
      layers: [{ branch: BRANCH, pr: { number: 21 }, current: true }],
      position: null,
    });
  });

  it('picks no number and no base for this branch when two open PRs share it as head', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([
      stacked(41, 'main', 'corral/a'),
      stacked(42, 'main', BRANCH),
      stacked(43, 'corral/a', BRANCH),
    ]);
    expect((await read(f))?.stack).toMatchObject({
      status: 'forked',
      root: null,
      openBelow: true,
      layers: [{ branch: BRANCH, pr: null, current: true, commits: null }],
      position: null,
    });
  });

  it('has no rail for a PR into the default branch with nothing stacked on it', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([stacked(42, 'main', BRANCH), stacked(43, 'main', 'corral/other')]);
    expect(await read(f)).toBeUndefined();
  });

  it('drops the rail when the repository list cannot be read', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([stacked(41, 'main', 'corral/a'), stacked(42, 'corral/a', BRANCH)]);
    expect(await read(f)).toBeDefined();
    f.setGh((args) =>
      args.includes('--head')
        ? { code: 0, stdout: JSON.stringify([stacked(42, 'corral/a', BRANCH)]) }
        : { code: 1, stdout: '', stderr: 'HTTP 502' },
    );
    expect(await read(f)).toBeUndefined();
  });

  it('puts an unopened sub-session above its parent’s PR, with the parent session and its decision', async () => {
    const { f } = subSession({ decision: true });
    f.setPrs([stacked(41, 'main', PARENT)]);
    const lineage = await read(f);
    expect(lineage?.parent).toEqual({ sessionId: 'p1', title: 'Login rework', branch: PARENT });
    expect(lineage?.stack).toMatchObject({
      status: 'linear',
      root: 'main',
      position: null,
      total: null,
    });
    expect(lineage?.stack.layers).toEqual([
      {
        branch: PARENT,
        pr: expect.objectContaining({ number: 41 }),
        current: false,
        commits: null,
        session: {
          sessionId: 'p1',
          title: 'Login rework',
          decision: { decision: 'approved', stale: false },
        },
      },
      { branch: BRANCH, pr: null, current: true, commits: 1, session: null },
    ]);
  });

  it('reads the repository list only on a screen read of GitHub, never on a passive, server or local read', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    f.setPrs([stacked(41, 'main', 'corral/a'), stacked(42, 'corral/a', BRANCH)]);
    await f.service.view('s1', false, 'passive');
    await f.service.view('s1', true, 'server');
    await f.service.view('s1', false, 'screen');
    expect(stackList(f.calls)).toHaveLength(0);
    await f.service.view('s1', true, 'screen');
    expect(stackList(f.calls)).toHaveLength(1);
    expect(await f.service.view('s1', false, 'passive')).toMatchObject({
      lineage: { stack: { position: 2 } },
    });
    expect(stackList(f.calls)).toHaveLength(1);
  });
});

describe('the base of a sub-session PR', () => {
  const signal = new AbortController().signal;

  it('offers the published parent branch beside the default branch', async () => {
    const { f } = subSession();
    expect(await f.service.view('s1', true)).toMatchObject({
      kind: 'none',
      base: 'main',
      baseOptions: [
        { branch: 'main', parent: null },
        { branch: PARENT, parent: { sessionId: 'p1', title: 'Login rework' } },
      ],
    });
  });

  it('offers no choice while the parent branch is not on the remote', async () => {
    const { f } = subSession({ published: false });
    expect(await f.service.view('s1', true)).not.toHaveProperty('baseOptions');
    await expect(
      f.service.draft('s1', { signal, operationId: 'op', base: PARENT }),
    ).rejects.toThrow();
  });

  it('drafts against the parent branch: no inherited commits, only the sub-session’s own change', async () => {
    const { f, fork, own } = subSession();
    const intoMain = await f.service.draft('s1', { signal, operationId: 'op_main' });
    expect(intoMain).toMatchObject({ base: 'main', inheritedFromParent: { commits: 2 } });
    expect(intoMain.body).toContain('- Parent one');
    const intoParent = await f.service.draft('s1', {
      signal,
      operationId: 'op_parent',
      base: PARENT,
    });
    expect(intoParent).toMatchObject({
      base: PARENT,
      mergeBase: fork.forkCommit,
      head: { branch: BRANCH, commit: own },
      inheritedFromParent: { commits: 0, forkCommit: fork.forkCommit },
    });
    expect(intoParent.body).toBe(
      `## Summary\n\n- Sub-session own\n\n${pendingBlock(intoParent.head.commit)}`,
    );
    const input = f.drafter.mock.calls.at(-1)?.[0];
    expect(input?.base).toBe(PARENT);
    expect(input?.diff).toContain('own.txt');
    expect(input?.diff).not.toContain('p1.txt');
    expect(input?.diffStat).not.toContain('p2.txt');
  });

  it('opens the PR into the chosen parent branch', async () => {
    const { f, own } = subSession();
    const draft = await f.service.draft('s1', { signal, operationId: 'op', base: PARENT });
    expect(
      await f.service.open('s1', {
        operationId: 'op_open',
        title: 't',
        body: '',
        head: draft.head,
        base: draft.base,
        repository: draft.repository,
        mergeBase: draft.mergeBase,
      }),
    ).toMatchObject({ ok: true, pr: { baseRefName: PARENT, headRefName: BRANCH } });
    const create = f.calls.find((call) => call.args[1] === 'create');
    expect(
      create?.args.slice(create.args.indexOf('--base'), create.args.indexOf('--base') + 2),
    ).toEqual(['--base', PARENT]);
    expect(own).toBe(git(f.copy, 'rev-parse', 'HEAD'));
  });

  it('refuses a base that is not offered, and a base that moved since the draft', async () => {
    const { f, fork } = subSession();
    const draft = await f.service.draft('s1', { signal, operationId: 'op', base: PARENT });
    const request = {
      title: 't',
      body: '',
      head: draft.head,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    };
    expect(
      await f.service.open('s1', { ...request, operationId: 'op_a', base: 'corral/elsewhere' }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'base_unavailable' });
    const rewritten = git(
      f.root,
      'commit-tree',
      '-p',
      'main',
      '-m',
      'rebased',
      `${fork.forkCommit}^{tree}`,
    );
    git(f.root, 'update-ref', `refs/remotes/origin/${PARENT}`, rewritten);
    expect(
      await f.service.open('s1', {
        ...request,
        operationId: 'op_b',
        base: PARENT,
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'base_moved' });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  const retry = (f: ReturnType<typeof fixture>, own: string, operationId = 'op_retry') =>
    f.service.open('s1', {
      ...opening(f, own, { operationId }),
      base: PARENT,
      mergeBase: git(f.root, 'merge-base', `refs/remotes/origin/${PARENT}`, own),
    });

  it('never takes an open PR into another base as the outcome of a lost open', async () => {
    const { f, own } = subSession();
    f.setPrs([{ ...pr('OPEN', 9, { headRefOid: own }), headRefName: BRANCH }]);
    expect(await retry(f, own)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      reason: 'other_base',
    });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
    f.setPrs([{ ...pr('OPEN', 9, { headRefOid: own, baseRefName: PARENT }), headRefName: BRANCH }]);
    expect(await retry(f, own)).toMatchObject({ ok: true, pr: { number: 9, baseRefName: PARENT } });
  });

  it('recovers the PR into the requested base when the branch has open PRs into two bases, and keeps showing and watching it', async () => {
    const observe = vi.fn();
    const { f, own } = subSession({ observe });
    f.setPrs([
      { ...pr('OPEN', 9, { headRefOid: own }), headRefName: BRANCH },
      { ...pr('OPEN', 10, { headRefOid: own, baseRefName: PARENT }), headRefName: BRANCH },
    ]);
    expect(await retry(f, own)).toMatchObject({
      ok: true,
      pr: { number: 10, baseRefName: PARENT },
    });
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'open', pr: { number: 10 } });
    expect(observe.mock.calls.at(-1)?.[4]).toMatchObject({ number: 10, baseRefName: PARENT });
  });

  it('finds the PR into the requested base however far down a crowded branch list it is', async () => {
    const { f, own } = subSession();
    const forks = Array.from({ length: 19 }, (_, i) => ({
      ...pr('OPEN', 100 + i, { baseRefName: PARENT }),
      headRefName: BRANCH,
      headRepositoryOwner: { login: `fork${i}` },
    }));
    f.setGh(
      listing([
        { ...pr('OPEN', 30), headRefName: BRANCH },
        ...forks,
        { ...pr('OPEN', 21, { headRefOid: own, baseRefName: PARENT }), headRefName: BRANCH },
      ]),
    );
    expect(await retry(f, own)).toMatchObject({ ok: true, pr: { number: 21 } });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('pins the draft to commits and never reads the working tree, saying so when the base cannot be pinned', async () => {
    const { f, fork } = subSession({ published: false });
    f.setPrs([stacked(41, 'main', PARENT)]);
    await f.service.view('s1', true);
    writeFileSync(join(f.copy, 'a.txt'), 'uncommitted edit\n');
    const unpinned = await f.service.draft('s1', { signal, operationId: 'op_a', base: PARENT });
    expect(unpinned).toMatchObject({
      title: BRANCH,
      base: PARENT,
      mergeBase: null,
      source: 'commits',
      inheritedFromParent: { commits: null },
    });
    expect(unpinned.body).toBe(
      `## Summary\n\nThe comparison with ${PARENT} is not available in this copy, so no commits or changes are listed.\n\n${pendingBlock(unpinned.head.commit)}`,
    );
    expect(f.drafter).not.toHaveBeenCalled();
    f.setPrs([{ ...stacked(41, 'main', PARENT), headRefOid: fork.forkCommit }]);
    await f.service.view('s1', true);
    expect(
      await f.service.draft('s1', { signal, operationId: 'op_b', base: PARENT }),
    ).toMatchObject({ mergeBase: fork.forkCommit, inheritedFromParent: { commits: 0 } });
    const input = f.drafter.mock.calls.at(-1)?.[0];
    expect(input?.diff).toContain('own.txt');
    expect(input?.diff).not.toContain('uncommitted edit');
  });
});

describe('the draft', () => {
  it('redacts credentials and machine paths from fallback titles before submission', async () => {
    const f = fixture();
    const secret = `ghp_${'a'.repeat(36)}`;
    f.commit('a', `Fix ${f.copy}/file.txt ${secret} /home/fixture/private`);
    const draft = await f.service.draft('s1', {
      operationId: 'fallback',
      signal: new AbortController().signal,
    });
    expect(draft.title).toContain('Fix file.txt');
    expect(draft.title).not.toContain(secret);
    expect(draft.title).not.toContain('/home/fixture');
  });

  it('falls back to the commit list without a model', async () => {
    const f = fixture();
    f.commit('b.txt', 'Add the check');
    const head = f.commit('c.txt', 'Fix the login check');
    expect(
      await f.service.draft('s1', {
        signal: new AbortController().signal,
        operationId: 'op_draft',
      }),
    ).toEqual({
      title: 'Fix the login check',
      body: `## Summary\n\n- Fix the login check\n- Add the check\n\n${pendingBlock(head)}`,
      head: { branch: 'corral/login-fix-abc123', commit: head },
      base: 'main',
      repository: 'acme/widgets',
      mergeBase: git(f.root, 'rev-parse', 'main'),
      source: 'commits',
      summaryOrigin: { source: 'commits', model: null, inputCut: false },
      blockDigest: digestOf(pendingBlock(head)),
    });
  });

  it('names the commits a sub-session PR carries from its parent, counted from where it branched', async () => {
    const parent = {
      parentSessionId: 'parent',
      parentTitle: 'Login rework',
      forkCommit: '',
      baseTree: '',
    };
    const f = fixture({ parentOf: async (id) => (id === 's1' ? parent : null) });
    f.commit('p1.txt', 'Parent one');
    parent.forkCommit = f.commit('p2.txt', 'Parent two');
    parent.baseTree = 'e'.repeat(40);
    f.commit('own.txt', 'Sub-session own');
    expect(
      await f.service.draft('s1', { signal: new AbortController().signal, operationId: 'op' }),
    ).toMatchObject({
      inheritedFromParent: {
        commits: 2,
        parentSessionId: 'parent',
        parentTitle: 'Login rework',
        forkCommit: parent.forkCommit,
        baseTree: 'e'.repeat(40),
      },
    });
    git(f.copy, 'reset', '-q', '--hard', 'HEAD~2');
    expect(
      await f.service.draft('s1', { signal: new AbortController().signal, operationId: 'op' }),
    ).not.toHaveProperty('inheritedFromParent');
  });

  it('says the inherited commits cannot be counted without the remote base, never zero', async () => {
    const parent = {
      parentSessionId: 'parent',
      parentTitle: 'Login rework',
      forkCommit: '',
      baseTree: 'e'.repeat(40),
    };
    const f = fixture({ parentOf: async () => parent });
    parent.forkCommit = f.commit('p1.txt', 'Parent one');
    f.commit('own.txt', 'Sub-session own');
    git(f.root, 'update-ref', 'refs/heads/main', parent.forkCommit);
    git(f.root, 'update-ref', '-d', 'refs/remotes/origin/main');
    expect(
      await f.service.draft('s1', { signal: new AbortController().signal, operationId: 'op' }),
    ).toMatchObject({ inheritedFromParent: { commits: null, forkCommit: parent.forkCommit } });
  });

  it('says nothing of a parent for a session that has none', async () => {
    const f = fixture({ parentOf: async () => null });
    f.commit('b.txt', 'one');
    expect(
      await f.service.draft('s1', { signal: new AbortController().signal, operationId: 'op' }),
    ).not.toHaveProperty('inheritedFromParent');
  });

  it("uses the model's text, first title line only, with local paths made relative", async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check\nsecond line',
      body: `Changed ${join(f.copy, 'src/login.ts')} and ${join(f.root, 'README.md')}.`,
      model: 'gpt-test',
    });
    const draft = await f.service.draft('s1', {
      signal: new AbortController().signal,
      operationId: 'op_draft',
    });
    expect(draft).toMatchObject({
      title: 'Tighten the login check',
      body: `Changed src/login.ts and README.md.\n\n${pendingBlock(head)}`,
      source: 'model',
      summaryOrigin: { source: 'model', model: 'gpt-test', inputCut: false },
    });
    const input = f.drafter.mock.calls[0]?.[0];
    expect(input).toMatchObject({ base: 'main', head: 'corral/login-fix-abc123' });
    expect(input?.commits).toContain('one');
  });

  const draftOf = (f: ReturnType<typeof fixture>, via?: 'dialog' | 'one_click') =>
    f.service.draft('s1', {
      signal: new AbortController().signal,
      operationId: 'op_draft',
      ...(via ? { via } : {}),
    });
  const decided = (f: () => ReturnType<typeof fixture>, goal = 'Make login strict') => ({
    evidence: () => ({
      decision: {
        goal: goal.replace('COPY', f().copy),
        acceptanceCriteria: ['Empty passwords are refused'],
        rejectedAlternatives: ['Rate limiting only'],
      },
    }),
  });

  it("reports a check only by its run on this commit's contents", () => {
    const head = 'a'.repeat(40);
    const earlier = 'b'.repeat(40);
    const run = (
      commandId: string,
      tree: string,
      verdict: RecordedChecks['runsNewestFirst'][number]['verdict'],
      state: RecordedChecks['runsNewestFirst'][number]['state'] = 'completed',
    ) => ({ commandId, name: `old ${commandId}`, tree, state, verdict });
    expect(
      recordedTesting(
        {
          registered: [
            { id: 'typecheck', name: 'typecheck' },
            { id: 'unit', name: 'unit tests' },
            { id: 'lint', name: 'lint' },
            { id: 'e2e', name: 'e2e' },
            { id: 'build', name: 'build' },
          ],
          runsNewestFirst: [
            run('typecheck', 'f'.repeat(40), 'fail'),
            run('build', head, 'not_evaluated', 'cancelled'),
            run('typecheck', head, 'pass'),
            run('unit', head, 'fail'),
            run('lint', earlier, 'pass'),
            run('removed', head, 'inconclusive'),
          ],
        },
        head,
      ),
    ).toEqual({
      tree: head,
      checks: [
        { label: 'typecheck', verdict: 'passed', elsewhere: null },
        { label: 'unit tests', verdict: 'failed', elsewhere: null },
        { label: 'lint', verdict: 'not_run', elsewhere: 'passed' },
        { label: 'e2e', verdict: 'not_run', elsewhere: null },
        { label: 'build', verdict: 'not_run', elsewhere: null },
        { label: 'old removed', verdict: 'inconclusive', elsewhere: null },
      ],
    });
  });

  it('draws the block from the input stored for the head tree, inside one marker pair', async () => {
    const blockInput = vi.fn((_session: string, tree: string) =>
      storedInput(tree, {
        testing: {
          state: 'ready',
          value: {
            tree,
            checks: [
              { label: 'typecheck', verdict: 'passed', elsewhere: null },
              { label: 'lint', verdict: 'not_run', elsewhere: 'passed' },
            ],
          },
        },
      }),
    );
    const f = fixture({ blockInput });
    f.commit('b.txt', 'one');
    const head = f.commit('c.txt', 'two');
    const tree = git(f.copy, 'rev-parse', 'HEAD^{tree}');
    const draft = await draftOf(f);
    expect(blockInput).toHaveBeenCalledWith('s1', tree);
    expect(
      draft.body.startsWith(`## Summary\n\n- two\n- one\n\n${PR_BLOCK_START}\n## Testing\n`),
    ).toBe(true);
    expect(draft.body.endsWith(PR_BLOCK_END)).toBe(true);
    expect(draft.body).toContain(`## Corral evidence · head ${head.slice(0, 7)}`);
    expect(draft.body).toContain('`typecheck`: passed');
    expect(draft.body).toContain('`lint`: not run on this commit (passed on different contents)');
    expect(draft.body).toContain('Summary: commit list');
    expect(draft.blockDigest).toBe(digestOf(blockIn(draft.body)));
  });

  it("drops the model's own Testing, Decision, Proof Brief and Corral evidence sections and its markers", async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check',
      body: [
        '## Summary\n\n- Tightened it',
        PR_BLOCK_START,
        '## Testing\n\n- All tests pass',
        '## Decision\n\nWe agreed.',
        '## Proof Brief\n\nLooks right.',
        '## Corral evidence · head 0000000\n\nAll observed.',
        PR_BLOCK_END,
        '## Notes\n\nKept.',
      ].join('\n\n'),
    });
    expect((await draftOf(f)).body).toBe(
      `## Summary\n\n- Tightened it\n\n## Notes\n\nKept.\n\n${pendingBlock(head)}`,
    );
  });

  it('leaves the model’s Testing out when the Testing switch is off', async () => {
    const f = fixture({
      projectOf: async () => 'p1',
      bodySettings: () => ({ ...DEFAULT_PR_BODY_SETTINGS, testing: false }),
      blockInput: (_session, tree) => storedInput(tree),
    });
    f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check',
      body: '## Summary\n\n- Tightened it\n\n## Testing\n\n- All tests pass',
    });
    const { body } = await draftOf(f);
    expect(body).not.toContain('All tests pass');
    expect(body).not.toContain('## Testing');
    expect(body).toContain('## Corral evidence');
  });

  it('writes no block and no markers when Testing, Proof Brief and Corral evidence are all off', async () => {
    const f = fixture({
      projectOf: async () => 'p1',
      bodySettings: () => ({
        ...DEFAULT_PR_BODY_SETTINGS,
        testing: false,
        proofBrief: false,
        evidence: false,
      }),
      blockInput: (_session, tree) => storedInput(tree),
    });
    f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check',
      body: '## Summary\n\n- Tightened it\n\n## Testing\n\n- All tests pass',
    });
    expect(await draftOf(f)).toMatchObject({
      body: '## Summary\n\n- Tightened it',
      blockDigest: null,
    });
  });

  it('reads the switches of the session’s own project', async () => {
    const f = fixture({
      projectOf: async (id) => (id === 's1' ? 'a' : 'b'),
      bodySettings: (projectId) => ({
        ...DEFAULT_PR_BODY_SETTINGS,
        testing: projectId !== 'a',
      }),
      blockInput: (_session, tree) => storedInput(tree),
    });
    f.copies.set('s2', f.copy);
    f.commit('b.txt', 'one');
    const draft = (id: string) =>
      f.service.draft(id, { signal: new AbortController().signal, operationId: `op_${id}` });
    expect((await draft('s1')).body).not.toContain('## Testing');
    expect((await draft('s2')).body).toContain('## Testing');
  });

  it('puts the adopted decision of a meeting handoff before the block in the dialog draft', async () => {
    const f: ReturnType<typeof fixture> = fixture(
      decided(() => f, 'Make login in COPY/src/login.ts strict'),
    );
    const head = f.commit('b.txt', 'one');
    expect((await draftOf(f)).body).toBe(
      [
        '## Summary',
        '',
        '- one',
        '',
        '## Decision',
        '',
        'Make login in src/login.ts strict',
        '',
        'Acceptance criteria:',
        '',
        '- Empty passwords are refused',
        '',
        'Rejected alternatives:',
        '',
        '- Rate limiting only',
        '',
        pendingBlock(head),
      ].join('\n'),
    );
  });

  it('keeps the decision out of a one-click draft unless the project’s Decision switch is on', async () => {
    const settings = { ...DEFAULT_PR_BODY_SETTINGS };
    const f: ReturnType<typeof fixture> = fixture({
      ...decided(() => f),
      projectOf: async () => 'p1',
      bodySettings: () => settings,
    });
    f.commit('b.txt', 'one');
    expect((await draftOf(f, 'one_click')).body).not.toContain('## Decision');
    expect((await draftOf(f, 'dialog')).body).toContain('## Decision\n\nMake login strict');
    settings.decisionOnOneClick = true;
    expect((await draftOf(f, 'one_click')).body).toContain('## Decision\n\nMake login strict');
  });

  it('carries no local path, token or marker from the decision or the model’s summary', async () => {
    const f: ReturnType<typeof fixture> = fixture(
      decided(
        () => f,
        `Ship it from /home/someone/notes.md with token=ghp_${'a'.repeat(36)} ${PR_BLOCK_END}`,
      ),
    );
    f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: `Fix ${join(f.copy, 'a.txt')}`,
      body: `## Summary\n\n- api_key=sk-${'b'.repeat(40)} in ${join(f.copy, 'a.txt')}\n\n${PR_BLOCK_START}`,
    });
    const draft = await draftOf(f);
    expect(draft.title).toBe('Fix a.txt');
    expect(draft.body).not.toContain('ghp_');
    expect(draft.body).not.toContain('sk-bbbb');
    expect(draft.body).not.toContain('/home/someone');
    expect(draft.body).not.toContain(f.copy);
    expect(draft.body.split(PR_BLOCK_START)).toHaveLength(2);
    expect(draft.body.split(PR_BLOCK_END)).toHaveLength(2);
  });
});

describe('opening', () => {
  it('refuses a different branch at the requested head without opening another PR', async () => {
    const f = fixture();
    const head = f.commit('change', 'Change');
    f.setGh(() => ({
      code: 0,
      stdout: JSON.stringify([pr('OPEN', 44, { headRefName: 'other', headRefOid: head })]),
    }));
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'wrong_branch' })),
    ).toMatchObject({ ok: false });
    expect(created(f)).toHaveLength(0);
  });

  it.each([
    { code: 'timeout', stdout: '' },
    { code: 1, stdout: '', stderr: 'HTTP 403' },
    { code: 0, stdout: 'bad' },
  ] as const)('refuses an unverifiable remote head (%s) before creating a PR', async (result) => {
    const f = fixture();
    const head = f.commit('change', 'Change');
    f.setGh((args) => (args[1]?.includes('/commits/') ? result : { code: 0, stdout: '[]' }));
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'unverified' })),
    ).toMatchObject({ ok: false, reason: 'read_failed' });
    expect(created(f)).toHaveLength(0);
  });

  it('opens with the reviewed title and body, from a body file it removes', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    const opened = await f.service.open(
      's1',
      opening(f, head, {
        operationId: 'op_open_1',
        title: 'Fix the login check',
        body: 'Body text',
      }),
    );
    expect(opened).toMatchObject({ ok: true, pr: { number: 12, state: 'open' } });
    const create = f.calls.find((call) => call.args[1] === 'create');
    expect(create?.args).toEqual(
      expect.arrayContaining([
        '--repo',
        'acme/widgets',
        '--head',
        'corral/login-fix-abc123',
        '--base',
        'main',
        '--title',
        'Fix the login check',
      ]),
    );
    expect(create?.body).toBe('Body text');
    expect(readdirSync(f.dataDir)).toEqual([]);
  });

  it('refuses when the branch moved since the dialog opened', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.commit('c.txt', 'two');
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'op_open_2' })),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'branch_moved' });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('checks the remote head and merge base before opening, whatever the body says', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    const request = opening(f, head, { operationId: 'op_remote_1', body: 'No proof section' });
    let remote = { head: 'f'.repeat(40), mergeBase: request.mergeBase };
    f.setGh((args) =>
      args[0] === 'api' && args[1]?.includes('/commits/')
        ? { code: 0, stdout: `${remote.head}\n` }
        : args[0] === 'api' && args[1]?.includes('/compare/')
          ? { code: 0, stdout: `${remote.mergeBase} ${'e'.repeat(40)}\n` }
          : { code: 0, stdout: '[]' },
    );
    expect(await f.service.open('s1', request)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      reason: 'head_moved',
    });
    remote = { head, mergeBase: 'd'.repeat(40) };
    expect(await f.service.open('s1', { ...request, operationId: 'op_remote_2' })).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      reason: 'base_moved',
    });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('refuses a draft made for another repository', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    expect(
      await f.service.open('s1', {
        ...opening(f, head, { operationId: 'op_repo' }),
        repository: 'acme/gadgets',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'repository_changed' });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('opens a PR of its own beside a fork’s PR on a branch of the same name, and neither shows nor watches the fork’s', async () => {
    const observe = vi.fn();
    const f = fixture({ observe });
    const head = f.commit('b.txt', 'one');
    f.setPrs([
      {
        ...pr('OPEN', 9, { headRefOid: head }),
        headRefName: BRANCH,
        headRepositoryOwner: { login: 'someone' },
      },
    ]);
    expect(await f.service.view('s1', true)).toMatchObject({ kind: 'none' });
    expect(observe.mock.calls.at(-1)?.[4]).toBeNull();
    expect(await f.service.open('s1', opening(f, head, { operationId: 'op_fork' }))).toMatchObject({
      ok: true,
      pr: { number: 12 },
    });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(true);
  });

  it('takes no open PR whose head is another commit as the outcome of a lost open', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 9, { headRefOid: 'c'.repeat(40) })]);
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'op_other_head' })),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'branch_moved' });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('returns the open PR instead of opening a second one, and repeats a settled result', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 9, { headRefOid: head })]);
    const request = opening(f, head, { operationId: 'op_open_3' });
    expect(await f.service.open('s1', request)).toMatchObject({ ok: true, pr: { number: 9 } });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
    f.setPrs([]);
    expect(await f.service.open('s1', request)).toMatchObject({ ok: true, pr: { number: 9 } });
  });

  it('leaves the head commit unknown when GitHub answers with only the new PR’s address', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setGh((args) =>
      args[1] === 'create'
        ? { code: 0, stdout: 'https://github.com/acme/widgets/pull/31\n' }
        : args[1]?.includes('/commits/')
          ? missingHead
          : { code: 0, stdout: '[]' },
    );
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'op_open_url' })),
    ).toMatchObject({ ok: true, pr: { number: 31, headSha: null } });
  });

  it('reports an unknown outcome when gh does not finish', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setGh((args) =>
      args[1] === 'create'
        ? { code: 'timeout', stdout: '' }
        : args[1]?.includes('/commits/')
          ? missingHead
          : { code: 0, stdout: '[]' },
    );
    expect(
      await f.service.open('s1', opening(f, head, { operationId: 'op_open_4' })),
    ).toMatchObject({ ok: false, code: 'REQUEST_OUTCOME_UNKNOWN' });
    expect(existsSync(f.dataDir) && readdirSync(f.dataDir)).toEqual([]);
  });

  const drafted = async (f: ReturnType<typeof fixture>, via: 'dialog' | 'one_click' = 'dialog') => {
    const draft = await f.service.draft('s1', {
      signal: new AbortController().signal,
      operationId: 'op_draft',
      via,
    });
    return {
      draft,
      request: {
        operationId: 'op_open_block',
        title: draft.title,
        body: draft.body,
        head: draft.head,
        base: draft.base,
        repository: draft.repository,
        mergeBase: draft.mergeBase,
        ...(draft.blockDigest ? { blockDigest: draft.blockDigest } : {}),
      },
    };
  };
  const created = (f: ReturnType<typeof fixture>) =>
    f.calls.filter((call) => call.args[1] === 'create');
  const attempt = {
    state: 'ready',
    value: {
      this: {
        label: 'A',
        model: 'model-a',
        driver: { kind: 'corral' },
        runId: null,
        status: 'succeeded',
        checks: null,
        files: 1,
        claims: null,
      },
      others: [],
      group: {
        total: 1,
        origin: 'rerun',
        sameRequest: true,
        sameStartTree: true,
        startTree: null,
      },
      endTree: null,
      headVsEnd: { same: true },
    },
  } satisfies PrBlockInput['attempt'];

  it.each(['throws', 'has nothing stored'] as const)(
    'opens once with the pending line when the block input %s, and never reads the session brief',
    async (how) => {
      const evidence = vi.fn(() => ({ decision: null }));
      const recordOpened = vi.fn(() => {
        throw new Error('record failed');
      });
      const f = fixture({
        evidence,
        recordOpened,
        blockInput: () => {
          if (how === 'throws') throw new Error('unreadable');
          return null;
        },
      });
      const head = f.commit('b.txt', 'one');
      const { request } = await drafted(f, 'one_click');
      expect(evidence).not.toHaveBeenCalled();
      expect(await f.service.open('s1', request)).toMatchObject({ ok: true, pr: { number: 12 } });
      expect(created(f)).toHaveLength(1);
      expect(created(f)[0]?.body).toBe(`## Summary\n\n- one\n\n${pendingBlock(head)}`);
      expect(evidence).not.toHaveBeenCalled();
      expect(recordOpened).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 's1', number: 12, headSha: head }),
      );
    },
  );

  it('swaps in the block of the latest stored input when the person left the draft’s block alone', async () => {
    let verdict: 'running' | 'passed' = 'running';
    const f = fixture({
      remoteHead: true,
      blockInput: (_session, tree) =>
        storedInput(tree, {
          testing: {
            state: 'ready',
            value: { tree, checks: [{ label: 'unit', verdict, elsewhere: null }] },
          },
        }),
    });
    f.commit('b.txt', 'one');
    const { draft, request } = await drafted(f);
    expect(draft.body).toContain('`unit`: running');
    verdict = 'passed';
    const body = draft.body.replace('- one', '- one\n- and a line the person added');
    expect(await f.service.open('s1', { ...request, body })).toMatchObject({ ok: true });
    const sent = created(f)[0]?.body ?? '';
    expect(sent).toContain('- and a line the person added');
    expect(sent).toContain('`unit`: passed');
    expect(sent).not.toContain('`unit`: running');
    expect(sent).toContain('edited by a person before opening');
    expect(sent.split(PR_BLOCK_START)).toHaveLength(2);
  });

  it('sends the body byte for byte when the person removed the attempt table from the block', async () => {
    const f = fixture({ blockInput: (_session, tree) => storedInput(tree, { attempt }) });
    f.commit('b.txt', 'one');
    const { draft, request } = await drafted(f);
    expect(draft.body).toContain('| **A** |');
    const body = draft.body
      .split('\n')
      .filter((line) => !line.startsWith('|'))
      .join('\r\n');
    expect(await f.service.open('s1', { ...request, body })).toMatchObject({ ok: true });
    expect(created(f)[0]?.body).toBe(body);
  });

  it('folds the block instead of refusing when the stored block has outgrown the room the person’s text leaves', async () => {
    const paths = Array.from({ length: 40 }, (_, index) => `${'가'.repeat(60)}-${index}.ts`);
    let files: PrBlockInput['files'] = { state: 'missing', reason: 'not_recorded' };
    const f = fixture({ blockInput: (_session, tree) => storedInput(tree, { files }) });
    for (const path of paths) writeFileSync(join(f.copy, path), 'x\n');
    git(f.copy, 'add', '.');
    git(f.copy, 'commit', '-q', '-m', 'many');
    const { draft, request } = await drafted(f);
    files = {
      state: 'ready',
      value: paths.map((path) => ({
        path,
        status: 'added',
        origin: 'write_tool',
        attempt: null,
        afterAttempt: false,
      })),
    };
    const room = 65_536 - Buffer.byteLength(draft.body) - 200;
    const human = '한'.repeat(Math.floor(room / 3));
    const body = draft.body.replace('## Summary', `## Summary\n\n${human}`);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(65_536);
    expect(await f.service.open('s1', { ...request, body })).toMatchObject({ ok: true });
    const sent = created(f)[0]?.body ?? '';
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(65_536);
    expect(sent).toContain(human);
    expect(sent).toContain(`Files in this PR: ${paths.length}`);
    expect(sent).not.toContain('| File |');
    expect(sent.split(PR_BLOCK_END)).toHaveLength(2);
  });

  it('still refuses an input body that is itself over the limit', async () => {
    const f = fixture();
    f.commit('b.txt', 'one');
    const { request } = await drafted(f);
    expect(
      await f.service.open('s1', { ...request, body: request.body + '한'.repeat(21_846) }),
    ).toMatchObject({ ok: false, code: 'SCHEMA_INVALID', reason: 'body_too_large' });
    expect(created(f)).toHaveLength(0);
  });
});

it('keeps the PR observation in the result on a passive read and clears its reason on a screen read', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
  });
  const head = f.commit('b.txt', 'one');
  const watcher = new PullRequestWatcher({
    db,
    now: () => OBSERVED_AT,
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  watching.current = watcher;
  f.setPrs([pr('OPEN', 12, { headRefOid: head })]);
  await watcher.onRunEnded(sessionId);
  f.setPrs([pr('OPEN', 12, { headRefOid: head, comments: [{}] })]);
  await watcher.onRunEnded(sessionId);
  expect(readWatchedPullRequest(db, sessionId)).toMatchObject({ number: 12, reason: 'remarks' });
  f.restart();
  await f.service.view(sessionId, false, 'passive');
  expect(readWatchedPullRequest(db, sessionId)).toMatchObject({ number: 12, reason: 'remarks' });
  await f.service.view(sessionId, true);
  expect(readWatchedPullRequest(db, sessionId)).toMatchObject({ number: 12, reason: null });
});

it('keeps watching the PR it opened after the server starts again, beside a newer PR into another base', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
    watched: (id) => watching.current?.watched(id) ?? null,
  });
  const head = f.commit('b.txt', 'one');
  const watcher = new PullRequestWatcher({
    db,
    now: () => OBSERVED_AT,
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  watching.current = watcher;
  f.setPrs([
    { ...pr('OPEN', 9, { headRefOid: head, baseRefName: 'release' }), headRefName: BRANCH },
    { ...pr('OPEN', 21, { headRefOid: head }), headRefName: BRANCH },
  ]);
  expect(
    await f.service.open(sessionId, opening(f, head, { operationId: 'op_open_21' })),
  ).toMatchObject({ ok: true, pr: { number: 21 } });
  await f.service.view(sessionId, true);
  f.restart();
  await watcher.onRunEnded(sessionId);
  expect(await f.service.view(sessionId, false)).toMatchObject({
    kind: 'open',
    pr: { number: 21 },
  });
  expect(
    db
      .prepare('SELECT number, ended_at FROM pull_request_watches WHERE session_id=?')
      .get(sessionId),
  ).toEqual({ number: 21, ended_at: null });
});

// features/pull-requests.md 감시: the server's own read ends the watch of an archived session.
it('ends the watch of an archived session through a server read', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
  });
  f.setPrs([pr('OPEN', 12, { headRefOid: f.commit('b.txt', 'one') })]);
  const watcher = new PullRequestWatcher({
    db,
    now: () => '2026-11-25T00:00:00.000Z',
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  watching.current = watcher;
  const endedAt = () =>
    (
      db.prepare('SELECT ended_at FROM pull_request_watches WHERE session_id=?').get(sessionId) as
        | { ended_at: string | null }
        | undefined
    )?.ended_at;
  await watcher.onRunEnded(sessionId);
  expect(endedAt()).toBeNull();
  const archived = await repository.updateSession(sessionId, {
    archived: true,
    expectedRevision: made.session.revision,
  });
  expect(archived.ok).toBe(true);
  await watcher.onRunEnded(sessionId);
  expect(endedAt()).not.toBeNull();
});

async function wired(options: { originHead?: boolean } = {}) {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    ...options,
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
    left: (id, branch) => watching.current?.leave(id, branch),
  });
  watching.current = new PullRequestWatcher({
    db,
    now: () => OBSERVED_AT,
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  const watch = () =>
    db
      .prepare('SELECT number, branch, ended_at FROM pull_request_watches WHERE session_id=?')
      .get(sessionId) as { number: number; branch: string; ended_at: string | null };
  return { f, sessionId, watch };
}

it('keeps watching the PR of the branch the copy moved to when the old branch’s answer comes late', async () => {
  const { f, sessionId, watch } = await wired();
  const head = f.commit('b.txt', 'one');
  const lists: Record<string, unknown[]> = {
    [BRANCH]: [pr('OPEN', 12, { headRefOid: head })],
    'corral/next': [pr('OPEN', 13, { headRefOid: head })],
  };
  const held: { release?: () => void; on: boolean } = { on: false };
  f.setGh((args) => {
    const branch = args[args.indexOf('--head') + 1] ?? '';
    const answer = { code: 0, stdout: JSON.stringify(lists[branch] ?? []) };
    if (!held.on || branch !== BRANCH) return answer;
    return new Promise((resolve) => {
      held.release = () => resolve(answer);
    });
  });
  await f.service.view(sessionId, true);
  expect(watch()).toMatchObject({ number: 12, ended_at: null });
  held.on = true;
  const late = f.service.view(sessionId, true);
  for (let i = 0; i < 400 && !held.release; i++) await new Promise((done) => setTimeout(done, 5));
  git(f.copy, 'checkout', '-q', '-b', 'corral/next');
  await f.service.view(sessionId, true);
  expect(watch()).toMatchObject({ number: 13, branch: 'corral/next', ended_at: null });
  held.release?.();
  await late;
  expect(watch()).toMatchObject({ number: 13, branch: 'corral/next', ended_at: null });
});

it('ends the old branch’s watch even when GitHub cannot be read on the branch the copy moved to', async () => {
  const { f, sessionId, watch } = await wired();
  f.setPrs([pr('OPEN', 12, { headRefOid: f.commit('b.txt', 'one') })]);
  await f.service.view(sessionId, true);
  expect(watch()).toMatchObject({ number: 12, ended_at: null });
  git(f.copy, 'checkout', '-q', '-b', 'corral/next');
  f.setGh(() => ({ code: 1, stdout: '' }));
  expect(await f.service.view(sessionId, true)).toEqual({
    kind: 'read_failed',
    branch: 'corral/next',
  });
  expect(watch().ended_at).not.toBeNull();
});

it('keeps the new branch’s watch when a read that saw the old branch reaches the watch late', async () => {
  const { f, sessionId, watch } = await wired({ originHead: false });
  const head = f.commit('b.txt', 'one');
  const lists: Record<string, unknown[]> = {
    [BRANCH]: [pr('OPEN', 12, { headRefOid: head })],
    'corral/next': [pr('OPEN', 13, { headRefOid: head })],
  };
  const held: { release?: () => void } = {};
  f.setGh((args) => {
    if (args[0] === 'repo') {
      const answer = { code: 0, stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
      if (held.release) return answer;
      return new Promise((resolve) => {
        held.release = () => resolve(answer);
      });
    }
    const branch = args[args.indexOf('--head') + 1] ?? '';
    return { code: 0, stdout: JSON.stringify(lists[branch] ?? []) };
  });
  const late = f.service.view(sessionId, true);
  for (let i = 0; i < 400 && !held.release; i++) await new Promise((done) => setTimeout(done, 5));
  git(f.copy, 'checkout', '-q', '-b', 'corral/next');
  await f.service.view(sessionId, true);
  expect(watch()).toMatchObject({ number: 13, branch: 'corral/next', ended_at: null });
  held.release?.();
  await late;
  expect(watch()).toMatchObject({ number: 13, branch: 'corral/next', ended_at: null });
});

it('keeps watching PR #21 across restart when 20 other PRs crowd it off the branch page', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
    watched: (id) => watching.current?.watched(id) ?? null,
  });
  const head = f.commit('b.txt', 'one');
  const watcher = new PullRequestWatcher({
    db,
    now: () => OBSERVED_AT,
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  watching.current = watcher;
  const pr21 = { ...pr('OPEN', 21, { headRefOid: head }), headRefName: BRANCH };
  const crowded = [
    { ...pr('OPEN', 9, { headRefOid: head, baseRefName: 'release' }), headRefName: BRANCH },
    ...Array.from({ length: 19 }, (_, idx) => ({
      ...pr('OPEN', 100 + idx, { headRefOid: head }),
      headRefName: BRANCH,
      headRepositoryOwner: { login: `fork-${idx}` },
      headRepository: { name: 'widgets' },
    })),
  ];
  f.setGh((args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === '21')
      return { code: 0, stdout: JSON.stringify(pr21) };
    if (args[0] === 'pr' && args[1] === 'list') {
      if (args.includes('--base')) return { code: 0, stdout: JSON.stringify([pr21]) };
      return { code: 0, stdout: JSON.stringify(crowded) };
    }
    return { code: 1, stdout: '' };
  });
  expect(
    await f.service.open(sessionId, opening(f, head, { operationId: 'op_open_crowded_21' })),
  ).toMatchObject({ ok: true, pr: { number: 21 } });
  await f.service.view(sessionId, true);
  f.restart();
  await watcher.onRunEnded(sessionId);
  expect(await f.service.view(sessionId, false)).toMatchObject({
    kind: 'open',
    pr: { number: 21 },
  });
  expect(
    db
      .prepare('SELECT number, ended_at FROM pull_request_watches WHERE session_id=?')
      .get(sessionId),
  ).toEqual({ number: 21, ended_at: null });
});

it('rejects checkPush when origin has a push URL pointing at another repository', async () => {
  const f = fixture();
  const head = f.commit('b.txt', 'one');
  const draft = await f.service.draft('s1', {
    signal: new AbortController().signal,
    operationId: 'op_push_url',
  });
  git(f.root, 'remote', 'set-url', '--push', 'origin', 'https://github.com/acme/other-widgets.git');
  expect(
    await f.service.checkPush('s1', {
      head: { branch: BRANCH, commit: head },
      base: draft.base,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    }),
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'repository_changed' });
});

it('runs checkPush without calling gh when origin/HEAD is missing and returns branch_moved on main', async () => {
  const f = fixture({ originHead: false });
  const head = f.commit('b.txt', 'one');
  const draft = await f.service.draft('s1', {
    signal: new AbortController().signal,
    operationId: 'op_no_origin_head',
  });
  f.restart();
  const callsBefore = f.calls.length;
  expect(
    await f.service.checkPush('s1', {
      head: { branch: BRANCH, commit: head },
      base: draft.base,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    }),
  ).toEqual({ ok: true });
  expect(f.calls.slice(callsBefore)).toEqual([]);
  git(f.root, 'checkout', '-q', '--detach');
  git(f.copy, 'checkout', '-q', 'main');
  expect(
    await f.service.checkPush('s1', {
      head: { branch: BRANCH, commit: head },
      base: draft.base,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    }),
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'branch_moved' });
  expect(f.calls.slice(callsBefore)).toEqual([]);
});

it('rejects checkPush for a withdrawn parent base after restart even when origin/HEAD is missing', async () => {
  const f = fixture({
    originHead: false,
    ancestorsOf: async () => [{ sessionId: 'p1', title: 'Parent', decision: null }],
  });
  const parentCopy = join(temp(), 'parent');
  git(f.root, 'worktree', 'add', '-q', '-b', 'corral/parent-abc', parentCopy, 'main');
  f.copies.set('p1', parentCopy);
  writeFileSync(join(parentCopy, 'p.txt'), 'parent\n');
  git(parentCopy, 'add', 'p.txt');
  git(parentCopy, 'commit', '-q', '-m', 'parent work');
  const parentHead = git(parentCopy, 'rev-parse', 'HEAD');
  git(f.root, 'update-ref', 'refs/remotes/origin/corral/parent-abc', parentHead);
  git(f.copy, 'reset', '--hard', '-q', parentHead);
  const head = f.commit('b.txt', 'child work');
  const draft = await f.service.draft('s1', {
    signal: new AbortController().signal,
    operationId: 'op_withdrawn_parent',
    base: 'corral/parent-abc',
  });
  expect(draft.base).toBe('corral/parent-abc');
  git(f.root, 'update-ref', '-d', 'refs/remotes/origin/corral/parent-abc');
  expect(
    await f.service.checkPush('s1', {
      head: { branch: BRANCH, commit: head },
      base: draft.base,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    }),
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'base_unavailable' });
  f.restart();
  const callsBefore = f.calls.length;
  expect(
    await f.service.checkPush('s1', {
      head: { branch: BRANCH, commit: head },
      base: draft.base,
      repository: draft.repository,
      mergeBase: draft.mergeBase,
    }),
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'base_unavailable' });
  expect(f.calls.slice(callsBefore)).toEqual([]);
});

it('returns read_failed instead of hiding a watched PR when direct lookup fails transiently at 0 commits ahead', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source, open) =>
      watching.current?.observe(id, context, prs, source, open),
    watched: (id) => watching.current?.watched(id) ?? null,
  });
  const head = f.commit('b.txt', 'one');
  const watcher = new PullRequestWatcher({
    db,
    now: () => OBSERVED_AT,
    timers: { after: () => () => {}, turn: async () => {} },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry) => repository.addSessionEntry(id, entry),
    dismissEntry: async () => false,
    read: async (id) => {
      await f.service.view(id, true, 'server');
    },
    branch: (id) => f.service.branch(id),
    queued: () => {},
  });
  watching.current = watcher;
  const pr21 = { ...pr('OPEN', 21, { headRefOid: head }), headRefName: BRANCH };
  const crowded = [
    { ...pr('OPEN', 9, { headRefOid: head, baseRefName: 'release' }), headRefName: BRANCH },
    ...Array.from({ length: 19 }, (_, idx) => ({
      ...pr('OPEN', 100 + idx, { headRefOid: head }),
      headRefName: BRANCH,
      headRepositoryOwner: { login: `fork-${idx}` },
      headRepository: { name: 'widgets' },
    })),
  ];
  let failDirect = false;
  f.setGh((args) => {
    if (args[0] === 'pr' && args[1] === 'view' && args[2] === '21')
      return failDirect
        ? { code: 1, stdout: '', stderr: 'HTTP 503' }
        : { code: 0, stdout: JSON.stringify(pr21) };
    if (args[0] === 'pr' && args[1] === 'list') {
      if (args.includes('--base')) return { code: 0, stdout: JSON.stringify([pr21]) };
      return { code: 0, stdout: JSON.stringify(crowded) };
    }
    return { code: 1, stdout: '' };
  });
  expect(
    await f.service.open(sessionId, opening(f, head, { operationId: 'op_open_503_21' })),
  ).toMatchObject({ ok: true, pr: { number: 21 } });
  await f.service.view(sessionId, true);
  git(f.root, 'update-ref', 'refs/remotes/origin/main', head);
  failDirect = true;
  f.restart();
  expect(await f.service.view(sessionId, true)).toEqual({
    kind: 'read_failed',
    branch: BRANCH,
  });
  expect(
    db
      .prepare('SELECT number, ended_at FROM pull_request_watches WHERE session_id=?')
      .get(sessionId),
  ).toEqual({ number: 21, ended_at: null });
});
