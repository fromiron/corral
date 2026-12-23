import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { DEFAULT_PR_BODY_SETTINGS, PR_BLOCK_END, PR_BLOCK_START } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { blockInputHash } from '../src/pull-requests/block-inputs.ts';
import { ciLogReader } from '../src/pull-requests/ci-logs.ts';
import { PullRequestDetails } from '../src/pull-requests/detail.ts';
import { type GhResult, ghRunner } from '../src/pull-requests/gh.ts';

vi.setConfig({ testTimeout: 30_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of cleanups.splice(0)) await close();
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const at = '2026-11-25T00:00:00Z';
const secret = 'ghp_abcdefghijklmnopqrstuvwxyz';
const unsafe = secret + ' /home/private/file';
const evidence = PR_BLOCK_START + '\nUseful testing\n' + PR_BLOCK_END;
const repo = 'acme/widgets';
const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
const target = { expectedRepository: repo, number: 21 };
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'corral-pr-detail-'));
  const original = join(root, 'original');
  git(root, 'init', '-q', '-b', 'main', original);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  git(original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const base = git(original, 'rev-parse', 'HEAD');
  const pr = {
    number: 21,
    url: 'https://github.com/acme/widgets/pull/21',
    state: 'OPEN',
    isDraft: false,
    title: 'Fix',
    headRefName: '',
    headRefOid: '',
    baseRefName: 'main',
    baseRefOid: base,
    headRepositoryOwner: { login: 'acme' },
    headRepository: { name: 'widgets' },
    updatedAt: at,
    statusCheckRollup: [] as object[],
    reviewDecision: '',
    mergeable: 'MERGEABLE',
    author: { login: 'dev' },
    labels: [{ name: unsafe }],
    reviewRequests: [],
    latestReviews: [],
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    body: 'Person\n' + evidence + '\n' + unsafe,
  };
  const state = {
    viewer: 'A',
    edits: 0,
    afterRead: () => {},
    afterGraph: () => {},
    lost: false,
    denied: false,
    moreReplies: false,
    log: { code: 0, stdout: '' } as GhResult,
    rerun: { code: 0, stdout: '' } as GhResult,
    logs: [] as string[],
    reruns: [] as string[],
    afterLog: () => {},
    blob: null as Buffer | null,
    files: [
      {
        filename: 'a.txt',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-one\n+' + unsafe,
      },
    ],
  };
  const ok = (data: unknown) => ({ code: 0, stdout: JSON.stringify(data) });
  const gh = async (args: string[]): Promise<GhResult> => {
    if (args[1] === 'user') return { code: 0, stdout: state.viewer };
    if (args[0] === 'run' && args[1] === 'rerun') {
      state.reruns.push(args[2]!);
      return state.rerun;
    }
    if (args[0] === 'run') {
      state.logs.push(args[args.indexOf('--job') + 1]!);
      state.afterLog();
      return state.log;
    }
    if (args[1] === 'list') return ok([pr]);
    if (args[1] === 'view') {
      const result = ok(pr);
      state.afterRead();
      return result;
    }
    if (args[1] === 'edit') {
      state.edits++;
      if (state.denied) return { code: 1, stdout: '', stderr: 'HTTP 403' };
      pr.body = readFileSync(args[args.indexOf('--body-file') + 1]!, 'utf8');
      return state.lost ? { code: 'timeout', stdout: '' } : ok({});
    }
    if (args[1]?.includes('/files?')) return ok(state.files);
    if (args[1]?.includes('/contents/') && state.blob)
      return ok({
        type: 'file',
        encoding: 'base64',
        size: state.blob.length,
        content: state.blob.toString('base64'),
      });
    if (args[1] === 'graphql') {
      const note = {
        id: 'n',
        body: unsafe,
        url: pr.url,
        createdAt: at,
        isMinimized: false,
        lastEditedAt: null,
        author: pr.author,
      };
      const result = ok({
        data: {
          viewer: { id: state.viewer, login: 'dev' },
          repository: {
            nameWithOwner: repo,
            pullRequest: {
              ...pr,
              comments: page([note]),
              reviews: page([{ ...note, id: 'review', state: 'APPROVED', submittedAt: at }]),
              reviewThreads: page([
                {
                  id: 'thread',
                  path: 'a.txt',
                  line: 2,
                  comments:
                    state.moreReplies && !args.includes('repliesAfter=continue')
                      ? {
                          nodes: [{ ...note, id: 'first' }],
                          pageInfo: { hasNextPage: true, endCursor: 'continue' },
                        }
                      : page([{ ...note, id: 'reply', path: 'a.txt', line: 2 }]),
                },
              ]),
            },
          },
        },
      });
      state.afterGraph();
      return result;
    }
    return { code: 1, stdout: '' };
  };
  const token = 'pull-request-detail-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    gh,
  });
  const db = openDatabase(join(root, 'workspace', '.corral-state', 'corral.db'));
  cleanups.push(async () => {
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
    headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]!);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf')!);
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const api = new WorkspacesApi(options);
  await api.bind('default', original);
  const made = await new RestCorralRepository(options).createSession({
    projectId: 'default',
    title: 'Test',
  });
  assert(made.ok);
  const id = made.session.sessionId;
  await api.createWorktree(id);
  const copy = join(root, 'copies', readdirSync(join(root, 'copies'))[0]!, id);
  writeFileSync(join(copy, 'a.txt'), 'two\n');
  git(copy, 'commit', '-qam', 'second');
  const head = git(copy, 'rev-parse', 'HEAD');
  pr.headRefOid = head;
  const branch = git(copy, 'symbolic-ref', '--short', 'HEAD');
  pr.headRefName = branch;
  const tree = git(copy, 'rev-parse', 'HEAD^{tree}');
  const baseTree = git(original, 'rev-parse', 'HEAD^{tree}');
  const watch = await api.pullRequest(id, true);
  expect(watch.kind).toBe('open');
  const url = server.url + '/api/v1/sessions/' + id + '/pull-request/';
  const get = (view: string, params: object = target) =>
    call(
      url +
        view +
        '?' +
        new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])),
    );
  const post = (body: object, refresh = true) =>
    call(url + 'evidence-block' + (refresh ? '/refresh' : ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const rerun = (body: object) =>
    call(url + 'checks/rerun', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const query = { ...target, expectedViewer: 'A', expectedBaseSha: base, expectedHeadSha: head };
  const refresh = {
    ...target,
    operationId: 'refresh_1',
    branch,
    expectedHeadSha: head,
    comparisonIdentity: {
      viewer: 'A',
      copyGeneration: 1,
      baseSha: base,
      headSha: head,
      mergeBase: base,
      baseTree,
      headTree: tree,
    },
  };
  const seed = () => {
    const input = {
      v: 1 as const,
      asOf: at,
      testing: { state: 'missing' as const, reason: 'not_recorded' as const },
      proofBrief: { state: 'missing' as const, reason: 'not_recorded' as const },
      attempt: { state: 'missing' as const, reason: 'no_group' as const },
      files: { state: 'ready' as const, value: [] },
      claims: { state: 'missing' as const, reason: 'not_reported' as const },
      howItRan: { state: 'missing' as const, reason: 'not_recorded' as const },
      summaryOrigin: null,
    };
    db.prepare('INSERT INTO pr_block_inputs VALUES(?,?,?,?,?,?)').run(
      id,
      tree,
      'run_one',
      JSON.stringify(input),
      blockInputHash(input),
      at,
    );
    db.prepare('INSERT INTO project_pr_body VALUES(?,?,?)').run(
      'default',
      JSON.stringify({ ...DEFAULT_PR_BODY_SETTINGS, rewriteOnNewHead: false }),
      at,
    );
  };
  return {
    gh,
    base,
    pr,
    state,
    copy,
    original,
    get,
    post,
    rerun,
    refresh,
    query,
    seed,
    api,
    id,
    db,
    repository: new RestCorralRepository(options),
  };
}

it('requires the original repository and rejects a new origin with the same PR number', async () => {
  const f = await fixture();
  expect((await f.get('detail', { number: 21 })).status).toBe(400);
  expect((await f.get('detail', { ...target, extra: 'x' })).status).toBe(400);
  git(f.original, 'remote', 'set-url', 'origin', 'https://github.com/new/widgets.git');
  expect((await f.get('detail')).status).toBe(409);
  expect((await f.post(f.refresh)).status).toBe(409);
  expect(f.state.edits).toBe(0);
});
it('discards detail and timeline content on account changes during a read', async () => {
  const f = await fixture();
  f.state.afterRead = () => {
    f.state.viewer = 'B';
  };
  expect((await f.get('detail')).status).toBe(409);
  f.state.viewer = 'A';
  f.state.afterRead = () => {};
  f.state.afterGraph = () => {
    f.state.viewer = 'B';
  };
  expect((await f.get('timeline', f.query)).status).toBe(409);
  expect((await f.get('diff', f.query)).status).toBe(409);
});
it('redacts the bounded summary and discussion while keeping thread coordinates and review state', async () => {
  const f = await fixture();
  f.pr.body = unsafe + '\n' + '한'.repeat(30000);
  const detail = await (await f.get('detail')).json();
  expect(detail).toMatchObject({ truncated: true, viewer: 'A', comparison: { status: 'matched' } });
  expect(Buffer.byteLength(detail.body)).toBeLessThanOrEqual(65536);
  expect(detail.body).not.toContain('�');
  const timeline = await (await f.get('timeline', f.query)).json();
  expect(timeline.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ threadId: 'thread', path: 'a.txt', line: 2 }),
      expect.objectContaining({ reviewState: 'APPROVED' }),
    ]),
  );
  expect(JSON.stringify([detail, timeline])).not.toMatch(/ghp_|\/home\/private/);
});
it('uses both trees for local diffs and bounds remote files, bytes and hunks', async () => {
  const f = await fixture();
  const diff = async () => (await f.get('diff', f.query)).json();
  expect(await diff()).toMatchObject({ source: 'local_copy', files: [{ path: 'a.txt' }] });
  const selected = await (await f.get('diff', { ...f.query, file: 'a.txt' })).json();
  expect(selected.file).toMatchObject({ before: 'one\n', after: 'two\n' });
  writeFileSync(join(f.copy, 'a.txt'), 'dirty');
  expect(await diff()).toMatchObject({ source: 'gh_diff' });
  writeFileSync(join(f.copy, 'a.txt'), 'two\n');
  f.pr.baseRefOid = f.pr.headRefOid;
  f.query.expectedBaseSha = f.pr.headRefOid;
  expect(await diff()).toMatchObject({ source: 'gh_diff' });
  expect((await (await f.get('detail')).json()).comparison.status).toBe('stale');
  f.state.files[0]!.patch = ('@@ -1 +1 @@\n-old\n+' + unsafe + '\n').repeat(101);
  const remote = await (await f.get('diff', { ...f.query, file: 'a.txt' })).json();
  expect(remote).toMatchObject({ source: 'gh_diff', truncated: true, file: { incomplete: true } });
  expect(remote.file.patch.match(/^@@/gm)).toHaveLength(100);
  expect(JSON.stringify(remote)).not.toMatch(/ghp_|\/home\/private/);
  f.state.files[0]!.patch = '@@ -1 +1 @@\n+' + '한'.repeat(400000);
  const big = await (await f.get('diff', { ...f.query, file: 'a.txt' })).json();
  expect(big.truncated).toBe(true);
  expect(Buffer.byteLength(big.file.patch)).toBeLessThanOrEqual(1048576);
  f.state.files = Array.from({ length: 101 }, (_, i) => ({
    filename: i + '.txt',
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: '+new',
  }));
  f.pr.changedFiles = 101;
  const many = await diff();
  expect(many.files).toHaveLength(100);
  expect(many.nextCursor).toBeTruthy();
});
it('refuses attach over a valid block and refresh without markers or usable input', async () => {
  const f = await fixture();
  const original = f.pr.body;
  await f.post({ number: 21 }, false);
  expect(f.pr.body).toBe(original);
  expect(await (await f.post(f.refresh)).json()).toMatchObject({
    sync: { status: 'pending_input' },
  });
  f.pr.body = 'Person';
  expect(await (await f.post({ ...f.refresh, operationId: 'absent' })).json()).toMatchObject({
    sync: { status: 'no_markers' },
  });
  expect(f.state.edits).toBe(0);
});
it('refreshes explicitly with auto rewrite disabled, verifies the remote digest and replays lost edits only once', async () => {
  const f = await fixture();
  f.seed();
  f.state.lost = true;
  const detail = async () => (await f.get('detail')).json();
  expect((await detail()).sync).toMatchObject({ status: 'stale', action: 'refresh' });
  const [first, duplicate] = await Promise.all([f.post(f.refresh), f.post(f.refresh)]);
  const result = await first.json();
  expect(result).toMatchObject({ sync: { status: 'synced' }, state: 'written' });
  expect(await duplicate.json()).toEqual(result);
  expect(f.pr.body.startsWith('Person\n')).toBe(true);
  expect(f.pr.body.endsWith(unsafe)).toBe(true);
  expect((await f.post({ ...f.refresh, branch: 'other' })).status).toBe(409);
  expect((await detail()).sync.status).toBe('synced');
  f.pr.body = 'Person\n' + evidence;
  expect((await detail()).sync.status).toBe('stale');
  expect(await (await f.post(f.refresh)).json()).toEqual(result);
  expect(f.state.edits).toBe(1);
  await f.post({ ...f.refresh, operationId: 'second' });
  f.pr.body = evidence;
  expect((await detail()).sync.status).toBe('cap_reached');
  await f.post({ ...f.refresh, operationId: 'third' });
  expect(f.state.edits).toBe(2);
});
it('does not allow a refresh against a moved head, replaced copy or inactive watch', async () => {
  const f = await fixture();
  f.seed();
  expect((await f.post({ ...f.refresh, expectedHeadSha: 'b'.repeat(40) })).status).toBe(409);
  expect(
    (
      await f.post({
        ...f.refresh,
        operationId: 'other',
        comparisonIdentity: { ...f.refresh.comparisonIdentity, copyGeneration: 7 },
      })
    ).status,
  ).toBe(409);
  f.db.prepare('UPDATE pull_request_watches SET ended_at=? WHERE session_id=?').run(at, f.id);
  expect((await f.post({ ...f.refresh, operationId: 'ended' })).status).toBe(409);
  expect(f.state.edits).toBe(0);
});
it('signals a gh output limit in bytes instead of parsing a partial result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-gh-limit-'));
  cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'gh'),
    "#!/usr/bin/env node\nprocess.stdout.write('한'.repeat(1500000));",
    { mode: 0o700 },
  );
  vi.stubEnv('PATH', root + ':' + process.env.PATH);
  const result = await ghRunner({ cwd: root })(['api', 'user']);
  expect(result).toMatchObject({ truncated: true });
  expect(result.code).not.toBe(0);
  expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(4194304);
});

