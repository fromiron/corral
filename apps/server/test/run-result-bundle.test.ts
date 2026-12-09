import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessApi, RestCorralRepository, WorkspacesApi } from '@corral/client';
import {
  type VerificationOwner,
  VerificationReport,
  VisualCompareBlock,
} from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';

const io: { beforeMutation?: (to: string) => Promise<void>; beforeConsent?: () => Promise<void> } = {};

vi.setConfig({testTimeout: 45000,hookTimeout:45000});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  io.beforeMutation = undefined;
  io.beforeConsent = undefined;
  for (const close of cleanups.splice(0).reverse()) await close();
});

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const stamp = '2026-12-01T00:00:00.000Z';
const token = 'result-bundle-test-0123456789abcdef';

async function setup(worktree = true) {
  const root = mkdtempSync(join(tmpdir(), 'corral-result-bundle-'));
  const original = join(root, 'original');
  const workspace = join(root, 'workspace');
  const copies = join(root, 'copies');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: original },
    );
  mkdirSync(original);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(original, 'base.txt'), 'initial\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  let during: () => Promise<void> | void = () => {};
  const server = await startCorralServer({
    workspace,
    worktreeRoot: copies,
    bootstrapToken: token,
    ...{ integrationIo: { beforeMutation: (path: string) => io.beforeMutation?.(path), beforeConsent: () => io.beforeConsent?.() } },
    port: 0,
    clock: new FakeClock(stamp),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      script: async (_input, host) => {
        const permit = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(permit.modelCallId);
        await during();
        await host.observe({
          kind: 'model_completed',
          modelCallId: permit.modelCallId,
          text: 'finished',
          usage: { inputTokens: null, outputTokens: 1 },
        });
        return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
      },
    }),
  });
  const db = openDatabase(join(workspace, '.corral', 'corral.db'));
  cleanups.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert(login.ok);
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]!);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf')!);
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const ws = new WorkspacesApi(options);
  const repo = new RestCorralRepository(options);
  const harness = new HarnessApi(options);
  await ws.bind('default', original);
  await ws.configure('default', { trusted: true });
  const session = await repo.createSession({ projectId: 'default', title: 'Result' });
  assert(session.ok);
  const sessionId = session.session.sessionId;
  const view = worktree ? await ws.createWorktree(sessionId) : null;
  const copy = view ? join(copies, view.bindingId, sessionId) : original;
  const api = `${server.url}/api/v1`;
  const base = `${api}/sessions/${sessionId}`;
  const post = (url: string, body: unknown, signal?: AbortSignal) =>
    call(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  const get = (path: string) => call(base + path);
  let serial = 0;
  const start = (action: typeof during = () => {}) => {
    during = action;
    return post(`${api}/runs/auto`, {
      schemaVersion: '0.1',
      commandId: `cmd_result_${++serial}`,
      sessionId,
      brief: `private request ${serial}`,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
      team: 'none',
      permissionMode: 'auto',
    });
  };
  const finishRun = async (edits: Record<string, string> = {}) => {
    const response = await start(() => {
      for (const [path, contents] of Object.entries(edits))
        writeFileSync(join(copy, path), contents);
    });
    expect(response.status).toBe(201);
    const { runId } = (await response.json()) as { runId: string };
    await vi.waitFor(
      () => expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
      { timeout: 10_000 },
    );
    if (worktree)
      await vi.waitFor(
        async () =>
          expect(await ws.runSnapshots(sessionId)).toContainEqual({
            runId,
            phase: 'end',
            tree: expect.any(String),
          }),
        { timeout: 10_000 },
      );
    return runId;
  };
  const command = async (runId: string, operationId = 'apply_result') => {
    const response = await get(`/integration-plan?runId=${runId}`);
    expect(response.status).toBe(200);
    const {scope,target,copyTree,originalsHash,planDigest} = await response.json();
    return {operationId,scope,target,copyTree,originalsHash,planDigest};
  };
  const count = (
    table:
      | 'review_decisions'
      | 'integrations'
      | 'run_public_proofs'
      | 'verifications'
      | 'proof_captures'
      | 'file_checkpoints',
  ) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    root,
    workspace,
    original,
    copy,
    db,
    ws,
    repo,
    harness,
    sessionId,
    server,
    call,
    get,
    post,
    base,
    api,
    start,
    finishRun,
    command,
    count,
    bundle: (run: string) => get(`/runs/${run}/result-bundle`),
    preview: (run: string) => get(`/integration-plan?runId=${run}`),
    apply: (body: unknown, signal?: AbortSignal) => post(`${base}/integrations`, body, signal),
  };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

