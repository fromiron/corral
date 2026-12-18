import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentHost, AgentStartInput } from '@corral/contracts';
import { BUILTIN_PLAYBOOKS } from '@corral/contracts';
import { SPEC_HARD_CAPS, usageTotals } from '@corral/core';
import {
  FakeClock,
  Gate,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage, fauxToolCall } from '../src/testing.ts';

type Verdict = 'met' | 'unmet' | 'undetermined';
type Reply = (text: string, index: number) => Promise<string> | string;
const criteria = ['Finish the request.', 'Describe the result.'];
const wait = { timeout: 10000 };
const closes: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});
const assessment = (verdict: Verdict) => JSON.stringify({ verdict, summary: 'Round assessment' });
function gate() {
  const g = new Gate();
  closes.push(() => g.open());
  return g;
}
async function finalReply(input: AgentStartInput, host: AgentHost, text: string) {
  const permit = await host.prepareModelRequest(
    input.harness
      ? {
          purpose: 'turn',
          directiveIds: [],
          contextHash: 'c'.repeat(64),
          contextBytes: 10,
          sections: [],
        }
      : undefined,
  );
  await host.modelRequestDispatched?.(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text,
    usage: { inputTokens: 7, outputTokens: 3 },
  });
  return { outcome: 'succeeded' as const, finalTextModelCallId: permit.modelCallId };
}
async function setup(
  opts: {
    root?: string;
    clock?: FakeClock;
    namespace?: string;
    lateResponse?: boolean;
    reply?: Reply;
    review?: (
      packet: ReviewPacket,
      index: number,
    ) => Promise<ReturnType<typeof fauxAssistantMessage>> | ReturnType<typeof fauxAssistantMessage>;
    script?: ScriptedAgentOptions['script'];
  } = {},
) {
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'corral-goal-'));
  if (!opts.root) closes.push(() => rmSync(root, { recursive: true, force: true }));
  const clock = opts.clock ?? new FakeClock();
  const fake = fakeOpenAI({
    configDir: join(root, 'model'),
    codexLogin: {},
    finishHostResponseAfterAbort: !!opts.lateResponse,
  });
  const calls: { text: string; tools: string[]; model: string }[] = [];
  const inputs: AgentStartInput[] = [];
  fake.setResponses(
    Array.from({ length: 24 }, () => async (context, _options, _state, model) => {
      const text = JSON.stringify(context.messages);
      calls.push({
        text,
        model: model.id,
        tools: context.messages.flatMap((m) =>
          m.role === 'system' ? (m.toolsAdded ?? []).map((t) => t.name) : [],
        ),
      });
      if (opts.review && calls.at(-1)!.tools.includes('submit_review')) {
        const message = context.messages.find((m) => m.role === 'user');
        const content = message?.content;
        const user =
          typeof content === 'string' ? content : content?.find((p) => p.type === 'text')?.text;
        return opts.review(JSON.parse(user!), calls.length);
      }
      return fauxAssistantMessage(
        opts.reply ? await opts.reply(text, calls.length) : assessment('met'),
      );
    }),
  );
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: (_turn, input) => 'Submitted result for ' + input.runId,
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
  const token = 'conversation-goal-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    port: 0,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(opts.namespace),
    agents,
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES, agents: () => agents },
  });
  let closed = false;
  async function close() {
    if (!closed) {
      closed = true;
      await server.close();
    }
  }
  closes.push(close);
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
  async function send(method: string, path: string, body?: unknown) {
    const r = await fetch(server.url + '/api/v1' + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { ok: r.ok, status: r.status, body: r.status === 204 ? null : await r.json() };
  }
  async function session(fields = {}) {
    const r = await send('POST', '/sessions', {
      projectId: 'default',
      title: 'Goal test',
      ...fields,
    });
    expect(r.status).toBe(201);
    return r.body.session.sessionId as string;
  }
  const read = async (id: string) => (await send('GET', '/sessions/' + id)).body;
  const work = (id: string, commandId: string, brief: string, extra = {}) =>
    send('POST', '/runs', {
      schemaVersion: '0.1',
      commandId,
      sessionId: id,
      brief,
      choice: { modelProfile: 'model-a' },
      mode: 'live',
      ...extra,
    });
  const set = (id: string, amount?: number, fields = {}) =>
    work(id, 'set_goal', criteria.join('\n'), {
      goal: { criteria, expectedGoalRevision: 0, maxContinuations: amount },
      ...fields,
    });
  const phase = (id: string, wanted: string) =>
    vi.waitFor(async () => {
      const state = await read(id);
      expect(state.goal).toMatchObject({ phase: wanted });
      return state.goal;
    }, wait);
  const events = async (id: string, goalId: string) =>
    (await send('GET', `/sessions/${id}/goals/${goalId}`)).body.events as {
      type: string;
      payload: Record<string, any>;
    }[];
  const control = async (id: string, type: 'stop_goal' | 'clear_goal', commandId: string) => {
    const state = await read(id);
    return send('POST', `/sessions/${id}/goal/commands`, {
      type,
      commandId,
      expectedGoalRevision: state.goalRevision,
      goalId: state.goal.goalId,
    });
  };
  const runs = (id: string) => server.coordinator.listRuns().filter((r) => r.sessionId === id);
  return {
    root,
    clock,
    server,
    calls,
    inputs,
    send,
    session,
    read,
    work,
    set,
    phase,
    events,
    control,
    runs,
    close,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
async function admitted(s: Setup, id: string, limit?: number, fields = {}) {
  const r = await s.set(id, limit, fields);
  expect(r.body, 'the explicit goal field admits a work Run').toMatchObject({
    runId: expect.any(String),
    receipt: { status: 'applied' },
  });
  return r.body.runId as string;
}
function reason(r: { body: any }) {
  return r.body.error?.code ?? r.body.receipt?.error?.code;
}

it.each(['/goal', '/goal clear', '/goal example', '> /goal quoted', 'An ordinary request'])(
  'raw text %j and default criteria do not activate a goal',
  async (text) => {
    const s = await setup(),
      id = await s.session();
    const r = await s.work(id, 'ordinary', text);
    expect(r.status).toBe(201);
    await vi.waitFor(
      () =>
        expect(s.server.coordinator.getSnapshot(r.body.runId).projection.status).toBe('succeeded'),
      wait,
    );
    expect((await s.read(id)).goal ?? null).toBeNull();
    expect(s.calls).toHaveLength(0);
    expect(s.runs(id)).toHaveLength(1);
  },
);
it.each([0, 5, 20])(
  'admits allowance %i, returns the original start on retry and refuses a different goal',
  async (n) => {
    const hold = gate(),
      s = await setup({
        script: async () => {
          await hold.wait();
          return null;
        },
      }),
      id = await s.session();
    const run = await admitted(s, id, n);
    expect(await s.phase(id, 'working')).toMatchObject({
      currentRunId: run,
      criteria,
      maxContinuations: n,
      roundNo: 1,
    });
    expect((await s.set(id, n)).body.runId).toBe(run);
    expect(
      reason(
        await s.set(id, n, {
          goal: { criteria: ['Changed input'], expectedGoalRevision: 0, maxContinuations: n },
        }),
      ),
    ).toBe('IDEMPOTENCY_CONFLICT');
    expect(reason(await s.set(id, n, { commandId: 'another_goal' }))).toBe('RUN_ALREADY_ACTIVE');
    hold.open();
    await s.phase(id, 'stopped');
  },
);
it.each([-1, 21, 1.5])('refuses allowance %s without starting work', async (n) => {
  const s = await setup(),
    id = await s.session();
  expect(reason(await s.set(id, n))).toBe('SCHEMA_INVALID');
  expect(s.runs(id)).toHaveLength(0);
});
it.each([
  [undefined, 6],
  [0, 1],
] as const)(
  'bounds valid unmet results at allowance %s without calling a person',
  async (limit, total) => {
    const s = await setup({ reply: () => assessment('unmet') }),
      id = await s.session();
    await admitted(s, id, limit);
    const head = await s.phase(id, 'stopped');
    expect(head).toMatchObject({
      stopReason: 'continuation_limit',
      roundNo: total,
      maxContinuations: total - 1,
    });
    const finished = (await s.events(id, head.goalId)).filter(
      (e) => e.type === 'goal.round_finished',
    );
    expect(finished.map((e) => e.payload.roundNo)).toEqual(
      Array.from({ length: total }, (_, i) => i + 1),
    );
    expect(finished.at(-1)?.payload).toMatchObject({
      verdict: 'unmet',
      stopReason: 'continuation_limit',
    });
    expect(s.calls).toHaveLength(total);
    for (const run of s.runs(id))
      expect(
        Object.values(s.server.coordinator.getSnapshot(run.runId).projection.approvals),
      ).toHaveLength(0);
  },
);
it('uses the selected model in a fresh tool-less host call, records usage and stops on met', async () => {
  const s = await setup(),
    id = await s.session();
  const run = await admitted(s, id, 5, {
    choice: { modelProfile: 'model-b' },
    playbook: {
      kind: 'draft',
      content: { ...BUILTIN_PLAYBOOKS[0], instructions: 'private-worker-only-instruction' },
    },
  });
  const head = await s.phase(id, 'stopped');
  expect(head).toMatchObject({
    stopReason: 'met',
    latestResultRunId: run,
    currentRunId: null,
    lastJudgement: {
      roundNo: 1,
      runId: run,
      verdict: 'met',
      judgedBy: { modelProfile: 'model-b' },
    },
  });
  expect(s.calls).toMatchObject([{ model: 'gpt-test-b', tools: [] }]);
  expect(s.calls[0]?.text).toContain(criteria[0]);
  expect(s.calls[0]?.text).not.toContain('private-worker-only-instruction');
  const [finished] = (await s.events(id, head.goalId)).filter(
    (e) => e.type === 'goal.round_finished',
  );
  const payload = finished!.payload;
  expect(payload).toMatchObject({
    runId: run,
    verdict: 'met',
    usage: {
      work: usageTotals(s.server.coordinator.getSnapshot(run).projection),
      judge: {
        modelCallId: expect.any(String),
        inputTokens: expect.any(Number),
        outputTokens: expect.any(Number),
      },
    },
    stopReason: 'met',
  });
  const physical = (
    await s.send('GET', '/model-attempts?ownerId=' + payload.usage.judge.modelCallId)
  ).body.items;
  expect(physical).toMatchObject([
    {
      intent: {
        owner: { kind: 'goal_judge', sessionId: id, runId: run },
        purpose: 'goal_judgement',
      },
      usage: {
        inputTokens: payload.usage.judge.inputTokens,
        outputTokens: payload.usage.judge.outputTokens,
      },
    },
  ]);
});
it('supplies the submitted result and a bounded existing changed-file list to the judge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-summary-'));
  closes.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', [
    '-C',
    root,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.test',
    'commit',
    '--allow-empty',
    '-qm',
    'root',
  ]);
  let worktree = '';
  const s = await setup({
      script: async (input, host) => {
        for (let i = 0; i < 50; i++)
          writeFileSync(
            join(worktree, `change-${i.toString().padStart(2, '0')}.txt`),
            'private file body',
          );
        return finalReply(input, host, 'Submitted result for ' + input.runId);
      },
    }),
    id = await s.session();
  expect((await s.send('PUT', '/projects/default/workspace', { path: root })).ok).toBe(true);
  const copy = await s.send('POST', `/sessions/${id}/worktree`, {});
  expect(copy.ok).toBe(true);
  worktree = join(s.root, 'copies', copy.body.worktree.bindingId, id);
  const run = await admitted(s, id);
  const final = await s.phase(id, 'stopped');
  expect(final.stopReason).toBe('met');
  const prompt = s.calls[0]!.text;
  expect(prompt).toContain('Submitted result for ' + run);
  expect(prompt).toContain('change-00.txt');
  expect(prompt).not.toContain('change-49.txt');
  expect(prompt).not.toContain('private file body');
  expect(prompt).toContain('truncated');
});
it('keeps one request ahead of the queue and applies changed permission defaults only to new requests', async () => {
  const judge = gate();
  const s = await setup({
      reply: async (_t, n) => {
        if (n === 1) await judge.wait();
        return assessment(n === 1 ? 'unmet' : 'met');
      },
    }),
    id = await s.session();
  const prefs = `/sessions/${id}/permission-mode`;
  const settings = await s.send('GET', prefs);
  await s.send('POST', prefs, { expectedRevision: settings.body.revision, permissionMode: 'auto' });
  const first = await admitted(s, id);
  await s.phase(id, 'judging');
  const inFlight = await s.work(id, 'other', 'Already running');
  expect(reason(inFlight)).toBe('RUN_ALREADY_ACTIVE');
  const queue = async (text: string) =>
    s.send('POST', `/sessions/${id}/entries`, {
      intent: 'queue',
      state: 'queued',
      text,
      start: { mode: 'mock', choice: { modelProfile: 'model-a' } },
    });
  expect((await queue('Later A')).ok).toBe(true);
  expect((await queue('Later B')).ok).toBe(true);
  expect(
    (
      await s.send('PATCH', '/sessions/' + id, {
        expectedRevision: (await s.read(id)).revision,
        criteria: ['Only for future ordinary work'],
      })
    ).ok,
  ).toBe(true);
  const current = await s.send('GET', prefs);
  await s.send('POST', prefs, { expectedRevision: current.body.revision, permissionMode: 'ask' });
  judge.open();
  const end = await s.phase(id, 'stopped');
  expect(end).toMatchObject({ roundNo: 2, stopReason: 'met' });
  expect((await s.send('GET', `/sessions/${id}/attempt-groups`)).body).toMatchObject([
    {
      origin: 'goal_round',
      relation: 'sequence',
      members: [
        { index: 0, sessionId: id, runId: first, status: 'started' },
        { index: 1, sessionId: id, runId: end.latestResultRunId, status: 'started' },
      ],
    },
  ]);
  expect(s.server.coordinator.getRunSnapshot(end.latestResultRunId)).toMatchObject({
    permissionMode: 'auto',
    permissionModeSource: 'conversation',
    input: { criteria },
  });
  await vi.waitFor(() => expect(s.runs(id)).toHaveLength(4), wait);
  const order = s.inputs.map((i) => i.runId);
  expect(order.slice(0, 2)).toEqual([first, end.latestResultRunId]);
  const requestId = s.server.coordinator.getRunSnapshot(first)!.requestId;
  expect(s.server.coordinator.getWorkRequest(requestId)).toMatchObject({
    phase: 'completed',
    round: 2,
    runIds: [first, end.latestResultRunId],
  });
  expect(s.server.coordinator.getRunSnapshot(end.latestResultRunId)?.requestId).toBe(requestId);
  expect((await s.read(id)).entries.map((e: { text: string }) => e.text)).toEqual([
    'Later A',
    'Later B',
  ]);
  const briefs = s.inputs.map((i) => s.server.coordinator.getRunSnapshot(i.runId)?.input.brief);
  expect(briefs.slice(-2)).toEqual(['Later A', 'Later B']);
  expect(s.server.coordinator.getRunSnapshot(order.at(-1)!)).toMatchObject({
    permissionMode: 'ask',
    permissionModeSource: 'conversation',
  });
  expect(s.calls).toHaveLength(2);
});
it.each(['stop_goal', 'clear_goal'] as const)(
  '%s during judgement ignores a late answer and preserves round history',
  async (type) => {
    const hold = gate(),
      s = await setup({
        reply: async () => {
          await hold.wait();
          return assessment('unmet');
        },
      }),
      id = await s.session();
    const run = await admitted(s, id);
    const h = await s.phase(id, 'judging');
    const command = {
      goalId: h.goalId,
      type,
      commandId: 'close',
      expectedGoalRevision: (await s.read(id)).goalRevision,
    };
    const path = `/sessions/${id}/goal/commands`;
    const receipt = await s.send('POST', path, command);
    expect(receipt.ok).toBe(true);
    expect((await s.send('POST', path, command)).body).toEqual(receipt.body);
    hold.open();
    await s.clock.turn();
    const head = (await s.read(id)).goal;
    if (type === 'clear_goal') expect(head).toBeNull();
    else expect(head.stopReason).toBe('stopped');
    expect(
      (await s.events(id, h.goalId)).filter((e) => e.type === 'goal.round_finished'),
    ).toMatchObject([
      {
        payload: {
          runId: run,
          verdict: null,
          stopReason: type === 'clear_goal' ? 'cleared' : 'stopped',
        },
      },
    ]);
    expect(s.runs(id)).toHaveLength(1);
  },
);
it.each(['malformed', 'unavailable'])(
  'records judgement_unavailable when the judge is %s',
  async (problem) => {
    const s = await setup({
        reply: () => {
          if (problem === 'unavailable') throw new Error('judgement model unavailable');
          return 'no verdict';
        },
      }),
      id = await s.session();
    await admitted(s, id);
    const h = await s.phase(id, 'stopped');
    expect(h.stopReason).toBe('judgement_unavailable');
    expect(
      (await s.events(id, h.goalId)).filter((e) => e.type === 'goal.round_finished'),
    ).toMatchObject([{ payload: { verdict: null, stopReason: 'judgement_unavailable' } }]);
    expect(s.calls).toHaveLength(1);
  },
);
it('ends failed work with its cause and no judge call', async () => {
  const s = await setup({
      script: async () => ({ outcome: 'failed', error: 'fixture work failure' }),
    }),
    id = await s.session();
  const run = await admitted(s, id);
  const h = await s.phase(id, 'stopped');
  expect(h.stopReason).toBe('work_failed');
  expect(s.calls).toHaveLength(0);
  expect(
    (await s.events(id, h.goalId)).filter((e) => e.type === 'goal.round_finished'),
  ).toMatchObject([
    {
      payload: {
        runId: run,
        verdict: null,
        stopReason: 'work_failed',
        usage: { judge: { modelCallId: null } },
      },
    },
  ]);
});
it('counts slot wait towards a five-minute judge deadline', async () => {
  const finish = gate(),
    s = await setup({
      script: async (input, host) => {
        const answer = await finalReply(input, host, 'Completed work');
        await finish.wait();
        return answer;
      },
    }),
    id = await s.session();
  await admitted(s, id);
  await vi.waitFor(() => expect(finish.waiting).toBe(1), wait);
  const releases: (() => void)[] = [];
  try {
    for (let i = 0; i < SPEC_HARD_CAPS.maxModelConcurrency; i++)
      releases.push(
        await s.server.coordinator.acquireAuxiliaryModelSlot({
          aborted: false,
          onCancel: () => () => {},
        }),
      );
    finish.open();
    await s.phase(id, 'judging');
    s.clock.advance(299999);
    expect((await s.read(id)).goal.phase).toBe('judging');
    s.clock.advance(1);
    expect(await s.phase(id, 'stopped')).toMatchObject({ stopReason: 'judgement_unavailable' });
    expect(s.calls).toHaveLength(0);
  } finally {
    for (const release of releases) release();
  }
});
it('does not resend a goal judgement with an uncertain outcome after restart', async () => {
  const old = gate(),
    before = await setup({
      reply: async () => {
        await old.wait();
        return assessment('unmet');
      },
    }),
    id = await before.session();
  const run = await admitted(before, id);
  await vi.waitFor(() => expect(old.waiting).toBe(1), wait);
  await before.close();
  const after = await setup({ root: before.root, clock: before.clock, namespace: 'boot' });
  old.open();
  const head = await after.phase(id, 'stopped');
  expect(head).toMatchObject({
    roundNo: 1,
    latestResultRunId: run,
    stopReason: 'judgement_unavailable',
  });
  expect(after.calls).toHaveLength(0);
  expect(after.server.coordinator.getWorkRequest(after.runs(id)[0]!.requestId)?.phase).toBe(
    'unverified',
  );
  expect(after.runs(id)).toHaveLength(1);
  expect(
    (await after.events(id, head.goalId)).filter((e) => e.type === 'goal.round_finished'),
  ).toHaveLength(1);
});

