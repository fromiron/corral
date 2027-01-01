import type { AgentHost, AgentSettlement, RunCommand } from '@corral/contracts';
import { FakeClock, runRequest, SequentialIdFactory } from '@corral/testkit';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { expect, it } from 'vitest';
import type { AdmissionConfig } from '../src/index.ts';
import {
  applyEvent,
  Coordinator,
  emptyProjection,
  InMemoryRunStore,
  InProcessTransport,
  waitForProjection,
} from '../src/index.ts';
import { NO_PROGRESS_APPROVAL } from './no-progress-gate.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Missing test fixture');
  return value;
}

async function drain() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

function controlled(definition = runRequest(), admission?: AdmissionConfig) {
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  const hosts = new Map<string, AgentHost>();
  const exits = new Map<string, (result: AgentSettlement) => void>();
  const coordinator = new Coordinator({
    ...(admission ? { admission } : {}),
    store,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'mock' },
      }),
    },
    agents: {
      async start(input, host) {
        hosts.set(input.executionId, host);
        const settled = new Promise<AgentSettlement>((resolve) => {
          exits.set(input.executionId, resolve);
        });
        return {
          interrupt: () => {},
          cancel: async () => required(exits.get(input.executionId))({ outcome: 'cancelled' }),
          waitForSettlement: () => settled,
        };
      },
    },
  });
  const runId = required(coordinator.startRun({ ...definition, commandId: 'start' }).runId);
  const projection = () => coordinator.getSnapshot(runId).projection;
  const send = (type: RunCommand['type'], payload: unknown, commandId: string = type) =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId,
      runId,
      type,
      payload,
      expectedControlRevision: projection().controlRevision,
    } as RunCommand);
  return { coordinator, runId, store, hosts, exits, projection, send };
}

