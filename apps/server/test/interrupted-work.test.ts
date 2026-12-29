import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import {
  type AgentAdapter,
  type AgentHost,
  type AgentSettlement,
  type AgentStartInput,
  canonicalJson,
} from '@corral/contracts';
import { buildRunRequest, emptyProjection, openRunArchive } from '@corral/core';
import { type Db, openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  agentConfig,
  FakeClock,
  Gate,
  runRequest,
  runSnapshot,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { checkpointReferences } from '../../../packages/core/src/context-checkpoint.ts';
import { createRunSession } from '../../../packages/react/src/run/session.ts';
import { EvidenceRecorder } from '../src/evidence/recorder.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
function workspace(shared = false, budgetBytes?: number) {
  const root = mkdtempSync(join(tmpdir(), 'corral-interruption-'));
  closes.push(() => rmSync(root, { recursive: true, force: true }));
  return { root, clock: new FakeClock(), boots: 0, shared, holdRecovery: true, budgetBytes };
}
type Machine = ReturnType<typeof workspace>;
type Attempt = { input: AgentStartInput; host: AgentHost; settle(result: AgentSettlement): void };
type RecoveryJob = { sourceRunId: string; run(): Promise<void> };
const continuePrompt =
  'Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.';
const privateText = 'Private saved turn from the interrupted attempt.';
const hash = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex');
const wait = { timeout: 10_000 };

async function boot(machine: Machine) {
  const { root, clock } = machine;
  const generation = ++machine.boots;
  const attempts: Attempt[] = [];
  const jobs: RecoveryJob[] = [];
  const agents: AgentAdapter = {
    async start(input, host) {
      if (input.harness)
        await host.reportHarness!({
          ok: true,
          snapshotHash: input.harness.snapshotHash,
          tools: input.harness.tools,
          diagnostics: [],
        });
      let resolve!: (result: AgentSettlement) => void;
      const promise = new Promise<AgentSettlement>((settle) => {
        resolve = settle;
      });
      attempts.push({ input, host, settle: resolve });
      return {
        cancel: async () => resolve({ outcome: 'cancelled' }),
        waitForSettlement: () => promise,
      };
    },
  };
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const token = `recovery-fixture-0123456789abcdef-${generation}`;
  const options = {
    workspace: join(root, 'workspace'),
    allowSharedDevelopment: machine.shared,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(`boot${generation}_`),
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES, agents: () => agents },
    agents,
    ...(machine.budgetBytes === undefined
      ? {}
      : { evidence: { budgetBytes: machine.budgetBytes } }),
    ...(machine.holdRecovery
      ? { recoveryJobs: { dispatch: (job: RecoveryJob) => jobs.push(job) } }
      : {}),
  };
  const server = await startCorralServer(options);
  const db = openDatabase(join(options.workspace, '.corral-state', 'corral.db'));
  const store = new SqliteRunStore(db);
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await server.close();
    db.close();
  };
  closes.push(close);
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  expect(login.status).toBe(204);
  const headers = {
    origin: server.url,
    cookie: login.headers.get('set-cookie')!.split(';')[0]!,
    'x-corral-csrf': login.headers.get('x-corral-csrf')!,
    'content-type': 'application/json',
  };
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(server.url + '/api/v1' + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
    };
  };
  const session = async () => {
    const saved = await send('POST', '/sessions', {
      projectId: 'default',
      title: 'Interrupted work',
    });
    expect(saved.status).toBe(201);
    return saved.body.session.sessionId as string;
  };
  const start = async (sessionId: string, investigate = false) => {
    const commandId = 'start_' + sessionId;
    const input = investigate
      ? buildRunRequest({
          schemaVersion: '0.1',
          sessionId,
          commandId,
          mode: 'live',
          choice: { modelProfile: 'model-a' },
          brief: 'Gather the relevant evidence.',
        })
      : runRequest({ commandId, sessionId, mode: 'live' });
    return startAttempt(input);
  };
  const startAttempt = async (input: ReturnType<typeof runRequest>) => {
    const result = server.coordinator.startRun(input);
    expect(result.receipt.status, JSON.stringify(result.receipt.error)).toBe('applied');
    const attempt = await vi.waitFor(() => {
      const found = attempts.find((a) => a.input.runId === result.runId);
      expect(found, 'source worker started').toBeDefined();
      return found!;
    }, wait);
    return attempt;
  };
  const runs = (sessionId: string) =>
    server.coordinator.listRuns().filter((r) => r.sessionId === sessionId);
  const records = (id: string, type: string) =>
    store
      .readEvents(id, 0)
      .filter((e) => e.type === type)
      .map((e) => e.payload);
  const drain = async () => {
    await clock.turn();
    for (const job of jobs.splice(0)) await job.run();
    await clock.turn();
  };
  return {
    machine,
    server,
    store,
    db,
    attempts,
    jobs,
    send,
    session,
    start,
    startAttempt,
    close,
    runs,
    records,
    drain,
    headers,
  };
}
type Host = Awaited<ReturnType<typeof boot>>;
async function reboot(before: Host, afterCut?: (image: string) => void | Promise<void>) {
  const dbFile = join(before.machine.root, 'workspace', '.corral-state', 'corral.db');
  const image = join(before.machine.root, `cut-${before.machine.boots}.sqlite`);
  before.db.prepare('VACUUM INTO ?').run(image);
  await afterCut?.(image);
  await before.close();
  copyFileSync(image, dbFile);
  before.machine.clock.advance(1000);
  return boot(before.machine);
}
async function checkpoint(
  attempt: Attempt,
  text = privateText,
  toolMessages: Record<string, unknown>[] = [],
) {
  const { host, input } = attempt;
  const permit = await host.prepareModelRequest();
  await host.modelRequestDispatched!(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'Settled before loss',
    usage: { inputTokens: 7, outputTokens: 4 },
  });
  const context = { messages: [{ role: 'user', content: text, timestamp: 1 }, ...toolMessages] };
  const point = await host.checkpointContext!({
    version: 1,
    piVersion: '1.3.0',
    runtime: input.harness ? 'pi-sdk' : 'pi-core',
    context,
    contextHash: hash(context),
  });
  expect(point, 'source worker wrote a usable runtime checkpoint').not.toBeNull();
  return { point: point!, modelCallId: permit.modelCallId };
}
async function source(machine = workspace()) {
  const before = await boot(machine);
  const sessionId = await before.session();
  const original = await before.start(sessionId);
  const { point, modelCallId } = await checkpoint(original);
  return { before, sessionId, original, sourceId: original.input.runId, point, modelCallId };
}
async function decision(after: Host, id: string, fields: Record<string, unknown>) {
  const rows = after.records(id, 'run.recovery_decided');
  expect(rows, 'one durable recovery decision on the interrupted Run').toMatchObject([
    { sourceRunId: id, ...fields },
  ]);
  const view = await after.send('GET', `/runs/${id}/recovery`);
  expect(view.status).toBe(200);
  expect(view.body.recovery).toMatchObject({ sourceRunId: id, ...fields });
  expect(JSON.stringify([rows, view.body])).not.toContain(privateText);
  return view.body.recovery;
}
async function refused(after: Host, sessionId: string, id: string, reason: string) {
  await after.drain();
  expect(after.runs(sessionId).some((r) => r.runId === id)).toBe(true);
  expect(after.attempts).toHaveLength(0);
  return decision(after, id, { status: 'refused', reason });
}

it('checks newer plans per checkpoint and detects a successor of this exact run', async () => {
  const { before, original, sourceId, point } = await source();
  const updated = await original.host.invokeTool({
    name: 'update_plan',
    args: {
      scope: 'execution',
      criteriaVersionId: original.input.criteriaVersionId,
      expectedRevision: 0,
      items: [{ id: 'verify', title: 'Verify the answer', status: 'in_progress' }],
    },
  });
  expect(updated.ok).toBe(true);
  const { point: newer } = await checkpoint(original, 'After the plan update.');
  const successor = (runId: string, from: string) => {
    const { checkpointId, executionId, attemptNo, manifestHash, contextRef } = newer;
    before.store.insertRun({
      runId,
      projection: emptyProjection(runId),
      snapshot: runSnapshot({
        requestId: runId,
        resumedFrom: {
          runId: from,
          checkpointId,
          executionId,
          attemptNo,
          manifestHash,
          contextRef,
        },
      }),
    });
  };
  const read = () => before.server.coordinator.runtimeCheckpoints(sourceId);
  successor('other', `${sourceId}_other`);
  const views = await read();
  expect(views.map((view) => view.checkpointId)).toEqual([newer.checkpointId, point.checkpointId]);
  expect(views[0]?.blockers).not.toContain('newer_instruction');
  expect(views[1]?.blockers).toContain('newer_instruction');
  for (const view of views) expect(view.blockers).not.toContain('already_resumed');
  successor('successor', sourceId);
  expect((await read()).map((view) => view.blockers)).toEqual([
    expect.arrayContaining(['already_resumed']),
    expect.arrayContaining(['already_resumed']),
  ]);
});

it.each(['manual', 'automatic', 'older selection'])(
  'prevents loss of newer instructions during recovery (%s)',
  async (mode) => {
    const { before, sourceId, sessionId, original, point } = await source();
    const receipt = before.server.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'later',
      runId: sourceId,
      type: 'steer',
      payload: {
        targetExecutionId: original.input.executionId,
        text: 'Use the later instruction.',
        delivery: 'next_request',
      },
    });
    expect(receipt.status).toBe('queued');
    if (mode === 'older selection') await checkpoint(original, 'Use the later instruction.');
    const after = await reboot(before);
    const list = await after.send('GET', `/runs/${sourceId}/runtime-checkpoints`);
    const older = list.body.at(-1);
    expect(older).toMatchObject({
      checkpointId: point.checkpointId,
      ready: false,
      blockers: ['newer_instruction'],
    });
    if (mode !== 'automatic') {
      const result = await after.send('POST', `/runs/${sourceId}/resume-runtime`, {
        commandId: 'from_tab',
        expectedSourceSeq: older.sourceSeq,
        checkpointId: point.checkpointId,
        manifestHash: point.manifestHash,
      });
      expect(result.body.receipt.error?.code).toBe('CAPABILITY_DENIED');
    }
    if (mode === 'older selection') {
      expect(list.body[0]).toMatchObject({ ready: true, blockers: [] });
      await after.drain();
      await decision(after, sourceId, { status: 'continued', mode: 'checkpoint' });
      expect(JSON.stringify(after.attempts[0]?.input.resumeContext)).toContain(
        'Use the later instruction.',
      );
    } else {
      await refused(after, sessionId, sourceId, 'superseded');
      expect(after.runs(sessionId)).toHaveLength(1);
    }
  },
);