it('stops the working Run through the goal command without judging its late result', async () => {
  const hold = gate(),
    s = await setup({
      script: async () => {
        await hold.wait();
        return null;
      },
    }),
    id = await s.session();
  const run = await admitted(s, id);
  await vi.waitFor(() => expect(hold.waiting).toBe(1), wait);
  expect((await s.control(id, 'stop_goal', 'x'.repeat(120))).ok).toBe(true);
  hold.open();
  await vi.waitFor(
    () => expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('cancelled'),
    wait,
  );
  const h = await s.phase(id, 'stopped');
  expect(h.stopReason).toBe('stopped');
  expect(
    (await s.events(id, h.goalId)).filter((e) => e.type === 'goal.round_finished'),
  ).toMatchObject([{ payload: { stopReason: 'stopped', runId: run, verdict: null } }]);
  expect(s.calls).toHaveLength(0);
});

it('continues a goal within its request with queue auto-start off, without creating a hidden entry', async () => {
  const s = await setup({ reply: (_text, index) => assessment(index === 1 ? 'unmet' : 'met') });
  const id = await s.session();
  const changed = await s.send('PATCH', '/sessions/' + id, {
    expectedRevision: (await s.read(id)).revision,
    autoStart: false,
  });
  expect(changed.ok).toBe(true);
  const first = await admitted(s, id);
  const goal = await s.phase(id, 'stopped');
  expect(goal).toMatchObject({ stopReason: 'met', roundNo: 2 });
  expect((await s.read(id)).entries).toEqual([]);
  expect((await s.control(id, 'clear_goal', 'clear_finished')).ok).toBe(true);
  expect((await s.read(id)).goal).toBeNull();
  expect(
    s.server.coordinator.getWorkRequest(s.server.coordinator.getRunSnapshot(first)!.requestId)
      ?.runIds,
  ).toEqual([first, goal.latestResultRunId]);
  expect((await s.work(id, 'ordinary_after', 'New ordinary request')).body.runId).toBeTruthy();
  expect(s.runs(id)).toHaveLength(3);
  expect(s.calls).toHaveLength(2);
});

