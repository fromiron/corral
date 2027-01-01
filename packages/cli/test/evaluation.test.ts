import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, deferredPiTools, FILE_TOOLS, piExecutionTools } from '@corral/contracts';
import {
  buildRunRequest,
  Coordinator,
  createWorkStarter,
  InProcessTransport,
  investigationAgent,
  waitForProjection,
} from '@corral/core';
import { startCorralServer } from '@corral/server';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { loadSuite, runSuite } from '../src/exec.ts';
import { requireApproval } from './fixtures/approval.ts';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const choice = { modelProfile: 'model-a' };
const toolGroups = ['baseline', 'read_batch', 'code_graph', 'both'] as const;
const toolSuite = {
  schemaVersion: '0.1' as const,
  comparison: 'tool_access' as const,
  repetitions: 2,
  workspace: { projectId: 'default', baseCommit: 'a'.repeat(40) },
  briefs: [
    { id: 'one', brief: 'Read the source', expected: { kind: 'exact' as const, text: 'ok' } },
  ],
  variants: toolGroups.map((group, i) => ({
    id: group === 'baseline' ? 'both' : `v${i}`,
    group,
    choice,
  })),
};

it('requires four distinct tool_access groups on one pinned workspace, managed model and harness', () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-tool-access-'));
  roots.push(root);
  const path = join(root, 'suite.json');
  const valid = (patch: object) => {
    writeFileSync(path, JSON.stringify({ ...toolSuite, ...patch }));
    return loadSuite(path).ok;
  };
  const harness = { profileId: 'common', revision: 1 };
  const variants = toolSuite.variants.map((variant) => ({ ...variant, harness }));
  const replaceFirst = (patch: object) => [{ ...variants[0], ...patch }, ...variants.slice(1)];
  const briefs = Array.from({ length: 25 }, (_, i) => ({ id: String(i), brief: 'Read' }));
  expect(valid({})).toBe(true);
  expect(valid({ variants, briefs, repetitions: 5 })).toBe(true);
  for (const patch of [
    { workspace: undefined },
    { workspace: { projectId: 'default', baseCommit: 'HEAD' } },
    { comparison: undefined, repetitions: undefined },
    { variants: variants.slice(1) },
    { variants: replaceFirst({ group: 'both' }) },
    { variants: replaceFirst({ group: 'coding_tool' }) },
    { variants: replaceFirst({ choice: { modelProfile: 'other' } }) },
    { variants: replaceFirst({ choice: { ...choice, reasoning: { mode: 'provider_default' } } }) },
    {
      variants: variants.map((v) => ({
        ...v,
        choice: { ...choice, externalAgent: { agentId: 'external' } },
      })),
    },
    { variants: replaceFirst({ harness: undefined }) },
    { variants: replaceFirst({ harness: { ...harness, revision: 2 } }) },
    { briefs, repetitions: 6 },
  ])
    expect(valid(patch), JSON.stringify(patch)).toBe(false);
});

it('separates ordinary starts and tool groups when a command ID is replayed', async () => {
  const transport = new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1, writeReply: () => false }),
    }),
    { workspace: { mode: 'copy' } },
  );
  const request = {
    schemaVersion: '0.1' as const,
    commandId: 'same',
    brief: 'Read',
    mode: 'mock' as const,
    choice,
  };
  const first = await transport.startEvaluation(request, 'both');
  if (!first.runId) throw new Error('Evaluation start refused');
  await waitForProjection(transport, first.runId, (p) => p.status === 'succeeded');
  expect(await transport.startEvaluation(request, 'both')).toEqual(first);
  for (const retry of [
    await transport.startEvaluation(request, 'read_batch'),
    await transport.startEvaluation(request),
    await transport.startRun(request),
  ])
    expect(retry).toMatchObject({
      runId: null,
      receipt: { error: { code: 'IDEMPOTENCY_CONFLICT' } },
    });
  const ordinary = await transport.startRun({ ...request, commandId: 'ordinary' });
  if (!ordinary.runId) throw new Error('Ordinary start refused');
  await waitForProjection(transport, ordinary.runId, (p) => p.status === 'succeeded');
  expect((await transport.getRunSnapshot(ordinary.runId))?.main.allowedWorkTools).toEqual(
    FILE_TOOLS,
  );
});

