import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { type AgentSettlement, type RunEvidence, VerificationReport } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import {
  deleteSessionRecords,
  openDatabase,
  previewSessionDeletion,
  SqliteEvidenceStore,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import {
  agentConfig,
  FakeClock,
  Gate,
  runSnapshot,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { commandLabel, foundNothing } from '../src/evidence/command-label.ts';
import { EvidenceRecorder } from '../src/evidence/recorder.ts';
import { startCorralServer } from '../src/index.ts';

vi.setConfig({ testTimeout: 45000, hookTimeout: 45000 });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});

const wait = { timeout: 10_000 };
const stamp = '2026-12-01T00:00:00.000Z';
const token = 'evidence-test-0123456789abcdef-token';
type Script = NonNullable<ConstructorParameters<typeof ScriptedAgentAdapter>[0]['script']>;

async function serve(script: Script) {
  const root = mkdtempSync(join(tmpdir(), 'corral-evidence-'));
  const original = join(root, 'original');
  const workspace = join(root, 'workspace');
  const copies = join(root, 'copies');
  mkdirSync(original);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(original, 'PRIVATE_READ_PATH.txt'), 'first\n');
  writeFileSync(join(original, 'b.txt'), 'second\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  let boots = 0;
  const boot = (agents: ScriptedAgentAdapter) =>
    startCorralServer({
      workspace,
      worktreeRoot: copies,
      bootstrapToken: token,
      port: 0,
      clock: new FakeClock(stamp),
      ids: new SequentialIdFactory(`boot${++boots}_`),
      agents,
    });
  let server = await boot(new ScriptedAgentAdapter({ turns: 1, collaborate: false, script }));
  const db = openDatabase(join(workspace, '.corral-state', 'corral.db'));
  cleanups.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const connect = async () => {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert(login.ok);
    const url = server.url;
    const call: typeof fetch = (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('origin', url);
      headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]!);
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf')!);
      return fetch(input, { ...init, headers });
    };
    return call;
  };
  let call = await connect();
  const api = () => `${server.url}/api/v1`;
  const options = {
    baseUrl: server.url,
    fetch: (...args: Parameters<typeof fetch>) => call(...args),
  };
  const ws = new WorkspacesApi(options);
  const repo = new RestCorralRepository(options);
  await ws.bind('default', original);
  const session = await repo.createSession({ projectId: 'default', title: 'Evidence' });
  assert(session.ok);
  const sessionId = session.session.sessionId;
  await ws.createWorktree(sessionId);
  const post = (url: string, body: unknown) =>
    call(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  let serial = 0;
  return {
    db,
    sessionId,
    get server() {
      return server;
    },
    api,
    post,
    get: (path: string) => call(`${api()}${path}`),
    command(runId: string, exitCode: number) {
      const id = `op_${runId}`;
      db.prepare(
        `INSERT INTO command_operations (id,session_id,run_id,request_hash,owner_json,plan_json,state,
           report_json,before_tree,after_tree,created_at,updated_at) VALUES (?,?,?,'h',?,?,'failed',?,?,?,?,?)`,
      ).run(
        id,
        sessionId,
        runId,
        JSON.stringify({ executionId: 'exec_seeded', effectId: 'effect_seeded' }),
        JSON.stringify({ command: 'CI=1 pnpm test', executable: '/bin/sh' }),
        JSON.stringify({ operationId: id, state: 'failed', exitCode, cleanupConfirmed: true }),
        'a'.repeat(40),
        'a'.repeat(40),
        stamp,
        '2026-12-01T00:00:02.000Z',
      );
    },
    async start() {
      const response = await post(`${api()}/runs`, {
        schemaVersion: '0.1',
        commandId: `cmd_evidence_${++serial}`,
        sessionId,
        brief: `request ${serial}`,
        choice: { modelProfile: 'model-a' },
        mode: 'mock',
        permissionMode: 'auto',
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { runId: string }).runId;
    },
    async ended(runId: string) {
      await vi.waitFor(
        () =>
          expect(['succeeded', 'failed', 'cancelled']).toContain(
            server.coordinator.getSnapshot(runId).projection.status,
          ),
        wait,
      );
      return server.coordinator.getSnapshot(runId).projection;
    },
    async evidence(runId: string) {
      const response = await call(`${api()}/runs/${runId}/evidence`);
      expect(response.status).toBe(200);
      return (await response.json()) as RunEvidence;
    },
    async reopen() {
      await server.close();
      server = await boot(new ScriptedAgentAdapter({ turns: 1 }));
      call = await connect();
    },
  };
}

const answer = async (host: Parameters<Script>[1]): Promise<AgentSettlement> => {
  const permit = await host.prepareModelRequest();
  await host.modelRequestDispatched?.(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'finished',
    usage: { inputTokens: null, outputTokens: 1 },
  });
  return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
};