function seedCheck(s: Fixture, id: string, tree: string, owner: VerificationOwner) {
  const report = VerificationReport.parse({
    verificationId: id,
    owner,
    sessionId: s.sessionId,
    commandId: 'unit',
    configRevision: 1,
    fingerprint: hash('unit'),
    tree,
    state: 'completed',
    verdict: 'pass',
    exitCode: 0,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    durationMs: 12,
    startedAt: stamp,
    endedAt: stamp,
    retainUntil: '2099-01-01T00:00:00.000Z',
    output: {
      text: 'private check output',
      bytes: 20,
      hash: hash('private check output'),
      truncated: false,
    },
  });
  s.db
    .prepare(`INSERT INTO verifications (id,session_id,command_id,command_json,tree,exit_code,timed_out,duration_ms,output_tail,state,started_at,ended_at,report_json)
    VALUES (?,?, 'unit',?,?,0,0,12,'','passed',?,?,?)`)
    .run(
      id,
      s.sessionId,
      JSON.stringify({ id: 'unit', name: 'Unit', argv: ['true'] }),
      tree,
      stamp,
      stamp,
      JSON.stringify(report),
    );
}

function seedPair(s: Fixture, id: string, from: string, to: string) {
  const image = (side: string, tree: string) => {
    const captureId = `capture_00000000-0000-4000-8000-${hash(id + side).slice(0, 12)}`;
    return {
      captureId,
      width: 1,
      height: 1,
      provenance: {
        kind: 'observed' as const,
        sourceKind: 'capture' as const,
        sourceId: captureId,
        recordedAt: stamp,
        tree,
      },
    };
  };
  const base = image('base', from),
    head = image('head', to);
  const pair = {
    baseTree: from,
    headTree: to,
    scenarioId: 'page',
    scenarioRevision: 1,
    viewport: { width: 1, height: 1, label: 'small' },
    theme: 'light',
    base,
    head,
    provenance: head.provenance,
  };
  const block = VisualCompareBlock.parse({
    kind: 'visual_compare',
    pairs: [pair],
    provenance: head.provenance,
  });
  const record = s.db
    .prepare(
      'INSERT INTO proof_captures(session_id,scenario_id,scenario_revision,block_json) VALUES(?,?,1,?)',
    )
    .run(s.sessionId, 'page', JSON.stringify(block));
  const dir = join(s.workspace, '.corral', 'proof-brief', 'images', hash(s.sessionId));
  mkdirSync(dir, { recursive: true });
  for (const img of [pair.base, pair.head]) {
    s.db
      .prepare('INSERT INTO proof_images(id,capture) VALUES(?,?)')
      .run(img.captureId, record.lastInsertRowid);
    writeFileSync(
      join(dir, `${img.captureId}.png`),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
  }
  return pair;
}

it('reads the selected finished Run, its own criteria and checks, and only saved captures of the exact comparison', async () => {
  const s = await setup();
  await s.harness.saveProjectTools(
    'default',
    (await s.harness.projectTools('default'))?.revision ?? 0,
    {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'serve', command: 'echo fixture' }],
      visualScenarios: [
        {
          scenarioId: 'page',
          revision: 1,
          name: 'Page',
          serviceCommandId: 'serve',
          route: '/',
          viewports: [{ width: 1, height: 1, label: 'small' }],
          themes: ['light'],
          readiness: { kind: 'text', value: 'ready', timeoutMs: 1000 },
        },
      ],
    },
  );
  const setCriteria = async (text: string) => {
    const current = await s.repo.getSession(s.sessionId);
    assert(current);
    const updated = await s.repo.updateSession(s.sessionId, {
      expectedRevision: current.revision,
      criteria: [text],
    });
    assert(updated.ok);
  };
  await setCriteria('First criterion');
  const first = await s.finishRun({ 'one.txt': 'first' });
  const scope = await s.ws.changes(s.sessionId,{kind:'run',runId:first});
  assert(scope.from && scope.to);
  expect(
    (await s.ws.changes(s.sessionId, { kind: 'run', runId: first })).files.map((f) => f.path),
  ).toEqual(['one.txt']);
  await setCriteria('Second criterion');
  const second = await s.finishRun({ 'two.txt': 'second' });
  const later = await s.ws.changes(s.sessionId,{kind:'run',runId:second});
  assert(later.from && later.to);
  const firstSnapshot = s.server.coordinator.getRunSnapshot(first);
  assert(firstSnapshot);
  expect(firstSnapshot.definition.input.criteria).toEqual(['First criterion']);
  expect(s.server.coordinator.getRunSnapshot(second)?.definition.input.criteria).toEqual([
    'Second criterion',
  ]);
  const version = firstSnapshot.criteriaVersionId;
  expect(scope.to).not.toBe(scope.from);
  expect(later.to).not.toBe(scope.to);
  const manual = { kind: 'manual' as const, sessionId: s.sessionId };
  const execution = (runId: string) => {
    const executionId = Object.keys(
      s.server.coordinator.getSnapshot(runId).projection.executions,
    )[0];
    assert(executionId);
    return {
      kind: 'execution' as const,
      runId,
      executionId,
      attemptNo: 1,
      effectId: 'effect_' + runId,
    };
  };
  seedCheck(s, 'check_first', scope.from, execution(first));
  seedCheck(s, 'check_later_same_bytes', scope.to, execution(second));
  seedCheck(s, 'check_later_tree', later.to, manual);
  seedCheck(s, 'check_manual', scope.to, manual);
  const pair = seedPair(s, 'captured_first', scope.from, scope.to);
  expect((await s.get(`/proof-brief/captures/${pair.base.captureId}/image`)).status).toBe(200);
  seedPair(s, 'captured_later', later.from, later.to);
  const checkpoint = (await s.ws.checkpoints(s.sessionId)).checkpoints.find(
    (p) => p.runId === first && p.kind === 'before_run',
  );
  assert(checkpoint?.manifestHash);
  const counts = () =>
    (
      [
        'review_decisions',
        'integrations',
        'run_public_proofs',
        'verifications',
        'proof_captures',
        'file_checkpoints',
      ] as const
    ).map(s.count);
  const before = counts();
  const seq = s.server.coordinator.getSnapshot(first).projection.lastSeq;
  const res = await s.bundle(first);
  expect(res.status).toBe(200);
  const result = await res.json();
  expect(result).toMatchObject({
    sessionId: s.sessionId,
    runId: first,
    status: 'succeeded',
    source: 'worktree',
    changes: {
      kind: 'snapshot',
      from: scope.from,
      to: scope.to,
      files: [{ path: 'one.txt', status: 'added' }],
    },
    criteria: {
      versionId: version ?? null,
      rows: [{ text: 'First criterion' }],
      latestVerdict: null,
    },
    captures: [pair],
    restorePoint: {
      checkpointId: checkpoint.checkpointId,
      manifestHash: checkpoint.manifestHash,
      target: 'working_copy',
    },
  });
  const checks = result.checks as { verificationId: string; match: string }[];
  expect(checks.map((c) => [c.verificationId, c.match]).sort()).toEqual([
    ['check_first', 'run'],
    ['check_manual', 'end_tree'],
  ]);
  expect(JSON.stringify(result)).not.toContain('private check output');
  expect(JSON.stringify(result)).not.toContain(s.root);
  expect(JSON.stringify(result)).not.toContain('private request');
  expect(counts()).toEqual(before);
  expect(s.server.coordinator.getSnapshot(first).projection.lastSeq).toBe(seq);
});

