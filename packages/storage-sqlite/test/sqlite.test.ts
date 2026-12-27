import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkRequest } from '@corral/contracts';
import {
  Coordinator,
  emptyProjection,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import {
  describeCorralRepositoryContract,
  describeRunStoreContract,
  describeTransportContract,
} from '@corral/core/testing';
import {
  FakeClock,
  Gate,
  runRequest,
  runSnapshot,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openDatabase as openSqliteDatabase,
  SqliteCorralRepository,
  SqliteRunStore,
} from '../src/index.ts';

const dirs: string[] = [];
const databases: Database.Database[] = [];
function trackDatabase(db: Database.Database) {
  databases.push(db);
  return db;
}
function openDatabase(path: string) {
  return trackDatabase(openSqliteDatabase(path));
}
function tempFile(name = 'corral.db') {
  const dir = mkdtempSync(join(tmpdir(), 'corral-sqlite-'));
  dirs.push(dir);
  return join(dir, name);
}
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repository(db: Database.Database, clock = new FakeClock()) {
  const ids = new SequentialIdFactory();
  return new SqliteCorralRepository(db, {
    clock,
    newProjectId: () => ids.next('run').replace('run', 'project'),
  });
}

describeRunStoreContract('sqlite', () => new SqliteRunStore(openDatabase(':memory:')), {
  recordsProject: true,
});
describeCorralRepositoryContract('sqlite', () => repository(openDatabase(':memory:')));
describeTransportContract(
  'in-process over SQLite',
  (agents) =>
    new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents,
        store: new SqliteRunStore(openDatabase(':memory:')),
      }),
    ),
);

const settled = (p: RunProjection) =>
  ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status);

