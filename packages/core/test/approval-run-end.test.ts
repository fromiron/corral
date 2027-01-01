import type {
  AgentHost,
  AgentSettlement,
  AgentStartInput,
  RunCommand,
  RunEvent,
  StartRunRequest,
} from '@corral/contracts';
import { FakeClock, runRequest, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import type { AdmissionConfig } from '../src/index.ts';
import {
  applyEvent,
  Coordinator,
  emptyProjection,
  InMemoryRunStore,
  type RunProjection,
  SPEC_HARD_CAPS,
} from '../src/index.ts';
import { NO_PROGRESS_APPROVAL } from './no-progress-gate.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

// When a run ends (succeeded, failed, cancelled), the runtime closes every approval still
// waiting, whatever its kind (api-contract, "구현에서 정한 검토·승인 규칙").

/** A store that keeps each commit's events together, to see what one commit held. */
class CommitStore extends InMemoryRunStore {
  commits: RunEvent[][] = [];
  override appendEvents(runId: string, events: readonly RunEvent[]) {
    this.commits.push([...events]);
    super.appendEvents(runId, events);
  }
}

async function drain() {
  for (let i = 0; i < 200; i++) await Promise.resolve();
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing value');
  return value;
}

const pendingOf = (p: RunProjection) =>
  Object.values(p.approvals).filter((a) => a.status === 'pending');
const resolvedOf = (events: readonly RunEvent[]) =>
  events.flatMap((e) => (e.type === 'approval.resolved' ? [e] : []));

/** Each approval was closed at most once, and none waits after the end. */
function closedOnce(events: readonly RunEvent[], projection: RunProjection) {
  const ids = resolvedOf(events).map((e) => e.payload.approvalId);
  expect(ids).toEqual([...new Set(ids)]);
  expect(pendingOf(projection)).toEqual([]);
}

/** The runtime's closing of one approval, as recorded. */
function closing(events: readonly RunEvent[], approvalId: string) {
  const found = resolvedOf(events).filter((e) => e.payload.approvalId === approvalId);
  expect(found).toHaveLength(1);
  return required(found[0]);
}

/** The approvals closed in the commit that ends the run, before its state change. */
function closedInEndingCommit(store: CommitStore, to: string, approvalIds: string[]) {
  const commit = required(
    store.commits.find((events) =>
      events.some((e) => e.type === 'run.state_changed' && e.payload.to === to),
    ),
  );
  const end = commit.findIndex((e) => e.type === 'run.state_changed' && e.payload.to === to);
  for (const approvalId of approvalIds) {
    const at = commit.findIndex(
      (e) => e.type === 'approval.resolved' && e.payload.approvalId === approvalId,
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(end);
  }
}

/** A projection read again from the events alone is the one the Coordinator kept. */
function replays(store: InMemoryRunStore, runId: string, projection: RunProjection) {
  const events = store.readEvents(runId, 0);
  const again = events.reduce(applyEvent, emptyProjection(runId));
  expect(again.approvals).toEqual(projection.approvals);
  expect(again.status).toBe(projection.status);
}

// ── a run driven by hand: each worker's requests, tools and end ─────────────

function manual(
  definition: StartRunRequest = runRequest(),
  options: {
    cancelSettles?: boolean;
    admission?: AdmissionConfig;
  } = {},
) {
  const store = new CommitStore();
  const clock = new FakeClock();
  const hosts: AgentHost[] = [];
  const inputs: AgentStartInput[] = [];
  const exits: ((result: AgentSettlement) => void)[] = [];
  const coordinator = new Coordinator({
    ...(options.admission ? { admission: options.admission } : {}),
    store,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    policy: SPEC_HARD_CAPS,
    agents: {
      async start(input, host) {
        hosts.push(host);
        inputs.push(input);
        const settled = new Promise<AgentSettlement>((resolve) => exits.push(resolve));
        const index = exits.length - 1;
        return {
          cancel: async () => {
            if (options.cancelSettles !== false) exits[index]?.({ outcome: 'cancelled' });
          },
          waitForSettlement: () => settled,
        };
      },
    },
  });
  const runId = required(coordinator.startRun(definition).runId);
  const projection = () => coordinator.getSnapshot(runId).projection;
  const send = (type: RunCommand['type'], payload: unknown, commandId: string) =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId,
      runId,
      type,
      payload,
      expectedControlRevision: projection().controlRevision,
    } as RunCommand);
  const events = () => store.readEvents(runId, 0);
  const answer = (
    approval: { approvalId: string; subjectVersionIds: string[] },
    decision: 'approve' | 'reject',
    commandId: string,
  ) =>
    send(
      'resolve_approval',
      {
        approvalId: approval.approvalId,
        decision,
        subjectVersionId: approval.subjectVersionIds[0],
      },
      commandId,
    );
  return {
    coordinator,
    store,
    clock,
    hosts,
    inputs,
    exits,
    runId,
    projection,
    send,
    events,
    answer,
  };
}
type Manual = ReturnType<typeof manual>;