it('counts reads and failed commands while the run goes and keeps the reads out of the public export', async () => {
  const steps = [new Gate(), new Gate(), new Gate()];
  const reached = [new Gate(), new Gate(), new Gate()];
  const s = await serve(async (_input, host) => {
    await host.invokeTool({ name: 'read_file', args: { path: 'PRIVATE_READ_PATH.txt' } });
    reached[0]!.open();
    await steps[0]!.wait();
    await host.invokeTool({ name: 'read_file', args: { path: 'b.txt' } });
    reached[1]!.open();
    await steps[1]!.wait();
    return answer(host);
  });
  const runId = await s.start();
  await reached[0]!.wait();
  await vi.waitFor(
    async () =>
      expect((await s.evidence(runId)).counts).toEqual({ readsAtLeast: 1, commands: 0, failed: 0 }),
    wait,
  );
  steps[0]!.open();
  await reached[1]!.wait();
  await vi.waitFor(
    async () =>
      expect((await s.evidence(runId)).counts).toEqual({ readsAtLeast: 2, commands: 0, failed: 0 }),
    wait,
  );
  s.command(runId, 3);
  expect((await s.evidence(runId)).counts).toEqual({ readsAtLeast: 2, commands: 1, failed: 1 });
  steps[1]!.open();
  expect((await s.ended(runId)).status).toBe('succeeded');
  await vi.waitFor(async () => {
    const evidence = await s.evidence(runId);
    expect(evidence.levels.fileReads).toEqual({ level: 'partial', reason: 'shell_commands' });
    expect(evidence.levels.modelRequests).toEqual({ level: 'unobserved' });
    expect(evidence.reads.map((read) => read.path).sort()).toEqual([
      'PRIVATE_READ_PATH.txt',
      'b.txt',
    ]);
    expect(evidence.commands).toEqual([
      {
        operationId: `op_${runId}`,
        program: 'pnpm',
        action: 'test',
        exitCode: 3,
        durationMs: 2000,
        changedFiles: 0,
        executionId: 'exec_seeded',
        effectId: 'effect_seeded',
      },
    ]);
    expect(evidence.retention).toEqual({ tierB: 'kept', releasedAt: null });
  }, wait);
  const archive = await s.post(`${s.api()}/runs/${runId}/export`, {});
  expect(archive.status).toBe(200);
  expect(await archive.text()).not.toContain('PRIVATE_READ_PATH');
});

it('lists each file call in the local work log, including repeat reads, without disclosing other arguments', async () => {
  const s = await serve(async (_input, host) => {
    await host.invokeTool({ name: 'read_file', args: { path: 'PRIVATE_READ_PATH.txt' } });
    await host.invokeTool({ name: 'read_file', args: { path: 'PRIVATE_READ_PATH.txt' } });
    return answer(host);
  });
  const id = await s.start();
  await s.ended(id);
  const calls = Object.values(s.server.coordinator.getSnapshot(id).projection.toolCalls).filter(
    (c) => c.name === 'read_file',
  );
  expect(calls).toHaveLength(2);
  const [first, second] = calls;
  assert(first && second);
  await vi.waitFor(async () => {
    const evidence = await s.evidence(id);
    expect(evidence.toolPaths).toEqual(
      calls.map(({ toolCallId }) => ({ toolCallId, path: 'PRIVATE_READ_PATH.txt' })),
    );
    expect(evidence.reads).toHaveLength(1);
  }, wait);
  s.db
    .prepare('UPDATE run_tool_args SET args_json=? WHERE run_id=? AND tool_call_id=?')
    .run(
      JSON.stringify({ path: '/home/private/secret.txt', text: 'PRIVATE_BODY' }),
      id,
      first.toolCallId,
    );
  const local = await s.evidence(id);
  expect(local.toolPaths).toEqual([
    { toolCallId: second.toolCallId, path: 'PRIVATE_READ_PATH.txt' },
  ]);
  expect(JSON.stringify(local)).not.toMatch(/secret\.txt|PRIVATE_BODY/);
  const archive = await s.post(`${s.api()}/runs/${id}/export`, {});
  expect(await archive.text()).not.toMatch(/PRIVATE_READ_PATH|PRIVATE_BODY/);
});

it('reads a run cut by a restart as unavailable, never as an empty list', async () => {
  const hold = new Gate();
  const s = await serve(async (_input, host) => {
    await host.invokeTool({ name: 'read_file', args: { path: 'b.txt' } });
    await hold.wait();
    return answer(host);
  });
  const runId = await s.start();
  await vi.waitFor(async () => expect((await s.evidence(runId)).counts.readsAtLeast).toBe(1), wait);
  await s.reopen();
  expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('interrupted');
  const evidence = await s.evidence(runId);
  expect(evidence.levels.fileReads).toEqual({ level: 'unavailable', reason: 'server_restart' });
  expect(evidence.levels.toolArgs).toEqual({ level: 'unavailable', reason: 'server_restart' });
  expect(evidence.levels.commands).toEqual({ level: 'observed' });
});

