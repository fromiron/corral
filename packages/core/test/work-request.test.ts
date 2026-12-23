import { DEFAULT_LIMITS, type StartRunRequest } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { Coordinator, type HarnessResolver } from '../src/coordinator.ts';
import { asideRun } from '../src/session-runs.ts';
import { InMemoryRunStore } from '../src/store/run-store.ts';
import { InProcessTransport, waitForProjection } from '../src/transport.ts';
import { checkFeedback } from '../src/work-completion.ts';

function request(): StartRunRequest {
  return {
    schemaVersion: '0.1',
    commandId: 'first',
    sessionId: 'chat',
    mode: 'mock',
    options: { mode: 'mock', choice: { modelProfile: 'custom-one' } },
    input: { brief: 'What changed?', criteria: ['Answer the question.'] },
    limits: DEFAULT_LIMITS,
    main: {
      name: 'Assistant',
      prompt: 'Answer directly.',
      modelProfile: 'custom-one',
      allowedWorkTools: [],
      allowedCollaborationTools: ['ask_user'],
      outputContract: 'text',
    },
  };
}

function setup(gate?: Gate, harnesses?: HarnessResolver) {
  const store = new InMemoryRunStore();
  const coordinator = new Coordinator({
    agents: new ScriptedAgentAdapter({
      turns: 1,
      beforeReply: () => gate?.wait() ?? Promise.resolve(),
      reply: () => 'Only the README changed.',
    }),
    ids: new SequentialIdFactory(),
    clock: new FakeClock(),
    harnesses,
    store,
  });
  return { coordinator, store, transport: new InProcessTransport(coordinator) };
}

it('runs one main execution on the chosen model and replays the same immutable request', async () => {
  const { coordinator, store, transport } = setup();
  const input = request();
  const { requestId, runId, receipt } = coordinator.startRun(input);
  expect(receipt.status).not.toBe('rejected');
  expect(runId).toBeTruthy();
  expect(requestId).toBeTruthy();
  input.main.prompt = 'Override after receipt';
  const result = await waitForProjection(transport, runId!, (p) =>
    ['succeeded', 'failed', 'cancelled'].includes(p.status),
  );
  expect(result.status).toBe('succeeded');
  expect(Object.values(result.executions)).toMatchObject([
    { purpose: 'main', modelProfile: 'custom-one' },
  ]);
  expect(coordinator.getRunSnapshot(runId!)?.main.prompt).toBe('Answer directly.');
  const displayed = await transport.getRunSnapshot(runId!);
  displayed!.main.prompt = 'Changed in the inspector';
  expect(coordinator.getRunSnapshot(runId!)?.main.prompt).toBe('Answer directly.');
  expect(coordinator.getConversationTurn(runId!)?.answer).toBe('Only the README changed.');
  expect(store.getWorkRequest(requestId!)).toMatchObject({
    phase: 'completed',
    round: 1,
    runIds: [runId],
  });
  expect(coordinator.startRun(request())).toMatchObject({ requestId, runId });
  expect(coordinator.startRun(input).receipt.status).toBe('rejected');
  expect(store.listWorkRequests()).toHaveLength(1);
});

it('rejects an independent reviewer that differs from the requested model', () => {
  const { coordinator, store } = setup();
  const input = request();
  input.options.reviewer = { modelProfile: 'review' };
  input.reviewer = { modelProfile: 'other' };
  expect(coordinator.startRun(input)).toMatchObject({
    runId: null,
    receipt: { status: 'rejected', error: { code: 'SCHEMA_INVALID' } },
  });
  expect(store.listWorkRequests()).toHaveLength(0);
  expect(store.listRuns()).toHaveLength(0);
});

it.each([
  [0, 4, 0],
  [2, 7, 2],
  [undefined, undefined, 5],
] as const)('shares one limit for goal %s and request %s', (goal, limit, expected) => {
  const { coordinator, store } = setup();
  const input = request();
  input.options.goal = {
    criteria: input.input.criteria,
    expectedGoalRevision: 0,
    ...(goal === undefined ? {} : { maxContinuations: goal }),
  };
  if (limit !== undefined) input.options.maxContinuations = limit;
  const { requestId } = coordinator.startRun(input);
  expect(store.getWorkRequest(requestId!)).toMatchObject({
    maxContinuations: expected,
    remainingContinuations: expected,
  });
});

it('keeps a tool-free side question isolated from project MCP even if project tools are unavailable', () => {
  const { coordinator } = setup(undefined, {
    projectAgent: () => ({ mcpTools: [{ serverId: 'local', name: 'write' }] }),
    resolve: () => null,
  });
  const { options, sessionId, commandId, schemaVersion } = request();
  const input = asideRun({ ...options, sessionId, commandId, schemaVersion, brief: 'Why?' });
  const { runId } = coordinator.startRun(input);
  expect(coordinator.getRunSnapshot(runId!)).toMatchObject({
    aside: true,
    main: { allowedWorkTools: [], allowedCollaborationTools: [] },
  });
});

