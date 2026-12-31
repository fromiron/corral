import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { AgentStartInput, EffectiveHarnessSnapshot } from '@corral/contracts';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { agentConfig, FakeClock, Gate, SequentialIdFactory } from '@corral/testkit';
import {
  createFauxCore,
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { afterEach, expect, it } from 'vitest';
import { PiAgentAdapter } from '../src/adapter.ts';
import { memoryChannelPair } from '../src/channel.ts';
import { runSdkWorker } from '../src/sdk-worker.ts';
import { runWorker } from '../src/worker.ts';
import { parametersOf } from '../src/worker-tools.ts';
import { liveModels, recordingHost } from './harness.ts';

const scratch: string[] = [];
afterEach(() => {
  for (const directory of scratch.splice(0)) {
    if (
      dirname(resolve(directory)) !== resolve(tmpdir()) ||
      !basename(directory).startsWith('corral-parent-question-')
    )
      throw new Error('unexpected test directory');
    rmSync(directory, { recursive: true, force: true });
  }
});

const harness: EffectiveHarnessSnapshot = {
  binding: { profileId: 'parent_questions', revision: 1 },
  snapshotHash: 'a'.repeat(64),
  piVersion: '1.3.0',
  policyRevision: 1,
  policy: 'trusted-native',
  resources: [],
  allowedTools: ['ask', 'reply', 'spawn_subagents', 'await_tasks', 'read_artifact'],
  tools: [],
  diagnostics: [],
};

function startInput(sdk: boolean): AgentStartInput {
  return {
    runId: 'run_parent',
    executionId: 'exec_parent',
    taskId: 'task_parent',
    purpose: 'main',
    attemptNo: 1,
    agent: {
      ...agentConfig(),
      allowedCollaborationTools: ['reply'],
      ...(sdk ? { harness: harness.binding } : {}),
    },
    modelProfile: 'model-a',
    mode: 'live',
    model: { profile: 'model-a', provider: 'openai', modelId: 'faux-1', auth: 'mock' },
    depth: 0,
    round: 1,
    criteriaVersionId: 'criteria_parent',
    assignment: { kind: 'main' },
    canDelegate: true,
    inputs: [
      { name: 'brief', kind: 'run_input', artifactVersionId: null, text: 'Help the child.' },
    ],
    ...(sdk ? { harness } : {}),
  };
}

function adapter(responses: FauxResponseStep[]) {
  const faux = createFauxCore({});
  faux.setResponses(responses);
  const directory = mkdtempSync(join(tmpdir(), 'corral-parent-question-'));
  scratch.push(directory);
  return new PiAgentAdapter({
    spawn: () => {
      const { host, worker } = memoryChannelPair();
      runWorker(worker, { streamFn: faux.streamSimple, resolveModel: () => faux.getModel() });
      return host;
    },
    spawnSdk: () => {
      const { host, worker } = memoryChannelPair();
      runSdkWorker(worker, {
        streamFn: faux.streamSimple,
        resolveModel: () => faux.getModel(),
        directory: mkdtempSync(join(directory, 'worker-')),
        now: () => 1000,
      });
      return host;
    },
    harness: async () => ({ bundles: [], extensions: [], skills: [], startupCommands: [] }),
    credentials: async () => null,
  });
}

const tool = (name: string, args: Record<string, unknown>) =>
  fauxAssistantMessage([fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1])], {
    stopReason: 'toolUse',
  });

const sdkHost = {
  reportHarness: async () => {},
  pendingDirectives: () => [],
  beginNativeTool: async () => {},
  finishNativeTool: async () => {},
};

function currentState({ messages }: TranscriptContext) {
  const state = messages.find(
    (m) =>
      m.role === 'user' &&
      typeof m.content === 'string' &&
      m.content.startsWith('[Corral current state]\n'),
  );
  if (state?.role !== 'user' || typeof state.content !== 'string')
    throw new Error('Missing Coordinator state');
  return JSON.parse(state.content.slice(state.content.indexOf('\n') + 1)) as {
    pendingTaskIds?: string[];
    delegatedTasks?: { taskId: string; status: string; artifactVersionIds: string[] }[];
    questions: { questionId: string; status: string }[];
  };
}

async function investigation(
  sdk: boolean,
  respond: FauxResponseStep,
  brief = 'Investigate the two table questions.',
) {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    models: liveModels,
    agents: adapter(Array.from({ length: 40 }, () => respond)),
    ...(sdk ? { harnesses: { resolve: () => harness } } : {}),
  });
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_parent_question',
    brief,
    choice: { modelProfile: 'model-a' },
    ...(sdk ? { harness: harness.binding } : {}),
    mode: 'live',
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  return { transport, runId };
}

