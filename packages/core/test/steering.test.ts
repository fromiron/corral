import {
  type AgentAdapter,
  type AgentHost,
  type AgentSettlement,
  canonicalJson,
  type DeliveredDirective,
  type DirectiveOrigin,
  type RunCommand,
  type RunEvent,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEvent,
  Coordinator,
  type FileTools,
  InMemoryRunStore,
  InProcessTransport,
  sha256Hex,
  waitForProjection,
} from '../src/index.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

function setup(files?: FileTools) {
  const store = new InMemoryRunStore();
  const hosts: AgentHost[] = [];
  const exits: ((value: AgentSettlement) => void)[] = [];
  const agents: AgentAdapter = {
    async start(_input, host) {
      hosts.push(host);
      const settled = new Promise<AgentSettlement>((resolve) => exits.push(resolve));
      return { cancel: async () => {}, waitForSettlement: () => settled };
    },
  };
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents,
    ...(files ? { files } : {}),
  });
  const transport = new InProcessTransport(coordinator);
  const result = coordinator.startRun(runRequest({ commandId: 'start' }));
  const runId = result.runId;
  if (!runId) throw new Error('the steering fixture run did not start');
  const send = (
    type: RunCommand['type'],
    payload: unknown,
    commandId: string = type,
    expectedControlRevision?: number,
  ) =>
    coordinator.submit({
      schemaVersion: '0.1',
      runId,
      commandId,
      type,
      payload,
      ...(expectedControlRevision === undefined ? {} : { expectedControlRevision }),
    } as RunCommand);
  return { coordinator, transport, runId, hosts, exits, send, store };
}

async function runningMain(files?: FileTools) {
  const s = setup(files);
  const p = await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
  const [host] = s.hosts;
  const [exit] = s.exits;
  const [executionId] = p.executionOrder;
  if (!host || !exit || !executionId) throw new Error('the main execution did not start');
  return { ...s, host, exit, executionId };
}