it('keeps a check output older than seven days readable', async () => {
  const s = await serve(async (_input, host) => answer(host));
  const old = '2026-01-01T00:00:00.000Z';
  const command = { id: 'unit', name: 'Unit tests', argv: ['pnpm', 'test'] };
  const report = VerificationReport.parse({
    verificationId: 'verification_old',
    owner: { kind: 'manual', sessionId: s.sessionId },
    sessionId: s.sessionId,
    commandId: command.id,
    configRevision: 1,
    fingerprint: 'f'.repeat(64),
    tree: 'a'.repeat(40),
    state: 'completed',
    verdict: 'fail',
    exitCode: 1,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    targetUnchanged: null,
    durationMs: 10,
    startedAt: old,
    endedAt: old,
    output: { text: 'OLD CHECK OUTPUT', bytes: 16, hash: '0'.repeat(64), truncated: false },
  });
  s.db
    .prepare(
      `INSERT INTO verifications (id,session_id,command_id,command_json,tree,exit_code,signal,
         timed_out,duration_ms,output_tail,state,started_at,ended_at,report_json)
       VALUES (?,?,?,?,?,1,NULL,0,10,'OLD CHECK OUTPUT','failed',?,?,?)`,
    )
    .run(
      report.verificationId,
      s.sessionId,
      command.id,
      JSON.stringify(command),
      report.tree,
      old,
      old,
      JSON.stringify(report),
    );
  const response = await s.get(`/sessions/${s.sessionId}/verifications`);
  expect(response.status).toBe(200);
  expect(JSON.stringify(await response.json())).toContain('OLD CHECK OUTPUT');
  expect(
    s.db
      .prepare('SELECT output_tail FROM verifications WHERE id=?')
      .pluck()
      .get(report.verificationId),
  ).toBe('OLD CHECK OUTPUT');
});

const readOnce = (host: Parameters<Script>[1]) =>
  host.invokeTool({ name: 'read_file', args: { path: 'b.txt' } });

it('commits the run and starts the next one when the evidence writer throws', async () => {
  vi.spyOn(SqliteEvidenceStore.prototype, 'write').mockImplementation(() => {
    throw new Error('disk I/O error');
  });
  const s = await serve(async (_input, host) => {
    await readOnce(host);
    return answer(host);
  });
  const first = await s.start();
  expect((await s.ended(first)).status).toBe('succeeded');
  const second = await s.start();
  expect((await s.ended(second)).status).toBe('succeeded');
  await vi.waitFor(async () => {
    const evidence = await s.evidence(first);
    expect(evidence.levels.fileReads).toEqual({ level: 'unavailable', reason: 'writer_failed' });
    expect(evidence.levels.tools).toEqual({ level: 'observed' });
    expect(evidence.levels.commands).toEqual({ level: 'observed' });
  }, wait);
});

