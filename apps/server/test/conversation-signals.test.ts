import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspacesApi } from '@corral/client';
import { RunCompletionFact } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
  simulatedReply,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const token = 'conversation-signals-fixture-0123456789';
const secretBody = 'Private request contents /private/owner/file.md';

async function fixture(
  custom?: ScriptedAgentAdapter,
  meetingBudget?: { maxCalls: number; maxConcurrent: number },
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-read-notify-'));
  const clock = new FakeClock(),
    ids = new SequentialIdFactory();
  const agents =
    custom ??
    new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      script: async (input, host) => {
        if (input.inputs.some((i) => i.text.startsWith('wait for person'))) {
          await host.invokeTool({
            name: 'ask_user',
            args: {
              key: 'decision',
              questions: [{ id: 'confirm', kind: 'text', prompt: 'May I continue?' }],
            },
          });
          return { outcome: 'cancelled' };
        }
        if (input.inputs.some((i) => i.text.startsWith('failure')))
          return { outcome: 'failed', error: secretBody };
        return null;
      },
    });
  const boot = () =>
    startCorralServer({
      workspace: root,
      ...(meetingBudget ? { meetingBudget } : {}),
      worktreeRoot: join(root, 'copies'),
      bootstrapToken: token,
      clock,
      ids,
      agents,
      port: 0,
    });
  let server = await boot();
  const login = () =>
    fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  let access = await login();
  cleanup.push(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const authenticatedFetch: typeof fetch = (where, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', access.headers.get('set-cookie')!.split(';')[0]!);
    headers.set('x-corral-csrf', access.headers.get('x-corral-csrf')!);
    if (init.body) headers.set('content-type', 'application/json');
    return fetch(where, { ...init, headers });
  };
  const client = () => new WorkspacesApi({ baseUrl: server.url, fetch: authenticatedFetch });
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const res = await authenticatedFetch(server.url + '/api/v1' + path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const ok = async (path: string, method = 'GET', body?: unknown) => {
    const result = await call(path, method, body);
    expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(200);
    expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);
    return result.body;
  };
  const session = async (title: string): Promise<string> =>
    (await ok('/sessions', 'POST', { projectId: 'default', title })).session.sessionId;
  const run = async (sessionId: string, request: string, wait: true | 'decision' = true) => {
    const result = server.coordinator.startRun(
      runRequest({
        commandId: 'cmd_' + ids.next('event'),
        sessionId,
        input: { brief: request + ' ' + secretBody, criteria: ['Answer the request.'] },
      }),
    );
    assert(result.runId, result.receipt.error?.message);
    const runId = result.runId;
    await vi.waitFor(
      () => {
        const p = server.coordinator.getSnapshot(runId).projection;
        if (wait === 'decision') expect(p.status).toBe('awaiting_user');
        else expect(['succeeded', 'failed']).toContain(p.status);
      },
      { timeout: 10000 },
    );
    return runId;
  };
  const rows = () =>
    ok('/sessions?projectId=default') as Promise<
      {
        sessionId: string;
        readState: { unread: boolean; seenRunId: string | null; latestRunId: string | null };
      }[]
    >;
  const read = async (id: string) => (await rows()).find((s) => s.sessionId === id)!.readState;
  const opened = (id: string, throughRunId: string | null) =>
    client().markSessionOpened(id, throughRunId);
  return {
    ok,
    call,
    run,
    session,
    opened,
    clock,
    read,
    get server() {
      return server;
    },
    client,
    database: join(root, '.corral-state', 'corral.db'),
    async reopen() {
      await server.close();
      server = await boot();
      access = await login();
    },
  };
}

