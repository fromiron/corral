import type { CreateRunRequest, StartRunRequest } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { Coordinator } from '../src/coordinator.ts';
import { buildRunRequest } from '../src/execution.ts';
import { InMemoryRunStore } from '../src/store/run-store.ts';
import { InProcessTransport, waitForProjection } from '../src/transport.ts';
import { createWorkStarter } from '../src/work-start.ts';
import { request } from './request-fixtures.ts';

const original = request({ sessionId: 'session_one' });

function setup() {
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    agents: new ScriptedAgentAdapter({ turns: 1, reply: () => 'Evidence and result.' }),
  });
  const admitted: StartRunRequest[] = [];
  const starter = (block?: Gate) =>
    createWorkStarter({
      async startRun(body) {
        admitted.push(body);
        if (block) await block.wait();
        return coordinator.startRun(body);
      },
      previousStart: (id, hash, sessionId) => coordinator.startResult(id, hash, sessionId),
    });
  return { coordinator, store, starter, admitted, transport: new InProcessTransport(coordinator) };
}

describe('request admission', () => {
  it('freezes session criteria and model choices at admission', async () => {
    const { starter, coordinator, transport, admitted } = setup();
    const body: CreateRunRequest = {
      ...original,
      choice: { modelProfile: 'chosen', reasoning: { mode: 'fixed', level: 'low' } },
    };
    const criteria = ['Name the sources', 'Keep it short'];
    const start = await starter().start(body, { sessionCriteria: criteria });
    expect(start.receipt.status).toBe('applied');
    await waitForProjection(transport, start.runId!, (p) => p.status === 'succeeded');
    const snapshot = coordinator.getRunSnapshot(start.runId!)!;
    expect(snapshot.input.criteria).toEqual(criteria);
    expect(snapshot.main).toMatchObject(body.choice);
    expect(snapshot.main.allowedCollaborationTools).toContain('spawn_subagents');
    expect(snapshot.advisor).toBeUndefined();
    expect(await starter().start(body, { sessionCriteria: ['Changed'] })).toEqual(start);
    expect(admitted).toHaveLength(1);
    expect(coordinator.listRuns()).toHaveLength(1);
    expect(coordinator.getRunSnapshot(start.runId!)?.input.criteria).toEqual(criteria);
  });

  it('empty and absent criteria produce the same execution specification', async () => {
    const hashes = [];
    for (const context of [{}, { sessionCriteria: [] }]) {
      const { starter, coordinator } = setup();
      const { runId } = await starter().start(original, context);
      hashes.push(coordinator.getRunSnapshot(runId!)?.specHash);
    }
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[1]).toBe(hashes[0]);
  });

  it('requires a managed model for independent review, even when the main choice is external', async () => {
    const { starter, admitted } = setup();
    const body: CreateRunRequest = {
      ...original,
      choice: { modelProfile: 'external', externalAgent: { agentId: 'agent_external' } },
      reviewer: { modelProfile: 'external', externalAgent: { agentId: 'agent_external' } },
    };
    expect(await starter().prepare(body)).toMatchObject({
      ready: false,
      problems: [{ field: 'reviewer', code: 'CAPABILITY_DENIED' }],
    });
    expect((await starter().start(body)).receipt.error?.code).toBe('CAPABILITY_DENIED');
    expect(await starter().prepare({ ...body, reviewer: { modelProfile: 'managed' } })).toEqual({
      ready: true,
      problems: [],
    });
    expect(admitted).toHaveLength(0);
  });

  it('coalesces pending duplicates and rejects a different model or prompt for the same command', async () => {
    const { starter, admitted, coordinator } = setup();
    const block = new Gate();
    const workflow = starter(block);
    const first = workflow.start(original);
    const again = workflow.start({ ...original });
    try {
      for (const changed of [
        { ...original, brief: 'Changed request' },
        { ...original, choice: { modelProfile: 'other' } },
      ]) {
        expect(await workflow.start(changed)).toMatchObject({
          runId: null,
          receipt: { error: { code: 'IDEMPOTENCY_CONFLICT' } },
        });
      }
      expect(admitted).toHaveLength(1);
      expect(coordinator.listRuns()).toHaveLength(0);
    } finally {
      block.open();
    }
    const a = await first;
    expect(a.runId).toBeTruthy();
    expect(await again).toEqual(a);
    expect(coordinator.listRuns()).toHaveLength(1);
  });

  it('rejects changed completed requests after the starter is recreated', async () => {
    const { starter, admitted, transport } = setup();
    const first = await starter().start(original);
    await waitForProjection(transport, first.runId!, (p) => p.status === 'succeeded');
    expect(await starter().start(original)).toEqual(first);
    const changes: Partial<CreateRunRequest>[] = [
      { sessionId: 'session_two' },
      { brief: 'Do a different task.' },
      { mode: 'live' },
      { choice: { modelProfile: 'model-b' } },
      { references: [{ kind: 'file', path: 'other.ts' }] },
      { userApproval: true },
      { checkIds: ['login'] },
    ];
    for (const patch of changes) {
      expect(await starter().start({ ...original, ...patch })).toMatchObject({
        runId: null,
        receipt: { error: { code: 'IDEMPOTENCY_CONFLICT' } },
      });
    }
    expect(admitted).toHaveLength(1);
  });

  it('preserves idempotency for a recorded refusal without a run snapshot', async () => {
    const { starter, admitted } = setup();
    const body: CreateRunRequest = {
      ...original,
      references: [{ kind: 'run', runId: 'run_missing' }],
    };
    const first = await starter().start(body);
    expect(first).toMatchObject({ runId: null, receipt: { error: { code: 'TARGET_NOT_FOUND' } } });
    expect(await starter().start(body)).toEqual(first);
    const changed = await starter().start({ ...body, brief: 'Changed request' });
    expect(changed.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(admitted).toHaveLength(1);
  });
});