/** Six replies without progress, then a request that waits on the person. */
async function stall(s: Manual, host: AgentHost) {
  for (let i = 0; i < 6; i++) {
    const permit = await host.prepareModelRequest();
    await host.observe({
      kind: 'model_completed',
      modelCallId: permit.modelCallId,
      text: 'reply',
      usage: { inputTokens: null, outputTokens: 1 },
    });
  }
  return waiting(s, host);
}

/** A request that waits; how it ended, once it does. */
async function waiting(s: Manual, host: AgentHost) {
  const state = { ended: null as 'permitted' | 'stopped' | null };
  const promise = host.prepareModelRequest().then(
    () => {
      state.ended = 'permitted';
    },
    () => {
      state.ended = 'stopped';
    },
  );
  await drain();
  expect(pendingOf(s.projection()).map((a) => a.limit?.kind)).toEqual(['no_progress']);
  return { promise, state };
}

async function spawnHelper(s: Manual) {
  const parent = required(s.hosts[0]);
  await parent.invokeTool({
    name: 'spawn_subagents',
    args: { tasks: [{ brief: 'Part' }] },
  });
  await drain();
  return { parent, child: required(s.hosts[1]), childId: required(s.inputs[1]).executionId };
}

it('closes a waiting approval in the same commit that fails the run', async () => {
  const s = manual(runRequest(), { admission: NO_PROGRESS_APPROVAL });
  await drain();
  const pending = await stall(s, required(s.hosts[0]));
  const approval = required(pendingOf(s.projection())[0]);
  s.exits[0]!({ outcome: 'failed', error: 'worker crashed' });
  await pending.promise;
  await drain();
  const final = s.projection();
  expect(final.status).toBe('failed');
  expect(pending.state.ended).toBe('stopped');
  closedOnce(s.events(), final);
  expect(closing(s.events(), approval.approvalId).payload).toMatchObject({
    decision: 'reject',
    actor: 'coordinator',
    reason: 'execution_ended',
  });
  closedInEndingCommit(s.store, 'failed', [approval.approvalId]);
  replays(s.store, s.runId, final);
});