it('sends navigation metadata without entry text and keeps only the archived identity in inventory', async () => {
  const s = await fixture();
  const projectId = 'default';
  const { session } = await s.ok('/sessions', 'POST', {
    projectId,
    title: 'Pinned title',
    objective: 'Find this objective',
  });
  const id = session.sessionId;
  const runId = await s.run(id, 'success');
  const entry = await s.ok(`/sessions/${id}/entries`, 'POST', {
    intent: 'next',
    text: secretBody,
    state: 'started',
    runId,
  });
  const updated = await s.ok(`/sessions/${id}`, 'PATCH', {
    pinned: true,
    autoStart: true,
    expectedRevision: entry.session.revision,
  });
  const rows = await s.ok('/sessions?view=navigation');
  expect(rows).toMatchObject([
    {
      sessionId: id,
      projectId,
      title: 'Pinned title',
      objective: 'Find this objective',
      pinned: true,
      meeting: false,
      hasContent: true,
      queued: false,
      started: [runId],
      readState: { unread: true, latestRunId: runId },
    },
  ]);
  expect(rows[0]).not.toHaveProperty('entries');
  expect(JSON.stringify(rows)).not.toContain(secretBody);
  await s.ok(`/sessions/${id}`, 'PATCH', {
    archived: true,
    expectedRevision: updated.session.revision,
  });
  expect(await s.ok('/sessions?view=navigation')).toEqual([]);
  expect(await s.ok('/sessions?view=inventory')).toEqual([{ sessionId: id, projectId }]);
  expect((await s.ok(`/sessions/${id}`)).entries[0].text).toBe(secretBody);
});

it('keeps a first unseen finish across restart and background reads, and acknowledges only the opened conversation and observed Run', async () => {
  const s = await fixture(),
    a = await s.session('A'),
    b = await s.session('B');
  const runA = await s.run(a, 'success'),
    runB = await s.run(b, 'failure');
  await s.reopen();
  const sidebar = await s.client().sessionSidebar();
  expect(sidebar).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sessionId: a,
        readState: expect.objectContaining({ latestRunId: runA, unread: true }),
      }),
      expect.objectContaining({
        sessionId: b,
        readState: expect.objectContaining({ latestRunId: runB, unread: true }),
      }),
    ]),
  );
  await s.ok('/sessions/' + a + '/runs/' + runA + '/result-bundle');
  await s.ok('/projects/default/inbox');
  await s.ok('/sessions/' + a);
  expect(await s.read(a)).toMatchObject({ unread: true, latestRunId: runA, seenRunId: null });
  expect(await s.read(b)).toMatchObject({ unread: true, latestRunId: runB });
  await s.opened(a, runA);
  expect(await s.read(a)).toMatchObject({ unread: false, seenRunId: runA });
  expect((await s.read(b)).unread).toBe(true);
  expect((await s.call('/sessions/' + b + '/opened', 'POST', { throughRunId: runA })).status).toBe(
    404,
  );
  const next = await s.run(a, 'next');
  await s.opened(a, runA);
  expect(await s.read(a)).toMatchObject({ unread: true, latestRunId: next, seenRunId: runA });
  await s.opened(a, next);
  await s.opened(a, runA);
  await s.reopen();
  expect(await s.read(a)).toMatchObject({ unread: false, seenRunId: next });
});

it('undoes a manual settle to its exact previous state and rejects undo after another revision or server restart', async () => {
  const s = await fixture(),
    id = await s.session('Settle');
  const path = '/sessions/' + id,
    snapshot = () => s.ok(path);
  const settle = async (value: boolean) =>
    s.client().settleSession(id, {
      settled: value,
      expectedRevision: (await snapshot()).revision,
    });
  const undo = (revision: number) =>
    s.call(path + '/triage/undo', 'POST', { expectedRevision: revision });
  const pin = async () =>
    s.ok(path, 'PATCH', { pinned: true, expectedRevision: (await snapshot()).revision });
  await pin();
  const first = await settle(true);
  expect((await snapshot()).pinned).toBe(false);
  expect(first.undoRevision).toBe((await snapshot()).revision);
  expect(await s.client().undoSessionSettle(id, first.undoRevision!)).toMatchObject({
    triage: null,
  });
  expect((await snapshot()).triage).toBeUndefined();
  expect((await snapshot()).pinned).toBe(true);
  await settle(true);
  await settle(false);
  const prior = (await snapshot()).triage;
  const again = await settle(true);
  expect((await undo(again.undoRevision!)).body.triage).toEqual(prior);
  expect((await snapshot()).triage).toEqual(prior);
  await pin();
  const stale = await settle(true);
  await s.ok(path, 'PATCH', { title: 'Renamed', expectedRevision: stale.undoRevision });
  expect((await undo(stale.undoRevision!)).body.error.code).toBe('REVISION_CONFLICT');
  await settle(false);
  await pin();
  const beforeRestart = await settle(true);
  await s.reopen();
  expect((await undo(beforeRestart.undoRevision!)).body.error.code).toBe('REVISION_CONFLICT');
  expect((await snapshot()).triage.settled).toBe(true);
});