it('does not substitute a fresh run for an explicitly selected unreadable checkpoint', async () => {
  const { before, sessionId, sourceId, point } = await source();
  const after = await reboot(before);
  after.db
    .prepare('DELETE FROM artifact_texts WHERE run_id=? AND artifact_version_id=?')
    .run(sourceId, point.manifestRef);
  const [entry] = (await after.send('GET', `/runs/${sourceId}/runtime-checkpoints`)).body;
  expect(entry).toMatchObject({ ready: false, blockers: ['checkpoint_corrupt'] });
  const result = await after.send('POST', `/runs/${sourceId}/resume-runtime`, {
    commandId: 'use_selected_checkpoint',
    expectedSourceSeq: entry.sourceSeq,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(result.body.receipt.error?.code).toBe('CAPABILITY_DENIED');
  expect(after.runs(sessionId)).toHaveLength(1);
  await after.drain();
  await decision(after, sourceId, { status: 'continued', mode: 'fresh' });
});

function tierBBytes(server: Host, runId: string) {
  return server.store.listTierBBodies(runId).reduce((sum, body) => sum + body.bytes, 0);
}

async function rebootDuringRecording({
  before,
  sourceId,
  original,
  modelCallId,
}: Awaited<ReturnType<typeof source>>) {
  const gate = new Gate();
  const pause = vi.spyOn(EvidenceRecorder.prototype, 'drain').mockImplementation(() => gate.wait());
  try {
    original.settle({ outcome: 'succeeded', finalTextModelCallId: modelCallId });
    await vi.waitFor(
      () => expect(before.store.getRun(sourceId)?.projection.status).toBe('succeeded'),
      wait,
    );
    expect(before.db.prepare('SELECT count(*) FROM run_observations').pluck().get()).toBe(0);
    return await reboot(before);
  } finally {
    pause.mockRestore();
    gate.open();
  }
}

it.each(['settled', 'interrupted'])(
  'counts retained bytes once across two boots after a run was %s',
  async (kind) => {
    const fixture = await source();
    const { before, sessionId, sourceId } = fixture;
    const after = kind === 'settled' ? await rebootDuringRecording(fixture) : await reboot(before);
    if (kind === 'interrupted') {
      expect(after.db.prepare('SELECT count(*) FROM session_evidence_bytes').pluck().get()).toBe(0);
    }
    await after.drain();
    const bytes = tierBBytes(after, sourceId);
    expect(bytes).toBeGreaterThan(0);
    const check = async (server: Host) => {
      expect(
        server.db
          .prepare('SELECT tier_b_bytes FROM session_evidence_bytes WHERE session_id=?')
          .pluck()
          .get(sessionId),
      ).toBe(bytes);
      expect(
        server.db
          .prepare('SELECT tier_b_bytes FROM run_observations WHERE run_id=?')
          .pluck()
          .get(sourceId),
      ).toBe(bytes);
      const evidence = await server.send('GET', `/runs/${sourceId}/evidence`);
      expect(evidence.body.levels.fileReads).toEqual({
        level: 'unavailable',
        reason: kind === 'interrupted' ? 'server_restart' : 'not_recorded',
      });
    };
    await check(after);
    await check(await reboot(after));
  },
);

it('reserves space for a settled run before admitting evidence from an interrupted one', async () => {
  const fixture = await source();
  const { before, sourceId } = fixture;
  const other = await before.start(await before.session());
  await checkpoint(other);
  before.machine.budgetBytes = tierBBytes(before, sourceId);
  const after = await rebootDuringRecording(fixture);
  await after.drain();
  expect(tierBBytes(after, sourceId)).toBeGreaterThan(0);
  expect(after.store.listTierBBodies(other.input.runId)).toEqual([]);
  expect(
    (await after.send('GET', `/runs/${other.input.runId}/evidence`)).body.retention.tierB,
  ).toBe('released');
});

it('charges a meeting checkpoint when a later reply replaces it after restart', async () => {
  const before = await boot(workspace());
  const sessionId = await before.session();
  const answer = async (host: Host, roundId: string) => {
    const attempt = await host.startAttempt(
      runRequest({
        commandId: roundId,
        sessionId,
        mode: 'live',
        main: agentConfig({ allowedCollaborationTools: [] }),
        meeting: { sessionId, participantId: 'speaker', roundId },
      }),
    );
    const { runId } = attempt.input;
    const { modelCallId } = await checkpoint(attempt);
    attempt.settle({ outcome: 'succeeded', finalTextModelCallId: modelCallId });
    await vi.waitFor(() => {
      expect(host.store.getRun(runId)?.projection.status).toBe('succeeded');
      expect(
        host.db.prepare('SELECT 1 FROM run_observations WHERE run_id=?').get(runId),
      ).toBeDefined();
    }, wait);
    return runId;
  };
  const first = await answer(before, 'first');
  const after = await reboot(before);
  const total = () =>
    after.db
      .prepare('SELECT tier_b_bytes FROM session_evidence_bytes WHERE session_id=?')
      .pluck()
      .get(sessionId);
  expect(total()).toBe(0);
  await answer(after, 'second');
  const bytes = tierBBytes(after, first);
  expect(bytes).toBeGreaterThan(0);
  expect(total()).toBe(bytes);
});

it('marks context partial when a checkpoint was skipped while a tool was open', async () => {
  const { before, original, sourceId } = await source();
  const pending = original.host
    .invokeTool({
      name: 'ask_user',
      args: { key: 'audience', questions: [{ id: 'who', kind: 'text', prompt: 'Audience?' }] },
    })
    .catch(() => {});
  await vi.waitFor(
    () => expect(before.records(sourceId, 'user_input.requested')).toHaveLength(1),
    wait,
  );
  const context = { messages: [{ role: 'user', content: 'Next request', timestamp: 2 }] };
  expect(
    await original.host.checkpointContext?.({
      version: 1,
      piVersion: '1.3.0',
      runtime: original.input.harness ? 'pi-sdk' : 'pi-core',
      context,
      contextHash: hash(context),
    }),
  ).toBeNull();
  before.server.coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'stop',
    runId: sourceId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'stop' },
  });
  await pending;
  expect(before.records(sourceId, 'runtime.checkpoint_skipped')).toEqual([
    { executionId: original.input.executionId, reason: 'unstable' },
  ]);
  const evidence = await before.send('GET', `/runs/${sourceId}/evidence`);
  expect(evidence.body.levels.context).toEqual({ level: 'partial', reason: 'checkpoint_skipped' });
});

const legacyEdit = {
  role: 'toolResult',
  toolCallId: 'edit_1',
  toolName: 'edit',
  content: [{ type: 'text', text: 'Edited one block.' }],
  details: { firstChangedLine: 3, diff: 'unread neighbor', patch: 'unread prefix' },
  timestamp: 2,
};

it('resumes a legacy edit without replaying the diff or changing the checkpoint', async () => {
  const before = await boot(workspace());
  const original = await before.start(await before.session());
  const { point } = await checkpoint(original, privateText, [legacyEdit]);
  const id = original.input.runId;
  const refs = checkpointReferences(
    JSON.parse(before.store.getArtifactText(id, point.contextRef)!),
  );
  const bodies = refs.map((ref) => before.store.getArtifactText(id, ref));
  expect(bodies).toContain(canonicalJson(legacyEdit));
  const after = await reboot(before);
  await after.drain();
  const replay = after.attempts[0]!.input.resumeContext!;
  expect(JSON.stringify(replay)).not.toContain('unread');
  expect(replay.context.context.messages[1]).toMatchObject({
    content: legacyEdit.content,
    details: { firstChangedLine: 3 },
  });
  expect(replay.context.contextHash).toBe(hash(replay.context.context));
  expect(refs.map((ref) => after.store.getArtifactText(id, ref))).toEqual(bodies);
});

async function finishForBranch(s: Host, original: Attempt, modelCallId: string) {
  original.settle({ outcome: 'succeeded', finalTextModelCallId: modelCallId });
  const sourceRunId = original.input.runId;
  return vi.waitFor(() => {
    const { projection } = s.server.coordinator.getSnapshot(sourceRunId);
    expect(projection.status).toBe('succeeded');
    const [artifactVersionId] = Object.keys(projection.artifacts);
    if (!artifactVersionId) throw new Error('No answer to branch from');
    return { sourceRunId, artifactVersionId };
  }, wait);
}

it('refuses a branch before preparing a session when two checkpoint sources disagree', async () => {
  const { before, original, sourceId } = await source();
  const ref = original.input.inputs.find((item) => item.sourceRef)?.sourceRef;
  if (!ref) throw new Error('No input source to reopen');
  before.db
    .prepare(
      'INSERT OR REPLACE INTO artifact_texts (run_id, artifact_version_id, text_body) VALUES (?,?,?)',
    )
    .run(sourceId, ref, 'changed after the first checkpoint');
  const read = await original.host.invokeTool({
    name: 'read_artifact',
    args: { artifactVersionId: ref },
  });
  expect(read).toMatchObject({ ok: true, result: { text: 'changed after the first checkpoint' } });
  const { modelCallId } = await checkpoint(original, 'Reopened the source.');
  const selected = await finishForBranch(before, original, modelCallId);
  const { coordinator } = before.server;
  const conflict = expect.objectContaining({
    code: 'REVISION_CONFLICT',
    message: 'Checkpoint sources disagree.',
  });
  expect(() => coordinator.branchPreview(selected)).toThrowError(conflict);
  const prepare = vi.fn(async () => ({ sessionId: 'never_created' }));
  const branch = await coordinator.branchRun(
    { ...selected, commandId: 'conflicting_sources', expectedHash: '0'.repeat(64) },
    prepare,
  );
  expect(branch.receipt.error).toEqual(conflict);
  expect(prepare).not.toHaveBeenCalled();
});

