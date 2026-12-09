import {
  type AgentStartInput,
  type CorralDefinition,
  isWorkAgent,
  type RunEvent,
  type ToolOutcome,
} from '@corral/contracts';
import {
  collaborationCorral,
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { assert, describe, expect, it } from 'vitest';
import {
  Coordinator,
  createAutoStarter,
  InProcessTransport,
  type RunProjection,
  SPEC_HARD_CAPS,
  teamTemplate,
  waitForProjection,
} from '../src/index.ts';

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
  const scripted = new ScriptedAgentAdapter({ turns: 1, ...options });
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
  definition: CorralDefinition = collaborationCorral(),
) {
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_collab',
    definition,
    mode: 'mock',
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
  return { runId, events };
}

const byNode = (p: RunProjection, nodeId: string) =>
  (p.nodeExecutions[nodeId] ?? []).map((id) => p.executions[id]);

it('sends each saved template delegate its base and its own duty exactly once', async () => {
  const roles = {
    implement: { name: '구현', duty: '요청에 맞게 코드를 수정합니다.' },
    review: { name: '검토', duty: '변경 사항을 기준에 맞게 검토합니다.' },
  };
  const team = teamTemplate('implement-review', 'saved_team', {
    name: '구현·검토',
    brief: '입력을 검증합니다.',
    criteria: ['검사 결과를 남깁니다.'],
    roles,
    labels: {
      loop: '반복',
      decision: '결정',
      verifyLoop: '검증 반복',
      verifyDecision: '검증 결정',
      join: '합류',
      output: '출력',
    },
  });
  const { transport, started } = runtime({
    collaborate: false,
    script: async (input, host) => {
      if (input.assignment.kind === 'scheduled') {
        const spawned = await host.invokeTool({
          name: 'spawn_subagents',
          args: {
            tasks: input.capabilities.delegateTo.map(({ nodeId }) => ({
              targetNodeId: nodeId,
              brief: 'Report your findings.',
            })),
          },
        });
        if (!spawned.ok) throw new Error(spawned.error.message);
        const waited = await host.invokeTool({
          name: 'await_tasks',
          args: { taskIds: spawned.result.taskIds },
        });
        if (!waited.ok) throw new Error(waited.error.message);
      }
      return null;
    },
  });
  const starter = createAutoStarter({
    corral: () => ({ definition: team, definitionRevision: 2 }),
    startRun: (request) => transport.startRun(request),
  });
  const { runId, receipt } = await starter.start(
    {
      commandId: 'chat',
      sessionId: 'session',
      brief: 'Use this team.',
      mode: 'mock',
      choice: { modelProfile: 'model-a' },
      team: { corralId: team.id },
    },
    { fileTools: false },
  );
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  expect((await waitForProjection(transport, runId, settled)).status).toBe('succeeded');
  for (const [id, { duty }] of Object.entries(roles)) {
    const input = started.find((agent) => agent.role.id === `team_${id}`);
    const base = team.roles.find((role) => role.id === id)?.prompt;
    assert(base);
    expect(input?.assignment.kind).toBe('delegated');
    expect(input?.stepInstruction).toBe(duty);
    expect(input?.role.prompt).toBe(base);
    expect(base).toContain('submit with submit_result.');
    // The base is the agent's Markdown body: compare it as it reads inside the JSON.
    expect(JSON.stringify(input).split(JSON.stringify(base).slice(1, -1))).toHaveLength(2);
    expect(JSON.stringify(started).split(duty)).toHaveLength(2);
  }
});

