import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspacesApi } from '@corral/client';
import { MIGRATIONS, openDatabase } from '@corral/storage-sqlite';
import {
  FakeClock,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const token = 'conversation-signals-fixture-0123456789';
const secretBody = 'Private request contents /private/owner/file.md';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'corral-read-notify-'));
  const clock = new FakeClock(),
    ids = new SequentialIdFactory();
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    script: async (input) => {
      if (input.inputs.some((i) => i.text.startsWith('failure')))
        return { outcome: 'failed', error: secretBody };
      return null;
    },
  });
  const boot = () =>
    startCorralServer({
      workspace: root,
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
  const run = async (sessionId: string, request: string, wait: true | 'approval' = true) => {
    const definition = linearCorral(['writer']);
    definition.input.brief = request + ' ' + secretBody;
    if (wait === 'approval') {
      const output = definition.nodes.at(-1);
      assert(output?.type === 'output');
      output.requireApproval = true;
    }
    const result = await server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_' + ids.next('event'),
      mode: 'mock',
      sessionId,
      definition,
    });
    assert(result.runId);
    const runId = result.runId;
    await vi.waitFor(
      () => {
        const p = server.coordinator.getSnapshot(runId).projection;
        if (wait === 'approval')
          expect(Object.values(p.approvals).some((a) => a.status === 'pending')).toBe(true);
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
    read,
    get server() {
      return server;
    },
    client,
    async reopen(replay = false) {
      await server.close();
      if (replay) {
        const db = openDatabase(join(root, '.corral', 'corral.db'));
        try {
          const version = MIGRATIONS.findIndex(
            (step) => step.name === '0081_conversation_read_signals',
          );
          assert(version > 0);
          db.pragma('user_version=' + version);
        } finally {
          db.close();
        }
      }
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
  await s.reopen(true);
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
  const first = await settle(true);
  expect(first.undoRevision).toBe((await snapshot()).revision);
  expect(await s.client().undoSessionSettle(id, first.undoRevision!)).toMatchObject({
    triage: null,
  });
  expect((await snapshot()).triage).toBeUndefined();
  await settle(true);
  await settle(false);
  const prior = (await snapshot()).triage;
  const again = await settle(true);
  expect((await undo(again.undoRevision!)).body.triage).toEqual(prior);
  expect((await snapshot()).triage).toEqual(prior);
  const stale = await settle(true);
  await s.ok(path, 'PATCH', { title: 'Renamed', expectedRevision: stale.undoRevision });
  expect((await undo(stale.undoRevision!)).body.error.code).toBe('REVISION_CONFLICT');
  await settle(false);
  const beforeRestart = await settle(true);
  await s.reopen();
  expect((await undo(beforeRestart.undoRevision!)).body.error.code).toBe('REVISION_CONFLICT');
  expect((await snapshot()).triage.settled).toBe(true);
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
  expect((await s.ok(feed + '?after=' + initial.cursor)).facts).toEqual([]);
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
      { sessionId: id, runId: success, outcome: 'succeeded' },
      { sessionId: id, runId: failed, outcome: 'failed' },
    ],
  });
  expect(JSON.stringify(page)).not.toContain(secretBody);
  expect((await s.ok(feed + '?after=' + page.cursor)).facts).toEqual([]);
  expect((await s.ok(feed)).facts).toEqual([]);
  const inbox = await s.ok('/projects/default/inbox');
  expect(inbox.some((i: { runId: string }) => [success, failed].includes(i.runId))).toBe(false);
  await s.reopen(true);
  expect(await s.ok(path)).toEqual(active);
});

it('keeps a waiting approval in needs-you while completion notifications are off and excludes cancellation from unread and notification facts', async () => {
  const s = await fixture(),
    id = await s.session('Waiting');
  const run = await s.run(id, 'wait for person', 'approval');
  expect(await s.ok('/projects/default/inbox')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'decision', sessionId: id, runId: run }),
    ]),
  );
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
  const { revision } = await s.ok('/sessions/' + removed);
  expect(
    (await s.call('/sessions/' + removed, 'DELETE', { expectedRevision: revision })).status,
  ).toBe(204);
  const newId = await s.run(kept, 'new short one');
  const next = await s.ok(feed + '?after=' + encodeURIComponent(before.cursor));
  expect(next.facts).toEqual([{ sessionId: kept, runId: newId, outcome: 'succeeded' }]);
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