it('shows missing end evidence as unavailable and never substitutes the live tree or fabricates a capture', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'one.txt': 'done' });
  const points = (await s.ws.checkpoints(s.sessionId)).checkpoints;
  const end = points.find((p) => p.runId === run && p.kind === 'after_run');
  assert(end);
  for (const ref of [`runs/${run}/end`, `checkpoints/${hash(end.checkpointId)}`])
    execFileSync('git', ['update-ref', '-d', `refs/corral/${s.sessionId}/${ref}`], { cwd: s.copy });
  s.db.prepare("DELETE FROM run_snapshots WHERE run_id=? AND phase='end'").run(run);
  s.db.prepare("DELETE FROM file_checkpoints WHERE run_id=? AND kind='after_run'").run(run);
  writeFileSync(join(s.copy, 'later.txt'), 'later');
  const res = await s.bundle(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    runId: run,
    changes: { kind: 'unavailable', reason: 'snapshot_missing' },
    captures: [],
    checks: [],
  });
});

it('keeps a direct Run on the original and does not offer a made-up restore point or an apply', async () => {
  const s = await setup(false);
  const run = await s.finishRun();
  await s.ws.createWorktree(s.sessionId);
  const result = await s.bundle(run);
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ source: 'direct', restorePoint: null, captures: [] });
  const plan = await s.preview(run);
  expect(plan.status).toBe(403);
  expect(await plan.json()).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
});

