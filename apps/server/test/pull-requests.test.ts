import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type GhResult, parseGitHubRemote } from '../src/pull-requests/gh.ts';
import {
  type PullRequestDeps,
  type PullRequestDraftInput,
  type PullRequestEvidence,
  PullRequestService,
} from '../src/pull-requests/service.ts';
import { PullRequestWatcher } from '../src/pull-requests/watch.ts';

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
  let prs: Record<string, unknown>[] = [];
  let gh: (args: string[]) => GhResult | Promise<GhResult> = (args) => {
    if (args[0] === 'pr' && args[1] === 'list') {
      const state = args[args.indexOf('--state') + 1];
      const listed = state === 'open' ? prs.filter((pr) => pr.state === 'OPEN') : prs;
      return { code: 0, stdout: JSON.stringify(listed) };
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
      };
      prs = [...prs, pr];
      return { code: 0, stdout: `${pr.url}\n` };
    }
    if (args[0] === 'repo' && args[1] === 'view')
      return { code: 0, stdout: JSON.stringify({ defaultBranchRef: { name: 'main' } }) };
    return { code: 1, stdout: '' };
  };
  const dataDir = temp();
  const drafter = vi.fn(
    async (
      _input: PullRequestDraftInput,
      _context: { signal: AbortSignal; operationId: string; sessionId: string },
    ) => null as { title: string; body: string } | null,
  );
  const deps: PullRequestDeps = {
    copyOf: (sessionId) =>
      sessionId === (options.sessionId ?? 's1')
        ? { worktree: copy, root, copyGeneration: 1 }
        : null,
    ...(options.observe ? { observe: options.observe } : {}),
    ...(options.evidence ? { evidence: options.evidence } : {}),
    ...(options.wakeLog ? { wakeLog: options.wakeLog } : {}),
    ...(options.parentOf ? { parentOf: options.parentOf } : {}),
    ...(options.left ? { left: options.left } : {}),
    now: () => OBSERVED_AT,
    gh: async (args) => {
      const bodyFile = args.includes('--body-file') ? args[args.indexOf('--body-file') + 1] : null;
      calls.push({ args, ...(bodyFile ? { body: readFileSync(bodyFile, 'utf8') } : {}) });
      return gh(args);
    },
    draft: drafter,
    dataDir,
  };
  let service = new PullRequestService(deps);
  return {
    root,
    copy,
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
      f.setGh((args) => (args[1] === command ? auth : { code: 0, stdout: '[]' }));
      if (command === 'list') {
        expect(await f.service.view('s1', true)).toEqual({ kind: 'gh_signed_out', branch: BRANCH });
        return;
      }
      expect(
        await f.service.open('s1', {
          operationId: 'open',
          head: { branch: git(f.copy, 'branch', '--show-current'), commit },
          title: 'Title',
          body: '',
        }),
      ).toMatchObject({ ok: false, code: 'CAPABILITY_DENIED', reason: 'gh_signed_out' });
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

describe('the draft', () => {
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
      body: '## Summary\n\n- Fix the login check\n- Add the check\n\n## Testing\n\nNot run',
      head: { branch: 'corral/login-fix-abc123', commit: head },
      base: 'main',
      source: 'commits',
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
    f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check\nsecond line',
      body: `Changed ${join(f.copy, 'src/login.ts')} and ${join(f.root, 'README.md')}.`,
    });
    const draft = await f.service.draft('s1', {
      signal: new AbortController().signal,
      operationId: 'op_draft',
    });
    expect(draft).toMatchObject({
      title: 'Tighten the login check',
      body: 'Changed src/login.ts and README.md.\n\n## Testing\n\nNot run',
      source: 'model',
    });
    const input = f.drafter.mock.calls[0]?.[0];
    expect(input).toMatchObject({ base: 'main', head: 'corral/login-fix-abc123' });
    expect(input?.commits).toContain('one');
  });

  const draftOf = (f: ReturnType<typeof fixture>) =>
    f.service.draft('s1', { signal: new AbortController().signal, operationId: 'op_draft' });
  type Recorded = PullRequestEvidence['runsNewestFirst'][number];
  const run = (
    commandId: string,
    tree: string,
    verdict: Recorded['verdict'],
    state: Recorded['state'] = 'completed',
  ): Recorded => ({
    commandId,
    name: `old ${commandId}`,
    tree,
    state,
    verdict,
  });

  it("reports a check only by its run on this commit's contents", async () => {
    const evidence: { current: PullRequestEvidence } = {
      current: { registered: [], runsNewestFirst: [], decision: null },
    };
    const f = fixture({ evidence: () => evidence.current });
    f.commit('b.txt', 'one');
    const earlier = git(f.copy, 'rev-parse', 'HEAD^{tree}');
    f.commit('c.txt', 'two');
    const head = git(f.copy, 'rev-parse', 'HEAD^{tree}');
    evidence.current = {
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
      decision: null,
    };
    expect((await draftOf(f)).body).toBe(
      [
        '## Summary',
        '',
        '- two',
        '- one',
        '',
        '## Testing',
        '',
        'Recorded by Corral for the contents of this commit:',
        '',
        '- typecheck: passed',
        '- unit tests: failed',
        '- lint: not run on this commit (passed on different contents)',
        '- e2e: not run',
        '- build: not run',
        '- old removed: inconclusive',
      ].join('\n'),
    );
  });

  it("drops the model's own Testing and Decision sections", async () => {
    const f = fixture({
      evidence: () => ({ registered: [], runsNewestFirst: [], decision: null }),
    });
    f.commit('b.txt', 'one');
    f.drafter.mockResolvedValueOnce({
      title: 'Tighten the login check',
      body: '## Summary\n\n- Tightened it\n\n## Testing\n\n- All tests pass\n\n## Decision\n\nWe agreed.\n\n## Notes\n\nKept.',
    });
    expect((await draftOf(f)).body).toBe(
      '## Summary\n\n- Tightened it\n\n## Notes\n\nKept.\n\n## Testing\n\nNot run',
    );
  });

  it('puts the adopted decision of a meeting handoff before Testing', async () => {
    const f = fixture({
      evidence: () => ({
        registered: [],
        runsNewestFirst: [],
        decision: {
          goal: `Make login in ${join(f.copy, 'src/login.ts')} strict`,
          acceptanceCriteria: ['Empty passwords are refused'],
          rejectedAlternatives: ['Rate limiting only'],
        },
      }),
    });
    f.commit('b.txt', 'one');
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
        '## Testing',
        '',
        'Not run',
      ].join('\n'),
    );
  });
});

