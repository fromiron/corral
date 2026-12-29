import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspacesApi } from '@corral/client';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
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
  const received = new Gate();
  vi.stubEnv('CORRAL_DATA_DIR', root);
  disposals.push(() => {
    vi.unstubAllEnvs();
  });
  const open = () =>
    startCorralServer({
      workspace: join(root, 'state'),
      bootstrapToken: token,
      clock,
      timers: clock,
      ids,
      port: 0,
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        appendNotes: false,
        beforeReply: async () => {
          received.open();
        },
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
  return {
    root,
    original,
    clock,
    files,
    ok,
    call,
    questionRequested,
    received,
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

it('reconciles a lost create receipt across restart, edits and removal without recreating', async () => {
  const s = await setup();
  const command = { ...base, commandId: 'create_once' };
  const first = await s.ok('/schedules', 'POST', command);
  expect(first).not.toHaveProperty('commandId');
  await s.reopen();
  expect(await s.ok('/schedules', 'POST', { ...command, title: ' Review ' })).toEqual(first);
  const path = '/schedules/' + first.id;
  const edited = await s.ok(path, 'PUT', { expectedRevision: 1, draft: { ...base, title: 'New' } });
  expect(await s.ok('/schedules', 'POST', command)).toEqual(edited);
  expect(await s.call('/schedules', 'POST', { ...command, title: 'Other' })).toMatchObject({
    status: 409,
    body: { error: { code: 'IDEMPOTENCY_CONFLICT' } },
  });
  expect((await s.ok('/schedules')).schedules).toEqual([edited]);
  await s.ok(path, 'DELETE', { expectedRevision: 2 });
  expect(await s.ok('/schedules', 'POST', command)).toMatchObject({
    id: first.id,
    enabled: false,
    deletedAt: expect.any(String),
  });
  expect((await s.ok('/schedules')).schedules).toEqual([]);
  expect((await s.ok('/schedules', 'POST', { ...command, commandId: 'create_again' })).id).not.toBe(
    first.id,
  );
});

it('rejects numeric offsets on wall-clock creation and editing', async () => {
  const s = await setup();
  const draft = { ...base, timezone: '+09:00', rule: { kind: 'daily', time: '09:00' } };
  expect((await s.call('/schedules', 'POST', draft)).status).toBe(400);
  const sc = await s.ok('/schedules', 'POST', { ...draft, timezone: 'Asia/Tokyo' });
  expect((await s.call('/schedules/' + sc.id, 'PUT', { expectedRevision: 1, draft })).status).toBe(
    400,
  );
  expect((await s.ok('/schedules')).schedules).toEqual([sc]);
});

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
  expect(existsSync(join(s.root, 'playbook-profile', 'worktrees'))).toBe(true);
  expect(existsSync(join(s.root, 'worktrees'))).toBe(false);
  const startedSession = '/sessions/' + first.sessionId;
  expect(await s.ok(startedSession + '/runs/' + first.runId + '/result-bundle')).toMatchObject({
    source: 'worktree',
    target: { sessionId: first.sessionId, copyGeneration: 1 },
  });
  expect(await s.ok(startedSession + '/integration-plan?runId=' + first.runId)).toMatchObject({
    baseline: execFileSync('git', ['-C', s.original, 'rev-parse', 'HEAD^{tree}'], {
      encoding: 'utf8',
    }).trim(),
  });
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
  await waitForProjection(new InProcessTransport(s.server.coordinator), second.runId, (p) =>
    Object.values(p.approvals).some((a) => a.status === 'pending'),
  );
  let approvals = 0;
  const stop = s.server.coordinator.subscribe(second.runId, 0, (event) => {
    if (event.type !== 'approval.requested') return;
    const p = s.server.coordinator.getSnapshot(second.runId).projection;
    if (p.approvals[event.payload.approvalId]?.status !== 'pending') return;
    const receipt = s.server.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'approve_' + event.runSeq,
      runId: second.runId,
      expectedControlRevision: p.controlRevision,
      type: 'resolve_approval',
      payload: {
        approvalId: event.payload.approvalId,
        decision: 'approve',
        subjectVersionId: event.payload.subjectVersionIds[0]!,
      },
    });
    expect(receipt.status).toBe('applied');
    approvals++;
  });
  try {
    await s.finish(second.runId);
  } finally {
    stop();
  }
  expect(approvals).toBeGreaterThan(0);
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

it('continues with the fixed conversation’s current model and gives new conversations their chosen model', async () => {
  const s = await setup();
  const created = await s.ok('/schedules', 'POST', {
    ...base,
    destination: { kind: 'new', target: 'direct' },
  });
  const fresh = await s.ok('/schedules/' + created.id + '/run', 'POST', {
    expectedRevision: 1,
    commandId: 'fresh_model',
  });
  await s.finish(fresh.runId);
  const initial = await s.ok('/sessions/' + fresh.sessionId);
  const actual: string[][] = [];
  const fixed = await s.ok('/schedules', 'POST', {
    ...base,
    destination: { kind: 'existing', sessionId: fresh.sessionId },
  });
  for (const [i, modelProfile] of ['model-a', 'model-b'].entries()) {
    const current = await s.ok('/sessions/' + fresh.sessionId);
    await s.ok('/sessions/' + fresh.sessionId, 'PATCH', {
      choice: { modelProfile },
      expectedRevision: current.revision,
    });
    const next = await s.ok('/schedules/' + fixed.id + '/run', 'POST', {
      expectedRevision: 1,
      commandId: 'current_model_' + i,
    });
    expect(next).toMatchObject({ outcome: 'started', sessionId: fresh.sessionId });
    await s.finish(next.runId);
    actual.push(Object.keys(s.server.coordinator.getRunSnapshot(next.runId)!.models));
  }
  expect({ initial: initial.choice?.modelProfile ?? null, actual }).toEqual({
    initial: 'simulated',
    actual: [['model-a'], ['model-b']],
  });
}, 60_000);

it('scheduled copies check the committed inputs instead of uncommitted project files before setup', async () => {
  const s = await setup();
  const marker = join(s.root, 'ran-setup');
  await s.files.configure('default', { setupCommand: `touch '${marker}'`, setupRevision: 0 });
  mkdirSync(join(s.original, '.corral'), { recursive: true });
  writeFileSync(
    join(s.original, '.corral/checks.json'),
    JSON.stringify([
      { id: 'check', name: 'Inspect', argv: ['node', 'setup.cjs'], timeoutMs: 5000 },
    ]),
  );
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      s.original,
      '-c',
      'user.name=test',
      '-c',
      'user.email=t@e',
      ...args,
    ]);
  git('add', '.corral/checks.json');
  git('commit', '-qm', 'register');
  writeFileSync(join(s.original, 'setup.cjs'), 'console.log(1)');
  const config = '/projects/default/shared-config';
  await s.ok(config + '/trust', 'POST', { expectedHash: (await s.ok(config)).diskHash });
  const schedule = await s.ok('/schedules', 'POST', {
    ...base,
    request: {
      ...base.request,
      checkIds: ['check'],
    },
  });
  const result = await s.ok('/schedules/' + schedule.id + '/run', 'POST', {
    expectedRevision: 1,
    commandId: 'dirty_project',
  });
  expect.soft(existsSync(marker)).toBe(false);
  expect.soft(result).toMatchObject({
    outcome: 'blocked',
    reason: 'content_review_required',
    errorCode: 'REPOSITORY_TRUST_REQUIRED',
    runId: null,
  });
  expect(await s.ok('/sessions?projectId=default')).toEqual([]);
});
it('refuses a missing scheduled check before creating a copy or running setup', async () => {
  const s = await setup();
  const marker = join(s.root, 'ran-setup');
  await s.files.configure('default', { setupCommand: `touch '${marker}'`, setupRevision: 0 });
  const schedule = await s.ok('/schedules', 'POST', {
    ...base,
    request: { ...base.request, checkIds: ['missing'] },
  });
  const result = await s.ok('/schedules/' + schedule.id + '/run', 'POST', {
    expectedRevision: 1,
    commandId: 'missing_check',
  });
  expect.soft(existsSync(marker)).toBe(false);
  expect.soft(result).toMatchObject({
    outcome: 'blocked',
    reason: 'admission_refused',
    errorCode: 'CAPABILITY_DENIED',
    runId: null,
    sessionId: null,
  });
  expect(await s.ok('/sessions?projectId=default')).toEqual([]);
  expect(s.server.coordinator.listRuns()).toEqual([]);
});