describe('Steering boundaries', () => {
  it('receipt reads skip history before their directive without losing delivery evidence', async () => {
    const s = setup();
    const p = await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
    const host = s.hosts[0];
    if (!host) throw new Error('the first agent did not start');
    const before = s.store.readEvents(s.runId, 0).length;
    const read = vi.spyOn(s.store, 'readEvents');
    const receipt = s.send('steer', {
      targetExecutionId: p.executionOrder[0],
      text: 'Use evidence',
      delivery: 'next_request',
    });
    expect(receipt.status).toBe('queued');
    expect(read.mock.calls.every(([, after]) => after >= before)).toBe(true);
    const permit = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(permit.modelCallId);
    read.mockClear();
    const applied = s.coordinator.getReceipt(s.runId, 'steer');
    expect(applied?.status).toBe('applied');
    expect(read.mock.calls.every(([, after]) => after >= before)).toBe(true);
    read.mockRestore();
    expect(applied?.relatedEventIds).toEqual(
      s.store
        .readEvents(s.runId, 0)
        .filter((e) => e.type.startsWith('directive.'))
        .map((e) => e.eventId),
    );
  });
  it('prepared is attached, dispatch is delivered, terminal fences reject new effects', async () => {
    const s = setup();
    const p = await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
    const executionId = p.executionOrder[0];
    if (!executionId) throw new Error('the first execution was not created');
    s.send('steer', { targetExecutionId: executionId, text: 'evidence', delivery: 'next_request' });
    const host = s.hosts[0];
    const exit = s.exits[0];
    if (!host || !exit) throw new Error('the first agent did not start');
    const permit = await host.prepareModelRequest();
    expect(Object.values(s.coordinator.getSnapshot(s.runId).projection.directives)[0]?.status).toBe(
      'attached_to_request',
    );
    await host.modelRequestDispatched?.(permit.modelCallId);
    expect(s.coordinator.getReceipt(s.runId, 'steer')?.status).toBe('applied');
    const receipt = s.send('cancel', { scope: { kind: 'run' }, reason: 'done' });
    expect(receipt.status).toBe('accepted');
    expect(s.coordinator.getSnapshot(s.runId).projection.status).toBe('cancelling');
    const fencedEffects = Object.keys(s.coordinator.getSnapshot(s.runId).projection.effects);
    await expect(host.prepareModelRequest()).rejects.toThrow();
    await expect(
      host.invokeTool({ name: 'write_artifact', args: { text: 'late write' } }),
    ).rejects.toThrow();
    expect(Object.keys(s.coordinator.getSnapshot(s.runId).projection.effects)).toEqual(
      fencedEffects,
    );
    exit({ outcome: 'cancelled' });
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'cancelled');
    expect(s.coordinator.getReceipt(s.runId, 'cancel')?.status).toBe('applied');
  });
  it('keeps a committed main reply when the person stops on task completion', async () => {
    const s = await runningMain();
    const stop = { scope: { kind: 'run' }, reason: 'stop' };
    s.transport.subscribe(s.runId, 0, {
      onEvent(event) {
        if (event.type === 'task.completed') s.send('cancel', stop);
      },
    });
    s.exit(await finishReply(s.host, 'ready'));
    const final = await waitForProjection(s.transport, s.runId, (p) => p.status === 'cancelled');
    const [task] = Object.values(final.tasks);
    if (!task) throw new Error('the main task is missing');
    expect(task.status).toBe('completed');
    expect(s.coordinator.getConversationTurn(s.runId)).toMatchObject({
      status: 'cancelled',
      answer: 'ready',
      artifactVersionId: task.submittedArtifactVersionIds[0],
    });
    expect(final.output?.artifactVersionIds).toEqual(task.submittedArtifactVersionIds);
  });

  it.each(['running', 'cancelling'] as const)(
    'confirms all full stops received while capturing the %s Run end',
    async (status) => {
      const capturing = new Gate();
      const release = new Gate();
      const captureRunEnd = vi.fn(async () => {
        capturing.open();
        await release.wait();
        return null;
      });
      const s = await runningMain({
        available: () => true,
        captureRunEnd,
        execute: async () => ({}),
      });
      const stop = { scope: { kind: 'run' }, reason: 'stop' };
      if (status === 'cancelling') {
        expect(s.send('cancel', stop, 'first').status).toBe('accepted');
        s.exit({ outcome: 'cancelled' });
      } else s.exit(await finishReply(s.host, 'ready'));
      await capturing.wait();
      expect(s.coordinator.getSnapshot(s.runId).projection.status).toBe(status);
      const during = s.send('cancel', stop, 'during');
      release.open();
      expect(during.status).toBe('accepted');
      const final = await waitForProjection(s.transport, s.runId, (p) => p.status === 'cancelled');
      expect(captureRunEnd).toHaveBeenCalledTimes(1);
      const confirmations = s.store
        .readEvents(s.runId, 0)
        .filter((e) => e.type === 'cancel.confirmed');
      const ids = status === 'cancelling' ? ['first', 'during'] : ['during'];
      expect(confirmations.map((e) => e.commandId)).toEqual(ids);
      if (status === 'cancelling') {
        expect(confirmations[0]?.payload.settlementRefs).toHaveLength(1);
        expect(confirmations[1]?.payload).toEqual(confirmations[0]?.payload);
      }
      for (const id of ids) expect(s.send('cancel', stop, id).status).toBe('applied');
      expect(s.send('cancel', stop, 'late').error?.code).toBe('TARGET_TERMINAL');
      if (status === 'running')
        expect(s.coordinator.getConversationTurn(s.runId)?.answer).toBe('ready');
      else expect(final.output).toBeNull();
    },
  );

  it('accepts a full stop across a newer control revision and checks scoped stops', async () => {
    const s = await runningMain();
    const patch = { kind: 'execution_future', purpose: 'main', prompt: 'Use primary evidence' };
    expect(s.send('patch', patch, 'patch', 0).status).toBe('applied');
    const scope = { kind: 'execution', executionId: s.executionId };
    expect(s.send('cancel', { scope, reason: 'stop' }, 'one', 0).error?.code).toBe(
      'STALE_CONTROL_REVISION',
    );
    const stop = { scope: { kind: 'run' }, reason: 'stop' };
    expect(s.send('cancel', stop, 'future', 2).error?.code).toBe('STALE_CONTROL_REVISION');
    expect(s.send('cancel', stop, 'all', 0).status).toBe('accepted');
    s.exit({ outcome: 'cancelled' });
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'cancelled');
    expect(s.send('cancel', stop, 'all', 0).status).toBe('applied');
  });

  it('pause drains a request and queues the next boundary until resume', async () => {
    const s = setup();
    await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
    const host = s.hosts[0];
    if (!host) throw new Error('the first agent did not start');
    const first = await host.prepareModelRequest();
    expect(s.send('pause', { scope: 'run' }).status).toBe('accepted');
    expect(s.coordinator.getSnapshot(s.runId).projection.status).toBe('pausing');
    await host.observe({
      kind: 'model_completed',
      modelCallId: first.modelCallId,
      text: 'first',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const next = host.prepareModelRequest();
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'paused');
    expect(Object.keys(s.coordinator.getSnapshot(s.runId).projection.modelCalls)).toHaveLength(1);
    expect(s.send('resume', { scope: 'run' }).status).toBe('applied');
    expect((await next).modelCallId).not.toBe(first.modelCallId);
  });
  it('future patch commits revision, keeps the base immutable, and rejects stale controls', async () => {
    const s = setup();
    await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
    const payload = { kind: 'execution_future', purpose: 'main', prompt: 'Use primary evidence' };
    expect(s.send('patch', payload, 'patch', 0).status).toBe('applied');
    expect(s.coordinator.getSnapshot(s.runId).projection.controlRevision).toBe(1);
    expect(s.send('patch', payload, 'stale', 0).error?.code).toBe('STALE_CONTROL_REVISION');
    expect(s.coordinator.getRunSnapshot(s.runId)?.main.prompt).not.toBe(payload.prompt);
  });
});

