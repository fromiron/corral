import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentHost,
  type AgentStartInput,
  canonicalJson,
  ModelRequestIntent,
  type RuntimeCheckpointRecord,
  type VerificationReport,
} from '@corral/contracts';
import { applyEvent, emptyProjection, SPEC_HARD_CAPS, usageTotals } from '@corral/core';
import { openDatabase, SqliteModelAttemptStore, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { createFauxCore } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { ModelRequestRuntime } from '../src/models/request-runtime.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';

type Verdict = 'met' | 'unmet' | 'undetermined';
type Job = {
  kind: 'first' | 'recover' | 'judge' | 'continue' | 'cancel' | 'release';
  commandId: string;
  run: () => Promise<void>;
};
type Event = { type: string; goalSeq: number; payload: Record<string, any> };
type ProviderCall = {
  model: string;
  context: string;
  tools: string[];
  roles: string[];
  providerThread: string | undefined;
};
const criteria = ['Name the winning option.', 'Cite the result.'];
const brief = criteria.join('\n');
const cap = { timeout: 10_000 };
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'corral-goal-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const hash = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex');
function gate() {
  const g = new Gate();
  cleanup.push(() => g.open());
  return g;
}
function judgeReply(evidence: Record<string, any>, verdict: Verdict) {
  return {
    verdict,
    summary: 'Assessment of the submitted result',
    openCriterionIds: verdict === 'met' ? [] : ['c1'],
    artifactVersionIds: evidence.resultVersionIds,
    fileEvidenceIds: (evidence.changes?.files ?? []).map(
      (f: { evidenceId: string }) => f.evidenceId,
    ),
    verificationIds: evidence.checks.map((v: { verificationId: string }) => v.verificationId),
  };
}
type Options = {
  root?: string;
  namespace?: string;
  sessionId?: string;
  clock?: FakeClock;
  timers?: FakeClock;
  holdJobs?: Job['kind'][];
  deliverAfterAbort?: boolean;
  script?: ScriptedAgentOptions['script'];
  reply?: (call: ProviderCall, request: Record<string, any>) => unknown | Promise<unknown>;
};
async function setup(opts: Options = {}) {
  const root = opts.root ?? directory();
  const clock = opts.clock ?? new FakeClock();
  const workspace = join(root, 'workspace');
  const fake = fakeOpenAI({ configDir: join(root, 'model'), codexLogin: {} });
  const deliveries: Promise<unknown>[] = [];
  const modelStream = fake.live.models.streamSimple.bind(fake.live.models);
  vi.spyOn(fake.live.models, 'streamSimple').mockImplementation((model, context, options) => {
    const stream = modelStream(
      model,
      context,
      opts.deliverAfterAbort ? { ...options, signal: undefined } : options,
    );
    deliveries.push(stream.result());
    return stream;
  });
  const jobs: Job[] = [];
  const calls: ProviderCall[] = [];
  const inputs: AgentStartInput[] = [];
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    review: () => 'pass',
    reply: (_turn, input) => `Submitted result for ${input.runId}`,
    script: async (input, host) => {
      inputs.push(input);
      if (input.mode === 'live' && input.harness)
        await host.reportHarness!({
          ok: true,
          snapshotHash: input.harness.snapshotHash,
          tools: input.harness.tools,
          diagnostics: [],
        });
      return (await opts.script?.(input, host)) ?? null;
    },
  });
  const token = 'conversation-goal-test-0123456789abcdef';
  const options = {
    workspace,
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    clock,
    timers: opts.timers ?? clock,
    ids: new SequentialIdFactory(opts.namespace),
    agents,
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES, agents: () => agents },
    goalJobs: {
      dispatch(job: Job) {
        if (opts.holdJobs?.includes(job.kind)) jobs.push(job);
        else void job.run();
      },
    },
  };
  const ready = new Gate();
  let judgingSession: string | undefined = opts.sessionId;
  fake.setResponses(
    Array.from({ length: 44 }, () => async (context, options, _state, model) => {
      await ready.wait();
      const call = {
        model: model.id,
        context: JSON.stringify(context),
        tools: context.messages.flatMap((m) =>
          m.role === 'system' ? (m.toolsAdded ?? []).map((t) => t.name) : [],
        ),
        roles: context.messages.map((m) => m.role),
        providerThread: options?.sessionId,
      };
      calls.push(call);
      const sessionId = judgingSession;
      if (!sessionId) throw new Error('The model was called outside a goal');
      const { goal } = await read(sessionId);
      const [request] = (await records(sessionId, goal.goalId, 'goal.judgement_requested')).slice(
        -1,
      );
      if (!request) throw new Error('The judge reached the provider before recording its request');
      const reply = opts.reply
        ? await opts.reply(call, request)
        : judgeReply(request.evidence, 'met');
      const message = fauxAssistantMessage(
        typeof reply === 'string' ? reply : JSON.stringify(reply),
      );
      return message;
    }),
  );
  const server = await startCorralServer(options);
  const db = openDatabase(join(workspace, '.corral', 'corral.db'));
  const store = new SqliteRunStore(db);
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await server.close();
    db.close();
  };
  cleanup.push(close);
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const headers = {
    origin: server.url,
    cookie: login.headers.get('set-cookie')!.split(';')[0]!,
    'x-corral-csrf': login.headers.get('x-corral-csrf')!,
    'content-type': 'application/json',
  };
  const send = async (method: string, path: string, body?: unknown) => {
    const resp = await fetch(server.url + '/api/v1' + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      ok: resp.ok,
      status: resp.status,
      body: resp.status === 204 ? null : await resp.json(),
    };
  };
  const read = async (id: string) => (await send('GET', '/sessions/' + id)).body;
  const history = async (id: string, goalId: string) => {
    const reply = await send('GET', `/sessions/${id}/goals/${goalId}`);
    expect(reply.status).toBe(200);
    return reply.body;
  };
  const records = async (id: string, goalId: string, type: string) =>
    ((await history(id, goalId)).events as Event[])
      .filter((e) => e.type === type)
      .map((e) => e.payload);
  ready.open();
  const session = async (fields = {}) => {
    const r = await send('POST', '/sessions', { projectId: 'default', title: 'Goals', ...fields });
    expect(r.status).toBe(201);
    return r.body.session.sessionId as string;
  };
  const work = (id: string, text: string, fields = {}) =>
    send('POST', '/runs/auto', {
      schemaVersion: '0.1',
      sessionId: id,
      commandId: 'set_first',
      brief: text,
      team: 'none',
      choice: { modelProfile: 'model-a' },
      mode: 'live',
      ...fields,
    });
  const goal = (id: string, fields = {}) => {
    judgingSession = id;
    return work(id, brief, { goal: { criteria, expectedGoalRevision: 0 }, ...fields });
  };
  const watch = (id: string) => {
    judgingSession = id;
  };
  const receipt = (id: string, commandId: string) =>
    send('GET', `/sessions/${id}/goal/commands/${commandId}`);
  const commands = (id: string, body: unknown) =>
    send('POST', `/sessions/${id}/goal/commands`, body);
  const runs = (id: string) => server.coordinator.listRuns().filter((r) => r.sessionId === id);
  const phase = (id: string, phase: string) =>
    vi.waitFor(async () => {
      const { goal } = await read(id);
      expect(goal).toMatchObject({ phase });
      return goal;
    }, cap);
  const job = (kind: Job['kind']) =>
    vi.waitFor(() => {
      const found = jobs.find((j) => j.kind === kind);
      expect(found, `expected a committed ${kind} job`).toBeDefined();
      return found!;
    }, cap);
  return {
    root,
    workspace,
    clock,
    server,
    store,
    db,
    send,
    session,
    read,
    history,
    records,
    receipt,
    work,
    goal,
    watch,
    commands,
    runs,
    phase,
    job,
    jobs,
    inputs,
    calls,
    deliveries,
    close,
    done: (id: string) => phase(id, 'stopped'),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
async function reopen(s: Setup, id: string, opts: Options = {}) {
  await s.close();
  const again = await setup({
    ...opts,
    root: s.root,
    clock: s.clock,
    sessionId: id,
    namespace: opts.namespace ?? 'reopened',
  });
  again.watch(id);
  expect(again.workspace).toBe(s.workspace);
  return again;
}
async function started(s: Setup, id: string, fields = {}) {
  const res = await s.goal(id, fields);
  expect(res.body, 'typed goal must admit the first work Run').toMatchObject({
    runId: expect.any(String),
    receipt: { status: 'applied' },
  });
  return res.body.runId as string;
}
function noPersonCalls(s: Setup, id: string) {
  for (const run of s.runs(id)) {
    const kinds = s.store.readEvents(run.runId, 0).map((e) => e.type);
    expect(kinds).not.toContain('approval.requested');
    expect(kinds).not.toContain('user_input.requested');
  }
}
const errorCode = (r: { body: any }) => r.body.error?.code ?? r.body.receipt?.error?.code;
async function stop(s: Setup, id: string, type: 'stop_goal' | 'clear_goal') {
  const state = await s.read(id);
  return s.commands(id, {
    type,
    commandId: 'person_ends',
    goalId: state.goal.goalId,
    expectedGoalRevision: state.goalRevision,
  });
}
async function repo(s: Setup) {
  const path = join(directory(), 'original');
  execFileSync('git', ['init', '-q', path]);
  writeFileSync(join(path, 'result.txt'), 'initial\n');
  execFileSync('git', ['-C', path, 'add', 'result.txt']);
  execFileSync('git', [
    '-C',
    path,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=f@example.test',
    'commit',
    '-qm',
    'initial',
  ]);
  expect((await s.send('PUT', '/projects/default/workspace', { path })).ok).toBe(true);
  expect((await s.send('PATCH', '/projects/default/workspace', { trusted: true })).ok).toBe(true);
  return path;
}
async function copy(s: Setup, id: string) {
  const made = await s.send('POST', `/sessions/${id}/worktree`, {});
  expect(made.status).toBe(201);
  return made.body.worktree;
}
it('judges the recorded worktree and only the registered check owned by this round', async () => {
  const s = await setup(),
    id = await s.session();
  const sourceDir = join(directory(), 'repo');
  execFileSync('git', ['init', '-q', sourceDir]);
  execFileSync('git', [
    '-C',
    sourceDir,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-qm',
    'root',
  ]);
  const tree = execFileSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD^{tree}'], {
    encoding: 'utf8',
  }).trim();
  const project = '/projects/default/workspace';
  expect((await s.send('PUT', project, { path: sourceDir })).ok).toBe(true);
  expect((await s.send('PATCH', project, { trusted: true })).ok).toBe(true);
  expect(
    (
      await s.send('PATCH', project, {
        verifyCommands: [
          {
            id: 'unit',
            name: 'Unit',
            argv: [process.execPath, '-e', 'process.exit(0)'],
            timeoutMs: 10000,
          },
        ],
      })
    ).ok,
  ).toBe(true);
  const launch = await s.send('GET', '/harness/projects/default/checks/unit/launch');
  expect(launch.status).toBe(200);
  expect(
    (
      await s.send('PUT', '/harness/projects/default/checks/unit/trust', {
        fingerprint: launch.body.fingerprint,
        trusted: true,
      })
    ).ok,
  ).toBe(true);
  const copy = await s.send('POST', `/sessions/${id}/worktree`, {});
  expect(copy.status).toBe(201);
  const checks = `/sessions/${id}/verifications`;
  const manual = await s.send('POST', checks, { commandId: 'unit' });
  expect(manual.status).toBe(202);
  const reports = async (): Promise<VerificationReport[]> =>
    (await s.send('GET', checks)).body.map((r: { report: VerificationReport }) => r.report);
  await vi.waitFor(
    async () =>
      expect(await reports()).toMatchObject([{ owner: { kind: 'manual' }, tree, verdict: 'pass' }]),
    { timeout: 10000 },
  );
  const def = linearCorral(['writer', 'ship', 'fix'], 'goal_check');
  def.nodes = def.nodes.map((n) =>
    n.type === 'output'
      ? {
          ...n,
          inputBindings: ['ship', 'fix'].map((sourceNodeId) => ({
            kind: 'task_output',
            name: sourceNodeId,
            sourceNodeId,
            optional: true,
          })),
        }
      : n.type === 'agent' && n.id !== 'writer'
        ? { ...n, inputBindings: [{ kind: 'task_output', name: 'draft', sourceNodeId: 'writer' }] }
        : n,
  );
  def.nodes.splice(1, 0, {
    type: 'decision',
    mode: 'check',
    id: 'check',
    label: 'Check',
    checkIds: ['unit'],
    inputBindings: [{ kind: 'task_output', name: 'draft', sourceNodeId: 'writer' }],
  });
  def.controlEdges = [
    ['writer', 'out', 'check'],
    ['check', 'pass', 'ship'],
    ['check', 'fail', 'fix'],
    ['ship', 'out', 'output'],
    ['fix', 'out', 'output'],
  ].map(([source, sourcePort, target], i) => ({
    id: `e${i}`,
    source: source!,
    sourcePort: sourcePort!,
    target: target!,
    targetPort: 'in',
  }));
  const saved = await s.send('POST', '/corrals', { definition: def });
  expect(saved.status).toBe(201);
  const runId = await started(s, id, {
    team: { corralId: saved.body.record.corralId, flow: true },
    permissionMode: 'auto',
  });
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const report = (await reports()).find(
    (r) => r.owner.kind === 'execution' && r.owner.runId === runId,
  );
  expect(report).toMatchObject({ tree, verdict: 'pass', state: 'completed' });
  const { goal } = await s.read(id);
  expect(await s.done(id)).toMatchObject({ stopReason: 'met' });
  const refs = {
    verificationId: report!.verificationId,
    commandId: report!.commandId,
    configRevision: report!.configRevision,
    fingerprint: report!.fingerprint,
    tree,
    verdict: 'pass',
  };
  const judged = (await s.records(id, goal.goalId, 'goal.judgement_requested'))[0]!;
  expect(judged.evidence.worktree).toEqual({
    workspaceRef: { kind: 'session_paddock', sessionId: id },
    copyGeneration: copy.body.worktree.copyGeneration,
    tree,
  });
  expect(judged.evidence.checks).toMatchObject([
    {
      ...refs,
      executionId: report!.owner.kind === 'execution' ? report!.owner.executionId : null,
      attemptNo: expect.any(Number),
    },
  ]);
  expect(await s.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
    { evidence: judged.evidence, judgement: { verificationIds: [report!.verificationId] } },
  ]);
}, 30_000);

