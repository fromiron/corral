import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, probeServer, RestCorralRepository, WorkspacesApi } from '@corral/client';
import { SCHEMA_VERSION } from '@corral/contracts';
import {
  InProcessTransport,
  SESSION_ADVISOR_ID,
  waitForProjection,
  withSessionAdvisor,
} from '@corral/core';
import { Gate, linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { crew } from './fixtures/branch-crew.ts';

// Checkpoint restore on a local host works whenever no agent run writes (workbench.md 공유 개발
// 모드), through the same gate the route uses; its expected-tree check stays. A server without
// sharing refuses it while a task holds the copy, with the refusal's own code (api-contract.md 오류).
vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** A trusted session copy with a checkpoint before an edit, and a task running in it. */
async function setup(shares: boolean, agents = new ScriptedAgentAdapter({ turns: 1 })) {
  const root = mkdtempSync(join(tmpdir(), 'corral-shared-restore-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  writeFileSync(
    join(original, 'package.json'),
    JSON.stringify({ scripts: { serve: 'node server.cjs' } }),
  );
  writeFileSync(
    join(original, 'server.cjs'),
    "const s=require('http').createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>console.log('READY '+s.address().port));\n",
  );
  execFileSync('git', ['add', '.'], { cwd: original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: original,
  });
  const token = 'shared-copy-restore-fixture-0123456789ab';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents,
    port: 0,
    allowSharedDevelopment: shares,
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
  await workspaces.bind('default', original);
  await workspaces.configure('default', { trusted: true });
  const created = await repository.createSession({ projectId: 'default', title: 'Restore' });
  assert(created.ok);
  const sessionId = created.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const checkpoint = await workspaces.captureCheckpoint(sessionId, {
    checkpointId: 'before_edit',
    label: 'Before the edit',
  });
  const document = await workspaces.readDocument(sessionId, 'a.txt');
  expect(
    await workspaces.changeDocument(sessionId, {
      operationId: 'edit',
      kind: 'save',
      target: document.target,
      path: 'a.txt',
      baseHash: hash('one\n'),
      text: 'two\n',
      editVersion: 1,
    }),
  ).toMatchObject({ state: 'succeeded' });
  await workspaces.startTask(sessionId, {
    operationId: 'dev',
    target: document.target,
    script: 'serve',
  });
  const plan = await workspaces.planCheckpointRestore(
    sessionId,
    checkpoint.checkpointId,
    checkpoint.manifestHash ?? '',
  );
  return {
    coordinator: server.coordinator,
    workspaces,
    sessionId,
    plan,
    health: await probeServer({ baseUrl: server.url }),
    call,
    url: server.url,
  };
}

it('restores a checkpoint over HTTP while a task runs, and still refuses a stale expected tree', async () => {
  const { workspaces, sessionId, plan, health } = await setup(true);
  // The host says it shares the copy, as the screen reads it (api-contract.md /health).
  expect(health).toMatchObject({ sharedDevelopment: true });
  expect(
    await workspaces.restoreCheckpoint(sessionId, {
      operationId: 'restore',
      checkpointId: plan.checkpointId,
      manifestHash: plan.manifestHash,
      expectedTree: plan.expectedTree,
    }),
  ).toMatchObject({ state: 'applied' });
  expect((await workspaces.readDocument(sessionId, 'a.txt')).content).toEqual({
    kind: 'text',
    text: 'one\n',
  });
  // The plan's tree is now stale: the copy moved under the restore.
  await expect(
    workspaces.restoreCheckpoint(sessionId, {
      operationId: 'restore_stale',
      checkpointId: plan.checkpointId,
      manifestHash: plan.manifestHash,
      expectedTree: plan.expectedTree,
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await workspaces.stopTask(sessionId, 'dev');
});

it('a server without sharing refuses the restore while a task holds the copy, keeping the refusal code', async () => {
  const { workspaces, sessionId, plan, health } = await setup(false);
  expect(health).toMatchObject({ sharedDevelopment: false });
  await expect(
    workspaces.restoreCheckpoint(sessionId, {
      operationId: 'restore',
      checkpointId: plan.checkpointId,
      manifestHash: plan.manifestHash,
      expectedTree: plan.expectedTree,
    }),
  ).rejects.toMatchObject({
    code: 'RUN_ALREADY_ACTIVE',
    // The refusal names what holds the copy (api-contract.md 오류).
    owner: { kind: 'task', id: 'dev', sessionId, state: 'active' },
  });
  await workspaces.stopTask(sessionId, 'dev');
});

it('a sharing host refuses the restore while an agent run writes the copy, naming the run', async () => {
  const hold = new Gate();
  cleanups.push(async () => hold.open());
  const { workspaces, sessionId, plan, call, url } = await setup(
    true,
    new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      beforeReply: () => hold.wait(),
      reply: () => 'Done.',
    }),
  );
  const started = await call(`${url}/api/v1/runs/auto`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
      team: 'none',
      commandId: 'cmd_writer',
      sessionId,
      brief: 'Edit a.txt',
    }),
  });
  const { runId } = (await started.json()) as { runId: string };
  expect(runId).toEqual(expect.any(String));
  const restore = () =>
    workspaces.restoreCheckpoint(sessionId, {
      operationId: 'restore_held',
      checkpointId: plan.checkpointId,
      manifestHash: plan.manifestHash,
      expectedTree: plan.expectedTree,
    });
  // The run holds the copy as a writer once it has started; the task beside it does not.
  await expect
    .poll(() =>
      restore().then(
        () => 'restored',
        (error: { code?: string; owner?: unknown }) => ({ code: error.code, owner: error.owner }),
      ),
    )
    .toEqual({
      code: 'RUN_ALREADY_ACTIVE',
      owner: { kind: 'run', id: runId, sessionId, state: 'active' },
    });
  hold.open();
  await workspaces.stopTask(sessionId, 'dev');
});