it('scopes tool groups to editable managed evaluation mains and preserves ordinary request hashes', () => {
  const request = {
    schemaVersion: '0.1' as const,
    commandId: 'scope',
    brief: 'Read',
    mode: 'mock' as const,
    choice,
  };
  const workspace = { mode: 'copy' as const };
  const starter = createWorkStarter({
    fileTools: () => workspace,
    startRun: () => {
      throw new Error('only preflight');
    },
  });
  const ordinary = starter.preflight(request);
  const evaluation = starter.preflight(request, {
    evaluation: { toolGroup: 'both' },
    sessionAdvisor: choice,
  });
  if (!ordinary.ok || !evaluation.ok || !evaluation.body.advisor)
    throw new Error('preflight failed');
  const hash = createHash('sha256').update(canonicalJson(request)).digest('hex');
  expect(ordinary.body.requestHash).toBe(hash);
  expect(evaluation.body.requestHash).not.toBe(hash);
  expect(evaluation.body.main.allowedWorkTools).toEqual([
    ...FILE_TOOLS,
    'read_batch',
    'code_graph',
  ]);
  const context = { workspace, evaluation: true as const, toolGroup: 'both' as const };
  for (const agent of [
    ordinary.body.main,
    evaluation.body.advisor,
    investigationAgent(evaluation.body.main),
    buildRunRequest(request, { workspace, toolGroup: 'both' }).main,
    buildRunRequest(request, { ...context, workspace: { mode: 'direct' } }).main,
    buildRunRequest(request, { ...context, workspace: { mode: 'none', reason: 'unlinked' } }).main,
    buildRunRequest(request, { ...context, assistant: {} }).main,
    buildRunRequest(request, { ...context, aside: true }).main,
    buildRunRequest({ ...request, taskScope: 'review_only' }, context).main,
    buildRunRequest(
      { ...request, choice: { ...choice, externalAgent: { agentId: 'external' } } },
      context,
    ).main,
  ]) {
    expect(agent.allowedWorkTools).not.toContain('read_batch');
    expect(agent.allowedWorkTools).not.toContain('code_graph');
  }
});