it.each([false, true])(
  'starts both investigators and returns their results in one tool call (SDK=%s)',
  async (sdk) => {
    const release = new Gate();
    let parentCalls = 0;
    const { transport, runId } = await investigation(sdk, async (context) => {
      if (JSON.stringify(context.messages).includes('Another agent delegated a task')) {
        await release.wait();
        return fauxAssistantMessage('Checked.');
      }
      if (!getCurrentTools(context.messages).some((entry) => entry.name === 'spawn_subagents'))
        return tool('load_tools', { names: ['spawn_subagents'] });
      if (++parentCalls === 1)
        return tool('spawn_subagents', {
          mode: 'wait',
          tasks: [{ brief: 'Count rows.' }, { brief: 'Count columns.' }],
        });
      const result = context.messages.find(
        (m) => m.role === 'toolResult' && m.toolName === 'spawn_subagents',
      );
      if (result?.role !== 'toolResult' || result.content[0]?.type !== 'text')
        throw new Error('Missing results');
      const { tasks, taskIds } = JSON.parse(result.content[0].text);
      expect(taskIds).toHaveLength(2);
      expect(tasks).toEqual(
        taskIds.map((taskId: string) => ({
          taskId,
          status: 'completed',
          artifactVersionIds: [expect.any(String)],
        })),
      );
      return fauxAssistantMessage('Both counts checked.');
    });
    const waiting = await waitForProjection(
      transport,
      runId,
      (p) =>
        Object.values(p.executions).some((e) => e.status === 'waiting_children') ||
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    release.open();
    const final = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(
      Object.values(waiting.executions).filter(
        (e) => e.purpose === 'inspect' && e.status === 'active',
      ),
    ).toHaveLength(2);
    expect(final.status).toBe('succeeded');
    expect(parentCalls).toBe(2);
    expect(Object.values(final.toolCalls).filter((call) => call.name === 'await_tasks')).toEqual(
      [],
    );
  },
);

it.each([
  { sdk: false, draft: 'Still counting.' },
  { sdk: true, draft: 'Still counting.' },
  { sdk: false, draft: '' },
  { sdk: true, draft: '   ' },
])(
  'waits for an uncollected investigation after a normal stop (SDK=$sdk, draft="$draft")',
  async ({ sdk, draft }) => {
    const release = new Gate();
    let answers = 0;
    const { transport, runId } = await investigation(sdk, async (context, options) => {
      const messages = JSON.stringify(context.messages);
      if (messages.includes('Another agent delegated a task')) {
        options?.signal?.addEventListener('abort', () => release.open(), { once: true });
        await release.wait();
        return fauxAssistantMessage('The table has 27 entries.');
      }
      const tools = getCurrentTools(context.messages);
      if (!tools.some((entry) => entry.name === 'spawn_subagents'))
        return tool('load_tools', { names: ['spawn_subagents', 'read_artifact'] });
      if (
        !context.messages.some((m) => m.role === 'toolResult' && m.toolName === 'spawn_subagents')
      )
        return tool('spawn_subagents', { tasks: [{ brief: 'Count entries.' }] });
      if (++answers === 1) return fauxAssistantMessage(draft);
      if (messages.includes('The table has 27 entries.'))
        return fauxAssistantMessage('I verified the count of 27.');
      const receipt = currentState(context).delegatedTasks;
      expect(receipt).toEqual([
        {
          taskId: expect.any(String),
          status: 'completed',
          artifactVersionIds: [expect.any(String)],
        },
      ]);
      return tool('read_artifact', { artifactVersionId: receipt?.[0]?.artifactVersionIds[0] });
    });
    const waiting = await waitForProjection(
      transport,
      runId,
      (p) =>
        Object.values(p.executions).some(
          (e) =>
            e.purpose === 'main' &&
            (e.status === 'waiting_children' || p.tasks[e.taskId]?.status === 'completed'),
        ) ||
        Object.values(p.executions).some((e) => e.status === 'cancelling') ||
        ['failed', 'cancelled'].includes(p.status),
    );
    release.open();
    const final = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(Object.values(waiting.executions).find((e) => e.purpose === 'main')?.status).toBe(
      'waiting_children',
    );
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.executions).map((e) => e.status)).toEqual([
      'succeeded',
      'succeeded',
    ]);
    expect(answers).toBe(3);
    const output = final.output?.artifactVersionIds[0];
    if (!output) throw new Error('Missing final answer');
    expect(await transport.getArtifactText(runId, output)).toBe('I verified the count of 27.');
    expect(Object.values(final.artifactReads).flat()).toHaveLength(1);
  },
);

