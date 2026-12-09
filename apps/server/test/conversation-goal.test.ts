import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentStartInput,
  canonicalJson,
  type Receipt,
  type VerificationReport,
  type WorkspaceRef,
} from '@corral/contracts';
import { applyEvent, emptyProjection, usageTotals } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

type Verdict = 'met' | 'unmet' | 'undetermined';
type Judge = { kind: 'goal_reviewer' | 'crew_review'; roleId: string | null; modelProfile: string };
type Evidence = {
  throughSeq: number;
  resultVersionIds: string[];
  worktree: { workspaceRef: WorkspaceRef; copyGeneration: number; tree: string } | null;
  checks: {
    verificationId: string;
    commandId: string;
    configRevision: number;
    fingerprint: string;
    tree: string;
    verdict: string;
  }[];
};
type JudgeInput = {
  sessionId: string;
  goalId: string;
  goalRevision: number;
  criteriaVersionId: string;
  criteria: string[];
  roundNo: number;
  runId: string;
  judge: Judge;
  judgeExecutionId: string;
  judgeAttemptNo: number;
  modelCallId: string;
  deadlineAt: string;
  evidence: Evidence;
  evidenceHash: string;
  results: { artifactVersionId: string; contentHash: string; text: string | null }[];
};
function assessment(input: JudgeInput, verdict: Verdict) {
  return {
    assessment: {
      verdict,
      summary: `Assessed round ${input.roundNo}`,
      openCriterionIds: verdict === 'met' ? [] : ['c1'],
      artifactVersionIds: input.evidence.resultVersionIds,
      verificationIds: input.evidence.checks.map((c) => c.verificationId),
    },
    usage: { modelCallId: input.modelCallId, inputTokens: 7, outputTokens: 3 },
  };
}
type Assess = (input: JudgeInput, signal: AbortSignal) => Promise<ReturnType<typeof assessment>>;
type HistoryEvent = {
  commandId: string;
  type: string;
  goalSeq: number;
  goalRevision: number;
  payload: Record<string, unknown>;
};
const criteria = ['Name the winning option.', 'Cite the result.'];
const brief = `/goal ${criteria.join('\n')}`;
const fallbackJudge = { kind: 'goal_reviewer', roleId: null, modelProfile: 'model-a' };
const hash = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex');
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'corral-goal-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
type Options = {
  assess?: Assess;
  script?: ScriptedAgentOptions['script'];
  live?: boolean;
  root?: string;
  clock?: FakeClock;
  namespace?: string;
};
async function setup(opts: Options = {}) {
  const root = opts.root ?? directory();
  const clock = opts.clock ?? new FakeClock();
  const workspace = join(root, 'workspace');
  const inputs: AgentStartInput[] = [];
  const assess = vi.fn<Assess>(opts.assess ?? (async (input) => assessment(input, 'met')));
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: (_turn, input) => `Submitted result for ${input.runId}`,
    review: () => 'pass',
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
    timers: clock,
    ids: new SequentialIdFactory(opts.namespace),
    agents,
    goalJudge: { assess },
    ...(opts.live
      ? {
          live: {
            ...fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} }).live,
            defaultProfiles: async () => FAKE_PROFILES,
            agents: () => agents,
          },
        }
      : {}),
  };
  const server = await startCorralServer(options);
  const db = openDatabase(join(workspace, '.corral', 'corral.db'));
  const store = new SqliteRunStore(db);
  cleanup.push(async () => {
    await clock.turn();
    await server.close();
    db.close();
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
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
    const resp = await fetch(`${server.url}/api/v1${path}`, {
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
  const session = async (fields = {}) => {
    const res = await send('POST', '/sessions', {
      projectId: 'default',
      title: 'Goals',
      ...fields,
    });
    expect(res.status).toBe(201);
    return res.body.session.sessionId as string;
  };
  const work = (sessionId: string, text = brief, fields = {}) =>
    send('POST', '/runs/auto', {
      schemaVersion: '0.1',
      sessionId,
      commandId: 'set_first',
      brief: text,
      team: 'none',
      choice: { modelProfile: 'model-a' },
      mode: opts.live ? 'live' : 'mock',
      ...fields,
    });
  const read = async (id: string) => (await send('GET', `/sessions/${id}`)).body;
  const commands = (id: string, command: unknown) =>
    send('POST', `/sessions/${id}/goal/commands`, command);
  const events = async (id: string, goalId: string) => {
    const res = await send('GET', `/sessions/${id}/goals/${goalId}`);
    expect(res.status).toBe(200);
    return res.body.events as HistoryEvent[];
  };
  const records = async (id: string, goalId: string, type: string) =>
    (await events(id, goalId)).filter((e) => e.type === type).map((e) => e.payload);
  const runs = (id: string) => server.coordinator.listRuns().filter((r) => r.sessionId === id);
  const done = async (id: string) =>
    vi.waitFor(
      async () => {
        const head = (await read(id)).goal;
        expect(head).toMatchObject({ active: false, phase: 'stopped' });
        return head;
      },
      { timeout: 10000 },
    );
  return {
    server,
    clock,
    db,
    store,
    workspace,
    assess,
    inputs,
    send,
    session,
    work,
    read,
    commands,
    events,
    records,
    runs,
    done,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
function judgementCommand(input: JudgeInput, commandId: string, verdict: Verdict) {
  const {
    sessionId,
    goalId,
    goalRevision,
    roundNo,
    runId,
    judgeExecutionId,
    judgeAttemptNo,
    criteriaVersionId,
    evidenceHash,
  } = input;
  return {
    type: 'record_goal_judgement' as const,
    commandId,
    sessionId,
    goalId,
    expectedGoalRevision: goalRevision,
    roundNo,
    runId,
    judgeExecutionId,
    judgeAttemptNo,
    criteriaVersionId,
    evidenceHash,
    assessment: assessment(input, verdict).assessment,
  };
}
function deliverJudgement(s: Setup, command: ReturnType<typeof judgementCommand>) {
  const coordinator = s.server.coordinator as typeof s.server.coordinator & {
    recordGoalJudgement(c: typeof command): Receipt | Promise<Receipt>;
  };
  return coordinator.recordGoalJudgement(command);
}
async function started(s: Setup, id: string, fields = {}) {
  const response = await s.work(id, brief, fields);
  expect(response.body).toMatchObject({
    runId: expect.any(String),
    receipt: { status: 'applied' },
  });
  return response.body.runId as string;
}
async function headOf(s: Setup, id: string) {
  const head = await s.read(id);
  expect(head.goal, 'admitted goal work must publish its conversation goal').toMatchObject({
    goalId: expect.any(String),
  });
  return head;
}
function noPersonCalls(s: Setup, id: string) {
  for (const run of s.runs(id)) {
    const events = s.store.readEvents(run.runId, 0);
    const types = events.map((e) => e.type);
    expect(
      events.filter((e) => e.type === 'run.state_changed').map((e) => e.payload.to),
    ).not.toContain('awaiting_user');
    expect(types).not.toContain('approval.requested');
    expect(types).not.toContain('user_input.requested');
  }
}

it.each([null, 'A saved criterion.'])(
  'ordinary criteria %j finish one request without a goal or judge',
  async (line) => {
    const s = await setup();
    const id = await s.session(line ? { criteria: [line] } : {});
    const first = await s.work(id, 'Compare the options.');
    expect(first.status).toBe(201);
    const run = first.body.runId;
    await vi.waitFor(() =>
      expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('succeeded'),
    );
    const saved = s.server.coordinator.getRunSnapshot(run)!.definition.input.criteria;
    if (line) expect(saved).toEqual([line]);
    expect(saved.length).toBeGreaterThan(0);
    expect((await s.read(id)).goal ?? null).toBeNull();
    expect(s.assess).not.toHaveBeenCalled();
    expect(s.runs(id)).toHaveLength(1);
  },
);

it.each(['/goal', '/goal clear'])(
  '%s is a control and cannot start ordinary work',
  async (text) => {
    const s = await setup(),
      id = await s.session();
    const result = await s.work(id, text);
    expect(
      result.body.error?.code ?? result.body.receipt?.error?.code,
      'control text reached the work-start API',
    ).toBe('COMMAND_NOT_SUPPORTED');
    expect(await s.read(id)).toMatchObject({ goalRevision: 0, goal: null });
    expect(s.runs(id)).toEqual([]);
    expect(s.inputs).toEqual([]);
    expect(s.assess).not.toHaveBeenCalled();
  },
);

it('pins explicit criteria and the default count in the first Run and the conversation head', async () => {
  const hold = new Gate();
  const s = await setup({
    script: async () => {
      await hold.wait();
      return null;
    },
  });
  try {
    const id = await s.session({ criteria: ['An unrelated session default.'] });
    const source = await started(s, id);
    expect(s.server.coordinator.getRunSnapshot(source)?.definition.input).toMatchObject({
      brief: criteria.join('\n'),
      criteria,
    });
    const head = await s.read(id);
    expect(head).toMatchObject({
      goalRevision: 1,
      goal: {
        active: true,
        roundNo: 1,
        maxContinuations: 5,
        phase: 'working',
        currentRunId: source,
        criteria,
        criteriaVersionId: expect.any(String),
        judge: fallbackJudge,
        lastJudgement: null,
        stopReason: null,
      },
    });
    expect((await s.read(id)).goal).toEqual(head.goal);
    const set = await s.events(id, head.goal.goalId);
    expect(set.map((e) => e.type)).toEqual(['goal.set', 'goal.round_started']);
    expect(
      s.store.readEvents(source, 0).find((e) => e.type === 'run.started')?.payload,
    ).toMatchObject({
      goalRound: {
        goalId: head.goal.goalId,
        roundNo: 1,
        previousRunId: null,
        criteriaVersionId: head.goal.criteriaVersionId,
      },
    });
    const repeated = await s.work(id);
    expect(repeated.body).toMatchObject({
      runId: source,
      receipt: expect.objectContaining({ commandId: 'set_first' }),
    });
    const conflict = await s.work(id, '/goal Different criteria.');
    expect(conflict.body.receipt?.error?.code ?? conflict.body.error?.code).toBe(
      'IDEMPOTENCY_CONFLICT',
    );
    expect(s.runs(id)).toHaveLength(1);
    expect(s.assess).not.toHaveBeenCalled();
  } finally {
    hold.open();
  }
});

it('carries the first judgement into fresh work and records each result, evidence and usage once', async () => {
  const hold = new Gate();
  const s = await setup({
    assess: async (input) => {
      if (input.roundNo === 1) await hold.wait();
      return assessment(input, input.roundNo === 1 ? 'unmet' : 'met');
    },
  });
  try {
    const id = await s.session(),
      first = await started(s, id);
    await vi.waitFor(
      () => expect(s.assess, 'a completed goal round needs a judgement').toHaveBeenCalledTimes(1),
      { timeout: 10000 },
    );
    const { goal } = await headOf(s, id);
    const firstInput = s.assess.mock.calls[0]![0];
    const version = firstInput.evidence.resultVersionIds[0]!;
    const original = s.server.coordinator.getSnapshot(first).projection.artifacts[version]!;
    const text = s.store.getArtifactText(first, version);
    expect(text).toContain(first);
    expect(firstInput.results).toEqual([
      { artifactVersionId: version, contentHash: original.contentHash, text },
    ]);
    const sessionRevision = (await s.read(id)).revision;
    expect(
      (
        await s.send('PATCH', `/sessions/${id}`, {
          criteria: ['Different future request'],
          expectedRevision: sessionRevision,
        })
      ).ok,
    ).toBe(true);
    hold.open();
    const head = await s.done(id);
    expect(head).toMatchObject({
      roundNo: 2,
      maxContinuations: 5,
      criteria,
      criteriaVersionId: goal.criteriaVersionId,
      currentRunId: null,
      stopReason: 'met',
      lastJudgement: { roundNo: 2, judgedBy: fallbackJudge, judgement: { verdict: 'met' } },
    });
    const judged = s.assess.mock.calls.map(([input]) => input);
    expect(judged).toHaveLength(2);
    const second = judged[1]!.runId;
    expect(second).not.toBe(first);
    expect(s.server.coordinator.getSnapshot(first).projection.artifacts[version]).toMatchObject({
      artifactVersionId: version,
      contentHash: original.contentHash,
      authorExecutionId: original.authorExecutionId,
    });
    expect(s.inputs.find((i) => i.runId === second)).toMatchObject({
      criteriaVersionId: goal.criteriaVersionId,
      goalContext: {
        goalId: goal.goalId,
        criteriaVersionId: goal.criteriaVersionId,
        criteria,
        roundNo: 2,
        maxContinuations: 5,
        previousRunId: first,
        previousJudgement: expect.objectContaining({ verdict: 'unmet', openCriterionIds: ['c1'] }),
        evidenceHash: firstInput.evidenceHash,
      },
    });
    const finished = await s.records(id, goal.goalId, 'goal.round_finished');
    expect(finished).toHaveLength(2);
    for (const [index, input] of judged.entries()) {
      const { sessionId, goalId, criteriaVersionId, roundNo, runId, evidence } = input;
      expect(input).toMatchObject({
        sessionId: id,
        goalId: goal.goalId,
        roundNo: index + 1,
        criteriaVersionId: goal.criteriaVersionId,
        criteria,
        judge: fallbackJudge,
        evidence: {
          worktree: null,
          checks: [],
          resultVersionIds: [expect.any(String)],
          throughSeq: expect.any(Number),
        },
      });
      expect(input.evidenceHash).toBe(
        hash({ sessionId, goalId, criteriaVersionId, roundNo, runId, evidence }),
      );
      expect(
        Object.keys(s.server.coordinator.getSnapshot(runId).projection.executions),
      ).not.toContain(input.judgeExecutionId);
      const observed = s.store
        .readEvents(runId, 0)
        .filter((e) => e.runSeq <= evidence.throughSeq)
        .reduce(applyEvent, emptyProjection(runId));
      expect(observed.status).toBe('succeeded');
      expect(observed.artifacts[evidence.resultVersionIds[0]!]?.contentHash).toBeDefined();
      expect(finished[index]).toMatchObject({
        roundNo,
        runId,
        workRunIds: [runId],
        criteriaVersionId,
        judgedBy: fallbackJudge,
        judgeExecutionId: input.judgeExecutionId,
        judgeAttemptNo: input.judgeAttemptNo,
        evidence,
        evidenceHash: input.evidenceHash,
        judgement: {
          verdict: index === 0 ? 'unmet' : 'met',
          reasonCode: 'assessed',
          artifactVersionIds: evidence.resultVersionIds,
        },
        usage: {
          work: usageTotals(observed),
          judge: { modelCallId: input.modelCallId, inputTokens: 7, outputTokens: 3 },
        },
        stopReason: index === 0 ? null : 'met',
      });
    }
    expect(s.runs(id)).toHaveLength(2);
    noPersonCalls(s, id);
  } finally {
    hold.open();
  }
});

it.each([
  ['default', undefined, 6],
  ['explicit zero', 0, 1],
] as const)(
  'exhausts the %s allowance without calling the person',
  async (_label, limit, total) => {
    const s = await setup({ assess: async (input) => assessment(input, 'undetermined') });
    const id = await s.session();
    await started(
      s,
      id,
      limit === undefined
        ? {}
        : { goalOptions: { expectedGoalRevision: 0, maxContinuations: limit } },
    );
    await vi.waitFor(
      () =>
        expect(s.runs(id), 'the unanswered goal must reach its allowed round count').toHaveLength(
          total,
        ),
      { timeout: 10000 },
    );
    const { goal } = await headOf(s, id);
    expect(await s.done(id)).toMatchObject({
      active: false,
      stopReason: 'continuation_limit',
      roundNo: total,
      maxContinuations: total - 1,
      lastJudgement: { judgement: { verdict: 'undetermined' } },
    });
    const finished = await s.records(id, goal.goalId, 'goal.round_finished');
    expect(finished.map((r) => r.roundNo)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(finished.map((r) => r.stopReason)).toEqual([
      ...Array(total - 1).fill(null),
      'continuation_limit',
    ]);
    expect(s.assess).toHaveBeenCalledTimes(total);
    expect(s.runs(id)).toHaveLength(total);
    noPersonCalls(s, id);
  },
);

it('uses the first scheduled review role for a separate assessment even after a passing crew review', async () => {
  const s = await setup({ assess: async (input) => assessment(input, 'met') });
  const definition = linearCorral(['writer', 'reviewer', 'later_reviewer'], 'goal_crew');
  for (const role of definition.roles.slice(1)) role.outputContract = 'review';
  definition.roles[1]!.modelProfile = 'model-b';
  const saved = await s.send('POST', '/corrals', { definition });
  expect(saved.status).toBe(201);
  const id = await s.session({ corralId: saved.body.record.corralId });
  const first = await started(s, id, {
    team: { corralId: saved.body.record.corralId, flow: true },
  });
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(first).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const reviews = Object.values(s.server.coordinator.getSnapshot(first).projection.tasks)
    .filter((task) => task.contract === 'review')
    .flatMap((task) => task.submittedArtifactVersionIds)
    .map((versionId) => JSON.parse(s.store.getArtifactText(first, versionId)!));
  expect(reviews.map((review) => review.verdict)).toEqual(['pass', 'pass']);
  await vi.waitFor(
    () =>
      expect(
        s.assess,
        'a passing crew review still requires a separate goal judgement',
      ).toHaveBeenCalledTimes(1),
    { timeout: 10000 },
  );
  const { goal } = await headOf(s, id);
  const head = await s.done(id);
  const judge = { kind: 'crew_review', roleId: 'reviewer_role', modelProfile: 'model-b' };
  expect(goal.judge).toEqual(judge);
  expect(s.assess.mock.calls.map(([i]) => i.judge)).toEqual([judge]);
  expect(head).toMatchObject({
    stopReason: 'met',
    lastJudgement: { judgedBy: judge, judgement: { verdict: 'met' } },
  });
  expect(s.inputs.filter((i) => i.role.outputContract === 'review').map((i) => i.role.id)).toEqual([
    'reviewer_role',
    'later_reviewer_role',
  ]);
});

it('refuses a judgement that cites a check outside the frozen evidence', async () => {
  const s = await setup({
    assess: async (input) => {
      const reply = assessment(input, 'met');
      reply.assessment.verificationIds = ['verification_from_another_run'];
      return reply;
    },
  });
  const id = await s.session();
  await started(s, id);
  const { goal } = await headOf(s, id);
  expect(await s.done(id)).toMatchObject({
    stopReason: 'judgement_unavailable',
    lastJudgement: {
      judgedBy: null,
      judgement: { verdict: 'undetermined', reasonCode: 'invalid_evidence' },
    },
  });
  expect(await s.records(id, goal.goalId, 'goal.continuation_reserved')).toEqual([]);
  expect(s.runs(id)).toHaveLength(1);
});

it('finishes a failed work round with no invented judge or additional request', async () => {
  const s = await setup({
    script: async () => ({ outcome: 'failed', error: 'fixture work failure' }),
  });
  const id = await s.session(),
    source = await started(s, id);
  await vi.waitFor(() =>
    expect(s.server.coordinator.getSnapshot(source).projection.status).toBe('failed'),
  );
  const { goal } = await headOf(s, id);
  expect(await s.done(id)).toMatchObject({
    stopReason: 'work_failed',
    lastJudgement: {
      judgedBy: null,
      judgement: { verdict: 'undetermined', reasonCode: 'work_failed' },
    },
  });
  expect(await s.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
    {
      roundNo: 1,
      runId: source,
      workRunIds: [source],
      judgeExecutionId: null,
      usage: { judge: { modelCallId: null, inputTokens: null, outputTokens: null } },
      stopReason: 'work_failed',
    },
  ]);
  expect(s.assess).not.toHaveBeenCalled();
  expect(s.runs(id)).toHaveLength(1);
  noPersonCalls(s, id);
});

it('keeps the judge deadline across restart and ignores a late met judgement after timeout', async () => {
  const hold = new Gate();
  const s = await setup({
    assess: async (input) => {
      await hold.wait();
      return assessment(input, 'met');
    },
  });
  try {
    const id = await s.session();
    await started(s, id);
    const { goal } = await headOf(s, id);
    await vi.waitFor(() => expect(s.assess).toHaveBeenCalledTimes(1));
    const [input, signal] = s.assess.mock.calls[0]!;
    expect(Date.parse(input.deadlineAt) - Date.parse(s.clock.nowIso())).toBe(60000);
    expect(await s.records(id, goal.goalId, 'goal.judgement_requested')).toMatchObject([
      {
        roundNo: 1,
        runId: input.runId,
        criteriaVersionId: input.criteriaVersionId,
        judgeExecutionId: input.judgeExecutionId,
        judgeAttemptNo: input.judgeAttemptNo,
        modelCallId: input.modelCallId,
        evidence: input.evidence,
        evidenceHash: input.evidenceHash,
        deadlineAt: input.deadlineAt,
      },
    ]);
    s.clock.advance(59000);
    const recovered = await restartFrom(s, {});
    recovered.clock.advance(999);
    expect((await recovered.read(id)).goal).toMatchObject({
      active: true,
      phase: 'judging',
      roundNo: 1,
    });
    recovered.clock.advance(1);
    expect(await recovered.done(id)).toMatchObject({
      stopReason: 'judgement_unavailable',
      lastJudgement: {
        judgedBy: null,
        judgement: { verdict: 'undetermined', reasonCode: 'judge_timeout' },
      },
    });
    expect(signal.aborted).toBe(true);
    hold.open();
    await s.clock.turn();
    expect(
      (await deliverJudgement(recovered, judgementCommand(input, 'delayed_judgement', 'met'))).error
        ?.code,
    ).toBe('TARGET_TERMINAL');
    expect(await recovered.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
      {
        roundNo: 1,
        stopReason: 'judgement_unavailable',
        usage: { judge: { modelCallId: input.modelCallId } },
      },
    ]);
    expect(recovered.assess).not.toHaveBeenCalled();
    expect(recovered.runs(id)).toHaveLength(1);
    noPersonCalls(recovered, id);
  } finally {
    hold.open();
  }
});

it.each(['stop_goal', 'clear_goal'] as const)(
  '%s fences the current goal before a late assessment and leaves the other session working',
  async (type) => {
    const holdJudge = new Gate(),
      holdOther = new Gate();
    let other = '';
    const s = await setup({
      script: async (input) => {
        if (input.sessionId === other) await holdOther.wait();
        return null;
      },
      assess: async (input) => {
        await holdJudge.wait();
        return assessment(input, 'unmet');
      },
    });
    try {
      other = await s.session();
      const side = await s.work(other, 'An unrelated task.', { commandId: 'start_other' });
      expect(side.status).toBe(201);
      const id = await s.session();
      await started(s, id);
      const { goal, goalRevision } = await headOf(s, id);
      await vi.waitFor(() => expect(s.assess).toHaveBeenCalledTimes(1));
      const stop = {
        type,
        commandId: 'person_ends_goal',
        goalId: goal.goalId,
        expectedGoalRevision: goalRevision,
      };
      const wrong = await s.commands(id, {
        ...stop,
        commandId: 'stale',
        expectedGoalRevision: goalRevision - 1,
      });
      expect(wrong.body.error?.code ?? wrong.body.receipt?.error?.code).toBe('REVISION_CONFLICT');
      const applied = await s.commands(id, stop);
      expect(applied.ok).toBe(true);
      const reason = type === 'stop_goal' ? 'stopped' : 'cleared';
      const state = await s.read(id);
      expect(state.goalRevision).toBeGreaterThan(goalRevision);
      if (type === 'clear_goal') expect(state.goal).toBeNull();
      else expect(state.goal).toMatchObject({ active: false, stopReason: reason });
      expect(s.assess.mock.calls[0]![1].aborted).toBe(true);
      holdJudge.open();
      await s.clock.turn();
      expect((await s.commands(id, stop)).body).toEqual(applied.body);
      expect(await s.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
        {
          roundNo: 1,
          stopReason: reason,
          judgedBy: null,
          judgement: { verdict: 'undetermined', reasonCode: reason },
        },
      ]);
      expect(await s.records(id, goal.goalId, 'goal.continuation_reserved')).toEqual([]);
      expect(s.runs(id)).toHaveLength(1);
      expect(s.server.coordinator.getSnapshot(side.body.runId).projection.status).toBe('running');
      if (type === 'stop_goal') {
        holdOther.open();
        await vi.waitFor(() =>
          expect(s.server.coordinator.getSnapshot(side.body.runId).projection.status).toBe(
            'succeeded',
          ),
        );
        const reopened = await restartFrom(s, {});
        expect((await reopened.read(id)).goal).toMatchObject({
          goalId: goal.goalId,
          active: false,
          stopReason: 'stopped',
        });
        expect(reopened.runs(id)).toHaveLength(1);
        expect(reopened.assess).not.toHaveBeenCalled();
      }
    } finally {
      holdJudge.open();
      holdOther.open();
    }
  },
);

it('consumes one reservation once and refuses a changed body, a foreign goal and a public judgement', async () => {
  const s = await setup({
    assess: async (input) => assessment(input, input.roundNo === 1 ? 'unmet' : 'met'),
  });
  const id = await s.session();
  await started(s, id);
  const { goal } = await headOf(s, id);
  await s.done(id);
  const reserved = await s.records(id, goal.goalId, 'goal.continuation_reserved');
  const [first, second] = s.assess.mock.calls.map(([input]) => input);
  expect(reserved).toMatchObject([
    {
      command: {
        type: 'continue_goal',
        commandId: expect.any(String),
        goalId: goal.goalId,
        expectedGoalRevision: first!.goalRevision,
        sourceRoundNo: 1,
        sourceRunId: first!.runId,
        judgeExecutionId: first!.judgeExecutionId,
        judgeAttemptNo: first!.judgeAttemptNo,
        criteriaVersionId: goal.criteriaVersionId,
        evidenceHash: first!.evidenceHash,
      },
    },
  ]);
  const command = reserved[0]!.command as Record<string, unknown>;
  const copies = await Promise.all([s.commands(id, command), s.commands(id, command)]);
  expect(copies[0]!.body).toMatchObject({
    runId: second!.runId,
    receipt: { commandId: command.commandId, status: 'applied' },
  });
  expect(copies[1]!.body).toEqual(copies[0]!.body);
  const refused = async (scope: string, body: unknown) => {
    const res = await s.commands(scope, body);
    return res.body.error?.code ?? res.body.receipt?.error?.code;
  };
  expect(await refused(id, { ...command, evidenceHash: '0'.repeat(64) })).toBe(
    'IDEMPOTENCY_CONFLICT',
  );
  expect(await refused(await s.session(), command)).toBe('TARGET_NOT_FOUND');
  expect(await refused(id, judgementCommand(first!, 'forged', 'met'))).toBe('CAPABILITY_DENIED');
  expect(s.runs(id)).toHaveLength(2);
  expect(s.assess).toHaveBeenCalledTimes(2);
});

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
  const { goal } = await headOf(s, id);
  expect(await s.done(id)).toMatchObject({ stopReason: 'met' });
  const refs = {
    verificationId: report!.verificationId,
    commandId: report!.commandId,
    configRevision: report!.configRevision,
    fingerprint: report!.fingerprint,
    tree,
    verdict: 'pass',
  };
  const judged = s.assess.mock.calls[0]![0];
  expect(judged.evidence.worktree).toEqual({
    workspaceRef: { kind: 'session_paddock', sessionId: id },
    copyGeneration: copy.body.worktree.copyGeneration,
    tree,
  });
  expect(judged.evidence.checks).toEqual([refs]);
  expect(await s.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
    { evidence: judged.evidence, judgement: { verificationIds: [report!.verificationId] } },
  ]);
});