describe('SQLite database', () => {
  it('refuses an unrelated SQLite file without changing its data or journal mode', () => {
    const path = tempFile('foreign.db');
    const unrelated = trackDatabase(new Database(path));
    unrelated.exec(
      'CREATE TABLE unrelated(id INTEGER PRIMARY KEY); INSERT INTO unrelated VALUES (42)',
    );
    const initial = unrelated.pragma('journal_mode', { simple: true });
    unrelated.close();
    expect(() => openDatabase(path)).toThrow(/unsupported|another/i);
    const check = trackDatabase(new Database(path, { readonly: true }));
    expect(check.pragma('journal_mode', { simple: true })).toBe(initial);
    expect(check.prepare('SELECT id FROM unrelated').all()).toEqual([{ id: 42 }]);
    expect(check.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()).toEqual([
      { name: 'unrelated' },
    ]);
  });
  it('replays the original session creation after restart without rewriting the session or reviving a deletion', async () => {
    const file = tempFile();
    const first = openDatabase(file);
    const repo = repository(first);
    const input = {
      operationId: 'initial_send',
      projectId: 'default',
      title: 'Conversation',
      autoTitle: true,
    };
    const made = await repo.createSession(input);
    if (!made.ok) throw new Error(made.message);
    const { sessionId, revision } = made.session;
    const changed = await repo.updateSession(sessionId, {
      expectedRevision: revision,
      title: 'Updated',
    });
    expect(changed.ok).toBe(true);
    first.close();
    const db = openDatabase(file);
    const reopened = repository(db);
    expect(await reopened.createSession(input)).toEqual(changed);
    expect(await reopened.createSession({ ...input, title: 'Another' })).toMatchObject({
      ok: false,
      error: 'revision_conflict',
    });
    expect(await reopened.listSessions('default')).toHaveLength(1);
    db.prepare('DELETE FROM work_sessions WHERE id=?').run(sessionId);
    expect(await reopened.createSession(input)).toMatchObject({ ok: false, error: 'not_found' });
    expect(await reopened.listSessions('default')).toHaveLength(0);
  });
  it('keeps pending automatic titles across restart', async () => {
    const file = tempFile();
    const original = openDatabase(file);
    const repo = repository(original);
    const created = await repo.createSession({
      projectId: 'default',
      title: 'New session',
      autoTitle: true,
    });
    if (!created.ok) throw new Error(created.message);
    original.close();
    const reopened = repository(openDatabase(file));
    expect((await reopened.getSession(created.session.sessionId))?.autoTitle).toBe(true);
    const named = await reopened.addSessionEntry(created.session.sessionId, {
      intent: 'next',
      text: 'A title after restart',
      state: 'started',
    });
    expect(named.ok && named.session.title).toBe('A title after restart');
  });

  it('initializes a new file with durable settings', () => {
    const db = openDatabase(tempFile());
    expect(db.pragma('user_version', { simple: true })).toBeGreaterThan(0);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    db.close();
  });

  it('reopens a saved conversation goal with its round history', async () => {
    const file = tempFile();
    const db = openDatabase(file);
    const created = await repository(db).createSession({ projectId: 'default', title: 'Goal' });
    if (!created.ok) throw new Error(created.error);
    const record = JSON.stringify({
      head: { phase: 'stopped', roundNo: 1 },
      events: [{ type: 'goal.round_finished', payload: { verdict: 'met' } }],
    });
    db.prepare('INSERT INTO conversation_goals(session_id,goal_id,record) VALUES(?,?,?)').run(
      created.session.sessionId,
      'goal',
      record,
    );
    db.close();
    const reopened = openDatabase(file);
    expect(
      reopened
        .prepare('SELECT record FROM conversation_goals WHERE session_id=?')
        .pluck()
        .get(created.session.sessionId),
    ).toBe(record);
  });

  it('keeps a saved pin and project removal receipt through restart', async () => {
    const path = tempFile(),
      db = openDatabase(path);
    const project = await repository(db).createProject({ name: 'pinned project' });
    if (!project.ok) throw new Error();
    db.prepare('UPDATE projects SET pinned_at=?,deleted_at=? WHERE id=?').run(
      'pin',
      'remove',
      project.project.projectId,
    );
    db.prepare('INSERT INTO project_lifecycle_events VALUES (?,?,?,?,?)').run(
      'remove',
      project.project.projectId,
      '{}',
      '{"type":"project.deleted"}',
      'at',
    );
    db.close();
    const reopened = openDatabase(path);
    expect(
      reopened
        .prepare('SELECT pinned_at,deleted_at FROM projects WHERE id=?')
        .get(project.project.projectId),
    ).toEqual({ pinned_at: 'pin', deleted_at: 'remove' });
    expect(reopened.prepare('SELECT event FROM project_lifecycle_events').pluck().all()).toEqual([
      '{"type":"project.deleted"}',
    ]);
  });

  it('refuses an unsupported version for writing and read-only history', async () => {
    const { openReadOnlyDatabase } = await import('../src/database.ts');
    const file = tempFile();
    const db = openDatabase(file);
    db.pragma('user_version = 999');
    db.close();
    expect(() => openDatabase(file)).toThrow(/unsupported/i);
    expect(() => openReadOnlyDatabase(file)).toThrow(/unsupported/i);
  });

  it('rejects edits to committed events and artifact bodies at the database level', () => {
    const db = openDatabase(':memory:');
    const store = new SqliteRunStore(db);
    describeOnce(store);
    expect(() => db.prepare("UPDATE run_events SET type = 'x'").run()).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM run_events').run()).toThrow(/immutable/);
    expect(() => db.prepare("UPDATE artifact_texts SET text_body = 'x'").run()).toThrow(
      /immutable/,
    );
  });
});

/** Commits one small run through a real coordinator. */
function describeOnce(store: SqliteRunStore) {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    store,
  });
  coordinator.startRun(runRequest({ commandId: 'cmd_once' }));
}

describe('SQLite session titles', () => {
  it('lists the titles to pin without reading any conversation entries', async () => {
    const db = openDatabase(':memory:');
    const repo = repository(db);
    const first = await repo.createSession({ projectId: 'default', title: 'First' });
    const second = await repo.createSession({ projectId: 'default', title: 'Second' });
    if (!first.ok || !second.ok) throw new Error('create failed');
    await repo.updateSession(second.session.sessionId, { pinned: true, expectedRevision: 1 });
    db.prepare("UPDATE work_sessions SET entries_json = '{'").run();
    await expect(repo.listSessions('default')).rejects.toThrow(/cannot be read/);
    expect(await repo.listSessionTitles('default')).toEqual([
      { sessionId: second.session.sessionId, title: 'Second', archivedAt: null, meeting: false },
      { sessionId: first.session.sessionId, title: 'First', archivedAt: null, meeting: false },
    ]);
  });
});