it('rotates tool_access cases, offers only the group tools and edits independent pinned copies', async () => {
  vi.stubEnv('CORRAL_SCREEN_PROPOSALS', undefined);
  const root = mkdtempSync(join(tmpdir(), 'corral-tool-copies-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: repo, encoding: 'utf8' },
    ).trim();
  git('init', '-q');
  const path = 'main.ts';
  const seed = 'export const answer = 42;';
  writeFileSync(join(repo, path), seed);
  git('add', path);
  git('commit', '-qm', 'seed');
  const baseCommit = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, path), 'uncommitted');
  const observations: unknown[] = [];
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    port: 0,
    code: {
      available: true,
      close: async () => {},
      async query(_binding, _request, grant) {
        grant();
        return {
          id: 1,
          rules: [],
          items: [],
          truncated: false,
          unsupported: [],
          summary: { files: 1, errors: [], matches: 0 },
        };
      },
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      writeReply: () => false,
      reply: () => 'ok',
      script: async (input, host) => {
        const tools = piExecutionTools(input);
        const deferred = deferredPiTools({ ...input, tools });
        const read = await host.invokeTool({ name: 'read_file', args: { path } });
        const batch = await host.invokeTool({
          name: 'read_batch',
          args: { items: [{ path }, { query: 'main' }] },
        });
        const graph = await host.invokeTool({
          name: 'code_graph',
          args: { op: 'outline', paths: [path] },
        });
        const write = await host.invokeTool({
          name: 'write_file',
          args: { path, text: input.runId },
        });
        observations.push({
          initial: tools.filter((name) => !deferred.includes(name)),
          deferred,
          text: read.ok && read.result.text,
          batch: batch.ok,
          graph: graph.ok,
          wrote: write.ok,
        });
        return null;
      },
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.bootstrapUrl.split('#bootstrap=')[1] }),
    });
    const link = await fetch(`${server.url}/api/v1/projects/default/workspace`, {
      method: 'PUT',
      headers: {
        origin: server.url,
        'content-type': 'application/json',
        cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '',
        'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
      },
      body: JSON.stringify({ path: repo }),
    });
    expect(link.status).toBe(201);
    const transport = new InProcessTransport(server.coordinator, { workspace: { mode: 'copy' } });
    const report = await runSuite(
      transport,
      { ...toolSuite, workspace: { projectId: 'default', baseCommit } },
      'mock',
      {
        signal: new AbortController().signal,
        prepareWorkspace: (target) => server.prepareEvaluation(target),
      },
    );
    expect(report.results.map((row) => [row.repetition, row.group])).toEqual([
      ...toolGroups.map((group) => [1, group]),
      ...['read_batch', 'code_graph', 'both', 'baseline'].map((group) => [2, group]),
    ]);
    expect(new Set(report.results.map((row) => row.workspace?.sessionId)).size).toBe(8);
    for (const [i, row] of report.results.entries()) {
      const batch = row.group === 'both' || row.group === 'read_batch';
      const graph = row.group === 'both' || row.group === 'code_graph';
      expect(row.workspace?.baseCommit).toBe(baseCommit);
      expect(observations[i]).toEqual({
        initial: ['read_file', 'show_screens', 'update_plan'],
        deferred: [
          'list_files',
          'write_file',
          'move_file',
          'delete_file',
          'report_claims',
          'ask_user',
          'read_artifact',
          'spawn_subagents',
          'await_tasks',
          'reply',
          ...(batch ? ['read_batch'] : []),
          ...(graph ? ['code_graph'] : []),
        ].sort(),
        text: seed,
        batch,
        graph,
        wrote: true,
      });
      const counts = {
        read_file: batch ? 2 : 1,
        write_file: 1,
        write_artifact: 1,
        submit_result: 1,
        ...(batch ? { read_batch: 1, list_files: 1 } : {}),
        ...(graph ? { code_graph: 1 } : {}),
      };
      expect(row.toolStarts).toEqual(counts);
      expect(row.toolDispatches).toEqual(counts);
      expect(row.serverMissingFallbacks).toBe(0);
      expect(row.quality?.finalCorrect).toBe(true);
    }
  } finally {
    await server.close();
  }
}, 60_000);

const runtime = (approval = false) =>
  new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      ...(approval ? { admission: { gates: { 'model.request': requireApproval } } } : {}),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        appendNotes: false,
        reply: () => '{"answer":42}',
      }),
    }),
  );

it('rejects a mismatched tool_access suite before preparing any workspace through core', async () => {
  const transport = runtime();
  const suite = { ...toolSuite, variants: toolSuite.variants.slice(1) };
  let prepared = 0;
  await expect(
    runSuite(transport, suite, 'mock', {
      signal: new AbortController().signal,
      prepareWorkspace: async (target) => ({
        sessionId: `session_${++prepared}`,
        baseCommit: target.baseCommit,
      }),
    }),
  ).rejects.toThrow(/tool_access/);
  expect(prepared).toBe(0);
});

