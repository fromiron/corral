import { type AgentHost, type StartRunRequest, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { expect, it } from 'vitest';
import {
  Coordinator,
  InMemoryRunStore,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '../src/index.ts';

// `onRunEnded` tells the host once per run, after the commit, when this process sees the run
// reach a terminal state. A run a previous process left open is closed by recovery unreported.

const settled = (p: RunProjection) => TERMINAL_RUN_STATUSES.has(p.status);
const startRequest = (definition: StartRunRequest, commandId: string): StartRunRequest => ({
  ...definition,
  commandId,
});
// The core package has no DOM or Node types; the test runs in Node.
const later = (globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown })
  .setTimeout;
const flush = () => new Promise<void>((resolve) => later(resolve, 20));

function setup(
  runEnded: (runId: string, coordinator: () => Coordinator) => unknown,
  held: Record<string, Gate> = {},
  store = new InMemoryRunStore(),
) {
  const clock = new FakeClock();
  // Every report is counted before the listener runs, and the listener reads the coordinator
  // only when it asks: a report from inside the constructor (recovery) is still counted.
  const reported: string[] = [];
  let instance: Coordinator | undefined;
  const current = () => {
    if (!instance) throw new Error('reported before the coordinator existed');
    return instance;
  };
  const coordinator: Coordinator = new Coordinator({
    clock,
    ids: new SequentialIdFactory(),
    timers: clock,
    store,
    onRunEnded: (runId) => {
      reported.push(runId);
      return runEnded(runId, current);
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      script: async (input) =>
        input.agent.name === 'offline' ? { outcome: 'failed', error: 'backend unavailable' } : null,
      beforeReply: async (_turn, input) => held[input.purpose]?.wait(),
    }),
  });
  instance = coordinator;
  return { coordinator, transport: new InProcessTransport(coordinator), store, reported };
}

it('reports a successful end once, after the commit', async () => {
  const seen: { runId: string; status: string | undefined }[] = [];
  const { transport } = setup((runId, coordinator) => {
    seen.push({
      runId,
      status: coordinator()
        .listRuns()
        .find((run) => run.runId === runId)?.status,
    });
  });
  const { runId } = await transport.startRun(startRequest(runRequest(), 'cmd_ok'));
  await waitForProjection(transport, runId ?? '', settled);
  await flush();
  expect(seen).toEqual([{ runId, status: 'succeeded' }]);
});

it('reports a failed end and a cancelled end once each', async () => {
  const seen: string[] = [];
  const statuses: (string | undefined)[] = [];
  const gate = new Gate();
  const { transport } = setup(
    (runId, coordinator) => {
      seen.push(runId);
      statuses.push(
        coordinator()
          .listRuns()
          .find((run) => run.runId === runId)?.status,
      );
    },
    { main: gate },
  );
  const failing = startRequest(runRequest(), 'cmd_fail');
  failing.main.name = 'offline';
  const failed = await transport.startRun(failing);
  expect((await waitForProjection(transport, failed.runId ?? '', settled)).status).toBe('failed');
  const cancelled = await transport.startRun(startRequest(runRequest(), 'cmd_cancel'));
  await waitForProjection(transport, cancelled.runId ?? '', (p) => p.status === 'running');
  await transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'cmd_stop',
    runId: cancelled.runId ?? '',
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'test' },
  });
  gate.open();
  expect((await waitForProjection(transport, cancelled.runId ?? '', settled)).status).toBe(
    'cancelled',
  );
  await flush();
  expect(seen).toEqual([failed.runId, cancelled.runId]);
  expect(statuses).toEqual(['failed', 'cancelled']);
});

it('a listener that throws or rejects does not break the run or later runs', async () => {
  let calls = 0;
  const { transport } = setup(() => {
    calls += 1;
    if (calls === 1) throw new Error('listener failed');
    return Promise.reject(new Error('listener rejected'));
  });
  const first = await transport.startRun(startRequest(runRequest(), 'cmd_1'));
  expect((await waitForProjection(transport, first.runId ?? '', settled)).status).toBe('succeeded');
  const second = await transport.startRun(startRequest(runRequest(), 'cmd_2'));
  expect((await waitForProjection(transport, second.runId ?? '', settled)).status).toBe(
    'succeeded',
  );
  await flush();
  expect(calls).toBe(2);
});