describe('Coordinator over a SQLite file', () => {
  it.each(['forced', 'unconfirmed'] as const)(
    'records cancellation evidence for %s worker termination',
    async (terminationMode) => {
      const store = new SqliteRunStore(openDatabase(tempFile()));
      const ready = new Gate();
      const exit = new Gate();
      const coordinator = new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async () => {
            ready.open();
            await exit.wait();
            return { outcome: 'cancelled', terminationMode };
          },
        }),
      });
      const { runId } = coordinator.startRun(runRequest());
      if (!runId) throw new Error('run failed to start');
      await ready.wait();
      const receipt = coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'stop',
        runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'stop' },
      });
      expect(receipt.status).toBe('accepted');
      exit.open();
      const final = await waitForProjection(new InProcessTransport(coordinator), runId, settled);
      const events = store.readEvents(runId, 0);
      const stopped = events.find((e) => e.type === 'execution.settled');
      expect(stopped?.payload.terminationMode).toBe(terminationMode);
      const confirmation = events.find((e) => e.type === 'cancel.confirmed');
      if (terminationMode === 'forced') {
        expect(final.status).toBe('cancelled');
        expect(confirmation?.payload).toMatchObject({
          forced: true,
          settlementRefs: [stopped?.eventId],
        });
      } else {
        expect(final.status).toBe('failed');
        expect(confirmation).toBeUndefined();
      }
    },
  );

  it('a new process marks the run interrupted and calls no agent', async () => {
    const file = tempFile();
    const gate = new Gate();
    const dbA = openDatabase(file);
    const first = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('a'),
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
      store: new SqliteRunStore(dbA),
      sessionId: 'backend_a',
    });
    const transportA = new InProcessTransport(first);
    const { runId } = await transportA.startRun(runRequest());
    await waitForProjection(transportA, runId ?? '', (p) =>
      Object.values(p.effects).some((e) => e.kind === 'model_request'),
    );
    const modelIntent =
      "SELECT status, outcome FROM effect_intents WHERE run_id=? AND kind='model_request'";
    expect(dbA.prepare(modelIntent).all(runId)).toEqual([{ status: 'admitted', outcome: null }]);
    // The process dies: its connection is gone; the late reply cannot record anything.
    dbA.close();
    gate.open();
    for (let i = 0; i < 100; i++) await Promise.resolve();

    let starts = 0;
    const dbB = openDatabase(file);
    const second = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('b'),
      agents: {
        start: async (...args) => {
          starts += 1;
          return new ScriptedAgentAdapter({ turns: 1 }).start(...args);
        },
      },
      store: new SqliteRunStore(dbB),
      sessionId: 'backend_b',
    });
    const projection = second.getSnapshot(runId ?? '').projection;
    expect(projection.status).toBe('interrupted');
    expect(projection.interruptedBy).toBe('backend_b');
    expect(dbB.prepare(modelIntent).all(runId)).toEqual([
      { status: 'settled', outcome: 'unknown' },
    ]);
    expect(starts).toBe(0);
    expect(first.admitting).toBe(false);
  });

  it('reads a finished run from a new process without any agent', async () => {
    const file = tempFile();
    const dbA = openDatabase(file);
    const transportA = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory('a'),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: new SqliteRunStore(dbA),
      }),
    );
    const { runId } = await transportA.startRun(runRequest());
    await waitForProjection(transportA, runId ?? '', settled);
    const { projection: done } = await transportA.getSnapshot(runId ?? '');
    expect(
      dbA
        .prepare(
          'SELECT effect_id AS id, kind, status, outcome FROM effect_intents WHERE run_id=? ORDER BY effect_id',
        )
        .all(runId),
    ).toEqual(
      Object.values(done.effects)
        .map(({ effectId: id, kind, status, outcome }) => ({ id, kind, status, outcome }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    dbA.close();

    const reader = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory('b'),
      agents: {
        start: () => Promise.reject(new Error('no agent may run while reading')),
      },
      store: new SqliteRunStore(openDatabase(file)),
    });
    expect(reader.getSnapshot(runId ?? '').projection).toEqual(done);
    const output = done.output?.artifactVersionIds[0] ?? '';
    expect(reader.getArtifactText(runId ?? '', output)).toContain('Assistant (main) turn 1');
    expect(reader.listRuns().map((r) => [r.runId, r.status])).toEqual([[runId, 'succeeded']]);
  });
});

describe('read-only history', () => {
  it('opens records without modifying a running run', async () => {
    const { openReadOnlyDatabase } = await import('../src/database.ts');
    const file = tempFile();
    const writable = openDatabase(file);
    describeOnce(new SqliteRunStore(writable));
    const before = writable.prepare('SELECT status, last_seq FROM runs').all();
    const reader = trackDatabase(openReadOnlyDatabase(file));
    expect(new SqliteRunStore(reader).listRuns()).toHaveLength(1);
    expect(() => reader.prepare("UPDATE runs SET status = 'interrupted'").run()).toThrow();
    expect(writable.prepare('SELECT status, last_seq FROM runs').all()).toEqual(before);
    reader.close();
    writable.close();
  });
});