it('retries with the snapshotted step instruction, without giving it to another seat of the same role', async () => {
  const definition = linearCorral(['first', 'second']);
  const [first, second] = definition.nodes;
  if (!isWorkAgent(first) || !isWorkAgent(second)) throw new Error('missing seats');
  second.roleId = first.roleId;
  definition.roles = definition.roles.filter((role) => role.id === first.roleId);
  const original = 'Check the source dates for this step.';
  first.stepInstruction = original;
  first.retry = { maxAttempts: 1 };
  const { transport, started } = runtime({
    script: async (input) => {
      if (input.nodeId !== first.id || input.attemptNo !== 1) return null;
      first.stepInstruction = 'A later edit, for the next run.';
      return { outcome: 'failed', error: 'Retry this step.' };
    },
  });
  const { runId, events } = await run(transport, definition);
  expect((await waitForProjection(transport, runId, settled)).status).toBe('succeeded');
  expect(
    started.map(({ nodeId, role, attemptNo, stepInstruction }) => [
      nodeId,
      role.id,
      attemptNo,
      stepInstruction,
    ]),
  ).toEqual([
    ['first', first.roleId, 1, original],
    ['first', first.roleId, 2, original],
    ['second', first.roleId, 1, undefined],
  ]);
  expect(JSON.stringify(events)).not.toContain(original);
});

it('gives the same callable seat its own instruction for delegation and questions, not its caller’s', async () => {
  const definition = collaborationCorral();
  definition.nodes = definition.nodes.filter((node) => node.id !== 'respond');
  const helperRole = definition.roles.find((role) => role.id === 'helper');
  if (!helperRole) throw new Error('missing helper role');
  helperRole.allowedCollaborationTools.push('reply');
  for (const link of definition.capabilityLinks)
    if (link.kind === 'question') link.targetNodeId = 'helper';
  definition.sharedOutrider = {
    modelProfile: 'model-a',
    principles: 'Check the evidence.',
    targets: { kind: 'selected', nodeIds: ['research'] },
    observation: {
      targets: { kind: 'selected', nodeIds: ['research'] },
      review: { interval: 1, maxRequestsPerReview: 1 },
    },
  };
  for (const seat of definition.nodes.filter(isWorkAgent))
    seat.stepInstruction = `Seat: ${seat.id}`;
  const { transport, started } = runtime();
  const { runId } = await run(transport, definition);
  expect((await waitForProjection(transport, runId, settled)).status).toBe('succeeded');
  const calls = started.filter((input) => input.nodeId === 'helper');
  expect(calls.map((input) => input.assignment.kind).sort()).toEqual([
    'delegated',
    'delegated',
    'question',
  ]);
  for (const input of calls) {
    expect(input.stepInstruction).toBe('Seat: helper');
    const frame = JSON.stringify(input);
    expect(frame.split('Seat: helper')).toHaveLength(2);
    expect(frame).not.toContain('Seat: research');
    expect(frame).not.toContain('Seat: write');
  }
  const outriders = started.filter(
    (input) => !definition.nodes.some((node) => node.id === input.nodeId),
  );
  expect(outriders.map((input) => input.assignment.kind).sort()).toEqual(['advisor', 'question']);
  for (const input of outriders) expect(input).not.toHaveProperty('stepInstruction');
  for (const input of started.filter((input) => input.assignment.kind === 'scheduled'))
    expect(input.stepInstruction).toBe(`Seat: ${input.nodeId}`);
});