describe('cancellation before admission', () => {
  it('does not start an already cancelled request and forwards a late cancellation to the adapter', async () => {
    const { starter, admitted } = setup();
    await expect(starter().start(original, { signal: { aborted: true } })).rejects.toThrow(
      'cancelled',
    );
    expect(admitted).toHaveLength(0);
    const signal = { aborted: false };
    const pending = createWorkStarter({
      async startRun(_, received) {
        await Promise.resolve();
        if (received?.aborted) throw new Error('cancelled during admission');
        throw new Error('unexpected start');
      },
    }).start(original, { signal });
    signal.aborted = true;
    await expect(pending).rejects.toThrow('cancelled during admission');
  });

  it('the final admission respects a durable cancellation and its session', async () => {
    const { coordinator, starter } = setup();
    const stopped = coordinator.cancelStart(original.commandId, original.sessionId!);
    expect(stopped.receipt.status).toBe('cancelled');
    expect(coordinator.cancelStart(original.commandId, original.sessionId!)).toEqual(stopped);
    const start = buildRunRequest(original);
    expect(coordinator.startRun(start)).toEqual(stopped);
    expect(await starter().start(original)).toEqual(stopped);
    expect(coordinator.startRun({ ...start, sessionId: 'session_other' }).receipt.error?.code).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
    expect(
      (await starter().start({ ...original, sessionId: 'session_other' })).receipt.error?.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
    expect(coordinator.listRuns()).toHaveLength(0);
  });

  it('a failed cancellation write is not acknowledged as cancelled', () => {
    const { store, coordinator } = setup();
    store.putCommand = () => {
      throw new Error('test write failure');
    };
    const result = coordinator.cancelStart('cmd_cancel_storage', 'session_one');
    expect(result.receipt.status).toBe('rejected');
    expect(result.receipt.error?.code).toBe('STORAGE_UNAVAILABLE');
    expect(coordinator.admitting).toBe(false);
    expect(coordinator.hasStartCommand('cmd_cancel_storage')).toBe(false);
  });
});

it('keeps ordinary chat autonomous and applies only explicit one-request instructions', () => {
  const ctx = { workspace: { mode: 'copy' as const }, commandTools: true };
  const plain = buildRunRequest(request({ brief: 'Review a change.' }), ctx);
  const plan = buildRunRequest(request({ brief: '/plan Review a change.' }), ctx);
  const persistent = buildRunRequest(request({ brief: '/persistent Review a change.' }), ctx);
  const next = buildRunRequest(request({ brief: 'Apply it.' }), ctx);
  expect(plan.main.prompt).toMatch(/propose a plan/i);
  expect(persistent.main.prompt).toMatch(/persist/i);
  expect(next.main.prompt).toBe(plain.main.prompt);
  expect(plain.main.allowedCollaborationTools).toContain('spawn_subagents');
  for (const work of [plain, plan, persistent, next]) {
    expect(work.main.allowedWorkTools).toEqual(plain.main.allowedWorkTools);
    expect(work.main.allowedWorkTools).toContain('run_command');
    expect(work.advisor).toBeUndefined();
    expect(work.reviewer).toBeUndefined();
  }
});