async function newMeeting(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  const {
    session: { sessionId },
  } = await f.ok('/sessions', 'POST', {
    projectId: 'default',
    title: 'Meeting',
    meeting: {
      version: 1,
      participants: [
        { participantId: 'first', name: 'First', prompt: '', modelProfile: 'model-a' },
        { participantId: 'second', name: 'Second', prompt: '', modelProfile: 'model-b' },
      ],
      secretary: { modelProfile: 'model-a' },
    },
  });
  return sessionId;
}

it.each(['success', 'invalid report', 'failed analysis', 'stop', 'refused', 'budget'])(
  'signals only the collaborative outcome on %s',
  async (scenario) => {
    const gate = new Gate();
    const f = await fixture(
      new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        appendNotes: false,
        script: async () =>
          scenario === 'failed analysis' ? { outcome: 'failed', error: 'offline' } : null,
        beforeReply: async (_turn, input) => {
          if (input.agent.prompt.includes('NO_CHANGE') && input.agent.name === 'First')
            await gate.wait();
        },
        reply: (turn, input) =>
          scenario === 'invalid report' && input.agent.name === 'Secretary'
            ? 'unreadable'
            : simulatedReply(turn, input),
      }),
      scenario === 'budget' ? { maxCalls: 2, maxConcurrent: 6 } : undefined,
    );
    const sessionId = await newMeeting(f);
    await f.client().setRunNotificationMode('sound', 0);
    const start = await f.client().runCompletions();
    const path = '/sessions/' + sessionId + '/meeting';
    const navigation = async () =>
      (await f.ok('/sessions?view=navigation')).find(
        (s: { sessionId: string }) => s.sessionId === sessionId,
      );
    const projectSession = async () =>
      (await f.ok('/sessions?projectId=default')).find(
        (s: { sessionId: string }) => s.sessionId === sessionId,
      );
    const read = async () => (await f.ok(path)) as import('@corral/contracts').MeetingView;
    const question = {
      kind: 'message',
      commandId: 'joint',
      mode: 'mock',
      text: 'Plan',
      collaboration: 'verify',
      ...(scenario === 'refused'
        ? {
            images: [
              {
                kind: 'image_attachment',
                imageId: 'image_elsewhere',
                name: 'elsewhere.png',
                mime: 'image/png',
                bytes: 3,
                sha256: 'b'.repeat(64),
                width: 1,
                height: 1,
              },
            ],
          }
        : {}),
    };
    const { roundId } = await f.ok(path + '/rounds', 'POST', question);
    try {
      if (!['failed analysis', 'refused', 'budget'].includes(scenario)) {
        await vi.waitFor(async () =>
          expect(
            (await read()).rounds[1]?.answers.find((a) => a.participantId === 'second')?.status,
          ).toBe('answered'),
        );
        expect((await f.read(sessionId)).unread).toBe(false);
        expect((await f.client().runCompletions(start.cursor)).facts).toEqual([]);
        expect((await navigation()).collaborationStatus).toBe('running');
        expect.soft(await projectSession()).toMatchObject({ collaborationStatus: 'running' });
        if (scenario === 'stop') await f.ok(path + '/rounds/' + roundId + '/stop', 'POST', {});
      }
    } finally {
      gate.open();
    }
    await vi.waitFor(async () => expect((await read()).rounds.some((r) => r.active)).toBe(false));
    const final = await f.client().runCompletions(start.cursor);
    if (scenario === 'stop' || scenario === 'budget') {
      if (scenario === 'budget')
        expect((await read()).rounds[1]?.budgetLimit).toEqual({ kind: 'total', limit: 2 });
      expect(final.facts).toEqual([]);
      expect((await f.read(sessionId)).unread).toBe(false);
      expect((await navigation()).collaborationStatus).toBe('cancelled');
      expect(await projectSession()).toMatchObject({ collaborationStatus: 'cancelled' });
      await f.reopen();
      expect((await navigation()).collaborationStatus).toBe('cancelled');
      return;
    }
    const outcome = scenario === 'success' ? 'succeeded' : 'failed';
    expect.soft((await navigation()).collaborationStatus).toBe(outcome);
    expect.soft(await projectSession()).toMatchObject({ collaborationStatus: outcome });
    if (scenario === 'refused') {
      expect(final.facts).toEqual([{ sessionId, runId: null, roundId, outcome: 'failed' }]);
      expect(await f.read(sessionId)).toMatchObject({
        latestRunId: null,
        latestRoundId: roundId,
        unread: true,
      });
      const ref = { roundId };
      const marked = await f.client().markSessionOpened(sessionId, ref);
      expect(marked).toMatchObject({ seenRunId: null, seenRoundId: roundId, unread: false });
      expect(await f.client().markSessionUnread(sessionId, ref)).toMatchObject({ unread: true });
      expect(
        (await f.call('/sessions/' + sessionId + '/opened', 'POST', { throughRoundId: 'another' }))
          .status,
      ).toBe(404);
      expect(
        (await f.call('/sessions/' + sessionId + '/opened', 'POST', { throughRunId: roundId }))
          .status,
      ).toBe(404);
      expect((await f.client().markSessionOpened(sessionId, ref)).unread).toBe(false);
    } else {
      expect(final.facts).toEqual([
        { sessionId, runId: expect.any(String), outcome, destination: 'brief' },
      ]);
      const runId = final.facts[0]!.runId;
      expect(await f.read(sessionId)).toMatchObject({ latestRunId: runId, unread: true });
      expect(await f.opened(sessionId, runId)).toMatchObject({ unread: false });
    }
    await f.reopen();
    await f.ok(path + '/rounds', 'POST', question);
    expect((await f.client().runCompletions(final.cursor)).facts).toEqual([]);
    expect((await f.read(sessionId)).unread).toBe(false);
    if (scenario === 'refused') {
      await f.client().setRunNotificationMode('off', 1);
      expect(await f.client().runCompletions(start.cursor, { inApp: true })).toEqual({
        mode: 'off',
        cursor: final.cursor,
        facts: [],
        inAppFacts: [{ sessionId, runId: null, roundId, outcome: 'failed' }],
      });
    }
  },
);