it('refuses an unavailable selected skill before starting even in the local demo', () => {
  const { coordinator, store } = setup();
  const input = request();
  input.options.invokedSkill = { resourceHash: 'c'.repeat(64), entry: 'skills/sample/SKILL.md' };
  expect(coordinator.startRun(input)).toMatchObject({
    runId: null,
    receipt: { status: 'rejected', error: { code: 'CAPABILITY_DENIED' } },
  });
  expect(store.listWorkRequests()).toHaveLength(0);
});

it('cancels ongoing main work without publishing a late answer or launching another attempt', async () => {
  const gate = new Gate();
  const { coordinator, store, transport } = setup(gate);
  const { runId, requestId } = coordinator.startRun(request());
  expect(runId).toBeTruthy();
  await waitForProjection(transport, runId!, (p) => Object.keys(p.modelCalls).length > 0);
  await transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'stop',
    runId: runId!,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'user' },
  });
  gate.open();
  const final = await waitForProjection(transport, runId!, (p) =>
    ['succeeded', 'failed', 'cancelled'].includes(p.status),
  );
  expect(final.status).toBe('cancelled');
  expect(store.getWorkRequest(requestId!)).toMatchObject({ phase: 'cancelled', runIds: [runId] });
  expect(coordinator.getConversationTurn(runId!)?.answer).toBeNull();
});

it.each(['ask', 'deny'] as const)(
  'publishes host-owned replies without a tool prompt under %s by default',
  async (policy) => {
    const input = request();
    const binding = { profileId: 'strict', revision: 1 };
    input.main.harness = binding;
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        reply: () => 'This is the answer.',
        script: async (_input, host) => {
          await host.simulateHarness!();
          return null;
        },
      }),
      harnesses: {
        resolve: () => ({
          binding,
          policy: 'strict',
          policyRevision: 1,
          piVersion: '1.3.0',
          snapshotHash: 'a'.repeat(64),
          resources: [],
          tools: [],
          allowedTools: [],
          diagnostics: [],
          permissionPolicies: [{ default: policy, rules: [] }],
        }),
      },
    });
    const { runId, receipt } = coordinator.startRun(input);
    expect(receipt.error).toBeUndefined();
    const final = await waitForProjection(new InProcessTransport(coordinator), runId!, (p) =>
      ['awaiting_user', 'succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    expect(Object.keys(final.approvals)).toHaveLength(0);
    expect(coordinator.getConversationTurn(runId!)?.answer).toBe('This is the answer.');
  },
);

async function waitingApproval() {
  const fixture = setup();
  const input = request();
  input.options.userApproval = true;
  input.options.maxContinuations = 1;
  const { requestId, runId } = fixture.coordinator.startRun(input);
  await waitForProjection(fixture.transport, runId!, (p) => p.status === 'succeeded');
  const work = fixture.store.getWorkRequest(requestId!)!;
  expect(work.phase).toBe('awaiting_approval');
  expect(work.approval?.attemptId).toBeTruthy();
  const identity = { requestId: requestId!, runId: runId!, revision: work.revision };
  const decide = {
    ...identity,
    commandId: 'adopt',
    action: 'adopt' as const,
    attemptId: work.approval!.attemptId,
    target: work.target!,
  };
  return { ...fixture, identity, decide };
}