it('stops on undetermined and never uses a remaining revision to retry the judge', async () => {
  const s = await setup({ reply: () => assessment('undetermined') });
  const id = await s.session();
  const first = await admitted(s, id, 3);
  expect(await s.phase(id, 'stopped')).toMatchObject({
    roundNo: 1,
    stopReason: 'judgement_unavailable',
  });
  expect(s.calls).toHaveLength(1);
  const requestId = s.server.coordinator.getRunSnapshot(first)!.requestId;
  expect(s.server.coordinator.getWorkRequest(requestId)).toMatchObject({
    phase: 'unverified',
    remainingContinuations: 3,
  });
});

it('shares one revision between a playbook and a goal, then waits for adoption of the second version', async () => {
  const s = await setup({ reply: (_text, n) => assessment(n === 1 ? 'unmet' : 'met') });
  const id = await s.session();
  const runId = await admitted(s, id, 4, {
    playbook: {
      kind: 'draft',
      content: { ...BUILTIN_PLAYBOOKS[0]!, maxContinuations: 1, userApproval: true },
    },
  });
  const goal = await s.phase(id, 'stopped');
  expect(goal).toMatchObject({ roundNo: 2, maxContinuations: 1, stopReason: 'met' });
  const requestId = s.server.coordinator.getRunSnapshot(runId)!.requestId;
  const work = s.server.coordinator.getWorkRequest(requestId)!;
  expect(work).toMatchObject({
    phase: 'awaiting_approval',
    remainingContinuations: 0,
    runIds: [runId, goal.latestResultRunId],
    target: { runId: goal.latestResultRunId },
  });
  expect(
    (
      await s.send('POST', '/work-requests/' + requestId + '/commands', {
        requestId,
        commandId: 'ok',
        runId: goal.latestResultRunId,
        action: 'adopt',
        revision: work.revision,
        attemptId: work.approval!.attemptId,
        target: work.target,
      })
    ).ok,
  ).toBe(true);
  expect(s.server.coordinator.getWorkRequest(requestId)!.phase).toBe('completed');
});

