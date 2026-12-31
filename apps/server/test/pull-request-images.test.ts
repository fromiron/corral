import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hasProofBriefHeading,
  PR_BLOCK_END,
  PR_BLOCK_START,
  type PrBlockInput,
  type ProofBriefView,
  PullRequestImagesBranch,
  type PullRequestImagesConfig,
} from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { type GhResult, type GhRunner, ghRunner } from '../src/pull-requests/gh.ts';
import { PullRequestImages } from '../src/pull-requests/images.ts';
import { type PullRequestDeps, PullRequestService } from '../src/pull-requests/service.ts';

const close: (() => void)[] = [];
afterEach(() => {
  for (const fn of close.splice(0).reverse()) fn();
});
const marker = '{"schemaVersion":1,"owner":"corral-proof-assets"}\n';
const sha = (s: string) => createHash('sha1').update(s).digest('hex');
const markerSha = sha('blob ' + Buffer.byteLength(marker) + '\0' + marker);
const tip = sha('tip'),
  tree = sha('tree');
function github() {
  const state = {
    push: true,
    empty: false,
    visibility: 'private',
    marked: true,
    exists: false,
    race: false,
  };
  const writes: { path: string; body: Record<string, unknown>; method: string }[] = [];
  const gh: GhRunner = async (args, input) => {
    const path = args[1]?.replace(/^repos\/acme\/(widgets|other)/, '');
    const ok = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v) });
    const err = (status: number) => ({ code: 1, stdout: '', stderr: 'gh: HTTP ' + status });
    if (input) {
      expect(args).toContain('--input');
      expect(args).toContain('-');
      const body = JSON.parse(input);
      writes.push({ path: path!, body, method: args[args.indexOf('--method') + 1]! });
      if (path === '/git/refs' && state.race) {
        state.exists = true;
        state.race = false;
        return err(422);
      }
      return ok({ sha: sha(input) });
    }
    if (!path)
      return ok({
        visibility: state.visibility,
        permissions: { push: state.push },
        default_branch: 'main',
        size: 0,
      });
    if (path === '/commits?per_page=1') return state.empty ? err(409) : ok([{ sha: tip }]);
    if (path?.startsWith('/git/ref/'))
      return state.exists ? ok({ object: { type: 'commit', sha: tip } }) : err(404);
    if (path === '/git/commits/' + tip) return ok({ tree: { sha: tree } });
    if (path === '/git/trees/' + tree)
      return ok({
        tree: [
          {
            path: '.corral-proof-assets',
            mode: '100644',
            type: 'blob',
            sha: state.marked ? markerSha : sha('foreign'),
          },
        ],
      });
    throw Error('unexpected ' + args.join(' '));
  };
  return { state, gh, writes };
}
function fixture(
  config: PullRequestImagesConfig = { mode: 'same_repo_branch', branch: 'assets' },
  wrap: (gh: GhRunner) => GhRunner = (gh) => gh,
) {
  const db = openDatabase(':memory:');
  close.push(() => db.close());
  const g = github();
  const images = new PullRequestImages({
    db,
    gh: wrap(g.gh),
    now: () => new Date(0).toISOString(),
    project: async () => ({ originRepository: 'acme/widgets' }),
  });
  images.save('default', config);
  return { ...g, images, db };
}
it('rejects invalid Git branch refs', () => {
  for (const value of [
    'HEAD',
    'a..b',
    'x/.bad',
    'x.lock/y',
    'x/y.lock',
    'a//b',
    'a/',
    '/a',
    'a@{b',
    'a\n',
    'a.',
    'a b',
  ])
    expect(PullRequestImagesBranch.safeParse(value).success, value).toBe(false);
});
it('cascades config after restart without changing tool records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-images-db'));
  close.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const initial = openDatabase(path);
  try {
    initial
      .prepare("INSERT INTO project_tool_revisions VALUES ('default',1,?)")
      .run(JSON.stringify({ checks: [] }));
  } finally {
    initial.close();
  }
  const reopened = openDatabase(path);
  close.push(() => reopened.close());
  const images = new PullRequestImages({
    db: reopened,
    gh: github().gh,
    now: () => '',
    project: async () => null,
  });
  expect(images.config('default')).toEqual({ mode: 'off' });
  const snapshot = () => reopened.prepare('SELECT * FROM project_tool_revisions').all();
  const before = snapshot();
  images.save('default', {
    mode: 'dedicated_repo',
    repository: 'git@github.com:acme/other.git',
    branch: 'proof',
  });
  expect(images.config('default')).toMatchObject({ repository: 'acme/other' });
  expect(snapshot()).toEqual(before);
  reopened.exec("DELETE FROM projects WHERE id='default'");
  expect(images.config('default')).toEqual({ mode: 'off' });
});
it.each(['same_repo_branch', 'dedicated_repo'] as const)(
  'refuses unsafe %s destinations before writes',
  async (mode) => {
    const f = fixture(
      mode === 'dedicated_repo'
        ? { mode, repository: 'acme/other', branch: 'assets' }
        : { mode, branch: 'assets' },
    );
    const expected = await f.images.inspectDestination('default', 'topic');
    const rejected = async (reason: string) => {
      expect(await f.images.inspectDestination('default', 'topic')).toMatchObject({
        errorReason: reason,
      });
      await expect(
        f.images.uploadPairs(
          'default',
          'topic',
          expected,
          sha('head'),
          new Map([['sample.png', Buffer.from('png')]]),
        ),
      ).rejects.toMatchObject({ reason });
    };
    f.state.exists = true;
    f.state.marked = false;
    await rejected('unmarked_conflict');
    f.state.exists = false;
    f.state.empty = true;
    await rejected('empty_repo');
    f.state.empty = false;
    f.state.push = false;
    await rejected('no_push_permission');
    f.state.push = true;
    for (const branch of ['main', 'topic']) {
      f.images.save('default', { mode: 'same_repo_branch', branch });
      await rejected('unmarked_conflict');
    }
    expect(f.writes).toEqual([]);
  },
);
it.each([false, true])(
  'creates an orphan and preserves a competing marked tip on retry (%s)',
  async (race) => {
    const f = fixture();
    f.state.race = race;
    const state = await f.images.inspectDestination('default', 'topic');
    const result = await f.images.uploadPairs(
      'default',
      'topic',
      state,
      sha('head'),
      new Map([['proof/a-b/x-base.png', Buffer.from('png')]]),
    );
    expect(result).toMatch(/^[a-f0-9]{40}$/);
    const commits = f.writes.filter((w) => w.path === '/git/commits');
    expect(commits.map((w) => w.body.parents)).toEqual(race ? [[], [tip]] : [[]]);
    expect(f.writes.find((w) => w.path === '/git/blobs')?.body).toEqual({
      content: Buffer.from('png').toString('base64'),
      encoding: 'base64',
    });
    expect(f.writes.find((w) => w.path === '/git/trees')?.body.tree).toContainEqual({
      path: '.corral-proof-assets',
      type: 'blob',
      mode: '100644',
      content: marker,
    });
    if (race) {
      expect(f.writes.filter((w) => w.path === '/git/trees').at(-1)?.body.base_tree).toBe(tree);
      expect(f.writes.at(-1)).toMatchObject({ method: 'PATCH', body: { force: false } });
    }
  },
);
async function sessionFixture(extra: (root: string) => Partial<PullRequestDeps> = () => ({})) {
  const root = mkdtempSync(join(tmpdir(), 'pr-image-service'));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-qm', 'init');
  const base = git('rev-parse', 'HEAD^{tree}');
  git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('switch', '-qc', 'topic');
  writeFileSync(join(root, 'a'), 'hello');
  git('add', '.');
  git('commit', '-qm', 'feature');
  const head = git('rev-parse', 'HEAD^{tree}'),
    commit = git('rev-parse', 'HEAD'),
    forked = git('rev-parse', 'main');
  const observed = (tree: string) =>
    ({
      kind: 'observed',
      tree,
      sourceKind: 'capture',
      sourceId: 'original',
      recordedAt: new Date(0).toISOString(),
    }) as const;
  const pair = {
    baseTree: base,
    headTree: head,
    scenarioId: 'login',
    scenarioRevision: 1,
    viewport: { label: 'phone', width: 390, height: 800 },
    theme: 'dark' as const,
    base: { captureId: 'base', width: 390, height: 800, provenance: observed(base) },
    head: { captureId: 'head', width: 390, height: 800, provenance: observed(head) },
    provenance: observed(head),
    pixelDiffRatio: 0.1,
  };
  const proof: ProofBriefView = {
    sessionId: 's',
    baseTree: base,
    headTree: head,
    latestVerdict: null,
    overallProvenance: observed(head),
    criteriaMatrix: {
      kind: 'criteria_matrix',
      rows: [],
      unlinkedChecks: [],
      latestVerdict: null,
      provenance: observed(head),
    },
    checksCompare: { kind: 'checks_compare', rows: [], provenance: observed(head) },
    visualCompare: { kind: 'visual_compare', pairs: [pair], provenance: observed(head) },
    extraBlocks: [],
  };
  const g = github();
  const state = { size: 3, reads: 0, createCode: 0 as GhResult['code'], already: false, body: '' };
  const gh: GhRunner = async (args, input) => {
    if (args[1] === 'list')
      return {
        code: 0,
        stdout: JSON.stringify(
          state.already
            ? [
                {
                  state: 'OPEN',
                  number: 9,
                  url: 'https://github.com/acme/widgets/pull/9',
                  baseRefName: 'main',
                  headRefName: 'topic',
                  headRefOid: commit,
                  headRepositoryOwner: { login: 'acme' },
                  headRepository: { name: 'widgets' },
                },
              ]
            : [],
        ),
      };
    if (args[1] === 'create') {
      state.body = readFileSync(args.at(-1)!, 'utf8');
      return { code: state.createCode, stdout: 'https://github.com/acme/widgets/pull/8' };
    }
    if (args.at(-1) === '.sha') return { code: 0, stdout: commit };
    if (args.at(-1)?.startsWith('.merge_base_commit'))
      return { code: 0, stdout: `${forked} ${base}` };
    return g.gh(args, input);
  };
  const start = () => {
    const db = openDatabase(join(root, 'db.sqlite'));
    close.push(() => db.close());
    const images = new PullRequestImages({
      db,
      gh,
      now: () => '',
      project: async () => ({ originRepository: 'acme/widgets' }),
    });
    const service = new PullRequestService({
      copyOf: () => ({ worktree: root, root, copyGeneration: 1 }),
      dataDir: root,
      gh,
      now: () => '2026-12-07T09:30:00.000Z',
      draft: async () => null,
      evidence: async () => ({ proof, decision: null }),
      blockInput: (): PrBlockInput => ({
        v: 1,
        asOf: new Date(0).toISOString(),
        testing: { state: 'ready', value: { tree: head, checks: [] } },
        proofBrief: {
          state: 'ready',
          value: {
            brief: { baseTree: base, headTree: head },
            comparison: { baseTree: base, headTree: head },
            criteria: {
              count: 0,
              reviewFindings: 0,
              counterFindings: 0,
              status: { kind: 'observed' },
            },
            checks: [],
            visual: { status: { kind: 'observed' }, scenarios: [], pairs: [] },
            captures: null,
          },
        },
        attempt: { state: 'missing', reason: 'no_group' },
        files: { state: 'missing', reason: 'not_recorded' },
        claims: { state: 'missing', reason: 'not_reported' },
        howItRan: { state: 'missing', reason: 'not_recorded' },
        summaryOrigin: null,
      }),
      images,
      projectOf: async () => 'default',
      imageSize: async () => state.size,
      image: async () => {
        state.reads++;
        return Buffer.alloc(state.size);
      },
      ...extra(root),
    });
    return { service, images, db };
  };
  const f = start();
  f.images.save('default', { mode: 'same_repo_branch', branch: 'assets' });
  const draft = () =>
    f.service.draft('s', { signal: new AbortController().signal, operationId: 'draft' });
  const d = await draft();
  const request = {
    head: d.head,
    base: d.base,
    repository: d.repository,
    mergeBase: d.mergeBase,
    title: d.title,
    body: d.body,
    ...(d.blockDigest ? { blockDigest: d.blockDigest } : {}),
    operationId: 'open',
    proofImages: {
      consentFingerprint: d.proofImages!.consentFingerprint!,
      pairCaptureIds: d.proofImages!.eligiblePairs.map(
        (p) => [p.baseCaptureId, p.headCaptureId] as [string, string],
      ),
    },
  };
  return { ...g, ...f, root, git, start, githubState: g.state, state, draft, proof, pair, request };
}
it('keeps redacted check labels and visible criteria when publishing consented images', async () => {
  const { checksCompare } = await import('../src/proof-brief/assemble.ts');
  const { proofBriefFact } = await import('../src/pull-requests/block-inputs.ts');
  const f = await sessionFixture();
  const token = `ghp_${'a'.repeat(36)}`;
  const name = `Local test /home/fixture/private/hidden ${token}`;
  f.proof.checksCompare = checksCompare(
    f.proof.baseTree,
    f.proof.headTree,
    [{ id: 'test', name }],
    [],
  );
  const row = {
    index: 1,
    text: 'Explicit',
    reviewFindings: [],
    counterFindings: [],
    linkedChecks: [],
  };
  f.proof.criteriaMatrix.rows = [row, { ...row, index: 2, text: 'Default', isDefault: true }];
  expect(await f.service.open('s', f.request)).toMatchObject({ ok: true });
  expect(f.state.body).toContain('Local test');
  expect(f.state.body).toContain('?raw=true');
  expect(f.state.body).not.toContain(token);
  expect(f.state.body).not.toContain('/home/fixture');
  expect(f.state.body).toContain('Criteria: 1,');
  expect(proofBriefFact(f.proof)).toMatchObject({ value: { criteria: { count: 1 } } });
});