it('discloses the earlier, selected and outside-Run intervals in the whole-copy plan before consent', async () => {
  const s = await setup();
  await s.finishRun({ 'previous.txt': 'prior', 'base.txt': 'earlier value' });
  writeFileSync(join(s.copy, 'human.txt'), 'outside this Run');
  const run = await s.finishRun({ 'base.txt': 'built on earlier value', 'result.txt': 'new' });
  const { operationId: _operationId, ...expected } = await s.command(run);
  const res = await s.preview(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    ...expected,
    files: [
      { path: 'base.txt', outcome:'apply', origins:expect.arrayContaining([{kind:'run',sessionId:s.sessionId,runId:run,relation:'selected'}]) },
      {path:'human.txt',origins:expect.arrayContaining([{kind:'outside_run'}])},
      {path:'previous.txt',origins:expect.arrayContaining([expect.objectContaining({kind:'run',relation:'earlier'})])},
      { path: 'result.txt', action: 'write', outcome: 'apply', reason: null },
    ],
  });
  expect(s.count('review_decisions')).toBe(0);
  expect(s.count('integrations')).toBe(0);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
});

it('approves and writes once across concurrent submissions, a lost answer, and a stale retry', async () => {
  const s = await setup();
  await s.finishRun({ 'previous.txt': 'prior' });
  writeFileSync(join(s.copy, 'human.txt'), 'person');
  const run = await s.finishRun({ 'result.txt': 'new' });
  const command = await s.command(run);
  let writes = 0;
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) writes++;
  };
  const responses = await Promise.all([s.apply(command), s.apply(command)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
  const [receipt, duplicate] = await Promise.all(responses.map((r) => r.json()));
  expect(duplicate).toEqual(receipt);
  expect(receipt).toMatchObject({
    operationId: command.operationId,
    integrationId: command.operationId,
    approval: {
      decisionId: expect.any(String),
      approvedAt: expect.any(String),
      scope: command.scope,
      target: command.target,
      copyTree: command.copyTree,
      originalsHash: command.originalsHash,
      files: ['human.txt','previous.txt','result.txt'].map(path=>({path,outcome:'apply'})),
    },
    beforeCheckpointId: expect.any(String),
    state: 'applied',
    files: ['human.txt','previous.txt','result.txt'].map(path=>({path,outcome:'applied'})),
  });
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('new');
  expect(readFileSync(join(s.original,'previous.txt'),'utf8')).toBe('prior');
  expect(readFileSync(join(s.original,'human.txt'),'utf8')).toBe('person');
  writeFileSync(join(s.original, 'result.txt'), 'later original edit');
  writeFileSync(join(s.copy, 'result.txt'), 'later copy edit');
  const retry = await s.apply(command);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(receipt);
  expect(await (await s.get(`/integrations/${command.operationId}`)).json()).toEqual(receipt);
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('later original edit');
  expect(writes).toBe(1);
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
  const different = await s.apply({ ...command, copyTree: 'a'.repeat(40) });
  expect(different.status).toBe(409);
  expect(await different.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });
});