it('branches from a legacy edit after removing oversized details from the worker input', async () => {
  const s = await boot(workspace());
  const original = await s.start(await s.session());
  const large = 'unread'.repeat(360000);
  const { point, modelCallId } = await checkpoint(original, privateText, [
    { ...legacyEdit, details: { ...legacyEdit.details, diff: large, patch: large } },
  ]);
  const selected = await finishForBranch(s, original, modelCallId);
  const { coordinator } = s.server;
  const preview = coordinator.branchPreview(selected);
  expect(preview.checkpointId).toBe(point.checkpointId);
  const branch = await coordinator.branchRun(
    { ...selected, commandId: 'branch_edit', expectedHash: preview.hash },
    async () => ({ sessionId: await s.session() }),
  );
  expect(branch.receipt.status).toBe('applied');
  await vi.waitFor(() => expect(s.attempts).toHaveLength(2), wait);
  const input = s.attempts[1]!.input;
  expect(input.runId).toBe(branch.runId);
  expect(JSON.stringify(input)).not.toContain('unread');
  expect(input.resumeContext?.context.context.messages[1]).toMatchObject({
    content: legacyEdit.content,
    details: { firstChangedLine: 3 },
  });
});

it('resumes a reopened Pi edit and can read the shared result by either call ID', async () => {
  const before = await boot(workspace());
  await repository(before);
  const sessionId = await before.session();
  expect((await before.send('POST', `/sessions/${sessionId}/worktree`, {})).status).toBe(201);
  const profile = await before.send('PUT', '/harness/profiles/resume_edit', {
    expectedRevision: 0,
    profile: {
      name: 'Edit and reopen',
      policy: 'strict',
      allowedTools: ['read_file', 'edit', 'read_artifact'],
      resources: [],
      startupCommands: [],
    },
  });
  expect(profile.status).toBe(200);
  const start = await before.send('POST', '/runs', {
    schemaVersion: '0.1',
    commandId: 'edit_and_reopen',
    sessionId,
    mode: 'live',
    choice: { modelProfile: 'model-a' },
    editingMode: 'pi',
    harness: { profileId: 'resume_edit', revision: 1 },
    permissionMode: 'auto',
    brief: 'Edit the note.',
  });
  expect(start.status).toBe(201);
  await vi.waitFor(() => expect(before.attempts).toHaveLength(1));
  const attempt = before.attempts[0]!;
  const path = 'note.txt';
  const { host } = attempt;
  const read = await host.invokeTool({ name: 'read_file', args: { path, offset: 0, limit: 8 } });
  expect(read).toMatchObject({ ok: true, result: { text: 'original', complete: false } });
  const edit = await host.invokeTool({
    name: 'edit',
    args: { path, edits: [{ oldText: 'original', newText: 'revised' }] },
  });
  expect(edit).toMatchObject({ ok: true });
  const reopen = (agent: AgentHost, toolCallId: string) =>
    agent.invokeTool({ name: 'read_artifact', args: { toolCallId } });
  const page = await reopen(host, edit.toolCallId);
  expect(page).toMatchObject({
    ok: true,
    result: { text: expect.stringContaining('Successfully replaced') },
  });
  const context = { messages: [{ role: 'user', content: 'Edited the note.', timestamp: 1 }] };
  expect(
    await host.checkpointContext!({
      version: 1,
      piVersion: '1.3.0',
      runtime: 'pi-sdk',
      context,
      contextHash: hash(context),
    }),
  ).not.toBeNull();
  const after = await reboot(before);
  const id = attempt.input.runId;
  const [point] = (await after.send('GET', `/runs/${id}/runtime-checkpoints`)).body;
  expect(point).toMatchObject({ ready: true, blockers: [] });
  const resumed = await after.send('POST', `/runs/${id}/resume-runtime`, {
    commandId: 'resume_reopened',
    expectedSourceSeq: point.sourceSeq,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(resumed.body).toMatchObject({ receipt: { status: 'applied' } });
  await after.drain();
  expect(after.server.coordinator.admitting).toBe(true);
  await vi.waitFor(() => expect(after.attempts).toHaveLength(1));
  for (const id of [edit.toolCallId, page.toolCallId]) {
    const reopened = await reopen(after.attempts[0]!.host, id);
    expect(reopened).toMatchObject({
      ok: true,
      result: { text: page.ok && page.result.text },
    });
  }
}, 15000);

it('continues from the held private checkpoint and keeps the source and successor linked', async () => {
  const { before, sessionId, original, sourceId, point } = await source();
  const storedContext = before.store.getArtifactText(sourceId, point.contextRef);
  expect(storedContext).toBeTruthy();
  const deps = checkpointReferences(JSON.parse(storedContext!));
  expect(deps.length).toBeGreaterThan(0);
  const bodies = deps.map((ref) => before.store.getArtifactText(sourceId, ref));
  expect(bodies).not.toContain(null);
  expect(bodies.some((body) => body?.includes(privateText))).toBe(true);
  const frozen = before.store.getRun(sourceId)!.snapshot;
  const changed = await before.send('POST', `/sessions/${sessionId}/permission-mode`, {
    permissionMode: 'ask',
    expectedRevision: 0,
  });
  expect(changed.status).toBe(200);
  const after = await reboot(before);
  expect(after.records(sourceId, 'run.interrupted')).toHaveLength(1);
  expect(
    after.store.getArtifactText(sourceId, point.contextRef),
    'private hold before cleanup',
  ).toEqual(storedContext);
  expect(after.store.getArtifactText(sourceId, point.manifestRef)).toBeTruthy();
  expect(deps.map((ref) => after.store.getArtifactText(sourceId, ref))).toEqual(bodies);
  for (const path of [
    `/runs/${sourceId}/artifact-versions/${point.contextRef}`,
    `/runs/${sourceId}/export`,
  ])
    expect(JSON.stringify((await after.send('GET', path)).body)).not.toContain(privateText);
  await after.drain();
  expect(after.runs(sessionId)).toHaveLength(2);
  const [next] = after.attempts;
  expect(JSON.stringify(next?.input.resumeContext)).toContain(privateText);
  expect(after.store.getRun(next!.input.runId)?.snapshot).toMatchObject({
    permissionMode: frozen.permissionMode,
    permissionModeSource: frozen.permissionModeSource,
  });
  expect(
    next?.input.inputs.filter((i) => i.name !== 'continuation_note').map((i) => i.text),
  ).toEqual(original.input.inputs.map((i) => i.text));
  expect(next?.input.inputs.find((i) => i.name === 'continuation_note')?.text).toBe(continuePrompt);
  await decision(after, sourceId, {
    status: 'continued',
    trigger: 'server_restart',
    mode: 'checkpoint',
    successorRunId: next!.input.runId,
  });
  expect(after.records(next!.input.runId, 'run.started')).toMatchObject([
    {
      recoveryOf: {
        sourceRunId: sourceId,
        mode: 'checkpoint',
      },
    },
  ]);
  const privateArchive = await after.send('POST', `/runs/${next!.input.runId}/export`, {
    privateTranscript: true,
  });
  expect(privateArchive.status).toBe(200);
  expect(privateArchive.body).toMatchObject({
    visibility: 'private',
    snapshot: { recoveryOf: { sourceRunId: sourceId, mode: 'checkpoint' } },
  });
  const opened = openRunArchive(privateArchive.body);
  if (opened.visibility !== 'private') throw new Error('private archive required');
  const { projection: _projection, snapshot, ...serialized } = opened;
  expect(() =>
    openRunArchive({ ...serialized, snapshot: { ...snapshot, recoveryOf: undefined } }),
  ).toThrow(/snapshot/);
  expect((await after.send('GET', `/sessions/${sessionId}/attempt-groups`)).body).toMatchObject([
    {
      groupId: `restart_continuation:${sourceId}`,
      origin: 'restart_continuation',
      relation: 'sequence',
      members: [
        { index: 0, sessionId, runId: sourceId },
        { index: 1, sessionId, runId: next!.input.runId },
      ],
    },
  ]);
  const oldLogin = await fetch(after.server.url + `/api/v1/runs/${sourceId}/recovery`, {
    headers: { cookie: before.headers.cookie },
  });
  expect(oldLogin.status).toBe(401);
});

it.each(['provider_stream_cut', 'adapter_worker_lost', 'host_slot_lost'] as const)(
  'continues once after a confirmed %s and fences late observations from that attempt',
  async (kind) => {
    const { before, sessionId, original, sourceId, modelCallId } = await source();
    if (kind === 'provider_stream_cut') {
      const call = await original.host.prepareModelRequest();
      await original.host.modelRequestDispatched!(call.modelCallId);
      await original.host.observe({
        kind: 'model_completed',
        modelCallId: call.modelCallId,
        text: 'Incomplete response',
        failed: true,
        usage: { inputTokens: 5, outputTokens: 2 },
      });
    }
    const settlement = {
      outcome: 'failed',
      error: 'transport ended',
      terminationMode: 'normal',
      interruption: { kind },
    } as const;
    original.settle(settlement);
    await vi.waitFor(
      () => expect(before.records(sourceId, 'execution.settled')).toHaveLength(1),
      wait,
    );
    const recorded = () =>
      before.db
        .prepare('SELECT tier_b_bytes FROM run_observations WHERE run_id=?')
        .pluck()
        .get(sourceId);
    await vi.waitFor(() => expect(recorded()).toBe(0), wait);
    const evidence = await before.send('GET', `/runs/${sourceId}/evidence`);
    await before.drain();
    expect(tierBBytes(before, sourceId)).toBeGreaterThan(0);
    expect(recorded()).toBe(tierBBytes(before, sourceId));
    expect((await before.send('GET', `/runs/${sourceId}/evidence`)).body.levels).toEqual(
      evidence.body.levels,
    );
    expect(before.runs(sessionId), 'a new worker owns the interrupted request').toHaveLength(2);
    expect(before.attempts).toHaveLength(2);
    const next = before.attempts[1]!.input;
    const seq = before.store.getRun(next.runId)!.projection.lastSeq;
    const sourceUsage = before.store.getRun(sourceId)!.projection.usage;
    await original.host
      .observe({
        kind: 'model_completed',
        modelCallId,
        text: 'stale',
        usage: { inputTokens: 98, outputTokens: 99 },
      })
      .catch(() => {});
    expect(before.store.getRun(next.runId)!.projection.lastSeq).toBe(seq);
    expect(before.store.getRun(sourceId)!.projection.usage).toEqual(sourceUsage);
    await decision(before, sourceId, {
      trigger: kind,
      status: 'continued',
      successorRunId: next.runId,
    });
  },
);

it('leaves an older pending interruption without an eligibility decision available only for explicit resume', async () => {
  const { before, sessionId, sourceId } = await source();
  const first = await reboot(before);
  first.db
    .prepare(
      "UPDATE run_interruptions SET details_json=json_remove(details_json,'$.automaticReason') WHERE source_run_id=?",
    )
    .run(sourceId);
  const next = await reboot(first);
  await next.drain();
  expect(next.runs(sessionId)).toHaveLength(1);
  expect(next.attempts).toHaveLength(0);
  expect((await next.send('GET', `/runs/${sourceId}/recovery`)).body.recovery.status).toBe(
    'pending',
  );
  const explicit = await next.send('POST', `/runs/${sourceId}/resume-runtime`, {
    commandId: 'confirm_old_interruption',
    expectedSourceSeq: next.store.getRun(sourceId)!.projection.lastSeq,
  });
  expect(explicit.body.runId).toBeTruthy();
  await next.drain();
  expect(next.runs(sessionId)).toHaveLength(2);
  await decision(next, sourceId, { status: 'continued', successorRunId: explicit.body.runId });
});

it('leaves a recovery for the next boot when shutdown starts during the end capture', async () => {
  const { before, sessionId, sourceId, original } = await source();
  const capture = new Gate();
  const pending = vi
    .spyOn(WorkspaceService.prototype, 'captureRunEnd')
    .mockImplementationOnce(() => capture.wait().then(() => null));
  try {
    original.settle({
      outcome: 'failed',
      error: 'transport ended',
      terminationMode: 'normal',
      interruption: { kind: 'adapter_worker_lost' },
    });
    await vi.waitFor(() => expect(capture.waiting).toBe(1), wait);
    const closing = before.close();
    capture.open();
    await closing;
  } finally {
    capture.open();
    pending.mockRestore();
  }
  expect(before.jobs).toHaveLength(0);
  const next = await boot(before.machine);
  await next.drain();
  expect(next.attempts).toHaveLength(1);
  expect(next.runs(sessionId)).toHaveLength(2);
  await decision(next, sourceId, {
    trigger: 'adapter_worker_lost',
    status: 'continued',
    successorRunId: next.attempts[0]!.input.runId,
  });
});

it.each(['succeeds', 'fails'])(
  'blocks queued recovery during an update backup and resumes once after it %s',
  async (outcome) => {
    const { before, sessionId, sourceId } = await source();
    const current = await reboot(before);
    expect(current.jobs).toHaveLength(1);
    const gate = new Gate();
    const backup = current.db.backup;
    const held = vi
      .spyOn(Object.getPrototypeOf(current.db) as Db, 'backup')
      .mockImplementationOnce(async function (this: Db, path, options) {
        await gate.wait();
        if (outcome === 'fails') throw new Error('backup failed');
        return backup.call(this, path, options);
      });
    const closing = current.server.closeIfIdle(true);
    try {
      await vi.waitFor(() => expect(gate.waiting).toBe(1), wait);
      expect((await current.send('GET', '/health')).status).toBe(503);
      await current.drain();
      expect(current.runs(sessionId)).toHaveLength(1);
      expect(current.attempts).toHaveLength(0);
      expect(current.records(sourceId, 'run.recovery_decided')).toEqual([]);
    } finally {
      gate.open();
      held.mockRestore();
      if (outcome === 'fails') await expect(closing).rejects.toThrow('backup failed');
      else expect(await closing).toBe(true);
    }
    const active = outcome === 'fails' ? current : await boot(current.machine);
    await active.drain();
    expect(active.attempts).toHaveLength(1);
    expect(active.runs(sessionId)).toHaveLength(2);
    await decision(active, sourceId, { status: 'continued' });
  },
);

it('two boots before dispatch consume the same reservation just once', async () => {
  const { before, sessionId, sourceId } = await source();
  const first = await reboot(before);
  const firstView = await first.send('GET', `/runs/${sourceId}/recovery`);
  const second = await reboot(first);
  expect(first.jobs).toHaveLength(1);
  await first.jobs[0]!.run();
  const secondView = await second.send('GET', `/runs/${sourceId}/recovery`);
  const deliveries = [...second.jobs];
  await second.drain();
  expect(second.runs(sessionId), 'same source once across both boots').toHaveLength(2);
  expect(firstView.body.recovery).toMatchObject({
    status: 'pending',
    sourceRunId: sourceId,
  });
  expect(secondView.body).toEqual(firstView.body);
  expect(second.attempts).toHaveLength(1);
  for (const job of deliveries) await job.run();
  expect(second.runs(sessionId)).toHaveLength(2);
  await decision(second, sourceId, {
    status: 'continued',
    successorRunId: second.attempts[0]?.input.runId,
  });
});

it.each([300_000, 300_001])(
  'counts the three linked successors within the five-minute window (oldest age %i ms)',
  async (age) => {
    const initial = await source();
    let current = initial.before;
    let sourceId = initial.sourceId;
    for (let n = 1; n <= 3; n++) {
      current = await reboot(current);
      await current.drain();
      expect(current.attempts, `recovery ${n} of three`).toHaveLength(1);
      const attempt = current.attempts[0]!;
      await decision(current, sourceId, {
        status: 'continued',
        successorRunId: attempt.input.runId,
      });
      sourceId = attempt.input.runId;
      await checkpoint(attempt);
    }
    current.machine.clock.advance(age - 3000);
    current = await reboot(current);
    if (age === 300_000) {
      await refused(current, initial.sessionId, sourceId, 'recovery_limit');
      expect(current.runs(initial.sessionId)).toHaveLength(4);
    } else {
      await current.drain();
      expect(current.runs(initial.sessionId)).toHaveLength(5);
      await decision(current, sourceId, { status: 'continued' });
    }
  },
);

async function repository(s: Host) {
  const root = join(s.machine.root, 'original');
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@invalid',
      ...args,
    ]);
  git('init', '-q');
  writeFileSync(join(root, 'note.txt'), 'original\n');
  git('add', 'note.txt');
  git('commit', '-qm', 'initial');
  expect((await s.send('PUT', '/projects/default/workspace', { path: root })).status).toBe(201);
  return root;
}