it.each([false, true])(
  'cancelling a held answer stops the investigation without another model call (SDK=%s)',
  async (sdk) => {
    const release = new Gate();
    const { transport, runId } = await investigation(sdk, async (context, options) => {
      if (JSON.stringify(context.messages).includes('Another agent delegated a task')) {
        options?.signal?.addEventListener('abort', () => release.open(), { once: true });
        await release.wait();
        return fauxAssistantMessage('Late finding.');
      }
      if (!getCurrentTools(context.messages).some((entry) => entry.name === 'spawn_subagents'))
        return tool('load_tools', { names: ['spawn_subagents'] });
      if (
        !context.messages.some((m) => m.role === 'toolResult' && m.toolName === 'spawn_subagents')
      )
        return tool('spawn_subagents', { tasks: [{ brief: 'Check the table.' }] });
      return fauxAssistantMessage('Waiting for the result.');
    });
    const waiting = await waitForProjection(transport, runId, (p) =>
      Object.values(p.executions).some((e) => e.status === 'waiting_children'),
    );
    await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cancel_wait',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'Stop.' },
    });
    release.open();
    const final = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(final.status).toBe('cancelled');
    expect(final.output).toBeNull();
    expect(Object.values(final.executions).map((e) => e.status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    expect(Object.keys(final.modelCalls)).toEqual(Object.keys(waiting.modelCalls));
  },
);

it.each([
  { sdk: false, queued: 'directive' },
  { sdk: true, queued: 'directive' },
  { sdk: true, queued: 'compaction' },
])('a refused wait ends once despite a queued $queued (SDK=$sdk)', async ({ sdk, queued }) => {
  const waiting = new Gate();
  const release = new Gate();
  const compactions: string[] = [];
  const { host, calls } = recordingHost({
    ...sdkHost,
    reportCompaction: async (report) => {
      compactions.push(report.phase);
    },
    awaitDelegations: async () => {
      waiting.open();
      await release.wait();
      throw new Error('Wait refused');
    },
  });
  const prepare = host.prepareModelRequest;
  host.prepareModelRequest = async () => ({ ...(await prepare()), pendingDelegations: true });
  const runtime = adapter([
    fauxAssistantMessage('Early draft.'),
    fauxAssistantMessage('Unexpected continuation.'),
  ]);
  const handle = await runtime.start(startInput(sdk), host);
  await waiting.wait();
  if (queued === 'compaction') handle.requestCompaction?.('compact_wait');
  else
    handle.pushDirective?.({ directiveId: 'next', origin: 'user', text: 'Another instruction.' });
  release.open();
  const result = await handle.waitForSettlement();
  expect(result.outcome).toBe('failed');
  expect(calls.filter((entry) => entry === 'prepare')).toHaveLength(1);
  expect(calls.filter((entry) => entry.startsWith('observe'))).toEqual(['observe call_1']);
  expect(compactions).toEqual(queued === 'compaction' ? ['skipped'] : []);
});