describe('delegation: spawn and await', () => {
  it('a parent runs two children at once and holds no model slot while it waits', async () => {
    const definition = collaborationCorral();
    definition.limits = { ...definition.limits, maxModelConcurrency: 1 };
    const { transport } = runtime();
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();

    expect(final.status).toBe('succeeded');
    const [research] = byNode(final, 'research');
    const helpers = byNode(final, 'helper');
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
    const definition = collaborationCorral();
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

  it('refuses delegating to a node without a capability link, and records it', async () => {
    const definition = collaborationCorral();
    // The helper stays callable, but from the writer: the researcher has no link to it.
    definition.capabilityLinks = definition.capabilityLinks.map((l) =>
      l.kind === 'delegate' ? { ...l, sourceNodeId: 'write' } : l,
    );
    for (const role of definition.roles) {
      if (role.id === 'writer') role.allowedCollaborationTools.push('spawn_subagents');
    }
    let diagnostic = '';
    const { transport } = runtime({
      script: async (input, host) => {
        if (input.nodeId !== 'research') return null;
        const spawn = await host.invokeTool({
          name: 'spawn_subagents',
          args: { tasks: [{ targetNodeId: 'helper', brief: 'part 1' }] },
        });
        if (!spawn.ok) diagnostic = spawn.error.message;
        return spawn.ok ? null : { outcome: 'failed', error: spawn.error.message };
      },
    });
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    expect(final.status).toBe('failed');
    expect(byNode(final, 'helper')).toEqual([]);
    const blocked = events.find((e) => e.type === 'tool.blocked');
    expect(diagnostic).toContain('helper');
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
    expect(byNode(final, 'helper')).toEqual([]);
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
        input.nodeId === 'helper' ? { outcome: 'failed', error: 'helper broke' } : null,
    });
    const { runId } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    const helpers = byNode(final, 'helper');
    expect(helpers).toHaveLength(2);
    for (const helper of helpers) {
      const task = final.tasks[helper?.taskId ?? ''];
      expect(task?.status).toBe('failed');
      expect(task?.attemptCount).toBe(1);
    }
  });
});