it.each(['approval', 'answer', 'secret'] as const)(
  'preserves the %s wait without answering it or starting a successor',
  async (kind) => {
    const before = await boot(workspace());
    const id = await before.session();
    let sourceId: string;
    let eventType = 'approval.requested';
    if (kind === 'secret' || kind === 'approval') {
      await repository(before);
      expect((await before.send('POST', `/sessions/${id}/worktree`, {})).status).toBe(201);
      const profile = await before.send('PUT', '/harness/profiles/recovery_commands', {
        expectedRevision: 0,
        profile: {
          name: 'Command',
          policy: 'trusted-native',
          allowedTools: ['run_command'],
          resources: [],
          startupCommands: [],
        },
      });
      expect(profile.status).toBe(200);
      const started = await before.send('POST', '/runs', {
        schemaVersion: '0.1',
        commandId: 'start_secret',
        sessionId: id,
        brief: 'Check the service.',
        mode: 'live',
        choice: { modelProfile: 'model-a' },
        permissionMode: kind === 'approval' ? 'ask' : 'auto',
        harness: { profileId: 'recovery_commands', revision: 1 },
      });
      expect(started.body.runId).toBeTruthy();
      sourceId = started.body.runId;
      await vi.waitFor(() => expect(before.attempts).toHaveLength(1), wait);
      void before.attempts[0]!.host.invokeTool({
        name: 'run_command',
        args: {
          command: 'true',
          ...(kind === 'secret'
            ? { requiredSecretEnvVars: ['SERVICE_TOKEN'], reason: 'Check the service.' }
            : {}),
        },
      }).catch(() => {});
      await vi.waitFor(() => {
        const approvals = before.records(sourceId, eventType);
        expect(approvals).toHaveLength(1);
        if (kind === 'secret')
          expect(approvals).toMatchObject([{ secretRequest: { runId: sourceId } }]);
        else expect(approvals).toMatchObject([{ kind: 'user_action' }]);
      }, wait);
    } else {
      const attempt = await before.start(id);
      sourceId = attempt.input.runId;
      eventType = 'user_input.requested';
      void attempt.host
        .invokeTool({
          name: 'ask_user',
          args: {
            key: 'audience',
            questions: [{ id: 'who', kind: 'text', prompt: 'Audience?' }],
          },
        })
        .catch(() => {});
      await vi.waitFor(() => expect(before.records(sourceId, eventType)).toHaveLength(1), wait);
    }
    const after = await reboot(before);
    await refused(after, id, sourceId, 'waiting_for_person');
    expect(after.runs(id)).toHaveLength(1);
    expect(after.records(sourceId, 'user_input.answered')).toEqual([]);
    expect(after.records(sourceId, 'secret.injected')).toEqual([]);
    expect(after.records(sourceId, 'approval.resolved')).not.toContainEqual(
      expect.objectContaining({ decision: 'approved' }),
    );
  },
);

it('keeps the question an interrupted run left open readable (interrupted-work.md 기다리던 질문)', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const attempt = await before.start(id);
  const runId = attempt.input.runId;
  void attempt.host
    .invokeTool({
      name: 'ask_user',
      args: { key: 'audience', questions: [{ id: 'who', kind: 'text', prompt: 'Audience?' }] },
    })
    .catch(() => {});
  await vi.waitFor(
    () => expect(before.records(runId, 'user_input.requested')).toHaveLength(1),
    wait,
  );
  const after = await reboot(before);
  await refused(after, id, runId, 'waiting_for_person');
  const [asked] = after.records(runId, 'user_input.requested') as { bodyRef: string }[];
  const read = await after.send('GET', `/runs/${runId}/artifact-versions/${asked!.bodyRef}`);
  expect(read.status).toBe(200);
  expect(read.body.text).toContain('Audience?');
});