it('keeps a later collaborative failure unread when the last participant in the list failed first', async () => {
  const normal = new Gate();
  const participants = new Map([
    ['first', new Gate()],
    ['second', new Gate()],
  ]);
  const f = await fixture(
    new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      script: async (input) => {
        if (!input.agent.prompt.includes('Analyze independently')) {
          await normal.wait();
          return null;
        }
        await participants.get(input.agent.name.toLowerCase())!.wait();
        return { outcome: 'failed', error: 'offline' };
      },
    }),
  );
  const sessionId = await newMeeting(f);
  const path = '/sessions/' + sessionId + '/meeting';
  const read = async () => ((await f.ok(path)) as import('@corral/contracts').MeetingView).rounds;
  const post = async (commandId: string, extra: object) =>
    f.ok(path + '/rounds', 'POST', {
      kind: 'message',
      commandId,
      mode: 'mock',
      text: 'Question',
      ...extra,
    });
  try {
    await f.client().setRunNotificationMode('sound', 0);
    await post('first_msg', { mentions: ['first'] });
    await vi.waitFor(() => expect(normal.waiting).toBe(1));
    f.clock.advance(1000);
    await post('joint', { collaboration: 'verify' });
    const [last, first] = (await read())[1]!.answers;
    assert(first && last);
    const firstGate = participants.get(first.participantId);
    const lastGate = participants.get(last.participantId);
    assert(firstGate && lastGate);
    firstGate.open();
    await vi.waitFor(async () => expect((await read())[1]?.answers[1]?.status).toBe('failed'));
    f.clock.advance(1000);
    normal.open();
    await vi.waitFor(async () => expect((await read())[0]?.answers[0]?.status).toBe('answered'));
    const id = (await read())[0]!.answers[0]!.runId;
    expect((await f.opened(sessionId, id)).unread).toBe(false);
    const { cursor } = await f.client().runCompletions();
    f.clock.advance(1000);
    lastGate.open();
    await vi.waitFor(async () => expect((await read()).some((r) => r.active)).toBe(false));
    expect(await f.read(sessionId)).toMatchObject({ latestRunId: last.runId, unread: true });
    expect((await f.client().runCompletions(cursor)).facts).toEqual([
      { sessionId, runId: last.runId, outcome: 'failed', destination: 'brief' },
    ]);
    expect((await f.opened(sessionId, last.runId)).unread).toBe(false);
  } finally {
    normal.open();
    for (const gate of participants.values()) gate.open();
  }
});