it('a patch affects future investigations while the current execution stays frozen', async () => {
  const definition = investigationRequest();
  const inputs: import('@corral/contracts').AgentStartInput[] = [];
  const hosts: AgentHost[] = [];
  const exits: ((s: AgentSettlement) => void)[] = [];
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: {
      async start(input, host) {
        inputs.push(input);
        hosts.push(host);
        const result = new Promise<AgentSettlement>((resolve) => exits.push(resolve));
        return { cancel: async () => {}, waitForSettlement: () => result };
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const { runId } = coordinator.startRun({ ...definition, commandId: 'start' });
  if (!runId) throw new Error('the patch fixture run did not start');
  await waitForProjection(transport, runId, (p) => p.executionOrder.length === 1);
  const firstInput = inputs[0];
  const firstHost = hosts[0];
  const finishFirst = exits[0];
  if (!firstInput || !firstHost || !finishFirst) throw new Error('the first agent did not start');
  expect(
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'patch',
      runId,
      type: 'patch',
      expectedControlRevision: 0,
      payload: {
        kind: 'execution_future',
        purpose: 'inspect',
        prompt: 'Changed investigator prompt',
      },
    }).status,
  ).toBe('applied');
  expect(
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'patch-active',
      runId,
      type: 'patch',
      expectedControlRevision: 1,
      payload: { kind: 'execution_future', purpose: 'main', prompt: 'Changed main prompt' },
    }).status,
  ).toBe('applied');
  expect(firstInput.agent.prompt).not.toBe('Changed main prompt');
  expect(firstInput.agent.prompt).not.toBe('Changed investigator prompt');
  expect(coordinator.getSnapshot(runId).projection.patches.patch?.executionIds).toEqual([]);
  const first = await firstHost.prepareModelRequest();
  await firstHost.observe({
    kind: 'model_completed',
    modelCallId: first.modelCallId,
    text: 'draft',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const spawned = await firstHost.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Read evidence' }] },
  });
  expect(spawned.ok).toBe(true);
  await waitForProjection(transport, runId, (p) => p.executionOrder.length === 2);
  const secondInput = inputs[1];
  if (!secondInput) throw new Error('the second agent did not start');
  expect(secondInput.agent.prompt).toBe('Changed investigator prompt');
  expect(
    coordinator.getSnapshot(runId).projection.modelCalls[first.modelCallId]?.configRevision,
  ).toBe(0);
  const projection = coordinator.getSnapshot(runId).projection;
  expect(projection.patches.patch?.executionIds).toEqual([secondInput.executionId]);
  expect(projection.executions[secondInput.executionId]?.configRevision).toBe(1);
  exits[1]!(await finishReply(hosts[1]!, 'New evidence'));
  if (!spawned.ok) throw new Error(spawned.error.message);
  expect(
    (await firstHost.invokeTool({ name: 'await_tasks', args: { taskIds: spawned.result.taskIds } }))
      .ok,
  ).toBe(true);
  finishFirst(await finishReply(firstHost, 'Answer'));
  expect(
    (await waitForProjection(transport, runId, (p) => ['succeeded', 'failed'].includes(p.status)))
      .status,
  ).toBe('succeeded');
});