describe('questions answered by new responder tasks', () => {
  it('completes with zero shared questions, responder executions or advisor requests when nobody asks the shared Outrider', async () => {
    const definition = linearCorral(['writer']);
    const advisorProfile = 'advisor-model';
    definition.sharedOutrider = {
      modelProfile: advisorProfile,
      principles: 'Check the evidence when asked.',
      targets: { kind: 'all' },
      artifactReview: true,
    };
    const { transport, started } = runtime({ collaborate: false });
    const { runId } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);

    expect(final.status).toBe('succeeded');
    const writer = started.find((input) => input.nodeId === 'writer');
    expect(writer?.capabilities.askTo).toHaveLength(1);
    expect(Object.values(final.questions).filter((q) => q.sharedOutrider)).toHaveLength(0);
    expect(Object.values(final.executions).map((e) => e.nodeId)).toEqual(['writer']);
    const requests = Object.values(final.modelCalls);
    expect(requests.filter((request) => request.profile === advisorProfile)).toHaveLength(0);
    expect(requests.map((request) => request.executionId)).toEqual([writer?.executionId]);
  });

  it('the writer asks, a new responder task answers once, and the answer reaches the draft', async () => {
    const { transport, started } = runtime();
    const { runId, events } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    await drain();

    expect(final.status).toBe('succeeded');
    const [write] = byNode(final, 'write');
    const [respond] = byNode(final, 'respond');
    expect(respond?.parentExecutionId).toBe(write?.executionId);
    expect(respond?.depth).toBe(1);
    const [question] = Object.values(final.questions);
    expect(question).toMatchObject({
      senderExecutionId: write?.executionId,
      targetNodeId: 'respond',
      status: 'answered',
      answer: { responderExecutionId: respond?.executionId },
    });
    expect(final.tasks[respond?.taskId ?? '']?.status).toBe('completed');
    expect(events.filter((e) => e.type === 'message.answer_committed')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'message.closed')).toHaveLength(1);
    const responderInput = started.find((s) => s.nodeId === 'respond');
    expect(responderInput?.assignment).toMatchObject({
      kind: 'question',
      questionId: question?.questionId,
    });
    const draft = await transport.getArtifactText(runId, final.output?.artifactVersionIds[0] ?? '');
    expect(draft).toContain(question?.answer?.body ?? 'missing');
  });

  it('a timed-out question closes once, wakes the asker, and ignores a late reply', async () => {
    const responderGate = new Gate();
    let answer: ToolOutcome | undefined;
    // A slow responder that answers anyway once it gets going: its answer arrives too late.
    const { transport, clock } = runtime({
      script: async (input, host) => {
        if (input.nodeId === 'write') {
          const invoke = host.invokeTool;
          host.invokeTool = async (proposal) => {
            const result = await invoke(proposal);
            if (proposal.name === 'ask') answer = result;
            return result;
          };
        }
        if (input.assignment.kind !== 'question') return null;
        await responderGate.wait();
        await host.invokeTool({
          name: 'reply',
          args: { questionId: input.assignment.questionId, body: 'Too late.', evidenceRefs: [] },
        });
        return { outcome: 'succeeded' };
      },
    });
    const definition = collaborationCorral();
    const { runId, events } = await run(transport, definition);
    await waitForProjection(transport, runId, (p) =>
      Object.values(p.questions).some((q) => q.status === 'open'),
    );
    clock.advance(definition.limits.questionTimeoutMs);
    await drain();
    responderGate.open();
    const final = await waitForProjection(transport, runId, settled);
    await drain();

    const [question] = Object.values(final.questions);
    const ask = events.find((e) => e.type === 'tool.requested' && e.payload.name === 'ask');
    if (ask?.type !== 'tool.requested') throw new Error('no ask call');
    expect(
      events.filter(
        (e) => e.type === 'tool.finished' && e.payload.toolCallId === ask.payload.toolCallId,
      ),
    ).toMatchObject([{ payload: { error: 'tool_timeout', errorCode: 'TARGET_TERMINAL' } }]);
    expect(answer).toMatchObject({
      ok: true,
      toolCallId: ask.payload.toolCallId,
      result: { outcome: 'timed_out', questionId: question?.questionId },
    });
    expect(question?.status).toBe('timed_out');
    expect(events.filter((e) => e.type === 'message.closed')).toHaveLength(1);
    expect(events.some((e) => e.type === 'message.answer_committed')).toBe(false);
    // The asker was told and moved on: it is not left waiting.
    const [write] = byNode(final, 'write');
    expect(write?.status).not.toBe('waiting_message');
    expect(final.tasks[byNode(final, 'respond')[0]?.taskId ?? '']?.status).toBe('cancelled');
    const late = events.find((e) => e.type === 'observation.late');
    expect(late?.type === 'observation.late' && late.payload.originalRef).toBe(
      question?.questionId,
    );
  });

  it('a responder counts toward the spawn limit like any child', async () => {
    const definition = collaborationCorral();
    definition.limits = { ...definition.limits, maxSpawns: 2 };
    const { transport } = runtime();
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    // Two helpers used both spawns; the writer's question is refused, not created.
    expect(byNode(final, 'helper')).toHaveLength(2);
    expect(byNode(final, 'respond')).toEqual([]);
    const blocked = events.filter((e) => e.type === 'tool.blocked');
    expect(
      blocked.some(
        (e) =>
          e.type === 'tool.blocked' &&
          e.payload.reason === 'tool_refused' &&
          e.payload.errorCode === 'LIMIT_REACHED',
      ),
    ).toBe(true);
    const limit = events.find((e) => e.type === 'limit.reached');
    expect(limit?.type === 'limit.reached' && limit.payload).toMatchObject({
      limitKind: 'spawns',
      used: 2,
      max: 2,
    });
  });

  it('an earlier responder uses up spawns: a later delegation over the limit is refused', async () => {
    // Research asks first (one responder), then the writer delegates two helpers: 3 > 2.
    const definition = collaborationCorral();
    definition.limits = { ...definition.limits, maxSpawns: 2 };
    definition.capabilityLinks = [
      { id: 'cap1', kind: 'question', sourceNodeId: 'research', targetNodeId: 'respond' },
      { id: 'cap2', kind: 'delegate', sourceNodeId: 'write', targetNodeId: 'helper' },
    ];
    for (const role of definition.roles) {
      if (role.id === 'researcher')
        role.allowedCollaborationTools = ['ask', 'read_artifact', 'submit_result'];
      if (role.id === 'writer') {
        role.allowedCollaborationTools = [
          'spawn_subagents',
          'await_tasks',
          'read_artifact',
          'submit_result',
        ];
      }
    }
    const { transport } = runtime();
    const { runId, events } = await run(transport, definition);
    const final = await waitForProjection(transport, runId, settled);
    await drain();
    expect(byNode(final, 'respond')).toHaveLength(1);
    expect(byNode(final, 'helper')).toEqual([]);
    const limit = events.find((e) => e.type === 'limit.reached');
    expect(limit?.type === 'limit.reached' && limit.payload).toMatchObject({
      limitKind: 'spawns',
      used: 1,
      max: 2,
    });
  });

  it('refuses a reply to a question this execution was not asked', async () => {
    const { transport } = runtime({
      script: async (input, host) => {
        if (input.nodeId !== 'write') return null;
        const reply = await host.invokeTool({
          name: 'reply',
          args: { questionId: 'q_unknown', body: 'Not mine to answer.', evidenceRefs: [] },
        });
        return reply.ok ? null : { outcome: 'failed', error: reply.error.message };
      },
    });
    const definition = collaborationCorral();
    for (const role of definition.roles)
      if (role.id === 'writer') role.allowedCollaborationTools.push('reply');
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
    const helperArtifacts = Object.values(final.artifacts).filter((a) => a.name === 'notes-part');
    expect(helperArtifacts).toHaveLength(2);
    expect(new Set(helperArtifacts.map((a) => a.artifactId)).size).toBe(2);
    // Research read each child's submitted version, and the read is on record.
    const [research] = byNode(final, 'research');
    expect(final.artifactReads[research?.executionId ?? '']?.sort()).toEqual(
      helperArtifacts.map((a) => a.artifactVersionId).sort(),
    );
  });

  it('only submitted versions move on; a draft that was never submitted does not', async () => {
    const { transport } = runtime({
      script: async (input, host) => {
        if (input.nodeId !== 'write') return null;
        const draft = await host.invokeTool({
          name: 'write_artifact',
          args: { text: 'unsubmitted draft' },
        });
        const final = await host.invokeTool({
          name: 'write_artifact',
          args: { text: 'submitted draft' },
        });
        if (!draft.ok || !final.ok) return { outcome: 'failed', error: 'write failed' };
        await host.invokeTool({
          name: 'submit_result',
          args: { artifactVersionIds: [final.result.artifactVersionId] },
        });
        return { outcome: 'succeeded' };
      },
    });
    const { runId } = await run(transport);
    const final = await waitForProjection(transport, runId, settled);
    expect(final.output?.artifactVersionIds).toHaveLength(1);
    expect(await transport.getArtifactText(runId, final.output?.artifactVersionIds[0] ?? '')).toBe(
      'submitted draft',
    );
  });
});