it('accepts only a fixed Brief destination for a named run and accepts legacy completions', () => {
  const legacy = { sessionId: 'session_a', runId: 'run_1', outcome: 'failed' };
  const brief = { ...legacy, destination: 'brief' };
  const refused = { ...legacy, runId: null, roundId: 'round_1' };
  expect(RunCompletionFact.parse(legacy)).toEqual(legacy);
  expect(RunCompletionFact.parse(refused)).toEqual(refused);
  expect(RunCompletionFact.safeParse(brief).success).toBe(true);
  for (const invalid of [
    { ...brief, runId: null, roundId: 'round_1' },
    { ...brief, reviewId: 'run_2' },
    { ...brief, destination: '/private/notes' },
    { ...brief, body: secretBody },
  ])
    expect(RunCompletionFact.safeParse(invalid).success).toBe(false);
});

it('gives web and desktop one private fact per success or failure and suppresses initial, disabled and repeated notifications', async () => {
  const s = await fixture(),
    id = await s.session(secretBody);
  const path = '/settings/run-notifications',
    feed = '/notifications/run-completions';
  const setting = await s.client().runNotificationSettings();
  expect(setting).toEqual({ mode: 'off', revision: 0 });
  const initial = await s.ok(feed);
  await s.run(id, 'finished while off');
  expect(await s.ok(feed + '?after=' + initial.cursor)).toEqual({
    mode: 'off',
    cursor: expect.any(String),
    facts: [],
  });
  const active = await s.client().setRunNotificationMode('notifications-and-sound', 0);
  expect(active.revision).toBe(1);
  expect((await s.call(path, 'PUT', { mode: 'sound', expectedRevision: 0 })).body.error.code).toBe(
    'REVISION_CONFLICT',
  );
  const success = await s.run(id, 'success'),
    failed = await s.run(id, 'failure');
  const page = await s.client().runCompletions(initial.cursor);
  expect(page).toEqual({
    cursor: expect.any(String),
    mode: 'notifications-and-sound',
    facts: [
      { sessionId: id, runId: success, outcome: 'succeeded', destination: 'brief' },
      { sessionId: id, runId: failed, outcome: 'failed', destination: 'brief' },
    ],
  });
  expect(JSON.stringify(page)).not.toContain(secretBody);
  expect((await s.ok(feed + '?after=' + page.cursor)).facts).toEqual([]);
  expect((await s.ok(feed)).facts).toEqual([]);
  const inbox = await s.ok('/projects/default/inbox');
  expect(inbox.some((i: { runId: string }) => [success, failed].includes(i.runId))).toBe(false);
  await s.reopen();
  expect(await s.ok(path)).toEqual(active);
});

it('baselines in-app notifications and delivers only new visible completions while OS notifications are off', async () => {
  const s = await fixture();
  const api = s.client();
  const sessionId = await s.session('Active');
  await s.run(sessionId, 'history');
  const initial = await api.runCompletions(undefined, { inApp: true });
  expect(initial).toEqual({ mode: 'off', cursor: expect.any(String), facts: [], inAppFacts: [] });
  const success = await s.run(sessionId, 'success');
  const archived = await s.session('Archive');
  const removed = await s.session('Delete');
  await s.run(archived, 'archived result');
  await s.run(removed, 'deleted result');
  await s.ok('/sessions/' + archived, 'PATCH', {
    archived: true,
    expectedRevision: (await s.ok('/sessions/' + archived)).revision,
  });
  await s.ok('/sessions/' + removed, 'DELETE', {
    expectedRevision: (await s.ok('/sessions/' + removed + '/deletion')).revision,
  });
  const failed = await s.run(sessionId, 'failure');
  const page = await api.runCompletions(initial.cursor, { inApp: true });
  expect(page).toEqual({
    mode: 'off',
    cursor: expect.any(String),
    facts: [],
    inAppFacts: [
      { sessionId, runId: success, outcome: 'succeeded', destination: 'brief' },
      { sessionId, runId: failed, outcome: 'failed', destination: 'brief' },
    ],
  });
  expect(await api.runCompletions(initial.cursor, { inApp: false })).toEqual({
    mode: 'off',
    cursor: page.cursor,
    facts: [],
  });
  expect(await api.runCompletions(page.cursor, { inApp: true })).toEqual({
    ...page,
    inAppFacts: [],
  });
});