async function restartFrom(source: Setup, options: Options) {
  const root = directory();
  const dest = join(root, 'workspace', '.corral');
  mkdirSync(dest, { recursive: true });
  await source.db.backup(join(dest, 'corral.db'));
  return setup({ ...options, root, namespace: 'recovered', clock: source.clock });
}

it('recovers work into the same goal round and rejects a late first-round result after the next starts', async () => {
  const releaseOld = new Gate(),
    releaseRecovery = new Gate(),
    releaseNext = new Gate();
  let checkpointId: string | undefined;
  const before = await setup({
    live: true,
    script: async (input, host) => {
      const permit = await host.prepareModelRequest();
      await host.modelRequestDispatched?.(permit.modelCallId);
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'Partial work',
        usage: { inputTokens: 2, outputTokens: 4 },
      });
      const context = {
        messages: [{ role: 'user', content: 'Keep the comparison.', timestamp: 1 }],
      };
      const point = await host.checkpointContext!({
        version: 1,
        piVersion: '1.3.0',
        runtime: input.harness ? 'pi-sdk' : 'pi-core',
        context,
        contextHash: hash(context),
      });
      checkpointId = point?.checkpointId;
      await releaseOld.wait();
      return { outcome: 'cancelled' };
    },
  });
  try {
    const saved = await before.send('POST', '/corrals', {
      definition: linearCorral(['writer'], 'checkpoint_goal'),
    });
    expect(saved.status).toBe(201);
    const team = { corralId: saved.body.record.corralId, flow: true };
    const id = await before.session({ corralId: team.corralId }),
      first = await started(before, id, { team });
    await vi.waitFor(() => expect(checkpointId).toEqual(expect.any(String)));
    const after = await restartFrom(before, {
      live: true,
      assess: async (i) => assessment(i, i.roundNo === 1 ? 'unmet' : 'met'),
      script: async (input) => {
        await (input.resumeContext ? releaseRecovery : releaseNext).wait();
        return null;
      },
    });
    const reloaded = await after.read(id);
    expect(
      reloaded.goal,
      'a restart with a recorded checkpoint must preserve the active first round',
    ).toMatchObject({ active: true, roundNo: 1, maxContinuations: 5 });
    const { goal } = reloaded;
    await vi.waitFor(() => expect(after.inputs[0]?.resumeContext).toBeDefined(), {
      timeout: 10000,
    });
    const resumed = after.inputs[0]!.runId;
    expect(after.server.coordinator.getRunSnapshot(resumed)?.resumedFrom).toMatchObject({
      runId: first,
      checkpointId,
    });
    expect((await after.work(id, brief, { team })).body.runId).toBe(first);
    releaseOld.open();
    releaseRecovery.open();
    const command = await vi.waitFor(
      async () => {
        const reservations = await after.records(id, goal.goalId, 'goal.continuation_reserved');
        expect(reservations).toHaveLength(1);
        expect((await after.read(id)).goal.roundNo).toBe(2);
        expect(after.inputs).toHaveLength(2);
        return reservations[0]!.command as Record<string, unknown>;
      },
      { timeout: 10000 },
    );
    const i = after.assess.mock.calls[0]![0];
    const firstFinish = (await after.events(id, goal.goalId)).find(
      (e) => e.type === 'goal.round_finished',
    )!;
    expect(firstFinish.payload).toMatchObject({
      roundNo: 1,
      workRunIds: [first, resumed],
      runId: resumed,
      usage: {
        work: { requests: 2, outputTokens: 4 + `Submitted result for ${resumed}`.length },
      },
    });
    const judgement = judgementCommand(i, firstFinish.commandId, 'unmet');
    expect(await deliverJudgement(after, judgement)).toMatchObject({
      commandId: firstFinish.commandId,
      status: 'applied',
    });
    expect(
      (await deliverJudgement(after, { ...judgement, commandId: 'late_after_resume' })).error?.code,
    ).toBe('REVISION_CONFLICT');
    const duplicates = await Promise.all([
      after.commands(id, command),
      after.commands(id, command),
    ]);
    expect(duplicates[0]!.body.runId).toBe(after.inputs[1]!.runId);
    expect(duplicates[1]!.body).toEqual(duplicates[0]!.body);
    releaseNext.open();
    expect(await after.done(id)).toMatchObject({ roundNo: 2, stopReason: 'met' });
    expect(await after.records(id, goal.goalId, 'goal.round_resumed')).toMatchObject([
      { fromRunId: first, runId: resumed, checkpointId, roundNo: 1 },
    ]);
    expect(
      (await after.records(id, goal.goalId, 'goal.round_started')).map((r) => r.roundNo),
    ).toEqual([1, 2]);
    expect(
      (await after.records(id, goal.goalId, 'goal.round_finished')).map((r) => r.roundNo),
    ).toEqual([1, 2]);
    expect(await after.records(id, goal.goalId, 'goal.continuation_reserved')).toHaveLength(1);
    expect(after.runs(id)).toHaveLength(3);
    expect(after.assess).toHaveBeenCalledTimes(2);
  } finally {
    releaseOld.open();
    releaseRecovery.open();
    releaseNext.open();
  }
});

