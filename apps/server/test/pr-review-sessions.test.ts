import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspacesApi } from '@corral/client';
import { openDatabase } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { startCorralServer } from '../src/index.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(shallow = false) {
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
  const api = new WorkspacesApi({ baseUrl: server.url, fetch: call });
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
  return { git, api, create, request, db, root, head, base, pr, calls, original, linked };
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