it('closes interrupted work with its recorded cause when startup has no recovery successor', async () => {
  const hold = gate(),
    before = await setup({
      script: async () => {
        await hold.wait();
        return { outcome: 'cancelled' };
      },
    }),
    id = await before.session();
  expect(
    (
      await before.send('PUT', '/settings/recovery', {
        autoResumeInterruptedRuns: false,
        expectedRevision: 0,
      })
    ).ok,
  ).toBe(true);
  const first = await admitted(before, id);
  await vi.waitFor(() => expect(hold.waiting).toBe(1), wait);
  await before.close();
  const after = await setup({ root: before.root, clock: before.clock, namespace: 'restart' });
  const h = await after.phase(id, 'stopped');
  expect(h).toMatchObject({ roundNo: 1, latestResultRunId: first, stopReason: 'work_failed' });
  const projection = after.server.coordinator.getSnapshot(first).projection;
  expect(projection.status).toBe('interrupted');
  expect((await after.send('GET', `/runs/${first}/recovery`)).body.recovery).toMatchObject({
    status: 'refused',
    reason: 'disabled',
    sourceRunId: first,
  });
  expect(
    (await after.events(id, h.goalId)).filter((e) => e.type === 'goal.round_finished'),
  ).toMatchObject([
    {
      payload: {
        cause: projection.statusReason ?? projection.status,
        stopReason: 'work_failed',
        verdict: null,
      },
    },
  ]);
  expect(after.runs(id)).toHaveLength(1);
  expect(after.calls).toHaveLength(0);
});

