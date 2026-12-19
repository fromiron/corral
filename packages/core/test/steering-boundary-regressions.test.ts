import type { AgentHost, AgentSettlement, RunCommand } from '@corral/contracts';
import { FakeClock, runRequest, SequentialIdFactory } from '@corral/testkit';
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
import { investigationRequest } from './request-fixtures.ts';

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
    agents: {
      async start(input, host) {
        hosts.set(input.executionId, host);
        const settled = new Promise<AgentSettlement>((resolve) => {
          exits.set(input.executionId, resolve);
        });
        return {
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
}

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