it('wakes the parent with confirmed stopped children without dispatching them again', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const parent = await before.start(id, true);
  const { point } = await checkpoint(parent);
  const spawned = await parent.host.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Gather evidence.' }] },
  });
  if (!spawned.ok) throw new Error(spawned.error.message);
  void parent.host
    .invokeTool({ name: 'await_tasks', args: { taskIds: spawned.result.taskIds } })
    .catch(() => {});
  await vi.waitFor(
    () =>
      expect(
        before.store.getRun(parent.input.runId)?.projection.executions[parent.input.executionId]
          ?.status,
      ).toBe('waiting_children'),
    wait,
  );
  const child = before.attempts.find((a) => a.input.assignment.kind === 'delegated')!.input;
  const after = await reboot(before);
  const [entry] = (await after.send('GET', `/runs/${parent.input.runId}/runtime-checkpoints`)).body;
  expect(entry).toMatchObject({ ready: false, blockers: ['unsupported_state'] });
  const denied = await after.send('POST', `/runs/${parent.input.runId}/resume-runtime`, {
    commandId: 'resume_before_child',
    expectedSourceSeq: entry.sourceSeq,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(denied.body.receipt.error?.code).toBe('CAPABILITY_DENIED');
  const explicit = await after.send('POST', `/runs/${parent.input.runId}/resume-runtime`, {
    commandId: 'resume_parent',
    expectedSourceSeq: after.store.getRun(parent.input.runId)!.projection.lastSeq,
  });
  expect(explicit.body.runId).toBeTruthy();
  await after.drain();
  expect(
    after.attempts.map((a) => a.input.assignment.kind),
    'only the parent may continue',
  ).toEqual(['main']);
  const continued = after.attempts[0]!.input;
  const note = continued.inputs.find((i) => i.name === 'background_stopped');
  expect(note?.text).toContain(child.taskId);
  expect(note?.text).toContain(child.executionId);
  expect(JSON.parse(note!.text)).toMatchObject({
    children: [
      { taskId: child.taskId, executionId: child.executionId, attemptNo: child.attemptNo },
    ],
  });
  expect(after.records(continued.runId, 'cancel.confirmed')).toEqual([]);
  await decision(after, parent.input.runId, {
    status: 'continued',
    mode: 'fresh',
    successorRunId: continued.runId,
  });
});

it('does not revive a settled conversation when startup appends its interruption', async () => {
  const { before, sessionId, sourceId } = await source();
  const session = await before.send('GET', `/sessions/${sessionId}`);
  const changed = await before.send('PATCH', `/sessions/${sessionId}/triage`, {
    expectedRevision: session.body.revision,
    settled: true,
  });
  expect(changed.status).toBe(200);
  const after = await reboot(before);
  await refused(after, sessionId, sourceId, 'conversation_settled');
  expect((await after.send('GET', `/sessions/${sessionId}`)).body.triage.settled).toBe(true);
});

it('keeps an archive already stored in the crash image and records no successor', async () => {
  const { before, sessionId, sourceId } = await source();
  const archivedAt = before.machine.clock.nowIso();
  const after = await reboot(before, (image) => {
    const fixture = openDatabase(image);
    try {
      expect(
        fixture
          .prepare(
            'UPDATE work_sessions SET archived_at=?, updated_at=?, revision=revision+1 WHERE id=? AND archived_at IS NULL',
          )
          .run(archivedAt, archivedAt, sessionId),
      ).toMatchObject({ changes: 1 });
    } finally {
      fixture.close();
    }
  });
  expect(after.records(sourceId, 'run.interrupted')).toHaveLength(1);
  await refused(after, sessionId, sourceId, 'conversation_archived');
  expect(after.runs(sessionId).map((run) => run.runId)).toEqual([sourceId]);
  expect((await after.send('GET', `/sessions/${sessionId}`)).body.archivedAt).toBe(archivedAt);
});

it('refuses to archive active work and does not revive a conversation archived before its pending recovery starts', async () => {
  const { before, sessionId, sourceId } = await source();
  const path = `/sessions/${sessionId}`;
  const session = (await before.send('GET', path)).body;
  const denied = await before.send('PATCH', path, {
    expectedRevision: session.revision,
    archived: true,
  });
  expect(denied).toMatchObject({
    status: 409,
    body: { error: { code: 'RUN_ALREADY_ACTIVE' } },
  });
  expect((await before.send('GET', path)).body).toMatchObject({
    revision: session.revision,
    archivedAt: null,
  });
  expect(before.store.getRun(sourceId)?.projection.status).toBe('running');
  expect(before.records(sourceId, 'run.interrupted')).toHaveLength(0);

  const after = await reboot(before);
  expect(after.store.getRun(sourceId)?.projection.status).toBe('interrupted');
  expect(after.jobs.map((job) => job.sourceRunId)).toEqual([sourceId]);
  const current = (await after.send('GET', path)).body;
  const archived = await after.send('PATCH', path, {
    expectedRevision: current.revision,
    archived: true,
  });
  expect(archived).toMatchObject({
    status: 200,
    body: { session: { sessionId, archivedAt: expect.any(String) } },
  });

  await refused(after, sessionId, sourceId, 'conversation_archived');
  expect(after.runs(sessionId).map((run) => run.runId)).toEqual([sourceId]);
  expect((await after.send('GET', path)).body.archivedAt).toBe(archived.body.session.archivedAt);
});

it('persists the workspace opt-out across a boot and does not start old work when re-enabled', async () => {
  const { before, sessionId, sourceId } = await source();
  const initial = await before.send('GET', '/settings/recovery');
  expect(initial.body).toMatchObject({
    autoResumeInterruptedRuns: true,
    revision: expect.any(Number),
  });
  const off = await before.send('PUT', '/settings/recovery', {
    expectedRevision: initial.body.revision,
    autoResumeInterruptedRuns: false,
  });
  expect(off.status).toBe(200);
  const after = await reboot(before);
  await refused(after, sessionId, sourceId, 'disabled');
  expect((await after.send('GET', '/settings/recovery')).body).toEqual(off.body);
  const on = await after.send('PUT', '/settings/recovery', {
    expectedRevision: off.body.revision,
    autoResumeInterruptedRuns: true,
  });
  expect(on.status).toBe(200);
  await after.drain();
  expect(after.runs(sessionId)).toHaveLength(1);
});

it('starts fresh after a direct-folder edit, with current permissions, a new restore point and the original request', async () => {
  const before = await boot(workspace());
  const root = await repository(before);
  const id = await before.session();
  const original = await before.start(id, true);
  const permit = await original.host.prepareModelRequest();
  await original.host.modelRequestDispatched!(permit.modelCallId);
  const changed = await before.send('POST', `/sessions/${id}/permission-mode`, {
    permissionMode: 'ask',
    expectedRevision: 0,
  });
  expect(changed.status).toBe(200);
  const after = await reboot(before);
  writeFileSync(join(root, 'note.txt'), 'edited after restart\n');
  await after.drain();
  await vi.waitFor(
    () => expect(after.attempts, 'one fresh continuation for the request').toHaveLength(1),
    wait,
  );
  const next = after.attempts[0]!.input;
  expect(next.resumeContext).toBeUndefined();
  expect(after.store.getRun(next.runId)?.snapshot.permissionMode).toBe('ask');
  expect(next.inputs.map((input) => input.text)).toContain('Gather the relevant evidence.');
  expect(next.inputs.find((input) => input.name === 'continuation_note')?.text).toBe(
    continuePrompt,
  );
  const points = (await after.send('GET', `/sessions/${id}/checkpoints`)).body.checkpoints;
  expect(points).toContainEqual(
    expect.objectContaining({
      kind: 'before_run',
      target: 'original',
      runId: next.runId,
      state: 'ready',
    }),
  );
  expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('edited after restart\n');
  expect(after.records(next.runId, 'tool.started')).toEqual([]);
  await decision(after, original.input.runId, {
    status: 'continued',
    mode: 'fresh',
    successorRunId: next.runId,
  });
});

it('does not interpret a diagnostic string as a recoverable transport loss', async () => {
  const { before, original, sourceId, sessionId } = await source();
  original.settle({ outcome: 'failed', terminationMode: 'normal', error: 'provider_stream_cut' });
  await vi.waitFor(
    () => expect(before.store.getRun(sourceId)?.projection.status).toBe('failed'),
    wait,
  );
  await before.drain();
  expect(before.runs(sessionId)).toHaveLength(1);
  expect(before.records(sourceId, 'run.recovery_decided')).toEqual([]);
  const view = await before.send('GET', `/runs/${sourceId}/recovery`);
  expect(view.body).toEqual({ recovery: null });
});

async function sessionRequest(before: Host) {
  const sessionId = await before.session();
  const started = await before.send('POST', '/runs', {
    schemaVersion: '0.1',
    commandId: 'observe_session',
    sessionId,
    brief: 'The original request.',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
  });
  expect(started.status).toBe(201);
  const runId: string = started.body.runId;
  return vi.waitFor(() => {
    const attempt = before.attempts.find((a) => a.input.runId === runId);
    expect(attempt).toBeDefined();
    return attempt!;
  }, wait);
}

async function investigating(before: Host) {
  const parent = await sessionRequest(before);
  const spawned = await parent.host.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Gather evidence.' }] },
  });
  if (!spawned.ok) throw new Error(spawned.error.message);
  return parent;
}

it('continues an ordinary single-agent conversation from its managed checkpoint', async () => {
  const before = await boot(workspace());
  const original = await sessionRequest(before);
  await checkpoint(original);
  const after = await reboot(before);
  await after.drain();
  const recovered = await decision(after, original.input.runId, {
    status: 'continued',
    mode: 'checkpoint',
  });
  const next = after.attempts.find((a) => a.input.runId === recovered.successorRunId);
  expect(JSON.stringify(next?.input.resumeContext)).toContain(privateText);
});

it('keeps observed context for an investigation while restarting from the original request', async () => {
  const before = await boot(workspace());
  const { host, input } = await investigating(before);
  const runId = input.runId;
  const route = `/runs/${runId}/runtime-checkpoints`;
  const requests: {
    id: string;
    messages: { role: string; content: string; timestamp: number }[];
  }[] = [];
  for (const [index, content] of [privateText, 'Second assembled context.'].entries()) {
    const messages = [{ role: 'user', content, timestamp: index + 1 }];
    const context = { messages };
    await host.checkpointContext!({
      version: 1,
      piVersion: '1.3.0',
      runtime: input.harness ? 'pi-sdk' : 'pi-core',
      context,
      contextHash: hash(context),
    });
    const permit = await host.prepareModelRequest();
    await host.modelRequestDispatched!(permit.modelCallId);
    if (index === 0)
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'Fixture reply',
        usage: { inputTokens: 7, outputTokens: 4 },
      });
    requests.push({ id: permit.modelCallId, messages });
  }
  const read = async (server: Host) => {
    for (const { id, messages } of requests)
      expect(await server.send('GET', `${route}/${id}/context`)).toMatchObject({
        status: 200,
        body: { executionId: input.executionId, bodyAvailable: true, context: { messages } },
      });
  };
  await read(before);
  const after = await reboot(before);
  expect(await after.send('GET', route)).toEqual({ status: 200, body: [] });
  expect(
    await after.send('POST', `/runs/${runId}/resume-runtime`, {
      commandId: 'resume_observation',
      expectedSourceSeq: after.store.getRun(runId)!.projection.lastSeq,
      checkpointId: requests[0]!.id,
      manifestHash: '0'.repeat(64),
    }),
  ).toMatchObject({ body: { receipt: { error: { code: 'CAPABILITY_DENIED' } } } });
  const restarted = await after.send('POST', `/runs/${runId}/resume-runtime`, {
    commandId: 'restart_investigation',
    expectedSourceSeq: after.store.getRun(runId)!.projection.lastSeq,
  });
  expect(restarted.body.runId).toBeTruthy();
  await after.drain();
  const recovered = await decision(after, runId, { status: 'continued', mode: 'fresh' });
  expect(
    after.attempts.find((a) => a.input.runId === recovered.successorRunId)?.input.resumeContext,
  ).toBeUndefined();
  expect(await after.send('GET', `/runs/${runId}/evidence`)).toMatchObject({
    status: 200,
    body: { levels: { context: { level: 'observed' } } },
  });
  await read(after);
  const exported = await after.send('POST', `/runs/${runId}/export`, { privateTranscript: true });
  expect(exported.status).toBe(200);
  expect(JSON.stringify(exported.body)).not.toContain(privateText);
});

