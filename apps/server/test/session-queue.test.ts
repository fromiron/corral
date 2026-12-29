import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, RestCorralRepository } from '@corral/client';
import {
  type AgentAdapter,
  type CreateRunRequest,
  type DeliveredDirective,
  type ImageAttachment,
  type RunCommand,
  type RunEvent,
  type RunReference,
  SCHEMA_VERSION,
  type TextAttachment,
} from '@corral/contracts';
import {
  createTextAttachment,
  entryStartReferences,
  type NewSessionEntry,
  queuedSessionCommandId,
  queueSubmissionRevision,
  type SessionEntry,
  type SessionEntryStart,
  waitForProjection,
} from '@corral/core';
import { openDatabase, SqliteCorralRepository, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { type CorralServer, startCorralServer } from '../src/index.ts';

// The server starts a work session's first queued request when this process sees a run of
// that session end (features/composer-flow.md, "대기 요청과 넘겨받기").

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const START: SessionEntryStart = {
  choice: { modelProfile: 'model-a' },
  mode: 'mock',
};
const TOKEN = 'test-session-queue-0123456789abcdef0';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==';

async function boot(root: string, turns = 1) {
  vi.stubEnv('CORRAL_CONFIG_DIR', join(root, 'profile'));
  cleanup.push(() => {
    vi.unstubAllEnvs();
  });
  const read: DeliveredDirective[] = [];
  let refuseInterrupt = false;
  let beforeDispatch: { entered: Gate; resume: Gate; refuse: boolean } | undefined;
  let hold: Gate | null = null;
  // A run named here waits on its own gate after the shared one opens.
  const runGates = new Map<string, Gate>();
  const scripted = new ScriptedAgentAdapter({
    turns,
    collaborate: false,
    appendNotes: false,
    beforeReply: async (_turn, input) => {
      await hold?.wait();
      await runGates.get(input.runId)?.wait();
    },
    reply: (_turn, _input, permit) => {
      read.push(...permit.directives);
      return 'Done.';
    },
  });
  // Handles take an interrupt (the reply still finishes), so an interrupt is not lowered.
  const interrupted: string[] = [];
  const agents: AgentAdapter = {
    async start(input, host) {
      let cancelled = false;
      const handle = await scripted.start(input, {
        ...host,
        modelRequestDispatched: async (id) => {
          const pause = beforeDispatch;
          if (pause) {
            beforeDispatch = undefined;
            pause.entered.open();
            await pause.resume.wait();
            if (cancelled) throw new Error('provider connection closed without a handoff report');
            if (pause.refuse) {
              await host.modelRequestNotDispatched?.(id, 'adapter_refused');
              throw new Error('fixture refused provider payload');
            }
          }
          await host.modelRequestDispatched?.(id);
        },
      });
      return {
        ...handle,
        cancel: (reason) => {
          cancelled = true;
          return handle.cancel(reason);
        },
        interrupt: (d) => {
          if (refuseInterrupt) throw new Error('private adapter detail');
          interrupted.push(d.directiveId);
        },
      };
    },
  };
  const server: CorralServer = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: TOKEN,
    agents,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await server.close();
  };
  cleanup.push(() => {
    hold?.open();
    for (const gate of runGates.values()) gate.open();
    return close();
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token: TOKEN }),
  });
  const headers = {
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    origin: server.url,
  };
  const call: typeof fetch = (input, init = {}) => {
    const merged = new Headers(init.headers);
    for (const [key, value] of Object.entries(headers)) merged.set(key, value);
    if (init.body && !merged.has('content-type')) merged.set('content-type', 'application/json');
    return fetch(input, { ...init, headers: merged });
  };
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await call(`${server.url}/api/v1${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const repository = new RestCorralRepository({ baseUrl: server.url, fetch: call });
  const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
  /** Saves a 1x1 PNG in the session, as the composer does before it sends an image. */
  const upload = async (sessionId: string, name = 'pixel.png') => {
    const response = await call(`${server.url}/api/v1/sessions/${sessionId}/images?name=${name}`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: Buffer.from(PNG, 'base64'),
    });
    if (response.status !== 201) throw new Error(`upload ${response.status}`);
    return (await response.json()) as ImageAttachment;
  };
  return {
    server,
    interrupted,
    read,
    refuseInterrupt() {
      refuseInterrupt = true;
    },
    pauseDispatch(refuse = false) {
      const pause = { entered: new Gate(), resume: new Gate(), refuse };
      beforeDispatch = pause;
      return pause;
    },
    close,
    send,
    upload,
    repository,
    transport,
    hold() {
      const gate = new Gate();
      hold = gate;
      return gate;
    },
    holdRun(runId: string) {
      const gate = new Gate();
      runGates.set(runId, gate);
      return gate;
    },
  };
}

async function setup(turns = 1) {
  const root = mkdtempSync(join(tmpdir(), 'corral-session-queue-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const s = await boot(root, turns);
  const session = async () => {
    const created = await s.repository.createSession({ projectId: 'default', title: 'Queue' });
    if (!created.ok) throw new Error(created.message);
    return created.session;
  };
  const ask = (sessionId: string, commandId: string, brief = 'First request.') =>
    s.transport.startRun({ schemaVersion: '0.1', commandId, sessionId, brief, ...START });
  const queue = async (sessionId: string, text: string, extra: Partial<NewSessionEntry> = {}) => {
    const added = await s.repository.addSessionEntry(sessionId, {
      intent: 'queue',
      text,
      state: 'queued',
      ...extra,
    });
    if (!added.ok) throw new Error(added.message);
    const entry = added.session.entries.at(-1);
    if (!entry) throw new Error('no entry');
    return entry;
  };
  const ended = (runId: string | null) =>
    waitForProjection(s.transport, runId ?? '', (p) =>
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
    );
  const entryOf = async (sessionId: string, entryId: string) =>
    (await s.repository.getSession(sessionId))?.entries.find((e) => e.entryId === entryId);
  /** Polls until the entry leaves `queued`, or returns it still queued after the wait. */
  const settledEntry = async (sessionId: string, entryId: string, ms = 2_000) => {
    const until = Date.now() + ms;
    for (;;) {
      const entry = await entryOf(sessionId, entryId);
      if (entry?.state !== 'queued' || Date.now() > until) return entry;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const runsOf = (sessionId: string) =>
    s.server.coordinator.listRuns().filter((run) => run.sessionId === sessionId);
  return { ...s, root, session, ask, queue, ended, entryOf, settledEntry, runsOf };
}

it('saves autoStart with the session, true by default, under its revision', async () => {
  const s = await setup();
  const session = await s.session();
  expect(session.autoStart).toBe(true);
  const off = await s.send('PATCH', `/sessions/${session.sessionId}`, {
    autoStart: false,
    expectedRevision: 1,
  });
  expect(off.status).toBe(200);
  expect(off.body.session).toMatchObject({ autoStart: false, revision: 2 });
  expect(await s.repository.getSession(session.sessionId)).toMatchObject({ autoStart: false });
  const stale = await s.send('PATCH', `/sessions/${session.sessionId}`, {
    autoStart: true,
    expectedRevision: 1,
  });
  expect(stale.status).toBe(409);
  const invalid = await s.send('PATCH', `/sessions/${session.sessionId}`, {
    autoStart: 'yes',
    expectedRevision: 2,
  });
  expect(invalid.status).toBe(400);
  const on = await s.repository.updateSession(session.sessionId, {
    autoStart: true,
    expectedRevision: 2,
  });
  expect(on).toMatchObject({ ok: true, session: { autoStart: true, revision: 3 } });
});

it('starts the first queued request once when the run ends, and records its run', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const next = await s.queue(session.sessionId, 'Second request.', { start: START });
  const later = await s.queue(session.sessionId, 'Third request.', { start: START });
  gate.open();
  await s.ended(first.runId);
  const started = await s.settledEntry(session.sessionId, next.entryId);
  expect(started).toMatchObject({ state: 'started', detail: null });
  expect(started?.runId).toBeTruthy();
  expect(started?.runId).not.toBe(first.runId);
  const second = await s.transport.getRunSnapshot(started?.runId ?? '');
  expect(second?.input.brief).toContain('Second request.');
  await s.ended(started?.runId ?? null);
  // The third starts after the second ends, not before.
  const third = await s.settledEntry(session.sessionId, later.entryId);
  expect(third).toMatchObject({ state: 'started' });
  await s.ended(third?.runId ?? null);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(s.runsOf(session.sessionId)).toHaveLength(3);
});

it('keeps queued work intact while archived and starts it once after restore', async () => {
  const s = await setup();
  const { sessionId, revision } = await s.session();
  const path = `/sessions/${sessionId}`;
  const off = await s.send('PATCH', path, { autoStart: false, expectedRevision: revision });
  expect(off.status).toBe(200);
  const queue = await s.queue(sessionId, 'Saved request.', { start: START });
  const current = await s.repository.getSession(sessionId);
  const archived = await s.send('PATCH', path, {
    archived: true,
    expectedRevision: current?.revision,
  });
  expect(archived.status).toBe(200);
  const on = await s.send('PATCH', path, {
    autoStart: true,
    expectedRevision: archived.body.session.revision,
  });
  expect(on.status).toBe(200);
  const another = await s.queue(sessionId, 'Another saved request.', { start: START });
  expect(await s.settledEntry(sessionId, queue.entryId, 600)).toMatchObject({
    state: 'queued',
    text: queue.text,
  });
  expect(s.runsOf(sessionId)).toHaveLength(0);
  const beforeRestore = await s.repository.getSession(sessionId);
  const restored = await s.send('PATCH', path, {
    archived: false,
    expectedRevision: beforeRestore?.revision,
  });
  expect(restored.status).toBe(200);
  const started = await s.settledEntry(sessionId, queue.entryId);
  expect(started).toMatchObject({ state: 'started', text: queue.text });
  await s.ended(started?.runId ?? null);
  expect(await s.settledEntry(sessionId, another.entryId)).toMatchObject({ state: 'started' });
  expect(s.runsOf(sessionId)).toHaveLength(2);
  expect(await s.repository.getSession(sessionId)).toMatchObject({ archivedAt: null });
});

it('uses the queued model even after the default changes', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_wait');
  const entry = await s.queue(session.sessionId, 'Find the bug.', { start: START });
  const current = await s.repository.getSession(session.sessionId);
  if (!current) throw new Error('missing session');
  const changed = await s.repository.updateSession(session.sessionId, {
    expectedRevision: current.revision,
    choice: { modelProfile: 'model-b' },
  });
  expect(changed.ok).toBe(true);
  gate.open();
  await s.ended(first.runId);
  const next = await s.settledEntry(session.sessionId, entry.entryId);
  expect(next?.state).toBe('started');
  expect((await s.transport.getRunSnapshot(next?.runId ?? ''))?.main.modelProfile).toBe(
    START.choice.modelProfile,
  );
  expect((await s.repository.getSession(session.sessionId))?.choice?.modelProfile).toBe('model-b');
});

it('a screen starting the same entry reaches the same single run', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const entry = await s.queue(session.sessionId, 'Second request.', { start: START });
  gate.open();
  await s.ended(first.runId);
  const started = await s.settledEntry(session.sessionId, entry.entryId);
  expect(started?.state).toBe('started');
  const commandId = queuedSessionCommandId(session.sessionId, entry);
  const same = await s.transport.startRun({
    schemaVersion: '0.1',
    ...START,
    commandId,
    sessionId: session.sessionId,
    brief: 'Second request.',
    conversation: { throughRunId: first.runId ?? '' },
  });
  expect(same.runId).toBe(started?.runId);
  const other = await s.send('POST', '/runs', {
    schemaVersion: '0.1',
    ...START,
    choice: { modelProfile: 'model-b' },
    commandId,
    sessionId: session.sessionId,
    brief: 'Second request.',
  });
  expect(other.body.receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(await s.entryOf(session.sessionId, entry.entryId)).toEqual(started);
  await s.ended(started?.runId ?? null);
  expect(s.runsOf(session.sessionId)).toHaveLength(2);
});

it('leaves the entry alone when another start of its command owns the outcome', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const entry = await s.queue(session.sessionId, 'Second request.', { start: START });
  // Another tab started this entry with a different snapshot and has not saved it yet.
  const screen = await s.send('POST', '/runs', {
    schemaVersion: '0.1',
    ...START,
    choice: { modelProfile: 'model-b' },
    taskScope: 'review_only',
    commandId: queuedSessionCommandId(session.sessionId, entry),
    sessionId: session.sessionId,
    brief: 'Second request.',
  });
  expect(screen.status).toBe(201);
  gate.open();
  await s.ended(first.runId);
  await s.ended(screen.body.runId);
  expect(await s.settledEntry(session.sessionId, entry.entryId, 400)).toMatchObject({
    state: 'queued',
    runId: null,
  });
  expect(s.runsOf(session.sessionId)).toHaveLength(2);
});

// A queued request starts as the same request sent now as a new one would: its references,
// text attachments and images, in that order (features/composer-flow.md "합류 대상").
async function queuedWithReferences(withImage = false) {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const image = withImage ? await s.upload(session.sessionId) : null;
  const attachment = createTextAttachment('notes.txt', 'text/plain', 'attached words');
  const references: RunReference[] = [
    { kind: 'folder', path: 'docs' },
    { kind: 'file', path: 'src/a.ts', lines: { start: 2, end: 4 } },
  ];
  const entry = await s.queue(session.sessionId, 'Second request.', {
    start: START,
    references,
    attachments: [attachment],
    ...(image ? { images: [image] } : {}),
  });
  const commandId = queuedSessionCommandId(session.sessionId, entry);
  // The body a screen starts this entry with (apps/studio composer/queue.ts).
  const body = {
    ...START,
    commandId,
    sessionId: session.sessionId,
    brief: 'Second request.',
    conversation: { throughRunId: first.runId ?? '' },
    references: [...references, attachment, ...(image ? [image] : [])],
  };
  return { ...s, session, gate, first, image, entry, commandId, body };
}

it('starts a queued request with its references and text attachments in order, as a person would', async () => {
  const s = await queuedWithReferences();
  expect(entryStartReferences(s.entry)).toEqual(s.body.references);
  s.gate.open();
  await s.ended(s.first.runId);
  const started = await s.settledEntry(s.session.sessionId, s.entry.entryId);
  expect(started).toMatchObject({ state: 'started', detail: null });
  const record = await s.transport.getRunSnapshot(started?.runId ?? '');
  const brief = record?.input.brief ?? '';
  const at = ['- folder docs/', '- file src/a.ts (lines 2-4)', 'notes.txt'].map((line) =>
    brief.indexOf(line),
  );
  expect(at.every((index) => index > 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  // A person starting the same entry, or starting it again after a lost answer, reaches it.
  for (let n = 0; n < 2; n++) {
    const same = await s.transport.startRun({ ...s.body, schemaVersion: '0.1' });
    expect(same.receipt.error ?? null).toBeNull();
    expect(same.runId).toBe(started?.runId);
  }
  // Without one of its references, or with them reordered, it is another request.
  for (const references of [
    s.body.references.slice(1),
    [s.body.references[1], s.body.references[0], ...s.body.references.slice(2)],
  ]) {
    const other = await s.send('POST', '/runs', {
      schemaVersion: '0.1',
      ...s.body,
      references,
    });
    expect(other.body.receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
  }
  await s.ended(started?.runId ?? null);
  expect(s.runsOf(s.session.sessionId)).toHaveLength(2);
});

it('starts a queued request with its image: a model without image input refuses it', async () => {
  // Mock models take no images, so the image reaching the start shows as this refusal; the
  // order with images is fixed in session-queue-unit.test.ts.
  const s = await queuedWithReferences(true);
  expect(s.entry.images).toEqual([s.image]);
  s.gate.open();
  await s.ended(s.first.runId);
  expect(await s.settledEntry(s.session.sessionId, s.entry.entryId)).toMatchObject({
    state: 'refused',
    runId: null,
    detail: 'this model has no confirmed image input support',
    images: [s.image],
  });
  expect(s.runsOf(s.session.sessionId)).toHaveLength(1);
});

it('does not start with autoStart off, unless the entry was carried over', async () => {
  const s = await setup();
  const session = await s.session();
  const off = await s.repository.updateSession(session.sessionId, {
    autoStart: false,
    expectedRevision: 1,
  });
  if (!off.ok) throw new Error(off.message);
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const plain = await s.queue(session.sessionId, 'Wait for me.', { start: START });
  gate.open();
  await s.ended(first.runId);
  expect(await s.settledEntry(session.sessionId, plain.entryId, 400)).toMatchObject({
    state: 'queued',
    runId: null,
  });
  expect(s.runsOf(session.sessionId)).toHaveLength(1);

  // A carried entry starts even with autoStart off. Only the server writes carriedFrom.
  const other = await s.session();
  const off2 = await s.repository.updateSession(other.sessionId, {
    autoStart: false,
    expectedRevision: 1,
  });
  if (!off2.ok) throw new Error(off2.message);
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  cleanup.push(() => {
    db.close();
  });
  const direct = new SqliteCorralRepository(db, { clock: new FakeClock() });
  const held = s.hold();
  const run = await s.ask(other.sessionId, 'cmd_carried_first');
  const carried = await direct.addSessionEntry(other.sessionId, {
    intent: 'queue',
    text: 'Read this after all.',
    state: 'queued',
    start: START,
    carriedFrom: 'dir_original',
  });
  if (!carried.ok) throw new Error(carried.message);
  const carriedEntry = carried.session.entries.at(-1);
  held.open();
  await s.ended(run.runId);
  expect(await s.settledEntry(other.sessionId, carriedEntry?.entryId ?? '')).toMatchObject({
    state: 'started',
    carriedFrom: 'dir_original',
  });
});

it('leaves an entry without a start snapshot queued, and does not skip past it', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const bare = await s.queue(session.sessionId, 'No snapshot.');
  const behind = await s.queue(session.sessionId, 'Behind it.', { start: START });
  gate.open();
  await s.ended(first.runId);
  expect(await s.settledEntry(session.sessionId, bare.entryId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(await s.entryOf(session.sessionId, behind.entryId)).toMatchObject({ state: 'queued' });
  expect(s.runsOf(session.sessionId)).toHaveLength(1);
});

it('waits while another run of the session is still open', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const a = await s.ask(session.sessionId, 'cmd_a', 'Run A.');
  const b = await s.transport.startRun({
    ...START,
    schemaVersion: '0.1',
    taskScope: 'review_only',
    sessionId: session.sessionId,
    commandId: 'cmd_b',
    brief: 'Run B.',
  });
  const holdB = s.holdRun(b.runId ?? '');
  const entry = await s.queue(session.sessionId, 'After both.', { start: START });
  gate.open();
  await s.ended(a.runId);
  expect(await s.settledEntry(session.sessionId, entry.entryId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(session.sessionId)).toHaveLength(2);
  holdB.open();
  await s.ended(b.runId);
  const started = await s.settledEntry(session.sessionId, entry.entryId);
  expect(started).toMatchObject({ state: 'started' });
  expect(s.runsOf(session.sessionId)).toHaveLength(3);
});

it('records a refused start on the entry with its reason', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const entry = await s.queue(session.sessionId, 'Use a missing check.', {
    start: {
      ...START,
      checkIds: ['missing'],
    },
  });
  gate.open();
  await s.ended(first.runId);
  const refused = await s.settledEntry(session.sessionId, entry.entryId);
  expect(refused).toMatchObject({ state: 'refused', runId: null });
  expect(refused?.detail).toBeTruthy();
  expect(refused?.refusal?.code).toBeTruthy();
});

it('does not start the queue on restart behind runs that already ended', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const entry = await s.queue(session.sessionId, 'After a restart.', { start: START });
  // The run is still open when the server stops; the next process finds it ended.
  await Promise.all([s.close(), Promise.resolve().then(() => gate.open())]);
  const again = await boot(s.root);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = await again.repository.getSession(session.sessionId);
  expect(after?.entries.find((e) => e.entryId === entry.entryId)).toMatchObject({
    state: 'queued',
    runId: null,
  });
  expect(
    again.server.coordinator.listRuns().filter((run) => run.sessionId === session.sessionId),
  ).toHaveLength(1);
  expect(first.runId).toBeTruthy();
});

it('continues through the ended run that started last when two runs end out of order', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const a = await s.ask(session.sessionId, 'cmd_a', 'Run A.');
  const holdA = s.holdRun(a.runId ?? '');
  const b = await s.transport.startRun({
    ...START,
    schemaVersion: '0.1',
    taskScope: 'review_only',
    sessionId: session.sessionId,
    commandId: 'cmd_b',
    brief: 'Run B.',
  });
  const entry = await s.queue(session.sessionId, 'After both.', { start: START });
  // B, started later, ends first; A ends last.
  gate.open();
  await s.ended(b.runId);
  holdA.open();
  await s.ended(a.runId);
  const started = await s.settledEntry(session.sessionId, entry.entryId);
  expect(started).toMatchObject({ state: 'started' });
  // The screen sends the same payload: the ended run that started last.
  const screen = await s.transport.startRun({
    schemaVersion: '0.1',
    ...START,
    commandId: queuedSessionCommandId(session.sessionId, entry),
    sessionId: session.sessionId,
    brief: 'After both.',
    conversation: { throughRunId: b.runId ?? '' },
  });
  expect(screen.receipt.error).toBeUndefined();
  expect(screen.runId).toBe(started?.runId);
});

it('refuses a carried source sent over HTTP', async () => {
  const s = await setup();
  const session = await s.session();
  const refused = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'queue',
    text: 'Pretend to be carried.',
    state: 'queued',
    start: START,
    carriedFrom: 'dir_forged',
  });
  expect(refused.status).toBe(400);
  expect(refused.body.error.code).toBe('SCHEMA_INVALID');
  expect((await s.repository.getSession(session.sessionId))?.entries).toEqual([]);
});

it('starts a request queued while the session has no open run, once', async () => {
  const s = await setup();
  const session = await s.session();
  const first = await s.ask(session.sessionId, 'cmd_first');
  await s.ended(first.runId);
  const entry = await s.queue(session.sessionId, 'Arrived late.', { start: START });
  const started = await s.settledEntry(session.sessionId, entry.entryId);
  expect(started).toMatchObject({ state: 'started' });
  await s.ended(started?.runId ?? null);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(s.runsOf(session.sessionId)).toHaveLength(2);
  // A request queued in a session that never ran starts too, without a conversation run.
  const fresh = await s.session();
  const alone = await s.queue(fresh.sessionId, 'First of all.', { start: START });
  expect(await s.settledEntry(fresh.sessionId, alone.entryId)).toMatchObject({ state: 'started' });
});

it('a request queued with no open run waits without autoStart or a start snapshot', async () => {
  const s = await setup();
  const off = await s.session();
  const saved = await s.repository.updateSession(off.sessionId, {
    autoStart: false,
    expectedRevision: 1,
  });
  if (!saved.ok) throw new Error(saved.message);
  const waiting = await s.queue(off.sessionId, 'Wait for me.', { start: START });
  const bare = await s.session();
  const noSnapshot = await s.queue(bare.sessionId, 'No snapshot.');
  expect(await s.settledEntry(off.sessionId, waiting.entryId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(await s.settledEntry(bare.sessionId, noSnapshot.entryId, 100)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(off.sessionId)).toHaveLength(0);
  expect(s.runsOf(bare.sessionId)).toHaveLength(0);
});

it('a request queued behind an open run starts when that run ends', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  const entry = await s.queue(session.sessionId, 'Behind the open run.', { start: START });
  expect(await s.settledEntry(session.sessionId, entry.entryId, 300)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(session.sessionId)).toHaveLength(1);
  gate.open();
  await s.ended(first.runId);
  expect(await s.settledEntry(session.sessionId, entry.entryId)).toMatchObject({
    state: 'started',
  });
});

it('a restart alone starts nothing, even with autoStart back on', async () => {
  const s = await setup();
  const session = await s.session();
  const off = await s.repository.updateSession(session.sessionId, {
    autoStart: false,
    expectedRevision: 1,
  });
  if (!off.ok) throw new Error(off.message);
  const entry = await s.queue(session.sessionId, 'Left for later.', { start: START });
  await s.close();
  const again = await boot(s.root);
  const on = await again.repository.updateSession(session.sessionId, {
    autoStart: true,
    expectedRevision: 2,
  });
  if (!on.ok) throw new Error(on.message);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(
    (await again.repository.getSession(session.sessionId))?.entries.find(
      (e) => e.entryId === entry.entryId,
    ),
  ).toMatchObject({ state: 'queued', runId: null });
  expect(
    again.server.coordinator.listRuns().filter((run) => run.sessionId === session.sessionId),
  ).toHaveLength(0);
});

it('accepts a start snapshot on a new request, and saving a non-queued entry starts nothing', async () => {
  const s = await setup();
  const session = await s.session();
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  cleanup.push(() => {
    db.close();
  });
  const direct = new SqliteCorralRepository(db, { clock: new FakeClock() });
  // Written past the HTTP route, so nothing looked at the queue yet.
  const waiting = await direct.addSessionEntry(session.sessionId, {
    intent: 'queue',
    text: 'Waiting in the queue.',
    state: 'queued',
    start: START,
  });
  if (!waiting.ok) throw new Error(waiting.message);
  const waitingId = waiting.session.entries.at(-1)?.entryId ?? '';
  const sent = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'next',
    text: 'Started by the screen.',
    state: 'started',
    runId: null,
    commandId: 'cmd_screen',
    start: START,
  });
  expect(sent.status).toBe(201);
  expect(sent.body.session.entries.at(-1)).toMatchObject({
    intent: 'next',
    runId: null,
    start: START,
  });
  const refused = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'next',
    text: 'Refused by the server.',
    state: 'refused',
    detail: 'no',
    start: START,
  });
  expect(refused.status).toBe(201);
  expect(await s.settledEntry(session.sessionId, waitingId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(session.sessionId)).toHaveLength(0);
  // A queued save does look: the first queued entry starts, not the one just added.
  s.hold();
  const later = await s.queue(session.sessionId, 'Queued after it.', { start: START });
  expect(await s.settledEntry(session.sessionId, waitingId)).toMatchObject({ state: 'started' });
  expect(await s.entryOf(session.sessionId, later.entryId)).toMatchObject({ state: 'queued' });
  expect(s.runsOf(session.sessionId)).toHaveLength(1);
});

it('starts the queued request behind new requests that started or were refused', async () => {
  const s = await setup();
  const session = await s.session();
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_first');
  // The screen records its new requests with their snapshots ahead of the queue.
  const sent = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'next',
    text: 'First request.',
    state: 'started',
    runId: first.runId,
    commandId: 'cmd_first',
    start: START,
  });
  expect(sent.status).toBe(201);
  const refused = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'next',
    text: 'Refused by the server.',
    state: 'refused',
    detail: 'no',
    start: START,
  });
  expect(refused.status).toBe(201);
  const entry = await s.queue(session.sessionId, 'Behind both.', { start: START });
  gate.open();
  await s.ended(first.runId);
  const started = await s.settledEntry(session.sessionId, entry.entryId);
  expect(started).toMatchObject({ state: 'started' });
  const second = await s.transport.getRunSnapshot(started?.runId ?? '');
  expect(second?.input.brief).toContain('Behind both.');
  // Once that run ends too, the earlier new requests are not started again.
  await s.ended(started?.runId ?? null);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(s.runsOf(session.sessionId)).toHaveLength(2);
  expect(
    (await s.repository.getSession(session.sessionId))?.entries.map((e) => [e.state, e.runId]),
  ).toEqual([
    ['started', first.runId],
    ['refused', null],
    ['started', started?.runId],
  ]);
});

it('refuses a start snapshot on a steer over HTTP, and starts nothing', async () => {
  const s = await setup();
  const session = await s.session();
  const bare: SessionEntryStart = { choice: { modelProfile: 'model-a' }, mode: 'mock' };
  const refused = await s.send('POST', `/sessions/${session.sessionId}/entries`, {
    intent: 'steer',
    text: 'Steer with a snapshot.',
    state: 'queued',
    start: bare,
  });
  expect(refused.status).toBe(400);
  expect(refused.body.error.message).toBe('a start request requires a valid new or queued request');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect((await s.repository.getSession(session.sessionId))?.entries).toEqual([]);
  expect(s.runsOf(session.sessionId)).toHaveLength(0);
});

// A person's message the target never read is carried over when the target succeeded first
// (features/composer-flow.md, "대기 요청과 넘겨받기").
async function carrySetup(options: { autoStart?: boolean } = {}) {
  const s = await setup();
  const session = await s.session();
  if (options.autoStart === false) {
    const off = await s.repository.updateSession(session.sessionId, {
      autoStart: false,
      expectedRevision: 1,
    });
    if (!off.ok) throw new Error(off.message);
  }
  const gate = s.hold();
  const first = await s.ask(session.sessionId, 'cmd_carry_first');
  // The screen records the new request with the start it sent.
  const sent = await s.repository.addSessionEntry(session.sessionId, {
    intent: 'next',
    text: 'First request.',
    state: 'started',
    runId: first.runId,
    commandId: 'cmd_carry_first',
    start: START,
  });
  if (!sent.ok) throw new Error(sent.message);
  // Steered after the run's only request went out, so nothing reads the message any more.
  const projection = await waitForProjection(
    s.transport,
    first.runId ?? '',
    (p) => Object.keys(p.modelCalls).length > 0,
  );
  const steer = (
    text: string,
    commandId: string,
    extra: { delivery?: 'interrupt'; attachments?: TextAttachment[] } = {},
  ) =>
    s.transport.sendCommand({
      schemaVersion: SCHEMA_VERSION,
      commandId,
      runId: first.runId ?? '',
      type: 'steer',
      payload: {
        targetExecutionId: projection.executionOrder[0] ?? '',
        text,
        delivery: 'next_request',
        ...extra,
      },
    } as RunCommand);
  const carried = async (ms = 2_000) => {
    const until = Date.now() + ms;
    for (;;) {
      const found = (await s.repository.getSession(session.sessionId))?.entries.find(
        (e) => e.carriedFrom,
      );
      if ((found && found.state !== 'queued') || Date.now() > until) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return { ...s, session, gate, first, steer, carried };
}

it('starts an unread message as a new request when its target succeeded, even with autoStart off', async () => {
  const s = await carrySetup({ autoStart: false });
  const attachment = createTextAttachment('notes.txt', 'text/plain', 'attached words');
  const receipt = await s.steer('Also check the tests.', 'steer_carry', {
    attachments: [attachment],
  });
  expect(receipt.status).toBe('queued');
  const plain = await s.queue(s.session.sessionId, 'Plain queued request.', { start: START });
  s.gate.open();
  const done = await s.ended(s.first.runId);
  expect(done.status).toBe('succeeded');
  const directiveId = done.directiveOrder[0] ?? '';
  expect(done.directives[directiveId]?.status).toBe('expired');
  const carried = await s.carried();
  expect(carried).toMatchObject({
    intent: 'queue',
    state: 'started',
    text: 'Also check the tests.',
    attachments: [attachment],
    start: START,
    carriedFrom: directiveId,
  });
  // A carried directive keeps only what an instruction carries.
  expect(carried).not.toHaveProperty('images');
  expect(carried).not.toHaveProperty('references');
  expect(carried?.runId).toBeTruthy();
  const record = await s.transport.getRunSnapshot(carried?.runId ?? '');
  expect(record?.input.brief).toContain('Also check the tests.');
  expect(JSON.stringify(record)).toContain('notes.txt');
  // The plain request behind it keeps waiting for a person: autoStart is off.
  await s.ended(carried?.runId ?? null);
  expect(await s.settledEntry(s.session.sessionId, plain.entryId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(s.session.sessionId)).toHaveLength(2);
  // The directive's record stays expired.
  const again = await waitForProjection(s.transport, s.first.runId ?? '', () => true);
  expect(again.directives[directiveId]?.status).toBe('expired');
});

it('carries an interrupt that was never read the same way', async () => {
  const s = await carrySetup();
  // Sent once the target's handle exists and its only request is out.
  const receipt = await s.steer('Cut in here.', 'steer_carry_cut', { delivery: 'interrupt' });
  expect(receipt).toMatchObject({ status: 'queued', requestedBoundary: 'immediate' });
  const accepted = await new Promise<RunEvent>((resolve) => {
    const stop = s.transport.subscribe(s.first.runId ?? '', 0, {
      onEvent: (event) => {
        if (event.type !== 'directive.accepted') return;
        stop();
        resolve(event);
      },
    });
  });
  expect(accepted?.type === 'directive.accepted' && accepted.payload.delivery).toBe('interrupt');
  const directiveId = accepted?.type === 'directive.accepted' ? accepted.payload.directiveId : '';
  expect(s.interrupted).toEqual([directiveId]);
  s.gate.open();
  const done = await s.ended(s.first.runId);
  expect(done.directives[directiveId]?.status).toBe('expired');
  const carried = await s.carried();
  expect(carried).toMatchObject({ state: 'started', text: 'Cut in here.' });
  await s.ended(carried?.runId ?? null);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(s.runsOf(s.session.sessionId)).toHaveLength(2);
});

it('does not carry a message a cancelled run never delivered, and starts no run', async () => {
  const s = await carrySetup();
  await s.steer('Never mind.', 'steer_carry_cancel');
  await s.transport.sendCommand({
    schemaVersion: SCHEMA_VERSION,
    commandId: 'cancel_carry',
    runId: s.first.runId ?? '',
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'stop' },
  } as RunCommand);
  s.gate.open();
  const done = await s.ended(s.first.runId);
  expect(done.status).toBe('cancelled');
  expect(Object.values(done.directives).map((d) => d.status)).toEqual(['not_delivered']);
  expect(await s.carried(400)).toBeUndefined();
  expect(s.runsOf(s.session.sessionId)).toHaveLength(1);
});

// Carried, then the person cancelled the run the message came from: autoStart decides.
async function carriedThenCancelled(autoStart: boolean) {
  const s = await carrySetup({ autoStart });
  await s.steer('Read this after all.', 'steer_then_cancel');
  const open = await waitForProjection(s.transport, s.first.runId ?? '', () => true);
  const directiveId = open.directiveOrder[0] ?? '';
  // The carry already happened (its target succeeded); written as the server writes it.
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  cleanup.push(() => {
    db.close();
  });
  const direct = new SqliteCorralRepository(db, { clock: new FakeClock() });
  const added = await direct.addSessionEntry(s.session.sessionId, {
    intent: 'queue',
    text: 'Read this after all.',
    state: 'queued',
    start: START,
    carriedFrom: directiveId,
  });
  if (!added.ok) throw new Error(added.message);
  const carriedId = added.session.entries.at(-1)?.entryId ?? '';
  await s.transport.sendCommand({
    schemaVersion: SCHEMA_VERSION,
    commandId: 'cancel_after_carry',
    runId: s.first.runId ?? '',
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'stop' },
  } as RunCommand);
  s.gate.open();
  expect((await s.ended(s.first.runId)).status).toBe('cancelled');
  return { ...s, carriedId };
}

it('with autoStart off, a request carried from a run the person cancelled stays queued, also after a restart', async () => {
  const s = await carriedThenCancelled(false);
  expect(await s.settledEntry(s.session.sessionId, s.carriedId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(s.session.sessionId)).toHaveLength(1);
  // Another run of the session that succeeds later does not give the carry back.
  const second = await s.ask(s.session.sessionId, 'cmd_after_cancel', 'Another request.');
  await s.ended(second.runId);
  expect(await s.settledEntry(s.session.sessionId, s.carriedId, 400)).toMatchObject({
    state: 'queued',
  });
  expect(s.runsOf(s.session.sessionId)).toHaveLength(2);
  // After a restart, a new queued request makes the server look at the queue again.
  await s.close();
  const again = await boot(s.root);
  const queued = await again.repository.addSessionEntry(s.session.sessionId, {
    intent: 'queue',
    text: 'Queued after the restart.',
    state: 'queued',
    start: START,
  });
  if (!queued.ok) throw new Error(queued.message);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = await again.repository.getSession(s.session.sessionId);
  expect(after?.entries.find((e) => e.entryId === s.carriedId)).toMatchObject({ state: 'queued' });
  expect(
    again.server.coordinator.listRuns().filter((run) => run.sessionId === s.session.sessionId),
  ).toHaveLength(2);
});

it('with autoStart on, a request carried from a run the person cancelled starts as any queued request', async () => {
  const s = await carriedThenCancelled(true);
  const started = await s.settledEntry(s.session.sessionId, s.carriedId);
  expect(started).toMatchObject({ state: 'started' });
  expect(s.runsOf(s.session.sessionId)).toHaveLength(2);
});

it('freezes the composer choice at start and never remembers a queued override or a replayed send', async () => {
  const s = await setup();
  const session = await s.session();
  const id = session.sessionId;
  const path = `/sessions/${id}/permission-mode`;
  expect(
    (await s.send('POST', path, { permissionMode: 'accept_edits', expectedRevision: 0 })).status,
  ).toBe(200);
  const gate = s.hold();
  const first = await s.ask(id, 'permission_first');
  expect(s.server.coordinator.getRunSnapshot(first.runId!)).toMatchObject({
    permissionMode: 'accept_edits',
    permissionModeSource: 'conversation',
  });
  const queued = await s.queue(id, 'Run the queue.', {
    start: { ...START, permissionMode: 'ask' },
    permissionMode: 'ask',
  });
  expect((await s.send('POST', path, { permissionMode: 'auto', expectedRevision: 1 })).status).toBe(
    200,
  );
  expect((await s.ask(id, 'permission_first')).runId).toBe(first.runId);
  gate.open();
  await s.ended(first.runId);
  await vi.waitFor(async () => {
    const entry = await s.entryOf(id, queued.entryId);
    expect(entry?.runId).toBeTruthy();
    expect(s.server.coordinator.getRunSnapshot(entry!.runId!)).toMatchObject({
      permissionMode: 'ask',
      permissionModeSource: 'request',
    });
  });
  expect((await s.send('GET', path)).body).toMatchObject({ permissionMode: 'auto', revision: 2 });
  expect(s.server.coordinator.getRunSnapshot(first.runId!)).toMatchObject({
    permissionMode: 'accept_edits',
    permissionModeSource: 'conversation',
  });
});

async function steerQueueFixture(turns = 2, autoStart = false) {
  const s = await setup(turns);
  const session = await s.session();
  if (!autoStart)
    await s.repository.updateSession(session.sessionId, {
      autoStart: false,
      expectedRevision: session.revision,
    });
  const firstReply = s.hold();
  const first = await s.ask(session.sessionId, 'active_turn');
  const runId = first.runId!;
  const active = await waitForProjection(
    s.transport,
    runId,
    (p) => Object.keys(p.modelCalls).length > 0,
  );
  const execution = active.executions[active.executionOrder[0]!]!;
  const revisions = new Map<string, string>();
  const queue = async (...args: Parameters<typeof s.queue>) => {
    const entry = await s.queue(...args);
    const current = await s.repository.getSession(args[0]);
    const offer = current?.queueSteeringOffers?.[entry.entryId];
    if (offer) revisions.set(entry.entryId, offer.entryRevision);
    return entry;
  };
  const command = (entry: SessionEntry, id = 'send_now') => {
    const expectedEntryRevision = revisions.get(entry.entryId);
    if (!expectedEntryRevision) throw new Error('The server did not offer this queue entry');
    return {
      schemaVersion: SCHEMA_VERSION,
      type: 'steer_queued_entry',
      commandId: id,
      runId,
      payload: {
        entryId: entry.entryId,
        expectedEntryRevision,
        targetExecutionId: execution.executionId,
        attemptNo: execution.attemptNo,
      },
    };
  };
  const sendNow = (body: ReturnType<typeof command>) =>
    s.send('POST', `/runs/${body.runId}/commands`, body);
  return {
    ...s,
    queue,
    dispatchCount(directiveId: string) {
      const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
      try {
        return new SqliteRunStore(db)
          .readEvents(runId, 0)
          .filter((e) => e.type === 'directive.dispatched' && e.payload.directiveId === directiveId)
          .length;
      } finally {
        db.close();
      }
    },
    sessionId: session.sessionId,
    firstReply,
    runId,
    execution,
    command,
    sendNow,
  };
}

it('rejects withdrawal after moving, steering or refusing a request and for server-owned queue items', async () => {
  const s = await steerQueueFixture();
  const { sessionId } = s;
  const reject = async (entry: SessionEntry) => {
    const before = await s.entryOf(sessionId, entry.entryId);
    const result = await s.send('POST', `/runs/${entry.commandId}/cancel`, {
      sessionId,
      cancelCommandId: 'cancel_' + entry.commandId,
      queueRevision: queueSubmissionRevision(sessionId, entry),
    });
    expect(result).toMatchObject({ status: 409, body: { error: { code: 'REVISION_CONFLICT' } } });
    expect(await s.entryOf(sessionId, entry.entryId)).toEqual(before);
  };
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    const moved = await s.queue(sessionId, 'Edit it', { start: START, commandId: 'move_to_draft' });
    const edit = await s.repository.updateSessionEntry(sessionId, moved.entryId, {
      state: 'dismissed',
      dismissal: { by: 'person', reason: 'edited' },
    });
    expect(edit.ok).toBe(true);
    await reject(moved);
    const selected = await s.queue(sessionId, 'Add this now', {
      start: START,
      commandId: 'queue_now',
    });
    const receipt = await s.sendNow(s.command(selected));
    expect(receipt.body.queuedSteering.directiveId).toBeTruthy();
    await reject(selected);
    const direct = new SqliteCorralRepository(db, { clock: new FakeClock() });
    for (const entry of [
      { commandId: 'queued_carried', carriedFrom: 'original' },
      {
        commandId: 'queued_resend',
        resend: { of: 'sent', runId: 'run_prior', notBefore: '2027-01-01T10:00:00.000Z' },
      },
      { commandId: 'queued_refused', state: 'refused' as const, detail: 'No capacity' },
    ]) {
      const added = await direct.addSessionEntry(sessionId, {
        intent: 'queue',
        text: 'Later',
        state: 'queued',
        start: START,
        ...entry,
      });
      if (!added.ok) throw new Error(added.message);
      const item = added.session.entries.at(-1);
      if (!item) throw new Error('Missing saved entry');
      await reject(item);
    }
  } finally {
    db.close();
    s.firstReply.open();
  }
});

it('claims a selected queue entry once, returns the original receipt after delivery, and never starts its queued Run', async () => {
  const s = await steerQueueFixture();
  const before = await s.queue(s.sessionId, 'Earlier', { start: START });
  const attachment = createTextAttachment('notes.txt', 'text/plain', 'Immutable notes');
  const selected = await s.queue(s.sessionId, 'Redirect here', {
    start: START,
    attachments: [attachment],
  });
  const body = s.command(selected);
  const view = (await s.send('GET', `/sessions/${s.sessionId}`)).body;
  expect(view.queueSteeringOffers?.[selected.entryId]).toEqual({
    entryRevision: body.payload.expectedEntryRevision,
    reason: null,
  });
  const [one, two] = await Promise.all([s.sendNow(body), s.sendNow(body)]);
  expect(one.body).toMatchObject({
    status: 'accepted',
    queuedSteering: {
      entryId: selected.entryId,
      attemptNo: s.execution.attemptNo,
      executionId: s.execution.executionId,
    },
  });
  expect(two.body).toEqual(one.body);
  const directiveId = one.body.queuedSteering.directiveId;
  expect(s.interrupted).toEqual([directiveId]);
  const competing = await s.sendNow({ ...body, commandId: 'another_sender' });
  expect(competing.body.error).toMatchObject({
    code: 'REVISION_CONFLICT',
    reason: 'entry_claimed',
  });
  expect(await s.entryOf(s.sessionId, selected.entryId)).toMatchObject({
    state: 'sent',
    steering: { status: 'accepted', directiveId },
  });
  const race = await s.send('POST', '/runs', {
    schemaVersion: SCHEMA_VERSION,
    ...START,
    sessionId: s.sessionId,
    commandId: queuedSessionCommandId(s.sessionId, selected),
    brief: selected.text,
    references: [attachment],
  });
  expect(race.status).toBe(409);
  const forged = await s.repository.updateSessionEntry(s.sessionId, selected.entryId, {
    state: 'started',
    runId: s.runId,
  });
  expect(forged.ok).toBe(false);
  s.firstReply.open();
  const final = await s.ended(s.runId);
  expect(final.directives[directiveId]).toMatchObject({
    text: selected.text,
    attachments: [attachment],
    status: 'delivered',
    queueEntry: { entryId: selected.entryId, attemptNo: s.execution.attemptNo },
  });
  expect(await s.entryOf(s.sessionId, selected.entryId)).toMatchObject({
    state: 'sent',
    steering: { status: 'delivered', modelCallId: final.directives[directiveId]!.modelCallId },
  });
  expect((await s.sendNow(body)).body).toEqual(one.body);
  expect((await s.send('GET', `/runs/${s.runId}/commands/${body.commandId}`)).body).toEqual(
    one.body,
  );
  expect(
    (await s.sendNow({ ...body, payload: { ...body.payload, attemptNo: 2 } })).body.error.code,
  ).toBe('IDEMPOTENCY_CONFLICT');
  expect(final.directiveOrder).toEqual([directiveId]);
  expect(s.dispatchCount(directiveId)).toBe(1);
  expect(s.read.map((d) => d.directiveId)).toEqual([directiveId]);
  expect(s.read[0]?.text).toContain(selected.text);
  expect(s.read[0]?.text).toContain(attachment.text);
  expect(await s.entryOf(s.sessionId, before.entryId)).toMatchObject({ state: 'queued' });
  expect(s.runsOf(s.sessionId)).toHaveLength(1);
  expect(Object.values(final.approvals)).toEqual([]);
  await s.close();
  const reopened = await boot(s.root);
  const response = await reopened.send('POST', `/runs/${s.runId}/commands`, body);
  expect(response.body).toEqual(one.body);
  expect((await reopened.transport.getSnapshot(s.runId)).projection.directiveOrder).toEqual([
    directiveId,
  ]);
  expect(
    (await reopened.repository.getSession(s.sessionId))?.entries.at(-1)?.steering?.status,
  ).toBe('delivered');
});

it('refuses stale queue revisions and attempts, edits and removals during a Run, and a Run that finished before claim', async () => {
  const s = await steerQueueFixture();
  const target = await s.queue(s.sessionId, 'One', { start: START });
  const command = s.command(target);
  for (const [change, reason] of [
    [{ attemptNo: 2 }, 'stale_attempt'],
    [{ expectedEntryRevision: 'f'.repeat(64) }, 'entry_changed'],
  ] as const) {
    const r = await s.sendNow({
      ...command,
      commandId: reason,
      payload: { ...command.payload, ...change },
    });
    expect(r.body).toMatchObject({
      status: 'rejected',
      error: { code: 'REVISION_CONFLICT', reason },
    });
  }
  const other = await s.session();
  const foreign = await s.queue(other.sessionId, 'Private entry');
  expect((await s.sendNow(s.command(foreign, 'wrong_conversation'))).body.error).toMatchObject({
    code: 'TARGET_NOT_FOUND',
    reason: 'entry_missing',
  });
  expect(await s.entryOf(other.sessionId, foreign.entryId)).toEqual(foreign);
  for (const [dismissal, reason] of [
    ['edited', 'entry_edited'],
    ['removed', 'entry_removed'],
  ] as const) {
    const item = await s.queue(s.sessionId, dismissal, { start: START });
    expect(
      (
        await s.repository.updateSessionEntry(s.sessionId, item.entryId, {
          state: 'dismissed',
          dismissal: { by: 'person', reason: dismissal },
        })
      ).ok,
    ).toBe(true);
    expect((await s.sendNow(s.command(item, reason))).body.error).toMatchObject({
      code: 'REVISION_CONFLICT',
      reason,
    });
    expect(await s.entryOf(s.sessionId, item.entryId)).toMatchObject({
      state: 'dismissed',
      dismissal: { reason: dismissal },
    });
  }
  s.firstReply.open();
  await s.ended(s.runId);
  expect((await s.sendNow(command)).body.error).toMatchObject({
    code: 'TARGET_TERMINAL',
    reason: 'run_finished',
  });
  expect(await s.entryOf(s.sessionId, target.entryId)).toEqual(target);
});

it('refuses an entire queue message with an image, reference or start-only scope', async () => {
  const s = await steerQueueFixture();
  const image = await s.upload(s.sessionId);
  for (const [detail, reason] of [
    [{ images: [image] }, 'images_not_supported'],
    [{ references: [{ kind: 'file', path: 'notes.txt' }] }, 'references_not_supported'],
    [
      {
        start: {
          ...START,
          goal: { criteria: ['Verify the build.'], expectedGoalRevision: 0 },
        },
      },
      'run_only_request',
    ],
    [
      { verificationScope: 'release', start: { ...START, verificationScope: 'release' } },
      'run_only_request',
    ],
    [
      {
        start: {
          ...START,
          invokedSkill: { resourceHash: 'a'.repeat(64), entry: 'review/SKILL.md' },
        },
      },
      'run_only_request',
    ],
  ] as const) {
    const item = await s.queue(s.sessionId, 'Keep everything', {
      ...detail,
    } as Partial<NewSessionEntry>);
    expect((await s.sendNow(s.command(item, reason + item.entryId))).body.error).toMatchObject({
      code: 'CAPABILITY_DENIED',
      reason,
    });
    expect(
      (await s.send('GET', `/sessions/${s.sessionId}`)).body.queueSteeringOffers?.[item.entryId]
        ?.reason,
    ).toBe(reason);
    expect(await s.entryOf(s.sessionId, item.entryId)).toEqual(item);
  }
  s.firstReply.open();
  expect((await s.ended(s.runId)).directiveOrder).toEqual([]);
});

it.each(['adapter', 'finished', 'cancel'] as const)(
  'returns the same claimed entry to its original queue position after %s',
  async (outcome) => {
    const s = await steerQueueFixture(1);
    const source = await s.repository.addSessionEntry(s.sessionId, {
      text: 'Active request',
      intent: 'next',
      state: 'started',
      runId: s.runId,
      start: START,
    });
    expect(source.ok).toBe(true);
    const first = await s.queue(s.sessionId, 'First', { start: START });
    const target = await s.queue(s.sessionId, 'Selected', { start: START });
    const last = await s.queue(s.sessionId, 'Last', { start: START });
    if (outcome === 'adapter') s.refuseInterrupt();
    const command = s.command(target);
    const receipt = (await s.sendNow(command)).body;
    expect(receipt.status).toBe('accepted');
    if (outcome === 'cancel')
      await s.transport.sendCommand({
        schemaVersion: SCHEMA_VERSION,
        commandId: 'cancel_turn',
        runId: s.runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'stop' },
      });
    s.firstReply.open();
    const final = await s.ended(s.runId);
    const reason =
      outcome === 'adapter'
        ? 'adapter_refused'
        : outcome === 'cancel'
          ? 'target_cancelled'
          : 'target_finished';
    expect(final.directives[receipt.queuedSteering.directiveId]).toMatchObject({ reason });
    const entries = (await s.repository.getSession(s.sessionId))!.entries.filter(
      (e) => e.intent === 'queue',
    );
    expect(entries.map((e) => e.entryId)).toEqual([first.entryId, target.entryId, last.entryId]);
    expect(entries[1]).toMatchObject({
      ...target,
      state: 'queued',
      steering: { status: 'not_delivered', reason },
    });
    expect((await s.sendNow(command)).body).toEqual(receipt);
    expect(s.runsOf(s.sessionId)).toHaveLength(1);
  },
);

it('restores the original queue position when the provider confirms a pre-transport refusal', async () => {
  const s = await steerQueueFixture();
  const earlier = await s.queue(s.sessionId, 'Earlier', { start: START });
  const selected = await s.queue(s.sessionId, 'Change direction', { start: START });
  const later = await s.queue(s.sessionId, 'Later', { start: START });
  const command = s.command(selected);
  const receipt = (await s.sendNow(command)).body;
  const pause = s.pauseDispatch(true);
  s.firstReply.open();
  await pause.entered.wait();
  const waiting = await s.entryOf(s.sessionId, selected.entryId);
  pause.resume.open();
  const final = await s.ended(s.runId);
  expect(waiting?.steering?.status).toBe('accepted');
  const id = receipt.queuedSteering.directiveId;
  expect(final.directives[id]?.status).toBe('not_delivered');
  expect(
    (await s.repository.getSession(s.sessionId))?.entries
      .filter((e) => e.state === 'queued')
      .map((e) => e.entryId),
  ).toEqual([earlier.entryId, selected.entryId, later.entryId]);
  expect((await s.entryOf(s.sessionId, selected.entryId))?.steering).toMatchObject({
    status: 'not_delivered',
    reason: 'adapter_refused',
  });
  expect(s.dispatchCount(id)).toBe(0);
  expect((await s.sendNow(command)).body).toEqual(receipt);
});

it('restores a queue entry on cancellation during model delivery without an automatic duplicate', async () => {
  const s = await steerQueueFixture(2, true);
  const target = await s.queue(s.sessionId, 'Interrupt', { start: START });
  const result = (await s.sendNow(s.command(target))).body;
  expect(result.status).toBe('accepted');
  const pause = s.pauseDispatch();
  try {
    s.firstReply.open();
    await pause.entered.wait();
    await s.transport.sendCommand({
      schemaVersion: SCHEMA_VERSION,
      commandId: 'cancel_attached',
      runId: s.runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
  } finally {
    pause.resume.open();
  }
  const final = await s.ended(s.runId);
  expect(final.directives[result.queuedSteering.directiveId]?.status).toBe('delivery_unknown');
  expect(await s.entryOf(s.sessionId, target.entryId)).toMatchObject({
    state: 'queued',
    steering: { status: 'delivery_unknown', reason: 'target_cancelled' },
  });
  expect(s.runsOf(s.sessionId)).toHaveLength(1);
  const following = await s.queue(s.sessionId, 'Next eligible request', { start: START });
  const started = await s.settledEntry(s.sessionId, following.entryId);
  expect(started?.state).toBe('started');
  await s.ended(started?.runId ?? null);
  expect(await s.entryOf(s.sessionId, target.entryId)).toMatchObject({
    state: 'queued',
    steering: { status: 'delivery_unknown' },
  });
  expect(s.runsOf(s.sessionId)).toHaveLength(2);
});

it('refuses the queued entry when automatic start has committed its Run and the queue still shows waiting', async () => {
  const s = await steerQueueFixture(1, true);
  const item = await s.queue(s.sessionId, 'Automatic winner', { start: START });
  const entered = new Gate(),
    resume = new Gate();
  let started = '';
  const update = SqliteCorralRepository.prototype.updateSessionEntry;
  vi.spyOn(SqliteCorralRepository.prototype, 'updateSessionEntry').mockImplementation(
    async function (this: SqliteCorralRepository, id, entryId, change) {
      if (entryId === item.entryId && change.state === 'started') {
        started = change.runId!;
        entered.open();
        await resume.wait();
      }
      return update.call(this, id, entryId, change);
    },
  );
  const hold = s.hold();
  try {
    s.firstReply.open();
    await entered.wait();
    const running = await waitForProjection(
      s.transport,
      started,
      (p) => p.executionOrder.length > 0,
    );
    const target = running.executions[running.executionOrder[0]!]!;
    const request = s.command(item);
    const r = await s.sendNow({
      ...request,
      runId: started,
      payload: {
        ...request.payload,
        targetExecutionId: target.executionId,
        attemptNo: target.attemptNo,
      },
    });
    expect(r.body.error).toMatchObject({ code: 'REVISION_CONFLICT', reason: 'entry_started' });
    expect((await s.transport.getSnapshot(started)).projection.directiveOrder).toHaveLength(0);
  } finally {
    resume.open();
    hold.open();
  }
  expect(await s.settledEntry(s.sessionId, item.entryId)).toMatchObject({
    state: 'started',
    runId: started,
  });
});

it('keeps the queue claim, acceptance event and receipt atomic when SQLite refuses the entry write', async () => {
  const s = await steerQueueFixture();
  const item = await s.queue(s.sessionId, 'Only once', { start: START });
  const db = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
  try {
    db.exec(`CREATE TRIGGER refuse_queue_claim BEFORE UPDATE OF entries_json ON work_sessions
      WHEN NEW.entries_json LIKE '%"steering":%' BEGIN SELECT RAISE(ABORT,'queue write failed'); END`);
    const result = await s.sendNow(s.command(item));
    expect(result.body.error.code).toBe('STORAGE_UNAVAILABLE');
    expect(s.interrupted).toEqual([]);
    expect((await s.transport.getSnapshot(s.runId)).projection.directiveOrder).toEqual([]);
    expect(await s.entryOf(s.sessionId, item.entryId)).toEqual(item);
    expect((await s.send('GET', `/runs/${s.runId}/commands/send_now`)).status).toBe(404);
  } finally {
    db.close();
    s.firstReply.open();
  }
});

it.each(['accepted', 'attached'] as const)(
  'recovers the original queue item and receipt after the host stops while %s',
  async (phase) => {
    const s = await steerQueueFixture();
    const item = await s.queue(s.sessionId, 'Recover this message', { start: START });
    const command = s.command(item);
    const receipt = (await s.sendNow(command)).body;
    expect(receipt.status).toBe('accepted');
    const pause = phase === 'attached' ? s.pauseDispatch() : null;
    const root = join(s.root, 'reopened');
    const folder = join(root, 'workspace', '.corral-state');
    mkdirSync(folder, { recursive: true });
    const journal = openDatabase(join(s.root, 'workspace', '.corral-state', 'corral.db'));
    try {
      if (pause) {
        s.firstReply.open();
        await pause.entered.wait();
      }
      await journal.backup(join(folder, 'corral.db'));
    } finally {
      journal.close();
      pause?.resume.open();
      s.firstReply.open();
    }
    const reopened = await boot(root);
    const session = await reopened.repository.getSession(s.sessionId);
    expect(session?.entries).toHaveLength(1);
    const status = phase === 'attached' ? 'delivery_unknown' : 'not_delivered';
    expect(session?.entries[0]).toMatchObject({
      ...item,
      state: 'queued',
      steering: { status, reason: 'host_restarted' },
    });
    const projection = (await reopened.transport.getSnapshot(s.runId)).projection;
    expect(projection.directives[receipt.queuedSteering.directiveId]).toMatchObject({
      status,
      reason: 'host_restarted',
    });
    expect((await reopened.send('POST', `/runs/${s.runId}/commands`, command)).body).toEqual(
      receipt,
    );
    expect(reopened.interrupted).toEqual([]);
  },
);

it('blocks manual and automatic queue starts while waiting for adoption, even across restart', async () => {
  const s = await setup();
  const { sessionId } = await s.session();
  const first = await s.transport.startRun({
    ...START,
    schemaVersion: SCHEMA_VERSION,
    commandId: 'proposal',
    sessionId,
    brief: 'Report the change.',
    userApproval: true,
  });
  await s.ended(first.runId);
  const entry = await s.queue(sessionId, 'After the result.', { start: START });
  await s.close();
  const again = await boot(s.root);
  const { transport, repository } = again;
  const work = (await transport.getWorkRequest(first.requestId!))!;
  expect(work.phase).toBe('awaiting_approval');
  const pending = () =>
    repository
      .getSession(sessionId)
      .then((session) => session?.entries.find((e) => e.entryId === entry.entryId));
  const attempt = await transport.startRun({
    ...START,
    schemaVersion: SCHEMA_VERSION,
    sessionId,
    commandId: queuedSessionCommandId(sessionId, entry),
    brief: entry.text,
    conversation: { throughRunId: first.runId! },
  });
  expect(attempt.receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
  const identity = { requestId: work.requestId, runId: work.currentRunId };
  const pause = await transport.controlWork({
    ...identity,
    commandId: 'pause',
    action: 'pause',
    revision: work.revision,
  });
  expect(pause.status).toBe('applied');
  const listed = (await transport.listRuns()).find((run) => run.runId === work.currentRunId);
  expect(listed?.status).toBe('succeeded');
  expect(listed?.work).toEqual({
    phase: 'awaiting_approval',
    paused: true,
    revision: work.revision + 1,
  });
  const current = async () => (await transport.getWorkRequest(first.requestId!))!;
  const command = {
    ...identity,
    commandId: 'adopt',
    action: 'adopt' as const,
    revision: (await current()).revision,
    attemptId: work.approval!.attemptId,
    target: work.target!,
  };
  const [one, two] = await Promise.all([
    transport.controlWork(command),
    transport.controlWork(command),
  ]);
  expect(one).toMatchObject({ status: 'applied' });
  expect(two).toEqual(one);
  expect(await pending()).toMatchObject({ state: 'queued' });
  expect((await transport.listRuns()).filter((r) => r.sessionId === sessionId)).toHaveLength(1);
  const resume = await transport.controlWork({
    ...identity,
    commandId: 'resume',
    action: 'resume',
    revision: (await current()).revision,
  });
  expect(resume.status).toBe('applied');
  await vi.waitFor(async () => expect(await pending()).toMatchObject({ state: 'started' }));
  expect((await transport.listRuns()).filter((r) => r.sessionId === sessionId)).toHaveLength(2);
});

it.each([true, false])(
  'rechecks queued verification requirements (%s) independently of another draft',
  async (required) => {
    const s = await setup();
    const { sessionId, revision } = await s.session();
    const saved = await s.repository.updateSession(sessionId, {
      expectedRevision: revision,
      autoStart: true,
    });
    expect(saved.ok).toBe(true);
    const gate = s.hold();
    const first = await s.ask(sessionId, 'before');
    const start = { ...START, checkIds: required ? ['project-test'] : [] };
    const entry = await s.queue(sessionId, 'Queued instructions.', { start });
    const manual: CreateRunRequest = {
      ...start,
      sessionId,
      schemaVersion: SCHEMA_VERSION,
      commandId: queuedSessionCommandId(sessionId, entry),
      brief: entry.text,
      conversation: { throughRunId: first.runId! },
    };
    const check = await s.transport.prepareRun(manual);
    const current = await s.transport.prepareRun({
      ...manual,
      commandId: 'not_sent',
      checkIds: required ? [] : ['project-test'],
    });
    expect(current.ready).toBe(required);
    expect(check.ready).toBe(!required);
    gate.open();
    await s.ended(first.runId);
    const auto = await s.settledEntry(sessionId, entry.entryId);
    if (required) {
      expect(check.problems[0]?.field).toBe('checkIds');
      expect(auto).toMatchObject({
        state: 'refused',
        detail: check.problems[0]!.message,
        refusal: { code: check.problems[0]!.code },
      });
      expect(s.runsOf(sessionId)).toHaveLength(1);
    } else {
      expect(auto?.state).toBe('started');
      expect(s.server.coordinator.getRunSnapshot(auto!.runId!)?.input.brief).toBe(entry.text);
      expect(s.runsOf(sessionId)).toHaveLength(2);
    }
  },
);

it('replays the original queue submission after its automatic start without starting again', async () => {
  const s = await setup();
  const { sessionId } = await s.session();
  const submission = {
    intent: 'queue',
    state: 'queued',
    text: 'Queued request',
    start: START,
    commandId: 'cmd_queued',
  };
  const post = (body: unknown) => s.send('POST', `/sessions/${sessionId}/entries`, body);
  const first = await post(submission);
  expect(first.status).toBe(201);
  const entry = await s.settledEntry(sessionId, first.body.session.entries[0].entryId);
  expect(entry?.state).toBe('started');
  await s.ended(entry?.runId ?? null);
  const retry = await post(submission);
  expect(retry.status).toBe(201);
  expect(retry.body.session.entries).toEqual([entry]);
  expect((await post({ ...submission, text: 'Different' })).status).toBe(400);
  expect(s.runsOf(sessionId)).toHaveLength(1);
});

it('rejects foreign or missing runs and executions on entry creation and updates', async () => {
  const s = await setup();
  const a = await s.session();
  const b = await s.session();
  const { runId } = await s.ask(b.sessionId, 'cmd_owned');
  const projection = await s.ended(runId);
  const executionId = projection.executionOrder[0];
  expect(executionId).toBeTruthy();
  const entry = await s.queue(a.sessionId, 'Waiting');
  const url = `/sessions/${a.sessionId}/entries`;
  const input = { intent: 'next', text: 'Request', state: 'started' };
  for (const target of ['missing', runId]) {
    expect.soft((await s.send('POST', url, { ...input, runId: target })).status).toBe(404);
    expect
      .soft(
        (await s.send('PATCH', url + '/' + entry.entryId, { state: 'started', runId: target }))
          .status,
      )
      .toBe(404);
  }
  expect((await s.repository.getSession(a.sessionId))?.entries).toEqual([entry]);
  const owned = `/sessions/${b.sessionId}/entries`;
  for (const ref of [
    { runId, executionId: 'missing' },
    { executionId, runId: null },
  ]) {
    expect((await s.send('POST', owned, { ...input, ...ref })).status).toBe(404);
  }
  expect((await s.send('POST', owned, { ...input, runId, executionId })).status).toBe(201);
});
