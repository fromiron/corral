import { DEFAULT_LIMITS, type StartRunRequest } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { Coordinator, type HarnessResolver } from '../src/coordinator.ts';
import { playbookRef } from '../src/definition-hash.ts';
import { buildRunRequest } from '../src/execution.ts';
import { builtinPlaybooks, playbookSnapshot } from '../src/playbooks.ts';
import { asideRun } from '../src/session-runs.ts';
import { InMemoryRunStore } from '../src/store/run-store.ts';
import { InProcessTransport, waitForProjection } from '../src/transport.ts';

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

it.each(['saved', 'draft'] as const)(
  'rejects a prepared %s playbook that differs from the selected version',
  (kind) => {
    const { coordinator, store } = setup();
    const input = request();
    const original = builtinPlaybooks()[0]!;
    const edited = { ...original.content, instructions: 'Use different instructions.' };
    if (kind === 'saved') {
      input.options.playbook = { kind, ref: playbookRef(original) };
      input.playbook = { ...original, content: edited };
    } else {
      input.options.playbook = { kind, content: original.content };
      input.playbook = playbookSnapshot('draft', edited);
    }
    expect(coordinator.startRun(input)).toMatchObject({
      runId: null,
      receipt: { status: 'rejected', error: { code: 'REVISION_CONFLICT' } },
    });
    expect(store.listWorkRequests()).toHaveLength(0);
    expect(store.listRuns()).toHaveLength(0);
  },
);

it.each([
  [0, 4, 0],
  [2, 7, 2],
  [undefined, undefined, 5],
] as const)('shares one limit for goal %s and playbook %s', (goal, book, expected) => {
  const { coordinator, store } = setup();
  const input = request();
  input.options.goal = {
    criteria: input.input.criteria,
    expectedGoalRevision: 0,
    ...(goal === undefined ? {} : { maxContinuations: goal }),
  };
  const content = {
    ...builtinPlaybooks()[0]!.content,
    ...(book === undefined ? {} : { maxContinuations: book }),
  };
  input.options.playbook = { kind: 'draft', content };
  input.playbook = playbookSnapshot('draft', content);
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
  const { options, sessionId, commandId, schemaVersion } = request();
  const content = {
    ...builtinPlaybooks()[0]!.content,
    skills: [{ resourceHash: 'c'.repeat(64), entry: 'skills/sample/SKILL.md' }],
  };
  const input = buildRunRequest(
    {
      ...options,
      sessionId,
      commandId,
      schemaVersion,
      brief: 'Fix this.',
      playbook: { kind: 'draft', content },
    },
    { playbook: playbookSnapshot('draft', content) },
  );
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

it('limits advisor reviews to the pinned request schedule and per-review budget', async () => {
  const observed: number[] = [];
  const stop = new Gate();
  const coordinator = new Coordinator({
    agents: new ScriptedAgentAdapter({
      turns: 2,
      beforeReply: async (turn, input) => {
        if (input.purpose === 'main' && turn === 2) await stop.wait();
      },
      reviewTurns: (review) => {
        observed.push(review.maxRequests);
        return 1;
      },
    }),
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
  });
  const { options, sessionId, commandId, schemaVersion } = request();
  const input = buildRunRequest(
    { ...options, sessionId, commandId, schemaVersion, brief: 'Check this.' },
    { advisor: { modelProfile: 'other-model' } },
  );
  input.advisorReview = { interval: 1, maxRequestsPerReview: 2 };
  const { runId, receipt } = coordinator.startRun(input);
  expect(receipt.error).toBeUndefined();
  try {
    await vi.waitFor(() => expect(observed).toEqual([2]));
  } finally {
    stop.open();
  }
  await waitForProjection(
    new InProcessTransport(coordinator),
    runId!,
    (p) => p.status === 'succeeded',
  );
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
  const content = { ...builtinPlaybooks()[0]!.content, userApproval: true, maxContinuations: 1 };
  input.options.playbook = { kind: 'draft', content };
  input.playbook = playbookSnapshot('draft', content);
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