it('patch allows only a future prompt or profile and cannot change permissions or identity', async () => {
  const s = setup();
  await waitForProjection(s.transport, s.runId, (p) => p.executionOrder.length === 1);
  for (const forbidden of [
    { allowedWorkTools: ['search'] },
    { name: 'admin' },
    { externalAgentId: 'app' },
    { allowedCollaborationTools: ['spawn_subagents'] },
  ]) {
    const receipt = s.send(
      'patch',
      { kind: 'execution_future', purpose: 'main', prompt: 'new prompt', ...forbidden },
      `forbidden_${Object.keys(forbidden).join('_')}`,
      0,
    );
    expect(receipt.error?.code).toBe('SCHEMA_INVALID');
  }
  expect(s.coordinator.getSnapshot(s.runId).projection.controlRevision).toBe(0);
  expect(
    s.send(
      'patch',
      { kind: 'execution_future', purpose: 'main', prompt: 'allowed prompt' },
      'allowed',
      0,
    ).status,
  ).toBe('applied');
  expect(s.coordinator.getSnapshot(s.runId).projection.controlRevision).toBe(1);
});

it('a parent waiting for children holds no request slot and does not delay pause at child boundaries', async () => {
  const reply = new Gate();
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({
      collaborate: true,
      turns: 1,
      script: async (input, host) => {
        if (input.purpose !== 'inspect') return null;
        const { modelCallId } = await host.prepareModelRequest();
        await host.modelRequestDispatched!(modelCallId);
        await reply.wait();
        await host.observe({
          kind: 'model_completed',
          modelCallId,
          text: 'Findings',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        return { outcome: 'succeeded', finalTextModelCallId: modelCallId };
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const runId = coordinator.startRun({ ...investigationRequest(), commandId: 'start' }).runId;
  if (!runId) throw new Error('no run');
  await waitForProjection(
    transport,
    runId,
    (p) =>
      Object.values(p.executions).some((e) => e.status === 'waiting_children') &&
      Object.keys(p.modelCalls).length === 2,
  );
  coordinator.submit({
    schemaVersion: '0.1',
    runId,
    commandId: 'pause',
    type: 'pause',
    payload: { scope: 'run' },
  });
  reply.open();
  const paused = await waitForProjection(transport, runId, (p) => p.status === 'paused');
  expect(
    Object.values(paused.executions).filter((e) => e.status === 'waiting_children'),
  ).toHaveLength(1);
  expect(Object.values(paused.executions).filter((e) => e.status === 'paused')).toHaveLength(2);
  expect(
    Object.values(paused.effects).filter(
      (e) => e.kind === 'model_request' && e.status === 'admitted',
    ),
  ).toHaveLength(0);
  coordinator.submit({
    schemaVersion: '0.1',
    runId,
    commandId: 'resume',
    type: 'resume',
    payload: { scope: 'run' },
  });
  expect((await waitForProjection(transport, runId, (p) => p.status === 'succeeded')).status).toBe(
    'succeeded',
  );
});

describe('interrupt delivery', () => {
  function interruptSetup(options: { interrupts: boolean }) {
    const store = new InMemoryRunStore();
    const hosts: AgentHost[] = [];
    const interrupts: DeliveredDirective[] = [];
    const pushed: DeliveredDirective[] = [];
    const agents: AgentAdapter = {
      async start(_input, host) {
        hosts.push(host);
        const settled = new Promise<AgentSettlement>(() => {});
        return {
          cancel: async () => {},
          waitForSettlement: () => settled,
          pushDirective: (directive) => void pushed.push(directive),
          ...(options.interrupts
            ? { interrupt: (directive: DeliveredDirective) => void interrupts.push(directive) }
            : {}),
        };
      },
    };
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents,
    });
    const transport = new InProcessTransport(coordinator);
    const definition = runRequest();
    const { runId } = coordinator.startRun({ ...definition, commandId: 'start' });
    if (!runId) throw new Error('the interrupt fixture run did not start');
    const steer = (targetExecutionId: string, commandId = 'interrupt') =>
      coordinator.submit({
        schemaVersion: '0.1',
        runId,
        commandId,
        type: 'steer',
        payload: { targetExecutionId, text: 'Stop and cite sources.', delivery: 'interrupt' },
      });
    const accepted = () =>
      store.readEvents(runId, 0).filter((event) => event.type === 'directive.accepted');
    const started = async () => {
      const p = await waitForProjection(transport, runId, (p) => p.executionOrder.length === 1);
      await vi.waitFor(() => expect(hosts).toHaveLength(1));
      const host = hosts[0];
      if (!host) throw new Error('the agent did not start');
      return { executionId: p.executionOrder[0] ?? '', host };
    };
    return { coordinator, transport, runId, interrupts, pushed, steer, accepted, store, started };
  }

  it('an interrupt is accepted, reaches the handle once, and is delivered by the next request', async () => {
    const s = interruptSetup({ interrupts: true });
    const { executionId, host } = await s.started();
    const receipt = s.steer(executionId);
    expect(receipt).toMatchObject({ status: 'queued', requestedBoundary: 'immediate' });
    expect(s.accepted().map((event) => event.payload)).toMatchObject([{ delivery: 'interrupt' }]);
    const directiveId = Object.keys(s.coordinator.getSnapshot(s.runId).projection.directives)[0];
    // The run's record keeps the delivery the directive was accepted with.
    expect(
      s.coordinator.getSnapshot(s.runId).projection.directives[directiveId ?? '']?.delivery,
    ).toBe('interrupt');
    expect(s.interrupts).toEqual([{ directiveId, text: 'Stop and cite sources.', origin: 'user' }]);
    expect(s.pushed).toEqual([]);
    // The same command sent again is the same intent: one directive, one interrupt.
    expect(s.steer(executionId)).toEqual(receipt);
    expect(s.accepted()).toHaveLength(1);
    expect(s.interrupts).toHaveLength(1);
    const permit = await host.prepareModelRequest();
    expect(permit.directives.map((d) => d.directiveId)).toEqual([directiveId]);
    await host.modelRequestDispatched?.(permit.modelCallId);
    expect(
      s.coordinator.getSnapshot(s.runId).projection.directives[directiveId ?? '']?.status,
    ).toBe('delivered');
    expect(s.coordinator.getReceipt(s.runId, 'interrupt')).toMatchObject({
      status: 'applied',
      requestedBoundary: 'immediate',
    });
  });

  it('the run projection marks a model call cut by an interrupt, and only that one', async () => {
    const s = interruptSetup({ interrupts: true });
    const { host } = await s.started();
    const usage = { inputTokens: 3, outputTokens: 1 };
    const cut = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(cut.modelCallId);
    await host.observe({
      kind: 'model_completed',
      modelCallId: cut.modelCallId,
      text: 'partial',
      usage,
      interrupted: true,
    });
    const whole = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(whole.modelCallId);
    await host.observe({
      kind: 'model_completed',
      modelCallId: whole.modelCallId,
      text: 'x',
      usage,
    });
    const calls = s.coordinator.getSnapshot(s.runId).projection.modelCalls;
    expect(calls[cut.modelCallId]?.interrupted).toBe(true);
    expect(calls[whole.modelCallId]).not.toHaveProperty('interrupted');
  });

  it('a cut call does not raise the no-progress notice; the next whole reply still does', async () => {
    const s = interruptSetup({ interrupts: true });
    const { host } = await s.started();
    const usage = { inputTokens: 3, outputTokens: 1 };
    const reply = async (interrupted: boolean) => {
      const permit = await host.prepareModelRequest();
      await host.modelRequestDispatched?.(permit.modelCallId);
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'no new evidence',
        usage,
        ...(interrupted ? { interrupted: true as const } : {}),
      });
    };
    const notices = () =>
      s.store
        .readEvents(s.runId, 0)
        .filter((e) => e.type === 'extension.ui_notified' && e.payload.key === 'no_progress');
    for (let i = 0; i < 5; i++) await reply(false);
    expect(s.coordinator.getSnapshot(s.runId).projection.progress.turns).toBe(5);
    await reply(true);
    expect(notices()).toHaveLength(0);
    await reply(false);
    expect(notices()).toHaveLength(1);
  });

  it('an adapter that cannot interrupt gets the directive as next_request, and the receipt says so', async () => {
    const s = interruptSetup({ interrupts: false });
    const { executionId, host } = await s.started();
    const receipt = s.steer(executionId);
    expect(receipt).toMatchObject({ status: 'queued', requestedBoundary: 'next_request' });
    expect(s.accepted().map((event) => event.payload)).toMatchObject([
      { delivery: 'next_request' },
    ]);
    // A lowered interrupt is recorded as the join it became.
    expect(
      Object.values(s.coordinator.getSnapshot(s.runId).projection.directives).map(
        (directive) => directive.delivery,
      ),
    ).toEqual(['next_request']);
    expect(s.pushed).toHaveLength(1);
    const permit = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(permit.modelCallId);
    expect(s.coordinator.getReceipt(s.runId, 'interrupt')).toMatchObject({
      status: 'applied',
      requestedBoundary: 'next_request',
    });
  });

  it('an interrupt for a target waiting on the person cuts nothing and rides the first request after', async () => {
    const s = interruptSetup({ interrupts: true });
    const { executionId, host } = await s.started();
    const answer = host.invokeTool({
      name: 'ask_user',
      args: { key: 'format', questions: [{ id: 'format', kind: 'text', prompt: 'Which format?' }] },
    });
    const waiting = await waitForProjection(
      s.transport,
      s.runId,
      (p) => p.executions[executionId]?.status === 'waiting_approval',
    );
    const receipt = s.steer(executionId);
    // Not lowered: the adapter can interrupt; there is just no response to cut.
    expect(receipt).toMatchObject({ status: 'queued', requestedBoundary: 'immediate' });
    expect(s.accepted().map((event) => event.payload)).toMatchObject([{ delivery: 'interrupt' }]);
    expect(s.interrupts).toEqual([]);
    expect(s.pushed).toHaveLength(1);
    const event = s.store.readEvents(s.runId, 0).find((e) => e.type === 'user_input.requested');
    if (event?.type !== 'user_input.requested') throw new Error('missing request');
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'answer',
        runId: s.runId,
        type: 'answer_user',
        expectedControlRevision: waiting.controlRevision,
        payload: {
          requestId: event.payload.requestId,
          executionId,
          attemptNo: 1,
          schemaHash: event.payload.schemaHash,
          answers: [{ questionId: 'format', text: 'A table' }],
        },
      }).status,
    ).toBe('applied');
    await answer;
    const permit = await host.prepareModelRequest();
    const directiveId = s.pushed[0]?.directiveId;
    expect(permit.directives.map((d) => d.directiveId)).toEqual([directiveId]);
    await host.modelRequestDispatched?.(permit.modelCallId);
    expect(
      s.coordinator.getSnapshot(s.runId).projection.directives[directiveId ?? '']?.status,
    ).toBe('delivered');
  });
});