describe('projects in SQLite', () => {
  it('persists a request with its project and verification choices across rounds', async () => {
    const file = tempFile();
    const db = openDatabase(file);
    const repo = repository(db);
    const store = new SqliteRunStore(db);
    const project = await repo.createProject({ name: 'Team workspace' });
    if (!project.ok) throw new Error(project.message);
    const { projectId } = project.project;
    const session = await repo.createSession({ projectId, title: 'Revisit' });
    if (!session.ok) throw new Error(session.message);
    const { sessionId } = session.session;
    const { commandId, options, input } = runRequest();
    const request = WorkRequest.parse({
      requestId: 'request_one',
      sessionId,
      commandId,
      input,
      options: { ...options, checkIds: ['login'] },
      revision: 1,
      round: 1,
      runIds: ['run_a'],
      currentRunId: 'run_a',
      phase: 'working',
      paused: false,
      maxContinuations: 1,
      remainingContinuations: 1,
    });
    const insert = (record: WorkRequest) => {
      const { currentRunId: runId, requestId, round } = record;
      store.putWorkRequest(record);
      store.insertRun({
        runId,
        sessionId,
        projection: emptyProjection(runId),
        snapshot: runSnapshot({ requestId, round }),
      });
    };
    store.transaction(() => insert(request));
    const next = WorkRequest.parse({
      ...request,
      revision: 2,
      round: 2,
      remainingContinuations: 0,
      currentRunId: 'run_b',
      runIds: ['run_a', 'run_b'],
    });
    expect(() =>
      store.transaction(() => {
        insert(next);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(store.getWorkRequest(request.requestId)).toEqual(request);
    expect(store.getRun('run_b')).toBeNull();
    store.transaction(() => insert(next));
    db.close();
    const reopened = new SqliteRunStore(openDatabase(file));
    expect(reopened.listWorkRequests()).toEqual([next]);
    expect(reopened.getWorkRequest(request.requestId)?.options.checkIds).toEqual(['login']);
    const summaries = reopened.listRuns();
    expect(
      summaries.map(({ projectId, sessionId, round, requestId, runId }) => ({
        projectId,
        sessionId,
        round,
        requestId,
        runId,
      })),
    ).toEqual([
      {
        projectId,
        sessionId,
        requestId: request.requestId,
        round: 2,
        runId: 'run_b',
      },
      {
        projectId,
        sessionId,
        requestId: request.requestId,
        round: 1,
        runId: 'run_a',
      },
    ]);
  });

  it('puts runs without sessions in the default project', async () => {
    const db = openDatabase(':memory:');
    const transport = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: new SqliteRunStore(db),
      }),
    );
    const { runId } = await transport.startRun(runRequest({ commandId: 'cmd_inline' }));
    await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    expect(new SqliteRunStore(db).listRuns()[0]?.projectId).toBe('default');
  });
});

it('preserves the private incomplete prefix across a process restart without creating a result', async () => {
  const file = tempFile();
  const dbA = openDatabase(file);
  let host!: import('@corral/contracts').AgentHost;
  const writer = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory('prefix-a'),
    store: new SqliteRunStore(dbA),
    agents: {
      async start(_input, bound) {
        host = bound;
        return { cancel: async () => {}, waitForSettlement: () => new Promise(() => {}) };
      },
    },
  });
  const { runId } = writer.startRun(runRequest({ commandId: 'prefix-start' }));
  if (!runId) throw new Error('missing run');
  for (let i = 0; i < 100; i++) await Promise.resolve();
  const permit = await host.prepareModelRequest();
  host.streamText({
    modelCallId: permit.modelCallId,
    chunkIndex: 0,
    text: '**Saved before restart**',
  });
  dbA.close();
  const reader = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory('prefix-b'),
    store: new SqliteRunStore(openDatabase(file)),
    agents: {
      start: async () => {
        throw new Error('no replayed agent');
      },
    },
  });
  const snapshot = reader.getSnapshot(runId);
  expect(snapshot.projection.status).toBe('interrupted');
  expect(snapshot.partialOutputs?.[permit.modelCallId]).toEqual({
    text: '**Saved before restart**',
    next: 1,
    truncated: false,
  });
  expect(snapshot.projection.output).toBeNull();
  expect(snapshot.projection.modelCalls[permit.modelCallId]?.responseRef).toBeNull();
  expect(Object.values(snapshot.projection.artifacts)).toHaveLength(0);
});