describe('approvals a run ends with', () => {
  it('closes a no-progress approval asked again after a criteria change, when the run is cancelled', async () => {
    const s = manual(runRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const writer = required(s.hosts[0]);
    const { promise } = await stall(s, writer);
    const [first] = pendingOf(s.projection());
    const criteria = required(s.projection().currentCriteriaVersionId);
    expect(
      s.send(
        'patch',
        { kind: 'criteria', baseCriteriaVersionId: criteria, criteria: ['New bar.'] },
        'crit',
      ).status,
    ).toBe('applied');
    const [again] = pendingOf(s.projection());
    expect(again).toMatchObject({ kind: 'user_action' });
    expect(again?.limit).toBeUndefined();
    expect(s.projection().approvals[first?.approvalId ?? '']?.status).toBe('stale');
    s.send('cancel', { scope: { kind: 'run' }, reason: 'stop' }, 'cancel');
    await promise;
    await drain();
    const final = s.projection();
    expect(final.status).toBe('cancelled');
    closedOnce(s.events(), final);
    expect(closing(s.events(), required(again).approvalId).payload.reason).toBe('cancelled');
    const confirmed = s.events().findIndex((e) => e.type === 'cancel.confirmed');
    expect(
      s
        .events()
        .findIndex(
          (e) => e.type === 'approval.resolved' && e.payload.approvalId === again?.approvalId,
        ),
    ).toBeLessThan(confirmed);
    replays(s.store, s.runId, final);
  });

  it('closes the pending approval when a parent exits without collecting its child', async () => {
    const s = manual(investigationRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { parent, child } = await spawnHelper(s);
    const { modelCallId } = await parent.prepareModelRequest();
    await parent.modelRequestDispatched!(modelCallId);
    const childWait = await stall(s, child);
    const [approval] = pendingOf(s.projection());
    await parent.observe({
      kind: 'model_completed',
      modelCallId,
      text: 'Reply',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    s.exits[0]!({ outcome: 'succeeded', finalTextModelCallId: modelCallId });
    await drain();
    const final = s.projection();
    expect(final.status).toBe('failed');
    expect(final.output).toBeNull();
    closedOnce(s.events(), final);
    closedInEndingCommit(s.store, 'failed', [required(approval).approvalId]);
    await childWait.promise;
    expect(childWait.state.ended).toBe('stopped');
    expect(s.answer(required(approval), 'approve', 'late').error?.code).toBe('APPROVAL_STALE');
    replays(s.store, s.runId, final);
  });

  it('closes a child’s pending approval when its parent collects both results and succeeds', async () => {
    const s = manual(investigationRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { parent, child, childId } = await spawnHelper(s);
    await parent.invokeTool({
      name: 'spawn_subagents',
      args: { tasks: [{ brief: 'Independent check' }] },
    });
    await drain();
    const other = required(s.hosts[2]);
    const { modelCallId } = await other.prepareModelRequest();
    await required(other.modelRequestDispatched)(modelCallId);
    const childWait = await stall(s, child);
    const [approval] = pendingOf(s.projection());
    s.send(
      'cancel',
      { scope: { kind: 'execution', executionId: childId }, reason: 'Stop' },
      'stop',
    );
    await other.observe({
      kind: 'model_completed',
      modelCallId,
      text: 'New evidence',
      usage: { inputTokens: 1, outputTokens: 2 },
    });
    required(s.exits[2])({ outcome: 'succeeded', finalTextModelCallId: modelCallId });
    const collected = await parent.invokeTool({
      name: 'await_tasks',
      args: { taskIds: s.inputs.slice(1).map((input) => input.taskId) },
    });
    expect(collected).toMatchObject({
      ok: true,
      result: { tasks: [{ status: 'cancelled' }, { status: 'completed' }] },
    });
    expect(pendingOf(s.projection())).toEqual([approval]);
    required(s.exits[0])(await finishReply(parent, 'One check completed.'));
    await drain();
    const final = s.projection();
    expect(final.status).toBe('succeeded');
    closedOnce(s.events(), final);
    expect(closing(s.events(), required(approval).approvalId).payload).toMatchObject({
      decision: 'reject',
      reason: 'execution_ended',
    });
    closedInEndingCommit(s.store, 'succeeded', [required(approval).approvalId]);
    // The stopped child's request was told no, once.
    await childWait.promise;
    expect(childWait.state.ended).toBe('stopped');
    // Too late to answer: the approval is closed, and says so.
    expect(final.approvals[required(approval).approvalId]?.status).toBe('rejected');
    const late = s.answer(required(approval), 'approve', 'late');
    expect(late.error?.code).toBe('APPROVAL_STALE');
    replays(s.store, s.runId, final);
  });

  it('closes each approval once when a run cancelled while paused ends', async () => {
    const s = manual(runRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { promise } = await stall(s, required(s.hosts[0]));
    const [approval] = pendingOf(s.projection());
    s.send('pause', { scope: 'run' }, 'pause');
    await drain();
    s.send('cancel', { scope: { kind: 'run' }, reason: 'stop' }, 'cancel');
    await promise;
    await drain();
    const final = s.projection();
    expect(final.status).toBe('cancelled');
    closedOnce(s.events(), final);
    expect(closing(s.events(), required(approval).approvalId).payload.reason).toBe('cancelled');
  });

  it('closes each approval once when a cancelled run cannot confirm its end and fails', async () => {
    const s = manual(runRequest(), {
      cancelSettles: false,
      admission: NO_PROGRESS_APPROVAL,
    });
    await drain();
    const { promise } = await stall(s, required(s.hosts[0]));
    const [approval] = pendingOf(s.projection());
    s.send('cancel', { scope: { kind: 'run' }, reason: 'stop' }, 'cancel');
    await promise;
    s.clock.advance(10_000);
    await drain();
    const final = s.projection();
    expect(final.status).toBe('failed');
    expect(final.statusReason).toBe('termination_unconfirmed');
    closedOnce(s.events(), final);
    expect(closing(s.events(), required(approval).approvalId).payload.reason).toBe('cancelled');
  });

  it('refuses an answer sent after the cancel request and before its confirmation', async () => {
    const s = manual(runRequest(), {
      cancelSettles: false,
      admission: NO_PROGRESS_APPROVAL,
    });
    await drain();
    const { promise } = await stall(s, required(s.hosts[0]));
    const [approval] = pendingOf(s.projection());
    s.send('cancel', { scope: { kind: 'run' }, reason: 'stop' }, 'cancel');
    expect(s.projection().status).toBe('cancelling');
    // The person's own cancel says so while it stops the run, and after.
    expect(s.projection().statusReason).toBe('cancel_requested');
    expect(s.events().some((e) => e.type === 'cancel.confirmed')).toBe(false);
    // Closed at the request, not at the confirmation.
    expect(s.projection().approvals[required(approval).approvalId]?.status).toBe('rejected');
    expect(s.answer(required(approval), 'approve', 'late').error?.code).toBe('APPROVAL_STALE');
    await promise;
    s.exits[0]?.({ outcome: 'cancelled' });
    await drain();
    expect(s.projection().status).toBe('cancelled');
    expect(s.projection().statusReason).toBe('cancel_confirmed');
    closedOnce(s.events(), s.projection());
  });

  it('closes one approval two executions wait on once', async () => {
    const s = manual(investigationRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { parent, child } = await spawnHelper(s);
    const childWait = await stall(s, child);
    const parentWait = await waiting(s, parent);
    const [approval] = pendingOf(s.projection());
    expect(pendingOf(s.projection())).toHaveLength(1);
    s.send('cancel', { scope: { kind: 'run' }, reason: 'stop' }, 'cancel');
    await childWait.promise;
    await parentWait.promise;
    await drain();
    const final = s.projection();
    expect(final.status).toBe('cancelled');
    closedOnce(s.events(), final);
    closing(s.events(), required(approval).approvalId);
    expect([childWait.state.ended, parentWait.state.ended]).toEqual(['stopped', 'stopped']);
  });

  it('closes no approval when one execution is cancelled; the others keep waiting', async () => {
    const s = manual(investigationRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { parent, child, childId } = await spawnHelper(s);
    const childWait = await stall(s, child);
    const parentWait = await waiting(s, parent);
    const [approval] = pendingOf(s.projection());
    s.send(
      'cancel',
      { scope: { kind: 'execution', executionId: childId }, reason: 'stop it' },
      'cancel_child',
    );
    await drain();
    expect(childWait.state.ended).not.toBe('permitted');
    expect(s.projection().executions[childId]?.status).toBe('cancelled');
    expect(s.projection().approvals[required(approval).approvalId]?.status).toBe('pending');
    expect(resolvedOf(s.events())).toEqual([]);
    expect(parentWait.state.ended).toBeNull();
    expect(s.answer(required(approval), 'approve', 'go_on').status).toBe('applied');
    await parentWait.promise;
    expect(parentWait.state.ended).toBe('permitted');
    s.send('cancel', { scope: { kind: 'run' }, reason: 'end' }, 'cancel');
    await drain();
  });

  it('a failed investigator cannot approve or discard the main execution’s pending request', async () => {
    const s = manual(investigationRequest(), { admission: NO_PROGRESS_APPROVAL });
    await drain();
    const { parent, child } = await spawnHelper(s);
    const parentWait = await stall(s, parent);
    const childWait = await waiting(s, child);
    const approval = required(pendingOf(s.projection())[0]);
    s.exits[1]!({ outcome: 'failed', error: 'worker crashed' });
    await drain();
    expect(s.projection().executions[required(s.inputs[1]).executionId]?.status).toBe('failed');
    expect(childWait.state.ended).not.toBe('permitted');
    expect(parentWait.state.ended).toBeNull();
    expect(pendingOf(s.projection()).map((item) => item.approvalId)).toEqual([approval.approvalId]);
    expect(resolvedOf(s.events())).toEqual([]);
    expect(s.answer(approval, 'reject', 'decline').status).toBe('applied');
    await Promise.all([childWait.promise, parentWait.promise]);
    expect([childWait.state.ended, parentWait.state.ended]).toEqual(['stopped', 'stopped']);
    s.send('cancel', { scope: { kind: 'run' }, reason: 'end' }, 'cancel');
    await drain();
    closedOnce(s.events(), s.projection());
    expect(closing(s.events(), approval.approvalId).payload.decision).toBe('reject');
    expect(s.answer(approval, 'approve', 'too_late').error?.code).toBe('APPROVAL_STALE');
    replays(s.store, s.runId, s.projection());
  });
});