it('keeps in-app completions across OS opt-in and separates events tied at the opt-in time', async () => {
  const s = await fixture();
  const api = s.client();
  const sessionId = await s.session('Mode change');
  const { cursor } = await api.runCompletions(undefined, { inApp: true });
  const early = await s.run(sessionId, 'success');
  s.clock.advance(1000);
  const before = await s.run(sessionId, 'failure');
  await api.setRunNotificationMode('notifications', 0);
  const after = await s.run(sessionId, 'success');
  const page = await api.runCompletions(cursor, { inApp: true });
  const latest = { sessionId, runId: after, outcome: 'succeeded', destination: 'brief' };
  expect(page).toEqual({
    mode: 'notifications',
    cursor: expect.any(String),
    facts: [latest],
    inAppFacts: [
      { sessionId, runId: early, outcome: 'succeeded', destination: 'brief' },
      { sessionId, runId: before, outcome: 'failed', destination: 'brief' },
      latest,
    ],
  });
  expect(await api.runCompletions(undefined, { inApp: true })).toEqual({
    ...page,
    facts: [],
    inAppFacts: [],
  });
  const next = await s.run(sessionId, 'failure');
  const tied = { sessionId, runId: next, outcome: 'failed', destination: 'brief' };
  expect(await api.runCompletions(page.cursor, { inApp: true })).toMatchObject({
    facts: [tied],
    inAppFacts: [tied],
  });
});

it('accepts only a single inApp=1 on the completion feed', async () => {
  const s = await fixture();
  const feed = '/notifications/run-completions?inApp=';
  expect(await s.call('/notifications/run-completions?after=')).toMatchObject({
    status: 400,
    body: { error: { code: 'SCHEMA_INVALID', message: 'Invalid completion cursor.' } },
  });
  expect(await s.ok(feed + '1')).toMatchObject({ facts: [], inAppFacts: [] });
  for (const invalid of ['', '0', 'true', '2', '1&inApp=1', '1&extra=1', '1&after=invalid']) {
    expect(await s.call(feed + invalid)).toMatchObject({
      status: 400,
      body: { error: { code: 'SCHEMA_INVALID' } },
    });
  }
});

it('keeps a pending user decision in needs-you while completion notifications are off and excludes cancellation from unread and notification facts', async () => {
  const s = await fixture(),
    id = await s.session('Waiting');
  const run = await s.run(id, 'wait for person', 'decision');
  expect(await s.ok('/projects/default/inbox')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'decision',
        sessionId: id,
        runId: run,
        waits: ['question'],
        since: expect.stringMatching(/^\d{4}-/),
      }),
    ]),
  );
  expect(JSON.stringify(await s.ok('/inbox'))).not.toContain('May I continue?');
  const mode = await s.ok('/settings/run-notifications');
  expect(mode.mode).toBe('off');
  await s.ok('/settings/run-notifications', 'PUT', { mode: 'sound', expectedRevision: 0 });
  const baseline = await s.ok('/notifications/run-completions');
  const receipt = s.server.coordinator.submit({
    schemaVersion: '0.1',
    runId: run,
    commandId: 'stop_waiting',
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'fixture' },
  });
  expect(receipt.status).toBe('accepted');
  await vi.waitFor(() =>
    expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('cancelled'),
  );
  expect((await s.read(id)).unread).toBe(false);
  expect((await s.ok('/notifications/run-completions?after=' + baseline.cursor)).facts).toEqual([]);
});

it('preserves a new short completion when the conversation at the notification cursor was deleted at the same clock time', async () => {
  const s = await fixture(),
    kept = await s.session('Keep'),
    removed = await s.session('Remove');
  await s.ok('/settings/run-notifications', 'PUT', { mode: 'notifications', expectedRevision: 0 });
  await s.run(kept, 'older');
  await s.run(removed, 'first in deleted conversation');
  await s.run(removed, 'newest in deleted conversation');
  const feed = '/notifications/run-completions',
    before = await s.ok(feed);
  const { revision } = await s.ok('/sessions/' + removed + '/deletion');
  expect(
    (await s.call('/sessions/' + removed, 'DELETE', { expectedRevision: revision })).status,
  ).toBe(204);
  const newId = await s.run(kept, 'new short one');
  const next = await s.ok(feed + '?after=' + encodeURIComponent(before.cursor));
  expect(next.facts).toEqual([
    { sessionId: kept, runId: newId, outcome: 'succeeded', destination: 'brief' },
  ]);
  expect((await s.ok(feed + '?after=' + encodeURIComponent(next.cursor))).facts).toEqual([]);
});