it.each(['copy_changed', 'original_changed', 'generation'] as const)(
  'refuses %s before approval or any original write',
  async (changed) => {
    const s = await setup();
    const run = await s.finishRun({ 'base.txt': 'result', 'new.txt': 'new' });
    const command = await s.command(run);
    if (changed === 'copy_changed') writeFileSync(join(s.copy, 'base.txt'), 'later');
    else if (changed === 'original_changed') writeFileSync(join(s.original, 'base.txt'), 'outside');
    else {
      await s.ws.removeWorktree(s.sessionId, command.target.copyGeneration);
      const replacement = await s.ws.createWorktree(s.sessionId);
      expect(replacement.copyGeneration).toBeGreaterThan(command.target.copyGeneration);
      writeFileSync(join(s.copy, 'base.txt'), 'result');
      writeFileSync(join(s.copy, 'new.txt'), 'new');
      expect((await s.ws.changes(s.sessionId, { kind: 'session' })).to).toBe(command.copyTree);
    }
    const before = s.count('file_checkpoints');
    const res = await s.apply(command);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: {
        code: 'REVISION_CONFLICT',
        reason: changed === 'generation' ? 'copy_changed' : changed,
      },
    });
    expect(existsSync(join(s.original, 'new.txt'))).toBe(false);
    expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe(
      changed === 'original_changed' ? 'outside' : 'initial\n',
    );
    expect(s.count('review_decisions')).toBe(0);
    expect(s.count('integrations')).toBe(0);
    expect(s.count('file_checkpoints')).toBe(before);
  },
);

it('records the approval separately when one file is written and another changes during apply', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'a.txt': 'a', 'b.txt': 'b' });
  let changed: string | undefined;
  io.beforeMutation = async (to) => {
    if (changed || ![join(s.original, 'a.txt'), join(s.original, 'b.txt')].includes(to)) return;
    changed = to === join(s.original, 'a.txt') ? 'b.txt' : 'a.txt';
    writeFileSync(join(s.original, changed), 'external edit');
  };
  const res = await s.apply(await s.command(run));
  expect(res.status).toBe(201);
  const receipt = await res.json();
  expect(receipt.approval.files).toMatchObject(
    ['a.txt', 'b.txt'].map((path) => ({ path, action: 'write', outcome: 'apply', reason: null })),
  );
  assert(changed);
  expect(receipt.state).toBe('partial');
  expect(receipt.files).toContainEqual({
    path: changed,
    action: 'write',
    outcome: 'conflict',
    reason: 'original_changed',
  });
  expect(receipt.files).toContainEqual({
    path: changed === 'a.txt' ? 'b.txt' : 'a.txt',
    action: 'write',
    outcome: 'applied',
    reason: null,
  });
  expect(readFileSync(join(s.original, changed), 'utf8')).toBe('external edit');
});

it('retains consent and a failed result when the approved original write fails', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  let approvedAtWrite = 0;
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) {
      approvedAtWrite = s.count('review_decisions');
      throw Object.assign(new Error('fixture write failed'), { code: 'EIO' });
    }
  };
  const res = await s.apply(command);
  expect(res.status).toBe(201);
  expect(approvedAtWrite).toBe(1);
  const receipt = await res.json();
  expect(receipt).toMatchObject({
    state: 'failed',
    approval: { decisionId: expect.any(String), files: [{ path: 'result.txt', outcome: 'apply' }] },
    files: [{ path: 'result.txt', action: 'write', outcome: 'failed', reason: 'write_failed' }],
  });
  io.beforeMutation = undefined;
  expect(await (await s.apply(command)).json()).toEqual(receipt);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
});

it('preserves approve-only and refuses to widen a Run decision into a legacy whole-copy apply', async () => {
  const s = await setup();
  writeFileSync(join(s.copy, 'unrelated.txt'), 'earlier');
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const runChanges=await s.ws.changes(s.sessionId,{kind:'run',runId:command.scope.runId});
  const approval = await s.post(`${s.base}/decisions`, {
    runId: command.scope.runId,
    from: runChanges.from,
    to: runChanges.to,
    expectedCopyGeneration: command.target.copyGeneration,
    decision: 'approved',
    note: '',
  });
  expect(approval.status).toBe(201);
  const { decisionId } = await approval.json();
  expect(s.count('integrations')).toBe(0);
  const legacy = await s.apply({ decisionId });
  expect(legacy.status).toBe(409);
  expect(await legacy.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'scope_mismatch' },
  });
  expect(existsSync(join(s.original, 'unrelated.txt'))).toBe(false);
  expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
});

it('refuses an apply racing an admitted Run without creating a decision', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const holding = new Gate();
  try {
    const active = await s.start(() => holding.wait());
    expect(active.status).toBe(201);
    const res = await s.apply(command);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
    expect(s.count('review_decisions')).toBe(0);
    expect(existsSync(join(s.original, 'result.txt'))).toBe(false);
  } finally {
    holding.open();
  }
});