it.each([true, false])(
  'follows a recovered Run in the working goal round only after an observed dispatch (dispatched=%s)',
  async (dispatched) => {
    const source = gate(),
      successor = gate();
    const before = await setup({
      script: async (_input, host) => {
        if (dispatched) {
          const permit = await host.prepareModelRequest();
          await host.modelRequestDispatched!(permit.modelCallId);
        }
        await source.wait();
        return null;
      },
    });
    const id = await before.session();
    const first = await admitted(before, id);
    await vi.waitFor(() => expect(source.waiting).toBe(1), wait);
    const original = await before.read(id);
    await before.close();
    const after = await setup({
      root: before.root,
      clock: before.clock,
      namespace: 'reopen',
      script: async () => {
        await successor.wait();
        return null;
      },
    });
    try {
      if (!dispatched) {
        await vi.waitFor(async () => {
          expect((await after.send('GET', `/runs/${first}/recovery`)).body.recovery).toMatchObject({
            sourceRunId: first,
            status: 'refused',
            reason: 'unsupported_interruption',
          });
        }, wait);
        expect(successor.waiting).toBe(0);
        expect(after.runs(id)).toHaveLength(1);
        expect(after.calls).toHaveLength(0);
        return;
      }
      await vi.waitFor(() => expect(successor.waiting).toBe(1), wait);
      const recovery = (await after.send('GET', `/runs/${first}/recovery`)).body.recovery;
      expect(recovery).toMatchObject({ status: 'continued', sourceRunId: first });
      expect(await after.read(id)).toMatchObject({
        goalRevision: original.goalRevision + 1,
        goal: { ...original.goal, currentRunId: recovery.successorRunId },
      });
      successor.open();
      expect(await after.phase(id, 'stopped')).toMatchObject({
        latestResultRunId: recovery.successorRunId,
        stopReason: 'met',
        roundNo: 1,
      });
      expect(after.calls).toHaveLength(1);
      expect(after.runs(id)).toHaveLength(2);
    } finally {
      source.open();
      successor.open();
    }
  },
);