it('keeps retained conversation history from a removed project out of active sidebar and completion reads', async () => {
  const s = await fixture();
  const { project } = await s.ok('/projects', 'POST', { name: 'Removed project' });
  const { session } = await s.ok('/sessions', 'POST', {
    projectId: project.projectId,
    title: 'Retained conversation',
  });
  const api = s.client();
  await api.setRunNotificationMode('notifications', 0);
  const before = await api.runCompletions();
  const runId = await s.run(session.sessionId, 'retained result');
  expect((await api.sessionSidebar()).map((row) => row.sessionId)).toContain(session.sessionId);
  await s.ok('/projects/' + project.projectId + '/commands', 'POST', {
    type: 'remove_project',
    commandId: 'remove_for_sidebar',
    expectedRevision: project.revision,
  });
  expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded');
  expect((await api.sessionSidebar()).map((row) => row.sessionId)).not.toContain(session.sessionId);
  expect((await api.runCompletions(before.cursor)).facts).toEqual([]);
  expect(await s.ok('/sessions?view=navigation')).toEqual([]);
  expect(await s.ok('/sessions?view=inventory')).toEqual([]);
});

it('marks the selected completion unread across restart and keeps the previous visit and other conversation', async () => {
  const s = await fixture(),
    id = await s.session('Read later'),
    other = await s.session('Separate');
  const first = await s.run(id, 'success'),
    foreign = await s.run(other, 'failure'),
    last = await s.run(id, 'new');
  const visit = await s.opened(id, last);
  const unread = (throughRunId: string | null) =>
    s.call('/sessions/' + id + '/unread', 'POST', { throughRunId });
  expect(await s.client().markSessionUnread(id, last)).toEqual({
    ...visit,
    seenRunId: first,
    unread: true,
  });
  expect((await unread(last)).body).toMatchObject({ openedAt: visit.openedAt, seenRunId: first });
  expect((await unread(foreign)).status).toBe(404);
  expect((await unread(null)).status).toBe(400);
  await s.reopen();
  expect(await s.read(id)).toMatchObject({ unread: true, seenRunId: first, latestRunId: last });
  expect(await s.read(other)).toMatchObject({ unread: true, seenRunId: null });
  expect(await s.opened(id, last)).toMatchObject({ unread: false });
});

it('keeps pin resurfacing across restart, navigation, search, project reads and unpin', async () => {
  const s = await fixture();
  const id = await s.session('Resurface');
  const path = '/sessions/' + id;
  const db = openDatabase(s.database);
  const at = s.clock.nowIso();
  try {
    db.prepare(
      "INSERT INTO review_decisions (id,session_id,from_tree,to_tree,decision,note,created_at) VALUES ('first',?,'tree','tree','approved','',?)",
    ).run(id, at);
    const before = await s.ok(path);
    expect(before.triage).toMatchObject({ settled: true, reason: 'proof_approved' });
    s.clock.advance(1000);
    await s.ok(path, 'PATCH', { pinned: true, expectedRevision: before.revision });
  } finally {
    db.close();
  }
  await s.reopen();
  const triage = { settled: false, reason: 'proof_approved', settledAt: at };
  const pinned = { sessionId: id, pinned: true, triage };
  expect(await s.ok('/sessions?view=navigation')).toMatchObject([pinned]);
  expect((await s.client().searchSessions({ query: 'Resurface' })).hits).toMatchObject([
    { sessionId: id, triage },
  ]);
  expect(await s.ok('/sessions?projectId=default')).toMatchObject([pinned]);
  const current = await s.ok(path);
  expect(current).toMatchObject(pinned);
  await s.ok(path, 'PATCH', { pinned: false, expectedRevision: current.revision });
  expect(await s.ok(path)).toMatchObject({ pinned: false, triage });
});