it('finishes an admitted apply once after disconnection and excludes a new writer until settlement', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  const entered = new Gate();
  const release = new Gate();
  io.beforeMutation = async (to) => {
    if (to === join(s.original, 'result.txt')) {
      entered.open();
      await release.wait();
    }
  };
  const connection = new AbortController();
  const submitted = s.apply(command, connection.signal).then(
    (r) => r.status,
    () => 0,
  );
  try {
    expect(await Promise.race([entered.wait().then(() => 'writing'), submitted])).toBe('writing');
    connection.abort();
    const competing = await s.start();
    expect(competing.status).toBe(409);
    expect(JSON.stringify(await competing.json())).toContain('RUN_ALREADY_ACTIVE');
  } finally {
    release.open();
    await submitted;
  }
  const stored = await vi.waitUntil(
    async () => {
      const res = await s.get(`/integrations/${command.operationId}`);
      if (!res.ok) return false;
      const receipt = await res.json();
      return receipt.state === 'applied' && receipt;
    },
    { timeout: 10_000 },
  );
  expect(await (await s.apply(command)).json()).toEqual(stored);
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('exposes only recorded direct-command changes and uses the existing original-target restore plan', async () => {
  const bind = vi.spyOn(WorkspaceService.prototype, 'bind');
  const s = await setup(false);
  const files = bind.mock.contexts[0];
  bind.mockRestore();
  assert(files instanceof WorkspaceService);
  const entered = new Gate(),
    release = new Gate();
  const started = await s.start(async () => {
    entered.open();
    await release.wait();
  });
  expect(started.status).toBe(201);
  const { runId: run } = (await started.json()) as { runId: string };
  try {
    await entered.wait();
    const executionId = Object.keys(s.server.coordinator.getSnapshot(run).projection.executions)[0];
    assert(executionId);
    const request = {
      runId: run,
      executionId,
      attemptNo: 1,
      effectId: 'direct_change',
      request: { command: "printf 'recorded' > direct.txt" },
    };
    const live = { aborted: false, onCancel: () => () => {} };
    const plan = await files.planCommand(request, live);
    const outcome = await files.runCommand(request, plan, null, live);
    expect(outcome.exitCode).toBe(0);
    expect(readFileSync(join(s.original, 'direct.txt'), 'utf8')).toBe('recorded');
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const point = (await s.ws.checkpoints(s.sessionId)).checkpoints.find(
    (p) => p.runId === run && p.kind === 'before_run' && p.target === 'original',
  );
  assert(point?.manifestHash);
  writeFileSync(join(s.original, 'outside.txt'), 'external later write');
  const plan = await s.post(`${s.base}/checkpoints/plan`, {
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(plan.status).toBe(200);
  expect(await plan.json()).toMatchObject({
    target: 'original',
    files: [{ path: 'direct.txt' }],
    excludedCounts: { ambiguous: expect.any(Number), unfinished: 0 },
  });
  expect(readFileSync(join(s.original, 'outside.txt'), 'utf8')).toBe('external later write');
  const res = await s.bundle(run);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    source: 'direct',
    changes: {
      kind: 'direct_commands',
      incomplete: false,
      files: [
        { path: 'direct.txt', before: null, after: { mode: '100644', oid: expect.any(String) } },
      ],
    },
    restorePoint: {
      target: 'original',
      checkpointId: point.checkpointId,
      manifestHash: point.manifestHash,
    },
  });
});

it('rejects an unknown Run in the session and a running Run before returning finished evidence', async () => {
  const s = await setup();
  const holding = new Gate();
  try {
    const start = await s.start(() => holding.wait());
    const { runId } = await start.json();
    const foreign = await s.repo.createSession({ projectId: 'default', title: 'Other' });
    assert(foreign.ok);
    const wrong = await s.call(
      `${s.api}/sessions/${foreign.session.sessionId}/runs/${runId}/result-bundle`,
    );
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
    const result = await s.bundle(runId);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
  } finally {
    holding.open();
  }
});

it('returns a cancelled Run with its recorded change and never approves it by reading', async () => {
  const s = await setup();
  const atEdit = new Gate(),
    release = new Gate();
  const started = await s.start(async () => {
    writeFileSync(join(s.copy, 'partial.txt'), 'left by cancelled Run');
    atEdit.open();
    await release.wait();
  });
  const { runId } = await started.json();
  try {
    await atEdit.wait();
    const cancel = await s.post(`${s.api}/runs/auto/cmd_result_1/cancel`, {
      sessionId: s.sessionId,
      cancelCommandId: 'cancel_first',
    });
    expect(cancel.status).toBe(200);
  } finally {
    release.open();
  }
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    { timeout: 10000 },
  );
  await vi.waitFor(
    async () =>
      expect(await s.ws.runSnapshots(s.sessionId)).toContainEqual({
        runId,
        phase: 'end',
        tree: expect.any(String),
      }),
    { timeout: 10000 },
  );
  const res = await s.bundle(runId);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    status: 'cancelled',
    changes: { kind: 'snapshot', files: [{ path: 'partial.txt' }] },
  });
  expect(s.count('review_decisions')).toBe(0);
});