it('refuses a stale or foreign control without stopping active work', async () => {
  const hold = gate(),
    s = await setup({
      reply: async () => {
        await hold.wait();
        return assessment('met');
      },
    }),
    id = await s.session();
  const other = await s.session();
  const goalId = await admitted(s, id);
  await s.phase(id, 'judging');
  const command = { type: 'clear_goal', goalId, commandId: 'stale', expectedGoalRevision: 0 };
  expect(
    reason(
      await s.send('POST', '/sessions/' + id + '/goal/commands', {
        ...command,
        type: 'continue_goal',
        verdict: 'met',
      }),
    ),
  ).toBe('SCHEMA_INVALID');
  expect(reason(await s.send('POST', '/sessions/' + id + '/goal/commands', command))).toBe(
    'REVISION_CONFLICT',
  );
  expect(reason(await s.send('POST', '/sessions/' + other + '/goal/commands', command))).toBe(
    'TARGET_NOT_FOUND',
  );
  expect((await s.read(id)).goal.phase).toBe('judging');
  hold.open();
  expect((await s.phase(id, 'stopped')).stopReason).toBe('met');
});

interface ReviewPacket {
  attemptId: string;
  artifactVersionId: string;
  criteriaVersionId: string;
  criteria: string[];
  evidence: { id: string }[];
}
function submitReview(
  packet: ReviewPacket,
  verdict: 'pass' | 'revise' | 'inconclusive' = 'pass',
  overrides = {},
) {
  const refs = packet.evidence.map((item) => item.id);
  return fauxAssistantMessage(
    [
      fauxToolCall('submit_review', {
        attemptId: packet.attemptId,
        artifactVersionId: packet.artifactVersionId,
        criteriaVersionId: packet.criteriaVersionId,
        verdict,
        summary: verdict === 'revise' ? 'Include the missing example.' : 'Checked the answer.',
        evidenceRefs: refs,
        findings:
          verdict === 'revise'
            ? [{ criterion: 1, issue: 'Missing example', evidenceRefs: refs }]
            : [],
        ...overrides,
      }),
    ],
    { stopReason: 'toolUse' },
  );
}
const reviewChoice = {
  playbook: {
    kind: 'draft',
    content: {
      ...BUILTIN_PLAYBOOKS[0]!,
      independentReview: true,
      instructions: 'private drafting instruction',
      maxContinuations: 1,
    },
  },
  reviewer: { modelProfile: 'model-b' },
};

