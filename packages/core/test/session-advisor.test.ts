import type {
  AgentAdapter,
  AgentHost,
  AgentStartInput,
  CreateRunRequest,
  DeliveredDirective,
  EffectiveHarnessSnapshot,
  RequestPermit,
  ToolOutcome,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import {
  buildRunRequest,
  Coordinator,
  canonicalJson,
  createWorkStarter,
  exportRunArchive,
  type HarnessResolver,
  InMemoryRunStore,
  SESSION_ADVISOR_NAME,
  SESSION_ADVISOR_PROMPT,
  type SessionAdvisor,
} from '../src/index.ts';

import { request } from './request-fixtures.ts';

const choice = { modelProfile: 'model-a' };
const ON = { modelProfile: 'model-b' };

describe('session advisor selection', () => {
  it('an advisor is opt-in and only receives read capabilities available to the main agent', () => {
    const body = request({ mode: 'live' });
    expect(buildRunRequest(body).advisor).toBeUndefined();
    const plain = buildRunRequest(body, { advisor: ON });
    expect(plain.advisor).toEqual({
      name: SESSION_ADVISOR_NAME,
      prompt: SESSION_ADVISOR_PROMPT,
      modelProfile: 'model-b',
      allowedWorkTools: [],
      allowedCollaborationTools: ['read_artifact'],
      outputContract: 'text',
    });
    const copy = buildRunRequest(body, {
      advisor: ON,
      workspace: { mode: 'copy' },
      webSearch: true,
    });
    expect(copy.main.allowedWorkTools).toEqual(
      expect.arrayContaining([
        'run_command',
        'write_file',
        'list_files',
        'read_file',
        'search',
        'read_document',
      ]),
    );
    expect(copy.advisor?.allowedWorkTools.slice().sort()).toEqual([
      'list_files',
      'read_document',
      'read_file',
      'search',
    ]);
    expect(copy.advisor?.allowedCollaborationTools).toEqual(['read_artifact']);
  });

  it('reports an unsupported advisor effort on its own chooser even with a shared model', async () => {
    const planner = createWorkStarter({
      prepareModels: () => ({
        ok: true,
        models: {
          'model-a': {
            profile: 'model-a',
            provider: 'fixture',
            modelId: 'fixture',
            auth: 'api_key',
            reasoning: { levels: ['low'], providerDefault: true },
          },
        },
      }),
      startRun: () => {
        throw new Error('Unsupported advisor effort must not start work');
      },
    });
    const body = request({
      mode: 'live',
      choice: { ...choice, reasoning: { mode: 'fixed', level: 'low' } },
    });
    const context = {
      sessionAdvisor: { ...choice, reasoning: { mode: 'fixed', level: 'high' } as const },
    };
    const error = { code: 'CAPABILITY_DENIED', reason: 'advisor_model' };
    expect(await planner.prepare(body, context)).toMatchObject({
      ready: false,
      problems: [{ field: 'advisor', ...error }],
    });
    expect(await planner.start(body, context)).toMatchObject({ runId: null, receipt: { error } });
  });

  it.each([
    ['separate advisor profile', 'model-a', 'advisor', ['model-a', 'model-b']],
    ['shared main and advisor profile', 'model-b', 'model', ['model-b']],
  ] as const)(
    'reports the unavailable %s on the correct chooser before creating work',
    async (_label, modelProfile, field, expectedProfiles) => {
      const models: string[][] = [];
      const planner = createWorkStarter({
        prepareModels: (profiles) => {
          models.push(profiles);
          return {
            ok: false,
            error: { code: 'MODEL_UNAVAILABLE', message: 'model-b: no credentials' },
          };
        },
        startRun: () => {
          throw new Error('A model is unavailable');
        },
      });
      const body = request({ mode: 'live', choice: { modelProfile } });
      const readiness = await planner.prepare(body, { sessionAdvisor: ON });
      expect(models).toEqual([expectedProfiles]);
      expect(readiness).toEqual({
        ready: false,
        problems: [
          {
            field,
            code: 'MODEL_UNAVAILABLE',
            message: 'model-b: no credentials',
            ...(field === 'advisor' ? { reason: 'advisor_model' } : {}),
          },
        ],
      });
      expect(await planner.start(body, { sessionAdvisor: ON })).toMatchObject({
        runId: null,
        receipt: { error: { code: 'MODEL_UNAVAILABLE' } },
      });
    },
  );
});

async function until(done: () => boolean, what = 'the condition') {
  const deadline = Date.now() + 3_000;
  const host = globalThis as unknown as { setImmediate(fn: () => void): unknown };
  while (!done() && Date.now() < deadline)
    await new Promise<void>((resolve) => host.setImmediate(resolve));
  if (!done()) throw new Error(`timed out waiting for ${what}`);
}

interface Run {
  /** The main agent's model requests, and what it awaits before the given one. */
  lead?: { turns?: number; before?: (turn: number) => Promise<void> };
  advisor?: Partial<ScriptedAgentOptions>;
  harnesses?: HarnessResolver;
  files?: ConstructorParameters<typeof Coordinator>[0]['files'];
  harness?: CreateRunRequest['harness'];
  advisorChoice?: SessionAdvisor | null;
  act?: (input: AgentStartInput, host: AgentHost) => Promise<void>;
  tools?: ConstructorParameters<typeof Coordinator>[0]['tools'];
  /** The conversation's roles read and write files. */
  fileTools?: boolean;
}

/** A conversation started through the request starter on a Coordinator, scripted agents only. */
async function conversation(options: Run = {}) {
  const permits: DeliveredDirective[][] = [];
  // The lead answers with its last reply after its requests; it delegates nothing.
  const leadAgent = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input, host) => {
      // A bound work style is simulated in mock mode, as the pi worker does.
      if (input.harness) await host.simulateHarness?.();
      await options.act?.(input, host);
      let last = '';
      for (let turn = 1; turn <= (options.lead?.turns ?? 1); turn++) {
        await options.lead?.before?.(turn);
        const permit = await host.prepareModelRequest();
        permits.push(permit.directives);
        await host.modelRequestDispatched?.(permit.modelCallId);
        await host.observe({
          kind: 'model_completed',
          modelCallId: permit.modelCallId,
          text: `answer ${turn}`,
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        last = permit.modelCallId;
      }
      return { outcome: 'succeeded', finalTextModelCallId: last };
    },
  });
  const advisorAgent = new ScriptedAgentAdapter({ turns: 1, ...options.advisor });
  const agents: AgentAdapter = {
    start: (input, host) =>
      (input.assignment.kind === 'advisor' ? advisorAgent : leadAgent).start(input, host),
  };
  const store = new InMemoryRunStore();
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents,
    ...(options.harnesses ? { harnesses: options.harnesses } : {}),
    ...(options.files ? { files: options.files } : {}),
    ...(options.tools ? { tools: options.tools } : {}),
  });
  const starter = createWorkStarter({
    fileTools: () => (options.fileTools ? { mode: 'copy' } : { mode: 'none', reason: 'unlinked' }),
    startRun: (body) => coordinator.startRun(body),
  });
  const result = await starter.start(
    request({
      commandId: 'cmd_chat',
      sessionId: 'session_chat',
      brief: 'Fix the bug',
      choice,
      ...(options.harness ? { harness: options.harness } : {}),
    }),
    { sessionAdvisor: options.advisorChoice === undefined ? ON : options.advisorChoice },
  );
  const runId = result.runId;
  if (!runId) throw new Error(JSON.stringify(result.receipt));
  const projection = () => coordinator.getSnapshot(runId).projection;
  const ended = () =>
    until(
      () => ['succeeded', 'failed', 'cancelled'].includes(projection().status),
      'the run to end',
    ).catch((error) => {
      const p = projection();
      throw new Error(
        `${error} ${p.status} ${JSON.stringify(Object.values(p.executions).map((e) => [e.purpose, e.status, e.modelCallIds.length, e.waitingOn]))}`,
      );
    });
  return { coordinator, store, runId, projection, ended, permits };
}