it('rejects a second apply with a fresh ID once the original is already at the reviewed end', async () => {
  const s = await setup();
  const run = await s.finishRun({ 'result.txt': 'new' });
  const command = await s.command(run);
  const first = await s.apply(command);
  expect(first.status).toBe(201);
  const stale = await s.apply({ ...command, operationId: 'second_attempt' });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'original_changed' },
  });
  const current = await s.apply(await s.command(run, 'fresh_review'));
  expect(current.status).toBe(409);
  expect(await current.json()).toMatchObject({
    error: { code: 'REVISION_CONFLICT', reason: 'nothing_to_apply' },
  });
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('keeps a write whose settlement was lost uncertain, without recording failure or writing again on retry', async () => {
  const s = await setup();
  const command = await s.command(await s.finishRun({ 'result.txt': 'new' }));
  s.db.exec(`CREATE TRIGGER fixture_lost_settlement BEFORE UPDATE OF outcome ON integration_files
    WHEN NEW.outcome='applied' BEGIN SELECT RAISE(ABORT,'lost settlement'); END`);
  const first = await s.apply(command);
  expect([201, 503]).toContain(first.status);
  expect(readFileSync(join(s.original, 'result.txt'), 'utf8')).toBe('new');
  s.db.exec('DROP TRIGGER fixture_lost_settlement');
  const retry = await s.apply(command);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({
    state: 'uncertain',
    approval: { decisionId: expect.any(String) },
    files: [{ path: 'result.txt', outcome: 'uncertain' }],
  });
  expect(s.count('review_decisions')).toBe(1);
  expect(s.count('integrations')).toBe(1);
});

it('uses the last confirmed state for successive applies, preserves original-only edits and reverts the actual preimage',async()=>{
  const s=await setup();
  const first=await s.finishRun({'base.txt':'B'});
  expect((await s.apply(await s.command(first,'apply_b'))).status).toBe(201);
  writeFileSync(join(s.original,'original-only.txt'),'mine');
  const later=await s.finishRun({'base.txt':'C'});
  const plan=await (await s.preview(first)).json();
  expect(plan.files).toMatchObject([{path:'base.txt',outcome:'apply',origins:expect.arrayContaining([expect.objectContaining({runId:later,relation:'later'})])}]);
  const cmd=await s.command(first,'apply_c');
  expect((await s.apply({...cmd,planDigest:'0'.repeat(64)})).status).toBe(409);
  const res=await s.apply(cmd);expect(res.status).toBe(201);const receipt=await res.json();
  expect(readFileSync(join(s.original,'base.txt'),'utf8')).toBe('C');
  const reversal=await s.post(s.base+'/integrations/apply_c/revert',{});
  expect(reversal.status).toBe(200);expect(await reversal.json()).toMatchObject({state:'reverted'});
  expect(readFileSync(join(s.original,'base.txt'),'utf8')).toBe('B');
  expect(readFileSync(join(s.original,'original-only.txt'),'utf8')).toBe('mine');
  expect(await (await s.get('/integrations/apply_c')).json()).toEqual(receipt);
});