it('finishes a run with the private tables empty while the writer is paused', async () => {
  vi.spyOn(EvidenceRecorder.prototype, 'drain').mockImplementation(() => new Promise(() => {}));
  const s = await serve(async (_input, host) => {
    await readOnce(host);
    return answer(host);
  });
  const runId = await s.start();
  expect((await s.ended(runId)).status).toBe('succeeded');
  for (const table of ['run_tool_args', 'run_file_reads', 'run_observations'])
    expect(s.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
});

it('leaves the run status and end time alone when the evidence finalizer throws', async () => {
  const finish = vi.spyOn(SqliteEvidenceStore.prototype, 'finish').mockImplementation(() => {
    throw new Error('finalizer failure');
  });
  const s = await serve(async (_input, host) => {
    await readOnce(host);
    return answer(host);
  });
  const broken = await s.start();
  const brokenEnd = await s.ended(broken);
  await vi.waitFor(
    async () =>
      expect((await s.evidence(broken)).levels.fileReads).toEqual({
        level: 'unavailable',
        reason: 'finalizer_failed',
      }),
    wait,
  );
  finish.mockRestore();
  const control = await s.start();
  const controlEnd = await s.ended(control);
  expect([brokenEnd.status, brokenEnd.endedAt]).toEqual([controlEnd.status, controlEnd.endedAt]);
  expect(brokenEnd.status).toBe('succeeded');
});

const at = (days: number) => new Date(Date.parse(stamp) - days * 86_400_000).toISOString();

function ledger(
  options: {
    budgetBytes?: number;
    live?: () => boolean;
    canContinueMeeting?: (runId: string) => boolean;
    onFinished?: (runId: string, sessionId: string) => void;
  } = {},
) {
  const db = openDatabase(':memory:');
  cleanups.push(async () => {
    db.close();
  });
  const recorder = new EvidenceRecorder({
    db,
    clock: new FakeClock(stamp),
    dataDir: tmpdir(),
    liveRuns: options.live ?? (() => false),
    ...(options.canContinueMeeting ? { canContinueMeeting: options.canContinueMeeting } : {}),
    ...(options.budgetBytes === undefined ? {} : { budgetBytes: options.budgetBytes }),
    ...(options.onFinished ? { onFinished: options.onFinished } : {}),
  });
  cleanups.push(async () => recorder.close());
  vi.spyOn(recorder, 'freeBytes').mockResolvedValue(64 * 1024 ** 3);
  const session = (id: string) =>
    db
      .prepare(
        `INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,
           updated_at,archived_at,entries_json) VALUES (?,'default','t','',0,1,?,?,NULL,'[]')`,
      )
      .run(id, stamp, stamp);
  const run = (
    id: string,
    sessionId: string,
    snapshot: Record<string, unknown> = { mode: 'live' },
    status: RunProjection['status'] = 'succeeded',
  ) =>
    new SqliteRunStore(db).insertRun({
      runId: id,
      sessionId,
      snapshot: runSnapshot({ requestId: 'request_' + id, startedAt: stamp, ...snapshot }),
      projection: { ...emptyProjection(id), status },
    });
  const kept = (runId: string, sessionId: string, idleDays: number, bytes = 100) => {
    for (const id of [`result_${runId}`, `runtime_${runId}`, `response_${runId}`])
      db.prepare(
        'INSERT INTO artifact_texts (run_id,artifact_version_id,text_body) VALUES (?,?,?)',
      ).run(runId, id, 'x'.repeat(bytes / 2));
    db.prepare('INSERT INTO artifact_body_retention (run_id,retained_json) VALUES (?,?)').run(
      runId,
      JSON.stringify([`result_${runId}`, `runtime_${runId}`, `response_${runId}`]),
    );
    db.prepare(
      'INSERT INTO run_observations (run_id,session_id,levels_json,tier_b_bytes,recorded_at) VALUES (?,?,?,?,?)',
    ).run(runId, sessionId, '{}', bytes, at(idleDays));
    db.prepare(
      `INSERT INTO session_evidence_bytes (session_id,tier_b_bytes,last_activity_at) VALUES (?,?,?)
       ON CONFLICT(session_id) DO UPDATE SET tier_b_bytes=tier_b_bytes+excluded.tier_b_bytes`,
    ).run(sessionId, bytes, at(idleDays));
  };
  const bodies = (runId: string) =>
    db
      .prepare('SELECT artifact_version_id FROM artifact_texts WHERE run_id=? ORDER BY 1')
      .pluck()
      .all(runId);
  const checkpoint = (id: string) => {
    db.prepare(`UPDATE runs SET projection_json=json_set(projection_json,'$.runtimeCheckpoints',json_object(
      'cp',json_object('contextRef',?,'manifestRef',?))) WHERE id=?`).run(
      'runtime_' + id,
      'response_' + id,
      id,
    );
  };
  return { db, recorder, session, run, kept, bodies, checkpoint };
}

const read = (path: string, runId = 'run_a') =>
  ({
    kind: 'file_read',
    runId,
    sessionId: 's',
    toolCallId: 'tool_1',
    path,
    contentHash: 'h1',
  }) as const;

it('marks only the keys whose evidence a full queue, a low disk or a failing writer dropped', async () => {
  const full = ledger();
  full.session('s');
  full.run('run_a', 's');
  full.recorder.push(read('a.txt'));
  for (let i = 0; i < 4100; i++)
    full.recorder.push({
      kind: 'tool_args',
      runId: 'run_a',
      sessionId: 's',
      toolCallId: `tool_${i}`,
      args: { path: 'a.txt' },
    });
  full.recorder.ended('run_a');
  await full.recorder.idle();
  const queued = full.recorder.read('run_a', []);
  expect(queued?.levels.toolArgs).toEqual({ level: 'unavailable', reason: 'queue_full' });
  expect(queued?.levels.fileReads).toEqual({ level: 'observed' });
  expect(queued?.reads).toMatchObject([{ path: 'a.txt' }]);

  const low = ledger();
  low.session('s');
  low.run('run_a', 's');
  vi.spyOn(low.recorder, 'freeBytes').mockResolvedValue(1024);
  low.recorder.push(read('a.txt'));
  low.recorder.ended('run_a');
  await low.recorder.idle();
  expect(low.recorder.read('run_a', [])?.levels).toMatchObject({
    fileReads: { level: 'unavailable', reason: 'disk_floor' },
    toolArgs: { level: 'observed' },
  });
  expect(low.db.prepare('SELECT count(*) FROM run_file_reads').pluck().get()).toBe(0);

  const failing = ledger();
  failing.session('s');
  failing.run('run_a', 's');
  const write = vi.spyOn(SqliteEvidenceStore.prototype, 'write').mockImplementation(() => {
    throw new Error('disk I/O error');
  });
  failing.recorder.push(read('a.txt'));
  failing.recorder.ended('run_a');
  await failing.recorder.idle();
  write.mockRestore();
  expect(failing.recorder.read('run_a', [])?.levels).toMatchObject({
    fileReads: { level: 'unavailable', reason: 'writer_failed' },
    toolArgs: { level: 'observed' },
    commands: { level: 'observed' },
  });
});

it('tells the finish hook once the levels are stored, and a throwing hook changes neither the run nor its evidence', async () => {
  const seen: unknown[] = [];
  const { db, recorder, session, run } = ledger({
    onFinished: (runId, sessionId) => {
      seen.push([
        runId,
        sessionId,
        db.prepare('SELECT count(*) FROM run_observations WHERE run_id=?').pluck().get(runId),
      ]);
      throw new Error('the PR block input builder failed');
    },
  });
  session('s');
  run('run_a', 's');
  recorder.push(read('a.txt'));
  recorder.ended('run_a');
  await recorder.idle();
  expect(seen).toEqual([['run_a', 's', 1]]);
  expect(recorder.read('run_a', [])?.levels).toMatchObject({
    fileReads: { level: 'observed' },
    toolArgs: { level: 'observed' },
  });
  expect(db.prepare("SELECT status FROM runs WHERE id='run_a'").pluck().get()).toBe('succeeded');
});

it('records a Run an external agent took on as agent-reported, with writes observed', async () => {
  const { recorder, session, run } = ledger();
  session('s');
  run('run_a', 's', {
    mode: 'live',
    main: agentConfig({ externalAgentId: 'agent_one' }),
  });
  run('run_b', 's', { mode: 'live' });
  recorder.ended('run_a');
  recorder.ended('run_b');
  await recorder.idle();
  expect(recorder.read('run_a', [])?.levels).toEqual({
    modelRequests: { level: 'unobserved' },
    context: { level: 'unobserved' },
    reasoning: { level: 'unobserved' },
    tools: { level: 'driver_reported' },
    toolArgs: { level: 'driver_reported' },
    commands: { level: 'driver_reported' },
    fileReads: { level: 'driver_reported' },
    fileWrites: { level: 'observed' },
  });
  expect(recorder.read('run_b', [])?.levels.tools).toEqual({ level: 'observed' });
});

it('masks credentials in tool arguments, cuts them at 16 KiB and swallows a deleted run', async () => {
  const { db, recorder, session, run } = ledger();
  session('s');
  run('run_a', 's');
  recorder.push({
    kind: 'tool_args',
    runId: 'run_a',
    sessionId: 's',
    toolCallId: 'tool_small',
    args: { command: 'curl -H sk-PRIVATEKEY12345678', path: 'DISTINCTIVE_ARGUMENT' },
  });
  recorder.push({
    kind: 'tool_args',
    runId: 'run_a',
    sessionId: 's',
    toolCallId: 'tool_large',
    args: { text: '가'.repeat(10_000) },
  });
  recorder.push({ ...read('gone.txt', 'run_gone') });
  recorder.ended('run_a');
  await recorder.idle();
  const rows = db
    .prepare(
      'SELECT tool_call_id AS id, args_json AS json, truncated FROM run_tool_args ORDER BY 1',
    )
    .all() as { id: string; json: string; truncated: number }[];
  expect(rows.map((row) => [row.id, row.truncated])).toEqual([
    ['tool_large', 1],
    ['tool_small', 0],
  ]);
  expect(Buffer.byteLength(rows[0]!.json)).toBeLessThanOrEqual(16 * 1024);
  expect(rows[1]!.json).toContain('DISTINCTIVE_ARGUMENT');
  expect(rows[1]!.json).not.toContain('PRIVATEKEY');
  expect(recorder.read('run_a', [])?.levels.toolArgs).toEqual({ level: 'observed' });
});

it('refuses tier B bytes over the budget at settle and records the release without the pruner', async () => {
  const { db, recorder, session, run } = ledger({ budgetBytes: 100, live: () => true });
  session('s');
  run('run_a', 's');
  run('run_b', 's');
  recorder.start();
  expect(recorder.admitTierB('s', 'run_a', 60)).toBe(true);
  expect(recorder.admitTierB('s', 'run_b', 60)).toBe(false);
  recorder.ended('run_a');
  recorder.ended('run_b');
  await recorder.idle();
  expect(recorder.read('run_a', [])?.retention).toEqual({ tierB: 'kept', releasedAt: null });
  expect(recorder.read('run_b', [])?.retention).toEqual({ tierB: 'released', releasedAt: stamp });
  expect(recorder.read('run_b', [])?.levels.context).toEqual({
    level: 'unavailable',
    reason: 'budget',
  });
  expect(db.prepare('SELECT session_id, tier_b_bytes FROM session_evidence_bytes').all()).toEqual([
    { session_id: 's', tier_b_bytes: 60 },
  ]);
  expect(db.prepare('SELECT run_id, released_bytes, reason FROM evidence_releases').all()).toEqual([
    { run_id: 'run_b', released_bytes: 60, reason: 'evidence_budget' },
  ]);
});

it('answers a run the budget already answered with that answer and counts its bytes once', async () => {
  const { recorder, session, run, db } = ledger({ budgetBytes: 100, live: () => true });
  session('s');
  for (const id of ['run_a', 'run_b', 'run_c', 'run_d']) run(id, 's');
  recorder.start();
  expect(recorder.admitTierB('s', 'run_a', 50)).toBe(true);
  expect(recorder.admitTierB('s', 'run_b', 60)).toBe(false);
  recorder.ended('run_a');
  recorder.ended('run_b');
  await recorder.idle();
  expect(recorder.admitTierB('s', 'run_a', 30)).toBe(true);
  expect(recorder.admitTierB('s', 'run_b', 10)).toBe(false);
  expect(recorder.admitTierB('s', 'run_c', 30)).toBe(true);
  expect(recorder.admitTierB('s', 'run_c', 5)).toBe(true);
  expect(recorder.admitTierB('s', 'run_d', 20)).toBe(true);

  recorder.ended('run_c');
  recorder.ended('run_d');
  await recorder.idle();
  recorder.close();
  const restarted = new EvidenceRecorder({
    db,
    clock: new FakeClock(stamp),
    dataDir: tmpdir(),
    liveRuns: () => true,
    budgetBytes: 120,
  });
  cleanups.push(async () => restarted.close());
  restarted.start();
  expect(restarted.admitTierB('s', 'run_a', 30)).toBe(true);
  expect(restarted.admitTierB('s', 'run_b', 10)).toBe(false);
});

it('masks a large write_file argument and keeps its stored row within 16 KiB', async () => {
  const { db, recorder, session, run } = ledger();
  session('s');
  run('run_a', 's');
  recorder.push({
    kind: 'tool_args',
    runId: 'run_a',
    sessionId: 's',
    toolCallId: 'tool_write',
    args: {
      path: 'WRITTEN_PATH.ts',
      content: `export const key = 'sk-PRIVATEKEY12345678';\n${'x'.repeat(8 * 1024 ** 2)}`,
    },
  });
  recorder.ended('run_a');
  await recorder.idle();
  const row = db.prepare('SELECT args_json AS json, truncated FROM run_tool_args').get() as {
    json: string;
    truncated: number;
  };
  expect(row.truncated).toBe(1);
  expect(Buffer.byteLength(row.json)).toBeLessThanOrEqual(16 * 1024);
  expect(row.json).toContain('WRITTEN_PATH.ts');
  expect(row.json).not.toContain('PRIVATEKEY');
});

it('writes large arguments a few at a time instead of a whole batch of 64 at once', async () => {
  const { db, recorder, session, run } = ledger();
  session('s');
  run('run_a', 's');
  const write = vi.spyOn(SqliteEvidenceStore.prototype, 'write');
  for (let i = 0; i < 12; i++)
    recorder.push({
      kind: 'tool_args',
      runId: 'run_a',
      sessionId: 's',
      toolCallId: `tool_${i}`,
      args: { path: `file_${i}.ts`, content: 'y'.repeat(2 * 1024 ** 2) },
    });
  recorder.ended('run_a');
  await recorder.idle();
  expect(db.prepare('SELECT count(*) FROM run_tool_args').pluck().get()).toBe(12);
  expect(Math.max(...write.mock.calls.map(([rows]) => rows.length))).toBeLessThanOrEqual(2);
});

it('reclaims deleted session evidence without losing other live reservations', async () => {
  const { db, recorder, session, run } = ledger({ budgetBytes: 100, live: () => true });
  session('deleted');
  session('kept');
  run('old', 'deleted');
  run('pending', 'kept');
  run('next', 'kept');
  run('overflow', 'kept');
  recorder.start();
  expect(recorder.admitTierB('deleted', 'old', 80)).toBe(true);
  recorder.ended('old');
  await recorder.idle();
  expect(recorder.admitTierB('kept', 'pending', 20)).toBe(true);
  const preview = previewSessionDeletion(db, 'deleted')!;
  const dir = mkdtempSync(join(tmpdir(), 'evidence-cleanup-'));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  expect(deleteSessionRecords(db, 'deleted', preview.revision, dir)).toEqual({ ok: true });
  expect(recorder.admitTierB('kept', 'next', 80)).toBe(true);
  expect(recorder.admitTierB('kept', 'overflow', 1)).toBe(false);
});

it.each(['failed', 'blind', 'missing checkpoint', 'unusable checkpoint'] as const)(
  'protects the prior meeting context after a later response with %s',
  async (reason) => {
    const { recorder, session, run, kept, bodies, checkpoint } = ledger({
      budgetBytes: 0,
      canContinueMeeting: () => reason !== 'unusable checkpoint',
    });
    session('meeting');
    const meeting = { sessionId: 'meeting', participantId: 'speaker' };
    run('answer', 'meeting', { meeting });
    checkpoint('answer');
    kept('answer', 'meeting', 60);
    run(
      'later',
      'meeting',
      { meeting: { ...meeting, blind: reason === 'blind' } },
      reason === 'failed' ? 'failed' : 'succeeded',
    );
    kept('later', 'meeting', 60);
    if (reason !== 'missing checkpoint') checkpoint('later');
    recorder.start();
    await recorder.idle();
    expect(bodies('answer')).toContain('runtime_answer');
    expect(recorder.read('answer', [])?.retention.tierB).toBe('kept');
  },
);

it('prunes only idle sessions, oldest first, without run events, and keeps the latest meeting context', async () => {
  const live = { value: true };
  const { db, recorder, session, run, kept, bodies, checkpoint } = ledger({
    budgetBytes: 0,
    live: () => live.value,
  });
  for (const id of ['old', 'recent', 'pending']) session(id);
  run('run_old', 'old');
  for (const id of ['meeting_1', 'meeting_2']) {
    run(id, 'old', { mode: 'live', meeting: { sessionId: 'old', participantId: 'p1' } });
    checkpoint(id);
  }
  run('run_recent', 'recent');
  run('run_pending', 'pending', { mode: 'live' }, 'interrupted');
  kept('run_old', 'old', 60);
  kept('meeting_1', 'old', 60);
  kept('meeting_2', 'old', 60);
  kept('run_recent', 'recent', 10);
  kept('run_pending', 'pending', 90);
  db.prepare(
    "INSERT INTO run_interruptions (source_run_id,details_json,status) VALUES ('run_pending','{}','pending')",
  ).run();
  const events = () => db.prepare('SELECT count(*) FROM run_events').pluck().get();
  const before = events();

  recorder.start();
  await recorder.idle();
  expect(bodies('run_old')).toEqual(['response_run_old', 'result_run_old', 'runtime_run_old']);

  live.value = false;
  recorder.start();
  await recorder.idle();
  expect(bodies('run_old')).toEqual(['response_run_old']);
  expect(bodies('meeting_1')).toEqual(['response_meeting_1']);
  expect(bodies('meeting_2')).toHaveLength(3);
  expect(bodies('run_recent')).toHaveLength(3);
  expect(bodies('run_pending')).toHaveLength(3);
  expect(
    db
      .prepare("SELECT retained_json FROM artifact_body_retention WHERE run_id='run_old'")
      .pluck()
      .get(),
  ).toBe('["response_run_old"]');
  expect(
    db
      .prepare("SELECT tier_b_bytes FROM session_evidence_bytes WHERE session_id='old'")
      .pluck()
      .get(),
  ).toBe(100);
  expect(db.prepare('SELECT run_id FROM evidence_releases ORDER BY rowid').pluck().all()).toEqual([
    'run_old',
    'meeting_1',
  ]);
  expect(recorder.read('run_old', [])?.retention.tierB).toBe('released');
  expect(events()).toBe(before);
});

it('distinguishes missing command captures and failed diffs from a confirmed empty change set', async () => {
  const s = await serve((_input, host) => answer(host));
  const runId = await s.start();
  await s.ended(runId);
  s.command(runId, 1);
  const read = async () => (await s.evidence(runId)).commands[0]?.changedFiles;
  expect(await read()).toBe(0);
  const copy = s.db
    .prepare<[string], { worktree_path: string }>(
      'SELECT worktree_path FROM session_worktrees WHERE session_id=?',
    )
    .get(s.sessionId);
  assert(copy);
  const root = copy.worktree_path;
  renameSync(join(root, '.git'), join(root, '.unavailable'));
  try {
    expect(await read()).toBeNull();
  } finally {
    renameSync(join(root, '.unavailable'), join(root, '.git'));
  }
  const after = s.db.prepare('UPDATE command_operations SET after_tree=? WHERE run_id=?');
  after.run(null, runId);
  expect(await read()).toBeNull();
  after.run('b'.repeat(40), runId);
  expect(await read()).toBeNull();
  s.db
    .prepare(
      "UPDATE command_operations SET owner_json=json_set(owner_json,'$.directChanges',json('[]')) WHERE run_id=?",
    )
    .run(runId);
  expect(await read()).toBe(0);
  s.db.prepare('UPDATE command_operations SET after_tree=NULL WHERE run_id=?').run(runId);
  expect(await read()).toBeNull();
});

it('names the command a shell line was run for, without repeating its arguments', () => {
  const label = (source: string, secret = false) => commandLabel(source, '/bin/sh', secret);
  expect(label('cd apps/studio && pnpm typecheck 2>&1 | tail -5')).toEqual({
    program: 'pnpm',
    action: 'typecheck',
  });
  expect(label('cat notes.md; rg PRIVATE_WORD src')).toEqual({ program: 'rg' });
  expect(label('CI=1 pnpm --filter studio test:e2e:extended')).toEqual({
    program: 'pnpm',
    action: 'test:e2e:extended',
  });
  expect(label('git status && git commit -m "PRIVATE_WORD && pnpm test"')).toEqual({
    program: 'git',
    action: 'commit',
  });
  expect(label('python3 - <<EOF\npnpm test PRIVATE_WORD\nEOF')).toEqual({ program: 'python3' });
  expect(label('pnpm PRIVATE_WORD')).toEqual({ program: 'pnpm' });
  expect(label('pnpm test', true)).toEqual({ program: 'pnpm' });
});

it('reads exit 1 as an empty search only when the line ends in that search', () => {
  expect(foundNothing('cd src && rg needle', 1)).toBe(false);
  expect(foundNothing('cd src; rg needle', 1)).toBe(true);
  expect(foundNothing('cat notes.md | grep needle', 1)).toBe(true);
  expect(foundNothing('rg needle', 2)).toBe(false);
  expect(foundNothing('rg needle; pnpm test', 1)).toBe(false);
  expect(foundNothing('pnpm test && rg needle', 1)).toBe(false);
  expect(foundNothing('set -euo pipefail; pnpm test | rg needle', 1)).toBe(false);
});

it('names each preview action and its failure without what was typed or chosen', () => {
  const { db, recorder, session, run } = ledger();
  session('s');
  run('run_a', 's');
  const add = (toolCallId: string, args: object, body?: object) => {
    const event = db.prepare(
      'INSERT INTO run_events (run_id,seq,event_id,type,event_json) VALUES (?,?,?,?,?)',
    );
    const { seq } = db
      .prepare("SELECT coalesce(max(seq),0)+1 seq FROM run_events WHERE run_id='run_a'")
      .get() as { seq: number };
    const resultRef = `result_${toolCallId}`;
    event.run(
      'run_a',
      seq,
      `${toolCallId}_requested`,
      'tool.requested',
      JSON.stringify({ payload: { toolCallId, name: 'preview_action' } }),
    );
    event.run(
      'run_a',
      seq + 1,
      `${toolCallId}_finished`,
      'tool.finished',
      JSON.stringify({ payload: { toolCallId, resultRef } }),
    );
    db.prepare(
      'INSERT INTO run_tool_args (run_id,tool_call_id,args_json,truncated) VALUES (?,?,?,0)',
    ).run('run_a', toolCallId, JSON.stringify(args));
    if (body)
      db.prepare(
        'INSERT INTO artifact_texts (run_id,artifact_version_id,text_body) VALUES (?,?,?)',
      ).run('run_a', resultRef, JSON.stringify(body));
  };
  const element = 'Save button';
  add('go', {
    tool: 'browser_navigate',
    args: { url: 'http://127.0.0.1:4173/board?token=PRIVATE_QUERY' },
  });
  add('type', { tool: 'browser_type', args: { element, text: 'PRIVATE_TEXT' } });
  add('pick', { tool: 'browser_select_option', args: { element, values: ['PRIVATE_CHOICE'] } });
  add('letter', { tool: 'browser_press_key', args: { key: 'q' } });
  add('taken', { tool: 'browser_click', args: { element: 'PRIVATE_ELEMENT' }, expectedEpoch: 1 });
  add(
    'see',
    { tool: 'browser_verify_element_visible', args: { accessibleName: 'Board' } },
    { result: { content: [], isError: true } },
  );
  const actions = recorder.toolActions('run_a');
  expect(actions).toEqual([
    { toolCallId: 'go', action: 'browser_navigate', target: '/board' },
    { toolCallId: 'type', action: 'browser_type', target: element },
    { toolCallId: 'pick', action: 'browser_select_option', target: element },
    { toolCallId: 'letter', action: 'browser_press_key' },
    { toolCallId: 'taken', action: 'browser_click' },
    {
      toolCallId: 'see',
      action: 'browser_verify_element_visible',
      target: 'Board',
      failed: true,
    },
  ]);
  expect(JSON.stringify(actions)).not.toContain('PRIVATE');
});