it.each(['/goal', '/goal clear', '/goal send this text', '> /goal quoted'])(
  'treats raw brief %j as an ordinary request',
  async (text) => {
    const s = await setup();
    const id = await s.session({ criteria: ['Ordinary criterion'] });
    const result = await s.work(id, text);
    expect(result.status).toBe(201);
    const run = result.body.runId;
    await vi.waitFor(() => expect(s.store.getRun(run)?.projection.status).toBe('succeeded'), cap);
    expect(s.server.coordinator.getRunSnapshot(run)?.definition.input).toMatchObject({
      brief: text,
      criteria: ['Ordinary criterion'],
    });
    expect((await s.read(id)).goal ?? null).toBeNull();
    expect(s.calls).toHaveLength(0);
    expect(s.runs(id)).toHaveLength(1);
  },
);

it.each([0, 5, 20])(
  'admits an explicit allowance of %i, pins its criteria and rejects a changed retry',
  async (limit) => {
    const work = gate();
    const s = await setup({
      script: async () => {
        await work.wait();
        return null;
      },
    });
    const id = await s.session({ criteria: ['other'] });
    const fields = { goal: { criteria, expectedGoalRevision: 0, maxContinuations: limit } };
    const run = await started(s, id, fields);
    const head = await s.phase(id, 'working');
    expect(head).toMatchObject({
      criteria,
      roundNo: 1,
      maxContinuations: limit,
      maxRecoveries: 3,
      recoveriesUsed: 0,
      currentRunId: run,
      lastJudgement: null,
    });
    expect(s.server.coordinator.getRunSnapshot(run)?.definition.input).toMatchObject({
      criteria,
      brief,
    });
    expect((await s.goal(id, fields)).body.runId).toBe(run);
    expect(errorCode(await s.goal(id, { goal: { ...fields.goal, criteria: ['new'] } }))).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
    expect(s.store.readEvents(run, 0).find((e) => e.type === 'run.started')?.payload).toMatchObject(
      {
        goalRound: {
          goalId: head.goalId,
          roundNo: 1,
          previousRunId: null,
          criteriaVersionId: head.criteriaVersionId,
        },
      },
    );
    expect(s.runs(id)).toHaveLength(1);
    work.open();
  },
);
it.each([-1, 21, 3.5])('refuses invalid allowance %s without reserving work', async (limit) => {
  const s = await setup();
  const id = await s.session();
  expect(
    errorCode(
      await s.goal(id, { goal: { criteria, expectedGoalRevision: 0, maxContinuations: limit } }),
    ),
  ).toBe('SCHEMA_INVALID');
  expect(s.runs(id)).toHaveLength(0);
  expect((await s.read(id)).goal ?? null).toBeNull();
});