it('materializes a selected branch over HTTP while the Join stays open and fences a shared writer', async () => {
  const { call, url, sessionId, coordinator, workspaces } = await setup(true);
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'split_crew',
    definition: crew(),
    sessionId,
    mode: 'mock',
  });
  assert(runId, JSON.stringify(receipt));
  const waiting = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'failed' || Object.values(p.approvals).some((a) => a.joinWorktrees),
  );
  const approval = Object.values(waiting.approvals).find((a) => a.joinWorktrees);
  assert(approval?.joinWorktrees);
  expect(approval.joinWorktrees).toMatchObject({ mergeStatus: 'clean', canApply: false });
  const base = url + '/api/v1/runs/' + runId;
  const post = (path: string, body: unknown) =>
    call(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const endpoint =
    '/join-worktrees/' + approval.joinWorktrees.splitActivationId + '/materialize-branches';
  const made = async () => (await call(base + '/join-branches')).json();
  expect(await made()).toEqual({ branches: [] });
  const response = await post(endpoint, { armIndices: [1] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    branches: [{ armIndex: 1, branch: expect.stringContaining(runId) }],
  });
  expect(await made()).toEqual({
    branches: [
      {
        splitActivationId: approval.joinWorktrees.splitActivationId,
        armIndex: 1,
        branch: expect.stringContaining(runId),
      },
    ],
  });
  expect(coordinator.getSnapshot(runId).projection.approvals[approval.approvalId]?.status).toBe(
    'pending',
  );
  const choose = (routeId: string, commandId: string) =>
    post('/commands', {
      schemaVersion: '0.1',
      runId,
      commandId,
      type: 'resolve_approval',
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: approval.approvalId,
        decision: 'approve',
        routeId,
        subjectVersionId: approval.subjectVersionIds[0],
      },
    });
  const blocked = await (await choose('apply_and_continue', 'apply_busy')).json();
  expect(blocked).toMatchObject({ status: 'rejected', error: { code: 'REVISION_CONFLICT' } });
  expect(coordinator.getReceipt(runId, 'apply_busy')).toEqual(blocked);
  await workspaces.stopTask(sessionId, 'dev');
  expect(await (await choose('continue_without_apply', 'no_apply')).json()).toMatchObject({
    status: 'applied',
  });
  await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  expect((await post(endpoint, {})).status).toBe(404);
});