const question = 'Which error explains this timeout? The socket opens, then stalls.';
const ask = (host: AgentHost, body = question) =>
  host.invokeTool({ name: 'ask_advisor', args: { question: body } });
const consult = async (_input: AgentStartInput, host: AgentHost) => {
  await ask(host);
};
const advisors = (c: Awaited<ReturnType<typeof conversation>>) =>
  Object.values(c.projection().executions).filter((e) => e.purpose === 'advisor');
describe('on-demand consultation', () => {
  it('applies the selected effort to advisor requests only', async () => {
    const reasoning = { mode: 'fixed', level: 'high' } as const;
    const advisorPermits: RequestPermit[] = [];
    const c = await conversation({
      act: consult,
      advisorChoice: { ...ON, reasoning },
      advisor: {
        reply: (_turn, _input, permit) => {
          advisorPermits.push(permit);
          return 'Check the timeout.';
        },
      },
    });
    await c.ended();
    expect(advisorPermits).toMatchObject([
      {
        profile: ON.modelProfile,
        reasoning: { requested: reasoning, resolved: 'high', source: 'fixed' },
      },
    ]);
    const calls = Object.values(c.projection().modelCalls);
    expect(calls.find((call) => call.profile === ON.modelProfile)?.reasoning).toEqual(
      advisorPermits[0]?.reasoning,
    );
    expect(
      calls.filter((call) => call.profile === choice.modelProfile).map((call) => call.reasoning),
    ).toEqual([undefined]);
  });

  it('keeps a selected model idle through multiple turns and the end of a request', async () => {
    const c = await conversation({ lead: { turns: 7 } });
    await c.ended();
    expect(c.coordinator.getRunSnapshot(c.runId)?.advisor?.modelProfile).toBe(ON.modelProfile);
    expect(c.projection().status).toBe('succeeded');
    expect(advisors(c)).toEqual([]);
    expect(Object.keys(c.projection().modelCalls)).toHaveLength(7);
  });
  it.each(['main', 'inspect'])(
    'returns advice just to the asking %s execution',
    async (purpose) => {
      const replies: ToolOutcome[] = [];
      const starts: AgentStartInput[] = [];
      const nested: ToolOutcome[] = [];
      const c = await conversation({
        act: async (input, host) => {
          if (input.purpose === purpose) {
            replies.push(await ask(host));
            return;
          }
          const child = await host.invokeTool({
            name: 'spawn_subagents',
            args: { tasks: [{ title: 'Read', brief: 'Find the source of the timeout.' }] },
          });
          if (child.ok)
            await host.invokeTool({ name: 'await_tasks', args: { taskIds: child.result.taskIds } });
        },
        advisor: {
          script: async (input, host) => {
            starts.push(input);
            nested.push(await ask(host));
            nested.push(
              await host.invokeTool({ name: 'run_command', args: { command: 'echo no' } }),
            );
            return null;
          },
          reply: () => 'Check the read timeout.',
        },
      });
      await c.ended();
      expect(replies).toMatchObject([{ ok: true, result: { answer: 'Check the read timeout.' } }]);
      expect(nested.map((r) => r.ok)).toEqual([false, false]);
      expect(starts).toHaveLength(1);
      expect(starts[0]?.inputs.map((x) => x.text)).toEqual([question]);
      expect(starts[0]?.conversation).toBeUndefined();
      const parent = advisors(c)[0]?.parentExecutionId;
      expect(parent && c.projection().executions[parent]?.purpose).toBe(purpose);
      const link = advisors(c)[0]?.consultation;
      expect(link?.toolCallId).toBe(replies[0]?.toolCallId);
      expect(c.projection().toolCalls[link!.toolCallId]).toMatchObject({
        name: 'ask_advisor',
        executionId: parent,
        resultRef: expect.any(String),
      });
      expect(JSON.stringify(c.store.readEvents(c.runId, 0))).not.toContain(question);
      expect(c.projection().status).toBe('succeeded');
      expect(c.permits.flat()).toEqual([]);
      const final = c.projection().output?.artifactVersionIds ?? [];
      expect(final).toHaveLength(1);
      expect(c.store.getArtifactText(c.runId, final[0]!)).toBe('answer 1');
      const record = JSON.stringify(exportRunArchive(c.store, c.runId));
      expect(record).not.toContain(question);
      expect(record).not.toContain('Check the read timeout.');
    },
  );
  it.each([true, false])(
    'refuses invalid consultations without calling a model (enabled=%s)',
    async (enabled) => {
      const replies: ToolOutcome[] = [];
      const c = await conversation({
        advisorChoice: enabled ? ON : null,
        act: async (_, host) => {
          replies.push(await ask(host, enabled ? '   ' : question));
        },
      });
      await c.ended();
      expect(replies).toMatchObject([{ ok: false }]);
      expect(advisors(c)).toEqual([]);
      expect(c.projection().status).toBe('succeeded');
    },
  );
  it('keeps both investigation slots after advice and refuses a third investigation', async () => {
    const outcomes: ToolOutcome[] = [];
    const c = await conversation({
      act: async (input, host) => {
        if (input.purpose !== 'main') return;
        outcomes.push(await ask(host));
        const spawn = (titles: string[]) =>
          host.invokeTool({
            name: 'spawn_subagents',
            args: { tasks: titles.map((title) => ({ title, brief: `Check ${title}.` })) },
          });
        const pair = await spawn(['Timeout', 'Retries']);
        outcomes.push(pair);
        if (!pair.ok) return;
        await host.invokeTool({ name: 'await_tasks', args: { taskIds: pair.result.taskIds } });
        outcomes.push(await spawn(['Backoff']));
      },
    });
    await c.ended();
    expect(outcomes).toMatchObject([
      { ok: true },
      { ok: true },
      { ok: false, error: { code: 'LIMIT_REACHED' } },
    ]);
    expect(advisors(c)).toHaveLength(1);
    expect(
      Object.values(c.projection().executions).filter((e) => e.purpose === 'inspect'),
    ).toHaveLength(2);
  });
  it('reports a failed consultation once and lets the assistant finish', async () => {
    const replies: ToolOutcome[] = [];
    const c = await conversation({
      act: async (_, host) => {
        replies.push(await ask(host));
      },
      advisor: { script: async () => ({ outcome: 'failed', error: 'unavailable' }) },
    });
    await c.ended();
    expect(replies).toMatchObject([{ ok: false }]);
    expect(advisors(c)).toMatchObject([{ status: 'failed' }]);
    expect(c.projection().status).toBe('succeeded');
  });
  it('stops an active consultation with its caller and does not publish a late answer', async () => {
    const hold = new Gate();
    const c = await conversation({ act: consult, advisor: { beforeReply: () => hold.wait() } });
    await until(() => advisors(c).length > 0);
    c.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_consultation',
      runId: c.runId,
      type: 'cancel',
      expectedControlRevision: c.projection().controlRevision,
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
    hold.open();
    await c.ended();
    expect(c.projection().status).toBe('cancelled');
    expect(advisors(c)).toMatchObject([{ status: 'cancelled' }]);
    expect(c.projection().output).toBeFalsy();
  });

  it('a steer to the conversation’s advisor is refused and makes no directive', async () => {
    const hold = new Gate();
    const c = await conversation({ act: consult, advisor: { beforeReply: () => hold.wait() } });
    const advisorOf = () =>
      Object.values(c.projection().executions).find((e) => e.purpose === 'advisor');
    await until(() => advisorOf() !== undefined, 'the advisor to start');
    const advisor = advisorOf()?.executionId ?? '';
    const steer = () =>
      c.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'steer_advisor',
        runId: c.runId,
        type: 'steer',
        payload: { targetExecutionId: advisor, text: 'Stop advising.', delivery: 'next_request' },
      });
    const receipt = steer();
    expect(receipt).toMatchObject({ status: 'rejected', error: { code: 'CAPABILITY_DENIED' } });
    expect(steer()).toEqual(receipt);
    const directives = c.store
      .readEvents(c.runId, 0)
      .filter((event) => event.type.startsWith('directive.'));
    expect(directives).toEqual([]);
    hold.open();
    await c.ended();
  });

  it('a search the session agents do not have is refused and reaches no provider', async () => {
    const reached: unknown[] = [];
    const results: string[] = [];
    const c = await conversation({
      tools: {
        execute: async (call) => {
          reached.push(call);
          return { results: [] };
        },
      },
      act: consult,
      advisor: {
        script: async (_input, host) => {
          const permit = await host.prepareModelRequest();
          await host.modelRequestDispatched?.(permit.modelCallId);
          await host.observe({
            kind: 'model_completed',
            modelCallId: permit.modelCallId,
            text: 'reviewing',
            usage: { inputTokens: 1, outputTokens: 1 },
          });
          for (const args of [{ query: 'x' }, { query: 'x', provider: 'web' }]) {
            const outcome = await host.invokeTool({ name: 'search', args });
            results.push(outcome.ok ? 'ok' : outcome.error.code);
          }
          const document = await host.invokeTool({
            name: 'read_document',
            args: { documentId: 'doc_1' },
          });
          results.push(document.ok ? 'ok' : document.error.code);
          return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
        },
      },
    });
    await c.ended();
    expect(results).toEqual(['CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'CAPABILITY_DENIED']);
    expect(reached).toEqual([]);
    expect(c.projection().status).toBe('succeeded');
  });

  it('the main agent’s work style denies the advisor’s reads', async () => {
    const readFile = {
      name: 'read_file',
      source: 'corral',
      schemaHash: 'd'.repeat(64),
      exposure: 'direct',
      sideEffect: 'none',
      annotations: { readOnlyHint: true },
    };
    const askAdvisor = { ...readFile, name: 'ask_advisor' };
    const descriptorHash = (descriptor: unknown) =>
      bytesToHex(sha256(utf8ToBytes(canonicalJson(descriptor))));
    const style = {
      binding: { profileId: 'writing', revision: 1 },
      snapshotHash: 'a'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'trusted-native',
      resources: [],
      allowedTools: ['read_file', 'ask_advisor'],
      tools: [readFile, askAdvisor],
      diagnostics: [],
      permissionPolicies: [
        {
          default: 'ask',
          rules: [
            { tool: 'read_file', action: 'deny', path: { argument: 'path', prefix: 'secrets' } },
            { tool: 'read_file', action: 'allow', descriptorHash: descriptorHash(readFile) },
            { tool: 'ask_advisor', action: 'ask' },
          ],
        },
      ],
    } as unknown as EffectiveHarnessSnapshot;
    const executed: unknown[] = [];
    const questions: ToolOutcome[] = [];
    const results: string[] = [];
    const c = await conversation({
      fileTools: true,
      harness: style.binding,
      harnesses: {
        resolve: () => JSON.parse(JSON.stringify(style)) as EffectiveHarnessSnapshot,
        readSkill: () => ({ text: 'x', sha256: 'e'.repeat(64) }),
      } as unknown as HarnessResolver,
      files: {
        available: () => true,
        execute: async (call) => {
          executed.push(call.args.path);
          return { text: 'one line' };
        },
      },
      act: async (_, host) => {
        questions.push(await ask(host));
      },
      advisor: {
        script: async (_input, host) => {
          const permit = await host.prepareModelRequest();
          await host.modelRequestDispatched?.(permit.modelCallId);
          await host.observe({
            kind: 'model_completed',
            modelCallId: permit.modelCallId,
            text: 'reviewing',
            usage: { inputTokens: 1, outputTokens: 1 },
          });
          for (const path of ['secrets/key.txt', 'notes/a.txt']) {
            const outcome = await host.invokeTool({ name: 'read_file', args: { path } });
            results.push(outcome.ok ? 'ok' : outcome.error.code);
          }
          return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
        },
      },
    });
    const pending = () =>
      c.store.readEvents(c.runId, 0).find((e) => e.type === 'approval.requested')?.payload;
    await until(() => !!pending());
    expect(executed).toEqual([]);
    const approval = pending()!;
    expect(
      c.coordinator.submit({
        schemaVersion: '0.1',
        runId: c.runId,
        commandId: 'approve_question',
        type: 'resolve_approval',
        expectedControlRevision: c.projection().controlRevision,
        payload: {
          approvalId: approval.approvalId,
          subjectVersionId: approval.subjectVersionIds[0]!,
          decision: 'approve',
        },
      }).status,
    ).toBe('applied');
    await c.ended();
    expect(questions).toMatchObject([{ ok: true }]);
    const snapshot = c.coordinator.getRunSnapshot(c.runId);
    expect(snapshot?.harnesses?.main?.binding).toEqual(style.binding);
    expect(snapshot?.advisor?.harness).toBeUndefined();
    await c.ended();
    expect(c.projection().status).toBe('succeeded');
    expect(results).toEqual(['CAPABILITY_DENIED', 'ok']);
    expect(executed).toEqual(['notes/a.txt']);
  });
});