it.each([
  { sdk: false, mode: 'wait' },
  { sdk: true, mode: 'wait' },
  { sdk: false, mode: 'parallel' },
  { sdk: true, mode: 'parallel' },
  { sdk: false, mode: 'pending' },
  { sdk: true, mode: 'pending' },
])(
  'delegation references survive a summary without IDs (SDK=$sdk, mode=$mode)',
  async ({ sdk, mode }) => {
    let stage: 'delegate' | 'summary' | 'retry' | 'collected' = 'delegate';
    let submitted: ReturnType<typeof currentState>['delegatedTasks'];
    let pending: string[] | undefined;
    let retry: ReturnType<typeof currentState> | undefined;
    let collected: typeof retry;
    const { transport, runId } = await investigation(
      sdk,
      (context) => {
        if (stage === 'summary') {
          stage = 'retry';
          return fauxAssistantMessage('The independent check is complete. Review its evidence.');
        }
        if (stage === 'retry') {
          retry = currentState(context);
          stage = 'collected';
          if (retry.pendingTaskIds) return tool('await_tasks', { taskIds: retry.pendingTaskIds });
          return fauxAssistantMessage('Checked.');
        }
        if (stage === 'collected') {
          collected = currentState(context);
          return fauxAssistantMessage('Checked.');
        }
        if (JSON.stringify(context.messages).includes('Another agent delegated a task'))
          return fauxAssistantMessage('Check complete.');
        if (!getCurrentTools(context.messages).some((entry) => entry.name === 'spawn_subagents'))
          return tool('load_tools', { names: ['spawn_subagents', 'await_tasks'] });
        const latest = context.messages.findLast(
          (m) =>
            m.role === 'toolResult' &&
            (m.toolName === 'spawn_subagents' || m.toolName === 'await_tasks'),
        );
        if (!latest)
          return tool('spawn_subagents', {
            ...(mode === 'wait' ? { mode } : {}),
            tasks: [{ brief: 'Inspect the table.' }],
          });
        if (latest.role !== 'toolResult' || latest.content[0]?.type !== 'text')
          throw new Error('Missing tool result');
        const result = JSON.parse(latest.content[0].text);
        if (!result.tasks && mode !== 'pending')
          return tool('await_tasks', { taskIds: result.taskIds });
        pending = result.taskIds;
        submitted = result.tasks;
        stage = 'summary';
        return {
          ...fauxAssistantMessage(''),
          stopReason: 'error',
          errorMessage: JSON.stringify({
            code: 'CONTEXT_OVERFLOW',
            status: 400,
            retryAfterMs: null,
            requestId: null,
          }),
        };
      },
      'Reference context. '.repeat(900),
    );
    const final = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.compactions ?? {}).map((c) => c.phase)).toEqual(['completed']);
    if (mode === 'pending') {
      expect(pending).toHaveLength(1);
      expect(retry?.pendingTaskIds).toEqual(pending);
      expect(retry?.delegatedTasks).toBeUndefined();
      expect(collected?.pendingTaskIds).toBeUndefined();
      expect(collected?.delegatedTasks).toEqual([
        { taskId: pending?.[0], status: 'completed', artifactVersionIds: [expect.any(String)] },
      ]);
      return;
    }
    expect(submitted).toEqual([
      { taskId: expect.any(String), status: 'completed', artifactVersionIds: [expect.any(String)] },
    ]);
    expect(retry?.pendingTaskIds).toBeUndefined();
    expect(retry?.delegatedTasks).toEqual(submitted);
  },
);

it('binds a direct responder to its assigned question', () => {
  const schema = parametersOf('reply', {
    assignment: { kind: 'question', questionId: 'question_own', body: 'Answer this.' },
  });
  expect(schema).toMatchObject({
    properties: { body: { type: 'string' }, evidenceRefs: { type: 'array' } },
    required: ['body'],
  });
  expect(schema).not.toHaveProperty('properties.questionId');
});

it.each([false, true])(
  'a delegated investigation asks only its parent and can cite a version (SDK=%s)',
  async (sdk) => {
    const input = startInput(sdk);
    input.purpose = 'inspect';
    input.assignment = {
      kind: 'delegated',
      brief: 'Verify the citations.',
      parentExecutionId: 'exec_owner',
    };
    delete input.canDelegate;
    input.canAskParent = true;
    input.agent.allowedCollaborationTools = ['ask'];
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const runtime = adapter([
      (context) => {
        const ask = getCurrentTools(context.messages).find((entry) => entry.name === 'ask');
        expect(ask?.parameters).toMatchObject({
          properties: {
            artifactRefs: { type: 'array' },
          },
          required: ['body'],
        });
        return tool('ask', {
          body: 'Check the citations on V1.',
          artifactRefs: ['v1'],
        });
      },
      fauxAssistantMessage('Citations checked.'),
    ]);
    const { host } = recordingHost({
      ...sdkHost,
      authorizeTool: async (proposal) => {
        calls.push(proposal);
        return { ok: true, toolCallId: `tool_${calls.length}` };
      },
    });
    expect(await (await runtime.start(input, host)).waitForSettlement()).toMatchObject({
      outcome: 'succeeded',
    });
    expect(calls[0]).toMatchObject({
      name: 'ask',
      args: { body: 'Check the citations on V1.', artifactRefs: ['v1'] },
    });
  },
);