it.each(['continue_without_apply', 'apply_and_continue'] as const)(
  'lends the copy between Outrider reviews and resumes the isolated Join with %s',
  async (routeId) => {
    const manualMerge = routeId === 'continue_without_apply';
    const finishReview = new Gate();
    cleanups.push(async () => finishReview.open());
    const agents = new ScriptedAgentAdapter({
      turns: 1,
      beforeReply: async (_turn, input) => {
        if (input.assignment.kind === 'advisor') await finishReview.wait();
      },
      script: async (input, host) => {
        if (input.nodeId === 'a1' || (manualMerge && input.nodeId === 'b')) {
          await host.invokeTool({ name: 'read_file', args: { path: 'a.txt' } });
          await host.invokeTool({
            name: 'write_file',
            args: { path: 'a.txt', text: `${input.nodeId}\n` },
          });
        }
        return null;
      },
    });
    const { call, url, sessionId, coordinator, workspaces } = await setup(false, agents);
    await workspaces.stopTask(sessionId, 'dev');
    const transport = new InProcessTransport(coordinator);
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'split_crew_single',
      definition: withSessionAdvisor(crew(), { modelProfile: 'model-a' }, ['start', 'after']),
      sessionId,
      mode: 'mock',
    });
    assert(runId, JSON.stringify(receipt));
    const waiting = await waitForProjection(
      transport,
      runId,
      (p) => p.status === 'failed' || Object.values(p.approvals).some((a) => a.joinWorktrees),
    );
    const approval = Object.values(waiting.approvals).find((a) => a.joinWorktrees);
    assert(approval?.joinWorktrees);
    expect(approval.joinWorktrees).toMatchObject(
      manualMerge
        ? { mergeStatus: 'conflict', conflictFiles: ['a.txt'] }
        : { mergeStatus: 'clean', canApply: true },
    );
    const advisor = Object.values(waiting.executions).find((e) => e.nodeId === SESSION_ADVISOR_ID);
    assert(advisor);
    expect(advisor.status).toBe('active');
    const { target } = await workspaces.readDocument(sessionId, 'a.txt');
    const save = (operationId: string) =>
      workspaces.changeDocument(sessionId, {
        operationId,
        kind: 'save',
        target,
        path: 'a.txt',
        baseHash: hash('two\n'),
        text: 'merged\n',
        editVersion: 2,
      });
    await expect(save('during_review')).rejects.toMatchObject({
      status: 409,
      code: 'RUN_ALREADY_ACTIVE',
      owner: { kind: 'run', id: runId },
    });
    finishReview.open();
    await waitForProjection(
      transport,
      runId,
      (p) => p.executions[advisor.executionId]?.waitingOn?.reasonCode === 'advisor_between_reviews',
    );
    if (manualMerge) expect(await save('merge_by_hand')).toMatchObject({ state: 'succeeded' });
    expect((await workspaces.readDocument(sessionId, 'a.txt')).writable).toBe(true);
    await workspaces.startTask(sessionId, {
      operationId: 'dev_beside_join',
      target,
      script: 'serve',
    });
    expect((await workspaces.readDocument(sessionId, 'a.txt')).writable).toBe(false);
    const http = new HttpSseTransport({ baseUrl: url, fetch: call });
    const [subjectVersionId] = approval.subjectVersionIds;
    assert(subjectVersionId);
    const choose = (commandId: string) =>
      http.sendCommand({
        schemaVersion: '0.1',
        runId,
        commandId,
        type: 'resolve_approval',
        expectedControlRevision: waiting.controlRevision,
        payload: {
          approvalId: approval.approvalId,
          decision: 'approve',
          routeId,
          subjectVersionId,
        },
      });
    expect(await choose('while_task_runs')).toMatchObject({
      status: 'rejected',
      error: { code: manualMerge ? 'RUN_ALREADY_ACTIVE' : 'REVISION_CONFLICT' },
    });
    await workspaces.stopTask(sessionId, 'dev_beside_join');
    expect(await choose('after_task_ends')).toMatchObject({ status: 'applied' });
    const ended = await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    expect(ended.output?.nodeId).toBe('output');
    expect(ended.executions[advisor.executionId]?.status).toBe('succeeded');
    expect((await workspaces.readDocument(sessionId, 'a.txt')).content).toEqual({
      kind: 'text',
      text: manualMerge ? 'merged\n' : 'a1\n',
    });
  },
);

