import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspacesApi } from '@corral/client';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { startCorralServer } from '../src/index.ts';

const disposals: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of disposals.splice(0).reverse()) await close();
});
const base = {
  title: 'Review',
  projectId: 'default',
  timezone: 'UTC',
  rule: { kind: 'interval', everyMs: 60_000 },
  request: { brief: 'Summarize the notes.', choice: { modelProfile: 'simulated' }, mode: 'mock' },
};
async function setup(question = false) {
  const root = mkdtempSync(join(tmpdir(), 'corral-scheduled-api-')),
    original = join(root, 'original');
  disposals.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(original);
  writeFileSync(join(original, 'setup.cjs'), "require('node:fs').writeFileSync('ran-setup', 'ok')");
  const git = (...args: string[]) => execFileSync('git', ['-C', original, ...args]);
  git('init', '-q');
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'initial',
  );
  const clock = new FakeClock(),
    ids = new SequentialIdFactory(),
    token = 'schedule_fixture_0123456789abcdef';
  const questionRequested = new Gate();
  const open = () =>
    startCorralServer({
      workspace: join(root, 'state'),
      worktreeRoot: join(root, 'copies'),
      bootstrapToken: token,
      clock,
      timers: clock,
      ids,
      port: 0,
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        appendNotes: false,
        ...(question
          ? {
              script: async (_input, host) => {
                const outcome = host.invokeTool({
                  name: 'ask_user',
                  args: {
                    key: 'format',
                    questions: [{ id: 'style', kind: 'text', prompt: 'Which style?' }],
                  },
                });
                questionRequested.open();
                await outcome;
                return { outcome: 'cancelled' };
              },
            }
          : {}),
      }),
    });
  let server = await open();
  disposals.push(() => server.close());
  const connect = async () => {
    const r = await fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return {
      origin: server.url,
      cookie: r.headers.get('set-cookie')!.split(';')[0]!,
      'x-corral-csrf': r.headers.get('x-corral-csrf')!,
    };
  };
  let headers = await connect();
  const auth: typeof fetch = (url, init = {}) =>
    fetch(url, {
      ...init,
      headers: { ...headers, ...Object.fromEntries(new Headers(init.headers)) },
    });
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const res = await auth(server.url + '/api/v1' + path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const ok = async (path: string, method = 'GET', body?: unknown) => {
    const r = await call(path, method, body);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body;
  };
  const files = new WorkspacesApi({ baseUrl: server.url, fetch: auth });
  await files.bind('default', original);
  await files.configure('default', { trusted: true });
  return {
    root,
    original,
    clock,
    files,
    ok,
    call,
    questionRequested,
    get server() {
      return server;
    },
    reopen: async () => {
      await server.close();
      server = await open();
      headers = await connect();
    },
    finish: (id: string) =>
      waitForProjection(new InProcessTransport(server.coordinator), id, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      ),
  };
}

it('publishes fresh worktrees only for accepted runs and records the current policy, original request and history across reopen', async () => {
  const s = await setup();
  const sc = await s.ok('/schedules', 'POST', base);
  expect(sc).toMatchObject({
    enabled: true,
    revision: 1,
    destination: { kind: 'new', target: 'worktree' },
  });
  const path = '/schedules/' + sc.id;
  const first = await s.ok(path + '/run', 'POST', { commandId: 'first_fire', expectedRevision: 1 });
  expect(first).toMatchObject({
    outcome: 'started',
    permissionMode: 'auto',
    permissionModeSource: 'builtin',
    target: 'worktree',
  });
  await s.finish(first.runId);
  await s.ok('/projects/default/permission-mode', 'POST', {
    expectedRevision: 0,
    permissionMode: 'ask',
  });
  const second = await s.ok(path + '/run', 'POST', {
    commandId: 'second_fire',
    expectedRevision: 1,
  });
  expect(second).toMatchObject({
    outcome: 'started',
    permissionMode: 'ask',
    permissionModeSource: 'project',
    target: 'worktree',
  });
  await s.finish(second.runId);
  expect(first.sessionId).not.toBe(second.sessionId);
  expect(s.server.coordinator.getRunSnapshot(second.runId)).toMatchObject({
    permissionMode: 'ask',
    permissionModeSource: 'project',
  });
  const sessions = await s.ok('/sessions?projectId=default');
  expect(sessions.map((x: { entries: unknown[] }) => x.entries.length)).toEqual([1, 1]);
  const page = await s.ok(path + '/occurrences?limit=1');
  expect(page.occurrences).toEqual([second]);
  expect((await s.ok(path + '/occurrences?before=' + page.nextCursor)).occurrences).toEqual([
    first,
  ]);
  const pause = await s.ok(path + '/pause', 'POST', { expectedRevision: 1 });
  expect(pause).toMatchObject({ enabled: false, nextAt: null });
  expect((await s.call(path + '/resume', 'POST', { expectedRevision: 1 })).body.error.code).toBe(
    'REVISION_CONFLICT',
  );
  await s.reopen();
  expect(
    await s.ok(path + '/run', 'POST', { commandId: 'second_fire', expectedRevision: 1 }),
  ).toEqual(second);
  expect((await s.ok(path + '/occurrences')).occurrences).toHaveLength(2);
  expect((await s.ok('/sessions/' + second.sessionId)).entries).toMatchObject([
    { state: 'started', intent: 'next', text: base.request.brief, runId: second.runId },
  ]);
}, 60_000);