it('holds the next request across restart, pause and duplicate adoption until explicit resume', async () => {
  const { store, coordinator, identity, decide } = await waitingApproval();
  expect(coordinator.listRuns()[0]?.work).toEqual({
    phase: 'awaiting_approval',
    revision: identity.revision,
    paused: false,
  });
  const next = { ...request(), commandId: 'queued' };
  expect(coordinator.startRun(next).receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
  const pause = await coordinator.controlWork({ ...identity, commandId: 'pause', action: 'pause' });
  expect(pause.status).toBe('applied');
  const read = () => store.getWorkRequest(identity.requestId)!;
  const command = { ...decide, revision: read().revision };
  const first = await coordinator.controlWork(command);
  expect(first.status).toBe('applied');
  const saved = read();
  expect(saved).toMatchObject({
    paused: true,
    phase: 'awaiting_approval',
    approval: { decision: 'adopt' },
  });
  const recovered = new Coordinator({
    store,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    ids: new SequentialIdFactory('restart'),
    clock: new FakeClock(),
  });
  expect(await recovered.controlWork(command)).toEqual(first);
  expect(read()).toEqual(saved);
  expect((await recovered.controlWork({ ...command, action: 'reject' })).error?.code).toBe(
    'IDEMPOTENCY_CONFLICT',
  );
  expect(recovered.startRun(next).receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
  expect(
    (
      await recovered.controlWork({
        ...identity,
        commandId: 'resume',
        action: 'resume',
        revision: saved.revision,
      })
    ).status,
  ).toBe('applied');
  expect(read().phase).toBe('completed');
  expect(recovered.startRun({ ...next, commandId: 'next' }).runId).toBeTruthy();
  expect(store.getRun(identity.runId)!.projection.status).toBe('succeeded');
});

it.each(['revision', 'attemptId'] as const)(
  'remembers an adoption refused for a stale %s',
  async (field) => {
    const { coordinator, store, decide } = await waitingApproval();
    const stale =
      field === 'revision'
        ? { ...decide, revision: decide.revision + 1 }
        : { ...decide, attemptId: 'another' };
    const refused = await coordinator.controlWork(stale);
    expect(refused.error?.code).toBe(field === 'revision' ? 'REVISION_CONFLICT' : 'APPROVAL_STALE');
    expect((await coordinator.controlWork(decide)).error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(store.getWorkRequest(decide.requestId)?.phase).toBe('awaiting_approval');
    expect((await coordinator.controlWork({ ...decide, commandId: 'new_decision' })).status).toBe(
      'applied',
    );
    expect(await coordinator.controlWork(stale)).toEqual(refused);
  },
);

it('rejects stale attempts and result versions, and a rejection cannot spend a continuation', async () => {
  const { coordinator, store, decide } = await waitingApproval();
  for (const wrong of [
    { attemptId: 'different' },
    { target: { ...decide.target, artifactVersionId: 'different' } },
  ]) {
    expect(
      (
        await coordinator.controlWork({
          ...decide,
          ...wrong,
          commandId: 'stale-' + Object.keys(wrong)[0],
        })
      ).error?.code,
    ).toBe('APPROVAL_STALE');
  }
  expect((await coordinator.controlWork({ ...decide, action: 'reject' })).status).toBe('applied');
  expect(store.getWorkRequest(decide.requestId)).toMatchObject({
    phase: 'rejected',
    remainingContinuations: 1,
    round: 1,
  });
  expect(store.listRuns()).toHaveLength(1);
});

it('blocks request branches until adoption even when the last run already ended', async () => {
  const { coordinator, identity, decide } = await waitingApproval();
  const point = { sourceRunId: identity.runId, requestStart: true as const };
  expect(() => coordinator.branchPreview(point)).toThrow(
    expect.objectContaining({ code: 'RUN_ALREADY_ACTIVE' }),
  );
  await coordinator.controlWork(decide);
  expect(coordinator.branchPreview(point).sourceRunId).toBe(identity.runId);
});

function revisionOutputs(outputs: string[]) {
  const outputById = new Map(outputs.map((text, i) => ['report_' + i, text]));
  const checks = outputs.map((_, i) => ({
    commandId: 'test_' + i,
    verificationId: 'report_' + i,
    runId: 'current',
    verdict: 'fail' as const,
    tree: 'a'.repeat(40),
  }));
  const feedback = checkFeedback(
    {
      currentRunId: 'current',
      checks: [
        { ...checks[0]!, runId: 'previous', verificationId: 'previous' },
        { ...checks[0]!, verdict: 'pass', verificationId: 'passing' },
        ...checks,
      ],
    },
    (check) => outputById.get(check.verificationId!) ?? 'wrong result',
  );
  if (!feedback) return [];
  return JSON.parse(feedback.split('\n').at(-1)!) as { commandId: string; output: string }[];
}

it('gives unused space from short and empty check outputs to the longer diagnostic', () => {
  const short = 'one 🧪 diagnostic';
  const long = '첫 줄' + '🧪'.repeat(3000) + '\n[output omitted]\n' + '🧪'.repeat(3000) + '끝 줄';
  const excerpts = revisionOutputs([long, '', short]);
  expect(excerpts).toHaveLength(2);
  expect(excerpts[1]).toEqual({ commandId: 'test_2', output: short });
  const diagnostic = excerpts[0]!.output;
  expect(diagnostic).toMatch(/^첫 줄🧪+\n\[output omitted\]\n🧪+끝 줄$/u);
  expect(diagnostic.length + short.length).toBeGreaterThanOrEqual(4094);
  expect(diagnostic.length + short.length).toBeLessThanOrEqual(4096);
  expect(revisionOutputs(['', '  '])).toEqual([]);
});

it('retains the last diagnostic and an omission notice for each of 64 failed checks', () => {
  const excerpts = revisionOutputs(
    Array.from({ length: 64 }, (_, i) => '🧪'.repeat(200) + 'failure ' + i),
  );
  expect(excerpts).toHaveLength(64);
  for (const [i, { commandId, output }] of excerpts.entries()) {
    expect(commandId).toBe('test_' + i);
    expect(output).toMatch(/\[output omitted\]\n🧪+failure \d+$/u);
    expect(output.endsWith('failure ' + i)).toBe(true);
  }
  expect(excerpts.reduce((sum, entry) => sum + entry.output.length, 0)).toBeLessThanOrEqual(4096);
});
