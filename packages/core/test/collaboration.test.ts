import type { AgentStartInput, RunEvent, StartRunRequest } from '@corral/contracts';
import {
  FakeClock,
  runRequest,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  Coordinator,
  InProcessTransport,
  type RunProjection,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

const settled = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

async function drain() {
  for (let i = 0; i < 200; i++) await Promise.resolve();
}

function runtime(
  options: Partial<ScriptedAgentOptions> = {},
  extra: { residentLimit?: number } = {},
) {
  const clock = new FakeClock();
  const started: AgentStartInput[] = [];
  const scripted = new ScriptedAgentAdapter({
    collaborate: true,
    turns: 1,
    script: async (input, host) =>
      input.purpose === 'inspect' ? finishReply(host, input.inputs[0]!.text) : null,
    ...options,
  });
  const transport = new InProcessTransport(
    new Coordinator({
      clock,
      ids: new SequentialIdFactory(),
      timers: clock,
      ...(extra.residentLimit
        ? { policy: { ...SPEC_HARD_CAPS, maxResidentExecutions: extra.residentLimit } }
        : {}),
      agents: {
        start: (input, host) => {
          started.push(input);
          return scripted.start(input, host);
        },
      },
    }),
  );
  return { transport, clock, started };
}

async function run(
  transport: InProcessTransport,
  request: StartRunRequest = investigationRequest(),
) {
  const { runId, receipt } = await transport.startRun(request);
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
  return { runId, events };
}

const byPurpose = (p: RunProjection, purpose: 'main' | 'inspect') =>
  Object.values(p.executions).filter((e) => e.purpose === purpose);

describe('delegation: spawn and await', () => {
  it('a parent runs two children at once and holds no model slot while it waits', async () => {
    const definition = investigationRequest();
    definition.limits = { ...definition.limits, maxModelConcurrency: 1 };
    const { transport } = runtime();
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();

    expect(final.status).toBe('succeeded');
    const [research] = byPurpose(final, 'main');
    const helpers = byPurpose(final, 'inspect');
    expect(helpers).toHaveLength(2);
    for (const helper of helpers) {
      expect(helper?.parentExecutionId).toBe(research?.executionId);
      expect(helper?.depth).toBe(1);
      expect(helper?.status).toBe('succeeded');
    }
    // Both children were active before either finished: they ran in parallel.
    const firstHelperSettled = events.findIndex(
      (e) =>
        e.type === 'execution.settled' &&
        helpers.some((h) => h?.executionId === e.payload.executionId),
    );
    const activeBefore = events
      .slice(0, firstHelperSettled)
      .filter(
        (e) =>
          e.type === 'execution.state_changed' &&
          e.payload.to === 'active' &&
          helpers.some((h) => h?.executionId === e.payload.executionId),
      );
    expect(activeBefore).toHaveLength(2);
    // The parent waited for exactly its children, then resumed.
    const waiting = events.find(
      (e) => e.type === 'execution.state_changed' && e.payload.to === 'waiting_children',
    );
    expect(
      waiting?.type === 'execution.state_changed' &&
        [...(waiting.payload.waitingOn?.targetIds ?? [])].sort(),
    ).toEqual(helpers.map((h) => h?.executionId).sort());
  });

  it('never has more model requests open than the concurrency limit', async () => {
    const definition = investigationRequest();
    definition.limits = { ...definition.limits, maxModelConcurrency: 1 };
    const { transport } = runtime({ turns: 2 });
    const { runId, events } = await run(transport, definition);
    await waitForProjection(transport, runId, settled);
    await drain();
    let open = 0;
    let most = 0;
    for (const event of events) {
      if (event.type === 'model.request_prepared') most = Math.max(most, ++open);
      if (event.type === 'model.finished') open -= 1;
    }
    expect(most).toBe(1);
  });

  it('records attempts to delegate without opting in and starts no children', async () => {
    const definition = runRequest();
    let diagnostic = '';
    const { transport } = runtime({
      script: async (input, host) => {
        if (input.purpose !== 'main') return null;
        const spawn = await host.invokeTool({
          name: 'spawn_subagents',
          args: { tasks: [{ brief: 'part 1' }] },
        });
        if (!spawn.ok) diagnostic = spawn.error.message;
        return spawn.ok ? null : { outcome: 'failed', error: spawn.error.message };
      },
    });
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    expect(final.status).toBe('failed');
    expect(byPurpose(final, 'inspect')).toEqual([]);
    const blocked = events.find((e) => e.type === 'tool.blocked');
    expect(diagnostic).not.toBe('');
    expect(blocked).toMatchObject({
      payload: { reason: 'tool_refused', errorCode: 'CAPABILITY_DENIED' },
    });
  });

  it('refuses a spawn batch that does not fit, whole, and the parent does not wait forever', async () => {
    const { transport } = runtime({}, { residentLimit: 2 });
    const { runId, events } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    // Research (1 live) + 2 helpers would exceed 2 resident executions: nothing is created.
    expect(byPurpose(final, 'inspect')).toEqual([]);
    const blocked = events.find((e) => e.type === 'tool.blocked');
    expect(blocked).toMatchObject({
      payload: { reason: 'tool_capacity', errorCode: 'RESOURCE_CAPACITY' },
    });
    expect(final.status).toBe('failed');
    expect(Object.values(final.executions).some((e) => e.status.startsWith('waiting'))).toBe(false);
  });

  it('a failed child stays failed: its task is not reassigned', async () => {
    const { transport } = runtime({
      script: async (input) =>
        input.purpose === 'inspect' ? { outcome: 'failed', error: 'helper broke' } : null,
    });
    const { runId } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    const helpers = byPurpose(final, 'inspect');
    expect(helpers).toHaveLength(2);
    for (const helper of helpers) {
      const task = final.tasks[helper?.taskId ?? ''];
      expect(task?.status).toBe('failed');
      expect(task?.attemptCount).toBe(1);
    }
  });
});

describe('parent questions', () => {
  it('refuses a reply to a question this execution was not asked', async () => {
    const { transport } = runtime({
      script: async (input, host) => {
        if (input.purpose !== 'main') return null;
        const reply = await host.invokeTool({
          name: 'reply',
          args: { questionId: 'q_unknown', body: 'Not mine to answer.', evidenceRefs: [] },
        });
        return reply.ok ? null : { outcome: 'failed', error: reply.error.message };
      },
    });
    const definition = investigationRequest();
    const { runId, events } = await run(transport, definition);
    await waitForProjection(transport, runId, settled);
    await drain();
    expect(events.some((e) => e.type === 'message.answer_committed')).toBe(false);
    expect(events.some((e) => e.type === 'tool.blocked')).toBe(true);
  });
});

describe('artifacts across tasks', () => {
  it('two helpers write the same output name without overwriting each other', async () => {
    const { transport } = runtime();
    const { runId } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    const helperArtifacts = Object.values(final.artifacts).filter((a) => a.name === 'findings');
    expect(helperArtifacts).toHaveLength(2);
    expect(new Set(helperArtifacts.map((a) => a.artifactId)).size).toBe(2);
    // Research read each child's submitted version, and the read is on record.
    const [research] = byPurpose(final, 'main');
    expect(final.artifactReads[research?.executionId ?? '']?.sort()).toEqual(
      helperArtifacts.map((a) => a.artifactVersionId).sort(),
    );
  });

  it('does not let a worker publish an unverified artifact or choose its own output', async () => {
    const blocked: string[] = [];
    const { transport } = runtime({
      collaborate: false,
      script: async (_, host) => {
        for (const proposal of [
          { name: 'write_artifact', args: { text: 'unpublished' } },
          { name: 'submit_result', args: { artifactVersionIds: ['unpublished'] } },
        ]) {
          const result = await host.invokeTool(proposal);
          if (!result.ok) blocked.push(result.error.code);
        }
        return finishReply(host, 'Final text.');
      },
    });
    const { runId, events } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    expect(blocked).toEqual(['CAPABILITY_DENIED', 'CAPABILITY_DENIED']);
    expect(final.status).toBe('succeeded');
    const artifacts = Object.values(final.artifacts);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.submitted).toBe(true);
    expect(final.output?.artifactVersionIds).toEqual([artifacts[0]?.artifactVersionId]);
    expect(events.filter((e) => e.type === 'task.completed')).toHaveLength(1);
  });
});