it.each([
  ['default', undefined, 6],
  ['zero', 0, 1],
] as const)(
  'bounds valid undetermined judgements with the %s allowance and no person-call',
  async (_, limit, total) => {
    const s = await setup({ reply: (_call, r) => judgeReply(r.evidence, 'undetermined') });
    const id = await s.session();
    await started(s, id, { goal: { criteria, expectedGoalRevision: 0, maxContinuations: limit } });
    const head = await s.done(id);
    expect(head).toMatchObject({
      roundNo: total,
      maxContinuations: total - 1,
      stopReason: 'continuation_limit',
      lastJudgement: { judgement: { verdict: 'undetermined' } },
    });
    expect(s.runs(id)).toHaveLength(total);
    const ends = await s.records(id, head.goalId, 'goal.round_finished');
    expect(ends.map((r) => r.roundNo)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(s.calls).toHaveLength(total);
    noPersonCalls(s, id);
  },
);

it('reads the last result while judging and carries the pinned evidence, usage and open criteria into fresh work', async () => {
  const waiting = gate();
  const s = await setup({
    reply: async (_call, r) => {
      if (r.roundNo === 1) await waiting.wait();
      return judgeReply(r.evidence, r.roundNo === 1 ? 'unmet' : 'met');
    },
  });
  const id = await s.session();
  const first = await started(s, id);
  const judging = await s.phase(id, 'judging');
  expect(judging).toMatchObject({
    currentRunId: null,
    roundNo: 1,
    latestResultRoundNo: 1,
    latestResultRunId: first,
    judge: { kind: 'goal_reviewer', roleId: null, modelProfile: 'model-a' },
  });
  const state = await s.read(id);
  expect(
    (
      await s.send('PATCH', '/sessions/' + id, {
        criteria: ['Future ordinary criterion'],
        expectedRevision: state.revision,
      })
    ).ok,
  ).toBe(true);
  const request = (await s.records(id, judging.goalId, 'goal.judgement_requested'))[0]!;
  const { roundNo, runId, criteriaVersionId, evidence } = request;
  const sessionId = id;
  const original = s.store.getArtifactText(first, evidence.resultVersionIds[0]);
  expect(evidence.inputs).toContainEqual(
    expect.objectContaining({
      contentHash: hashText(original!),
      byteLength: Buffer.byteLength(original!),
    }),
  );
  expect(request.evidenceHash).toBe(
    hash({ sessionId, goalId: judging.goalId, criteriaVersionId, roundNo, runId, evidence }),
  );
  waiting.open();
  const end = await s.done(id);
  expect(end).toMatchObject({
    roundNo: 2,
    latestResultRoundNo: 2,
    currentRunId: null,
    stopReason: 'met',
    criteriaVersionId: judging.criteriaVersionId,
    criteria,
  });
  expect(end.goalSeq).toBeGreaterThan(judging.goalSeq);
  expect(end.latestResultRunId).not.toBe(first);
  expect(s.inputs.find((input) => input.runId === end.latestResultRunId)).toMatchObject({
    goalContext: {
      previousRunId: first,
      criteria,
      roundNo: 2,
      previousJudgement: { verdict: 'unmet', openCriterionIds: ['c1'] },
      evidenceHash: request.evidenceHash,
    },
  });
  expect(s.calls[0]?.context).toContain(original);
  const rounds = await s.records(id, end.goalId, 'goal.round_finished');
  for (const round of rounds) {
    const projection = emptyProjection(round.runId);
    const events = s.store
      .readEvents(round.runId, 0)
      .filter((e) => e.runSeq <= round.evidence.throughSeq);
    expect(round.usage.work).toEqual(usageTotals(events.reduce(applyEvent, projection)));
    expect(round.usage.judgeAttempts).toMatchObject([
      {
        judgeAttemptNo: 1,
        modelCallId: expect.any(String),
        inputTokens: expect.any(Number),
        outputTokens: expect.any(Number),
      },
    ]);
  }
  expect(
    s.store.getRun(first)?.projection.artifacts[evidence.resultVersionIds[0]]?.contentHash,
  ).toBe(hashText(original!));
  noPersonCalls(s, id);
});
function hashText(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

it('uses the first scheduled review model in a fresh host call after a passing crew review', async () => {
  const s = await setup();
  const def = linearCorral(['writer', 'reviewer', 'later_reviewer'], 'goal_crew');
  for (const role of def.roles.slice(1)) role.outputContract = 'review';
  def.roles[1]!.modelProfile = 'model-b';
  def.roles[0]!.prompt = 'private-work-only-marker';
  const saved = await s.send('POST', '/corrals', { definition: def });
  expect(saved.status).toBe(201);
  const id = await s.session();
  const run = await started(s, id, { team: { corralId: saved.body.record.corralId, flow: true } });
  const h = await s.done(id);
  const reviews = Object.values(s.store.getRun(run)!.projection.tasks)
    .filter((t) => t.contract === 'review')
    .flatMap((t) => t.submittedArtifactVersionIds)
    .map((v) => JSON.parse(s.store.getArtifactText(run, v)!));
  expect(reviews.map((r) => r.verdict)).toEqual(['pass', 'pass']);
  expect(h.lastJudgement).toMatchObject({
    judgedBy: { kind: 'crew_review', roleId: 'reviewer_role', modelProfile: 'model-b' },
    judgement: { verdict: 'met' },
  });
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0]).toMatchObject({ model: 'gpt-test-b', tools: [] });
  expect(s.calls[0]?.roles).not.toContain('toolResult');
  expect(s.calls[0]?.roles).not.toContain('assistant');
  expect(s.calls[0]?.context).not.toContain('private-work-only-marker');
  const asked = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  const ledger = await s.send('GET', '/model-attempts?ownerId=' + asked.judgeExecutionId);
  expect(ledger.body.items).toMatchObject([
    {
      intent: {
        owner: {
          kind: 'goal_judge',
          id: asked.judgeExecutionId,
          sessionId: id,
          runId: run,
          modelCallId: asked.modelCallId,
        },
        purpose: 'goal_judgement',
      },
      usage: { inputTokens: expect.any(Number), outputTokens: expect.any(Number) },
    },
  ]);
  expect(s.calls[0]?.providerThread).not.toBe(run);
});

it.each(['foreign check', 'foreign file', 'malformed', 'dispatch unavailable'])(
  'ends with judgement_unavailable on %s',
  async (problem) => {
    const s = await setup({
      reply: (_call, r) => {
        if (problem === 'dispatch unavailable') throw new Error('provider unavailable');
        if (problem === 'malformed') return 'broken json';
        if (problem === 'foreign file')
          return { ...judgeReply(r.evidence, 'met'), fileEvidenceIds: ['different_observation'] };
        return {
          ...judgeReply(r.evidence, 'met'),
          verificationIds: ['check_owned_by_another_attempt'],
        };
      },
    });
    const id = await s.session();
    await started(s, id);
    const end = await s.done(id);
    expect(end).toMatchObject({ stopReason: 'judgement_unavailable', lastJudgement: null });
    expect(await s.records(id, end.goalId, 'goal.round_finished')).toMatchObject([
      { judgedBy: null, judgement: null, stopReason: 'judgement_unavailable' },
    ]);
    expect(await s.records(id, end.goalId, 'goal.continuation_reserved')).toHaveLength(0);
    noPersonCalls(s, id);
  },
);

it('records failed work without asking a judge or starting a new request', async () => {
  const s = await setup({
    script: async () => ({ outcome: 'failed', error: 'fixture work failure' }),
  });
  const id = await s.session();
  const run = await started(s, id);
  const end = await s.done(id);
  expect(end).toMatchObject({
    stopReason: 'work_failed',
    lastJudgement: null,
    latestResultRunId: run,
  });
  expect(await s.records(id, end.goalId, 'goal.round_finished')).toMatchObject([
    {
      workRunIds: [run],
      roundNo: 1,
      judgement: null,
      judgedBy: null,
      usage: { judgeAttempts: [] },
    },
  ]);
  expect(s.calls).toHaveLength(0);
  noPersonCalls(s, id);
});

it('races the first consumption of one continuation and reopens the committed receipt on the same workspace', async () => {
  const s = await setup({
    holdJobs: ['continue'],
    reply: (_c, r) => judgeReply(r.evidence, 'unmet'),
  });
  const id = await s.session();
  const first = await started(s, id);
  const owner = await s.phase(id, 'continuing');
  const reserved = await s.job('continue');
  expect(s.runs(id).map((r) => r.runId)).toEqual([first]);
  expect((await s.records(id, owner.goalId, 'goal.round_started')).map((r) => r.roundNo)).toEqual([
    1,
  ]);
  const after = await reopen(s, id, { holdJobs: ['continue'] });
  const job = await after.job('continue');
  expect(job.commandId).toBe(reserved.commandId);
  after.db.exec(
    "CREATE TRIGGER reject_goal_successor BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT,'injected run insert failure'); END",
  );
  await Promise.allSettled([job.run(), job.run()]);
  expect(after.runs(id).map((r) => r.runId)).toEqual([first]);
  expect(
    (await after.records(id, owner.goalId, 'goal.round_started')).map((r) => r.roundNo),
  ).toEqual([1]);
  expect((await after.receipt(id, job.commandId)).body.runId ?? null).toBeNull();
  after.db.exec('DROP TRIGGER reject_goal_successor');
  await Promise.all([job.run(), job.run()]);
  const end = await after.done(id);
  const rows = await after.records(id, end.goalId, 'goal.round_started');
  expect(rows.map((r) => r.roundNo)).toEqual([1, 2]);
  const successor = rows[1]!.runId;
  expect(after.store.readEvents(successor, 0).filter((e) => e.type === 'run.started')).toHaveLength(
    1,
  );
  expect(after.runs(id)).toHaveLength(2);
  const receipt = await after.receipt(id, job.commandId);
  expect(receipt.body).toMatchObject({
    runId: successor,
    receipt: { commandId: job.commandId, status: 'applied' },
  });
  const final = await reopen(after, id, { namespace: 'committed' });
  expect((await final.receipt(id, job.commandId)).body).toEqual(receipt.body);
  expect(final.runs(id)).toHaveLength(2);
  expect(final.calls).toHaveLength(0);
});