it('withdraws settlement and rejects a previously granted merge after a local edit', async () => {
  const f = await fixture();
  const detail = await f.api.pullRequestDetail(f.id, target);
  assert(detail.mergeTarget);
  writeFileSync(join(f.copy, 'a.txt'), 'dirty');
  expect(await f.api.pullRequest(f.id, true)).not.toHaveProperty('mergeTarget');
  await expect(
    f.api.mergePullRequest!(f.id, { operationId: 'changed', target: detail.mergeTarget }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});
it('returns a classified limit error when gh exceeds its JSON budget', async () => {
  const f = await fixture();
  f.pr.body = 'x'.repeat(4194305);
  const res = await f.get('detail');
  expect(res.status).toBe(502);
  expect(await res.json()).toMatchObject({
    error: { reason: 'read_failed', message: expect.stringMatching(/4 MiB/) },
  });
});
it('reconciles a delayed edit receipt by reading the block without resending it', async () => {
  const f = await fixture();
  f.seed();
  f.state.lost = true;
  f.state.afterRead = () => {
    if (f.state.edits) f.state.viewer = 'B';
  };
  const result = await f.post(f.refresh);
  expect(await result.json()).toMatchObject({ error: { code: 'REQUEST_OUTCOME_UNKNOWN' } });
  f.state.viewer = 'A';
  f.state.afterRead = () => {};
  expect(await f.api.refreshPullRequestEvidenceBlock(f.id, f.refresh)).toMatchObject({
    state: 'written',
    sync: { status: 'synced' },
  });
  expect(f.state.edits).toBe(1);
});
it('stops both actions for permanent marker damage, but not in another repository', async () => {
  const f = await fixture();
  f.seed();
  f.pr.body = evidence + '\n' + evidence;
  expect((await f.api.pullRequestDetail(f.id, target)).sync.status).toBe('section_removed');
  f.pr.body = evidence;
  expect((await f.api.refreshPullRequestEvidenceBlock(f.id, f.refresh)).sync.status).toBe(
    'section_removed',
  );
  f.pr.body = 'No markers';
  await f.post({ number: 21 }, false);
  expect(f.state.edits).toBe(0);
  git(f.original, 'remote', 'set-url', 'origin', 'https://github.com/acme/other.git');
  f.pr.url = 'https://github.com/acme/other/pull/21';
  f.pr.headRepository.name = 'other';
  await f.api.pullRequest(f.id, true);
  expect(
    (await f.api.pullRequestDetail(f.id, { ...target, expectedRepository: 'acme/other' })).sync
      .status,
  ).toBe('no_markers');
});

it('checks the viewer again between pages and continues replies within the same thread', async () => {
  const f = await fixture();
  f.state.moreReplies = true;
  const first = await f.api.pullRequestTimeline(f.id, f.query);
  assert(first.nextCursor);
  const query = { ...f.query, cursor: first.nextCursor };
  f.state.viewer = 'B';
  await expect(f.api.pullRequestTimeline(f.id, query)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  f.state.viewer = 'A';
  const last = await f.api.pullRequestTimeline(f.id, query);
  expect(last.nextCursor).toBeNull();
  expect(last.items).toMatchObject([{ id: 'reply', threadId: 'thread', line: 2 }]);
});
it('keeps missing and binary blobs distinct from empty files and redacts remote text', async () => {
  const f = await fixture();
  writeFileSync(join(f.copy, 'a.txt'), 'dirty');
  const selected = () => f.api.pullRequestDiff(f.id, { ...f.query, file: 'a.txt' });
  f.state.blob = Buffer.from(unsafe);
  const redacted = await selected();
  expect(redacted.file?.before).toContain('[redacted]');
  expect(JSON.stringify(redacted)).not.toMatch(/ghp_|\/home\/private/);
  f.state.blob = Buffer.from([0, 255]);
  expect((await selected()).file).toMatchObject({
    binary: true,
    incomplete: true,
    before: null,
    after: null,
  });
  f.state.blob = Buffer.alloc(1024 * 1024 + 1);
  expect((await selected()).file).toMatchObject({
    reason: 'blob_limit',
    before: null,
    after: null,
  });
});
it('honors disabled sections, body size, and an edit denial through both actions', async () => {
  const f = await fixture();
  f.seed();
  const detail = async () => (await f.api.pullRequestDetail(f.id, target)).sync;
  f.db.prepare('UPDATE project_pr_body SET config_json=?').run(
    JSON.stringify({
      ...DEFAULT_PR_BODY_SETTINGS,
      testing: false,
      proofBrief: false,
      evidence: false,
    }),
  );
  expect(await detail()).toMatchObject({ status: 'sections_disabled', action: null });
  f.db
    .prepare('UPDATE project_pr_body SET config_json=?')
    .run(JSON.stringify({ ...DEFAULT_PR_BODY_SETTINGS, rewriteOnNewHead: false }));
  f.pr.body = 'a'.repeat(65530);
  expect(await detail()).toMatchObject({ status: 'no_room', action: null });
  f.pr.body = evidence;
  f.state.denied = true;
  expect((await f.api.refreshPullRequestEvidenceBlock(f.id, f.refresh)).sync.status).toBe(
    'body_write_denied',
  );
  f.pr.body = 'Person';
  await f.post({ number: 21 }, false);
  expect(await detail()).toMatchObject({ status: 'body_write_denied', action: null });
  expect(f.state.edits).toBe(1);
});

it('preserves the published capture links and original summary credit while updating the block', async () => {
  const f = await fixture();
  f.seed();
  const { headTree, baseTree, headSha } = f.refresh.comparisonIdentity;
  const proof = {
    brief: { baseTree, headTree },
    comparison: { baseTree, headTree },
    criteria: { count: 1, reviewFindings: 0, counterFindings: 0, status: { kind: 'observed' } },
    checks: [],
    visual: { status: { kind: 'observed' }, scenarios: [], pairs: [] },
    captures: null,
  };
  f.db
    .prepare("UPDATE pr_block_inputs SET input_json=json_set(input_json,'$.proofBrief',json(?))")
    .run(JSON.stringify({ state: 'ready', value: proof }));
  const link =
    'https://github.com/acme/widgets/blob/' +
    'a'.repeat(40) +
    '/proof/01234567-89abcdef/0123456789abcdef-';
  const pair = {
    scenarioId: 'login',
    base: link + 'base.png',
    head: link + 'head.png',
    pixelDiffRatio: null,
  };
  const opened = {
    summaryOrigin: { source: 'model', model: 'demo-model', inputCut: true, editedBeforeOpen: true },
    captures: { headSha, pairs: [pair] },
  };
  f.db
    .prepare(
      "INSERT INTO pull_request_body_writes(session_id,repository,number,head_sha,state,opened_json,updated_at) VALUES(?,?,21,?,'written',?,?)",
    )
    .run(f.id, repo, headSha, JSON.stringify(opened), at);
  f.pr.body = PR_BLOCK_START + '\n' + pair.base + '\n' + pair.head + '\n' + PR_BLOCK_END;
  const refreshed = await f.api.refreshPullRequestEvidenceBlock(f.id, f.refresh);
  expect(refreshed.sync.status).toBe('synced');
  expect(f.pr.body).toContain(
    'Summary: written by `demo-model`, input cut, edited by a person before opening',
  );
  expect(f.pr.body).toContain(pair.base);
  expect(f.pr.body).toContain(pair.head);
});
it('invalidates a refresh when the bound origin changes during the serialized read', async () => {
  const f = await fixture();
  f.seed();
  let reads = 0;
  f.state.afterRead = () => {
    if (++reads === 3)
      git(f.original, 'remote', 'set-url', 'origin', 'https://github.com/new/widgets.git');
  };
  expect((await f.post(f.refresh)).status).toBe(409);
  expect(f.state.edits).toBe(0);
});

it('keeps a session without a copy read-only and serves its remote patch', async () => {
  const f = await fixture();
  const made = await f.repository.createSession({ projectId: 'default', title: 'No copy' });
  assert(made.ok);
  const id = made.session.sessionId;
  expect(await f.api.pullRequestDetail(id, target)).toMatchObject({
    context: 'unlinked',
    comparisonIdentity: null,
    sync: { action: null },
  });
  expect(await f.api.pullRequestDiff(id, { ...f.query, file: 'a.txt' })).toMatchObject({
    source: 'gh_diff',
    file: { incomplete: true, before: null, after: null },
  });
  await expect(f.api.refreshPullRequestEvidenceBlock(id, f.refresh)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  expect(f.state.edits).toBe(0);
});

const actions = (runId: number, jobId: number) =>
  `https://github.com/acme/widgets/actions/runs/${runId}/job/${jobId}`;
const checkRun = (name: string, conclusion: string, detailsUrl: string) => ({
  name,
  workflowName: 'CI',
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  detailsUrl,
  startedAt: at,
  completedAt: at,
});
const logLine = (text: string, step = 'Run tests') =>
  `unit-tests\t${step}\t2026-12-23T00:00:00.0000000Z ${text}`;
it('reads the end of a failed check log with original line numbers and masked text', async () => {
  const f = await fixture();
  f.pr.statusCheckRollup = [
    checkRun('unit-tests', 'FAILURE', actions(5, 50)),
    checkRun('lint', 'SUCCESS', actions(5, 51)),
    { context: 'external', state: 'FAILURE', targetUrl: 'https://ci.example/1' },
  ];
  const detail = await (await f.get('detail')).json();
  expect(detail.currentChecks).toMatchObject([
    { name: 'unit-tests', status: 'failed', runId: '5', jobId: '50' },
    { name: 'lint', status: 'passed', runId: '5', jobId: '51' },
    { name: 'external', status: 'failed', runId: null, jobId: null },
  ]);
  const lines = Array.from({ length: 2500 }, (_, i) => logLine('line ' + (i + 1)));
  lines[2490] = logLine(
    '^[[31m##[group]at file:///home/runner/work/widgets/widgets/src/a.ts:12 /home/private/x ' +
      secret,
  );
  lines[2495] = logLine('##[error]Expected 1, received 2');
  f.state.log = { code: 0, stdout: lines.join('\n') + '\n', skippedLines: 10 };
  const query = { ...target, expectedHeadSha: f.pr.headRefOid, jobId: '50' };
  const log = await (await f.get('check-log', query)).json();
  expect(log).toMatchObject({ jobId: '50', step: 'Run tests', firstLine: 511, truncated: true });
  expect(log.lines).toHaveLength(2000);
  expect(log.lines[1995]).toEqual({ text: 'Expected 1, received 2', error: true });
  expect(log.lines[1990].text).toContain('src/a.ts:12 [path]');
  expect(JSON.stringify(log)).not.toMatch(/ghp_|home\/|\^\[|##\[/);
  for (const jobId of ['51', '99'])
    expect((await f.get('check-log', { ...query, jobId })).status).toBe(409);
  expect(f.state.logs).toEqual(['50']);
});
it('says why a failed check has no log and discards one that arrives after the head moved', async () => {
  const f = await fixture();
  f.pr.statusCheckRollup = [checkRun('unit-tests', 'FAILURE', actions(5, 50))];
  const query = { ...target, expectedHeadSha: f.pr.headRefOid, jobId: '50' };
  const read = async () => (await f.get('check-log', query)).json();
  f.state.log = { code: 1, stdout: '', stderr: 'failed to get run log: HTTP 410: Server Error' };
  expect(await read()).toEqual({ jobId: '50', unavailable: 'no_log' });
  f.state.log = { code: 1, stdout: '', stderr: 'log not found: 50' };
  expect(await read()).toEqual({ jobId: '50', unavailable: 'no_log' });
  f.state.log = {
    code: 1,
    stdout: '',
    stderr: 'run 5 is still in progress; logs will be available',
  };
  expect(await read()).toEqual({ jobId: '50', unavailable: 'not_ready' });
  f.state.log = { code: 1, stdout: '', stderr: 'dial tcp: ' + secret };
  const failed = await f.get('check-log', query);
  expect(failed.status).toBeGreaterThanOrEqual(400);
  expect(await failed.text()).not.toContain(secret);
  f.state.log = { code: 0, stdout: logLine('##[error]late') };
  f.state.afterLog = () => {
    f.pr.headRefOid = 'b'.repeat(40);
  };
  expect((await f.get('check-log', query)).status).toBe(409);
});
it('reruns failed checks of its own PR once, even with uncommitted changes', async () => {
  const f = await fixture();
  writeFileSync(join(f.copy, 'a.txt'), 'dirty');
  f.pr.statusCheckRollup = [
    checkRun('unit-tests', 'FAILURE', actions(5, 50)),
    checkRun('e2e', 'FAILURE', actions(6, 60)),
    checkRun('build', '', actions(7, 70)),
    checkRun('docs', 'FAILURE', actions(7, 71)),
  ];
  const command = {
    ...target,
    operationId: 'rerun_1',
    expectedHeadSha: f.pr.headRefOid,
    runIds: ['5'],
  };
  const [first, again] = await Promise.all([f.rerun(command), f.rerun(command)]);
  expect(await first.json()).toEqual({ runs: [{ runId: '5', status: 'requested' }] });
  expect(await again.json()).toEqual({ runs: [{ runId: '5', status: 'requested' }] });
  f.state.rerun = { code: 'timeout', stdout: '' };
  const lost = { ...command, operationId: 'rerun_2', runIds: ['6'] };
  expect(await (await f.rerun(lost)).json()).toEqual({ runs: [{ runId: '6', status: 'unknown' }] });
  f.state.rerun = { code: 0, stdout: '' };
  expect(await (await f.rerun(lost)).json()).toEqual({ runs: [{ runId: '6', status: 'unknown' }] });
  f.state.rerun = { code: 1, stdout: '', stderr: 'failed to rerun: HTTP 403: ' + secret };
  const refused = await f.rerun({ ...command, operationId: 'rerun_3' });
  expect(await refused.json()).toEqual({ runs: [{ runId: '5', status: 'refused' }] });
  expect(f.state.reruns).toEqual(['5', '6', '5']);
  for (const change of [{ runIds: ['7'] }, { runIds: ['8'] }, { expectedHeadSha: 'b'.repeat(40) }])
    expect(
      (await f.rerun({ ...command, operationId: 'no_' + JSON.stringify(change).length, ...change }))
        .status,
    ).toBe(409);
  expect(f.state.reruns).toHaveLength(3);
});
it('lets a session without the PR read the log but refuses its rerun', async () => {
  const f = await fixture();
  f.pr.statusCheckRollup = [checkRun('unit-tests', 'FAILURE', actions(5, 50))];
  f.state.log = { code: 0, stdout: logLine('##[error]broken') };
  f.db.prepare('UPDATE pull_request_watches SET ended_at=? WHERE session_id=?').run(at, f.id);
  const expectedHeadSha = f.pr.headRefOid;
  expect((await f.get('check-log', { ...target, expectedHeadSha, jobId: '50' })).status).toBe(200);
  const refused = await f.rerun({
    ...target,
    operationId: 'other',
    expectedHeadSha,
    runIds: ['5'],
  });
  expect(await refused.json()).toMatchObject({
    error: { code: 'CAPABILITY_DENIED', reason: 'read_only' },
  });
  expect(f.state.reruns).toEqual([]);
});

it('gives the agent only the failed checks of its own open PR and stops on cancel', async () => {
  const f = await fixture();
  f.pr.statusCheckRollup = [
    checkRun('unit-tests', 'FAILURE', actions(5, 50)),
    checkRun('lint', 'SUCCESS', actions(5, 51)),
  ];
  const lines = Array.from({ length: 300 }, (_, i) => logLine('line ' + (i + 1)));
  lines[298] = logLine('##[error]broken /home/private/x ' + secret);
  f.state.log = { code: 0, stdout: lines.join('\n') + '\n' };
  const copy = { root: f.copy, worktree: f.copy, copyGeneration: 1, baseTree: '' };
  const session = { sessionId: f.id, projectId: 'default', archivedAt: null };
  let watched: { repo: string; number: number } | null = { repo, number: 21 };
  const details = new PullRequestDetails({
    db: f.db,
    gh: f.gh,
    now: () => at,
    session: () => session,
    files: { copyOf: () => copy },
    projects: async () => [{ projectId: 'default' }],
    project: async () => ({ bindingId: 'b', root: f.original, originRepository: repo }),
  } as unknown as ConstructorParameters<typeof PullRequestDetails>[0]);
  const read = ciLogReader({ watched: () => watched, details: () => details });
  const cancellation = { aborted: false, onCancel: () => () => {} };
  const authorize = vi.fn();
  const call = (request: object) => read(f.id, request, cancellation, authorize);
  expect(await call({})).toMatchObject({
    trust: 'untrusted_reference',
    failedChecks: [{ name: 'unit-tests', workflow: 'CI', jobId: '50' }],
  });
  const log = await call({ jobId: '50', tail: 3 });
  expect(log).toMatchObject({ truncated: true, errorLines: [299] });
  expect((log as { text: string }).text.split('\n')).toEqual([
    '298: line 298',
    expect.stringMatching(/^299: broken \[path\] (?!.*ghp_)/),
    '300: line 300',
  ]);
  expect(authorize).toHaveBeenCalledTimes(2);
  await expect(call({ jobId: '51' })).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect(f.state.logs).toEqual(['50']);
  f.state.afterLog = () => {
    cancellation.aborted = true;
    f.pr.headRefOid = 'b'.repeat(40);
  };
  await expect(call({ jobId: '50' })).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
  watched = null;
  cancellation.aborted = false;
  await expect(call({})).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
});