it.each([{}, { title: '   ' }])(
  'records task titles outside the child input and omits empty titles (%j)',
  async (other) => {
    const refusals: string[] = [];
    const { transport, started } = runtime({
      collaborate: false,
      script: async (input, host) => {
        if (input.purpose !== 'main') return null;
        const refused = await host.invokeTool({
          name: 'spawn_subagents',
          args: { tasks: [{ brief: 'Read.', title: 7 }] },
        });
        if (!refused.ok) refusals.push(refused.error.code);
        const spawned = await host.invokeTool({
          name: 'spawn_subagents',
          args: {
            tasks: [
              {
                brief: 'Read the notes.',
                title: `  Summarise\n the   notes ${'가'.repeat(100)}`,
              },
              { brief: 'Check the dates.', ...other },
            ],
          },
        });
        if (!spawned.ok) throw new Error(spawned.error.message);
        const waited = await host.invokeTool({
          name: 'await_tasks',
          args: { taskIds: spawned.result.taskIds },
        });
        if (!waited.ok) throw new Error(waited.error.message);
        return null;
      },
    });
    const { runId, events } = await run(transport);
    const projection = await waitForProjection(transport, runId, settled);
    const label = `Summarise the notes ${'가'.repeat(60)}`;
    expect(refusals).toEqual(['SCHEMA_INVALID']);
    expect(
      events.flatMap((event) =>
        event.type === 'task.created' && event.payload.purpose === 'inspect'
          ? [event.payload.label]
          : [],
      ),
    ).toEqual([label, undefined]);
    expect(
      byPurpose(projection, 'inspect').map(
        (execution) => projection.tasks[execution!.taskId]?.label,
      ),
    ).toEqual([label, undefined]);
    expect(JSON.stringify(started.filter((input) => input.purpose === 'inspect'))).not.toContain(
      'Summarise',
    );
  },
);
