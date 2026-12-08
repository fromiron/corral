import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectAutomationApi, RestCorralRepository, WorkspacesApi } from '@corral/client';
import { openDatabase } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import type { GhResult, GhRunner } from '../src/pull-requests/gh.ts';
import { ProjectPullRequests } from '../src/pull-requests/project-list.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(shallow = false, list?: GhRunner) {
  const root = mkdtempSync(join(tmpdir(), 'corral-review-'));
  const original = join(root, 'original');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
      cwd: original,
      encoding: 'utf8',
    }).trim();
  mkdirSync(original);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(original, 'base'), 'base');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'topic');
  mkdirSync(join(original, '.corral'));
  writeFileSync(join(original, '.corral', 'checks.json'), '[]');
  writeFileSync(join(original, 'a'), 'a');
  writeFileSync(join(original, 'b'), 'b');
  git('add', '.');
  git('commit', '-qm', 'topic');
  const head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/7/head', head);
  git('switch', '-q', 'main');
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git('config', `url.file://${original}.insteadOf`, 'https://github.com/acme/widgets.git');
  let linked = original;
  if (shallow) {
    git('commit', '--allow-empty', '-qm', 'main advance');
    linked = join(root, 'shallow');
    git('clone', '--depth=1', '--branch', 'main', '--quiet', 'file://' + original, linked);
    git('-C', linked, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
    git(
      '-C',
      linked,
      'config',
      `url.file://${original}.insteadOf`,
      'https://github.com/acme/widgets.git',
    );
  }
  const pr = {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    title: 'Review',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'topic',
    baseRefName: 'main',
    headRefOid: head,
    baseRefOid: git('rev-parse', 'main'),
    headRepositoryOwner: { login: 'Acme' },
    headRepository: { name: 'Widgets' },
  };
  const calls: string[][] = [];
  const token = 'pr-review-fixture-0123456789abcdef';
  const workspace = join(root, 'workspace');
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    reviewGuideModel: async () =>
      JSON.stringify({
        stops: [
          {
            title: 'Review a',
            rationale: 'Inspect the added file',
            filePath: 'a',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
    gh: async (args) => {
      calls.push(args);
      if (list && args[1] === 'list') return list(args);
      return { code: 0, stdout: JSON.stringify(pr) };
    },
  });
  const db = openDatabase(join(workspace, '.corral', 'corral.db'));
  cleanup.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '');
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const api = new WorkspacesApi(options);
  const automation = new ProjectAutomationApi(options);
  const sessions = new RestCorralRepository(options);
  await api.bind('default', linked);
  await api.configure('default', { trusted: true });
  await api.configure('default', { setupCommand: 'touch setup-ran', setupRevision: 0 });
  const request = async (path: string, body?: unknown) => {
    const response = await call(
      server.url + '/api/v1/' + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    return { status: response.status, body: await response.json() };
  };
  const create = (commandId = 'review_1', number = 7) =>
    request('projects/default/pr-review-sessions', { number, commandId });
  return {
    git,
    api,
    automation,
    sessions,
    create,
    request,
    db,
    root,
    head,
    base,
    pr,
    calls,
    original,
    linked,
  };
}

it('rejects a fork before reserving a worktree', async () => {
  const f = await fixture();
  f.pr.headRepositoryOwner.login = 'other';
  expect((await f.create()).body).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
});

it('publishes one named detached review, pins the real diff, and gates execution on its own config approval', async () => {
  const f = await fixture();
  const results = await Promise.all([f.create(), f.create('review_2')]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
  const session = results[0].body.session;
  expect(session).toMatchObject({
    title: 'PR #7 · Review',
    autoTitle: false,
    reviewPrOrigin: { number: 7, headSha: f.head, mergeBase: f.base },
  });
  expect(results[1].body.session.sessionId).toBe(session.sessionId);
  expect((await f.create('review_1', 8)).body.error.code).toBe('REVISION_CONFLICT');
  const id = session.sessionId;
  const path = 'sessions/' + id;
  const copy = await f.api.worktree(id);
  assert(copy);
  expect(copy?.setup).toBeNull();
  const directory = join(f.root, 'copies', copy.bindingId, id);
  expect(existsSync(join(directory, 'setup-ran'))).toBe(false);
  expect(f.git('-C', directory, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  const brief = await f.api.proofBrief(id);
  expect(brief.baseTree).toBe(f.git('rev-parse', f.base + '^{tree}'));
  expect(brief.headTree).toBe(f.git('rev-parse', f.head + '^{tree}'));
  expect(f.git('diff', '--name-only', brief.baseTree, brief.headTree).split('\n')).toHaveLength(3);
  expect(
    f.db
      .prepare(
        'SELECT checkout_commit,comparison_base_commit,base_tree,pinned_head_tree FROM session_worktrees WHERE session_id=?',
      )
      .get(id),
  ).toEqual({
    checkout_commit: f.head,
    comparison_base_commit: f.base,
    base_tree: brief.baseTree,
    pinned_head_tree: brief.headTree,
  });
  const target = {
    sessionId: id,
    bindingId: copy.bindingId,
    hostId: (await f.api.gitStatus({ kind: 'session', id })).target.hostId,
    projectId: 'default',
    copyGeneration: 1,
  };
  await expect(f.api.startSetup(id, { operationId: 'setup_1', target })).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  await expect(f.api.verify(id, 'example')).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  await expect(f.api.captureProofBrief(id, 'example')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  const check = {
    id: 'example',
    name: 'Example',
    argv: [process.execPath, '-e', 'process.exit(0)'],
    timeoutMs: 10000,
  };
  await f.api.configure('default', { verifyCommands: [check] });
  writeFileSync(join(directory, '.corral', 'checks.json'), 'this is not pinned');
  const config = (await f.request(path + '/shared-config')).body;
  expect(config).toMatchObject({ state: 'untrusted' });
  expect(
    (await f.request(path + '/shared-config/trust', { expectedHash: config.diskHash })).body.state,
  ).toBe('trusted');
  writeFileSync(join(directory, '.corral', 'checks.json'), '[]');
  expect(await f.api.verify(id, 'example')).toMatchObject({ verificationId: expect.any(String) });
  expect(await f.api.captureProofBrief(id, 'example')).toMatchObject({
    provenance: { reason: 'scenario_not_configured' },
  });
  expect(await f.api.startSetup(id, { operationId: 'setup_2', target })).toMatchObject({
    state: expect.stringMatching(/running|succeeded/),
  });
});

it('observes by number, marks remote or local drift, guards writes and refreshes once', async () => {
  const f = await fixture();
  const result = await f.create();
  expect(result.status).toBe(201);
  const id = result.body.session.sessionId;
  const path = 'sessions/' + id;
  const copy = await f.api.worktree(id);
  assert(copy);
  const directory = join(f.root, 'copies', copy.bindingId, id);
  const status = await f.api.gitStatus({ kind: 'session', id });
  const target = {
    hostId: status.target.hostId,
    projectId: 'default',
    bindingId: copy.bindingId,
    sessionId: id,
    copyGeneration: 1,
  };
  await expect(
    f.api.gitChange(id, {
      operationId: 'push_1',
      target,
      kind: 'push',
      remote: 'origin',
      branch: 'topic',
      runHooks: false,
      expect: { head: f.head, indexHash: '0'.repeat(64) },
    }),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  await expect(f.api.integrate(id, 'decision_1')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  expect(
    (
      await f.request(path + '/pull-request', {
        operationId: 'open_1',
        repository: 'acme/widgets',
        title: 'x',
        body: '',
        base: 'main',
        head: { branch: 'topic', commit: f.head },
        mergeBase: f.base,
      })
    ).body.error.code,
  ).toBe('CAPABILITY_DENIED');
  const read = () => f.api.pullRequest(id, true);
  expect(await read()).toMatchObject({ pr: { number: 7 }, push: false, wakes: [] });
  writeFileSync(join(directory, 'local'), 'edit');
  expect((await f.api.proofBrief(id)).overallProvenance.kind).toBe('stale');
  const refresh = () => f.request(path + '/pr-review/refresh', { operationId: 'refresh_1' });
  expect((await refresh()).body.error.code).toBe('REVISION_CONFLICT');
  rmSync(join(directory, 'local'));
  const guide = await f.api.generateReviewGuide(id);
  expect(guide).toMatchObject({
    status: 'current',
    comparison: { mergeBase: f.base, headSha: f.head },
  });
  const brief = await f.api.proofBrief(id);
  await f.api.decide(id, {
    from: brief.baseTree,
    to: brief.headTree,
    decision: 'approved',
    note: '',
  });
  f.git('commit', '--allow-empty', '-qm', 'base advanced');
  f.pr.baseRefOid = f.git('rev-parse', 'HEAD');
  await read();
  expect((await f.api.proofBrief(id)).overallProvenance.kind).toBe('stale');
  expect((await refresh()).status).toBe(200);
  expect((await refresh()).status).toBe(200);
  expect((await f.api.worktree(id))?.copyGeneration).toBe(2);
  expect(await f.api.decisions(id)).toMatchObject([{ stale: true }]);
  expect((await f.api.proofBrief(id)).reviewGuide).toMatchObject({
    status: 'stale',
    guideId: guide.guideId,
  });
  f.pr.headRefOid = f.base;
  expect(await read()).toMatchObject({ reviewObservation: { stale: true } });
  expect(f.db.prepare('SELECT count(*) FROM pull_request_watches').pluck().get()).toBe(0);
  expect(f.db.prepare('SELECT count(*) FROM pull_request_wake_events').pluck().get()).toBe(0);
  expect(f.calls.every((args) => args.slice(0, 3).join(' ') === 'pr view 7')).toBe(true);
});

it('recovers the reserved detached copy after publication fails without running checkout filters', async () => {
  const f = await fixture();
  const marker = join(f.root, 'filter-ran');
  writeFileSync(join(f.original, '.git', 'info', 'attributes'), 'a filter=fixture\n');
  f.git('config', 'filter.fixture.smudge', `touch "${marker}"; cat`);
  f.git('config', 'filter.fixture.required', 'true');
  f.db.exec(
    "CREATE TRIGGER interrupt_publish BEFORE INSERT ON session_worktrees BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  expect((await f.create()).body.error.code).toBe('STORAGE_UNAVAILABLE');
  const id = f.db.prepare('SELECT session_id FROM pr_review_session_commands').pluck().get();
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
  expect(f.db.prepare('SELECT count(*) FROM work_sessions').pluck().get()).toBe(0);
  f.db.exec('DROP TRIGGER interrupt_publish');
  expect((await f.create('recovery')).body).toMatchObject({
    created: false,
    session: { sessionId: id },
  });
  expect((await f.create()).body).toMatchObject({ created: true, session: { sessionId: id } });
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
  expect(existsSync(marker)).toBe(false);
});

it('refuses an OID race and an unrelated history without leaving a worktree or fetch refs', async () => {
  const f = await fixture();
  f.pr.headRefOid = f.base;
  expect((await f.create()).body.error).toMatchObject({
    code: 'REVISION_CONFLICT',
    message: expect.stringContaining('Comparison unavailable'),
  });
  const orphan = f.git('commit-tree', f.git('rev-parse', f.head + '^{tree}'), '-m', 'orphan');
  f.git('update-ref', 'refs/pull/7/head', orphan);
  f.pr.headRefOid = orphan;
  expect((await f.create()).body.error).toMatchObject({
    code: 'REVISION_CONFLICT',
    message: expect.stringContaining('unique merge base'),
  });
  expect(f.git('for-each-ref', 'refs/corral/pr-review-fetch')).toBe('');
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
});

it('deepens a shallow clone and advances the detached head only on a human refresh', async () => {
  const f = await fixture(true);
  expect(f.git('-C', f.linked, 'rev-parse', '--is-shallow-repository')).toBe('true');
  const result = await f.create();
  expect(result.body).toMatchObject({
    created: true,
    session: { reviewPrOrigin: { mergeBase: f.base, baseSha: f.pr.baseRefOid, headSha: f.head } },
  });
  const id = result.body.session.sessionId;
  f.git('switch', '-q', 'topic');
  writeFileSync(join(f.original, 'b'), 'updated');
  f.git('add', 'b');
  f.git('commit', '-qm', 'new head');
  const next = f.git('rev-parse', 'HEAD');
  f.git('update-ref', 'refs/pull/7/head', next);
  f.pr.headRefOid = next;
  expect(await f.api.pullRequest(id, true)).toMatchObject({
    head: f.head,
    pr: { headSha: next },
    reviewObservation: { stale: true },
  });
  expect((await f.api.worktree(id))?.baseCommit).toBe(f.head);
  const refreshed = await f.request(`sessions/${id}/pr-review/refresh`, { operationId: 'advance' });
  expect(refreshed.body).toMatchObject({
    session: { reviewPrOrigin: { headSha: next, mergeBase: f.base } },
    copyGeneration: 2,
  });
  const copy = await f.api.worktree(id);
  assert(copy);
  expect(copy?.baseCommit).toBe(next);
  expect(f.git('-C', join(f.root, 'copies', copy?.bindingId ?? '', id), 'rev-parse', 'HEAD')).toBe(
    next,
  );
  expect((await f.api.proofBrief(id)).headTree).toBe(f.git('rev-parse', 'HEAD^{tree}'));
});

function listRow(number: number) {
  return {
    number,
    title: 'PR ' + number,
    url: 'https://github.com/acme/widgets/pull/' + number,
    isDraft: false,
    author: { login: 'octo' },
    headRefName: 'topic',
    headRefOid: '1'.repeat(40),
    baseRefName: 'main',
    headRepositoryOwner: { login: 'ACME' },
    headRepository: { name: 'Widgets' },
    statusCheckRollup: [{ conclusion: 'SUCCESS' }, { state: 'PENDING' }],
    reviewDecision: 'REVIEW_REQUIRED',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

it('denies the project PR list without a GitHub origin and rejects unknown filters before calling gh', async () => {
  const f = await fixture();
  const path = 'projects/default/pull-requests';
  expect((await f.request(path + '?filter=unknown')).body.error.code).toBe('SCHEMA_INVALID');
  f.git('remote', 'set-url', 'origin', 'https://example.com/acme/widgets');
  expect((await f.request(path + '?filter=all')).body.error.code).toBe('CAPABILITY_DENIED');
  expect(f.calls).toEqual([]);
});

it('filters the project PR list in gh before the limit and only truncates on a 51st row', async () => {
  const rows = Array.from({ length: 51 }, (_, i) => listRow(i + 1));
  const f = await fixture(false, async () => ({ code: 0, stdout: JSON.stringify(rows) }));
  for (const [filter, args, count] of [
    ['mine', ['--author', '@me'], 51],
    ['review_requested', ['--search', 'review-requested:@me'], 50],
    ['all', [], 0],
  ] as const) {
    rows.length = count;
    const list = await f.automation.listProjectPullRequests('default', filter);
    expect(list).toMatchObject({
      kind: 'ready',
      repository: 'acme/widgets',
      filter,
      truncated: count > 50,
    });
    assert(list.kind === 'ready');
    expect(list.items.map((item) => item.number)).toEqual(
      rows.slice(0, 50).map((item) => item.number),
    );
    if (count)
      expect(list.items[0]).toEqual({
        number: 1,
        title: 'PR 1',
        url: 'https://github.com/acme/widgets/pull/1',
        isDraft: false,
        author: 'octo',
        headRefName: 'topic',
        headRefOid: '1'.repeat(40),
        baseRefName: 'main',
        isFork: false,
        checks: { passed: 1, pending: 1, failed: 0 },
        reviewDecision: 'review_required',
        updatedAt: '2026-12-01T00:00:00Z',
        linkedSession: null,
      });
    expect(f.calls.at(-1)).toEqual([
      'pr',
      'list',
      '--repo',
      'acme/widgets',
      '--state',
      'open',
      ...args,
      '--limit',
      '51',
      '--json',
      'number,title,url,isDraft,author,headRefName,headRefOid,baseRefName,headRepositoryOwner,headRepository,statusCheckRollup,reviewDecision,updatedAt',
    ]);
  }
  expect(f.calls).toHaveLength(3);
});

it('merges concurrent project PR list reads and retains only the matching last observation on failure', async () => {
  let result: GhResult = { code: 0, stdout: JSON.stringify([listRow(7)]) };
  const db = openDatabase(':memory:');
  cleanup.push(async () => {
    db.close();
  });
  let calls = 0;
  const service = new ProjectPullRequests({
    db,
    now: () => '2026-12-02T00:00:00Z',
    gh: async () => {
      calls++;
      return result;
    },
  });
  const project = {
    projectId: 'default',
    bindingId: 'binding',
    root: '.',
    repository: 'acme/widgets',
  };
  const list = () => service.list(project, 'all');
  const [first, second] = await Promise.all([list(), list(), service.list(project, 'mine')]);
  expect(calls).toBe(2);
  expect(second).toEqual(first);
  expect(first.kind).toBe('ready');
  result = { code: 1, stdout: '', stderr: 'HTTP 403: rate limit exceeded' };
  expect(await list()).toEqual({
    kind: 'read_failed',
    repository: 'acme/widgets',
    filter: 'all',
    lastObserved: first,
  });
  expect(await service.list(project, 'review_requested')).toMatchObject({
    kind: 'read_failed',
    lastObserved: null,
  });
  expect(await service.list({ ...project, projectId: 'other' }, 'all')).toMatchObject({
    kind: 'read_failed',
    lastObserved: null,
  });
  result = { code: 'missing', stdout: '' };
  expect(await list()).toMatchObject({ kind: 'gh_missing', lastObserved: first });
  result = { code: 4, stdout: '' };
  expect(await list()).toMatchObject({ kind: 'gh_signed_out', lastObserved: first });
});

it('links the current review before the author in the project PR list and excludes forks, archived and replaced copies', async () => {
  const row = listRow(7);
  let response: GhResult | undefined;
  const f = await fixture(
    false,
    async () => response ?? { code: 0, stdout: JSON.stringify([row]) },
  );
  const list = () => f.automation.listProjectPullRequests('default', 'all');
  const author = await f.sessions.createSession({ projectId: 'default', title: 'Author' });
  assert(author.ok);
  const authorId = author.session.sessionId;
  const copy = await f.api.createWorktree(authorId);
  row.headRefName = f.git(
    '-C',
    join(f.root, 'copies', copy.bindingId, authorId),
    'branch',
    '--show-current',
  );
  const authorLink = { sessionId: authorId, title: 'Author', kind: 'author' };
  expect(await list()).toMatchObject({ items: [{ linkedSession: authorLink }] });
  const review = (await f.create()).body.session;
  expect(await list()).toMatchObject({
    items: [{ linkedSession: { sessionId: review.sessionId, kind: 'review' } }],
  });
  row.headRepository.name = 'other';
  expect(await list()).toMatchObject({ items: [{ isFork: true, linkedSession: null }] });
  row.headRepository.name = 'Widgets';
  expect(
    await f.sessions.updateSession(review.sessionId, {
      archived: true,
      expectedRevision: review.revision,
    }),
  ).toMatchObject({ ok: true });
  expect(await list()).toMatchObject({ items: [{ linkedSession: authorLink }] });
  await f.api.removeWorktree(authorId);
  const next = await f.api.createWorktree(authorId);
  expect(next.copyGeneration).toBeGreaterThan(copy.copyGeneration);
  f.git('-C', join(f.root, 'copies', next.bindingId, authorId), 'switch', '-qc', 'replacement');
  response = { code: 1, stdout: '', stderr: 'HTTP 403: rate limit exceeded' };
  expect(await list()).toMatchObject({
    kind: 'read_failed',
    lastObserved: { items: [{ linkedSession: null }] },
  });
  response = { code: 0, stdout: JSON.stringify([row]) };
  expect(await list()).toMatchObject({ items: [{ linkedSession: null }] });
  expect(f.db.prepare('SELECT count(*) FROM pull_request_watches').pluck().get()).toBe(0);
  expect(
    (await f.request('projects/default/inbox')).body.filter(
      (i: { kind: string }) => i.kind === 'pull_request',
    ),
  ).toEqual([]);
  expect(f.calls.filter((args) => args[1] === 'list')).toHaveLength(6);
});
