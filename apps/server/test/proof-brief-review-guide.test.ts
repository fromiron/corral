import { mkdtemp, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { publicProof } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { gitText } from '../src/files/git.ts';
import { startCorralServer } from '../src/index.ts';

type CallModel = NonNullable<Parameters<typeof startCorralServer>[0]['reviewGuideModel']>;
const token = 'review-guide-test-token-0123456789abcdef';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(reviewGuideModel: CallModel) {
  const root = await mkdtemp(join(tmpdir(), 'corral-review-guide-'));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const original = join(root, 'original');
  const worktreeRoot = join(root, 'copies');
  const workspace = join(root, 'workspace');
  await gitText(root, ['init', '-q', '-b', 'main', original]);
  await writeFile(join(original, 'removed.txt'), 'removed\n');
  await gitText(original, ['add', '.']);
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
      repository: new RestCorralRepository(options),
      workspaces: new WorkspacesApi(options),
    };
  }

  const { server, repository, workspaces } = await connect();
  await workspaces.bind('default', original);
  await workspaces.configure('default', { trusted: true });
  const made = await repository.createSession({ projectId: 'default', title: 'Route changes' });
  if (!made.ok) throw new Error(made.message);
  const { sessionId } = made.session;
  const view = await workspaces.createWorktree(sessionId);
  const copy = join(worktreeRoot, (await readdir(worktreeRoot))[0] ?? '', sessionId);
  const baseTree = await gitText(copy, ['rev-parse', 'HEAD^{tree}']);
  const retarget = async (tree: string) => {
    await gitText(copy, ['update-ref', `refs/corral/${sessionId}/base`, tree]);
    const db = openDatabase(join(workspace, '.corral', 'corral.db'));
    try {
      db.prepare('UPDATE session_worktrees SET base_tree=? WHERE session_id=?').run(
        tree,
        sessionId,
      );
    } finally {
      db.close();
    }
  };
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
    sessionId,
    baseTree,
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
      stops: [
        { ...stop, linkedCriteriaIds: ['c99'] },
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
    stops: [stop],
    diagram: {
      provenance: { kind: 'agent_summary' },
      fileBindings: [{ nodeId: 'notes', path: 'notes with spaces.txt', line: 1 }],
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
  expect(await reloaded.generateReviewGuide(sessionId)).toEqual(guide);
  expect(model).toHaveBeenCalledOnce();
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