async function completeRequest(host: AgentHost) {
  const permit = await host.prepareModelRequest();
  await host.modelRequestDispatched?.(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'Still working',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  return permit;
}

async function replyWithState(host: AgentHost, text: string) {
  const { text: state, hash } = required(host.protectedContext?.());
  const bytes = utf8ToBytes(state).length;
  const reply = await finishReply(host, text, {
    purpose: 'turn',
    runtime: 'pi-core',
    contextHash: hash,
    contextBytes: bytes,
    directiveIds: [],
    sections: [{ name: 'corral_state', source: 'corral', hash, bytes }],
  });
  return { reply, state };
}

it.each(['parallel', 'items', 'wait'])(
  'an interrupt releases only the targeted parent and resumes the same %s work',
  async (mode) => {
    const s = controlled(investigationRequest());
    await drain();
    const parentId = required(s.projection().executionOrder[0]);
    const parent = required(s.hosts.get(parentId));
    const spawned = parent.invokeTool({
      name: 'spawn_subagents',
      args: {
        ...(mode === 'parallel' ? {} : { mode }),
        tasks: mode === 'items' ? [{ brief: 'First' }, { brief: 'Second' }] : [{ brief: 'First' }],
      },
    });
    await drain();
    expect(s.projection().executionOrder).toHaveLength(2);
    const child = required(s.projection().executions[required(s.projection().executionOrder[1])]);
    const waiting =
      mode === 'parallel'
        ? parent.invokeTool({ name: 'await_tasks', args: { taskIds: [child.taskId] } })
        : spawned;
    await drain();
    const status = () => s.projection().executions[parentId]?.status;
    expect(status()).toBe('waiting_children');
    s.send(
      'steer',
      { targetExecutionId: parentId, delivery: 'next_request', text: 'First note' },
      'note',
    );
    s.send(
      'steer',
      { targetExecutionId: child.executionId, delivery: 'interrupt', text: 'Child only' },
      'child',
    );
    await drain();
    expect(status()).toBe('waiting_children');
    const steer = { targetExecutionId: parentId, delivery: 'interrupt', text: 'Change course now' };
    expect(s.send('steer', steer).requestedBoundary).toBe('immediate');
    await drain();
    expect(status()).toBe('active');
    expect(await waiting).toMatchObject({
      ok: true,
      result: {
        interrupted: true,
        tasks: [{ taskId: child.taskId, artifactVersionIds: [] }],
        ...(mode === 'items' ? { remaining: 1 } : {}),
      },
    });
    expect(s.hosts.size).toBe(2);
    const next = await completeRequest(parent);
    expect(next.directives.map((d) => d.text)).toEqual(['First note', 'Change course now']);
    const resumed = parent.invokeTool({ name: 'await_tasks', args: { taskIds: [child.taskId] } });
    await drain();
    expect(status()).toBe('waiting_children');
    const finish = async (id: string) => {
      required(s.exits.get(id))(await finishReply(required(s.hosts.get(id)), 'Finished.'));
      await drain();
    };
    await finish(child.executionId);
    if (mode === 'items') await finish(required(s.projection().executionOrder[2]));
    expect(await resumed).toMatchObject({
      ok: true,
      result: {
        tasks: Array.from({ length: mode === 'items' ? 2 : 1 }, () => ({ status: 'completed' })),
      },
    });
    await finish(parentId);
    expect(s.projection().status).toBe('succeeded');
    expect(s.hosts.size).toBe(mode === 'items' ? 3 : 2);
  },
);

it('keeps an items-only parent waiting when it cannot start a separate wait', async () => {
  const definition = investigationRequest();
  definition.main.allowedCollaborationTools = ['spawn_subagents'];
  const s = controlled(definition);
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  const batch = parent.invokeTool({
    name: 'spawn_subagents',
    args: { mode: 'items', tasks: [{ brief: 'First' }, { brief: 'Second' }] },
  });
  await drain();
  const receipt = s.send('steer', {
    targetExecutionId: parentId,
    delivery: 'interrupt',
    text: 'New note',
  });
  await drain();
  expect(receipt.requestedBoundary).toBe('next_request');
  expect(s.projection().executions[parentId]?.status).toBe('waiting_children');
  for (const index of [1, 2]) {
    const id = required(s.projection().executionOrder[index]);
    const worker = required(s.hosts.get(id));
    required(s.exits.get(id))(await finishReply(worker, 'Item complete'));
    await drain();
  }
  expect(await batch).toMatchObject({ ok: true, result: { remaining: 0 } });
  expect((await completeRequest(parent)).directives.map((d) => d.text)).toEqual(['New note']);
  required(s.exits.get(parentId))(await finishReply(parent, 'Done'));
  await drain();
  expect(s.projection().status).toBe('succeeded');
});

it('rejects a reply written before a delegation even after its result was collected', async () => {
  const s = controlled(investigationRequest());
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  const old = await finishReply(parent, 'Before delegation.');
  const joined = parent.invokeTool({
    name: 'spawn_subagents',
    args: { mode: 'wait', tasks: [{ brief: 'New evidence' }] },
  });
  await drain();
  const id = required(s.projection().executionOrder[1]);
  required(s.exits.get(id))(await finishReply(required(s.hosts.get(id)), 'New finding.'));
  expect(await joined).toMatchObject({ ok: true, result: { tasks: [{ status: 'completed' }] } });
  required(s.exits.get(parentId))(old);
  await drain();
  expect(s.projection().status).toBe('failed');
  expect(s.projection().output).toBeNull();
});

it('does not publish an adapter settlement that skipped a delegated result', async () => {
  const s = controlled(investigationRequest());
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  await parent.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Count entries' }] },
  });
  await drain();
  required(s.exits.get(parentId))(await finishReply(parent, 'Premature result.'));
  await drain();
  expect(s.projection().status).toBe('failed');
  expect(Object.values(s.projection().artifacts)).toEqual([]);
  expect(Object.values(s.projection().executions).find((e) => e.depth === 1)?.status).toBe(
    'cancelled',
  );
});