it('an unavailable model produces no fresh conversation, pending approval or inbox row', async () => {
  const s = await setup();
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
  expect(await s.ok('/projects/default/inbox')).toEqual([]);
}, 60_000);

it('keeps an archived project occurrence in schedule history without creating a conversation', async () => {
  const s = await setup();
  const { project } = await s.ok('/projects', 'POST', { name: 'Archive this scheduled target' });
  const schedule = await s.ok('/schedules', 'POST', { ...base, projectId: project.projectId });
  await s.ok('/projects/' + project.projectId, 'PATCH', {
    expectedRevision: project.revision,
    archived: true,
  });
  const result = await s.ok('/schedules/' + schedule.id + '/run', 'POST', {
    expectedRevision: 1,
    commandId: 'archive_fire',
  });
  expect(result).toMatchObject({
    outcome: 'blocked',
    reason: 'project_missing',
    errorCode: 'TARGET_NOT_FOUND',
    sessionId: null,
    runId: null,
    target: null,
  });
  expect((await s.ok('/schedules/' + schedule.id + '/occurrences')).occurrences).toEqual([result]);
  expect(s.server.coordinator.listRuns()).toEqual([]);
});

it('fires on the injected clock, runs an unreviewed setup in its copy and keeps a changed setup out of the next Run', async () => {
  const s = await setup();
  await s.files.configure('default', { setupRevision: 0, setupCommand: 'node setup.cjs' });
  const reviewPath = '/projects/default/shared-config';
  const review = async () =>
    s.ok(reviewPath + '/trust', 'POST', { expectedHash: (await s.ok(reviewPath)).diskHash });
  const sc = await s.ok('/schedules', 'POST', base);
  const path = '/schedules/' + sc.id;
  const dueAt = sc.nextAt;
  s.clock.advance(65_000);
  await s.received.wait();
  const [first] = (await s.ok(path + '/occurrences')).occurrences;
  expect(first).toMatchObject({
    manual: false,
    outcome: 'started',
    dueAt,
    firedAt: s.clock.nowIso(),
  });
  await s.finish(first.runId);
  const origin = { occurrenceId: first.id, scheduleId: sc.id, dueAt };
  const db = openDatabase(join(s.root, 'state', '.corral-state', 'corral.db'));
  try {
    const [started] = new SqliteRunStore(db).readEvents(first.runId, 0, 1);
    expect(started).toMatchObject({
      type: 'run.started',
      payload: { scheduledOccurrence: origin },
    });
  } finally {
    db.close();
  }
  expect(s.server.coordinator.getSnapshot(first.runId).projection.scheduledOccurrence).toEqual(
    origin,
  );

  const worktrees = () =>
    execFileSync('git', ['-C', s.original, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice(9));
  const copy = worktrees().find((dir) => dir.endsWith(first.sessionId));
  expect(copy).toBeDefined();
  expect(existsSync(join(copy!, 'ran-setup'))).toBe(true);
  expect(existsSync(join(s.original, 'ran-setup'))).toBe(false);
  const paused = await s.ok(path + '/pause', 'POST', { expectedRevision: sc.revision });
  s.clock.advance(120_000);
  expect((await s.ok(path + '/occurrences')).occurrences).toEqual([first]);
  writeFileSync(
    join(s.original, 'setup.cjs'),
    "require('node:fs').writeFileSync('different', 'changed')",
  );
  await review();
  const blocked = await s.ok(path + '/run', 'POST', {
    expectedRevision: paused.revision,
    commandId: 'changed_setup',
  });
  expect(blocked).toMatchObject({
    manual: true,
    outcome: 'blocked',
    reason: 'content_review_required',
    runId: null,
    sessionId: null,
  });
  expect(worktrees().sort()).toEqual([s.original, copy].sort());
  const changed = await s.ok(path, 'PUT', {
    expectedRevision: paused.revision,
    draft: { ...base, title: 'Afternoon', destination: { kind: 'new', target: 'direct' } },
  });
  const resumed = await s.ok(path + '/resume', 'POST', { expectedRevision: changed.revision });
  expect(resumed).toMatchObject({
    enabled: true,
    title: 'Afternoon',
    destination: { kind: 'new', target: 'direct' },
  });
  expect((await s.call(path, 'DELETE', { expectedRevision: resumed.revision })).status).toBe(204);
  expect((await s.ok('/schedules')).schedules).toEqual([]);
  expect((await s.ok(path + '/occurrences')).occurrences).toEqual([blocked, first]);
  expect(
    (await s.ok('/sessions?projectId=default')).map((x: { sessionId: string }) => x.sessionId),
  ).toEqual([first.sessionId]);
}, 60_000);

it('recovers the admitted Run and its original conversation once when the entry write failed before reopen', async () => {
  const s = await setup();
  const sc = await s.ok('/schedules', 'POST', {
    ...base,
    destination: { kind: 'new', target: 'direct' },
  });
  const db = openDatabase(join(s.root, 'state', '.corral-state', 'corral.db'));
  const command = { expectedRevision: 1, commandId: 'interrupted_journal' };
  try {
    db.exec(`CREATE TRIGGER pause_schedule_journal BEFORE UPDATE OF entries_json ON work_sessions
      WHEN json_array_length(NEW.entries_json)>0 BEGIN SELECT RAISE(ABORT,'test_private_write_failure'); END`);
    const result = await s.call('/schedules/' + sc.id + '/run', 'POST', command);
    expect(result).toMatchObject({ status: 503, body: { error: { code: 'STORAGE_UNAVAILABLE' } } });
    expect(JSON.stringify(result)).not.toContain('test_private_write_failure');
    const [run] = s.server.coordinator.listRuns();
    expect(run?.sessionId).toBeTruthy();
    if (!run) throw new Error('The Run was not retained');
    await s.finish(run.runId);
    db.exec('DROP TRIGGER pause_schedule_journal');
    await s.reopen();
    const original = await s.ok('/schedules/' + sc.id + '/run', 'POST', command);
    expect(original).toMatchObject({
      outcome: 'started',
      runId: run.runId,
      sessionId: run.sessionId,
      target: 'direct',
    });
    expect((await s.ok('/sessions/' + run.sessionId)).entries).toMatchObject([
      { runId: run.runId, text: base.request.brief },
    ]);
    expect((await s.ok('/schedules/' + sc.id + '/occurrences')).occurrences).toEqual([original]);
    expect(s.server.coordinator.listRuns()).toHaveLength(1);
  } finally {
    db.close();
  }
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

it('worktree cleanup keeps scheduled Run evidence and a new occurrence gets its own copy', async () => {
  const s = await setup();
  const schedule = await s.ok('/schedules', 'POST', base);
  const fire = (commandId: string) =>
    s.ok('/schedules/' + schedule.id + '/run', 'POST', {
      expectedRevision: schedule.revision,
      commandId,
    });
  const first = await fire('cleanup_first');
  await s.finish(first.runId);
  const session = await s.ok('/sessions/' + first.sessionId);
  await s.files.settleSession(first.sessionId, {
    settled: true,
    expectedRevision: session.revision,
  });
  const path = '/settings/worktree-cleanup';
  const settings = await s.ok(path);
  await s.ok(path, 'PUT', {
    ...settings,
    rules: { ...settings.rules, worktreeSettledAfterDays: 0 },
  });
  await vi.waitFor(
    async () =>
      expect(await s.ok('/projects/default/worktree-cleanup/receipts')).toContainEqual(
        expect.objectContaining({
          sessionId: first.sessionId,
          rule: 'settled',
          outcome: 'kept',
          reasons: expect.arrayContaining([
            expect.objectContaining({ kind: 'retained_checkpoint' }),
          ]),
        }),
      ),
    { timeout: 10000 },
  );
  const second = await fire('cleanup_second');
  await s.finish(second.runId);
  expect(second.sessionId).not.toBe(first.sessionId);
  expect(await s.files.worktree(second.sessionId)).toMatchObject({ copyGeneration: 1 });
  expect(
    (await s.ok('/schedules/' + schedule.id + '/occurrences')).occurrences.map(
      (entry: { sessionId: string }) => entry.sessionId,
    ),
  ).toEqual([second.sessionId, first.sessionId]);
}, 60000);

it('skips a new worktree run until the source folder has a new commit', async () => {
  const s = await setup();
  const schedule = await s.ok('/schedules', 'POST', { ...base, condition: 'files_changed' });
  const fire = async () => {
    const before = (await s.ok('/schedules/' + schedule.id + '/occurrences')).occurrences.length;
    await s.clock.advance(60_000);
    return vi.waitFor(
      async () => {
        const { occurrences } = await s.ok('/schedules/' + schedule.id + '/occurrences');
        expect(occurrences.length).toBeGreaterThan(before);
        expect(occurrences[0].outcome).not.toBeNull();
        return occurrences[0];
      },
      { timeout: 20_000 },
    );
  };
  const first = await fire();
  expect(first).toMatchObject({ outcome: 'started' });
  await s.finish(first.runId);
  const { requestId } = s.server.coordinator.getRunSnapshot(first.runId)!;
  await vi.waitFor(
    () => expect(s.server.coordinator.getWorkRequest(requestId)?.phase).toBe('completed'),
    { timeout: 10_000 },
  );
  writeFileSync(join(s.original, 'note.txt'), 'not committed');
  expect(await fire()).toMatchObject({ outcome: 'skipped', reason: 'unchanged', sessionId: null });
  const git = (...args: string[]) => execFileSync('git', ['-C', s.original, ...args]);
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'note',
  );
  expect(await fire()).toMatchObject({ outcome: 'started' });
}, 60_000);

it('runs in a fresh copy and waits for adoption before firing again', async () => {
  const s = await setup();
  const created = await s.ok('/schedules', 'POST', {
    ...base,
    request: { ...base.request, userApproval: true },
  });
  const fire = (commandId: string) =>
    s.ok('/schedules/' + created.id + '/run', 'POST', { expectedRevision: 1, commandId });
  const first = await fire('first_daily');
  expect(first).toMatchObject({ outcome: 'started' });
  await s.finish(first.runId);
  const snapshot = s.server.coordinator.getRunSnapshot(first.runId)!;
  expect(s.server.coordinator.getWorkRequest(snapshot.requestId)?.options.userApproval).toBe(true);
  await vi.waitFor(() =>
    expect(s.server.coordinator.getWorkRequest(snapshot.requestId)?.phase).toBe(
      'awaiting_approval',
    ),
  );
  expect(await fire('wait_daily')).toMatchObject({
    outcome: 'skipped',
    reason: 'previous_running',
  });
}, 60_000);