function parallelWriterCrew() {
  const graph = linearCorral(['entry', 'split', 'arm_a', 'arm_b', 'reader', 'writer', 'after']);
  for (const node of graph.nodes)
    if (node.type === 'agent' && node.invocation !== 'observer')
      node.inputBindings = [{ kind: 'run_input', name: 'brief' }];
  graph.roles.find((role) => role.id === 'writer_role')?.allowedWorkTools.push('write_file');
  graph.nodes.push(
    { id: 'inner', type: 'join', label: 'Isolated', policy: 'all', branchWorktrees: 'isolated' },
    { id: 'outer', type: 'join', label: 'Outer', policy: 'all' },
  );
  graph.controlEdges = [
    ['entry', 'split'],
    ['entry', 'reader'],
    ['split', 'arm_a'],
    ['split', 'arm_b'],
    ['arm_a', 'inner'],
    ['arm_b', 'inner'],
    ['inner', 'outer'],
    ['reader', 'writer'],
    ['writer', 'outer'],
    ['outer', 'after'],
    ['after', 'output'],
  ].map(([source, target], index) => ({
    id: 'e' + index,
    source: source!,
    target: target!,
    sourcePort: 'out',
    targetPort: 'in',
  }));
  return graph;
}

it('lends nothing while another step of the same run is still alive on the session copy', async () => {
  const readerMayFinish = new Gate();
  cleanups.push(async () => readerMayFinish.open());
  const { sessionId, coordinator, workspaces } = await setup(
    false,
    new ScriptedAgentAdapter({
      turns: 1,
      beforeReply: async (_turn, input) => {
        if (input.nodeId === 'reader') await readerMayFinish.wait();
      },
    }),
  );
  await workspaces.stopTask(sessionId, 'dev');
  const graph = parallelWriterCrew();
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'split_beside_writer',
    definition: graph,
    sessionId,
    mode: 'mock',
  });
  assert(runId, JSON.stringify(receipt));
  const waiting = await waitForProjection(
    transport,
    runId,
    (p) =>
      p.status === 'failed' ||
      (p.status === 'awaiting_user' && Object.values(p.approvals).some((a) => a.joinWorktrees)),
  );
  expect(waiting.status).toBe('awaiting_user');
  const document = await workspaces.readDocument(sessionId, 'a.txt');
  const save = (operationId: string) =>
    workspaces.changeDocument(sessionId, {
      operationId,
      kind: 'save',
      target: document.target,
      path: 'a.txt',
      baseHash: hash('two\n'),
      text: 'merged\n',
      editVersion: 2,
    });
  // The reader is still running, and the writer after it would write beside the person.
  await expect(save('while_reader_runs')).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
  readerMayFinish.open();
  // Once only the Join is left, the copy is lent.
  await expect
    .poll(
      () =>
        save('after_steps_end').then(
          (operation) => operation.state,
          (error: { code?: string }) => error.code,
        ),
      { timeout: 10_000 },
    )
    .toBe('succeeded');
});