it('collects only the outstanding result without entering a wait for finished tasks', async () => {
  const s = controlled(investigationRequest({ mode: 'live' }));
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  await parent.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'First' }, { brief: 'Second' }] },
  });
  await drain();
  const [first, second] = s
    .projection()
    .executionOrder.slice(1)
    .map((id) => required(s.projection().executions[id]));
  if (!first || !second) throw new Error('Missing children');
  for (const child of [first, second]) {
    const worker = required(s.hosts.get(child.executionId));
    required(s.exits.get(child.executionId))(
      await finishReply(worker, 'Private investigation body'),
    );
  }
  await drain();
  const seen = await parent.invokeTool({ name: 'await_tasks', args: { taskIds: [first.taskId] } });
  expect(seen).toMatchObject({ ok: true, result: { tasks: [{ status: 'completed' }] } });
  const attempt = await completeRequest(parent);
  const wait = required(parent.awaitDelegations);
  await expect(wait('wrong_call')).rejects.toThrow();
  await wait(attempt.modelCallId);
  await expect(wait(attempt.modelCallId)).rejects.toThrow();
  const { reply, state } = await replyWithState(parent, 'Both received');
  expect(JSON.parse(state).delegatedTasks).toEqual(
    [first, second].map(({ taskId }) => ({
      taskId,
      status: 'completed',
      artifactVersionIds: s.projection().tasks[taskId]?.submittedArtifactVersionIds,
    })),
  );
  expect(
    s.store
      .readEvents(s.runId, 0)
      .flatMap((event) =>
        event.type === 'tool.requested' && event.payload.name === 'await_tasks'
          ? [{ actor: event.actor.kind, taskIds: event.payload.validatedArgs.taskIds }]
          : [],
      ),
  ).toEqual([
    { actor: 'agent', taskIds: [first.taskId] },
    { actor: 'runtime', taskIds: [second.taskId] },
  ]);
  expect(state).not.toContain('Private investigation body');
  required(s.exits.get(parentId))(reply);
  await drain();
  expect(s.projection().status).toBe('succeeded');
  expect(
    s.store
      .readEvents(s.runId, 0)
      .filter(
        (event) =>
          event.type === 'execution.state_changed' && event.payload.to === 'waiting_children',
      ),
  ).toEqual([]);
});

it('keeps both stopped investigations in the parent context across separate wakes', async () => {
  const s = controlled(investigationRequest({ mode: 'live' }));
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  const stopped = [];
  for (const brief of ['First', 'Second']) {
    await parent.invokeTool({ name: 'spawn_subagents', args: { tasks: [{ brief }] } });
    await drain();
    const child = required(
      s.projection().executions[required(s.projection().executionOrder.at(-1))],
    );
    const { executionId, taskId, attemptNo } = child;
    stopped.push({ executionId, taskId, attemptNo });
    const candidate = await completeRequest(parent);
    const waiting = required(parent.awaitDelegations)(candidate.modelCallId);
    await drain();
    required(s.exits.get(executionId))({
      outcome: 'failed',
      interruption: { kind: 'adapter_worker_lost' },
    });
    await waiting;
  }
  const { reply, state } = await replyWithState(parent, 'Neither check finished.');
  const context = JSON.parse(state);
  expect(context.delegatedTasks).toEqual(
    stopped.map(({ taskId }) => ({
      taskId,
      status: 'failed',
      artifactVersionIds: [],
    })),
  );
  expect(context.background_stopped.children).toEqual(stopped);
  required(s.exits.get(parentId))(reply);
  await drain();
  expect(s.projection().status).toBe('succeeded');
});

it('a confirmed cancelled child stays terminal across pause and resume', async () => {
  const s = controlled(investigationRequest());
  await drain();
  const parentId = required(s.projection().executionOrder[0]);
  const parent = required(s.hosts.get(parentId));
  await parent.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Required work' }] },
  });
  await drain();
  const child = required(Object.values(s.projection().executions).find((e) => e.depth === 1));
  const waiting = parent.invokeTool({ name: 'await_tasks', args: { taskIds: [child.taskId] } });
  await drain();
  s.send('cancel', {
    scope: { kind: 'execution', executionId: child.executionId },
    reason: 'Stop',
  });
  await drain();
  s.send('pause', { scope: 'run' });
  const parentBoundary = parent.prepareModelRequest().catch(() => null);
  await waitForProjection(
    new InProcessTransport(s.coordinator),
    s.runId,
    (p) => p.status === 'paused',
  );
  s.send('resume', { scope: 'run' });
  await parentBoundary;
  expect(s.projection().status).toBe('running');
  expect(s.hosts.size).toBe(2);
  expect(s.projection().tasks[child.taskId]?.status).toBe('cancelled');
  s.send('cancel', { scope: { kind: 'run' }, reason: 'Cleanup' }, 'cleanup');
  await waiting;
});

it('cancelling a child while paused preserves the user pause', async () => {
  const s = controlled(investigationRequest());
  await drain();
  const parent = required(s.hosts.get(required(s.projection().executionOrder[0])));
  await parent.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Required work' }] },
  });
  await drain();
  const child = required(Object.values(s.projection().executions).find((e) => e.depth === 1));
  const waiting = parent.invokeTool({ name: 'await_tasks', args: { taskIds: [child.taskId] } });
  await drain();
  s.send('pause', { scope: 'run' });
  const blocked = required(s.hosts.get(child.executionId))
    .prepareModelRequest()
    .catch(() => null);
  await drain();
  expect(s.projection().status).toBe('paused');
  s.send('cancel', {
    scope: { kind: 'execution', executionId: child.executionId },
    reason: 'Stop',
  });
  await blocked;
  await drain();
  expect(s.projection().status).toBe('paused');
  expect(s.projection().tasks[child.taskId]?.status).toBe('cancelled');
  s.send('cancel', { scope: { kind: 'run' }, reason: 'Cleanup' }, 'cleanup');
  await waiting;
});