it.each(['visibility', 'capture', 'ids', 'destination', 'disabled'] as const)(
  'requires renewed consent after %s drift',
  async (drift) => {
    const f = await sessionFixture();
    if (drift === 'visibility') f.githubState.visibility = 'public';
    if (drift === 'capture') f.pair.head.captureId = 'replacement';
    if (drift === 'destination')
      f.images.save('default', {
        mode: 'dedicated_repo',
        repository: 'acme/other',
        branch: 'assets',
      });
    if (drift === 'disabled') f.images.save('default', { mode: 'off' });
    if (drift === 'ids') f.request.proofImages.pairCaptureIds = [];
    expect(await f.service.open('s', f.request)).toMatchObject({
      code: 'REVISION_CONFLICT',
      reason: 'consent_changed',
    });
    expect(f.writes).toHaveLength(0);
  },
);
it('binds consent to the base: a consent given for main is not one for the parent branch', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'pr-image-parent'));
  close.push(() => rmSync(parent, { recursive: true, force: true }));
  const copy = join(parent, 'copy');
  const f = await sessionFixture((root) => ({
    copyOf: (id) => ({ worktree: id === 'p' ? copy : root, root, copyGeneration: 1 }),
    ancestorsOf: async (id) =>
      id === 's' ? [{ sessionId: 'p', title: 'Parent', decision: null }] : [],
  }));
  f.git('worktree', 'add', '-q', '-b', 'stack/parent', copy, 'main');
  f.git('update-ref', 'refs/remotes/origin/stack/parent', 'main');
  const signal = new AbortController().signal;
  const intoParent = await f.service.draft('s', {
    signal,
    operationId: 'parent',
    base: 'stack/parent',
  });
  expect(intoParent.proofImages?.consentFingerprint).toBeTruthy();
  expect(intoParent.proofImages?.consentFingerprint).not.toBe(
    f.request.proofImages.consentFingerprint,
  );
  expect(
    await f.service.open('s', { ...f.request, operationId: 'stale', base: 'stack/parent' }),
  ).toMatchObject({ code: 'REVISION_CONFLICT', reason: 'consent_changed' });
  expect(f.writes).toHaveLength(0);
  expect(
    await f.service.open('s', {
      ...f.request,
      operationId: 'fresh',
      base: 'stack/parent',
      proofImages: {
        consentFingerprint: intoParent.proofImages!.consentFingerprint!,
        pairCaptureIds: f.request.proofImages.pairCaptureIds,
      },
    }),
  ).toMatchObject({ ok: true });
  expect(f.writes.length).toBeGreaterThan(0);
});
it.each(['removed', '```md\n## Proof Brief\n```', '~~~\n## Proof Brief\n~~~'])(
  'preserves edited body %s',
  async (body) => {
    const f = await sessionFixture();
    expect(await f.service.open('s', { ...f.request, body })).toMatchObject({ ok: true });
    expect(f.state.body).toBe(body);
    expect(f.writes).toHaveLength(0);
  },
);
it('returns an already open PR of the same head before upload checks, and no PR of another head', async () => {
  const f = await sessionFixture();
  f.state.already = true;
  expect(
    await f.service.open('s', {
      ...f.request,
      operationId: 'other_head',
      head: { ...f.request.head, commit: sha('unrelated') },
    }),
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', reason: 'branch_moved' });
  expect(await f.service.open('s', f.request)).toMatchObject({ ok: true, pr: { number: 9 } });
  expect(f.writes).toHaveLength(0);
});
it('binds consent to the PR repository and head commit, not only to the trees', async () => {
  const f = await sessionFixture();
  f.git('remote', 'set-url', 'origin', 'git@github.com:acme/gadgets.git');
  expect(await f.service.open('s', f.request)).toMatchObject({
    code: 'REVISION_CONFLICT',
    reason: 'repository_changed',
  });
  expect(
    await f.service.open('s', { ...f.request, operationId: 'moved', repository: 'acme/gadgets' }),
  ).toMatchObject({ code: 'REVISION_CONFLICT', reason: 'consent_changed' });
  expect(f.writes).toHaveLength(0);
  f.git('remote', 'set-url', 'origin', 'git@github.com:acme/widgets.git');
  f.git('commit', '--amend', '-qm', 'same tree, new commit');
  const again = await f.draft();
  expect(again.proofImages?.eligiblePairs).toHaveLength(1);
  expect(again.proofImages?.consentFingerprint).not.toBe(f.request.proofImages.consentFingerprint);
});
it.each(['individual', 'total', 'body'])('enforces %s limit before publishing', async (limit) => {
  const f = await sessionFixture();
  if (limit === 'individual') f.state.size = 8 * 1024 ** 2 + 1;
  if (limit === 'total') {
    f.state.size = 8 * 1024 ** 2;
    for (const i of [1, 2])
      f.proof.visualCompare.pairs.push({
        ...f.pair,
        base: { ...f.pair.base, captureId: 'b' + i },
        head: { ...f.pair.head, captureId: 'h' + i },
      });
    const d = await f.draft();
    f.request.proofImages = {
      consentFingerprint: d.proofImages!.consentFingerprint!,
      pairCaptureIds: d.proofImages!.eligiblePairs.map((p) => [p.baseCaptureId, p.headCaptureId]),
    };
  }
  if (limit === 'body') f.request.body += '\n## Notes\n' + '한'.repeat(21800);
  expect(await f.service.open('s', f.request)).toMatchObject({
    code: 'SCHEMA_INVALID',
    reason: limit === 'body' ? 'body_too_large' : 'image_too_large',
  });
  expect(f.writes).toHaveLength(0);
  if (limit !== 'body') expect(f.state.reads).toBe(0);
});
it.each([1, 'timeout'] as const)(
  'retains uploaded links after PR create result %s across restart',
  async (code) => {
    const f = await sessionFixture();
    f.state.createCode = code;
    expect(await f.service.open('s', f.request)).toMatchObject({
      reason: code === 1 ? 'pr_create_failed_after_upload' : 'pr_outcome_unknown_after_upload',
    });
    const count = f.writes.length;
    expect(count).toBeGreaterThan(0);
    expect(f.state.body).toContain('| Base (');
    expect(f.state.body).toContain('?raw=true');
    expect(f.db.prepare('SELECT status FROM pull_request_upload_receipts').get()).toEqual({
      status: 'uploaded',
    });
    f.state.createCode = 0;
    expect(await f.start().service.open('s', f.request)).toMatchObject({ ok: true });
    expect(f.writes).toHaveLength(count);
  },
);
it('explains dirty trees, different bases and missing captures', async () => {
  const f = await sessionFixture();
  f.proof.visualCompare.pairs = [];
  expect((await f.draft()).proofImages?.unavailableReason).toBe('none_captured');
  f.proof.baseTree = sha('different');
  expect((await f.draft()).proofImages?.unavailableReason).toBe('base_differs');
  f.proof.headTree = sha('dirty');
  expect((await f.draft()).proofImages?.unavailableReason).toBe('uncommitted');
});

it('keeps a GitHub comment intact across UTF-8 stream chunks', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-gh-text-'));
  close.push(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(
    join(cwd, 'gh'),
    "#!/bin/sh\nprintf '\\360\\237'\n/bin/sleep 0.1\nprintf '\\246\\212'\n",
    { mode: 0o755 },
  );
  vi.stubEnv('PATH', cwd);
  try {
    expect(await ghRunner({ cwd })(['api', 'graphql'])).toMatchObject({ code: 0, stdout: '🦊' });
  } finally {
    vi.unstubAllEnvs();
  }
});

it('delivers a large blob request through gh stdin', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'capture-gh'));
  close.push(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'gh'), '#!/bin/sh\n/usr/bin/wc -c\n', { mode: 0o755 });
  vi.stubEnv('PATH', cwd);
  try {
    const input = JSON.stringify({
      content: Buffer.alloc(1024 ** 2).toString('base64'),
      encoding: 'base64',
    });
    const result = await ghRunner({ cwd })(
      ['api', 'repos/acme/assets/git/blobs', '--method', 'POST', '--input', '-'],
      input,
    );
    expect(result.code).toBe(0);
    expect(Number(result.stdout)).toBe(Buffer.byteLength(input));
  } finally {
    vi.unstubAllEnvs();
  }
});
it('serializes duplicate submissions and uses one published commit', async () => {
  const f = await sessionFixture();
  const results = await Promise.all([
    f.service.open('s', f.request),
    f.service.open('s', f.request),
  ]);
  expect(results[0]).toMatchObject({ ok: true });
  expect(results[1]).toEqual(results[0]);
  expect(f.writes.filter((w) => w.path === '/git/commits')).toHaveLength(1);
});
it('preserves fenced headings around the rewritten section', async () => {
  const f = await sessionFixture();
  const before = '~~~md\n## Proof Brief\nmanual example\n~~~\n';
  const after = '## Notes\nKeep me.';
  const body =
    before +
    PR_BLOCK_START +
    '\n## Proof Brief\nold content\n```\n## Fake section\n```\n' +
    PR_BLOCK_END +
    '\n' +
    after;
  expect(await f.service.open('s', { ...f.request, body })).toMatchObject({ ok: true });
  expect(f.state.body.startsWith(before + PR_BLOCK_START + '\n## Proof Brief\n')).toBe(true);
  expect(f.state.body.endsWith('\n' + PR_BLOCK_END + '\n' + after)).toBe(true);
  expect(f.state.body).toContain('| Base (');
  expect(f.state.body).not.toContain('Fake section');
});