it('recovery of a run another process left open is not reported', async () => {
  const gate = new Gate();
  const first = setup(() => {}, { main: gate });
  const { runId } = await first.transport.startRun(startRequest(runRequest(), 'cmd_open'));
  await waitForProjection(first.transport, runId ?? '', (p) => p.status === 'running');
  const seen: string[] = [];
  const second = setup((id) => void seen.push(id), {}, first.store);
  await flush();
  expect(second.coordinator.listRuns().find((run) => run.runId === runId)?.status).toBe(
    'interrupted',
  );
  expect(seen).toEqual([]);
  expect(second.reported).toEqual([]);
  gate.open();
});

it('committing late usage after a terminal failure does not notify the listener twice', async () => {
  const ended: string[] = [];
  let host!: AgentHost;
  let modelCallId = '';
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    onRunEnded: (id) => {
      ended.push(id);
    },
    agents: {
      async start(_, h) {
        host = h;
        return {
          cancel: async () => {},
          waitForSettlement: async () => {
            modelCallId = (await host.prepareModelRequest()).modelCallId;
            await host.modelRequestDispatched!(modelCallId);
            return { outcome: 'failed', error: 'connection lost' };
          },
        };
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const { runId } = coordinator.startRun(runRequest());
  const failed = await waitForProjection(transport, runId!, settled);
  expect(failed.status).toBe('failed');
  await host.observe({
    kind: 'model_completed',
    modelCallId,
    text: 'late reply',
    usage: { inputTokens: 10, outputTokens: 2 },
  });
  await flush();
  const after = (await transport.getSnapshot(runId!)).projection;
  expect(after.lastSeq).toBeGreaterThan(failed.lastSeq);
  expect(after.modelCalls[modelCallId]?.usage?.outputTokens).toBe(2);
  expect(after.status).toBe('failed');
  expect(after.output).toBeNull();
  expect(ended).toEqual([runId]);
});

it('tells the host once that a run became live, after starting it returns, and a throwing listener changes nothing', async () => {
  const clock = new FakeClock();
  const started: { runId: string; live: boolean }[] = [];
  let instance: Coordinator | undefined;
  const coordinator: Coordinator = new Coordinator({
    clock,
    ids: new SequentialIdFactory(),
    timers: clock,
    store: new InMemoryRunStore(),
    onRunStarted: (runId) => {
      started.push({ runId, live: instance?.hasLiveRuns() ?? false });
      throw new Error('listener failed');
    },
    agents: new ScriptedAgentAdapter({ turns: 1, appendNotes: false }),
  });
  instance = coordinator;
  const { runId } = coordinator.startRun(startRequest(runRequest(), 'cmd_live'));
  expect(started).toEqual([]);
  await flush();
  expect(started).toEqual([{ runId, live: true }]);
  const transport = new InProcessTransport(coordinator);
  expect((await waitForProjection(transport, runId ?? '', settled)).status).toBe('succeeded');
  await flush();
  expect(started).toHaveLength(1);
});

it('a run that a previous process left open is not told as started again', async () => {
  const gate = new Gate();
  const first = setup(() => {}, { main: gate });
  const { runId } = await first.transport.startRun(startRequest(runRequest(), 'cmd_left_open'));
  await waitForProjection(first.transport, runId ?? '', (p) => p.status === 'running');
  const clock = new FakeClock();
  const started: string[] = [];
  new Coordinator({
    clock,
    ids: new SequentialIdFactory(),
    timers: clock,
    store: first.store,
    onRunStarted: (id) => void started.push(id),
    agents: new ScriptedAgentAdapter({ turns: 1, appendNotes: false }),
  });
  await flush();
  expect(started).toEqual([]);
  gate.open();
});