it('marks counts unknown when a metrics subscription misses an event', async () => {
  const transport = runtime();
  const subscribe = transport.subscribe.bind(transport);
  transport.subscribe = (id, after, handlers) =>
    subscribe(id, after, {
      ...handlers,
      onEvent(event) {
        if (after === 0 && event.type === 'tool.authorized') return;
        handlers.onEvent(event);
      },
    });
  const report = await runSuite(
    transport,
    {
      briefs: [{ id: 'one', brief: 'Answer' }],
      variants: [{ id: 'both', choice }],
    },
    'mock',
    { signal: new AbortController().signal },
  );
  expect(report.results[0]).toMatchObject({
    status: 'succeeded',
    metricsComplete: false,
    toolStarts: null,
    toolDispatches: null,
    serverMissingFallbacks: null,
    modelCalls: 1,
    outputTokens: 13,
    unknownCalls: 0,
  });
});
it('prepares a fresh pinned work session for each comparison case', async () => {
  const transport = runtime();
  let prepared = 0;
  const suite = {
    workspace: { projectId: 'default', baseCommit: 'a'.repeat(40) },
    briefs: [
      { id: 'one', brief: 'First' },
      { id: 'two', brief: 'Second' },
    ],
    variants: [{ id: 'base', choice }],
  };
  const report = await runSuite(transport, suite, 'mock', {
    signal: new AbortController().signal,
    prepareWorkspace: async (target) => ({
      sessionId: `session_${++prepared}`,
      baseCommit: target.baseCommit,
    }),
  });
  expect(prepared).toBe(2);
  expect(report.results.map((row) => row.workspace)).toEqual([
    { sessionId: 'session_1', baseCommit: 'a'.repeat(40) },
    { sessionId: 'session_2', baseCommit: 'a'.repeat(40) },
  ]);
  expect((await transport.listRuns()).map((run) => run.sessionId).sort()).toEqual([
    'session_1',
    'session_2',
  ]);
  await expect(
    runSuite(runtime(), suite, 'mock', { signal: new AbortController().signal }),
  ).rejects.toThrow(/workspace/i);
});
it('counts committed SDK retry purposes once when the event stream replays frames', async () => {
  const harness = { profileId: 'sample', revision: 1 };
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    harnesses: {
      resolve: () => ({
        binding: { profileId: 'sample', revision: 1 },
        snapshotHash: 'a'.repeat(64),
        piVersion: '1.3.0',
        policyRevision: 1,
        policy: 'strict',
        resources: ['writing', 'unwanted'].map((name) => ({
          hash: 'd'.repeat(64),
          name,
          version: '1',
          kind: 'skill' as const,
          required: false,
          entry: `${name}/SKILL.md`,
          skillName: name,
        })),
        allowedTools: ['report_claims'],
        tools: [],
        diagnostics: [],
      }),
    },
    agents: {
      start: async (input, host) => {
        const done = (async () => {
          await host.reportHarness!({
            ok: true,
            snapshotHash: input.harness!.snapshotHash,
            diagnostics: [],
            tools: ['report_claims'].map((name) => ({
              source: 'corral',
              name,
              schemaHash: 'b'.repeat(64),
              exposure: 'direct',
              sideEffect: 'none',
            })),
          });
          let finalTextModelCallId = '';
          for (const purpose of ['turn', 'retry'] as const) {
            const permit = await host.prepareModelRequest({
              purpose,
              directiveIds: [],
              contextHash: 'c'.repeat(64),
              contextBytes: 10,
              sections: [],
            });
            finalTextModelCallId = permit.modelCallId;
            await host.recordProviderPayload!({
              modelCallId: permit.modelCallId,
              payloadHash: 'e'.repeat(64),
              payloadBytes: 100,
              skills: [
                {
                  name: 'unwanted',
                  resourceHash: 'd'.repeat(64),
                  bodyHash: 'f'.repeat(64),
                  bytes: 10,
                },
              ],
            });
            await host.observe({
              kind: 'model_completed',
              modelCallId: permit.modelCallId,
              text: '42',
              usage: { inputTokens: 1, outputTokens: 1 },
            });
          }
          return { outcome: 'succeeded' as const, finalTextModelCallId };
        })();
        return { cancel: async () => {}, waitForSettlement: () => done };
      },
    },
  });
  const transport = new InProcessTransport(coordinator),
    subscribe = transport.subscribe.bind(transport);
  transport.subscribe = (id, after, handlers) =>
    subscribe(id, after, {
      ...handlers,
      onEvent: (event) => {
        handlers.onEvent(event);
        handlers.onEvent(event);
      },
    });
  const report = await runSuite(
    transport,
    {
      briefs: [
        {
          id: 'one',
          brief: 'Check routing',
          skillExpectation: { required: ['writing'], forbidden: ['unwanted'] },
        },
      ],
      variants: [{ id: 'fixture', choice, harness }],
    },
    'mock',
    { signal: new AbortController().signal },
  );
  const result = report.results[0]!;
  expect(result).toMatchObject({
    status: 'succeeded',
    modelCalls: 2,
    modelRetries: 1,
    metricsComplete: true,
    harnessHashes: ['a'.repeat(64)],
  });
  expect(result.skillEvidence).toMatchObject({
    bound: ['unwanted', 'writing'],
    delivered: ['unwanted'],
    payloads: 2,
    procedureAdherence: null,
  });
  expect(result.activation).toEqual({
    missing: ['writing'],
    forbidden: ['unwanted'],
    passed: false,
  });
  expect(result.toolsExecuted.sort()).toEqual(['submit_result', 'write_artifact']);
});
it('scores fixed expectations separately from run success and keeps calibration out of holdout metrics', async () => {
  const report = await runSuite(
    runtime(),
    {
      briefs: [
        {
          id: 'right',
          brief: 'Answer',
          phase: 'holdout',
          expected: { kind: 'json', value: { answer: 42 } },
        },
        {
          id: 'wrong',
          brief: 'Different answer',
          phase: 'holdout',
          expected: { kind: 'exact', text: 'wrong' },
        },
        {
          id: 'calibrate',
          brief: 'Calibrate',
          phase: 'calibration',
          expected: { kind: 'includes', all: ['42'] },
        },
        { id: 'no-oracle', brief: 'Unscored' },
      ],
      variants: [
        {
          id: 'base',
          group: 'baseline',
          choice,
        },
      ],
    },
    'mock',
    { signal: new AbortController().signal },
  );
  expect(report.results[0]?.quality).toMatchObject({
    finalCorrect: true,
    candidateCorrect: true,
    falsePass: false,
    unnecessaryRejection: false,
  });
  expect(report.results[1]?.quality).toMatchObject({ finalCorrect: false, falsePass: true });
  expect(report.results[3]?.quality).toBeNull();
  expect(report.summary).toContainEqual(
    expect.objectContaining({
      variant: 'base',
      phase: 'holdout',
      quality: {
        expectedRuns: 2,
        finalCorrect: 1,
        finalAccuracy: 0.5,
        falsePasses: 1,
        unnecessaryRejections: 0,
      },
    }),
  );
  expect(report.summary).toContainEqual(
    expect.objectContaining({
      variant: 'base',
      phase: 'calibration',
      quality: {
        expectedRuns: 1,
        finalCorrect: 1,
        finalAccuracy: 1,
        falsePasses: 0,
        unnecessaryRejections: 0,
      },
    }),
  );
  expect(report.results[0]).toMatchObject({
    modelRetries: 0,
    executionRestarts: 0,
    repairRounds: 0,
    humanRequests: 0,
    specHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
});
it('a missing oracle is not perfect accuracy and required approval is not a quality rejection', async () => {
  const report = await runSuite(
    runtime(true),
    {
      briefs: [{ id: 'one', brief: 'Answer', expected: { kind: 'json', value: { answer: 42 } } }],
      variants: [{ id: 'approval', choice }],
    },
    'mock',
    { signal: new AbortController().signal },
  );
  expect(report.results[0]).toMatchObject({
    needsUser: true,
    humanRequests: 1,
    quality: { finalCorrect: false, candidateCorrect: null, unnecessaryRejection: null },
  });
  const unscored = await runSuite(
    runtime(),
    {
      briefs: [{ id: 'one', brief: 'Answer' }],
      variants: [{ id: 'base', choice }],
    },
    'mock',
    { signal: new AbortController().signal },
  );
  expect(unscored.summary[0]?.quality.finalAccuracy).toBeNull();
});
it('validates the five comparison groups and expectations before running any variant', () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-eval-quality-'));
  roots.push(root);
  const suite = {
    schemaVersion: '0.1',
    comparison: 'personal_harness',
    briefs: [{ id: 'one', brief: 'Answer', expected: { kind: 'json', value: { answer: 42 } } }],
    variants: [
      'baseline',
      'mandatory_skill',
      'deterministic_check',
      'review_repair',
      'coding_tool',
    ].map((group) => ({ id: group, group, choice })),
  };
  const path = join(root, 'suite.json');
  writeFileSync(path, JSON.stringify(suite));
  const loaded = loadSuite(path);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  expect(loaded.suite.briefs[0]?.expected).toEqual(suite.briefs[0]?.expected);
  expect(loaded.suite.variants.map((variant) => variant.group)).toEqual(
    suite.variants.map((variant) => variant.group),
  );
  writeFileSync(path, JSON.stringify({ ...suite, variants: suite.variants.slice(1) }));
  expect(loadSuite(path).ok).toBe(false);
  writeFileSync(
    path,
    JSON.stringify({
      ...suite,
      briefs: [{ id: 'one', brief: 'Answer', expected: { kind: 'includes', all: [] } }],
    }),
  );
  expect(loadSuite(path).ok).toBe(false);
});

it('runs bounded skill comparisons with fresh repetitions and separate holdout results', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-skill-eval-'));
  roots.push(root);
  const path = join(root, 'suite.json');
  writeFileSync(
    path,
    JSON.stringify({
      schemaVersion: '0.1',
      comparison: 'skill_quality',
      repetitions: 2,
      workspace: { projectId: 'default', baseCommit: 'a'.repeat(40) },
      briefs: ['calibration', 'holdout'].map((phase) => ({
        id: phase,
        phase,
        brief: 'Answer',
        expected: { kind: 'json', value: { answer: 42 } },
      })),
      variants: ['baseline', 'prompt_only'].map((group) => ({
        id: group,
        group,
        choice,
      })),
    }),
  );
  const loaded = loadSuite(path);
  expect(loaded.ok, JSON.stringify(loaded)).toBe(true);
  if (!loaded.ok) return;
  let prepared = 0;
  const report = await runSuite(runtime(), loaded.suite, 'mock', {
    signal: new AbortController().signal,
    prepareWorkspace: async (target) => ({
      sessionId: `session_${++prepared}`,
      baseCommit: target.baseCommit,
    }),
  });
  expect(report).toMatchObject({ comparison: 'skill_quality', repetitions: 2 });
  expect(report.results).toHaveLength(8);
  expect(prepared).toBe(8);
  expect(new Set(report.results.map((row) => row.repetition))).toEqual(new Set([1, 2]));
  expect(report.summary).toHaveLength(4);
  expect(report.summary.every((row) => row.runs === 2 && row.quality.finalAccuracy === 1)).toBe(
    true,
  );

  const controller = new AbortController();
  const cancelled = await runSuite(runtime(), { ...loaded.suite, workspace: undefined }, 'mock', {
    signal: controller.signal,
    onResult: () => controller.abort(),
  });
  expect(cancelled.results).toHaveLength(1);
});