it('reviews a pinned version in a fresh context, revises once, and judges the goal only after a passing review', async () => {
  const s = await setup({
    review: (packet, n) => submitReview(packet, n === 1 ? 'revise' : 'pass'),
  });
  const id = await s.session();
  const run = await admitted(s, id, 3, reviewChoice);
  const goal = await s.phase(id, 'stopped');
  const requestId = s.server.coordinator.getRunSnapshot(run)!.requestId;
  expect(s.server.coordinator.getWorkRequest(requestId)).toMatchObject({
    phase: 'completed',
    round: 2,
    remainingContinuations: 0,
    runIds: [run, goal.latestResultRunId],
    reviews: [
      {
        target: { runId: run },
        sameModel: false,
        modelProfile: 'model-b',
        submission: { verdict: 'revise' },
      },
      { target: { runId: goal.latestResultRunId }, submission: { verdict: 'pass' } },
    ],
  });
  expect(s.calls.map((c) => [c.model, c.tools])).toEqual([
    ['gpt-test-b', ['submit_review']],
    ['gpt-test-b', ['submit_review']],
    ['gpt-test-a', []],
  ]);
  expect(s.calls[0]!.text).toContain(criteria[0]);
  expect(s.calls[0]!.text).not.toContain('private drafting instruction');
  expect(s.calls[1]!.text).not.toContain('Include the missing example');
  expect(s.inputs[1]!.inputs.some((i) => i.text.includes('Include the missing example'))).toBe(
    true,
  );
  const ledger = (await s.send('GET', '/model-attempts?runId=' + run)).body.items;
  expect(ledger).toContainEqual(
    expect.objectContaining({ intent: expect.objectContaining({ purpose: 'independent_review' }) }),
  );
  expect(goal).toMatchObject({ roundNo: 2, stopReason: 'met' });
});