it('lets earlier work finish and holds later Next requests through judging; closure wakes the queue once', async () => {
  const firstWork = gate(),
    firstJudge = gate();
  const s = await setup({
    script: async (input) => {
      if (input.inputs.some((i) => i.text === 'Earlier ordinary request')) await firstWork.wait();
      return null;
    },
    reply: async (_c, r) => {
      await firstJudge.wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  const id = await s.session();
  const earlier = await s.work(id, 'Earlier ordinary request', { commandId: 'earlier' });
  expect(earlier.status).toBe(201);
  const accepted = await s.goal(id);
  expect(accepted).toMatchObject({
    status: 202,
    body: { runId: null, goalId: expect.any(String) },
  });
  const add = await s.send('POST', `/sessions/${id}/entries`, {
    intent: 'queue',
    text: 'Later ordinary request',
    state: 'queued',
    commandId: 'later',
    start: { team: 'none', mode: 'mock', choice: { modelProfile: 'model-a' } },
  });
  expect(add.ok).toBe(true);
  expect(s.runs(id)).toHaveLength(1);
  firstWork.open();
  const h = await s.phase(id, 'judging');
  expect(
    (await s.read(id)).entries.find((e: { text: string }) => e.text === 'Later ordinary request')
      .state,
  ).toBe('queued');
  expect(s.runs(id)).toHaveLength(2);
  const state = await s.read(id);
  for (const refused of [
    await s.work(id, 'Immediate', { commandId: 'now' }),
    await s.send('PATCH', '/sessions/' + id, { archived: true, expectedRevision: state.revision }),
    await s.send('DELETE', '/sessions/' + id, { expectedRevision: state.revision }),
  ]) {
    expect(errorCode(refused)).toBe('RUN_ALREADY_ACTIVE');
    expect(refused.body.error ?? refused.body.receipt.error).toMatchObject({
      owner: { operationKind: 'goal', id: h.goalId },
    });
  }
  firstJudge.open();
  await s.done(id);
  await vi.waitFor(() => expect(s.runs(id)).toHaveLength(3), cap);
  const ordinary = s
    .runs(id)
    .find(
      (r) =>
        s.server.coordinator.getRunSnapshot(r.runId)?.definition.input.brief ===
        'Later ordinary request',
    )!;
  await vi.waitFor(
    () => expect(s.store.getRun(ordinary.runId)?.projection.status).toBe('succeeded'),
    cap,
  );
  const again = await reopen(s, id);
  expect(again.runs(id)).toHaveLength(3);
  expect(
    (await again.read(id)).entries.filter((e: { runId: string }) => e.runId === ordinary.runId),
  ).toHaveLength(1);
});

it.each(['stop_goal', 'clear_goal'] as const)(
  'discards the live continuation reservation after %s, including a duplicate wake after restart',
  async (type) => {
    const s = await setup({
      holdJobs: ['continue'],
      reply: (_c, r) => judgeReply(r.evidence, 'unmet'),
    });
    const id = await s.session();
    await started(s, id);
    const h = await s.phase(id, 'continuing');
    const job = await s.job('continue');
    const state = await s.read(id);
    const command = {
      type,
      commandId: 'finish',
      expectedGoalRevision: state.goalRevision,
      goalId: h.goalId,
    };
    expect(
      errorCode(
        await s.commands(id, {
          ...command,
          commandId: 'stale',
          expectedGoalRevision: state.goalRevision - 1,
        }),
      ),
    ).toBe('REVISION_CONFLICT');
    const receipt = await s.commands(id, command);
    expect(receipt.ok).toBe(true);
    await job.run();
    expect(s.runs(id)).toHaveLength(1);
    const after = await reopen(s, id);
    expect((await after.commands(id, command)).body).toEqual(receipt.body);
    const history = await after.history(id, h.goalId);
    expect(history.head).toMatchObject({
      phase: 'stopped',
      stopReason: type === 'clear_goal' ? 'cleared' : 'stopped',
      currentRunId: null,
    });
    if (type === 'clear_goal') expect((await after.read(id)).goal).toBeNull();
    expect(after.runs(id)).toHaveLength(1);
    expect(after.calls).toHaveLength(0);
  },
);

it.each(['run_cancel', 'clear_goal'] as const)(
  'persists the %s fence together with its exact work cleanup and preserves other Runs',
  async (method) => {
    const blocked = gate();
    const s = await setup({
      holdJobs: ['cancel'],
      script: async () => {
        await blocked.wait();
        return { outcome: 'cancelled' };
      },
    });
    const id = await s.session(),
      side = await s.session();
    const run = await started(s, id);
    const unrelated = await s.work(side, 'Other request', { commandId: 'side_run' });
    expect(unrelated.ok).toBe(true);
    const h = await s.phase(id, 'working');
    const owner = await vi.waitFor(() => {
      const v = s.inputs.find((i) => i.runId === run);
      expect(v).toBeDefined();
      return v!;
    }, cap);
    const rev = s.store.getRun(run)!.projection.controlRevision;
    const response =
      method === 'clear_goal'
        ? await stop(s, id, 'clear_goal')
        : await s.send('POST', `/runs/${run}/commands`, {
            schemaVersion: '0.1',
            commandId: 'ordinary_cancel',
            type: 'cancel',
            runId: run,
            expectedControlRevision: rev,
            payload: { scope: { kind: 'run' }, reason: 'Person stopped work' },
          });
    expect(response.ok).toBe(true);
    await s.job('cancel');
    expect(s.store.readEvents(run, 0).filter((e) => e.type === 'cancel.confirmed')).toHaveLength(0);
    const after = await reopen(s, id);
    blocked.open();
    const history = await after.history(id, h.goalId);
    expect(history.head).toMatchObject({
      phase: 'stopped',
      stopReason: method === 'clear_goal' ? 'cleared' : 'stopped',
    });
    await vi.waitFor(() => {
      const cancel = after.store.readEvents(run, 0).find((e) => e.type === 'cancel.requested');
      expect(cancel?.payload).toMatchObject({ scope: { kind: 'run' } });
      const settled = after.store.readEvents(run, 0).filter((e) => e.type === 'cancel.confirmed');
      expect(settled.map((e) => e.payload.scope)).toEqual([{ kind: 'run' }]);
      expect(after.store.getRun(run)?.projection.executions[owner.executionId]).toMatchObject({
        attemptNo: owner.attemptNo,
      });
    }, cap);
    expect(
      after.store.readEvents(unrelated.body.runId, 0).filter((e) => e.type === 'cancel.requested'),
    ).toHaveLength(0);
    expect(after.runs(id)).toHaveLength(1);
    expect(after.calls).toHaveLength(0);
  },
);

it('expires the judge in the real shared model-slot queue before any provider dispatch', async () => {
  const s = await setup({ holdJobs: ['judge'] });
  const id = await s.session();
  await started(s, id);
  const h = await s.phase(id, 'judging');
  const request = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  expect(Date.parse(request.deadlineAt) - Date.parse(request.requestedAt)).toBe(300000);
  const releases = [];
  try {
    for (let i = 0; i < SPEC_HARD_CAPS.maxModelConcurrency; i++)
      releases.push(
        await s.server.coordinator.acquireAuxiliaryModelSlot({
          aborted: false,
          onCancel: () => () => {},
        }),
      );
    const job = await s.job('judge');
    const pending = job.run();
    s.clock.advance(299999);
    expect((await s.read(id)).goal.phase).toBe('judging');
    s.clock.advance(1);
    expect(await s.done(id)).toMatchObject({
      stopReason: 'judgement_unavailable',
      cause: 'judge_timeout',
      lastJudgement: null,
    });
    for (const release of releases.splice(0)) release();
    await pending;
    expect(s.calls).toHaveLength(0);
    expect(await s.records(id, h.goalId, 'goal.round_finished')).toHaveLength(1);
  } finally {
    for (const release of releases) release();
  }
});

it('rejects a met callback at the absolute deadline even before timer delivery', async () => {
  const hold = gate();
  const s = await setup({
    timers: new FakeClock(),
    reply: async (_c, r) => {
      await hold.wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  const id = await s.session();
  await started(s, id);
  await vi.waitFor(() => expect(hold.waiting).toBe(1), cap);
  s.clock.advance(300000);
  hold.open();
  expect(await s.done(id)).toMatchObject({
    stopReason: 'judgement_unavailable',
    cause: 'judge_timeout',
    lastJudgement: null,
  });
  expect(s.runs(id)).toHaveLength(1);
});

it('reopens the same DB with one replacement judge, then delivers the genuinely old model response', async () => {
  const old = gate(),
    fresh = gate();
  const before = await setup({
    deliverAfterAbort: true,
    reply: async (_c, r) => {
      await old.wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  const id = await before.session();
  const run = await started(before, id);
  await vi.waitFor(() => expect(old.waiting).toBe(1), cap);
  const h = await before.phase(id, 'judging');
  const original = (await before.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  before.clock.advance(120000);
  const after = await reopen(before, id, {
    reply: async (_c, r) => {
      await fresh.wait();
      return judgeReply(r.evidence, 'unmet');
    },
    holdJobs: ['continue'],
  });
  await vi.waitFor(() => expect(fresh.waiting).toBe(1), cap);
  const requests = await after.records(id, h.goalId, 'goal.judgement_requested');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({
    judgementId: original.judgementId,
    judgeAttemptNo: original.judgeAttemptNo + 1,
    evidenceHash: original.evidenceHash,
    deadlineAt: original.deadlineAt,
  });
  expect(requests[1]!.modelCallId).not.toBe(original.modelCallId);
  expect((await after.read(id)).goal).toMatchObject({ roundNo: 1, recoveriesUsed: 1 });
  old.open();
  await before.deliveries[0];
  await after.clock.turn();
  expect(await after.records(id, h.goalId, 'goal.round_finished')).toEqual([]);
  expect((await after.read(id)).goal.phase).toBe('judging');
  fresh.open();
  await after.phase(id, 'continuing');
  expect(await after.records(id, h.goalId, 'goal.round_finished')).toMatchObject([
    {
      runId: run,
      roundNo: 1,
      judgement: { verdict: 'unmet' },
      usage: {
        judgeAttempts: [
          { modelCallId: original.modelCallId },
          {
            modelCallId: requests[1]!.modelCallId,
            inputTokens: expect.any(Number),
            outputTokens: expect.any(Number),
          },
        ],
      },
    },
  ]);
  expect(await after.records(id, h.goalId, 'goal.continuation_reserved')).toHaveLength(1);
});

it('does not dispatch a third physical judge after a second unknown delivery', async () => {
  const a = gate(),
    b = gate();
  const before = await setup({
    reply: async (_c, r) => {
      await a.wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  const id = await before.session();
  await started(before, id);
  await vi.waitFor(() => expect(a.waiting).toBe(1), cap);
  const second = await reopen(before, id, {
    reply: async (_c, r) => {
      await b.wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  await vi.waitFor(() => expect(b.waiting).toBe(1), cap);
  const third = await reopen(second, id, { namespace: 'third' });
  const head = await third.done(id);
  expect(head).toMatchObject({ stopReason: 'judgement_unavailable', lastJudgement: null });
  expect(third.calls).toHaveLength(0);
  expect(await third.records(id, head.goalId, 'goal.judgement_requested')).toHaveLength(2);
  a.open();
  b.open();
});

it('keeps the selected checkpoint private until handoff and gives manual and automatic resume the same physical Run', async () => {
  const hold = gate(),
    successor = gate();
  let point: RuntimeCheckpointRecord | null = null;
  const secret = 'private recovery sentence';
  const before = await setup({
    script: async (input, host) => {
      const permit = await host.prepareModelRequest();
      await host.modelRequestDispatched?.(permit.modelCallId);
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'Before restart',
        usage: { inputTokens: 2, outputTokens: 4 },
      });
      const context = { messages: [{ role: 'user', content: secret, timestamp: 1 }] };
      point = await host.checkpointContext!({
        version: 1,
        piVersion: '1.3.0',
        runtime: input.harness ? 'pi-sdk' : 'pi-core',
        context,
        contextHash: hash(context),
      });
      await hold.wait();
      return { outcome: 'cancelled' };
    },
  });
  const team = await before.send('POST', '/corrals', {
    definition: linearCorral(['writer'], 'recover_goal'),
  });
  expect(team.status).toBe(201);
  const id = await before.session(),
    first = await started(before, id, {
      team: { corralId: team.body.record.corralId, flow: true },
    });
  const cp = await vi.waitFor(() => {
    expect(point).toBeTruthy();
    return point!;
  }, cap);
  const source = before.inputs[0]!;
  const refs = source.inputs.flatMap((i) => (i.sourceRef ? [i.sourceRef] : []));
  expect(refs.length).toBeGreaterThan(0);
  const dependencies = refs.map((ref) => before.store.getArtifactText(first, ref));
  expect(dependencies).not.toContain(null);
  const after = await reopen(before, id, {
    holdJobs: ['recover'],
    script: async () => {
      await successor.wait();
      return null;
    },
  });
  const h = await after.phase(id, 'recovering');
  expect(h).toMatchObject({ roundNo: 1, active: true });
  expect(after.store.getArtifactText(first, cp.contextRef)).toContain(secret);
  expect(after.store.getArtifactText(first, cp.manifestRef)).toBeTruthy();
  expect(refs.map((ref) => after.store.getArtifactText(first, ref))).toEqual(dependencies);
  for (const endpoint of [
    `/runs/${first}/export`,
    `/runs/${first}/artifact-versions/${cp.contextRef}`,
    `/sessions/${id}/goals/${h.goalId}`,
  ]) {
    expect(JSON.stringify((await after.send('GET', endpoint)).body)).not.toContain(secret);
  }
  const job = await after.job('recover');
  const points = await after.send('GET', `/runs/${first}/runtime-checkpoints`);
  const record = (points.body.items ?? points.body.checkpoints ?? points.body).find(
    (p: { checkpointId: string }) => p.checkpointId === cp.checkpointId,
  );
  const [manual] = await Promise.all([
    after.send('POST', `/runs/${first}/resume-runtime`, {
      commandId: 'manual_resume',
      checkpointId: cp.checkpointId,
      manifestHash: cp.manifestHash,
      expectedSourceSeq: record.sourceSeq,
    }),
    job.run(),
  ]);
  const run = await vi.waitFor(() => {
    expect(after.inputs).toHaveLength(1);
    return after.inputs[0]!;
  }, cap);
  expect(manual.body.runId).toBe(run.runId);
  expect(JSON.stringify(run.resumeContext)).toContain(secret);
  expect(run.inputs.map((i) => i.text)).toEqual(source.inputs.map((i) => i.text));
  expect(after.server.coordinator.getRunSnapshot(run.runId)?.resumedFrom).toMatchObject({
    runId: first,
    checkpointId: cp.checkpointId,
  });
  expect(await after.records(id, h.goalId, 'goal.round_resumed')).toMatchObject([
    {
      fromRunId: first,
      runId: run.runId,
      recoveryKind: 'checkpoint',
      recoveriesUsed: 1,
      roundNo: 1,
    },
  ]);
  hold.open();
  expect((await after.read(id)).goal.currentRunId).toBe(run.runId);
  successor.open();
  expect(await after.done(id)).toMatchObject({
    latestResultRunId: run.runId,
    latestResultRoundNo: 1,
  });
  expect(await after.records(id, h.goalId, 'goal.round_finished')).toMatchObject([
    { workRunIds: [first, run.runId], roundNo: 1 },
  ]);
});

it('resumes an interrupted multi-step crew as fresh work in the same round without replaying its effects', async () => {
  const original = gate(),
    recovered = gate();
  const before = await setup({
    script: async () => {
      await original.wait();
      return { outcome: 'cancelled' };
    },
  });
  const def = linearCorral(['writer', 'reviewer'], 'multi');
  def.roles[1]!.outputContract = 'review';
  const saved = await before.send('POST', '/corrals', { definition: def });
  const id = await before.session();
  const first = await started(before, id, {
    team: { corralId: saved.body.record.corralId, flow: true },
  });
  await vi.waitFor(() => expect(original.waiting).toBe(1), cap);
  const after = await reopen(before, id, {
    script: async () => {
      await recovered.wait();
      return null;
    },
  });
  const next = await vi.waitFor(() => {
    expect(after.inputs).toHaveLength(1);
    return after.inputs[0]!;
  }, cap);
  const h = await after.phase(id, 'working');
  expect(h).toMatchObject({
    active: true,
    roundNo: 1,
    recoveriesUsed: 1,
    currentRunId: next.runId,
  });
  expect(next.resumeContext).toBeUndefined();
  expect(next.criteriaVersionId).toBe(h.criteriaVersionId);
  expect(await after.records(id, h.goalId, 'goal.round_resumed')).toMatchObject([
    { roundNo: 1, fromRunId: first, runId: next.runId, recoveryKind: 'fresh', checkpointId: null },
  ]);
  expect(JSON.stringify(next)).toMatch(/confirm|verify|확인/i);
  expect(JSON.stringify(next)).toMatch(/still be running|still running|실행 중/i);
  expect(
    after.store.readEvents(next.runId, 0).filter((e) => e.type === 'tool.started'),
  ).toHaveLength(0);
  original.open();
  recovered.open();
  expect(await after.done(id)).toMatchObject({
    roundNo: 1,
    latestResultRunId: next.runId,
    stopReason: 'met',
  });
});

it('closes a lost owner after three same-round replacement Runs without spending another continuation', async () => {
  const waits: Gate[] = [];
  const block = () => {
    const hold = gate();
    waits.push(hold);
    return async () => {
      await hold.wait();
      return { outcome: 'cancelled' as const };
    };
  };
  let s = await setup({ script: block() });
  const id = await s.session();
  await started(s, id);
  for (let n = 1; n <= 3; n++) {
    await vi.waitFor(() => expect(waits.at(-1)!.waiting).toBe(1), cap);
    s = await reopen(s, id, { namespace: 'recovery' + n, script: block() });
    expect(await s.phase(id, 'working')).toMatchObject({ roundNo: 1, recoveriesUsed: n });
  }
  await vi.waitFor(() => expect(waits.at(-1)!.waiting).toBe(1), cap);
  s = await reopen(s, id, { namespace: 'spent' });
  const h = await s.done(id);
  expect(h).toMatchObject({
    roundNo: 1,
    stopReason: 'recovery_unavailable',
    cause: 'recovery_limit',
  });
  expect(s.runs(id)).toHaveLength(4);
  expect(await s.records(id, h.goalId, 'goal.continuation_reserved')).toHaveLength(0);
  for (const wait of waits) wait.open();
});

it('refuses fresh recovery when an issued effect has no settlement, without repeating or completing it', async () => {
  const held = gate();
  let call: string | undefined;
  const before = await setup({
    script: async (_input, host) => {
      const permit = await host.prepareModelRequest();
      await host.modelRequestDispatched?.(permit.modelCallId);
      call = permit.modelCallId;
      await held.wait();
      return { outcome: 'cancelled' };
    },
  });
  const id = await before.session();
  const first = await started(before, id);
  await vi.waitFor(() => expect(call).toBeDefined(), cap);
  const after = await reopen(before, id);
  const h = await after.done(id);
  expect(h).toMatchObject({
    roundNo: 1,
    stopReason: 'recovery_unavailable',
    cause: 'admission_refused',
  });
  const effects = after.store
    .readEvents(first, 0)
    .filter((e) => e.type === 'effect.admitted' && e.payload.modelCallId === call);
  expect(effects).toHaveLength(1);
  expect(after.runs(id)).toHaveLength(1);
  expect(after.inputs).toHaveLength(0);
  expect(after.calls).toHaveLength(0);
  held.open();
});

function copyPath(s: Setup, id: string) {
  const row = s.db
    .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
    .get(id) as { worktree_path: string };
  return row.worktree_path;
}
it.each(['edit', 'replace'] as const)(
  'refuses a pending met on target %s and preserves the original bounded file evidence',
  async (kind) => {
    const judge = gate();
    let workingPath = '';
    const s = await setup({
      script: async () => {
        writeFileSync(join(workingPath, 'result.txt'), 'end-tree evidence token\n');
        return null;
      },
      reply: async (_c, r) => {
        await judge.wait();
        return judgeReply(r.evidence, 'met');
      },
    });
    const id = await s.session();
    await repo(s);
    const binding = await copy(s, id);
    workingPath = copyPath(s, id);
    const run = await started(s, id, {
      goal: {
        criteria: ['The file result.txt contains the end-tree evidence token'],
        expectedGoalRevision: 0,
      },
    });
    await vi.waitFor(() => expect(judge.waiting).toBe(1), cap);
    const h = await s.phase(id, 'judging');
    const request = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
    expect(request.evidence).toMatchObject({
      observationId: expect.any(String),
      worktree: { copyGeneration: binding.copyGeneration, tree: expect.any(String) },
    });
    expect(JSON.stringify(request.evidence)).not.toContain('+end-tree evidence token');
    expect(s.calls[0]?.context).toContain('+end-tree evidence token');
    if (kind === 'edit') {
      writeFileSync(join(workingPath, 'result.txt'), 'changed during judgement\n');
    } else {
      expect(
        (await s.send('DELETE', `/sessions/${id}/worktree?generation=${binding.copyGeneration}`))
          .status,
      ).toBe(204);
      const replacement = await copy(s, id);
      expect(replacement.copyGeneration).not.toBe(binding.copyGeneration);
      writeFileSync(join(copyPath(s, id), 'result.txt'), 'end-tree evidence token\n');
    }
    judge.open();
    expect(await s.done(id)).toMatchObject({
      stopReason: 'target_changed',
      lastJudgement: null,
      latestResultRunId: run,
    });
    expect(await s.records(id, h.goalId, 'goal.round_finished')).toMatchObject([
      { judgement: null, judgedBy: null, evidenceHash: request.evidenceHash },
    ]);
    expect(await s.records(id, h.goalId, 'goal.continuation_reserved')).toHaveLength(0);
    expect(s.runs(id)).toHaveLength(1);
  },
);

it('rechecks the target after an accepted unmet judgement, before admitting its successor', async () => {
  const s = await setup({
    holdJobs: ['continue'],
    reply: (_c, r) => judgeReply(r.evidence, 'unmet'),
  });
  const id = await s.session();
  await repo(s);
  await copy(s, id);
  await started(s, id);
  const h = await s.phase(id, 'continuing');
  const reservation = await s.job('continue');
  writeFileSync(join(copyPath(s, id), 'result.txt'), 'post-judgement change\n');
  await reservation.run();
  expect(await s.done(id)).toMatchObject({
    stopReason: 'target_changed',
    lastJudgement: { judgement: { verdict: 'unmet' } },
  });
  expect(s.runs(id)).toHaveLength(1);
  expect(await s.records(id, h.goalId, 'goal.round_started')).toHaveLength(1);
});

it('accepts no judgement or continuation from a worker, extension response, archive, or public command', async () => {
  const judge = gate(),
    worker = gate();
  let other = '',
    external: AgentHost | undefined;
  const s = await setup({
    reply: async (_c, r) => {
      await judge.wait();
      return judgeReply(r.evidence, 'met');
    },
    script: async (input, host) => {
      if (input.sessionId === other) {
        external = host;
        await worker.wait();
      }
      return null;
    },
  });
  const id = await s.session();
  const run = await started(s, id);
  await vi.waitFor(() => expect(judge.waiting).toBe(1), cap);
  const h = await s.phase(id, 'judging');
  const request = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  other = await s.session();
  const side = await s.work(other, 'Another worker', { commandId: 'other' });
  expect(side.ok).toBe(true);
  const host = await vi.waitFor(() => {
    expect(external).toBeDefined();
    return external!;
  }, cap);
  const identifiers = {
    sessionId: id,
    goalId: h.goalId,
    expectedGoalRevision: (await s.read(id)).goalRevision,
    roundNo: 1,
    runId: run,
    judgementId: request.judgementId,
    judgeAttemptNo: request.judgeAttemptNo,
    judgeExecutionId: request.judgeExecutionId,
    criteriaVersionId: h.criteriaVersionId,
    evidenceHash: request.evidenceHash,
  };
  for (const type of ['record_goal_judgement', 'continue_goal']) {
    const body = {
      ...identifiers,
      type,
      commandId: 'fake_' + type,
      assessment: judgeReply(request.evidence, 'met'),
    };
    expect((await host.invokeTool({ name: type, args: body })).ok).toBe(false);
    for (const result of [
      await s.commands(id, body),
      await s.send('POST', `/runs/${run}/commands`, {
        schemaVersion: '0.1',
        commandId: body.commandId,
        runId: run,
        type,
        payload: body,
      }),
    ]) {
      expect(result.status).toBe(400);
      expect(errorCode(result)).toBe('SCHEMA_INVALID');
    }
    const extension = await host.prepareModelRequest({
      purpose: 'extension',
      directiveIds: [],
      contextBytes: 2,
      contextHash: hashText('{}'),
      sections: [],
    });
    await host.modelRequestDispatched?.(extension.modelCallId);
    await host.observe({
      kind: 'model_completed',
      modelCallId: extension.modelCallId,
      text: JSON.stringify(body),
      usage: { inputTokens: 1, outputTokens: 1 },
    });
  }
  const archive = await s.send('GET', `/runs/${run}/export`);
  expect(archive.ok).toBe(true);
  expect((await s.send('POST', '/history/import', archive.body)).ok).toBe(true);
  expect((await s.read(id)).goal.goalSeq).toBe(h.goalSeq);
  expect(await s.records(id, h.goalId, 'goal.round_finished')).toHaveLength(0);
  expect(await s.records(id, h.goalId, 'goal.continuation_reserved')).toHaveLength(0);
  judge.open();
  worker.open();
  expect(await s.done(id)).toMatchObject({ stopReason: 'met' });
});

it('records late provider usage against the cleared physical attempt while a different goal is judging', async () => {
  const old = gate(),
    next = gate();
  let calls = 0;
  const s = await setup({
    deliverAfterAbort: true,
    reply: async (_c, r) => {
      await (++calls === 1 ? old : next).wait();
      return judgeReply(r.evidence, 'met');
    },
  });
  const id = await s.session();
  await started(s, id);
  await vi.waitFor(() => expect(old.waiting).toBe(1), cap);
  const h = await s.phase(id, 'judging');
  const first = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  expect((await stop(s, id, 'clear_goal')).ok).toBe(true);
  const rev = (await s.read(id)).goalRevision;
  await started(s, id, {
    commandId: 'replacement',
    goal: { criteria: ['Separate goal'], expectedGoalRevision: rev },
  });
  await vi.waitFor(() => expect(next.waiting).toBe(1), cap);
  const replacement = await s.phase(id, 'judging');
  const second = (await s.records(id, replacement.goalId, 'goal.judgement_requested'))[0]!;
  old.open();
  await s.deliveries[0];
  await vi.waitFor(async () => {
    const oldUsage = (await s.send('GET', '/model-attempts?ownerId=' + first.judgeExecutionId)).body
      .items;
    expect(oldUsage).toMatchObject([
      {
        intent: { owner: { modelCallId: first.modelCallId } },
        usage: { inputTokens: expect.any(Number), outputTokens: expect.any(Number) },
      },
    ]);
  }, cap);
  const current = (await s.send('GET', '/model-attempts?ownerId=' + second.judgeExecutionId)).body
    .items;
  expect(current).toMatchObject([
    {
      intent: { owner: { modelCallId: second.modelCallId } },
      usage: { inputTokens: null, outputTokens: null },
    },
  ]);
  expect((await s.read(id)).goal).toMatchObject({
    goalSeq: replacement.goalSeq,
    lastJudgement: null,
  });
  expect(await s.records(id, h.goalId, 'goal.continuation_reserved')).toHaveLength(0);
  next.open();
  expect(await s.done(id)).toMatchObject({ goalId: replacement.goalId, stopReason: 'met' });
});

it('recomputes a fresh round’s permission after a setting change and requires fresh approval for a revoked grant', async () => {
  const work = gate(),
    judge = gate(),
    successorGate = gate();
  const hosts = new Map<string, AgentHost>();
  const s = await setup({
    script: async (input, host) => {
      hosts.set(input.runId, host);
      if (hosts.size === 1) await work.wait();
      if (hosts.size === 3) await successorGate.wait();
      const output = await host.invokeTool({
        name: 'write_artifact',
        args: { text: 'Submitted goal evidence' },
      });
      if (!output.ok) throw new Error(output.error.code);
      const submitted = await host.invokeTool({
        name: 'submit_result',
        args: { artifactVersionIds: [output.result.artifactVersionId] },
      });
      if (!submitted.ok) throw new Error(submitted.error.code);
      return { outcome: 'succeeded' };
    },
    reply: async (_c, r) => {
      if (r.roundNo === 1) await judge.wait();
      return judgeReply(r.evidence, r.roundNo === 1 ? 'unmet' : 'met');
    },
    holdJobs: ['continue'],
  });
  const id = await s.session();
  await repo(s);
  await copy(s, id);
  const profile = await s.send('PUT', '/harness/profiles/goal_grant', {
    expectedRevision: 0,
    profile: {
      name: 'Goal fixture',
      policy: 'trusted-native',
      resources: [],
      startupCommands: [],
      allowedTools: ['run_command', 'write_artifact', 'submit_result'],
    },
  });
  expect(profile.ok).toBe(true);
  const def = linearCorral(['writer'], 'goal_permissions');
  def.roles[0]!.allowedWorkTools.push('run_command');
  def.roles[0]!.harness = { profileId: 'goal_grant', revision: 1 };
  const saved = await s.send('POST', '/corrals', { definition: def });
  const team = { corralId: saved.body.record.corralId, flow: true };
  const path = '/sessions/' + id + '/permission-mode';
  const mode = async (value: string) => {
    const current = await s.send('GET', path);
    expect(
      (
        await s.send('POST', path, {
          permissionMode: value,
          expectedRevision: current.body.revision,
        })
      ).ok,
    ).toBe(true);
  };
  const proposal = { name: 'run_command', args: { command: 'echo goal-grant-fixture' } };
  async function permission(run: string, scope: 'once' | 'conversation') {
    const host = await vi.waitFor(() => {
      expect(hosts.has(run)).toBe(true);
      return hosts.get(run)!;
    }, cap);
    const result = host.invokeTool(proposal);
    const card = await vi.waitFor(() => {
      const e = s.store.readEvents(run, 0).find((e) => e.type === 'approval.requested');
      expect(e).toBeDefined();
      return e!.payload;
    }, cap);
    const approval = await s.send('POST', `/runs/${run}/commands`, {
      schemaVersion: '0.1',
      commandId: 'allow_' + run,
      runId: run,
      type: 'resolve_approval',
      expectedControlRevision: s.store.getRun(run)!.projection.controlRevision,
      payload: {
        approvalId: card.approvalId,
        subjectVersionId: card.subjectVersionIds[0],
        decision: 'approve',
        scope,
      },
    });
    expect(approval.body.status).toBe('applied');
    expect(await result).toMatchObject({ ok: true });
    return card.approvalId;
  }
  await mode('ask');
  const prior = (await s.work(id, 'Ordinary grant origin', { commandId: 'prior', team })).body
    .runId;
  const grant = await permission(prior, 'conversation');
  work.open();
  await vi.waitFor(() => expect(s.store.getRun(prior)?.projection.status).toBe('succeeded'), cap);
  await mode('auto');
  const first = await started(s, id, { team });
  await s.phase(id, 'judging');
  expect(s.server.coordinator.getRunSnapshot(first)).toMatchObject({
    permissionMode: 'auto',
    permissionModeSource: 'session',
  });
  expect(
    (await s.send('DELETE', `/sessions/${id}/permission-grants/${prior}/${grant}`)).status,
  ).toBe(204);
  await mode('ask');
  judge.open();
  await s.phase(id, 'continuing');
  const job = await s.job('continue');
  await job.run();
  const second = await vi.waitFor(() => {
    const r = s.runs(id).find((r) => r.runId !== first && r.runId !== prior);
    expect(r).toBeDefined();
    return r!.runId;
  }, cap);
  expect(s.server.coordinator.getRunSnapshot(second)).toMatchObject({
    permissionMode: 'ask',
    permissionModeSource: 'session',
  });
  const newApproval = await permission(second, 'once');
  expect(newApproval).not.toBe(grant);
  expect(
    s.store
      .readEvents(second, 0)
      .filter((e) => e.type === 'tool.authorized')
      .map((e) => e.payload),
  ).toContainEqual(
    expect.objectContaining({ basis: { kind: 'approval' }, approvalId: newApproval }),
  );
  successorGate.open();
  expect(await s.done(id)).toMatchObject({ roundNo: 2, stopReason: 'met' });
});

it('keeps a goal criterion immutable when the current work accepts steering and ordinary session criteria edits', async () => {
  const active = gate();
  const s = await setup({
    script: async () => {
      await active.wait();
      return null;
    },
  });
  const id = await s.session();
  const first = await started(s, id);
  const h = await s.phase(id, 'working');
  const input = await vi.waitFor(() => {
    expect(s.inputs).toHaveLength(1);
    return s.inputs[0]!;
  }, cap);
  const old = (await s.read(id)).revision;
  expect(
    (
      await s.send('PATCH', '/sessions/' + id, {
        expectedRevision: old,
        criteria: ['Only future requests'],
      })
    ).ok,
  ).toBe(true);
  const patch = await s.send('POST', `/runs/${first}/commands`, {
    schemaVersion: '0.1',
    commandId: 'patch_goal',
    runId: first,
    type: 'patch',
    expectedControlRevision: s.store.getRun(first)!.projection.controlRevision,
    payload: {
      kind: 'criteria',
      baseCriteriaVersionId: h.criteriaVersionId,
      criteria: ['Steal the criterion'],
    },
  });
  expect(errorCode(patch)).toBe('CRITERIA_CHANGE_REQUIRES_NEW_RUN');
  expect(
    (
      await s.send('POST', `/sessions/${id}/entries`, {
        intent: 'queue',
        state: 'queued',
        text: '/goal clear',
        start: { team: 'none', mode: 'live', choice: { modelProfile: 'model-a' } },
      })
    ).ok,
  ).toBe(true);
  const state = await s.read(id);
  const entry = state.entries.find((e: { text: string }) => e.text === '/goal clear');
  const offer = state.queueSteeringOffers[entry.entryId];
  expect(offer.reason).toBeNull();
  const steer = await s.send('POST', `/runs/${first}/commands`, {
    schemaVersion: '0.1',
    commandId: 'join_goal_round',
    runId: first,
    type: 'steer_queued_entry',
    payload: {
      entryId: entry.entryId,
      expectedEntryRevision: offer.entryRevision,
      targetExecutionId: input.executionId,
      attemptNo: input.attemptNo,
    },
  });
  expect(steer.body.status).toBe('accepted');
  active.open();
  const end = await s.done(id);
  expect(end).toMatchObject({
    goalId: h.goalId,
    criteriaVersionId: h.criteriaVersionId,
    criteria,
    roundNo: 1,
    stopReason: 'met',
  });
  expect(
    (await s.read(id)).entries.find((e: { entryId: string }) => e.entryId === entry.entryId),
  ).toMatchObject({ state: 'sent', steering: { status: 'delivered' } });
  expect(s.runs(id)).toHaveLength(1);
});

it('consumes an unstarted first reservation once when the earlier request releases its place', async () => {
  const prior = gate();
  const s = await setup({
    holdJobs: ['first'],
    script: async (input) => {
      if (input.inputs.some((i) => i.text === 'Ahead')) await prior.wait();
      return null;
    },
  });
  const id = await s.session();
  const earlier = await s.work(id, 'Ahead', { commandId: 'ahead' });
  expect(earlier.status).toBe(201);
  expect(await s.goal(id)).toMatchObject({ status: 202, body: { runId: null } });
  prior.open();
  const first = await s.job('first');
  expect(s.runs(id)).toHaveLength(1);
  await Promise.all([first.run(), first.run()]);
  const h = await s.done(id);
  expect(s.runs(id)).toHaveLength(2);
  expect(await s.records(id, h.goalId, 'goal.round_started')).toMatchObject([
    { roundNo: 1, runId: h.latestResultRunId },
  ]);
  const receipt = await s.receipt(id, 'set_first');
  expect(receipt.body.runId).toBe(h.latestResultRunId);
  expect((await s.goal(id)).body.runId).toBe(h.latestResultRunId);
});

it('reopens an overdue continuation job and records the admission refusal without another person request', async () => {
  const s = await setup({
    holdJobs: ['continue'],
    reply: (_c, r) => judgeReply(r.evidence, 'unmet'),
  });
  const id = await s.session();
  await started(s, id);
  await s.phase(id, 'continuing');
  await s.job('continue');
  await s.close();
  s.clock.advance(300000);
  const after = await reopen(s, id);
  expect(await after.done(id)).toMatchObject({ stopReason: 'admission_refused', roundNo: 1 });
  expect(after.runs(id)).toHaveLength(1);
  noPersonCalls(after, id);
});

it('reads bounded bytes from the end captured by the writer even if the folder changes before dispatch', async () => {
  const s = await setup({
    holdJobs: ['judge'],
    script: async (input) => {
      const path = copyPath(s, input.sessionId!);
      writeFileSync(
        join(path, 'result.txt'),
        'pinned-end-line\n' + 'large end line\n'.repeat(6000) + 'private-last-line\n',
      );
      return null;
    },
  });
  const id = await s.session();
  await repo(s);
  await copy(s, id);
  const run = await started(s, id);
  const h = await s.phase(id, 'judging');
  const saved = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  writeFileSync(join(copyPath(s, id), 'result.txt'), 'newer-unrelated-file-content\n');
  await (await s.job('judge')).run();
  expect(await s.done(id)).toMatchObject({ stopReason: 'target_changed', latestResultRunId: run });
  expect(saved.evidence.changes).toMatchObject({ status: 'truncated' });
  const fileInputs = saved.evidence.inputs.filter((v: { kind: string }) => v.kind === 'file');
  expect(fileInputs.length).toBeGreaterThan(0);
  expect(
    fileInputs.reduce((sum: number, v: { byteLength: number }) => sum + v.byteLength, 0),
  ).toBeLessThanOrEqual(32768);
  expect(s.calls[0]?.context).toContain('pinned-end-line');
  expect(s.calls[0]?.context).not.toContain('private-last-line');
  expect(s.calls[0]?.context).not.toContain('newer-unrelated-file-content');
});

it('keeps an unobserved direct file explicitly unavailable to a file-dependent judge', async () => {
  const s = await setup({ reply: (_c, r) => judgeReply(r.evidence, 'undetermined') });
  const id = await s.session();
  const folder = await repo(s);
  writeFileSync(join(folder, 'unobserved.txt'), 'never-read-as-judge-input');
  await started(s, id, {
    goal: {
      expectedGoalRevision: 0,
      maxContinuations: 0,
      criteria: ['Check the contents of unobserved.txt'],
    },
  });
  const h = await s.done(id);
  const req = (await s.records(id, h.goalId, 'goal.judgement_requested'))[0]!;
  expect(req.evidence.changes).toMatchObject({ status: 'unavailable' });
  expect(s.calls[0]?.context).not.toContain('never-read-as-judge-input');
  expect(h).toMatchObject({
    stopReason: 'continuation_limit',
    lastJudgement: { judgement: { verdict: 'undetermined' } },
  });
});

it('creates separate original-folder before_run points for two fresh goal rounds', async () => {
  const s = await setup({
    script: async (_input, host) => {
      const result = await host.invokeTool({
        name: 'run_command',
        args: { command: 'echo next >> outcome.txt' },
      });
      expect(result.ok).toBe(true);
      return null;
    },
    reply: (_c, r) => judgeReply(r.evidence, r.roundNo === 1 ? 'unmet' : 'met'),
  });
  const id = await s.session();
  const original = await repo(s);
  const first = await started(s, id, { permissionMode: 'auto' });
  const head = await s.done(id);
  expect(head).toMatchObject({ roundNo: 2, stopReason: 'met' });
  const points = (await s.send('GET', `/sessions/${id}/checkpoints`)).body.checkpoints.filter(
    (p: { kind: string; target: string }) => p.kind === 'before_run' && p.target === 'original',
  );
  expect(points.map((p: { runId: string }) => p.runId).sort()).toEqual(
    [first, head.latestResultRunId].sort(),
  );
  expect(new Set(points.map((p: { checkpointId: string }) => p.checkpointId)).size).toBe(2);
  expect(readFileSync(join(original, 'outcome.txt'), 'utf8')).toBe('next\nnext\n');
});

it.each([
  ['router', false, 'router_unresolved'],
  ['check', false, 'check_unverified'],
  ['router', true, null],
] as const)(
  'judges only a surviving Output when a %s branch stops (peer %s)',
  async (kind, survives, cause) => {
    const first = gate(),
      peer = gate();
    const s = await setup({
      script: async (input) => {
        if (input.nodeId === 'writer') await first.wait();
        if (input.nodeId === 'peer') await peer.wait();
        return null;
      },
    });
    const id = await s.session();
    if (kind === 'check') {
      await repo(s);
      await copy(s, id);
      const config = await s.send('PATCH', '/projects/default/workspace', {
        verifyCommands: [
          { id: 'unit', name: 'Unit', argv: [process.execPath, '-v'], timeoutMs: 10000 },
        ],
      });
      expect(config.ok).toBe(true);
      const launch = await s.send('GET', '/harness/projects/default/checks/unit/launch');
      expect(
        (
          await s.send('PUT', '/harness/projects/default/checks/unit/trust', {
            fingerprint: launch.body.fingerprint,
            trusted: true,
          })
        ).ok,
      ).toBe(true);
    }
    const def = linearCorral(['writer', 'left', 'right'], 'goal_branches');
    for (const n of def.nodes) {
      if (n.type === 'agent' && n.invocation !== 'observer')
        n.inputBindings = [{ kind: 'run_input', name: 'brief' }];
      if (n.type === 'output')
        n.inputBindings = [{ kind: 'task_output', sourceNodeId: 'writer', name: 'result' }];
    }
    const inputBindings = [
      { kind: 'task_output' as const, sourceNodeId: 'writer', name: 'candidate' },
    ];
    def.nodes.push(
      kind === 'router'
        ? {
            id: 'choose',
            type: 'decision',
            label: 'Choose',
            mode: 'router',
            routes: [
              { id: 'left', label: 'Inspect' },
              { id: 'right', label: 'Publish' },
            ],
            inputBindings,
          }
        : {
            id: 'choose',
            type: 'decision',
            label: 'Check',
            mode: 'check',
            checkIds: ['unit'],
            inputBindings,
          },
    );
    const end = survives ? 'join' : 'output';
    const links = [
      ['writer', 'out', 'choose'],
      ['choose', kind === 'router' ? 'left' : 'pass', 'left'],
      ['choose', kind === 'router' ? 'right' : 'fail', 'right'],
      ['left', 'out', end],
      ['right', 'out', end],
    ];
    if (survives) {
      const left = def.nodes.find((n) => n.type === 'agent' && n.id === 'left')!;
      def.nodes.push(
        { ...left, id: 'peer', label: 'Independent work' },
        { id: 'join', type: 'join', label: 'Gather', policy: 'any', branchWorktrees: 'shared' },
      );
      links.push(['writer', 'out', 'peer'], ['peer', 'out', 'join'], ['join', 'out', 'output']);
    }
    def.controlEdges = links.map(([source, sourcePort, target], i) => ({
      id: 'e' + i,
      source: source!,
      sourcePort: sourcePort!,
      target: target!,
      targetPort: 'in',
    }));
    const saved = await s.send('POST', '/corrals', { definition: def });
    expect(saved.status).toBe(201);
    const run = await started(s, id, {
      team: { corralId: saved.body.record.corralId, flow: true },
      permissionMode: 'auto',
    });
    if (kind === 'check') {
      const launch = await s.send('GET', '/harness/projects/default/checks/unit/launch');
      expect(
        (
          await s.send('PUT', '/harness/projects/default/checks/unit/trust', {
            fingerprint: launch.body.fingerprint,
            trusted: false,
          })
        ).ok,
      ).toBe(true);
    }
    first.open();
    if (survives) {
      await vi.waitFor(
        () =>
          expect(
            s.store
              .readEvents(run, 0)
              .filter((e) => String(e.type) === 'workflow.default_selected'),
          ).toHaveLength(1),
        cap,
      );
      peer.open();
    }
    const h = await s.done(id);
    expect(h).toMatchObject({
      stopReason: survives ? 'met' : 'work_failed',
      cause,
      latestResultRunId: run,
    });
    expect(s.calls).toHaveLength(survives ? 1 : 0);
    expect(s.store.readEvents(run, 0).filter((e) => e.type === 'output.finalized')).toHaveLength(
      survives ? 1 : 0,
    );
    expect(await s.records(id, h.goalId, 'goal.round_finished')).toMatchObject([
      { roundNo: 1, cause },
    ]);
    noPersonCalls(s, id);
  },
);

it('admits a post-Run goal judge into the existing physical host ledger with its own owner', async () => {
  const s = await setup();
  const id = await s.session();
  const ordinary = await s.work(id, 'Recorded work', { commandId: 'start_work' });
  const workRun = ordinary.body.runId;
  await vi.waitFor(() => expect(s.store.getRun(workRun)?.projection.status).toBe('succeeded'), cap);
  const intent = ModelRequestIntent.safeParse({
    requestId: 'goal_call',
    owner: {
      kind: 'goal_judge',
      id: 'judge_one',
      sessionId: id,
      runId: workRun,
      modelCallId: 'goal_call',
    },
    purpose: 'goal_judgement',
    revision: 1,
  });
  expect(
    intent.error?.issues.map((i) => i.path),
    'host ledger must admit a goal judge after the work Run ends',
  ).toBeUndefined();
  if (!intent.success) throw intent.error;
  const model = createFauxCore({ provider: 'faux', models: [{ id: 'judge', name: 'Judge' }] });
  model.setResponses([fauxAssistantMessage('Result')]);
  const runtime = new ModelRequestRuntime({
    store: new SqliteModelAttemptStore(s.db),
    acquire: (signal) => s.server.coordinator.acquireAuxiliaryModelSlot(signal),
    now: () => new Date(s.clock.nowIso()),
    newId: () => 'physical_judge',
  });
  await runtime.stream(model, model.models[0]!, { messages: [] }, intent.data).result();
  expect((await s.send('GET', '/model-attempts?ownerId=judge_one')).body.items).toMatchObject([
    { attemptId: 'physical_judge', intent: intent.data, status: 'completed' },
  ]);
  expect(s.store.getRun(workRun)?.projection.status).toBe('succeeded');
});

it('reopens an undispatched judge on the same workspace without consuming a recovery attempt', async () => {
  const before = await setup({ holdJobs: ['judge'] });
  const id = await before.session();
  const run = await started(before, id);
  const h = await before.phase(id, 'judging');
  await before.job('judge');
  const [initial] = await before.records(id, h.goalId, 'goal.judgement_requested');
  expect(before.calls).toHaveLength(0);
  const after = await reopen(before, id);
  const end = await after.done(id);
  expect(end).toMatchObject({
    latestResultRunId: run,
    roundNo: 1,
    recoveriesUsed: 0,
    stopReason: 'met',
  });
  expect(after.calls).toHaveLength(1);
  expect(await after.records(id, h.goalId, 'goal.judgement_requested')).toEqual([initial]);
  expect(await after.records(id, h.goalId, 'goal.round_finished')).toHaveLength(1);
});

it('keeps the initial ask ceiling on a later auto setting before issuing a shell effect', async () => {
  const judge = gate();
  let first = '';
  const s = await setup({
    script: async (input, host) => {
      if (!first) first = input.runId;
      if (input.runId !== first)
        await host.invokeTool({
          name: 'run_command',
          args: { command: 'echo changed > ceiling.txt' },
        });
      return null;
    },
    reply: async (_c, r) => {
      if (r.roundNo === 1) await judge.wait();
      return judgeReply(r.evidence, r.roundNo === 1 ? 'unmet' : 'met');
    },
  });
  const id = await s.session();
  const original = await repo(s);
  const path = `/sessions/${id}/permission-mode`;
  const current = await s.send('GET', path);
  expect(
    (await s.send('POST', path, { expectedRevision: current.body.revision, permissionMode: 'ask' }))
      .ok,
  ).toBe(true);
  await started(s, id);
  await s.phase(id, 'judging');
  const next = await s.send('GET', path);
  expect(
    (await s.send('POST', path, { expectedRevision: next.body.revision, permissionMode: 'auto' }))
      .ok,
  ).toBe(true);
  judge.open();
  const second = await vi.waitFor(() => {
    const run = s.runs(id).find((r) => r.runId !== first);
    expect(run).toBeDefined();
    expect(
      s.store.readEvents(run!.runId, 0).filter((e) => e.type === 'approval.requested'),
    ).toHaveLength(1);
    return run!.runId;
  }, cap);
  expect(
    s.store
      .readEvents(second, 0)
      .filter((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'run_command'),
  ).toHaveLength(0);
  expect(() => readFileSync(join(original, 'ceiling.txt'))).toThrow(/ENOENT/);
  expect((await stop(s, id, 'stop_goal')).ok).toBe(true);
});

it('ordinary default criteria without a typed goal end after one Run without a judge', async () => {
  const s = await setup();
  const id = await s.session();
  const r = await s.work(id, 'Compare the options');
  expect(r.status).toBe(201);
  await vi.waitFor(
    () => expect(s.store.getRun(r.body.runId)?.projection.status).toBe('succeeded'),
    cap,
  );
  expect(
    s.server.coordinator.getRunSnapshot(r.body.runId)?.definition.input.criteria.length,
  ).toBeGreaterThan(0);
  expect(s.runs(id)).toHaveLength(1);
  expect((await s.read(id)).goal ?? null).toBeNull();
  expect(s.calls).toHaveLength(0);
});