it('a request failure during pause is retained until resume', async () => {
  const s = controlled();
  await drain();
  const executionId = required(s.projection().executionOrder[0]);
  await required(s.hosts.get(executionId)).prepareModelRequest();
  s.send('pause', { scope: 'run' });
  required(s.exits.get(executionId))({ outcome: 'failed', error: 'Provider failure' });
  await drain();
  expect(s.projection().status).toBe('paused');
  s.send('resume', { scope: 'run' });
  await drain();
  expect(s.projection().status).toBe('failed');
  expect(s.projection().statusReason).toContain('execution_failed');
  expect(s.hosts.size).toBe(1);
});

it('no-progress approval is a safe pause boundary without approving it', async () => {
  const s = controlled(undefined, NO_PROGRESS_APPROVAL);
  await drain();
  const host = required(s.hosts.get(required(s.projection().executionOrder[0])));
  for (let i = 0; i < 6; i++) await completeRequest(host);
  const blocked = host.prepareModelRequest().catch(() => null);
  await drain();
  const approval = required(Object.values(s.projection().approvals)[0]);
  s.send('pause', { scope: 'run' });
  await drain();
  expect(s.projection().status).toBe('paused');
  expect(s.projection().approvals[approval.approvalId]?.status).toBe('pending');
  s.send('resume', { scope: 'run' });
  expect(s.projection().status).toBe('awaiting_user');
  expect(Object.keys(s.projection().modelCalls)).toHaveLength(6);
  s.send('resolve_approval', {
    approvalId: approval.approvalId,
    subjectVersionId: required(approval.subjectVersionIds[0]),
    decision: 'approve',
  });
  expect(await blocked).not.toBeNull();
  expect(Object.keys(s.projection().modelCalls)).toHaveLength(7);
  s.send('cancel', { scope: { kind: 'run' }, reason: 'Cleanup' });
});

it('recovery closes open questions and invalidates approvals exactly once', async () => {
  const s = controlled(investigationRequest(), NO_PROGRESS_APPROVAL);
  await drain();
  const responder = required(s.hosts.get(required(s.projection().executionOrder[0])));
  expect(
    (
      await responder.invokeTool({
        name: 'spawn_subagents',
        args: { tasks: [{ brief: 'Check evidence' }] },
      })
    ).ok,
  ).toBe(true);
  await drain();
  const child = required(s.hosts.get(required(s.projection().executionOrder[1])));
  void child.invokeTool({ name: 'ask', args: { body: 'Evidence?' } });
  await drain();
  const question = required(Object.values(s.projection().questions)[0]);
  for (let i = 0; i < 6; i++) await completeRequest(responder);
  void responder.prepareModelRequest();
  await drain();
  const approval = required(Object.values(s.projection().approvals)[0]);
  let starts = 0;
  const recover = (suffix: string) =>
    new Coordinator({
      admission: NO_PROGRESS_APPROVAL,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(suffix),
      store: s.store,
      sessionId: `backend_${suffix}`,
      agents: {
        async start() {
          starts++;
          throw new Error('Recovery must not start an execution');
        },
      },
    });
  const recovered = recover('b');
  const projection = recovered.getSnapshot(s.runId).projection;
  expect(projection.status).toBe('interrupted');
  expect(projection.questions[question.questionId]?.status).toBe('cancelled');
  expect(projection.approvals[approval.approvalId]?.status).toBe('stale');
  expect(
    recovered.submit({
      schemaVersion: '0.1',
      commandId: 'late_approval',
      runId: s.runId,
      type: 'resolve_approval',
      expectedControlRevision: projection.controlRevision,
      payload: {
        approvalId: approval.approvalId,
        subjectVersionId: required(approval.subjectVersionIds[0]),
        decision: 'approve',
      },
    }).error?.code,
  ).toBe('APPROVAL_STALE');
  const events = s.store.readEvents(s.runId, 0);
  expect(events.reduce(applyEvent, emptyProjection(s.runId))).toEqual(projection);
  recover('c');
  await drain();
  expect(starts).toBe(0);
  expect(s.store.readEvents(s.runId, 0)).toEqual(events);
});