it('accounts for queued assembled context when the run settles before the writer drains', async () => {
  const releaseWriter = new Gate();
  const drain = EvidenceRecorder.prototype.drain;
  const pause = vi.spyOn(EvidenceRecorder.prototype, 'drain').mockImplementation(async function (
    this: EvidenceRecorder,
  ) {
    await releaseWriter.wait();
    await drain.call(this);
  });
  try {
    const server = await boot(workspace(false, 0));
    const { host, input, settle } = await investigating(server);
    const context = { messages: [{ role: 'user', content: privateText, timestamp: 1 }] };
    await host.checkpointContext!({
      version: 1,
      piVersion: '1.3.0',
      runtime: input.harness ? 'pi-sdk' : 'pi-core',
      context,
      contextHash: hash(context),
    });
    const { modelCallId } = await host.prepareModelRequest();
    settle({ outcome: 'failed', terminationMode: 'normal', error: 'synthetic stop' });
    await vi.waitFor(
      () => expect(server.store.getRun(input.runId)?.projection.status).toBe('failed'),
      wait,
    );
    releaseWriter.open();
    await vi.waitFor(async () => {
      expect(await server.send('GET', `/runs/${input.runId}/evidence`)).toMatchObject({
        status: 200,
        body: {
          levels: { context: { level: 'unavailable', reason: 'budget' } },
          retention: { tierB: 'released' },
        },
      });
    }, wait);
    expect(
      await server.send('GET', `/runs/${input.runId}/runtime-checkpoints/${modelCallId}/context`),
    ).toMatchObject({
      status: 200,
      body: { checkpointId: modelCallId, bodyAvailable: false },
    });
  } finally {
    releaseWriter.open();
    pause.mockRestore();
  }
});

it("opens a failed run's kept checkpoint read-only and never offers it as a resume point", async () => {
  const kept = workspace(false);
  const { before, original, sourceId, point } = await source(kept);
  original.settle({ outcome: 'failed', terminationMode: 'normal', error: 'fixture failure' });
  await vi.waitFor(
    () => expect(before.store.getRun(sourceId)?.projection.status).toBe('failed'),
    wait,
  );
  const list = await before.send('GET', `/runs/${sourceId}/runtime-checkpoints`);
  expect(list).toEqual({ status: 200, body: [] });
  const opened = await before.send(
    'GET',
    `/runs/${sourceId}/runtime-checkpoints/${point.checkpointId}/context`,
  );
  expect(opened.status).toBe(200);
  expect(opened.body).toMatchObject({
    checkpointId: point.checkpointId,
    executionId: original.input.executionId,
    bodyAvailable: true,
    context: { messages: [{ role: 'user', content: privateText }] },
  });
  const resumed = await before.send('POST', `/runs/${sourceId}/resume-runtime`, {
    commandId: 'resume_kept',
    expectedSourceSeq: before.store.getRun(sourceId)!.projection.lastSeq,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(resumed.body.receipt.error.code).toBe('CAPABILITY_DENIED');
  expect(before.runs(original.input.sessionId!)).toHaveLength(1);
  const missing = await before.send('GET', `/runs/${sourceId}/runtime-checkpoints/none/context`);
  expect(missing.status).toBe(404);
});

it('reads a released checkpoint context as unavailable', async () => {
  const { before, original, sourceId, point } = await source(workspace(false, 0));
  original.settle({ outcome: 'failed', terminationMode: 'normal', error: 'fixture failure' });
  await vi.waitFor(
    () => expect(before.store.getRun(sourceId)?.projection.status).toBe('failed'),
    wait,
  );
  const opened = await before.send(
    'GET',
    `/runs/${sourceId}/runtime-checkpoints/${point.checkpointId}/context`,
  );
  expect(opened).toEqual({
    status: 200,
    body: {
      checkpointId: point.checkpointId,
      executionId: original.input.executionId,
      attemptNo: original.input.attemptNo,
      contextBytes: point.contextBytes,
      bodyAvailable: false,
    },
  });
});

it.each([
  ['direct', 'automatic'],
  ['worktree', 'automatic'],
  ['worktree', 'manual'],
  ['worktree', 'unrelated terminal'],
] as const)('recovers the in-flight %s command with %s admission', async (mode, origin) => {
  const before = await boot(workspace(origin === 'unrelated terminal'));
  let root = await repository(before);
  const id = await before.session();
  if (mode === 'worktree') {
    expect((await before.send('POST', `/sessions/${id}/worktree`, {})).status).toBe(201);
    root = before.db
      .prepare<[string], { worktree_path: string }>(
        'SELECT worktree_path FROM session_worktrees WHERE session_id=?',
      )
      .get(id)!.worktree_path;
  }
  const harness = await before.send('PUT', '/harness/profiles/cut_commands', {
    expectedRevision: 0,
    profile: {
      name: 'Cut command',
      policy: 'trusted-native',
      allowedTools: ['run_command'],
      resources: [],
      startupCommands: [],
    },
  });
  expect(harness.status).toBe(200);
  const started = await before.send('POST', '/runs', {
    schemaVersion: '0.1',
    commandId: 'command_at_cut',
    sessionId: id,
    brief: 'Record the result.',
    harness: { profileId: 'cut_commands', revision: 1 },
    mode: 'live',
    choice: { modelProfile: 'model-a' },
    permissionMode: 'auto',
  });
  expect(started.body.runId).toBeTruthy();
  await vi.waitFor(() => expect(before.attempts).toHaveLength(1), wait);
  const sourceId = started.body.runId;
  const call = before.attempts[0]!.host.invokeTool({
    name: 'run_command',
    args: {
      command:
        "node -e \"const fs=require('node:fs'); fs.appendFileSync('result.txt','1'); const timer=setInterval(()=>{if(fs.existsSync('release'))clearInterval(timer)},25);setTimeout(()=>clearInterval(timer),10000).unref()\"",
    },
  });
  await Promise.race([
    vi.waitFor(() => expect(readFileSync(join(root, 'result.txt'), 'utf8')).toBe('1'), wait),
    call.then((result) => {
      throw new Error(`command settled before the cut: ${JSON.stringify(result)}`);
    }),
  ]);
  const after = await reboot(before, async () => {
    writeFileSync(join(root, 'release'), '');
    expect((await call).ok).toBe(true);
  });
  const inbox = async () =>
    (await after.send('GET', '/projects/default/inbox')).body as {
      kind: string;
      sessionId: string;
    }[];
  expect(
    (await inbox()).filter(
      (item) =>
        item.sessionId === id &&
        (item.kind === 'uncertain_write' || item.kind === 'uncertain_terminal'),
    ),
  ).toEqual([]);
  const previousCommand = () =>
    after.db
      .prepare<[string], { state: string }>('SELECT state FROM command_operations WHERE run_id=?')
      .all(sourceId);
  expect(previousCommand()).toEqual([{ state: 'uncertain' }]);
  const reserved = () =>
    after.db
      .prepare<[string], { owner_id: string; state: string }>(
        'SELECT owner_id,state FROM workspace_access WHERE session_id=? AND writer=1 ORDER BY owner_id',
      )
      .all(id);
  if (mode === 'worktree')
    expect(reserved()).toContainEqual({ owner_id: sourceId, state: 'uncertain' });
  if (origin === 'unrelated terminal') {
    const doc = (await after.send('GET', `/sessions/${id}/worktree/document?path=note.txt`)).body;
    const target = after.db
      .prepare<[string], { binding_id: string; copy_generation: number }>(
        'SELECT binding_id,copy_generation FROM session_worktrees WHERE session_id=?',
      )
      .get(id)!;
    const terminalTarget = {
      projectId: 'default',
      hostId: doc.target?.hostId ?? 'local',
      sessionId: id,
      bindingId: target.binding_id,
      copyGeneration: target.copy_generation,
    };
    after.db
      .prepare(`INSERT INTO workbench_operations (operation_id,request_hash,target_json,kind,state,result_json,created_at,updated_at)
      VALUES ('other_terminal','hash',?,'terminal','uncertain',?,'now','now')`)
      .run(
        JSON.stringify(terminalTarget),
        JSON.stringify({
          kind: 'terminal',
          terminal: {
            terminalId: 'other_terminal',
            target: terminalTarget,
            generation: 'terminal_1',
            state: 'uncertain',
          },
        }),
      );
    after.db
      .prepare(
        `INSERT INTO workspace_access(owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state) VALUES('user','other_terminal',?,?,?,1,'uncertain')`,
      )
      .run(id, root, target.copy_generation);
    expect((await inbox()).filter((item) => item.sessionId === id)).toEqual([]);
  }
  if (origin === 'automatic') {
    await after.drain();
    expect(after.runs(id)).toHaveLength(1);
    expect(previousCommand()).toEqual([{ state: 'uncertain' }]);
    expect(readFileSync(join(root, 'result.txt'), 'utf8')).toBe('1');
    await decision(after, sourceId, { status: 'refused', reason: 'unsupported_interruption' });
    return;
  }
  let manual: { commandId: string; expectedSourceSeq: number } | undefined;
  if (origin === 'manual' || origin === 'unrelated terminal') {
    manual = {
      commandId: 'resume_here',
      expectedSourceSeq: after.store.getRun(sourceId)!.projection.lastSeq,
    };
    const reply = await after.send('POST', `/runs/${sourceId}/resume-runtime`, manual);
    expect(reply.body.runId, JSON.stringify(reply.body.receipt?.error)).toBeTruthy();
  }
  const deliveries = [...after.jobs];
  await after.drain();
  await vi.waitFor(() => expect(after.attempts).toHaveLength(1), wait);
  expect(after.attempts[0]?.input.inputs.find((i) => i.name === 'continuation_note')?.text).toBe(
    continuePrompt,
  );
  const successor = after.attempts[0]!;
  if (mode === 'worktree') {
    expect(reserved()).toContainEqual({ owner_id: successor.input.runId, state: 'active' });
    expect(reserved().some((row) => row.owner_id === sourceId)).toBe(false);
    const written = await successor.host.invokeTool({
      name: 'run_command',
      args: { command: `node -e "require('node:fs').writeFileSync('successor.txt','continued')"` },
    });
    expect(written.ok).toBe(true);
    expect(readFileSync(join(root, 'successor.txt'), 'utf8')).toBe('continued');
    expect(
      after.db
        .prepare('SELECT owner_unconfirmed FROM result_run_targets WHERE run_id=?')
        .pluck()
        .get(successor.input.runId),
    ).toBe(origin === 'unrelated terminal' ? 1 : 0);
    expect(
      (await inbox()).filter(
        (item) =>
          item.sessionId === id &&
          (item.kind === 'uncertain_write' || item.kind === 'uncertain_terminal'),
      ),
    ).toEqual([]);
  }
  if (manual) {
    const replay = await after.send('POST', `/runs/${sourceId}/resume-runtime`, manual);
    expect(replay.body.runId).toBe(successor.input.runId);
  }
  for (const job of deliveries) await job.run();
  expect(after.runs(id)).toHaveLength(2);
  expect(previousCommand()).toEqual([{ state: 'uncertain' }]);
  expect(readFileSync(join(root, 'result.txt'), 'utf8')).toBe('1');
  await decision(after, sourceId, {
    status: 'continued',
    successorRunId: after.attempts[0]!.input.runId,
  });
});

it('gives a newer conversation request precedence over the interrupted one', async () => {
  const { before, sessionId, sourceId } = await source();
  const after = await reboot(before);
  const newer = await after.send('POST', '/runs', {
    schemaVersion: '0.1',
    commandId: 'new_request',
    sessionId,
    brief: 'A newer request',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
  });
  expect(newer.body.runId).toBeTruthy();
  await after.drain();
  expect(after.runs(sessionId)).toHaveLength(2);
  await decision(after, sourceId, { status: 'refused', reason: 'superseded' });
});

it('honors an explicit stop committed before the worker stopped', async () => {
  const { before, sessionId, sourceId } = await source();
  const receipt = before.server.coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'stop',
    runId: sourceId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'Stop here' },
  });
  expect(receipt.status).toBe('accepted');
  const after = await reboot(before);
  await refused(after, sessionId, sourceId, 'stop_requested');
});

