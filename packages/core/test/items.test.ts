import type { AgentStartInput, ToolOutcome } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import {
  Coordinator,
  InMemoryRunStore,
  InProcessTransport,
  waitForProjection,
} from '../src/index.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

const ended = (p: { status: string }) => ['succeeded', 'failed', 'cancelled'].includes(p.status);
const tasks = [{ brief: 'Only alpha' }, { brief: 'Only beta' }];
function setup(
  options: {
    gate?: Gate;
    fail?: boolean;
    nested?: boolean;
    parallelFirst?: boolean;
    harness?: boolean;
  } = {},
) {
  const request = investigationRequest({
    commandId: 'start_items',
    brief: 'PRIVATE PARENT BRIEF',
    ...(options.harness ? { harness: { profileId: 'items', revision: 1 } } : {}),
  });
  request.limits.maxModelConcurrency = 1;
  const started: AgentStartInput[] = [];
  const outcomes: ToolOutcome[] = [],
    itemReads: ToolOutcome[] = [];
  const scripted = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: () => 'done',
    script: async (input, host) => {
      if (input.purpose === 'main') {
        if (options.parallelFirst)
          await host.invokeTool({ name: 'spawn_subagents', args: { tasks: [tasks[0]] } });
        outcomes.push(
          await host.invokeTool({ name: 'spawn_subagents', args: { mode: 'items', tasks } }),
        );
        return finishReply(host, 'done');
      }
      if (input.purpose === 'inspect') {
        if (options.nested)
          outcomes.push(
            await host.invokeTool({
              name: 'spawn_subagents',
              args: { mode: 'items', tasks: [tasks[0]] },
            }),
          );
        await options.gate?.wait();
        if (options.fail) return { outcome: 'failed', error: 'item failure' };
        if (input.item?.index === 2) {
          const previous = store
            .readEvents(input.runId, 0)
            .find((event) => event.type === 'artifact.version_created');
          if (previous?.type !== 'artifact.version_created')
            throw new Error('missing first item result');
          const read = await host.invokeTool({
            name: 'read_artifact',
            args: { artifactVersionId: previous.payload.artifactVersionId },
          });
          itemReads.push(read);
        }
        return finishReply(host, input.inputs.map((i) => i.text).join('\n'));
      }
      return null;
    },
  });
  const clock = new FakeClock();
  const store = new InMemoryRunStore();
  const transport = new InProcessTransport(
    new Coordinator({
      store,
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      ...(options.harness
        ? {
            harnesses: {
              resolve: () => ({
                binding: { profileId: 'items', revision: 1 },
                snapshotHash: 'a'.repeat(64),
                piVersion: '1.3.0',
                policyRevision: 1,
                policy: 'strict' as const,
                resources: [],
                allowedTools: ['spawn_subagents'],
                tools: [],
                diagnostics: [],
              }),
            },
          }
        : {}),
      agents: {
        async start(input, host) {
          started.push(input);
          if (input.harness)
            await host.reportHarness!({
              ok: true,
              snapshotHash: input.harness.snapshotHash,
              diagnostics: [],
              tools: input.harness.allowedTools.map((name) => ({
                name,
                source: 'corral',
                schemaHash: 'b'.repeat(64),
                exposure: 'direct',
                sideEffect: 'none',
              })),
            });
          return scripted.start(input, host);
        },
      },
    }),
  );
  return { store, transport, request, started, outcomes, itemReads };
}
it('rechecks each item against the loaded harness tool registry', async () => {
  const s = setup({ harness: true });
  await waitForProjection(s.transport, await start(s), ended);
  expect(s.outcomes[0]).toMatchObject({ ok: true, result: { remaining: 0 } });
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(2);
});
async function start(s: ReturnType<typeof setup>) {
  const r = await s.transport.startRun(s.request);
  if (!r.runId) throw new Error(JSON.stringify(r.receipt));
  return r.runId;
}
it('runs fresh item tasks serially with isolated contexts and shared parent budget', async () => {
  const gate = new Gate();
  const s = setup({ gate });
  const id = await start(s);
  await waitForProjection(s.transport, id, (p) =>
    Object.values(p.executions).some((e) => e.purpose === 'inspect'),
  );
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(1);
  gate.open();
  const p = await waitForProjection(s.transport, id, ended);
  expect(p.status).toBe('succeeded');
  expect(s.itemReads).toMatchObject([{ ok: false, error: { code: 'CAPABILITY_DENIED' } }]);
  const children = s.started.filter((i) => i.purpose === 'inspect');
  expect(children).toHaveLength(2);
  expect(new Set(children.map((i) => i.taskId)).size).toBe(2);
  for (const [index, child] of children.entries()) {
    expect(child.item).toMatchObject({ index: index + 1, total: 2 });
    expect(child.inputs.map((i) => i.text).join('\n')).toContain(tasks[index]!.brief);
    expect(child.inputs.map((i) => i.text).join('\n')).not.toContain('PRIVATE PARENT');
    expect(child.inputs.map((i) => i.text).join('\n')).not.toContain(tasks[1 - index]!.brief);
    expect(child.depth).toBe(1);
    expect(p.executions[child.executionId]?.item).toEqual(child.item);
  }
  expect(s.outcomes[0]).toMatchObject({
    ok: true,
    result: { remaining: 0, tasks: [{ status: 'completed' }, { status: 'completed' }] },
  });
});
it('ends the batch after one failure without starting remaining items', async () => {
  const s = setup({ fail: true });
  const id = await start(s);
  await waitForProjection(s.transport, id, ended);
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(1);
  expect(s.outcomes[0]).toMatchObject({
    ok: true,
    result: { remaining: 1, tasks: [{ status: 'failed' }] },
  });
});
it('parent cancellation during an item never starts the next item', async () => {
  const gate = new Gate();
  const s = setup({ gate });
  const id = await start(s);
  await waitForProjection(s.transport, id, (p) =>
    Object.values(p.executions).some((e) => e.purpose === 'inspect'),
  );
  await s.transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'cancel_items',
    runId: id,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'test' },
  });
  gate.open();
  const p = await waitForProjection(s.transport, id, ended);
  expect(p.status).toBe('cancelled');
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(1);
  expect(s.outcomes[0]).toMatchObject({
    ok: false,
    error: { code: 'TARGET_TERMINAL', message: 'scope cancelled' },
  });
  expect(
    s.store
      .readEvents(id, 0)
      .filter(
        (e) => e.type === 'tool.finished' && e.payload.toolCallId === s.outcomes[0]!.toolCallId,
      ),
  ).toMatchObject([{ payload: { error: 'tool_cancelled', errorCode: 'TARGET_TERMINAL' } }]);
});
it('pause prevents the next item until a revision-matched resume', async () => {
  const gate = new Gate(),
    s = setup({ gate }),
    id = await start(s);
  await waitForProjection(s.transport, id, (p) =>
    Object.values(p.executions).some((e) => e.purpose === 'inspect'),
  );
  const paused = await s.transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'pause_items',
    runId: id,
    type: 'pause',
    payload: { scope: 'run' },
  });
  expect(paused.status).not.toBe('rejected');
  gate.open();
  const p = await waitForProjection(s.transport, id, (p) => p.status === 'paused');
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(1);
  await s.transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'resume_items',
    runId: id,
    expectedControlRevision: p.controlRevision,
    type: 'resume',
    payload: { scope: 'run' },
  });
  expect((await waitForProjection(s.transport, id, ended)).status).toBe('succeeded');
  expect(s.started.filter((i) => i.purpose === 'inspect')).toHaveLength(2);
});
it('rejects nested item batches and a batch beside an active sibling', async () => {
  const nested = setup({ nested: true });
  await waitForProjection(nested.transport, await start(nested), ended);
  expect(nested.outcomes.filter((o) => !o.ok)).toHaveLength(2);
  const gate = new Gate();
  const parallel = setup({ gate, parallelFirst: true });
  const id = await start(parallel);
  await waitForProjection(parallel.transport, id, (p) =>
    Object.values(p.executions).some((e) => e.purpose === 'inspect'),
  );
  for (let i = 0; i < 100; i++) await Promise.resolve();
  gate.open();
  await waitForProjection(parallel.transport, id, ended);
  expect(parallel.outcomes[0]).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
  expect(parallel.started.filter((i) => i.purpose === 'inspect')).toHaveLength(1);
});
