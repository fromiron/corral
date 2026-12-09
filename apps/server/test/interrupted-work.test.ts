import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentAdapter,
  type AgentHost,
  type AgentSettlement,
  type AgentStartInput,
  canonicalJson,
  type RuntimeCheckpointRecord,
  type TerminalView,
} from '@corral/contracts';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { collaborationCorral, FakeClock, linearCorral, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { checkpointReferences } from '../../../packages/core/src/context-checkpoint.ts';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
function workspace(goal?: GoalPort) {
  const root = mkdtempSync(join(tmpdir(), 'corral-interruption-'));
  closes.push(() => rmSync(root, { recursive: true, force: true }));
  return { root, clock: new FakeClock(), boots: 0, goal };
}
type Machine = ReturnType<typeof workspace>;
type GoalOwner = {
  kind: 'goal';
  sessionId: string;
  goalId: string;
  roundNo: number;
  interruptedRunId: string;
  ownerAttemptNo: number;
  expectedGoalRevision: number;
};
type GoalPort = {
  current(sourceRunId: string): GoalOwner | null;
  replace(
    tx: ReturnType<typeof openDatabase>,
    owner: GoalOwner,
    successorRunId: string,
    claimId: string,
  ): void;
};
type Attempt = { input: AgentStartInput; host: AgentHost; settle(result: AgentSettlement): void };
type RecoveryJob = { sourceRunId: string; run(): Promise<void> };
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
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(`boot${generation}_`),
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES, agents: () => agents },
    agents,
    ...(machine.goal ? { recoveryOwners: { goal: machine.goal } } : {}),
    recoveryJobs: { dispatch: (job: RecoveryJob) => jobs.push(job) },
  };
  const server = await startCorralServer(options);
  const db = openDatabase(join(options.workspace, '.corral', 'corral.db'));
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
  const start = async (sessionId: string, definition = linearCorral(['writer'])) => {
    const result = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: `start_${sessionId}`,
      sessionId,
      definition,
      mode: 'live',
    });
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
    close,
    runs,
    records,
    drain,
    headers,
  };
}
type Host = Awaited<ReturnType<typeof boot>>;
async function reboot(before: Host) {
  const dbFile = join(before.machine.root, 'workspace', '.corral', 'corral.db');
  const image = join(before.machine.root, `cut-${before.machine.boots}.sqlite`);
  before.db.prepare('VACUUM INTO ?').run(image);
  await before.close();
  copyFileSync(image, dbFile);
  before.machine.clock.advance(1000);
  return boot(before.machine);
}
async function checkpoint(attempt: Attempt) {
  const { host, input } = attempt;
  const permit = await host.prepareModelRequest();
  await host.modelRequestDispatched!(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'Settled before loss',
    usage: { inputTokens: 7, outputTokens: 4 },
  });
  const context = { messages: [{ role: 'user', content: privateText, timestamp: 1 }] };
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
async function refused(
  after: Host,
  sessionId: string,
  id: string,
  reason: string,
  nextAction: string,
) {
  await after.drain();
  expect(after.runs(sessionId).some((r) => r.runId === id)).toBe(true);
  expect(after.attempts).toHaveLength(0);
  return decision(after, id, { status: 'refused', reason, nextAction });
}
async function manual(
  after: Host,
  sourceId: string,
  point: RuntimeCheckpointRecord,
  commandId: string,
) {
  const listed = await after.send('GET', `/runs/${sourceId}/runtime-checkpoints`);
  expect(listed.status).toBe(200);
  const cp = (listed.body as { checkpointId: string; sourceSeq: number }[]).find(
    (item) => item.checkpointId === point.checkpointId,
  );
  expect(cp).toBeDefined();
  return {
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
    commandId,
    expectedSourceSeq: cp!.sourceSeq,
  };
}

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
  expect(next?.input.inputs.map((i) => i.text)).toEqual(original.input.inputs.map((i) => i.text));
  const recorded = await decision(after, sourceId, {
    status: 'continued',
    trigger: 'server_restart',
    mode: 'checkpoint',
    successorRunId: next!.input.runId,
    nextAction: 'open_successor',
  });
  expect(after.records(next!.input.runId, 'run.started')).toMatchObject([
    {
      recoveryOf: {
        interruptionId: recorded.interruptionId,
        claimId: recorded.claimId,
        sourceRunId: sourceId,
        mode: 'checkpoint',
      },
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
    await before.drain();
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

it('gives manual and automatic recovery the same receipt after a lost HTTP response', async () => {
  const { before, sessionId, sourceId, point } = await source();
  const after = await reboot(before);
  const route = `/runs/${sourceId}/resume-runtime`;
  const body = await manual(after, sourceId, point, 'manual_resume');
  const [reply] = await Promise.all([after.send('POST', route, body), after.drain()]);
  expect(reply.body.runId, 'the existing manual checkpoint enters the shared claim').toBeTruthy();
  const replay = await after.send('POST', route, body);
  expect(replay.body).toEqual(reply.body);
  const again = await after.send('POST', route, { ...body, commandId: 'other_tab' });
  expect(again.body.runId).toBe(reply.body.runId);
  expect(again.body.receipt).toEqual(reply.body.receipt);
  const changed = await after.send('POST', route, { ...body, manifestHash: '0'.repeat(64) });
  expect(changed.body.receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(after.runs(sessionId)).toHaveLength(2);
  expect(after.attempts).toHaveLength(1);
  await decision(after, sourceId, { status: 'continued', successorRunId: reply.body.runId });
});

it('two boots before dispatch consume the same reservation just once', async () => {
  const { before, sessionId, sourceId } = await source();
  const first = await reboot(before);
  const firstView = await first.send('GET', `/runs/${sourceId}/recovery`);
  const second = await reboot(first);
  const secondView = await second.send('GET', `/runs/${sourceId}/recovery`);
  const deliveries = [...second.jobs];
  await second.drain();
  expect(second.runs(sessionId), 'same source once across both boots').toHaveLength(2);
  expect(firstView.body.recovery).toMatchObject({
    status: 'pending',
    interruptionId: expect.any(String),
  });
  expect(secondView.body.recovery.interruptionId).toBe(firstView.body.recovery.interruptionId);
  expect(second.attempts).toHaveLength(1);
  for (const job of deliveries) await job.run();
  expect(second.runs(sessionId)).toHaveLength(2);
  await decision(second, sourceId, {
    status: 'continued',
    interruptionId: firstView.body.recovery.interruptionId,
  });
});

it.each([1000, 300_000])(
  'admits three consecutive successors and waits for a new request after another cut (%i ms)',
  async (interval) => {
    const initial = await source();
    let current = initial.before;
    let sourceId = initial.sourceId;
    for (let n = 1; n <= 3; n++) {
      current.machine.clock.advance(interval - 1000);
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
    current = await reboot(current);
    await refused(current, initial.sessionId, sourceId, 'recovery_limit', 'new_request');
    expect(current.runs(initial.sessionId)).toHaveLength(4);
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
  expect((await s.send('PATCH', '/projects/default/workspace', { trusted: true })).status).toBe(
    200,
  );
  return root;
}

it.each(['approval', 'answer', 'secret'] as const)(
  'preserves the %s wait without answering it or starting a successor',
  async (kind) => {
    const before = await boot(workspace());
    const id = await before.session();
    let sourceId: string;
    let eventType = 'approval.requested';
    if (kind === 'secret') {
      await repository(before);
      expect((await before.send('POST', `/sessions/${id}/worktree`, {})).status).toBe(201);
      const profile = await before.send('PUT', '/harness/profiles/recovery_commands', {
        expectedRevision: 0,
        profile: {
          name: 'Command',
          policy: 'trusted-native',
          allowedTools: ['run_command', 'write_artifact', 'submit_result'],
          resources: [],
          startupCommands: [],
        },
      });
      expect(profile.status).toBe(200);
      const started = await before.send('POST', '/runs/auto', {
        schemaVersion: '0.1',
        commandId: 'start_secret',
        sessionId: id,
        brief: 'Check the service.',
        mode: 'live',
        choice: { modelProfile: 'model-a' },
        permissionMode: 'auto',
        harness: { profileId: 'recovery_commands', revision: 1 },
      });
      expect(started.body.runId).toBeTruthy();
      sourceId = started.body.runId;
      await vi.waitFor(() => expect(before.attempts).toHaveLength(1), wait);
      void before.attempts[0]!.host.invokeTool({
        name: 'run_command',
        args: {
          command: 'true',
          requiredSecretEnvVars: ['SERVICE_TOKEN'],
          reason: 'Check the service.',
        },
      }).catch(() => {});
      await vi.waitFor(
        () =>
          expect(before.records(sourceId, eventType)).toMatchObject([
            { secretRequest: { runId: sourceId } },
          ]),
        wait,
      );
    } else {
      const definition = linearCorral(['writer']);
      definition.roles[0]!.allowedCollaborationTools.push('ask_user');
      const output = definition.nodes.find((node) => node.type === 'output')!;
      output.requireApproval = kind === 'approval';
      const attempt = await before.start(id, definition);
      sourceId = attempt.input.runId;
      if (kind === 'answer') {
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
      } else {
        const artifact = await attempt.host.invokeTool({
          name: 'write_artifact',
          args: { text: 'Ready for approval' },
        });
        if (!artifact.ok) throw new Error(artifact.error.message);
        const submit = await attempt.host.invokeTool({
          name: 'submit_result',
          args: { artifactVersionIds: [artifact.result.artifactVersionId] },
        });
        expect(submit.ok).toBe(true);
        attempt.settle({ outcome: 'succeeded' });
      }
      await vi.waitFor(() => expect(before.records(sourceId, eventType)).toHaveLength(1), wait);
    }
    const after = await reboot(before);
    await refused(after, id, sourceId, 'waiting_for_person', 'open_wait');
    expect(after.runs(id)).toHaveLength(1);
    expect(after.records(sourceId, 'user_input.answered')).toEqual([]);
    expect(after.records(sourceId, 'secret.injected')).toEqual([]);
    expect(after.records(sourceId, 'approval.resolved')).not.toContainEqual(
      expect.objectContaining({ decision: 'approved' }),
    );
  },
);

it('wakes the parent with confirmed stopped children without dispatching them again', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const parent = await before.start(id, collaborationCorral());
  const spawned = await parent.host.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ targetNodeId: 'helper', brief: 'Gather evidence.' }] },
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
  await after.drain();
  expect(
    after.attempts.map((a) => a.input.assignment.kind),
    'only the parent may continue',
  ).toEqual(['scheduled']);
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

it('refuses a dispatched model effect with unknown settlement and never issues it twice', async () => {
  const { before, sessionId, original, sourceId } = await source();
  const call = await original.host.prepareModelRequest();
  await original.host.modelRequestDispatched!(call.modelCallId);
  const after = await reboot(before);
  const effect = Object.values(after.store.getRun(sourceId)!.projection.effects).find(
    (e) => e.modelCallId === call.modelCallId,
  );
  expect(effect).toMatchObject({ outcome: 'unknown' });
  await refused(after, sessionId, sourceId, 'effect_unconfirmed', 'verify_effect');
  expect(after.runs(sessionId)).toHaveLength(1);
});

it.each(['worktree', 'direct'] as const)(
  'refuses a new %s write between startup and admission',
  async (mode) => {
    const before = await boot(workspace());
    const root = await repository(before);
    const id = await before.session();
    if (mode === 'worktree')
      expect((await before.send('POST', `/sessions/${id}/worktree`, {})).status).toBe(201);
    const definition = linearCorral(['writer']);
    definition.roles[0]!.allowedWorkTools.push('read_file');
    const original = await before.start(id, definition);
    const after = await reboot(before);
    if (mode === 'direct') {
      writeFileSync(join(root, 'note.txt'), 'saved outside Corral\n');
    } else {
      const path = `/sessions/${id}/worktree`;
      for (const [i, text] of ['changed\n', 'original\n'].entries()) {
        const doc = await after.send('GET', path + '/document?path=note.txt');
        expect(doc.status).toBe(200);
        const saved = await after.send('POST', path + '/documents', {
          kind: 'save',
          operationId: `save_${i}`,
          target: doc.body.target,
          path: 'note.txt',
          text,
          editVersion: i + 1,
          baseHash: doc.body.version.sha256,
        });
        expect(saved.body.state).toBe('succeeded');
      }
      expect((await after.send('GET', path + '/document?path=note.txt')).body.content.text).toBe(
        'original\n',
      );
    }
    await refused(after, id, original.input.runId, 'target_written', 'inspect_changes');
    if (mode === 'direct')
      expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('saved outside Corral\n');
  },
);

it.each(['settled', 'archived'] as const)(
  'does not revive a %s conversation when startup appends its interruption',
  async (state) => {
    const { before, sessionId, sourceId } = await source();
    const saved = await before.send('GET', `/sessions/${sessionId}`);
    const expectedRevision = saved.body.revision;
    const changed =
      state === 'settled'
        ? await before.send('PATCH', `/sessions/${sessionId}/triage`, {
            expectedRevision,
            settled: true,
          })
        : await before.send('PATCH', `/sessions/${sessionId}`, {
            expectedRevision,
            archived: true,
          });
    expect(changed.status).toBe(200);
    const after = await reboot(before);
    await refused(after, sessionId, sourceId, `conversation_${state}`, 'open_conversation');
    const current = (await after.send('GET', `/sessions/${sessionId}`)).body;
    if (state === 'settled') expect(current.triage.settled).toBe(true);
    else expect(current.archivedAt).toBeTruthy();
  },
);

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
  await refused(after, sessionId, sourceId, 'disabled', 'review_settings');
  expect((await after.send('GET', '/settings/recovery')).body).toEqual(off.body);
  const on = await after.send('PUT', '/settings/recovery', {
    expectedRevision: off.body.revision,
    autoResumeInterruptedRuns: true,
  });
  expect(on.status).toBe(200);
  await after.drain();
  expect(after.runs(sessionId)).toHaveLength(1);
});

it('starts fresh in a verified direct folder, with a new restore point and the original request', async () => {
  const before = await boot(workspace());
  const root = await repository(before);
  const id = await before.session();
  const definition = linearCorral(['writer', 'reviewer']);
  const original = await before.start(id, definition);
  const after = await reboot(before);
  await after.drain();
  expect(after.attempts, 'one fresh continuation for the crew').toHaveLength(1);
  const next = after.attempts[0]!.input;
  expect(next.resumeContext).toBeUndefined();
  expect(next.inputs.map((input) => input.text)).toContain(definition.input.brief);
  expect(next.inputs.find((input) => input.name === 'continuation_note')?.text).toMatch(
    /confirm|확인/iu,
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
  expect(readFileSync(join(root, 'note.txt'), 'utf8')).toBe('original\n');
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

it('lets a goal-owned round and a manual resume consume the same claim and round allowance', async () => {
  const before = await boot(workspace());
  const id = await before.session();
  const def = linearCorral(['writer'], 'goal_recovery');
  const team = await before.send('POST', '/corrals', { definition: def });
  expect(team.status).toBe(201);
  const start = await before.send('POST', '/runs/auto', {
    schemaVersion: '0.1',
    commandId: 'goal_start',
    sessionId: id,
    brief: def.input.brief,
    choice: { modelProfile: 'model-a' },
    mode: 'live',
    team: { corralId: team.body.record.corralId, flow: true },
    goal: { criteria: def.input.criteria, expectedGoalRevision: 0 },
  });
  expect(start.body, 'the goal owner admitted its first round').toMatchObject({
    runId: expect.any(String),
    receipt: { status: 'applied' },
  });
  const first = start.body.runId;
  await vi.waitFor(() => expect(before.attempts).toHaveLength(1), wait);
  const { point } = await checkpoint(before.attempts[0]!);
  const owner = (await before.send('GET', `/sessions/${id}`)).body.goal;
  const after = await reboot(before);
  const request = await manual(after, first, point, 'goal_manual');
  const [result] = await Promise.all([
    after.send('POST', `/runs/${first}/resume-runtime`, request),
    after.drain(),
  ]);
  expect(result.body.runId).toBeTruthy();
  const recorded = await decision(after, first, {
    status: 'continued',
    successorRunId: result.body.runId,
  });
  const current = (await after.send('GET', `/sessions/${id}`)).body.goal;
  expect(current).toMatchObject({
    goalId: owner.goalId,
    roundNo: owner.roundNo,
    currentRunId: recorded.successorRunId,
  });
  const history = (await after.send('GET', `/sessions/${id}/goals/${owner.goalId}`)).body;
  expect(
    history.events.filter((e: { type: string }) => e.type === 'goal.round_resumed'),
  ).toMatchObject([
    {
      payload: {
        roundNo: owner.roundNo,
        fromRunId: first,
        runId: recorded.successorRunId,
        claimId: recorded.claimId,
        recoveriesUsed: 1,
      },
    },
  ]);
  expect(
    history.events.filter((e: { type: string }) => e.type === 'goal.judgement_requested'),
  ).toEqual([]);
  expect(after.attempts).toHaveLength(1);
  expect(after.runs(id)).toHaveLength(2);
});

it('ignores a pre-restart model completion delivered to the new owner', async () => {
  const { before, sessionId, sourceId, modelCallId } = await source();
  const after = await reboot(before);
  await after.drain();
  expect(after.attempts, 'a new attempt is present for stale delivery').toHaveLength(1);
  const [next] = after.attempts;
  const nextId = next!.input.runId;
  const read = () => after.store.getRun(nextId)!.projection;
  const snapshot = read();
  const observation = {
    kind: 'model_completed',
    modelCallId,
    text: 'Old worker output',
    usage: { inputTokens: 10, outputTokens: 30 },
  } as const;
  await next!.host.observe(observation).catch(() => {});
  expect(read().usage).toEqual(snapshot.usage);
  expect(read().artifacts).toEqual(snapshot.artifacts);
  expect(after.records(nextId, 'model.finished')).not.toContainEqual(
    expect.objectContaining({ modelCallId }),
  );
  expect(after.runs(sessionId)).toHaveLength(2);
  await decision(after, sourceId, { status: 'continued', successorRunId: nextId });
});

it('refuses a direct folder when its writable scope exceeds the recoverable file evidence', async () => {
  const before = await boot(workspace());
  const root = await repository(before);
  const id = await before.session();
  writeFileSync(join(root, 'large.bin'), Buffer.alloc(9 * 1024 * 1024, 1));
  const def = linearCorral(['writer', 'reviewer']);
  def.roles[0]!.allowedWorkTools.push('read_file', 'run_command');
  const old = await before.start(id, def);
  const after = await reboot(before);
  await refused(after, id, old.input.runId, 'target_unverified', 'inspect_changes');
  expect(after.runs(id)).toHaveLength(1);
});

it('uses the common Coordinator claim when the goal owner and the checkpoint endpoint race', async () => {
  let owner: GoalOwner | null = null;
  const port: GoalPort = {
    current: (sourceRunId) => (owner?.interruptedRunId === sourceRunId ? owner : null),
    replace(tx, expected, successor, claimId) {
      expect(expected).toEqual(owner);
      const change = tx
        .prepare(
          'UPDATE fixture_round SET run=?, claim=?, revision=revision+1 WHERE run=? AND revision=?',
        )
        .run(successor, claimId, expected.interruptedRunId, expected.expectedGoalRevision);
      expect(change.changes, 'one goal owner swap at its expected revision').toBe(1);
    },
  };
  const { before, sessionId, sourceId, point } = await source(workspace(port));
  const goal: GoalOwner = {
    kind: 'goal',
    sessionId,
    goalId: 'goal_fixture',
    roundNo: 2,
    interruptedRunId: sourceId,
    ownerAttemptNo: 1,
    expectedGoalRevision: 4,
  };
  owner = goal;
  before.db.exec(
    'CREATE TABLE fixture_round (run TEXT NOT NULL, claim TEXT, revision INTEGER NOT NULL)',
  );
  before.db
    .prepare('INSERT INTO fixture_round VALUES (?, NULL, ?)')
    .run(sourceId, goal.expectedGoalRevision);
  const after = await reboot(before);
  const body = await manual(after, sourceId, point, 'manual_round');
  const coordinator = after.server.coordinator as typeof after.server.coordinator & {
    claimInterruptedRun(input: {
      sourceRunId: string;
      ownerAttemptNo: number;
      expectedSourceSeq: number;
      origin: 'goal';
      commandId: string;
      owner: GoalOwner;
    }): Promise<{ runId: string; receipt: { claimId: string } }>;
  };
  expect(
    typeof coordinator.claimInterruptedRun,
    'goals enter the shared Coordinator command path',
  ).toBe('function');
  const claim = () =>
    coordinator.claimInterruptedRun({
      sourceRunId: sourceId,
      ownerAttemptNo: goal.ownerAttemptNo,
      expectedSourceSeq: body.expectedSourceSeq,
      origin: 'goal',
      commandId: 'goal_reservation',
      owner: goal,
    });
  const [automatic, manualResult] = await Promise.all([
    claim(),
    after.send('POST', `/runs/${sourceId}/resume-runtime`, body),
    after.drain(),
  ]);
  expect(automatic.runId).toBeTruthy();
  expect(manualResult.body).toMatchObject({ runId: automatic.runId, receipt: automatic.receipt });
  expect(await claim()).toEqual(automatic);
  expect(after.db.prepare('SELECT * FROM fixture_round').get()).toEqual({
    run: automatic.runId,
    claim: automatic.receipt.claimId,
    revision: 5,
  });
  await decision(after, sourceId, {
    status: 'continued',
    claimId: automatic.receipt.claimId,
    successorRunId: automatic.runId,
  });
  expect(after.runs(sessionId)).toHaveLength(2);
});

it('refuses fresh continuation when the new permission setting widens a tool the source had to ask about', async () => {
  const before = await boot(workspace());
  await repository(before);
  const id = await before.session();
  const path = `/sessions/${id}/permission-mode`;
  const ask = await before.send('POST', path, { permissionMode: 'ask', expectedRevision: 0 });
  expect(ask.status).toBe(200);
  const def = linearCorral(['writer', 'editor']);
  def.roles[0]!.allowedWorkTools.push('run_command');
  const old = await before.start(id, def);
  expect(before.store.getRun(old.input.runId)?.snapshot.permissionMode).toBe('ask');
  const current = await before.send('POST', path, {
    permissionMode: 'auto',
    expectedRevision: ask.body.revision,
  });
  expect(current.body.permissionMode).toBe('auto');
  const after = await reboot(before);
  await refused(after, id, old.input.runId, 'permission_changed', 'review_admission');
});

it.each(['uncertain_write', 'uncertain_terminal'] as const)(
  'keeps the existing %s evidence and refuses admission without a second inbox item',
  async (kind) => {
    const before = await boot(workspace());
    await repository(before);
    const id = await before.session();
    expect((await before.send('POST', `/sessions/${id}/worktree`, {})).status).toBe(201);
    const old = await before.start(id);
    const now = before.machine.clock.nowIso();
    if (kind === 'uncertain_write') {
      before.db
        .prepare(`INSERT INTO file_operations
      (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
      VALUES ('write_at_cut',?,?,?,'call_at_cut','write','note.txt','uncertain',?,?)`)
        .run(id, old.input.runId, old.input.executionId, now, now);
    } else {
      const doc = await before.send('GET', `/sessions/${id}/worktree/document?path=note.txt`);
      expect(doc.status).toBe(200);
      const op = 'terminal_at_cut';
      const terminal = {
        terminalId: op,
        target: doc.body.target,
        generation: 'terminal_1',
        shellId: 'sh',
        state: 'uncertain',
        initialCols: 80,
        initialRows: 24,
        cols: 80,
        rows: 24,
        lastSequence: 0,
        replayAvailable: false,
        controllerGeneration: 0,
        controller: null,
        exitCode: null,
        error: null,
      } satisfies Omit<TerminalView, 'foreground'>;
      before.db
        .prepare(`INSERT INTO workbench_operations
      (operation_id,request_hash,target_json,kind,state,result_json,created_at,updated_at)
      VALUES (?,?,?,'terminal','uncertain',?,?,?)`)
        .run(
          op,
          hash(op),
          JSON.stringify(doc.body.target),
          JSON.stringify({ kind: 'terminal', terminal }),
          now,
          now,
        );
      before.db
        .prepare(`INSERT INTO workspace_access
      (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state)
      SELECT 'user',?,session_id,worktree_path,copy_generation,1,'uncertain' FROM session_worktrees WHERE session_id=?`)
        .run(op, id);
    }
    const pending = async (s: Host) =>
      (await s.send('GET', '/projects/default/inbox')).body as {
        sessionId: string;
        kind: string;
      }[];
    const original = (await pending(before)).filter((i) => i.sessionId === id);
    expect(original).toContainEqual(expect.objectContaining({ kind }));
    const after = await reboot(before);
    await after.drain();
    expect((await pending(after)).filter((i) => i.sessionId === id)).toEqual(original);
    expect(after.attempts).toHaveLength(0);
    await decision(after, old.input.runId, {
      status: 'refused',
      reason: 'effect_unconfirmed',
      nextAction: 'verify_effect',
    });
  },
);
