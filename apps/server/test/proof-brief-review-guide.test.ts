import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { emptyProjection, publicProof } from '@corral/core';
import { type Db, openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate, runSnapshot, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { gitText } from '../src/files/git.ts';
import { startCorralServer } from '../src/index.ts';
import { ReviewGuideService } from '../src/proof-brief/review-guide.ts';

type CallModel = NonNullable<Parameters<typeof startCorralServer>[0]['reviewGuideModel']>;
const token = 'review-guide-test-token-0123456789abcdef';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(reviewGuideModel: CallModel, initialEnv?: string, initialFile = '.env') {
  const root = await mkdtemp(join(tmpdir(), 'corral-review-guide-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const original = join(root, 'original');
  const worktreeRoot = join(root, 'copies');
  const workspace = join(root, 'workspace');
  await gitText(root, ['init', '-q', '-b', 'main', original]);
  await writeFile(join(original, 'removed.txt'), 'removed\n');
  await gitText(original, ['add', '.']);
  if (initialEnv !== undefined) {
    await writeFile(join(original, initialFile), initialEnv);
    await gitText(original, ['add', '-f', '--', initialFile]);
  }
  await gitText(original, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=t@example.org',
    'commit',
    '-qm',
    'base',
  ]);

  async function connect() {
    const server = await startCorralServer({
      workspace,
      worktreeRoot,
      bootstrapToken: token,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      reviewGuideModel,
    });
    cleanups.push(() => server.close());
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(login.status).toBe(204);
    const call: typeof fetch = (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('origin', server.url);
      headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
      return fetch(input, { ...init, headers });
    };
    const options = { baseUrl: server.url, fetch: call };
    return {
      server,
      call,
      repository: new RestCorralRepository(options),
      workspaces: new WorkspacesApi(options),
    };
  }

  const { server, call, repository, workspaces } = await connect();
  await workspaces.bind('default', original);
  const made = await repository.createSession({ projectId: 'default', title: 'Route changes' });
  if (!made.ok) throw new Error(made.message);
  const { sessionId } = made.session;
  const view = await workspaces.createWorktree(sessionId);
  const copy = join(worktreeRoot, (await readdir(worktreeRoot))[0] ?? '', sessionId);
  const baseTree = await gitText(copy, ['rev-parse', 'HEAD^{tree}']);
  const baseRef = `refs/corral/${sessionId}/base`;
  const dbPath = join(workspace, '.corral-state', 'corral.db');
  const withDb = <T>(read: (db: Db) => T): T => {
    const db = openDatabase(dbPath);
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  const retarget = async (tree: string) => {
    await gitText(copy, ['update-ref', baseRef, tree]);
    withDb((db) =>
      db
        .prepare('UPDATE session_worktrees SET base_tree=? WHERE session_id=?')
        .run(tree, sessionId),
    );
  };
  const stored = () =>
    withDb(
      (db) =>
        db
          .prepare<[string], { guide_json: string }>(
            'SELECT guide_json FROM proof_review_guides WHERE session_id=?',
          )
          .get(sessionId)?.guide_json,
    );
  const addChanges = async () => {
    await writeFile(join(copy, 'route.ts'), 'first\nsecond\n');
    await writeFile(join(copy, 'notes with spaces.txt'), 'details\n');
    await writeFile(join(copy, 'wire.bin'), Buffer.from([0, 255, 1]));
    await symlink('route.ts', join(copy, 'shortcut'));
    await unlink(join(copy, 'removed.txt'));
  };
  const restart = async () => {
    await server.close();
    cleanups.splice(cleanups.length - 1, 1);
    return (await connect()).workspaces;
  };
  return {
    workspaces,
    getBrief: (query: string) =>
      call(`${server.url}/api/v1/sessions/${sessionId}/proof-brief?${query}`),
    repository,
    sessionId,
    baseTree,
    baseRef,
    dbPath,
    withDb,
    stored,
    worktree: view,
    headSha: view.baseCommit,
    copy,
    retarget,
    addChanges,
    restart,
  };
}

const stop = {
  title: 'Read the route',
  rationale: 'Follow the request through the handler.',
  filePath: 'route.ts',
  startLine: 1,
  endLine: 2,
};
const answer = (title = stop.title) => JSON.stringify({ stops: [{ ...stop, title }] });

it('shows a local before and after without setup, never retaining text after a revert', async () => {
  const model = vi.fn<CallModel>();
  const { sessionId, workspaces, copy } = await fixture(model, 'PRIVATE_KEY=synthetic-first\n');
  const read = () =>
    workspaces.proofBrief(sessionId, 'en', { readOnly: true, includeDetails: true });
  await writeFile(join(copy, 'removed.txt'), 'restored\n');
  await writeFile(join(copy, '.env'), 'PRIVATE_KEY=synthetic-second\n');
  await symlink('removed.txt', join(copy, 'shortcut'));
  await writeFile(join(copy, 'photo.png'), Buffer.from([255, 0, 1]));
  const first = await read();
  expect(first.details?.presentation?.excerpts).toEqual([
    {
      path: 'removed.txt',
      before: [{ line: 1, text: 'removed' }],
      after: [{ line: 1, text: 'restored' }],
      partial: false,
    },
  ]);
  expect(JSON.stringify(first)).not.toContain('synthetic-');
  expect(JSON.stringify(publicProof(first))).not.toContain('restored');
  const next = await read();
  expect(next.details?.presentation).toEqual(first.details?.presentation);
  await writeFile(join(copy, 'removed.txt'), 'removed\n');
  const reverted = await read();
  expect(reverted.headTree).not.toBe(first.headTree);
  expect(reverted.details?.presentation?.excerpts).toEqual([]);
  expect(model).not.toHaveBeenCalled();
});

it('shows the changed behavior before imports and keeps the exact line on each side', async () => {
  const imports = "import { read } from 'reader';\n";
  const changed = "import { read } from 'cache';\n";
  const body = '\nexport function timeout() {\n  return 500;\n}\n';
  const { sessionId, workspaces, copy } = await fixture(vi.fn(), imports + body, 'timeout.ts');
  const read = async () =>
    (await workspaces.proofBrief(sessionId, 'ko', { readOnly: true, includeDetails: true })).details
      ?.presentation?.excerpts;
  await writeFile(join(copy, 'timeout.ts'), changed + body.replace('500', '1500'));
  await writeFile(
    join(copy, 'cache.ts'),
    "import {\n  fetchValue,\n} from './source';\nconst db = import('./driver');\n\nexport function read() {\n  return fetchValue(db);\n}\n",
  );
  expect(await read()).toMatchObject([
    {
      path: 'timeout.ts',
      before: [{ line: 4, text: '  return 500;' }],
      after: [{ line: 4, text: '  return 1500;' }],
      partial: true,
    },
    {
      path: 'cache.ts',
      before: [],
      after: [
        { line: 6, text: 'export function read() {' },
        { line: 7, text: '  return fetchValue(db);' },
        { line: 8, text: '}' },
      ],
      partial: true,
    },
  ]);
  await writeFile(join(copy, 'timeout.ts'), changed + body);
  expect((await read())?.[0]).toEqual({
    path: 'timeout.ts',
    before: [{ line: 1, text: imports.trim() }],
    after: [{ line: 1, text: changed.trim() }],
    partial: false,
  });
});

it('shows the difference in a long line whose shared start exceeds the excerpt budget', async () => {
  const line = (price: string) => `notice = "${'가'.repeat(300)} ${price}원 할인"\n`;
  const { sessionId, workspaces, copy } = await fixture(vi.fn(), line('3,000'), 'order.py');
  await writeFile(join(copy, 'order.py'), line('5,000'));
  const result = await workspaces.proofBrief(sessionId, 'ko', {
    readOnly: true,
    includeDetails: true,
  });
  const excerpt = result.details?.presentation?.excerpts.find(({ path }) => path === 'order.py');
  expect(excerpt).toMatchObject({
    before: [{ line: 1, text: expect.stringMatching(/^…가+ 3,000원 할인"$/) }],
    after: [{ line: 1, text: expect.stringMatching(/^…가+ 5,000원 할인"$/) }],
    partial: true,
  });
  expect(excerpt?.after[0]?.text.length).toBeLessThanOrEqual(242);
});

it('prefers a behavior change over a comment-only file, whitespace and a one-line comment', async () => {
  const original = '// old delay\nconst enabled = true;\nif (enabled) {\n  delay(500);\n}\n';
  const { sessionId, workspaces, copy } = await fixture(vi.fn(), original, 'timeout.ts');
  await writeFile(join(copy, 'removed.txt'), '  removed  \n');
  await writeFile(join(copy, 'a.ts'), '// new helper\n');
  await writeFile(
    join(copy, 'timeout.ts'),
    original
      .replace('old', 'new')
      .replace('  delay(500);', '  const timeout = 1500;\n  delay(timeout);'),
  );
  const result = await workspaces.proofBrief(sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(result.details?.presentation?.excerpts[0]).toMatchObject({
    path: 'timeout.ts',
    before: [{ line: 4, text: '  delay(500);' }],
    after: [
      { line: 4, text: '  const timeout = 1500;' },
      { line: 5, text: '  delay(timeout);' },
    ],
  });
});

it('keeps the order query ahead of workflow and build files even with a full excerpt budget', async () => {
  const { sessionId, workspaces, copy } = await fixture(
    vi.fn(),
    'export default {};\n',
    'build.config.ts',
  );
  await mkdir(join(copy, '.github/workflows'), { recursive: true });
  await writeFile(join(copy, '.github/workflows/ci.yml'), 'name: test\n');
  await writeFile(join(copy, 'build.config.ts'), 'export default { debug: false };\n');
  await writeFile(join(copy, 'package.json'), '{"private":true}\n');
  await writeFile(join(copy, 'tsconfig.json'), '{"strict":true}\n');
  await writeFile(join(copy, 'orders.ts'), 'export const list = () => query("orders");\n');
  const result = await workspaces.proofBrief(sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  const paths = result.details?.presentation?.excerpts.map(({ path }) => path);
  expect(paths?.[0]).toBe('orders.ts');
  expect(paths).toContain('build.config.ts');
});

it('keeps the correct sides for multibyte paths and omits unreadable or oversized source text', async () => {
  const name = '가격 계산.ts';
  const tail = 'x'.repeat(1024 * 1024 - 100) + '\n';
  const { sessionId, workspaces, copy } = await fixture(vi.fn(), '할인 전\n' + tail, name);
  await writeFile(join(copy, name), '할인 후\n' + tail);
  await unlink(join(copy, 'removed.txt'));
  await writeFile(join(copy, 'new file.ts'), '신규 항목\n');
  await writeFile(join(copy, 'invalid.ts'), Buffer.from([0xff, 0xfe, 0x0a]));
  const read = async () =>
    (await workspaces.proofBrief(sessionId, 'ko', { readOnly: true, includeDetails: true })).details
      ?.presentation?.excerpts;
  expect(await read()).toMatchObject([
    { path: name, before: [{ text: '할인 전' }], after: [{ text: '할인 후' }] },
    { path: 'new file.ts', before: [], after: [{ text: '신규 항목' }] },
    { path: 'removed.txt', before: [{ text: 'removed' }], after: [] },
  ]);
  await writeFile(join(copy, name), '비고'.repeat(40) + '\n' + tail);
  expect((await read())?.map((row) => row.path)).not.toContain(name);
});

it('projects dirty files without changing Git objects, public export history or the read pin', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { sessionId, copy, worktree, addChanges, workspaces, withDb } = await fixture(model);
  const runId = 'run_first';
  withDb((db) =>
    new SqliteRunStore(db).insertRun({
      sessionId,
      runId,
      projection: emptyProjection(runId),
      snapshot: runSnapshot({
        criteriaVersionId: 'criteria_first',
        input: { brief: 'Private request', criteria: ['Private criterion'] },
        startedAt: new FakeClock().nowIso(),
      }),
    }),
  );
  const history = () =>
    withDb((db) =>
      db
        .prepare('SELECT proof_json FROM run_public_proofs WHERE run_id=? ORDER BY id')
        .pluck()
        .all(runId),
    );
  const exists = (tree: string) =>
    gitText(copy, ['cat-file', '-e', tree]).then(
      () => true,
      () => false,
    );
  const staged = await gitText(copy, ['ls-files', '--stage']);
  await addChanges();
  const index = await gitText(copy, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  const gitState = () =>
    Promise.all([
      readFile(index),
      gitText(copy, ['for-each-ref']),
      gitText(copy, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']),
    ]);
  const before = await gitState();
  const passive = await workspaces.proofBrief(sessionId, 'ko', { readOnly: true });
  expect(passive).toMatchObject({
    criteriaRef: { runId, versionId: 'criteria_first' },
    guideContext: { totalFiles: 5, readTree: null },
    reviewGuide: null,
  });
  expect(passive).not.toHaveProperty('details');
  const detailed = await workspaces.proofBrief(sessionId, 'ko', {
    readOnly: true,
    includeDetails: true,
  });
  expect(detailed).toMatchObject({
    ...passive,
    details: {
      workingHead: worktree.baseCommit,
      reports: [],
      scenarios: [],
      files: [
        { path: 'notes with spaces.txt', status: 'added', additions: 1 },
        { path: 'removed.txt', status: 'deleted', deletions: 1, afterBlob: null },
        {
          path: 'route.ts',
          status: 'added',
          additions: 2,
          beforeBlob: null,
          afterBlob: await gitText(copy, ['hash-object', '--no-filters', 'route.ts']),
        },
        { path: 'shortcut', status: 'added' },
        { path: 'wire.bin', binary: true, additions: null, deletions: null },
      ],
    },
  });
  expect(publicProof(detailed)).toEqual(publicProof(passive));
  expect(await gitState()).toEqual(before);
  expect.soft(history()).toEqual([]);
  expect.soft(await exists(passive.headTree)).toBe(false);
  expect(await gitText(copy, ['ls-files', '--stage'])).toBe(staged);
  expect(model).not.toHaveBeenCalled();
  const recorded = await workspaces.proofBrief(sessionId, 'ko');
  expect(recorded).toEqual(passive);
  await workspaces.proofBrief(sessionId);
  expect(history()).toEqual([JSON.stringify(publicProof(recorded))]);
  expect(await exists(recorded.headTree)).toBe(true);
  await writeFile(join(copy, 'route.ts'), 'other\nsecond\n');
  const changed = await workspaces.proofBrief(sessionId, undefined, { readOnly: true });
  expect(changed.headTree).not.toBe(recorded.headTree);
  expect.soft(history()).toEqual([JSON.stringify(publicProof(recorded))]);
  expect.soft(await exists(changed.headTree)).toBe(false);
  await workspaces.markReviewed(sessionId, {
    baseTree: changed.baseTree,
    headTree: changed.headTree,
    copyGeneration: worktree.copyGeneration,
    readTree: null,
  });
  expect(await exists(changed.headTree)).toBe(true);
  expect(
    (await workspaces.proofBrief(sessionId, 'en', { readOnly: true })).guideContext?.readTree,
  ).toBe(changed.headTree);
  expect(model).not.toHaveBeenCalled();
});

it('accepts file metadata only with an explicit, unambiguous read-only query', async () => {
  const { getBrief } = await fixture(async () => answer());
  for (const query of [
    'includeDetails=true',
    'readOnly=false&includeDetails=true',
    'readOnly=true&includeDetails=false',
    'readOnly=true&includeDetails=true&includeDetails=true',
    'readOnly=true&readOnly=true&includeDetails=true',
  ]) {
    const response = await getBrief(query);
    expect(response.status, query).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'SCHEMA_INVALID' } });
  }
  const response = await getBrief('readOnly=true&includeDetails=true');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ details: { files: [] } });
});

it('omits unavailable file metadata but still reports a failed brief projection', async () => {
  const { workspaces, sessionId, withDb } = await fixture(async () => answer());
  const setBase = (tree: string) =>
    withDb((db) =>
      db
        .prepare('UPDATE session_worktrees SET base_tree=? WHERE session_id=?')
        .run(tree, sessionId),
    );
  const read = () =>
    workspaces.proofBrief(sessionId, 'en', { readOnly: true, includeDetails: true });
  const missing = 'a'.repeat(40);
  setBase(missing);
  const partial = await read();
  expect(partial.baseTree).toBe(missing);
  expect(partial.details).not.toHaveProperty('files');
  expect(partial.details?.workingHead).toMatch(/^[a-f0-9]{40,64}$/);
  setBase('invalid');
  await expect(read()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
});

it('compares the pinned PR Head even when the local review copy has drifted', async () => {
  const {
    workspaces,
    sessionId,
    headSha: baseSha,
    copy,
    withDb,
  } = await fixture(async () => answer());
  await writeFile(join(copy, 'route.ts'), 'pinned\n');
  await gitText(copy, ['add', 'route.ts']);
  await gitText(copy, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=t@example.org',
    'commit',
    '-qm',
    'head',
  ]);
  const headSha = await gitText(copy, ['rev-parse', 'HEAD']);
  const headTree = await gitText(copy, ['rev-parse', 'HEAD^{tree}']);
  withDb((db) => {
    db.prepare(
      'UPDATE session_worktrees SET base_commit=?,comparison_base_commit=?,pinned_head_tree=? WHERE session_id=?',
    ).run(headSha, baseSha, headTree, sessionId);
    db.prepare('UPDATE work_sessions SET review_pr_origin_json=? WHERE id=?').run(
      JSON.stringify({
        repository: 'acme/widgets',
        number: 12,
        headRefName: 'topic',
        headSha,
        baseRefName: 'main',
        baseSha,
        mergeBase: baseSha,
        observedAt: new FakeClock().nowIso(),
      }),
      sessionId,
    );
  });
  await writeFile(join(copy, 'route.ts'), 'local\nedit\n');
  await writeFile(join(copy, 'local.txt'), 'untracked\n');
  const brief = await workspaces.proofBrief(sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(brief).toMatchObject({
    headTree,
    overallProvenance: { kind: 'stale', sourceKind: 'pr_review' },
    details: {
      files: [
        {
          path: 'route.ts',
          additions: 1,
          afterBlob: await gitText(copy, ['rev-parse', 'HEAD:route.ts']),
        },
      ],
    },
  });
  expect(brief.reviewComparison?.workingTree).not.toBe(headTree);
  expect(brief.details?.scenarios).toEqual([]);
  expect(brief.details).not.toHaveProperty('captureCandidateAvailable');
  await expect(workspaces.proofCaptureOptions(sessionId)).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
});

it('keeps reads free of generation and computes coverage only from verified Head anchors', async () => {
  const invalid = [
    { filePath: 'missing.txt' },
    { filePath: '../route.ts' },
    { filePath: '/route.ts' },
    { filePath: 'shortcut' },
    { filePath: 'wire.bin' },
    { filePath: 'removed.txt' },
    { filePath: 'route.ts', startLine: 3, endLine: 3 },
    { filePath: 'route.ts', startLine: 2, endLine: 1 },
    { filePath: 'route.ts', startLine: 0, endLine: 1 },
  ];
  const model = vi.fn(async () =>
    JSON.stringify({
      coverage: { totalFiles: 1, coveredFiles: 1, uncoveredFiles: [] },
      provenance: { kind: 'observed' },
      reviewPoints: ['Check the response.', 'Check that ".[path]" resolves.'],
      stops: [
        { ...stop, linkedCriteriaIds: ['c99'] },
        { ...stop, rationale: 'Fix the import from ".[path]".' },
        ...invalid.map((anchor) => ({ ...stop, ...anchor, title: 'Unverified' })),
      ],
      diagram: {
        kind: 'diagram_diff',
        title: 'Route to notes',
        provenance: { kind: 'observed' },
        nodes: [{ nodeId: 'notes', label: 'Notes', change: 'added' }],
        edges: [],
        fileBindings: [
          { nodeId: 'notes', path: 'notes with spaces.txt', line: 1 },
          ...invalid.slice(0, 7).map((anchor) => ({
            nodeId: 'notes',
            path: anchor.filePath,
            line: anchor.endLine ?? 1,
          })),
          { nodeId: 'hallucinated', path: 'route.ts', line: 1 },
        ],
      },
    }),
  );
  const { workspaces, sessionId, addChanges, restart } = await fixture(model);
  await expect(workspaces.generateReviewGuide(sessionId)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  await addChanges();
  expect((await workspaces.proofBrief(sessionId)).reviewGuide).toBeNull();
  expect(model).not.toHaveBeenCalled();
  const guide = await workspaces.generateReviewGuide(sessionId);
  expect(guide).toMatchObject({
    status: 'current',
    provenance: { kind: 'agent_summary' },
    reviewPoints: ['Check the response.'],
    stops: [stop],
    diagram: {
      provenance: { kind: 'agent_summary' },
      fileBindings: [{ nodeId: 'node_1', path: 'notes with spaces.txt', line: 1 }],
    },
    coverage: {
      totalFiles: 5,
      coveredFiles: 2,
      uncoveredFiles: ['removed.txt', 'shortcut', 'wire.bin'],
    },
  });
  expect(guide.stops).toHaveLength(1);
  expect(guide.stops[0]?.linkedCriteriaIds ?? []).toEqual([]);
  expect(guide.diagram?.fileBindings).toHaveLength(1);
  const reloaded = await restart();
  const brief = await reloaded.proofBrief(sessionId);
  expect(brief.reviewGuide).toEqual(guide);
  expect(publicProof(brief)).not.toHaveProperty('reviewGuide');
  const attributed = {
    ...brief,
    criteriaSource: {
      sessionId: 'meeting_private',
      title: 'Private meeting title',
      deleted: false,
      items: [{ itemId: 'original_issue', original: 'Earlier private scope' }],
    },
  };
  expect(publicProof(attributed)).toEqual(publicProof(brief));
  expect(await reloaded.generateReviewGuide(sessionId)).toEqual(guide);
  expect(model).toHaveBeenCalledOnce();
});

it('masks quoted credentials in provider input and SQLite and replaces model node IDs throughout', async () => {
  const credentials = {
    password: 'synthetic passphrase blue',
    secret: 'synthetic "quoted" should also disappear',
    token: 'synthetic token value green',
    apiKey: 'synthetic key value purple',
  };
  const firstNode = 'model_private_marker';
  const secondNode = 'other_private_marker';
  const model = vi.fn<CallModel>().mockResolvedValue(
    JSON.stringify({
      summary: JSON.stringify(credentials),
      highlights: [JSON.stringify(credentials)],
      reviewPoints: [JSON.stringify(credentials)],
      stops: [{ ...stop, rationale: `Check ${JSON.stringify(credentials)}` }],
      diagram: {
        kind: 'diagram_diff',
        title: 'Configuration',
        nodes: [
          { nodeId: firstNode, label: 'Configuration', change: 'changed' },
          { nodeId: secondNode, label: 'Handler', change: 'added' },
        ],
        edges: [{ from: firstNode, to: secondNode }],
        fileBindings: [{ nodeId: secondNode, path: 'route.ts', line: 2 }],
      },
    }),
  );
  const { workspaces, sessionId, copy, stored } = await fixture(model);
  await writeFile(join(copy, 'route.ts'), JSON.stringify(credentials, null, 2));
  const guide = await workspaces.generateReviewGuide(sessionId);
  const raw = stored();
  const prompt = JSON.parse(model.mock.calls[0]?.[0].content ?? '{}').patch;
  for (const field of [...Object.values(credentials), 'should also disappear']) {
    expect(prompt).not.toContain(field);
    expect(raw).not.toContain(field);
  }
  expect(prompt).toContain('credential redacted');
  expect(guide.summary).toContain('credential redacted');
  expect(guide.highlights?.[0]).toContain('credential redacted');
  expect(guide.reviewPoints?.[0]).toContain('credential redacted');
  expect(guide.stops[0]?.rationale).toContain('credential redacted');
  expect(raw).not.toContain(firstNode);
  expect(raw).not.toContain(secondNode);
  expect(guide.diagram).toMatchObject({
    nodes: [{ nodeId: 'node_1' }, { nodeId: 'node_2' }],
    edges: [{ from: 'node_1', to: 'node_2' }],
    fileBindings: [{ nodeId: 'node_2', path: 'route.ts', line: 2 }],
  });
});

it('masks all lines of a quoted env secret in the provider prompt and persisted guide', async () => {
  const secretLines = [
    'synthetic multiline first',
    'synthetic multiline middle',
    'synthetic multiline last',
  ] as const;
  const env = [
    'PUBLIC_HOST="example.test"',
    `DEPLOY_SECRET="${secretLines[0]}`,
    `${secretLines[1]} with file:///tmp/synthetic-path\\"escaped quotes\\"`,
    `${secretLines[2]}"`,
    'PUBLIC_MODE="review"',
  ].join('\n');
  const model = vi
    .fn<CallModel>()
    .mockResolvedValue(JSON.stringify({ stops: [{ ...stop, filePath: '.env', rationale: env }] }));
  const { workspaces, sessionId, copy, stored } = await fixture(model);
  await writeFile(join(copy, '.env'), env);
  const guide = await workspaces.generateReviewGuide(sessionId);
  const prompt = JSON.parse(model.mock.calls[0]?.[0].content ?? '{}').patch;
  const persisted = stored();
  for (const line of secretLines) {
    expect(prompt).not.toContain(line);
    expect(persisted).not.toContain(line);
  }
  expect(prompt).toContain('[credential redacted]');
  expect(prompt).toContain('PUBLIC_MODE="review"');
  expect(guide.stops[0]?.rationale).toBe(
    'PUBLIC_HOST="example.test"\n[credential redacted]\nPUBLIC_MODE="review"',
  );
  expect(persisted).toContain('PUBLIC_MODE');
});

it.each([
  { label: 'closing line with the opening quote in context', padding: 0, closing: true },
  { label: 'closing line far below the opening quote', padding: 10, closing: true },
  { label: 'middle line far below the opening quote', padding: 10, closing: false },
])(
  'masks both sides when editing the $label of an existing credential',
  async ({ padding, closing }) => {
    const oldSecret = 'synthetic-original-secret-fragment';
    const newSecret = 'synthetic-replacement-secret-fragment';
    const prefix = Array.from({ length: padding }, (_, i) => `synthetic-private-padding-${i}`);
    const base = [
      'PUBLIC_HOST="example.test"',
      'DEPLOY_SECRET="synthetic-opening-credential',
      ...prefix,
      closing ? `${oldSecret}"` : oldSecret,
      ...(closing ? [] : ['synthetic-unmodified-closing-secret"']),
      'PUBLIC_MODE="review"',
    ].join('\n');
    const head = base.replace(oldSecret, newSecret);
    const line = 3 + padding;
    const model = vi.fn<CallModel>().mockImplementation(async ({ content }) => {
      const { patch } = JSON.parse(content);
      return JSON.stringify({
        stops: [{ ...stop, filePath: '.env', startLine: line, endLine: line, rationale: patch }],
      });
    });
    const { workspaces, sessionId, copy, stored } = await fixture(model, base);
    await writeFile(join(copy, '.env'), head);
    const guide = await workspaces.generateReviewGuide(sessionId);
    const { patch } = JSON.parse(model.mock.calls[0]?.[0].content ?? '{}');
    const persisted = stored();
    for (const fragment of [
      oldSecret,
      newSecret,
      ...prefix,
      'synthetic-opening-credential',
      'synthetic-unmodified-closing-secret',
    ]) {
      expect(patch).not.toContain(fragment);
      expect(persisted).not.toContain(fragment);
    }
    expect(patch).toContain('-[credential redacted]\n+[credential redacted]');
    expect(patch).toContain('PUBLIC_MODE="review"');
    expect(guide.stops[0]?.rationale).toContain('PUBLIC_MODE="review"');
    expect(persisted).toContain('PUBLIC_MODE');
  },
);

it('masks shared diff context when it belongs to a credential on one side only', async () => {
  const shared = 'synthetic-shared-secret-line';
  const base = ['DEPLOY_SECRET="', shared, '"', 'PUBLIC_MODE="review"', ''].join('\n');
  const model = vi.fn<CallModel>().mockImplementation(async ({ content }) => {
    const { patch } = JSON.parse(content);
    return JSON.stringify({ stops: [{ ...stop, filePath: '.env', rationale: patch }] });
  });
  const { workspaces, sessionId, copy, stored } = await fixture(model, base);
  await writeFile(join(copy, '.env'), base.replace('DEPLOY_SECRET', 'PUBLIC_NOTE'));
  await workspaces.generateReviewGuide(sessionId);
  const { patch } = JSON.parse(model.mock.calls[0]?.[0].content ?? '{}');
  expect(patch).not.toContain(shared);
  expect(patch).toContain(' [credential redacted]');
  expect(patch).toContain('PUBLIC_MODE="review"');
  expect(stored()).not.toContain(shared);
});

it('refuses generation for archived sessions and preserves the last guide when archival wins', async () => {
  const dispatched = new Gate();
  const release = new Gate();
  const model = vi
    .fn<CallModel>()
    .mockResolvedValueOnce(answer('Saved guide'))
    .mockImplementationOnce(async () => {
      dispatched.open();
      await release.wait();
      return answer('Late guide');
    });
  const { repository, workspaces, sessionId, copy, addChanges, stored } = await fixture(model);
  await addChanges();
  const saved = await workspaces.generateReviewGuide(sessionId);
  const previous = stored();
  await writeFile(join(copy, 'route.ts'), 'new first\nnew second\n');
  const pending = workspaces.generateReviewGuide(sessionId).catch((error: unknown) => error);
  try {
    await Promise.race([dispatched.wait(), pending]);
    const session = await repository.getSession(sessionId);
    if (!session) throw new Error('Missing session');
    expect(
      await repository.updateSession(sessionId, {
        archived: true,
        expectedRevision: session.revision,
      }),
    ).toMatchObject({ ok: true });
    release.open();
    expect(await pending).toMatchObject({ code: 'TARGET_TERMINAL' });
    expect(stored()).toBe(previous);
    expect((await workspaces.proofBrief(sessionId)).reviewGuide?.guideId).toBe(saved.guideId);
    await expect(workspaces.generateReviewGuide(sessionId)).rejects.toMatchObject({
      code: 'TARGET_TERMINAL',
    });
    expect(model).toHaveBeenCalledTimes(2);
  } finally {
    release.open();
  }
});

it('grounds the guide on changed rows and opens deleted source only on its pinned side', async () => {
  const previous = 'keep\nold\nend\n';
  const next = 'keep\nnew\ninsert\nend\n';
  const changed = { ...stop, filePath: 'route.ts', startLine: 2, endLine: 3 };
  const before = { nodeId: 'dispatch', path: 'route.ts', side: 'base', line: 2 };
  const after = { ...before, side: 'head', line: 3 };
  const deleted = { nodeId: 'old', path: 'removed.txt', side: 'base', line: 1 };
  const model = vi.fn<CallModel>().mockResolvedValue(
    JSON.stringify({
      stops: [
        { ...changed, startLine: 1, endLine: 1 },
        { ...changed, startLine: 2, endLine: 4 },
        changed,
      ],
      diagram: {
        kind: 'diagram_diff',
        view: 'flow',
        title: 'Dispatch',
        explanation: 'Split dispatch.',
        impact: 'Legacy calls now use the default.',
        nodes: [
          { nodeId: 'dispatch', beforeLabel: 'Send', label: 'Dispatch', change: 'changed' },
          { nodeId: 'old', label: 'Legacy', change: 'removed' },
          { nodeId: 'end', label: 'Done', change: 'unchanged' },
        ],
        edges: [
          { from: 'dispatch', to: 'old', label: 'Legacy', change: 'removed' },
          { from: 'dispatch', to: 'end', beforeLabel: 'New', label: 'Always', change: 'changed' },
          { from: 'dispatch', to: 'missing', label: 'Invalid', change: 'added' },
        ],
        fileBindings: [
          before,
          after,
          deleted,
          deleted,
          { ...after, line: 1 },
          { ...after, line: undefined },
          { ...deleted, side: 'head' },
          { ...before, nodeId: 'unlisted' },
          { ...before, line: 3 },
        ],
      },
    }),
  );
  const { workspaces, sessionId, copy, baseTree } = await fixture(model, previous, 'route.ts');
  await writeFile(join(copy, 'route.ts'), next);
  await unlink(join(copy, 'removed.txt'));
  const guide = await workspaces.generateReviewGuide(sessionId);
  expect(guide.stops).toEqual([changed]);
  expect(guide.coverage).toEqual({ totalFiles: 2, coveredFiles: 2, uncoveredFiles: [] });
  expect(guide.diagram).toMatchObject({
    view: 'flow',
    explanation: 'Split dispatch.',
    impact: 'Legacy calls now use the default.',
    nodes: [{ nodeId: 'node_1', beforeLabel: 'Send' }, { nodeId: 'node_2' }, { nodeId: 'node_3' }],
    edges: [
      { from: 'node_1', to: 'node_2', label: 'Legacy', change: 'removed' },
      { from: 'node_1', to: 'node_3', label: 'Always', beforeLabel: 'New', change: 'changed' },
    ],
    fileBindings: [
      { ...before, nodeId: 'node_1' },
      { ...after, nodeId: 'node_1' },
      { ...deleted, nodeId: 'node_2' },
    ],
  });
  await writeFile(join(copy, 'route.ts'), 'other\n');
  await writeFile(join(copy, 'removed.txt'), 'reused\n');
  const source = (path: string, side: 'head' | 'base', line: number) =>
    workspaces.reviewGuideFile(sessionId, {
      path,
      side,
      line,
      endLine: line,
      guideId: guide.guideId,
      headTree: guide.comparison.headTree,
    });
  await expect(source('removed.txt', 'base', 1)).resolves.toMatchObject({
    text: 'removed\n',
    baseTree,
    side: 'base',
  });
  await expect(source('route.ts', 'base', 2)).resolves.toMatchObject({ text: previous });
  await expect(source('route.ts', 'head', 3)).resolves.toMatchObject({ text: next });
  for (const [path, side, line] of [
    ['removed.txt', 'head', 1],
    ['route.ts', 'head', 2],
    ['route.ts', 'base', 3],
  ] as const)
    await expect(source(path, side, line)).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  expect(model).toHaveBeenCalledOnce();
});

it('keeps a useful guide without a new comparison based only on ambiguous or unchanged lines', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(
    JSON.stringify({
      summary: 'Route requests after validation.',
      stops: [{ ...stop, startLine: 2 }],
      diagram: {
        kind: 'diagram_diff',
        title: 'Unverified branches',
        view: 'flow',
        nodes: [
          { nodeId: 'start', label: 'Start', change: 'unchanged' },
          { nodeId: 'next', label: 'Send', change: 'changed' },
          { nodeId: 'next', label: 'Skip', change: 'added' },
        ],
        edges: [{ from: 'start', to: 'next', change: 'added' }],
        fileBindings: [
          { nodeId: 'start', path: 'route.ts', line: 1 },
          { nodeId: 'next', path: 'route.ts', line: 2 },
        ],
      },
    }),
  );
  const { workspaces, sessionId, copy } = await fixture(model, 'same\nbefore\n', 'route.ts');
  await writeFile(join(copy, 'route.ts'), 'same\nafter\n');
  const view = await workspaces.generateReviewGuide(sessionId);
  expect(view.diagram).toBeUndefined();
  expect(view.summary).toBe('Route requests after validation.');
  expect(view.stops).toEqual([{ ...stop, startLine: 2 }]);
});

it('retains context stops for legacy diagrams while restricting each file binding to a changed row', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(
    JSON.stringify({
      stops: [
        { ...stop, endLine: 1 },
        { ...stop, filePath: 'removed.txt', endLine: 1 },
      ],
      diagram: {
        kind: 'diagram_diff',
        title: 'Changed dispatch',
        nodes: [{ nodeId: 'n', label: 'Route', change: 'changed' }],
        edges: [],
        fileBindings: [
          { nodeId: 'n', path: 'route.ts', line: 1 },
          { nodeId: 'n', path: 'route.ts', line: 2 },
        ],
      },
    }),
  );
  const { workspaces, sessionId, copy } = await fixture(model, 'same\nbefore\n', 'route.ts');
  await writeFile(join(copy, 'route.ts'), 'same\nafter\n');
  const view = await workspaces.generateReviewGuide(sessionId);
  expect(view.stops).toEqual([{ ...stop, endLine: 1 }]);
  expect(view.diagram?.fileBindings).toMatchObject([{ path: 'route.ts', line: 2 }]);
});

it('keeps old guide context on a changed path and removes unverified links without rewriting the saved guide', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, copy, withDb, stored } = await fixture(
    model,
    'same\nbefore\n',
    'route.ts',
  );
  await writeFile(join(copy, 'route.ts'), 'same\nafter\n');
  const saved = await workspaces.generateReviewGuide(sessionId);
  const legacy = JSON.stringify({
    ...saved,
    anchorPolicy: undefined,
    stops: [
      { ...stop, endLine: 1 },
      { ...stop, filePath: 'removed.txt', endLine: 1 },
    ],
    diagram: {
      kind: 'diagram_diff',
      title: 'Old route',
      nodes: [{ nodeId: 'n', label: 'Route', change: 'changed' }],
      edges: [],
      fileBindings: [
        { nodeId: 'n', path: 'route.ts' },
        { nodeId: 'n', path: 'route.ts', line: 1 },
        { nodeId: 'n', path: 'route.ts', line: 2 },
        { nodeId: 'n', path: 'removed.txt', line: 1 },
      ],
      provenance: saved.provenance,
    },
  });
  withDb((db) =>
    db
      .prepare('UPDATE proof_review_guides SET guide_json=? WHERE session_id=?')
      .run(legacy, sessionId),
  );
  const view = (await workspaces.proofBrief(sessionId)).reviewGuide;
  expect(view?.stops).toEqual([{ ...stop, endLine: 1 }]);
  expect(view?.diagram?.fileBindings).toMatchObject([{ nodeId: 'n', path: 'route.ts', line: 2 }]);
  expect(await workspaces.generateReviewGuide(sessionId)).toEqual(view);
  await expect(
    workspaces.reviewGuideFile(sessionId, {
      guideId: saved.guideId,
      headTree: saved.comparison.headTree,
      path: 'removed.txt',
      line: 1,
      endLine: 1,
    }),
  ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  expect(stored()).toBe(legacy);
  expect(model).toHaveBeenCalledOnce();
});

it('reads a verified anchor from the pinned Head after the working file drifts', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, copy, addChanges } = await fixture(model);
  await addChanges();
  const guide = await workspaces.generateReviewGuide(sessionId);
  await writeFile(join(copy, 'route.ts'), 'new header\ndifferent content\n');
  const input = {
    guideId: guide.guideId,
    headTree: guide.comparison.headTree,
    path: 'route.ts',
    line: 1,
    endLine: 2,
  };
  await expect(workspaces.reviewGuideFile(sessionId, input)).resolves.toMatchObject({
    headTree: input.headTree,
    path: 'route.ts',
    text: 'first\nsecond\n',
    line: 1,
    endLine: 2,
  });
  await expect(workspaces.reviewGuideFile(sessionId, { ...input, line: 2 })).rejects.toMatchObject({
    code: 'TARGET_NOT_FOUND',
  });
  await expect(
    workspaces.reviewGuideFile(sessionId, {
      ...input,
      headTree: guide.comparison.baseTree,
    }),
  ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
  expect(model).toHaveBeenCalledOnce();
});

it('invalidates c1 on the same tree when a criteria patch changes the applied ordering', async () => {
  const model = vi
    .fn<CallModel>()
    .mockResolvedValue(JSON.stringify({ stops: [{ ...stop, linkedCriteriaIds: ['c1'] }] }));
  const { workspaces, sessionId, addChanges, withDb } = await fixture(model);
  await addChanges();
  const runId = 'run_criteria';
  const criteria = ['Validate headers', 'Track errors'];
  const projection = emptyProjection(runId);
  withDb((db) =>
    new SqliteRunStore(db).insertRun({
      runId,
      sessionId,
      projection,
      snapshot: runSnapshot({
        criteriaVersionId: 'criteria_first',
        input: { brief: 'Check headers.', criteria },
        startedAt: new FakeClock().nowIso(),
      }),
    }),
  );
  const guide = await workspaces.generateReviewGuide(sessionId);
  expect(guide.stops[0]?.linkedCriteriaIds).toEqual(['c1']);
  projection.patches.reorder = {
    patchId: 'reorder',
    kind: 'criteria',
    scope: { purpose: null },
    before: { criteriaVersionId: 'criteria_first', criteria },
    after: { criteriaVersionId: 'criteria_next', criteria: ['Track errors', 'Validate headers'] },
    controlRevision: 1,
    executionIds: ['execution_next'],
  };
  withDb((db) => new SqliteRunStore(db).saveProjection(runId, projection));
  const changed = await workspaces.proofBrief(sessionId);
  expect(changed.headTree).toBe(guide.comparison.headTree);
  expect(changed.criteriaMatrix.rows[0]?.text).toBe('Track errors');
  expect(changed.criteriaRef).toEqual({ runId, versionId: 'criteria_next' });
  expect(publicProof(changed)).not.toHaveProperty('criteriaRef');
  expect(changed.reviewGuide).toMatchObject({
    guideId: guide.guideId,
    status: 'stale',
    staleReason: 'criteria_changed',
  });
  const next = await workspaces.generateReviewGuide(sessionId);
  expect(next.guideId).not.toBe(guide.guideId);
  expect(model).toHaveBeenCalledTimes(2);
  expect(JSON.parse(model.mock.calls[1]?.[0].content ?? '{}').criteria[0]).toEqual({
    id: 'c1',
    text: 'Track errors',
  });
});

it('checks the Git base pin even when just the ref is moved or removed', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, copy, baseRef, baseTree, addChanges } = await fixture(model);
  await addChanges();
  const read = () =>
    workspaces.proofBrief(sessionId, 'en', { readOnly: true, includeDetails: true });
  await gitText(copy, ['update-ref', '-d', baseRef]);
  expect((await read()).guideContext?.totalFiles).toBeNull();
  await gitText(copy, ['update-ref', baseRef, baseTree]);
  expect((await read()).guideContext?.totalFiles).toBe(5);
  expect(model).not.toHaveBeenCalled();
  const current = await workspaces.generateReviewGuide(sessionId);
  await gitText(copy, ['update-ref', baseRef, await gitText(copy, ['mktree'])]);
  expect((await workspaces.proofBrief(sessionId)).reviewGuide).toMatchObject({
    guideId: current.guideId,
    status: 'stale',
    staleReason: 'comparison_unavailable',
  });
  await expect(workspaces.generateReviewGuide(sessionId)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  await gitText(copy, ['update-ref', '-d', baseRef]);
  expect((await workspaces.proofBrief(sessionId)).reviewGuide?.status).toBe('stale');
  await gitText(copy, ['update-ref', baseRef, baseTree]);
  expect((await workspaces.proofBrief(sessionId)).reviewGuide?.status).toBe('current');
  expect(model).toHaveBeenCalledOnce();
});

it('lets the user regenerate a guide missing the criteria binding', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, addChanges, withDb, stored } = await fixture(model);
  await addChanges();
  const guide = await workspaces.generateReviewGuide(sessionId);
  const invalid = JSON.stringify({
    ...guide,
    comparison: { ...guide.comparison, criteriaHash: undefined },
  });
  withDb((db) =>
    db
      .prepare('UPDATE proof_review_guides SET guide_json=? WHERE session_id=?')
      .run(invalid, sessionId),
  );
  expect((await workspaces.proofBrief(sessionId)).reviewGuide).toBeNull();
  expect(stored()).toBe(invalid);
  expect((await workspaces.generateReviewGuide(sessionId)).guideId).not.toBe(guide.guideId);
  expect(model).toHaveBeenCalledTimes(2);
});

it('serializes comparison acquisition before assigning model ownership', async () => {
  const { sessionId, copy, baseTree, dbPath, worktree, workspaces, addChanges } = await fixture(
    async () => answer(),
  );
  await addChanges();
  const firstRead = await workspaces.proofBrief(sessionId);
  await writeFile(join(copy, 'route.ts'), 'new first\nnew second\n');
  const latest = await workspaces.proofBrief(sessionId);
  const trees = { directory: copy, copy: worktree, baseTree, headTree: latest.headTree };
  const entered = new Gate();
  const release = new Gate();
  const readTrees = vi
    .fn()
    .mockImplementationOnce(async () => {
      entered.open();
      await release.wait();
      return { ...trees, headTree: firstRead.headTree };
    })
    .mockResolvedValue(trees);
  const db = openDatabase(dbPath);
  let ids = 0;
  const service = new ReviewGuideService({
    db,
    clock: new FakeClock(),
    nextId: () => `guide_${++ids}`,
    model: async () => answer(),
  });
  const older = service.generate(sessionId, readTrees, () => []).catch((error: unknown) => error);
  await entered.wait();
  const newer = service.generate(sessionId, readTrees, () => []).catch((error: unknown) => error);
  try {
    await Promise.resolve();
    expect(readTrees).toHaveBeenCalledTimes(1);
    release.open();
    expect(await older).toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(await newer).toMatchObject({
      status: 'current',
      comparison: { headTree: latest.headTree },
    });
  } finally {
    release.open();
    await Promise.all([older, newer]);
    await service.close();
    db.close();
  }
});

it('marks a guide stale when Base is retargeted while the Head SHA and tree stay fixed', async () => {
  const model = vi.fn(async () => answer());
  const { workspaces, sessionId, headSha, copy, retarget, addChanges } = await fixture(model);
  await addChanges();
  const guide = await workspaces.generateReviewGuide(sessionId);
  const emptyTree = await gitText(copy, ['mktree']);
  await retarget(emptyTree);
  const view = await workspaces.proofBrief(sessionId);
  expect(view).toMatchObject({
    baseTree: emptyTree,
    headTree: guide.comparison.headTree,
    reviewGuide: {
      status: 'stale',
      staleReason: 'base_changed',
      comparison: { headSha },
    },
  });
  expect(model).toHaveBeenCalledOnce();
  const next = await workspaces.generateReviewGuide(sessionId);
  expect(next).toMatchObject({
    status: 'current',
    comparison: { baseTree: emptyTree, headSha },
    coverage: { totalFiles: 4 },
  });
  expect(next.guideId).not.toBe(guide.guideId);
  expect(model).toHaveBeenCalledTimes(2);
  await writeFile(join(copy, 'route.ts'), 'edited after generation\n');
  expect((await workspaces.proofBrief(sessionId)).reviewGuide).toMatchObject({
    guideId: next.guideId,
    status: 'stale',
    staleReason: 'files_changed',
  });
  await writeFile(join(copy, 'route.ts'), 'first\nsecond\n');
  await gitText(copy, [
    '-c',
    'user.name=Test',
    '-c',
    'user.email=t@example.org',
    'commit',
    '--allow-empty',
    '-qm',
    'New HEAD with the same tree',
  ]);
  expect((await workspaces.proofBrief(sessionId)).reviewGuide).toMatchObject({
    guideId: next.guideId,
    status: 'stale',
    staleReason: 'head_changed',
  });
  expect(model).toHaveBeenCalledTimes(2);
});

it('shares concurrent requests for one comparison and discards a superseded generation', async () => {
  const started = new Gate();
  const releaseOld = new Gate();
  const model = vi
    .fn<CallModel>()
    .mockImplementationOnce(async () => {
      started.open();
      await releaseOld.wait();
      return answer('Superseded guide');
    })
    .mockResolvedValue(answer('Newer guide'));
  const { workspaces, sessionId, baseTree, copy, retarget, addChanges } = await fixture(model);
  await addChanges();
  const first = workspaces.generateReviewGuide(sessionId);
  const rejected = expect(first).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  try {
    await Promise.race([started.wait(), first]);
    await retarget(await gitText(copy, ['mktree']));
    const second = await Promise.all([
      workspaces.generateReviewGuide(sessionId),
      workspaces.generateReviewGuide(sessionId),
    ]);
    expect(second[0]).toEqual(second[1]);
    expect(second[0].stops[0]?.title).toBe('Newer guide');
    expect(model).toHaveBeenCalledTimes(2);
    await retarget(baseTree);
    releaseOld.open();
    await rejected;
    expect((await workspaces.proofBrief(sessionId)).reviewGuide).toMatchObject({
      guideId: second[0].guideId,
      status: 'stale',
      staleReason: 'base_changed',
    });
  } finally {
    releaseOld.open();
  }
});

it('keeps full and since-read AI guides per language, with private summaries and independent anchors', async () => {
  const model = vi.fn<CallModel>().mockImplementation(async ({ systemPrompt }) =>
    JSON.stringify({
      summary: systemPrompt.includes('Korean') ? '경로를 수정했습니다.' : 'Updated the route.',
      highlights: ['route.ts'],
      reviewPoints: ['Check the response.'],
      stops: [stop],
    }),
  );
  const { workspaces, sessionId, copy, addChanges, restart } = await fixture(model);
  await addChanges();
  const before = await workspaces.proofBrief(sessionId);
  await workspaces.markReviewed(sessionId);
  await writeFile(join(copy, 'route.ts'), 'updated\nsecond\n');
  const delta = { scope: 'since_read', locale: 'ko' } as const;
  const [ko, en, since, again] = await Promise.all([
    workspaces.generateReviewGuide(sessionId, { locale: 'ko' }),
    workspaces.generateReviewGuide(sessionId),
    workspaces.generateReviewGuide(sessionId, delta),
    workspaces.generateReviewGuide(sessionId, delta),
  ]);
  expect(model).toHaveBeenCalledTimes(3);
  expect(again).toEqual(since);
  expect(ko).toMatchObject({
    scope: 'session',
    locale: 'ko',
    summary: '경로를 수정했습니다.',
    highlights: ['route.ts'],
    reviewPoints: ['Check the response.'],
    coverage: { totalFiles: 5 },
  });
  expect(en).toMatchObject({ locale: 'en', summary: 'Updated the route.' });
  expect(since).toMatchObject({
    scope: 'since_read',
    comparison: { baseTree: before.headTree },
    coverage: { totalFiles: 1, coveredFiles: 1 },
  });
  const inputs = model.mock.calls.map(([request]) => JSON.parse(request.content));
  expect(inputs.filter((input) => input.totalChangedFiles === 1)).toMatchObject([
    { changedFiles: ['route.ts'] },
  ]);
  const client = await restart();
  const brief = await client.proofBrief(sessionId, 'ko');
  expect(brief.reviewGuide).toEqual(ko);
  expect(brief.guideContext).toMatchObject({
    totalFiles: 5,
    readTree: before.headTree,
    sinceRead: { totalFiles: 1, reviewGuide: since },
  });
  expect((await client.proofBrief(sessionId, 'en')).reviewGuide).toEqual(en);
  expect(publicProof(brief)).not.toHaveProperty('guideContext');
  expect(publicProof(brief)).not.toHaveProperty('reviewGuide');
  for (const guide of [en, ko, since]) {
    const file = await client.reviewGuideFile(sessionId, {
      guideId: guide.guideId,
      headTree: guide.comparison.headTree,
      path: 'route.ts',
      line: 1,
      endLine: 2,
    });
    expect(file.text).toBe('updated\nsecond\n');
    expect(file.baseTree).toBe(guide.comparison.baseTree);
  }
  expect(await client.generateReviewGuide(sessionId, delta)).toEqual(since);
  expect(model).toHaveBeenCalledTimes(3);
});

it('rejects a moved view before marking the brief read or sending a model request', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, copy, addChanges, worktree } = await fixture(model);
  await addChanges();
  const { baseTree, headTree } = await workspaces.proofBrief(sessionId);
  const expected = { baseTree, headTree, copyGeneration: worktree.copyGeneration };
  await writeFile(join(copy, 'extra.txt'), 'not seen');
  await expect(
    workspaces.markReviewed(sessionId, { ...expected, readTree: null }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(workspaces.generateReviewGuide(sessionId, { expected })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  const current = await workspaces.proofBrief(sessionId);
  expect(current.guideContext?.readTree).toBeNull();
  await workspaces.markReviewed(sessionId, {
    ...expected,
    headTree: current.headTree,
    readTree: null,
  });
  const read = await workspaces.proofBrief(sessionId);
  expect(read.guideContext?.readTree).toBe(current.headTree);
  expect(read.guideContext?.sinceRead).toBeUndefined();
  await expect(
    workspaces.markReviewed(sessionId, {
      ...expected,
      headTree: current.headTree,
      readTree: null,
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(model).not.toHaveBeenCalled();
});

it('rejects a matching read receipt while a writer holds the copy', async () => {
  const { workspaces, sessionId, copy, addChanges, withDb, worktree } = await fixture(async () =>
    answer(),
  );
  await addChanges();
  const { baseTree, headTree } = await workspaces.proofBrief(sessionId);
  withDb((db) =>
    db
      .prepare(`INSERT INTO workspace_access
    (owner_kind, owner_id, session_id, worktree_key, copy_generation, writer, state)
    VALUES ('run','writing',?,?,?,1,'active')`)
      .run(sessionId, copy, worktree.copyGeneration),
  );
  await expect(
    workspaces.markReviewed(sessionId, {
      baseTree,
      headTree,
      copyGeneration: worktree.copyGeneration,
      readTree: null,
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await workspaces.proofBrief(sessionId)).guideContext?.readTree).toBeNull();
});

it('requires the actual read pin and never substitutes the session base', async () => {
  const model = vi.fn<CallModel>().mockResolvedValue(answer());
  const { workspaces, sessionId, copy, addChanges, baseTree } = await fixture(model);
  const generate = () => workspaces.generateReviewGuide(sessionId, { scope: 'since_read' });
  await addChanges();
  await expect(generate()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await workspaces.markReviewed(sessionId);
  await writeFile(join(copy, 'route.ts'), 'edited\nsecond\n');
  await gitText(copy, ['update-ref', `refs/corral/${sessionId}/reviewed`, baseTree]);
  await expect(generate()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await workspaces.proofBrief(sessionId)).guideContext?.sinceRead).toBeUndefined();
  expect(model).not.toHaveBeenCalled();
});

it('discards a late since-read answer after marking read without invalidating the full guide', async () => {
  const started = new Gate();
  const release = new Gate();
  const model = vi
    .fn<CallModel>()
    .mockImplementationOnce(async () => {
      started.open();
      await release.wait();
      return answer('Late');
    })
    .mockResolvedValue(answer());
  const { workspaces, sessionId, copy, addChanges } = await fixture(model);
  await addChanges();
  await workspaces.markReviewed(sessionId);
  await writeFile(join(copy, 'route.ts'), 'edited\nsecond\n');
  const pending = workspaces.generateReviewGuide(sessionId, { scope: 'since_read' });
  try {
    await Promise.race([started.wait(), pending]);
    await workspaces.markReviewed(sessionId);
    release.open();
    await expect(pending).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const full = await workspaces.generateReviewGuide(sessionId);
    await workspaces.markReviewed(sessionId);
    expect((await workspaces.proofBrief(sessionId)).reviewGuide).toEqual(full);
  } finally {
    release.open();
  }
});