it('records what a delegating role called each task and keeps it out of the child input', async () => {
  const refusals: string[] = [];
  const { transport, started } = runtime({
    collaborate: false,
    script: async (input, host) => {
      if (input.nodeId !== 'research') return null;
      const refused = await host.invokeTool({
        name: 'spawn_subagents',
        args: { tasks: [{ targetNodeId: 'helper', brief: 'Read.', title: 7 }] },
      });
      if (!refused.ok) refusals.push(refused.error.code);
      const spawned = await host.invokeTool({
        name: 'spawn_subagents',
        args: {
          tasks: [
            {
              targetNodeId: 'helper',
              brief: 'Read the notes.',
              title: `  Summarise\n the   notes ${'가'.repeat(100)}`,
            },
            { targetNodeId: 'helper', brief: 'Check the dates.' },
            { targetNodeId: 'helper', brief: 'List the names.', title: '   ' },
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
      event.type === 'task.created' && event.payload.nodeId === 'helper'
        ? [event.payload.label]
        : [],
    ),
  ).toEqual([label, undefined, undefined]);
  expect(
    byNode(projection, 'helper').map((execution) => projection.tasks[execution!.taskId]?.label),
  ).toEqual([label, undefined, undefined]);
  expect(JSON.stringify(started.filter((input) => input.nodeId === 'helper'))).not.toContain(
    'Summarise',
  );
});