it('keeps external mode and a new destination created at the mutation boundary',async()=>{
  const s=await setup(); const run=await s.finishRun({'base.txt':'changed','new.txt':'from copy'});
  const cmd=await s.command(run);io.beforeMutation=async(path)=>{
    if(path===join(s.original,'base.txt')) chmodSync(path,0o755);
    if(path===join(s.original,'new.txt')) writeFileSync(path,'external');
  };
  const receipt=await (await s.apply(cmd)).json();
  expect(receipt).toMatchObject({state:'conflict',files:[{path:'base.txt',outcome:'conflict'},{path:'new.txt',outcome:'conflict'}]});
  expect(readFileSync(join(s.original,'base.txt'),'utf8')).toBe('initial\n');
  expect(readFileSync(join(s.original,'new.txt'),'utf8')).toBe('external');
});

it('does not consent after a pre-admission disconnect, and records a checkpoint failure as unattempted',async()=>{
  const s=await setup();const cmd=await s.command(await s.finishRun({'private-name.txt':'draft'}));
  const gate=new Gate(), release=new Gate();io.beforeConsent=async()=>{gate.open();await release.wait()};
  const abort=new AbortController();const wait=s.apply(cmd,abort.signal).catch(()=>null);
  try { expect(await Promise.race([gate.wait().then(()=>true),wait.then(()=>false)])).toBe(true);
    abort.abort();await wait; } finally {release.open();io.beforeConsent=undefined;}
  s.db.exec("CREATE TRIGGER fixture_checkpoint BEFORE INSERT ON file_checkpoints WHEN NEW.kind='before_restore' BEGIN SELECT RAISE(ABORT,'private error'); END");
  const good=await s.apply({...cmd,operationId:'second_consent'});
  expect(good.status).toBe(201);expect(await good.json()).toMatchObject({state:'failed',beforeCheckpointId:null,files:[{outcome:'unattempted',reason:'checkpoint_failed'}]});
  expect(s.count('review_decisions')).toBe(1);expect((await s.get('/integrations/'+cmd.operationId)).status).toBe(404);
  const archive=await s.post(s.api+'/runs/'+cmd.scope.runId+'/export',{});
  expect(archive.status).toBe(200);const text=await archive.text();expect(text).not.toContain('private-name.txt');expect(text).not.toContain('private error');
});

it('shows an unapplied dependency inherited from a parent with the parent Run interval', async () => {
  const s = await setup();
  const parentRun = await s.finishRun({'inherited.txt':'parent work'});
  const opened = await s.post(s.base+'/sub-sessions',{commandId:'open_child',title:'child'});
  expect(opened.status).toBe(201); const {sessionId} = await opened.json();
  const child = await s.post(s.api+'/runs/auto',{schemaVersion:'0.1',commandId:'child_run',sessionId,brief:'Read the inherited file',choice:{modelProfile:'model-a'},mode:'mock',team:'none',permissionMode:'auto'});
  expect(child.status).toBe(201);const {runId} = await child.json();
  await vi.waitFor(()=>expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),{timeout:30000});
  const res=await s.call(s.api+'/sessions/'+sessionId+'/integration-plan?runId='+runId);
  expect(res.status).toBe(200); expect((await res.json()).files).toContainEqual(expect.objectContaining({path:'inherited.txt',outcome:'apply',origins:expect.arrayContaining([expect.objectContaining({kind:'run',runId:parentRun,relation:'inherited'})])}));
});

it('refuses original integration for an admitted review-derived target even when it has a conversation grant',async()=>{
  const s=await setup(); s.db.prepare('UPDATE work_sessions SET permission_review_copy=1 WHERE id=?').run(s.sessionId);
  const id=await s.finishRun({'review.txt':'review'});
  expect((await s.preview(id)).status).toBe(403);
  const target=(await s.ws.readDocument(s.sessionId,'base.txt')).target;
  const res=await s.apply({operationId:'review_apply',scope:{kind:'whole_copy',runId:id},target,copyTree:'a'.repeat(40),originalsHash:'0'.repeat(64),planDigest:'0'.repeat(64)});
  expect(res.status).toBe(403);expect(s.count('integrations')).toBe(0);
});

it('keeps a replaced copy out of a historical result even when all bytes match',async()=>{
  const s=await setup();const run=await s.finishRun({'old.txt':'result'});
  const cmd=await s.command(run);await s.ws.removeWorktree(s.sessionId,cmd.target.copyGeneration);await s.ws.createWorktree(s.sessionId);
  writeFileSync(join(s.copy,'old.txt'),'result');
  const res=await s.bundle(run);expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({target:{copyGeneration:cmd.target.copyGeneration}});
  expect((await s.preview(run)).status).toBe(409);
});