describe('a runtime checkpoint and newer directives', () => {
  it("is held back by the person's newer directive, not by a host notice", async () => {
    const store = new InMemoryRunStore();
    const clock = new FakeClock();
    let host: AgentHost | undefined;
    const coordinator = new Coordinator({
      store,
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      models: {
        resolve: (profile: string) => ({
          ok: true as const,
          snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' as const },
        }),
      },
      runtimeRecovery: { confirm: async () => {} },
      agents: {
        async start(_input, started) {
          host = started;
          return { cancel: async () => {}, waitForSettlement: () => new Promise(() => {}) };
        },
      },
    });
    const runId =
      coordinator.startRun(runRequest({ commandId: 'start', mode: 'live' })).runId ?? '';
    for (let i = 0; i < 100; i++) await Promise.resolve();
    const context = { messages: [{ role: 'user', content: 'Request', timestamp: 1 }] };
    const permit = await host?.prepareModelRequest();
    await host?.modelRequestDispatched?.(permit?.modelCallId ?? '');
    await host?.observe({
      kind: 'model_completed',
      modelCallId: permit?.modelCallId ?? '',
      text: 'reply',
      usage: { inputTokens: null, outputTokens: 1 },
    });
    expect(
      await host?.checkpointContext?.({
        version: 1,
        piVersion: '1.3.0',
        runtime: 'pi-core',
        context,
        contextHash: sha256Hex(canonicalJson(context)),
      }),
    ).toBeTruthy();
    const blockers = async () => (await coordinator.runtimeCheckpoints(runId))[0]?.blockers ?? [];
    expect(await blockers()).not.toContain('newer_instruction');
    // A directive accepted after the checkpoint, recorded as the Coordinator records one.
    const accept = (origin: DirectiveOrigin, directiveId: string) => {
      const stored = store.getRun(runId);
      const last = store.readEvents(runId, 0).at(-1);
      const target = stored?.projection.executionOrder[0];
      if (!stored || !last || !target) throw new Error('run not stored');
      const event = {
        ...last,
        eventId: `evt_${directiveId}`,
        runSeq: last.runSeq + 1,
        type: 'directive.accepted',
        actor: { id: 'local_user', kind: 'user' },
        causedByEventIds: [],
        executionId: target,
        payload: {
          directiveId,
          targetExecutionId: target,
          text: 'Shorter.',
          delivery: 'next_request',
          origin,
        },
      } as RunEvent;
      store.appendEvents(runId, [event]);
      store.saveProjection(runId, applyEvent(stored.projection, event));
    };
    accept('corral', 'dir_corral');
    expect(await blockers()).not.toContain('newer_instruction');
    accept('user', 'dir_user');
    expect(await blockers()).toContain('newer_instruction');
  });
});