it.each([
  'text',
  'wrong criterion',
  'wrong version',
  'wrong evidence',
  'write attempt',
  'inconclusive',
] as const)('never passes or retries an invalid review (%s)', async (kind) => {
  const s = await setup({
    review: (p) => {
      if (kind === 'text') return fauxAssistantMessage('pass');
      if (kind === 'write attempt')
        return fauxAssistantMessage([fauxToolCall('write_file', { path: 'bad', text: 'bad' })], {
          stopReason: 'toolUse',
        });
      if (kind === 'wrong criterion')
        return submitReview(p, 'revise', {
          findings: [{ criterion: 42, issue: 'bad', evidenceRefs: [p.evidence[0]!.id] }],
        });
      if (kind === 'wrong version') return submitReview(p, 'pass', { artifactVersionId: 'other' });
      if (kind === 'wrong evidence') return submitReview(p, 'pass', { evidenceRefs: ['fake'] });
      return submitReview(p, 'inconclusive');
    },
  });
  const id = await s.session();
  const first = await s.work(id, 'review', 'Write an answer.', reviewChoice);
  const read = () => s.server.coordinator.getWorkRequest(first.body.requestId)!;
  await vi.waitFor(() => expect(read()?.phase).toBe('unverified'));
  expect(read().round).toBe(1);
  expect(s.calls).toHaveLength(1);
  expect(read().reviews?.[0]?.status).toBe(kind === 'inconclusive' ? 'submitted' : 'invalid');
});

it.each([false, true])(
  'keeps the queue held until review cancellation settles (late provider response %s)',
  async (lateResponse) => {
    const waitReview = gate();
    const s = await setup({
      lateResponse,
      review: async (p) => {
        await waitReview.wait();
        return submitReview(p, 'revise');
      },
    });
    const id = await s.session();
    const first = await s.work(id, 'review', 'Write a draft.', reviewChoice);
    const requestId = first.body.requestId;
    const read = () => s.server.coordinator.getWorkRequest(requestId)!;
    await vi.waitFor(() => expect(waitReview.waiting).toBe(1));
    expect(read().phase).toBe('reviewing');
    const queued = await s.send('POST', '/sessions/' + id + '/entries', {
      intent: 'queue',
      state: 'queued',
      text: 'Later',
      start: { mode: 'mock', choice: { modelProfile: 'model-a' } },
    });
    expect(queued.ok).toBe(true);
    expect(reason(await s.work(id, 'manual', 'Later'))).toBe('RUN_ALREADY_ACTIVE');
    const stop = {
      requestId,
      commandId: 'stop',
      runId: first.body.runId,
      revision: read().revision,
      action: 'stop',
    };
    const result = await s.send('POST', '/work-requests/' + requestId + '/commands', stop);
    expect(result.body.status).toBe('accepted');
    const replay = await s.send('POST', '/work-requests/' + requestId + '/commands', stop);
    expect(replay.body).toEqual(result.body);
    expect(read().phase).toBe('stopping');
    expect(s.runs(id)).toHaveLength(1);
    expect(reason(await s.work(id, 'during_cancel', 'Do not jump the queue.'))).toBe(
      'RUN_ALREADY_ACTIVE',
    );
    waitReview.open();
    await vi.waitFor(() => expect(read().phase).toBe('cancelled'));
    expect(read().reviews?.[0]?.status).toBe('cancelled');
    if (lateResponse) expect(read().reviews?.[0]?.submission?.verdict).toBe('revise');
    else expect(read().reviews?.[0]?.submission).toBeUndefined();
    await vi.waitFor(() => expect(s.runs(id)).toHaveLength(2));
    expect(s.inputs.map((i) => i.round)).toEqual([1, 1]);
    expect(read().remainingContinuations).toBe(1);
  },
);
