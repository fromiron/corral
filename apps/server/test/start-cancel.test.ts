import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queuedSessionCommandId, queueSubmissionRevision } from '@corral/core';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { type CorralServer, startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-start-cancel-'));
  const workspace = join(root, 'workspace');
  mkdirSync(join(workspace, '.corral-state'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral-state', 'config.json'),
    JSON.stringify({ schemaVersion: '0.1', modelProfiles: FAKE_PROFILES }),
  );
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  let releaseWorker = () => {};
  const workerGate = new Promise<void>((resolve) => {
    releaseWorker = resolve;
  });
  fake.live.agents = () => new ScriptedAgentAdapter({ turns: 1, beforeReply: () => workerGate });
  const token = 'test-bootstrap-token-0123456789abcdef';
  const open = () =>
    startCorralServer({
      workspace,
      port: 0,
      bootstrapToken: token,
      worktreeRoot: join(root, 'worktrees'),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      live: fake.live,
    });
  let server: CorralServer = await open();
  let releaseBaseline = () => {};
  cleanup.push(async () => {
    releaseBaseline();
    releaseWorker();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const authenticate = () =>
    fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
  let login = await authenticate();
  const json = async (path: string, body: unknown) => {
    const response = await fetch(`${server.url}/api/v1${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
        'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
        origin: server.url,
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const created = await json('/sessions', { projectId: 'default', title: 'Cancel a start' });
  const sessionId = created.body.session.sessionId as string;
  const request = (commandId: string) => ({
    schemaVersion: '0.1',
    commandId,
    sessionId,
    brief: 'Answer the short question.',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
  });
  const holdBaseline = () => {
    const entered = new Gate(),
      release = new Gate();
    const original = WorkspaceService.prototype.currentTree;
    const hold = vi
      .spyOn(WorkspaceService.prototype, 'currentTree')
      .mockImplementationOnce(async function (this: WorkspaceService, sid, isolation) {
        entered.open();
        await release.wait();
        return original.call(this, sid, isolation);
      });
    releaseBaseline = () => {
      release.open();
      hold.mockRestore();
    };
    return { entered: entered.wait(), release: () => releaseBaseline() };
  };
  const cancel = (commandId: string, targetSession = sessionId, cancelCommandId = 'cmd_cancel') =>
    json(`/runs/${commandId}/cancel`, { sessionId: targetSession, cancelCommandId });
  const queued = (commandId: string) => ({
    intent: 'queue' as const,
    text: 'Review the diff',
    state: 'queued' as const,
    commandId,
    start: { choice: { modelProfile: 'model-a' }, mode: 'live' as const },
  });
  const withdraw = (entry: ReturnType<typeof queued>, targetSession = sessionId) =>
    json(`/runs/${entry.commandId}/cancel`, {
      sessionId: targetSession,
      cancelCommandId: 'cmd_withdraw',
      queueRevision: queueSubmissionRevision(targetSession, entry),
    });
  return {
    get server() {
      return server;
    },
    fake,
    json,
    request,
    sessionId,
    cancel,
    queued,
    withdraw,
    holdBaseline,
    releaseWorker,
    async restart() {
      await server.close();
      server = await open();
      login = await authenticate();
    },
  };
}

it('a queue withdrawal before save survives restart and only fences the original session', async () => {
  const s = await setup();
  const entry = s.queued('cmd_queue_late');
  expect((await s.withdraw(entry)).body).toEqual({
    queue: 'withdrawn',
    start: null,
    cancellation: null,
  });
  await s.restart();
  expect((await s.json(`/sessions/${s.sessionId}/entries`, entry)).status).toBe(409);
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
  const other = await s.json('/sessions', { projectId: 'default', title: 'Other' });
  const saved = await s.json(`/sessions/${other.body.session.sessionId}/entries`, entry);
  expect(saved.status).toBe(201);
  await expect
    .poll(() => s.server.coordinator.listRuns()[0]?.sessionId)
    .toBe(other.body.session.sessionId);
});

it('withdraws only the unchanged queue item and fences a late manual start', async () => {
  const s = await setup();
  const before = await s.json('/runs', s.request('cmd_busy'));
  const entry = s.queued('cmd_queue_saved');
  const path = `/sessions/${s.sessionId}/entries`;
  expect((await s.json(path, entry)).status).toBe(201);
  expect((await s.withdraw({ ...entry, text: 'Another version' })).status).toBe(409);
  expect(s.server.coordinator.startResult(entry.commandId)).toBeNull();
  const first = await s.withdraw(entry);
  expect(first.body).toEqual({ queue: 'withdrawn', start: null, cancellation: null });
  expect((await s.withdraw(entry)).body).toEqual(first.body);
  const other = await s.json(path, s.queued('cmd_queue_kept'));
  expect(other.body.session.entries).toMatchObject([
    { state: 'dismissed', dismissal: { by: 'person', reason: 'removed' } },
    { state: 'queued' },
  ]);
  expect((await s.json('/runs', s.request(entry.commandId))).body.receipt.status).toBe('cancelled');
  expect(s.server.coordinator.listRuns()).toMatchObject([
    { runId: before.body.runId, status: 'running' },
  ]);
});

it('a queue withdrawal during automatic preparation fences the pending start', async () => {
  const s = await setup();
  const entry = s.queued('cmd_queue_preparing');
  const baseline = s.holdBaseline();
  expect((await s.json(`/sessions/${s.sessionId}/entries`, entry)).status).toBe(201);
  await baseline.entered;
  expect((await s.withdraw(entry)).body.queue).toBe('withdrawn');
  baseline.release();
  expect(s.server.coordinator.startResult(entry.commandId)?.receipt.status).toBe('cancelled');
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
});

it('a queue withdrawal after automatic start returns that run without stopping it', async () => {
  const s = await setup();
  const entry = s.queued('cmd_queue_started');
  expect((await s.json(`/sessions/${s.sessionId}/entries`, entry)).status).toBe(201);
  await expect.poll(() => s.server.coordinator.listRuns()[0]?.status).toBe('running');
  const runId = s.server.coordinator.listRuns()[0]!.runId;
  expect((await s.withdraw(entry)).body).toMatchObject({
    queue: 'started',
    start: { runId },
    cancellation: null,
  });
  expect(s.server.coordinator.listRuns()).toMatchObject([{ runId, status: 'running' }]);
});

it('acknowledges cancellation before a pending baseline returns and starts no run', async () => {
  const s = await setup();
  const baseline = s.holdBaseline();
  const start = s.json('/runs', s.request('cmd_pending'));
  await baseline.entered;
  const pending = s.cancel('cmd_pending');
  let answered = false;
  void pending.then(() => {
    answered = true;
  });
  await vi.waitFor(() => expect(answered).toBe(true));
  const cancelled = await pending;
  expect(cancelled.status).toBe(200);
  expect(cancelled.body).toEqual({ start: null, cancellation: null });
  baseline.release();
  expect((await start).body.receipt.status).toBe('cancelled');
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
});

it('returns the committed start and cancels its live run through a stop command', async () => {
  const s = await setup();
  const started = await s.json('/runs', s.request('cmd_committed'));
  expect(started.status).toBe(201);
  const cancelled = await s.cancel('cmd_committed');
  expect(cancelled.status).toBe(200);
  expect(cancelled.body.start).toEqual(started.body);
  expect(cancelled.body.cancellation.runId).toBe(started.body.runId);
  expect(cancelled.body.cancellation.error).toBeUndefined();
  s.releaseWorker();
  await expect.poll(() => s.server.coordinator.listRuns()[0]?.status).toBe('cancelled');
  const again = await s.cancel('cmd_committed');
  expect(again.body.start).toEqual(cancelled.body.start);
  expect(again.body.cancellation.commandId).toBe(cancelled.body.cancellation.commandId);
  expect(again.body.cancellation.error).toBeUndefined();
  expect(s.server.coordinator.listRuns()).toHaveLength(1);
});

it('a concurrent resend shares the pending start and its cancellation', async () => {
  const s = await setup();
  const baseline = s.holdBaseline();
  const request = s.request('cmd_shared');
  const first = s.json('/runs', request);
  await baseline.entered;
  const second = s.json('/runs', request);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const cancelling = s.cancel('cmd_shared');
  await vi.waitFor(() =>
    expect(s.server.coordinator.startResult('cmd_shared')?.receipt.status).toBe('cancelled'),
  );
  baseline.release();
  expect((await cancelling).status).toBe(200);
  const results = await Promise.all([first, second]);
  expect(results.map((r) => r.body.receipt.status)).toEqual(['cancelled', 'cancelled']);
  expect(s.fake.seen.hostRequests).toHaveLength(0);
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
});

it('a different session cannot cancel another session pending start', async () => {
  const s = await setup();
  const other = await s.json('/sessions', { projectId: 'default', title: 'Other' });
  const baseline = s.holdBaseline();
  const start = s.json('/runs', s.request('cmd_scoped'));
  await baseline.entered;
  expect((await s.cancel('cmd_scoped', other.body.session.sessionId)).status).toBe(404);
  expect(s.server.coordinator.startResult('cmd_scoped')).toBeNull();
  baseline.release();
  expect((await start).body.runId).toBeTruthy();
});

it('a cancellation arriving before its POST fences that late request', async () => {
  const s = await setup();
  expect((await s.cancel('cmd_late')).body).toEqual({ start: null, cancellation: null });
  const late = await s.json('/runs', s.request('cmd_late'));
  expect(late.status).toBe(200);
  expect(late.body.receipt.status).toBe('cancelled');
  expect(s.fake.seen.hostRequests).toHaveLength(0);
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
});

it('a different session cannot cancel a committed run', async () => {
  const s = await setup();
  const started = await s.json('/runs', s.request('cmd_committed_scope'));
  const other = await s.json('/sessions', { projectId: 'default', title: 'Other' });
  expect((await s.cancel('cmd_committed_scope', other.body.session.sessionId)).status).toBe(404);
  expect(s.server.coordinator.listRuns()[0]?.runId).toBe(started.body.runId);
  expect(s.server.coordinator.listRuns()[0]?.status).toBe('running');
});

it('an already finished run still returns its original start without a new cancellation', async () => {
  const s = await setup();
  s.releaseWorker();
  const started = await s.json('/runs', s.request('cmd_finished'));
  await expect.poll(() => s.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  expect((await s.cancel('cmd_finished')).body).toEqual({
    start: started.body,
    cancellation: null,
  });
});

it('a start receipt cannot masquerade as its cancellation receipt', async () => {
  const s = await setup();
  await s.json('/runs', s.request('cmd_distinct'));
  expect((await s.cancel('cmd_distinct', s.sessionId, 'cmd_distinct')).status).toBe(400);
  expect(s.server.coordinator.listRuns()[0]?.status).toBe('running');
});

it('a reused control ID cannot return a pause receipt as cancellation', async () => {
  const s = await setup();
  const started = await s.json('/runs', s.request('cmd_control_collision'));
  s.server.coordinator.submit({
    schemaVersion: '0.1',
    runId: started.body.runId,
    commandId: 'cmd_control_taken',
    type: 'pause',
    payload: { scope: 'run' },
  });
  const cancelled = await s.cancel('cmd_control_collision', s.sessionId, 'cmd_control_taken');
  expect(cancelled.body.cancellation.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(s.server.coordinator.listRuns()[0]?.status).not.toBe('cancelling');
});

it('a pre-start cancellation still applies when a delayed start arrives', async () => {
  const s = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let status: number | undefined;
    const cancelled = s.cancel('cmd_expired').then((response) => {
      status = response.status;
    });
    await vi.waitFor(() => expect(status).toBe(200));
    await cancelled;
    vi.advanceTimersByTime(30_001);
  } finally {
    vi.useRealTimers();
  }
  const late = await s.json('/runs', s.request('cmd_expired'));
  expect(late.body.receipt.status).toBe('cancelled');
  expect(late.body.runId).toBeNull();
  expect(s.fake.seen.hostRequests).toHaveLength(0);
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
});

it('a pre-start cancellation survives restart and remains session scoped', async () => {
  const s = await setup();
  expect((await s.cancel('cmd_restart')).status).toBe(200);
  await s.restart();
  const late = await s.json('/runs', s.request('cmd_restart'));
  expect(late.body.receipt.status).toBe('cancelled');
  expect(late.body.runId).toBeNull();
  expect(s.fake.seen.hostRequests).toHaveLength(0);
  expect(s.server.coordinator.listRuns()).toHaveLength(0);
  const other = await s.json('/sessions', { projectId: 'default', title: 'Other' });
  expect((await s.cancel('cmd_restart', other.body.session.sessionId)).status).toBe(404);
});

it('coalesces two tabs starting one queued item and refuses a conflicting snapshot without another run', async () => {
  const s = await setup();
  const commandId = queuedSessionCommandId(s.sessionId, {
    entryId: 'entry_shared',
    intent: 'queue',
    text: 'Answer the short question.',
    state: 'queued',
    createdAt: '2026-10-29T00:00:00Z',
    runId: null,
    executionId: null,
    detail: null,
  });
  const baseline = s.holdBaseline();
  const first = s.json('/runs', s.request(commandId));
  await baseline.entered;
  const second = s.json('/runs', s.request(commandId));
  const conflicting = await s.json('/runs', {
    ...s.request(commandId),
    choice: { modelProfile: 'model-b' },
  });
  expect(conflicting.status).toBe(409);
  expect(conflicting.body.receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
  baseline.release();
  const [started, repeated] = await Promise.all([first, second]);
  expect(started.body.runId).toBeTruthy();
  expect(repeated.body.runId).toBe(started.body.runId);
  s.releaseWorker();
  await vi.waitFor(() =>
    expect(
      s.server.coordinator.listRuns().find((run) => run.runId === started.body.runId)?.status,
    ).toBe('succeeded'),
  );
  const late = await s.json('/runs', s.request(commandId));
  expect(late.body.runId).toBe(started.body.runId);
  expect(s.server.coordinator.listRuns()).toHaveLength(1);
});