it.each(['missing directory', 'project unlinked'] as const)(
  'reports a missing direct folder without choosing a different target (%s)',
  async (change) => {
    const before = await boot(workspace());
    const root = await repository(before);
    const id = await before.session();
    const source = await before.start(id);
    const after = await reboot(before);
    if (change === 'project unlinked')
      expect((await after.send('DELETE', '/projects/default/workspace', {})).status).toBe(204);
    else rmSync(root, { recursive: true });
    await refused(after, id, source.input.runId, 'target_gone');
  },
);

it('replays a manual recovery with the internal continuation ID and still admits unrelated work', async () => {
  const before = await boot(workspace());
  const sessionId = await before.session();
  const { host, input } = await before.start(sessionId);
  await host.modelRequestDispatched!((await host.prepareModelRequest()).modelCallId);
  const after = await reboot(before);
  const route = `/runs/${input.runId}/resume-runtime`;
  const body = {
    commandId: `restart_continuation_${hash(input.runId).slice(0, 32)}`,
    expectedSourceSeq: after.store.getRun(input.runId)!.projection.lastSeq,
  };
  const manual = await after.send('POST', route, body);
  expect(manual.status).toBe(201);
  await after.drain();
  expect(await after.send('POST', route, body)).toEqual({ status: 200, body: manual.body });
  expect(after.runs(sessionId)).toHaveLength(2);
  expect(after.server.coordinator.admitting).toBe(true);
  await after.start(await after.session());
});

it('joins a pending automatic recovery when manual resume supplies the saved checkpoint', async () => {
  const { before, sessionId, sourceId, point, original } = await source();
  const open = await original.host.prepareModelRequest();
  await original.host.modelRequestDispatched!(open.modelCallId);
  const after = await reboot(before);
  const list = await after.send('GET', `/runs/${sourceId}/runtime-checkpoints`);
  expect(list.body).toContainEqual(
    expect.objectContaining({ checkpointId: point.checkpointId, ready: true, blockers: [] }),
  );
  const sourceSeq = after.store.getRun(sourceId)!.projection.lastSeq;
  const body = {
    commandId: 'checkpoint_tab',
    expectedSourceSeq: sourceSeq,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  };
  const route = `/runs/${sourceId}/resume-runtime`;
  const [manual] = await Promise.all([after.send('POST', route, body), after.drain()]);
  expect(manual.body.runId).toBeTruthy();
  const other = await after.send('POST', route, { ...body, commandId: 'second_tab' });
  expect(other.body).toEqual(manual.body);
  const conflict = await after.send('POST', route, { ...body, manifestHash: '0'.repeat(64) });
  expect(conflict.body.receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(after.runs(sessionId)).toHaveLength(2);
  await decision(after, sourceId, {
    status: 'continued',
    successorRunId: manual.body.runId,
    mode: 'checkpoint',
  });
});

it('wakes a living parent once when its awaited worker disappears without restarting other work', async () => {
  const s = await boot(workspace());
  const id = await s.session();
  const parent = await s.start(id, true);
  const children = await parent.host.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Report findings.' }] },
  });
  if (!children.ok) throw new Error(children.error.message);
  const tool = { name: 'await_tasks', args: { taskIds: children.result.taskIds } };
  const waiting = parent.host.invokeTool(tool);
  await vi.waitFor(
    () =>
      expect(
        s.store.getRun(parent.input.runId)?.projection.executions[parent.input.executionId]?.status,
      ).toBe('waiting_children'),
    wait,
  );
  const child = s.attempts.find((a) => a.input.assignment.kind === 'delegated')!;
  child.settle({
    outcome: 'failed',
    terminationMode: 'normal',
    interruption: { kind: 'adapter_worker_lost' },
  });
  const result = await waiting;
  expect(result).toMatchObject({
    ok: true,
    result: {
      background_stopped: {
        children: [
          {
            executionId: child.input.executionId,
            taskId: child.input.taskId,
            attemptNo: child.input.attemptNo,
          },
        ],
      },
    },
  });
  const repeated = await parent.host.invokeTool(tool);
  expect(repeated.ok && repeated.result.background_stopped).toBeUndefined();
  await s.drain();
  expect(s.runs(id)).toHaveLength(1);
});

it('dispatches a default-on recovery at startup without a client request', async () => {
  const { before, sourceId, sessionId } = await source();
  before.machine.holdRecovery = false;
  const next = await reboot(before);
  await vi.waitFor(() => expect(next.attempts).toHaveLength(1), wait);
  expect(next.runs(sessionId)).toHaveLength(2);
  await decision(next, sourceId, {
    status: 'continued',
    successorRunId: next.attempts[0]!.input.runId,
  });
});

// desktop-contract.md: the desktop quits with runs going and asks nothing; they go on next time.
it('continues a run the server was closed under, as the desktop closes it to quit', async () => {
  const { before, sourceId, sessionId } = await source();
  before.machine.holdRecovery = false;
  await before.close();
  before.machine.clock.advance(1000);
  const next = await boot(before.machine);
  await vi.waitFor(() => expect(next.attempts).toHaveLength(1), wait);
  expect(next.runs(sessionId)).toHaveLength(2);
  await decision(next, sourceId, {
    status: 'continued',
    trigger: 'server_restart',
    successorRunId: next.attempts[0]!.input.runId,
  });
});

it('keeps a newer, never-started request with the conversation queue', async () => {
  const { before, sourceId, sessionId } = await source();
  before.machine.clock.advance(1);
  const session = (await before.send('GET', `/sessions/${sessionId}`)).body;
  expect(
    (
      await before.send('PATCH', `/sessions/${sessionId}`, {
        autoStart: false,
        expectedRevision: session.revision,
      })
    ).status,
  ).toBe(200);
  const saved = await before.send('POST', `/sessions/${sessionId}/entries`, {
    intent: 'queue',
    state: 'queued',
    text: 'Next request',
  });
  expect(saved.status).toBe(201);
  const after = await reboot(before);
  await refused(after, sessionId, sourceId, 'superseded');
  expect((await after.send('GET', `/sessions/${sessionId}`)).body.entries).toContainEqual(
    expect.objectContaining({
      intent: 'queue',
      state: 'queued',
      text: 'Next request',
      runId: null,
    }),
  );
});