it('clears during work, cancels its owned Run and preserves the closed history across restart', async () => {
  const work = new Gate();
  const s = await setup({
    script: async () => {
      await work.wait();
      return null;
    },
  });
  try {
    const id = await s.session(),
      runId = await started(s, id);
    const { goal, goalRevision } = await headOf(s, id);
    await vi.waitFor(() => expect(s.inputs).toHaveLength(1));
    const clear = {
      type: 'clear_goal',
      commandId: 'clear_at_work',
      goalId: goal.goalId,
      expectedGoalRevision: goalRevision,
    };
    const result = await s.commands(id, clear);
    expect(result.body).toMatchObject({ runId, receipt: { commandId: 'clear_at_work' } });
    expect((await s.read(id)).goal).toBeNull();
    work.open();
    await vi.waitFor(() =>
      expect(s.server.coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    );
    const reopened = await restartFrom(s, {});
    const state = await reopened.read(id);
    expect(state).toMatchObject({ goal: null, goalRevision: goalRevision + 1 });
    expect((await reopened.commands(id, clear)).body).toEqual(result.body);
    expect(await reopened.records(id, goal.goalId, 'goal.round_finished')).toMatchObject([
      { roundNo: 1, runId, workRunIds: [runId], stopReason: 'cleared', judgedBy: null },
    ]);
    expect(reopened.runs(id)).toHaveLength(1);
    expect(reopened.inputs).toEqual([]);
    expect(reopened.assess).not.toHaveBeenCalled();
  } finally {
    work.open();
  }
});
