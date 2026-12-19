import type {
  AgentAdapter,
  CreateRunRequest,
  DeliveredDirective,
  EffectiveHarnessSnapshot,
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
  type HarnessResolver,
  InMemoryRunStore,
  SESSION_ADVISOR_NAME,
  SESSION_ADVISOR_PROMPT,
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
      allowedCollaborationTools: ['read_artifact', 'advise'],
      outputContract: 'notes',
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
    expect(copy.advisor?.allowedCollaborationTools).toEqual(['read_artifact', 'advise']);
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
  advisorOn?: boolean;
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
    { sessionAdvisor: options.advisorOn === false ? null : ON },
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

describe('an advisor on a meeting handoff', () => {
  it('reviews the main response and names the exact criterion from the decision', async () => {
    let reviews = 0;
    const advisorAgent = new ScriptedAgentAdapter({
      turns: 1,
      advise: () =>
        ++reviews === 1
          ? [{ severity: 'concern', note: 'No source for the claim.', criterion: 'c1' }]
          : [],
    });
    const workers = new ScriptedAgentAdapter({ turns: 3 });
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: {
        start: (input, host) =>
          (input.assignment.kind === 'advisor' ? advisorAgent : workers).start(input, host),
      },
    });
    const handoff = {
      sourceSessionId: 'meeting_source',
      targetSessionId: 'session_target',
      commandId: 'cmd_handoff',
      decisionVersionId: 'version_1',
      criteriaItemMap: [{ position: 1, itemId: 'item_1' }],
    };
    const starter = createWorkStarter({
      startRun: (body) => coordinator.startRun(body, undefined, { meetingHandoff: handoff }),
    });
    const result = await starter.start(
      request({
        commandId: 'cmd_handoff',
        sessionId: 'session_target',
        brief: 'Ship the guide',
        choice,
      }),
      { sessionCriteria: ['Cites sources.', 'One page.'], sessionAdvisor: ON },
    );
    const runId = result.runId ?? '';
    const projection = () => coordinator.getSnapshot(runId).projection;
    await until(
      () => ['succeeded', 'failed', 'cancelled'].includes(projection().status),
      'the run to end',
    );
    expect(projection().status).toBe('succeeded');
    const admitted = store
      .readEvents(runId, 0)
      .flatMap((event) => (event.type === 'advice.admitted' ? [event.payload] : []));
    expect(admitted).toHaveLength(1);
    expect(admitted[0]?.criterion).toEqual({
      criterionId: 'c1',
      criteriaVersionId: projection().currentCriteriaVersionId,
    });
    const target = projection().executions[admitted[0]?.targetExecutionId ?? ''];
    expect(target?.purpose).toBe('main');
    expect(coordinator.getRunSnapshot(runId)?.meetingHandoff).toEqual(handoff);
    expect(coordinator.getRunSnapshot(runId)?.input.criteria).toEqual([
      'Cites sources.',
      'One page.',
    ]);
  });
});

describe('a conversation with the session advisor on a Coordinator', () => {
  it('a steer to the conversation’s advisor is refused and makes no directive', async () => {
    const hold = new Gate();
    // The review falls due after three requests; the fourth waits while it is steered.
    const c = await conversation({
      lead: {
        turns: 4,
        before: async (turn) => {
          if (turn === 4) await hold.wait();
        },
      },
    });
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

  it('pins the advisor in the run’s snapshot; a run started without it has none', async () => {
    const on = await conversation();
    const off = await conversation({ advisorOn: false });
    await on.ended();
    await off.ended();
    const enabled = on.coordinator.getRunSnapshot(on.runId)!;
    expect(enabled.advisor).toMatchObject({ modelProfile: ON.modelProfile, name: 'Advisor' });
    expect(enabled.advisorReview).toEqual({ interval: 3, maxRequestsPerReview: 8 });
    expect(off.coordinator.getRunSnapshot(off.runId)?.advisor).toBeUndefined();
    expect(Object.values(off.projection().executions).map((entry) => entry.purpose)).toEqual([
      'main',
    ]);
    expect(on.projection().status).toBe('succeeded');
  });

  it('a concern from the advisor reaches the main agent’s next request', async () => {
    const given = new Gate();
    const outcomes: ToolOutcome[] = [];
    const c = await conversation({
      lead: {
        turns: 4,
        // The review falls due after three requests; the fourth waits for its advice.
        before: async (turn) => {
          if (turn === 4) await given.wait();
        },
      },
      advisor: {
        advise: () =>
          outcomes.length === 0 ? [{ severity: 'concern', note: 'The test was not run.' }] : [],
        onAdvised: (outcome) => {
          outcomes.push(outcome);
          given.open();
        },
      },
    });
    await c.ended();
    expect(c.projection().status).toBe('succeeded');
    expect(outcomes[0]?.ok && outcomes[0].result.advice).toMatchObject({
      outcome: 'admitted',
      delivery: 'next_request',
    });
    expect(c.permits.flat()).toEqual([
      {
        directiveId: expect.any(String),
        text: 'The test was not run.',
        origin: 'advice',
        advice: { severity: 'concern', from: 'Advisor' },
      },
    ]);
  });

  it('an advisor that fails leaves the conversation’s answer as it was', async () => {
    const c = await conversation({
      lead: { turns: 4 },
      advisor: { script: async () => ({ outcome: 'failed', error: 'advisor broke' }) },
    });
    await c.ended();
    const plain = await conversation({ lead: { turns: 4 }, advisorOn: false });
    await plain.ended();
    expect(c.projection().status).toBe('succeeded');
    const advisor = Object.values(c.projection().executions).find((e) => e.purpose === 'advisor');
    expect(advisor?.status).toBe('failed');
    const answer = (x: typeof c) =>
      x.store.getArtifactText(x.runId, x.projection().output?.artifactVersionIds[0] ?? '');
    expect(answer(c)).toBe(answer(plain));
    expect(answer(c)).toBe('answer 4');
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
      lead: { turns: 3 },
      advisor: {
        script: async (_input, host) => {
          for (;;) {
            const review = await host.nextReview?.();
            if (!review) return { outcome: 'succeeded' };
            if (results.length > 0) continue;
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
          }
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
    const readFileHash = bytesToHex(sha256(utf8ToBytes(canonicalJson(readFile))));
    const style = {
      binding: { profileId: 'writing', revision: 1 },
      snapshotHash: 'a'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'trusted-native',
      resources: [],
      allowedTools: ['read_file'],
      tools: [readFile],
      diagnostics: [],
      permissionPolicies: [
        {
          default: 'ask',
          rules: [
            { tool: 'read_file', action: 'deny', path: { argument: 'path', prefix: 'secrets' } },
            { tool: 'read_file', action: 'allow', descriptorHash: readFileHash },
          ],
        },
      ],
    } as unknown as EffectiveHarnessSnapshot;
    const executed: unknown[] = [];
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
      lead: { turns: 3 },
      advisor: {
        script: async (_input, host) => {
          for (;;) {
            const review = await host.nextReview?.();
            if (!review) return { outcome: 'succeeded' };
            if (results.length > 0) continue;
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
          }
        },
      },
    });
    await until(() => results.length === 2, 'the advisor’s reads');
    const snapshot = c.coordinator.getRunSnapshot(c.runId);
    expect(snapshot?.harnesses?.main?.binding).toEqual(style.binding);
    expect(snapshot?.advisor?.harness).toBeUndefined();
    await c.ended();
    expect(c.projection().status).toBe('succeeded');
    expect(results).toEqual(['CAPABILITY_DENIED', 'ok']);
    expect(executed).toEqual(['notes/a.txt']);
  });
});