describe('opening', () => {
  it('opens with the reviewed title and body, from a body file it removes', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    const opened = await f.service.open('s1', {
      operationId: 'op_open_1',
      title: 'Fix the login check',
      body: 'Body text',
      head: { branch: 'corral/login-fix-abc123', commit: head },
    });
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
      await f.service.open('s1', {
        operationId: 'op_open_2',
        title: 't',
        body: '',
        head: { branch: 'corral/login-fix-abc123', commit: head },
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(f.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('returns the open PR instead of opening a second one, and repeats a settled result', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setPrs([pr('OPEN', 9, { headRefOid: head })]);
    const request = {
      operationId: 'op_open_3',
      title: 't',
      body: '',
      head: { branch: 'corral/login-fix-abc123', commit: head },
    };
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
        : { code: 0, stdout: '[]' },
    );
    expect(
      await f.service.open('s1', {
        operationId: 'op_open_url',
        title: 't',
        body: '',
        head: { branch: 'corral/login-fix-abc123', commit: head },
      }),
    ).toMatchObject({ ok: true, pr: { number: 31, headSha: null } });
  });

  it('reports an unknown outcome when gh does not finish', async () => {
    const f = fixture();
    const head = f.commit('b.txt', 'one');
    f.setGh((args) =>
      args[1] === 'create' ? { code: 'timeout', stdout: '' } : { code: 0, stdout: '[]' },
    );
    expect(
      await f.service.open('s1', {
        operationId: 'op_open_4',
        title: 't',
        body: '',
        head: { branch: 'corral/login-fix-abc123', commit: head },
      }),
    ).toMatchObject({ ok: false, code: 'REQUEST_OUTCOME_UNKNOWN' });
    expect(existsSync(f.dataDir) && readdirSync(f.dataDir)).toEqual([]);
  });
});

// features/pull-requests.md 확인 필요: opening the conversation is not reading the PR.
it('leaves the review and remarks item after a passive read, and clears it after a screen read', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
    newCorralId: () => 'corral_x',
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: (id, context, prs, source) => watching.current?.observe(id, context, prs, source),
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
  const session = async () => [(await repository.getSession(sessionId))!];
  expect(watcher.inboxItems(await session())).toMatchObject([{ detail: '#12 remarks' }]);
  f.restart();
  await f.service.view(sessionId, false, 'passive');
  expect(watcher.inboxItems(await session())).toMatchObject([{ detail: '#12 remarks' }]);
  await f.service.view(sessionId, true);
  expect(watcher.inboxItems(await session())).toEqual([]);
});

// features/pull-requests.md 감시: the server's own read ends the watch of an archived session.
it('ends the watch of an archived session through a server read', async () => {
  const db = openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
    newCorralId: () => 'corral_x',
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    sessionId,
    observe: async (id, context, prs, source) => {
      await watching.current?.observe(id, context, prs, source);
    },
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
    newCorralId: () => 'corral_x',
  });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  if (!made.ok) throw new Error(made.message);
  const sessionId = made.session.sessionId;
  const watching: { current: PullRequestWatcher | null } = { current: null };
  const f = fixture({
    ...options,
    sessionId,
    observe: (id, context, prs, source) => watching.current?.observe(id, context, prs, source),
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