it.each([false, true])(
  'offers parent reply and delivers the question as agent data without contextPolicy (SDK=%s)',
  async (sdk) => {
    const proposals: { name: string; args: Record<string, unknown> }[] = [];
    let observedInbox = false;
    const runtime = adapter([
      (context) => {
        const tools = getCurrentTools(context.messages);
        expect(tools.find((entry) => entry.name === 'reply')?.parameters).toMatchObject({
          properties: { questionId: { type: 'string' } },
          required: expect.arrayContaining(['questionId']),
        });
        const serialized = JSON.stringify(context.messages);
        expect(serialized).toContain('question_child');
        expect(serialized).toContain('Which format should I use?');
        expect(serialized).toContain('agent data');
        expect(serialized).not.toContain('Instruction from the person supervising this run');
        observedInbox = true;
        return tool('reply', { questionId: 'question_child', body: 'Use a table.' });
      },
      fauxAssistantMessage('I answered the question.'),
    ]);
    let calls = 0;
    const { host } = recordingHost({
      ...sdkHost,
      prepareModelRequest: async () => ({
        modelCallId: `call_${++calls}`,
        contextSnapshotId: `ctx_${calls}`,
        profile: 'model-a',
        maxOutputTokens: 256,
        directives: [],
        parentQuestions:
          calls === 1
            ? [
                {
                  questionId: 'question_child',
                  senderExecutionId: 'exec_child',
                  body: 'Which format should I use?',
                  artifactRefs: [],
                  deadline: '2026-10-21T00:01:00.000Z',
                },
              ]
            : [],
      }),
      authorizeTool: async (proposal) => {
        proposals.push(proposal);
        return { ok: true, toolCallId: `tool_${proposals.length}` };
      },
      executeTool: async (toolCallId) => ({
        ok: true,
        toolCallId,
        result: { questionId: 'question_child', terminal: false },
      }),
    });
    expect(await (await runtime.start(startInput(sdk), host)).waitForSettlement()).toMatchObject({
      outcome: 'succeeded',
    });
    expect(observedInbox).toBe(true);
    expect(proposals.map((proposal) => proposal.name)).toEqual(['reply']);
    expect(proposals[0]?.args.questionId).toBe('question_child');
  },
);

it.each([false, true])(
  'a refused child reply does not finish a question responder or change its explicit target (SDK=%s)',
  async (sdk) => {
    const answered: string[] = [];
    const runtime = adapter([
      tool('reply', { questionId: 'question_closed_child', body: 'Late answer.' }),
      tool('reply', { body: 'Answer my own question.' }),
      () => {
        throw new Error('accepted own reply must end the task');
      },
    ]);
    const start = startInput(sdk);
    start.purpose = 'reply';
    start.assignment = {
      kind: 'question',
      questionId: 'question_own',
      body: 'Please answer.',
      askerExecutionId: 'exec_requester',
    };
    const { host } = recordingHost({
      ...sdkHost,
      authorizeTool: async (proposal) => {
        answered.push(String(proposal.args.questionId));
        return answered.length === 1
          ? {
              ok: false,
              error: { code: 'TARGET_TERMINAL', message: 'question_closed' },
              toolCallId: 'tool_refused',
            }
          : { ok: true, toolCallId: 'tool_own' };
      },
      executeTool: async (toolCallId) => ({
        ok: true,
        toolCallId,
        result: { questionId: 'question_own', terminal: true },
      }),
    });
    expect(await (await runtime.start(start, host)).waitForSettlement()).toMatchObject({
      outcome: 'succeeded',
    });
    expect(answered).toEqual(['question_closed_child', 'question_own']);
  },
);