it('keeps the copy reserved while a sibling writer can resume at a breakpoint', async () => {
  const { sessionId, coordinator, workspaces } = await setup(false);
  await workspaces.stopTask(sessionId, 'dev');
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'sibling_breakpoint',
    definition: parallelWriterCrew(),
    breakpoints: ['writer'],
    sessionId,
    mode: 'mock',
  });
  assert(runId, JSON.stringify(receipt));
  const waiting = await waitForProjection(transport, runId, (p) => {
    const pending = Object.values(p.approvals).filter((a) => a.status === 'pending');
    return (
      p.status === 'failed' ||
      (pending.some((a) => a.joinWorktrees) && pending.some((a) => a.kind === 'breakpoint'))
    );
  });
  expect(waiting.status).toBe('awaiting_user');
  const breakpoint = Object.values(waiting.approvals).find((a) => a.kind === 'breakpoint');
  assert(breakpoint?.subjectVersionIds[0]);
  const { target } = await workspaces.readDocument(sessionId, 'a.txt');
  await expect(
    workspaces.startTask(sessionId, {
      operationId: 'beside_breakpoint',
      target,
      script: 'serve',
    }),
  ).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE', owner: { kind: 'run', id: runId } });
  expect(
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'continue_writer',
      runId,
      type: 'resolve_approval',
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: breakpoint.approvalId,
        decision: 'approve',
        subjectVersionId: breakpoint.subjectVersionIds[0],
      },
    }),
  ).toMatchObject({ status: 'applied' });
  expect(coordinator.lendsSessionCopy(runId)).toBe(false);
  await waitForProjection(transport, runId, (p) =>
    Object.values(p.executions).some((e) => e.nodeId === 'writer' && e.status === 'succeeded'),
  );
  expect(
    await workspaces.startTask(sessionId, {
      operationId: 'after_breakpoint',
      target,
      script: 'serve',
    }),
  ).toMatchObject({ state: 'running' });
});

it('lends while both isolated Joins wait and fences each decision until the person releases the copy', async () => {
  const { sessionId, coordinator, workspaces } = await setup(false);
  await workspaces.stopTask(sessionId, 'dev');
  const graph = parallelWriterCrew();
  const writer = graph.nodes.find((node) => node.id === 'writer');
  assert(writer?.type === 'agent');
  graph.nodes.push(
    { ...writer, id: 'other_writer' },
    { id: 'second', type: 'join', label: 'Second', policy: 'all', branchWorktrees: 'isolated' },
  );
  graph.controlEdges.find((edge) => edge.source === 'writer')!.target = 'second';
  for (const [source, target] of [
    ['reader', 'other_writer'],
    ['other_writer', 'second'],
    ['second', 'outer'],
  ] as const)
    graph.controlEdges.push({
      id: source + target,
      source,
      target,
      sourcePort: 'out',
      targetPort: 'in',
    });
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'two_joins',
    definition: graph,
    sessionId,
    mode: 'mock',
  });
  assert(runId, JSON.stringify(receipt));
  const waiting = await waitForProjection(
    transport,
    runId,
    (p) =>
      p.status === 'failed' ||
      Object.values(p.approvals).filter((a) => a.joinWorktrees && a.status === 'pending').length ===
        2,
  );
  expect(waiting.status).toBe('awaiting_user');
  const joins = Object.values(waiting.approvals).filter((a) => a.joinWorktrees);
  const { target } = await workspaces.readDocument(sessionId, 'a.txt');
  await workspaces.startTask(sessionId, { operationId: 'beside_both', target, script: 'serve' });
  const choose = (join: (typeof joins)[number], commandId: string) =>
    transport.sendCommand({
      schemaVersion: '0.1',
      type: 'resolve_approval',
      commandId,
      runId,
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: join.approvalId,
        decision: 'approve',
        routeId: 'continue_without_apply',
        subjectVersionId: join.subjectVersionIds[0]!,
      },
    });
  for (const join of joins)
    expect(await choose(join, 'held_' + join.approvalId)).toMatchObject({
      status: 'rejected',
      error: { code: 'RUN_ALREADY_ACTIVE' },
    });
  await workspaces.stopTask(sessionId, 'beside_both');
  for (const join of joins)
    expect(await choose(join, 'released_' + join.approvalId)).toMatchObject({ status: 'applied' });
  await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
});