it.each([
  [
    'public',
    {
      code: 0,
      stdout: JSON.stringify({ default_branch: 'main', visibility: 'public', permissions: null }),
    },
  ],
  ['private', { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }],
] as const)('identifies a signed-out account inspecting a %s repository', async (_, response) => {
  const f = fixture(undefined, () => async (args) => {
    if (args[0] === 'api') return response;
    expect(args).toEqual(['auth', 'status', '--hostname', 'github.com']);
    return { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts.' };
  });
  expect(await f.images.inspectDestination('default')).toMatchObject({
    errorReason: 'gh_signed_out',
  });
});

it.each(['published', 'different', 'unreadable'] as const)(
  'reconciles a lost PATCH response when the tip is %s',
  async (outcome) => {
    let submitted: string | undefined;
    let readsAfterPatch = 0;
    const f = fixture(
      { mode: 'same_repo_branch', branch: 'proof/assets' },
      (gh) => async (args, input) => {
        if (args.includes('PATCH')) {
          submitted = JSON.parse(input!).sha;
          return { code: 'timeout', stdout: '' };
        }
        if (submitted) {
          readsAfterPatch++;
          expect(args).toEqual([
            'api',
            'repos/acme/widgets/git/ref/heads/proof%2Fassets',
            '--hostname',
            'github.com',
          ]);
          if (outcome === 'unreadable') return { code: 1, stdout: '', stderr: 'connection lost' };
          return {
            code: 0,
            stdout: JSON.stringify({
              object: { type: 'commit', sha: outcome === 'published' ? submitted : tip },
            }),
          };
        }
        return gh(args, input);
      },
    );
    f.state.exists = true;
    const expected = await f.images.inspectDestination('default', 'topic');
    const upload = f.images.uploadPairs(
      'default',
      'topic',
      expected,
      sha('head'),
      new Map([['a.png', Buffer.from('png')]]),
    );
    if (outcome === 'published') expect(await upload).toBe(submitted);
    else
      await expect(upload).rejects.toMatchObject({
        code: 'REQUEST_OUTCOME_UNKNOWN',
        reason: 'upload_outcome_unknown',
      });
    expect(readsAfterPatch).toBe(1);
  },
);

it.each([
  ['blobs', 'gh: Requires authentication (HTTP 401)', 'gh_signed_out'],
  ['blobs', 'connection lost', 'upload_failed'],
  ['blobs', 'gh: Git Repository is empty. (HTTP 409)', 'empty_repo'],
  ['commits', 'gh: Write access to repository not granted. (HTTP 403)', 'no_push_permission'],
  ['trees', 'gh: validation failed (HTTP 422)', 'upload_failed'],
  ['commits', 'connection lost', 'upload_failed'],
])('reports a failed %s write (%s) before updating the ref', async (resource, stderr, reason) => {
  const f = fixture(
    undefined,
    (gh) => (args, input) =>
      args[1]?.endsWith('/git/' + resource) && input
        ? Promise.resolve({ code: 1, stdout: '', stderr })
        : gh(args, input),
  );
  const expected = await f.images.inspectDestination('default', 'topic');
  await expect(
    f.images.uploadPairs(
      'default',
      'topic',
      expected,
      sha('head'),
      new Map([['a.png', Buffer.from('png')]]),
    ),
  ).rejects.toMatchObject({ reason });
  expect(f.writes.some((w) => w.path.startsWith('/git/refs'))).toBe(false);
});

it.each(['uncommitted', 'base_differs'] as const)(
  'explains %s when opening with previously eligible captures',
  async (reason) => {
    const f = await sessionFixture();
    if (reason === 'uncommitted') f.proof.headTree = sha('dirty');
    if (reason === 'base_differs') f.proof.baseTree = sha('different');
    expect(await f.service.open('s', f.request)).toMatchObject({ ok: false, reason });
    expect(f.writes).toHaveLength(0);
  },
);

it('rejects an oversize input even when rewriting the Proof Brief would shrink it', async () => {
  const f = await sessionFixture();
  f.request.body = PR_BLOCK_START + '\n## Proof Brief\n' + '한'.repeat(21846) + '\n' + PR_BLOCK_END;
  expect(await f.service.open('s', f.request)).toMatchObject({
    ok: false,
    code: 'SCHEMA_INVALID',
    reason: 'body_too_large',
  });
  expect(f.state.reads).toBe(0);
  expect(f.writes).toHaveLength(0);
});

it('recognizes the editable Proof Brief heading outside fences in bounded time', () => {
  const body =
    '~~~md\n## Proof Brief\n~~~\n## Example' + ' '.repeat(60000) + 'notes\n  ## Proof Brief\t###';
  const start = performance.now();
  const present = hasProofBriefHeading(body);
  expect(performance.now() - start).toBeLessThan(50);
  expect(present).toBe(true);
  expect(hasProofBriefHeading('~~~md\n## Proof Brief\n~~~\n## Proof Brief###')).toBe(false);
});

it('does not offer an incomplete previous state as an observed pair for PR upload', async () => {
  const f = await sessionFixture();
  f.proof.visualCompare.pairs = [
    { ...f.pair, previousStateUnavailable: true, pixelDiffRatio: undefined },
  ];
  const draft = await f.draft();
  expect(draft.proofImages?.eligiblePairs).toEqual([]);
});

it('keeps the capture but removes proposed screen details from public history and sharing', async () => {
  const { publicProof, shareableVisuals } = await import('@corral/core');
  const { PublicProofBriefView } = await import('@corral/contracts');
  const { proof } = await sessionFixture();
  const before = publicProof(proof);
  const pair = proof.visualCompare.pairs[0];
  if (!pair) throw new Error('Expected a captured pair');
  pair.route = '/search';
  expect(shareableVisuals(proof.visualCompare).pairs[0]).not.toHaveProperty('route');
  expect(
    PublicProofBriefView.safeParse({ ...before, visualCompare: proof.visualCompare }).success,
  ).toBe(false);
  pair.screen = {
    route: '/search',
    actions: [{ kind: 'fill', role: 'searchbox', name: 'Search', value: 'private example' }],
    focus: 'Results',
    reason: 'New layout',
    files: ['src/Search.tsx'],
  };
  expect(publicProof(proof)).toEqual(before);
  expect(shareableVisuals(proof.visualCompare).pairs[0]).not.toHaveProperty('screen');
  expect(pair.screen).toBeDefined();
  expect(
    PublicProofBriefView.safeParse({ ...before, visualCompare: proof.visualCompare }).success,
  ).toBe(false);
  proof.overallProvenance = { kind: 'unavailable', reason: 'auth_failed' };
  proof.visualCompare.provenance = pair.provenance;
  proof.visualCompare.pairs.push({ ...pair, private: true, scenarioId: 'private_account' });
  expect(publicProof(proof).overallProvenance).toEqual(before.visualCompare.provenance);
});

it('keeps signed-in captures out of public history, PR text, image consent and uploads, including stale consent', async () => {
  const { publicProof } = await import('@corral/core');
  const { PublicProofBriefView } = await import('@corral/contracts');
  const { proofBriefFact } = await import('../src/pull-requests/block-inputs.ts');
  const { proofSection } = await import('../src/pull-requests/evidence.ts');
  const f = await sessionFixture();
  const privatePair = { ...f.pair, private: true as const, scenarioId: 'private_account' };
  f.proof.visualCompare.pairs = [privatePair];
  f.proof.visualCompare.scenarioStatuses = [
    {
      scenarioId: privatePair.scenarioId,
      scenarioRevision: 1,
      private: true,
      provenance: privatePair.provenance,
    },
  ];
  f.proof.authProfiles = [
    {
      profileId: 'auth_private',
      scenarioId: privatePair.scenarioId,
      scenarioRevision: 1,
      origin: 'http://localhost:4100',
      expiresAt: '2026-12-13T20:00:00.000Z',
    },
  ];
  const published = publicProof(f.proof);
  expect(published.visualCompare).toMatchObject({
    pairs: [],
    provenance: { kind: 'unavailable', reason: 'not_run' },
  });
  expect(published).not.toHaveProperty('authProfiles');
  expect(published.overallProvenance).toEqual({ kind: 'unavailable', reason: 'not_run' });
  expect(PublicProofBriefView.safeParse(f.proof).success).toBe(false);
  expect(
    PublicProofBriefView.safeParse({ ...published, visualCompare: f.proof.visualCompare }).success,
  ).toBe(false);
  const evidence = proofBriefFact(f.proof);
  expect(evidence).toMatchObject({
    state: 'ready',
    value: {
      visual: { pairs: [], scenarios: [], status: { kind: 'unavailable', reason: 'not_run' } },
    },
  });
  expect(
    proofSection(f.proof, { base: 'main', baseTree: f.proof.baseTree, headTree: f.proof.headTree }),
  ).not.toContain('private_account');
  const draft = await f.draft();
  expect(draft.proofImages).toMatchObject({
    eligiblePairs: [],
    consentFingerprint: null,
    stalePairCount: 0,
    unavailableReason: 'none_captured',
  });
  expect(await f.service.open('s', f.request)).toMatchObject({
    code: 'REVISION_CONFLICT',
    reason: 'consent_changed',
  });
  expect(f.writes).toHaveLength(0);
  expect(f.state.reads).toBe(0);
  f.proof.visualCompare.pairs.push({
    ...f.pair,
    base: { ...f.pair.base, captureId: 'new_base' },
    head: { ...f.pair.head, captureId: 'new_head' },
  });
  expect((await f.draft()).proofImages?.eligiblePairs).toMatchObject([{ scenarioId: 'login' }]);
  expect(publicProof(f.proof).visualCompare.pairs).toHaveLength(1);
});