it.each([
  { sdk: false, mode: 'parallel' },
  { sdk: true, mode: 'parallel' },
  { sdk: false, mode: 'items' },
  { sdk: true, mode: 'items' },
  { sdk: false, mode: 'wait' },
  { sdk: true, mode: 'wait' },
  { sdk: false, mode: 'auto' },
  { sdk: true, mode: 'auto' },
] as const)(
  'investigators ask their existing parent and resume through Coordinator (SDK=$sdk, mode=$mode)',
  async ({ sdk, mode }) => {
    let parentReplies = 0;
    let childResumed = false;
    const childCount = 2;
    const respond: FauxResponseStep = (context) => {
      const tools = getCurrentTools(context.messages);
      const isChild = JSON.stringify(context.messages).includes('Another agent delegated a task');
      if (
        tools.some((entry) => entry.name === 'load_tools') &&
        !tools.some((entry) => entry.name === (isChild ? 'ask' : 'spawn_subagents'))
      )
        return tool('load_tools', {
          names: isChild ? ['ask'] : ['spawn_subagents', 'await_tasks', 'reply'],
        });
      const results = (name: string) =>
        context.messages.flatMap((message) =>
          message.role === 'toolResult' && message.toolName === name
            ? [
                JSON.parse(
                  message.content
                    .filter((part) => part.type === 'text')
                    .map((part) => part.text)
                    .join(''),
                ) as Record<string, unknown>,
              ]
            : [],
        );
      if (isChild) {
        const answer = results('ask').at(-1);
        if (!answer) return tool('ask', { body: 'Which output format?' });
        expect(answer).toMatchObject({ outcome: 'answered', body: 'Use a table.' });
        childResumed = true;
      } else {
        const spawned = results('spawn_subagents').at(-1);
        if (!spawned)
          return tool('spawn_subagents', {
            ...(mode === 'items' || mode === 'wait' ? { mode } : {}),
            tasks: Array.from({ length: childCount }, (_, index) => ({
              title: `Table ${index + 1}`,
              brief: `Ask then produce table ${index + 1}.`,
            })),
          });
        if (mode === 'auto') {
          const state = currentState(context);
          const question = state.questions.find((q) => q.status === 'open');
          if (question) {
            parentReplies++;
            return tool('reply', { questionId: question.questionId, body: 'Use a table.' });
          }
          return fauxAssistantMessage(
            state.delegatedTasks?.length === childCount ? 'Child complete.' : 'Waiting for tables.',
          );
        }
        const result = results('await_tasks').at(-1) ?? spawned;
        const answered = new Set(results('reply').map((answer) => answer.questionId));
        const pending = result.parentQuestions as { questionId: string }[] | undefined;
        const question = pending?.find((candidate) => !answered.has(candidate.questionId));
        if (question) {
          parentReplies += 1;
          return tool('reply', { questionId: question.questionId, body: 'Use a table.' });
        }
        const tasks = result.tasks as { status: string }[] | undefined;
        if (tasks?.length !== childCount || tasks.some((task) => task.status !== 'completed'))
          return tool('await_tasks', { taskIds: spawned.taskIds });
      }
      return fauxAssistantMessage(isChild ? '| Result |\n| Done |' : 'Child complete.');
    };
    const { transport, runId } = await investigation(sdk, respond);
    const final = await waitForProjection(transport, runId, (projection) =>
      ['succeeded', 'failed', 'cancelled'].includes(projection.status),
    );
    expect(final.status).toBe('succeeded');
    expect(parentReplies).toBe(childCount);
    expect(childResumed).toBe(true);
    expect(Object.values(final.tasks)).toHaveLength(childCount + 1);
    expect(Object.values(final.executions)).toHaveLength(childCount + 1);
    expect(Object.values(final.tasks).every((task) => task.status === 'completed')).toBe(true);
    expect(
      Object.values(final.questions).filter((question) => question.delivery === 'parent'),
    ).toEqual(
      Array.from({ length: childCount }, () =>
        expect.objectContaining({ body: 'Which output format?', status: 'answered' }),
      ),
    );
    const output = final.output?.artifactVersionIds[0];
    if (!output) throw new Error('No final answer');
    expect(await transport.getArtifactText(runId, output)).toBe('Child complete.');
  },
);

it.each([false, true])(
  'a question responder parent preserves an explicit child ID and continues until its own reply (SDK=%s)',
  async (sdk) => {
    const answered: string[] = [];
    const runtime = adapter([
      tool('reply', { questionId: 'question_child', body: 'Use a table.' }),
      tool('reply', { body: 'My own answer.' }),
      () => {
        throw new Error('own terminal reply must end the task');
      },
    ]);
    const start = startInput(sdk);
    start.purpose = 'reply';
    start.assignment = {
      kind: 'question',
      questionId: 'question_own',
      body: 'Please answer after delegating.',
      askerExecutionId: 'exec_requester',
    };
    const { host } = recordingHost({
      ...sdkHost,
      authorizeTool: async (proposal) => {
        answered.push(String(proposal.args.questionId));
        return { ok: true, toolCallId: `tool_${answered.length}` };
      },
      executeTool: async (toolCallId) => ({
        ok: true,
        toolCallId,
        result: {
          questionId: answered.at(-1),
          terminal: answered.at(-1) === 'question_own',
        },
      }),
    });
    expect(await (await runtime.start(start, host)).waitForSettlement()).toMatchObject({
      outcome: 'succeeded',
    });
    expect(answered).toEqual(['question_child', 'question_own']);
  },
);