it.each([2, 1, 0])(
  'explicit resume continues on a shared copy with %i unconfirmed terminals, marking the successor while any remain',
  async (remaining) => {
    const before = await boot(workspace(true));
    await repository(before);
    const sessionId = await before.session();
    expect((await before.send('POST', '/sessions/' + sessionId + '/worktree', {})).status).toBe(
      201,
    );
    const profile = await before.send('PUT', '/harness/profiles/resume_with_terminal', {
      expectedRevision: 0,
      profile: {
        name: 'Terminal recovery',
        policy: 'trusted-native',
        allowedTools: ['run_command'],
        resources: [],
        startupCommands: [],
      },
    });
    expect(profile.status).toBe(200);
    const started = await before.send('POST', '/runs', {
      schemaVersion: '0.1',
      commandId: 'terminal_resume_source',
      sessionId,
      brief: 'Record the result.',
      mode: 'live',
      choice: { modelProfile: 'model-a' },
      permissionMode: 'auto',
      harness: { profileId: 'resume_with_terminal', revision: 1 },
    });
    expect(started.status).toBe(201);
    const sourceId = started.body.runId;
    await vi.waitFor(() => expect(before.attempts).toHaveLength(1), wait);
    const reserved = (host: Host, runId: string) =>
      host.db
        .prepare(
          "SELECT state FROM workspace_access WHERE owner_kind='run' AND owner_id=? AND writer=1",
        )
        .pluck()
        .get(runId);
    expect(reserved(before, sourceId)).toBe('active');
    const base = '/sessions/' + sessionId + '/terminals';
    const target = (await before.send('GET', base)).body.target;
    const ids = ['terminal_resume_one', 'terminal_resume_two'];
    const shells = [];
    const tick = setInterval(() => before.machine.clock.advance(25), 25);
    let after: Host;
    try {
      for (const operationId of ids) {
        const created = await before.send('POST', base, {
          operationId,
          target,
          shellId: 'bash',
          cols: 80,
          rows: 24,
        });
        expect(created.status).toBe(200);
        await vi.waitFor(
          async () =>
            expect((await before.send('GET', base + '/' + operationId)).body.state).toBe('running'),
          wait,
        );
        shells.push({ id: operationId, identity: { target, generation: created.body.generation } });
      }
      const copy = before.db
        .prepare<[string], { worktree_path: string }>(
          'SELECT worktree_path FROM session_worktrees WHERE session_id=?',
        )
        .get(sessionId)!.worktree_path;
      const command = before.attempts[0]!.host.invokeTool({
        name: 'run_command',
        args: {
          command:
            "node -e \"const f=require('node:fs'); f.writeFileSync('started','1'); const poll=setInterval(()=>{if(f.existsSync('release'))clearInterval(poll)},25); setTimeout(()=>clearInterval(poll),30000).unref()\"",
        },
      });
      await Promise.race([
        vi.waitFor(() => expect(readFileSync(join(copy, 'started'), 'utf8')).toBe('1'), wait),
        command.then((result) => {
          throw new Error(
            'Command finished before the restart snapshot: ' + JSON.stringify(result),
          );
        }),
      ]);
      after = await reboot(before, async () => {
        writeFileSync(join(copy, 'release'), 'go');
        expect((await command).ok).toBe(true);
      });
      expect(reserved(after, sourceId)).toBe('uncertain');
      for (const shell of shells.slice(0, 2 - remaining)) {
        const stopped = await after.send('POST', base + '/' + shell.id + '/stop', shell.identity);
        expect(stopped.body.state).toBe('exited');
      }
      const attention = (await after.send('GET', '/projects/default/inbox')).body as {
        kind: string;
        terminalId?: string;
      }[];
      expect(attention.filter((i) => i.kind === 'uncertain_terminal')).toEqual([]);
      const manual = await after.send('POST', `/runs/${sourceId}/resume-runtime`, {
        commandId: 'resume_with_terminals',
        expectedSourceSeq: after.store.getRun(sourceId)!.projection.lastSeq,
      });
      expect(manual.body.runId).toBeTruthy();
      await after.drain();
      await vi.waitFor(() => expect(after.attempts).toHaveLength(1), wait);
      const successor = after.attempts[0]!.input.runId;
      await decision(after, sourceId, { status: 'continued', successorRunId: successor });
      expect(reserved(after, sourceId)).toBeUndefined();
      expect(reserved(after, successor)).toBe('active');
      expect(
        after.db
          .prepare('SELECT owner_unconfirmed FROM result_run_targets WHERE run_id=?')
          .pluck()
          .get(successor),
      ).toBe(remaining ? 1 : 0);
      for (const shell of shells.slice(2 - remaining))
        await after.send('POST', base + '/' + shell.id + '/stop', shell.identity);
    } finally {
      clearInterval(tick);
    }
  },
  90000,
);

it('starts no automatic successor for a worker lost before its first provider send', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const original = await before.start(id);
  original.settle({
    outcome: 'failed',
    terminationMode: 'normal',
    interruption: { kind: 'adapter_worker_lost' },
  });
  await vi.waitFor(
    () => expect(before.records(original.input.runId, 'execution.settled')).toHaveLength(1),
    wait,
  );
  await before.drain();
  expect(before.runs(id)).toHaveLength(1);
  expect(before.records(original.input.runId, 'effect.dispatch_observed')).toEqual([]);
});

it('restores two concurrent public calls independently on first SSE registration and automatic reconnect', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const original = await before.start(id, true);
  const runId = original.input.runId;
  const child = await original.host.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Gather evidence.' }] },
  });
  if (!child.ok) throw new Error(child.error.message);
  const helper = await vi.waitFor(() => {
    const found = before.attempts.find((a) => a.input.assignment.kind === 'delegated');
    expect(found).toBeDefined();
    return found!;
  }, wait);
  const call = async (attempt: Attempt) => {
    const { modelCallId } = await attempt.host.prepareModelRequest();
    await attempt.host.modelRequestDispatched!(modelCallId);
    return {
      id: modelCallId,
      add: (chunkIndex: number, text: string) =>
        attempt.host.streamText({ modelCallId, chunkIndex, text }),
    };
  };
  const [lead, worker] = await Promise.all([call(original), call(helper)]);
  expect(lead.id).not.toBe(worker.id);
  const gates = [new Gate(), new Gate()];
  const connected = [new Gate(), new Gate()];
  const disconnect = new AbortController();
  let subscriptions = 0;
  const transport = new HttpSseTransport({
    baseUrl: before.server.url,
    fetch: async (url, init) => {
      const index = String(url).includes('/events?') ? subscriptions++ : -1;
      await gates[index]?.wait();
      const headers = new Headers(init?.headers);
      headers.set('cookie', before.headers.cookie);
      const response = await fetch(url, {
        ...init,
        headers,
        ...(index === 0 ? { signal: AbortSignal.any([disconnect.signal, init!.signal!]) } : {}),
      });
      connected[index]?.open();
      return response;
    },
  });
  const ui = createRunSession(transport);
  try {
    lead.add(0, 'A');
    worker.add(0, 'first ');
    worker.add(1, 'second ');
    await ui.getState().open(runId);
    expect(ui.getState().streams[lead.id]?.text).toBe('A');
    expect(ui.getState().streams[worker.id]?.text).toBe('first second ');
    worker.add(2, 'third ');
    lead.add(1, 'B');
    gates[0]!.open();
    await connected[0]!.wait();
    lead.add(2, 'C');
    worker.add(3, 'fourth ');
    await vi.waitFor(() =>
      expect(ui.getState().streams[lead.id]).toMatchObject({
        text: 'ABC',
        next: 3,
        broken: false,
      }),
    );
    await vi.waitFor(() =>
      expect(ui.getState().streams[worker.id]).toMatchObject({
        text: 'first second third fourth ',
        next: 4,
        broken: false,
      }),
    );
    disconnect.abort();
    await vi.waitFor(() => expect(subscriptions).toBe(2));
    worker.add(4, 'fifth ');
    lead.add(3, 'D');
    gates[1]!.open();
    await connected[1]!.wait();
    worker.add(5, 'sixth');
    lead.add(4, 'E');
    await vi.waitFor(() =>
      expect(ui.getState().streams[lead.id]).toMatchObject({
        text: 'ABCDE',
        next: 5,
        broken: false,
      }),
    );
    await vi.waitFor(() =>
      expect(ui.getState().streams[worker.id]).toMatchObject({
        text: 'first second third fourth fifth sixth',
        next: 6,
        broken: false,
      }),
    );
    const snapshot = await before.send('GET', `/runs/${runId}/snapshot`);
    expect(snapshot.body.partialOutputs[worker.id]).toEqual({
      text: 'first second third fourth fifth sixth',
      next: 6,
      truncated: false,
    });
    expect(snapshot.body.partialOutputs[lead.id]).toEqual({
      text: 'ABCDE',
      next: 5,
      truncated: false,
    });
  } finally {
    ui.getState().dispose();
    for (const gate of gates) gate.open();
  }
});

function requestRecord(purpose: 'turn' | 'retry' | 'compaction') {
  return {
    runtime: 'pi-core' as const,
    purpose,
    contextHash: hash([]),
    contextBytes: 0,
    sections: [],
    directiveIds: [],
  };
}
it('stops an automatic retry before another provider permit after a committed tool effect', async () => {
  const { original, before, sessionId, sourceId } = await source();
  const written = await original.host.invokeTool({
    name: 'update_plan',
    args: {
      scope: 'execution',
      criteriaVersionId: original.input.criteriaVersionId,
      expectedRevision: 0,
      items: [{ id: 'persist', title: 'Persist once', status: 'completed' }],
    },
  });
  expect(written.ok).toBe(true);
  await expect(original.host.prepareModelRequest(requestRecord('retry'))).rejects.toThrow();
  original.settle({ outcome: 'failed', interruption: { kind: 'adapter_worker_lost' } });
  await vi.waitFor(
    () => expect(before.records(sourceId, 'execution.settled')).toHaveLength(1),
    wait,
  );
  await before.drain();
  expect(before.runs(sessionId)).toHaveLength(1);
  expect(before.records(sourceId, 'tool.finished')).toHaveLength(1);
});
it('does not hand a logical request owned by transport retry to a successor after restart', async () => {
  const { original, before, sessionId, sourceId } = await source();
  const permit = await original.host.prepareModelRequest(requestRecord('retry'));
  await original.host.modelRequestDispatched!(permit.modelCallId);
  const after = await reboot(before);
  await refused(after, sessionId, sourceId, 'retry_owned');
  expect(after.runs(sessionId)).toHaveLength(1);
});
it('keeps compaction fragments out of the saved answer and live display', async () => {
  const before = await boot(workspace());
  const original = await before.start(await before.session());
  const runId = original.input.runId;
  const permit = await original.host.prepareModelRequest(requestRecord('compaction'));
  original.host.streamText({
    modelCallId: permit.modelCallId,
    chunkIndex: 0,
    text: 'Internal summary fixture',
  });
  const snapshot = await before.send('GET', `/runs/${runId}/snapshot`);
  expect(snapshot.body.partialOutputs?.[permit.modelCallId]).toBeUndefined();
});

it('does not repeat an ineligible provider attempt after its worker fails', async () => {
  const before = await boot(workspace());
  const original = await before.start(await before.session());
  original.settle({ outcome: 'failed', error: 'model request failed', automaticRetry: false });
  await vi.waitFor(
    () => expect(before.records(original.input.runId, 'execution.settled')).toHaveLength(1),
    wait,
  );
  await before.drain();
  expect(before.attempts).toHaveLength(1);
});