it('an untrusted folder, unreviewed setup and unavailable model produce no fresh conversation, pending approval or inbox row', async () => {
  const s = await setup(),
    sc = await s.ok('/schedules', 'POST', base),
    path = '/schedules/' + sc.id + '/run';
  await s.files.configure('default', { trusted: false });
  expect(await s.ok(path, 'POST', { expectedRevision: 1, commandId: 'untrusted' })).toMatchObject({
    outcome: 'blocked',
    reason: 'folder_untrusted',
    sessionId: null,
    runId: null,
  });
  await s.files.configure('default', {
    trusted: true,
    setupRevision: 0,
    setupCommand: 'node setup.cjs',
  });
  expect(await s.ok(path, 'POST', { expectedRevision: 1, commandId: 'review' })).toMatchObject({
    outcome: 'blocked',
    reason: 'content_review_required',
    sessionId: null,
    runId: null,
  });
  const bad = await s.ok('/schedules', 'POST', {
    ...base,
    destination: { kind: 'new', target: 'direct' },
    request: { ...base.request, mode: 'live', choice: { modelProfile: 'nonexistent_model' } },
  });
  expect(
    await s.ok('/schedules/' + bad.id + '/run', 'POST', {
      expectedRevision: 1,
      commandId: 'model',
    }),
  ).toMatchObject({
    outcome: 'blocked',
    reason: 'model_unavailable',
    sessionId: null,
    runId: null,
  });
  expect(await s.ok('/sessions?projectId=default')).toEqual([]);
  expect(await s.ok('/sessions?projectId=default&view=titles')).toEqual([]);
  expect(s.server.coordinator.listRuns()).toEqual([]);
  expect(await s.ok('/projects/default/inbox')).toEqual({ items: [] });
  expect(existsSync(join(s.original, 'ran-setup'))).toBe(false);
}, 60_000);

it('uses a fixed direct conversation’s own choice, leaves its ordinary question open and skips the next occurrence without touching its queue', async () => {
  const s = await setup(true);
  const { session } = await s.ok('/sessions', 'POST', {
    projectId: 'default',
    title: 'Scheduled work',
  });
  await s.ok('/sessions/' + session.sessionId + '/permission-mode', 'POST', {
    expectedRevision: 0,
    permissionMode: 'ask',
  });
  const sc = await s.ok('/schedules', 'POST', {
    ...base,
    destination: { kind: 'existing', sessionId: session.sessionId },
  });
  const first = await s.ok('/schedules/' + sc.id + '/run', 'POST', {
    expectedRevision: 1,
    commandId: 'fixed_first',
  });
  expect(first).toMatchObject({
    outcome: 'started',
    sessionId: session.sessionId,
    permissionMode: 'ask',
    permissionModeSource: 'conversation',
    target: 'direct',
  });
  await s.questionRequested.wait();
  try {
    await waitForProjection(
      new InProcessTransport(s.server.coordinator),
      first.runId,
      (p) => p.status === 'awaiting_user',
    );
    const skipped = await s.ok('/schedules/' + sc.id + '/run', 'POST', {
      expectedRevision: 1,
      commandId: 'fixed_busy',
    });
    expect(skipped).toMatchObject({
      outcome: 'skipped',
      reason: 'previous_running',
      runId: null,
      sessionId: null,
    });
    expect((await s.ok('/sessions/' + session.sessionId)).entries).toHaveLength(1);
    expect(s.server.coordinator.getSnapshot(first.runId).projection.directiveOrder).toEqual([]);
  } finally {
    s.server.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_fixed',
      runId: first.runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'done' },
    });
  }
}, 60_000);