it('refuses missing baselines, mixed groups and unbounded repetition before loading a run', () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-skill-eval-invalid-'));
  roots.push(root);
  const path = join(root, 'suite.json');
  const suite = {
    schemaVersion: '0.1',
    comparison: 'skill_quality',
    repetitions: 2,
    briefs: [{ id: 'one', brief: 'Answer' }],
    variants: ['baseline', 'prompt_only'].map((group) => ({
      id: group,
      group,
      choice,
    })),
  };
  writeFileSync(path, JSON.stringify(suite));
  expect(loadSuite(path).ok).toBe(true);
  for (const patch of [
    { variants: suite.variants.slice(1) },
    {
      variants: [...suite.variants, { id: 'duplicate', group: 'prompt_only', choice }],
    },
    { variants: [suite.variants[0], { id: 'old', group: 'coding_tool', choice }] },
    { comparison: 'personal_harness' },
    { repetitions: 11 },
    {
      repetitions: 10,
      briefs: Array.from({ length: 100 }, (_, i) => ({ id: `task_${i}`, brief: 'Answer' })),
    },
  ]) {
    writeFileSync(path, JSON.stringify({ ...suite, ...patch }));
    expect(loadSuite(path).ok, JSON.stringify(patch)).toBe(false);
  }
});
