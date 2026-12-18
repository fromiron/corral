import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import type { AgentHost, AgentStartInput } from '@corral/contracts';
import { BUILTIN_PLAYBOOKS } from '@corral/contracts';
import { executeOnce, InProcessTransport, SPEC_HARD_CAPS, usageTotals } from '@corral/core';
import {
  FakeClock,
  Gate,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { RunEndEvidence } from '../src/files/run-end-evidence.ts';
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
  async function send(method: string, path: string, body?: unknown, signal?: AbortSignal) {
    const r = await fetch(server.url + '/api/v1' + path, {
      method,
      headers,
      ...(signal ? { signal } : {}),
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
    transport: () =>
      new HttpSseTransport({
        baseUrl: server.url,
        fetch: ((url, init) =>
          fetch(url, {
            ...init,
            headers: { ...headers, ...Object.fromEntries(new Headers(init?.headers)) },
          })) as typeof fetch,
      }),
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
  const work = s.server.coordinator.getWorkRequest(
    s.server.coordinator.getRunSnapshot(run)!.requestId,
  );
  expect(work?.judgements).toEqual([{ runId: run, verdict: 'met', ...payload.usage.judge }]);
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

function gitFixture(files: Record<string, string>) {
  const source = mkdtempSync(join(tmpdir(), 'review-input-'));
  closes.push(() => rmSync(source, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', source]);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(source, name), text);
  execFileSync('git', ['-C', source, 'add', '.']);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'init',
  ]);
  return source;
}

it('shares only the requested lines and files actually read by the writer, frozen across reviews', async () => {
  const files = {
    'shown.txt': 'Visible evidence',
    'unused.txt': 'not read',
    'limited.txt': 'skip header\nrequested line\nprivate remainder',
    'hidden.txt': 'not requested',
    'partial.txt': 'partial bytes',
  };
  const source = gitFixture(files);
  const packets: ReviewPacket[] = [];
  const reads: boolean[] = [];
  const s = await setup({
    script: async (input, host) => {
      for (const path of Object.keys(files).filter((name) => name !== 'unused.txt')) {
        const result = await host.invokeTool({
          name: 'read_file',
          args: { path, ...(path === 'partial.txt' ? { limit: 3 } : {}) },
        });
        reads.push(result.ok);
      }
      return finalReply(input, host, 'The requested line was checked.');
    },
    review: (packet) => {
      packets.push(packet);
      return packets.length === 1
        ? submitReview(packet, 'pass', {
            findings: [
              { criterion: 1, issue: 'Optional example', evidenceRefs: [packet.evidence[0]!.id] },
            ],
          })
        : submitReview(packet, 'revise');
    },
  });
  const id = await s.session();
  expect((await s.send('PUT', '/projects/default/workspace', { path: source })).ok).toBe(true);
  const copy = await s.send('POST', '/sessions/' + id + '/worktree', {});
  expect(copy.ok).toBe(true);
  const dir = join(s.root, 'copies', copy.body.worktree.bindingId, id);
  const refs = ['shown.txt', 'unused.txt', 'partial.txt', 'limited.txt'].map((path) => ({
    kind: 'file',
    path,
    ...(path === 'limited.txt' ? { lines: { start: 2, end: 2 } } : {}),
  }));
  const start = await s.work(id, 'read_for_review', 'Check the supplied files.', {
    ...reviewChoice,
    permissionMode: 'auto',
    references: refs,
  });
  expect(start.status).toBe(201);
  const requestId = start.body.requestId;
  await vi.waitFor(
    () => expect(s.server.coordinator.getWorkRequest(requestId)?.phase).toBe('completed'),
    wait,
  );
  expect(reads).toEqual([true, true, true, true]);
  const check = (packet: ReviewPacket) => {
    expect(packet.evidence).toContainEqual(
      expect.objectContaining({
        kind: 'file',
        data: expect.objectContaining({ path: 'shown.txt', text: 'Visible evidence' }),
      }),
    );
    expect(packet.evidence).toContainEqual(
      expect.objectContaining({
        kind: 'file',
        data: { path: 'limited.txt', lines: { start: 2, end: 2 }, text: 'requested line' },
      }),
    );
    expect(packet.evidence).toHaveLength(3);
    for (const secret of [
      'private remainder',
      'skip header',
      'not requested',
      'not read',
      'later replacement',
      'private drafting instruction',
    ])
      expect(JSON.stringify(packet)).not.toContain(secret);
  };
  check(packets[0]!);
  expect(packets[0]!.evidence.map((item) => item.id)).toEqual(['e1', 'e2', 'e3']);
  for (const key of ['attemptId', 'artifactVersionId', 'criteriaVersionId'])
    expect(packets[0]).not.toHaveProperty(key);
  writeFileSync(join(dir, 'shown.txt'), 'later replacement');
  const path = '/work-requests/' + requestId + '/reviews';
  const {
    body: { work, criteriaVersionId },
  } = await s.send('GET', path);
  const next = await s.send('POST', path, {
    operationId: 'more',
    profileId: 'model-a',
    revision: work.revision,
    target: work.target,
    criteriaVersionId,
  });
  expect(next.body.status).toBe('submitted');
  check(packets[1]!);
  const submitted = work.reviews[0];
  expect(submitted.submission).toMatchObject({
    attemptId: submitted.attemptId,
    criteriaVersionId,
    artifactVersionId: work.target.artifactVersionId,
    verdict: 'pass',
    findings: [{ evidenceRefs: [work.target.artifactVersionId] }],
  });
  const brief = await s.send('GET', '/sessions/' + id + '/proof-brief');
  expect(brief.body.criteriaMatrix).toMatchObject({ latestVerdict: 'pass' });
  expect(brief.body.criteriaMatrix.rows[0].reviewFindings).toMatchObject([
    {
      attemptId: submitted.attemptId,
      artifactVersionId: work.target.artifactVersionId,
      text: 'Optional example',
      severity: 'advisory',
    },
  ]);
});

it('reviews a fixed result once per operation without reopening or changing the work', async () => {
  const s = await setup({
    review: (p, n) => submitReview(p, 'revise', n === 2 ? { evidenceRefs: ['unknown'] } : {}),
  });
  const id = await s.session();
  const started = await s.work(id, 'just_write', 'Add an example.');
  const requestId = started.body.requestId;
  const read = () => s.server.coordinator.getWorkRequest(requestId)!;
  await vi.waitFor(() => expect(read().phase).toBe('completed'));
  const original = read();
  const path = '/work-requests/' + requestId + '/reviews';
  const context = await s.send('GET', path);
  expect(context.status).toBe(200);
  expect(context.body).toMatchObject({
    work: original,
    reviews: [],
    criteriaVersionId: expect.any(String),
  });
  const input = {
    operationId: 'review_once',
    profileId: 'model-b',
    revision: original.revision,
    target: original.target,
    criteriaVersionId: context.body.criteriaVersionId,
  };
  const post = (fields = {}) => s.send('POST', path, { ...input, ...fields });
  expect((await post({ revision: input.revision - 1 })).status).toBe(409);
  expect(
    (await post({ target: { ...original.target, artifactVersionId: 'other_result' } })).status,
  ).toBe(409);
  expect((await post({ criteriaVersionId: 'other_criteria' })).status).toBe(409);
  expect((await post({ operationId: 'missing_profile', profileId: 'missing' })).status).toBe(403);
  expect(s.calls).toEqual([]);
  const [result, replay] = await Promise.all([post(), post()]);
  expect(result.body).toMatchObject({
    target: original.target,
    modelProfile: 'model-b',
    sameModel: false,
    status: 'submitted',
    submission: { verdict: 'revise' },
  });
  expect(replay).toEqual(result);
  expect(await post()).toEqual(result);
  expect((await post({ profileId: 'model-a' })).status).toBe(409);
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0]).toMatchObject({ tools: ['submit_review'], model: 'gpt-test-b' });
  const invalid = await post({ operationId: 'different_review', profileId: 'model-a' });
  expect(invalid.body).toMatchObject({
    status: 'invalid',
    reason: 'invalid_review',
    sameModel: true,
  });
  expect(invalid.body.submission).toBeUndefined();
  expect((await s.send('GET', path)).body.reviews).toEqual([result.body, invalid.body]);
  expect(s.calls).toHaveLength(2);
  expect(s.runs(id)).toHaveLength(1);
  expect(read()).toEqual(original);
});

it.each(['suggest', 'review'] as const)(
  'recovers a disconnected %s with the original operation and keeps a late stop from changing it',
  async (kind) => {
    const blocked = gate();
    const s = await setup({
      reply: async () => {
        await blocked.wait();
        return 'Checked instructions.';
      },
      review: async (p) => {
        await blocked.wait();
        return submitReview(p, 'pass');
      },
    });
    const id = await s.session();
    const {
      body: { requestId },
    } = await s.work(id, 'finish_before', 'Resolve.');
    const read = () => s.server.coordinator.getWorkRequest(requestId)!;
    await vi.waitFor(() => expect(read().phase).toBe('completed'));
    const path =
      kind === 'review' ? '/work-requests/' + requestId + '/reviews' : '/playbooks/suggest';
    const input = {
      operationId: 'dropped_' + kind,
      profileId: 'model-a',
      ...(kind === 'review'
        ? {
            target: read().target,
            revision: read().revision,
            criteriaVersionId: (await s.send('GET', path)).body.criteriaVersionId,
          }
        : { instructions: 'Check.', feedback: 'Be clear.' }),
    };
    const disconnect = new AbortController();
    const lost = s.send('POST', path, input, disconnect.signal);
    await vi.waitFor(() => expect(blocked.waiting).toBe(1));
    disconnect.abort();
    await expect(lost).rejects.toMatchObject({ name: 'AbortError' });
    const conflict = await s.send('POST', path + '/cancel', { ...input, profileId: 'model-b' });
    blocked.open();
    const response = await s.send('POST', path, input);
    expect(response.body).toMatchObject(
      kind === 'review'
        ? { status: 'submitted', submission: { verdict: 'pass' } }
        : { instructions: 'Checked instructions.' },
    );
    expect(conflict.status).toBe(409);
    expect((await s.send('POST', path + '/cancel', input)).body).toEqual({ status: 'settled' });
    expect(await s.send('POST', path, input)).toEqual(response);
    expect(s.calls).toHaveLength(1);
  },
);

it('records a stop before a delayed suggestion starts and never reuses its id for different content', async () => {
  const s = await setup();
  const path = '/playbooks/suggest';
  const input = {
    operationId: 'early',
    profileId: 'model-a',
    instructions: 'Check.',
    feedback: 'Be clear.',
  };
  const cancel = () => s.send('POST', path + '/cancel', input);
  expect((await cancel()).body).toEqual({ status: 'settled' });
  expect(reason(await s.send('POST', path, input))).toBe('TARGET_TERMINAL');
  expect((await cancel()).body).toEqual({ status: 'settled' });
  expect(reason(await s.send('POST', path, { ...input, feedback: 'Another suggestion.' }))).toBe(
    'REVISION_CONFLICT',
  );
  expect(s.calls).toEqual([]);
});

it('keeps a late one-time verdict cancelled and never launches a revision', async () => {
  const waitReview = gate();
  const s = await setup({
    lateResponse: true,
    review: async (p) => {
      await waitReview.wait();
      return submitReview(p, 'revise');
    },
  });
  const id = await s.session();
  const {
    body: { requestId },
  } = await s.work(id, 'just_write', 'Give an example.');
  const read = () => s.server.coordinator.getWorkRequest(requestId)!;
  await vi.waitFor(() => expect(read().phase).toBe('completed'));
  const original = read();
  const path = '/work-requests/' + requestId + '/reviews';
  const context = await s.send('GET', path);
  expect(context.status).toBe(200);
  const input = {
    operationId: 'stop_review',
    profileId: 'model-a',
    revision: original.revision,
    target: original.target!,
    criteriaVersionId: context.body.criteriaVersionId,
  };
  const controller = new AbortController();
  const pending = s.transport().reviewOnce(requestId, input, controller.signal);
  await vi.waitFor(() => expect(waitReview.waiting).toBe(1));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await s.send('GET', path);
  waitReview.open();
  const receipt = await s.send('POST', path, input);
  expect(receipt.body).toMatchObject({ status: 'cancelled' });
  expect((await s.send('GET', path)).body.reviews).toEqual([receipt.body]);
  expect(s.calls).toHaveLength(1);
  expect(read()).toEqual(original);
  expect(s.runs(id)).toHaveLength(1);
});

it.each(['pass', 'revise'] as const)(
  'headless execution follows every revision and reports the final %s verdict',
  async (last) => {
    const s = await setup({ review: (p, n) => submitReview(p, n === 1 ? 'revise' : last) });
    const sessionId = await s.session();
    const coordinator = s.server.coordinator;
    const result = await executeOnce(
      new InProcessTransport(coordinator),
      { brief: 'Write an answer.', choice: { modelProfile: 'model-a' } },
      'live',
      {
        signal: new AbortController().signal,
        waitForChange: () => new Promise((resolve) => setTimeout(resolve, 10)),
        start: async (input) =>
          (await s.work(sessionId, input.commandId, input.brief, reviewChoice)).body,
      },
    );
    const work = coordinator.getWorkRequest(result.requestId!)!;
    expect(result).toMatchObject({
      runId: work.currentRunId,
      status: last === 'pass' ? 'succeeded' : 'needs_revision',
      repairRounds: 1,
      executions: 2,
      needsUser: false,
      metricsComplete: true,
    });
    expect(work.reviews).toHaveLength(2);
    const runs = work.runIds.map((runId) => usageTotals(coordinator.getSnapshot(runId).projection));
    expect(result.modelCalls).toBe(runs.reduce((n, r) => n + r.requests, 0) + 2);
    expect(result.outputTokens).toBe(
      runs.reduce((n, r) => n + r.outputTokens, 0) +
        work.reviews!.reduce((n, r) => n + (r.outputTokens ?? 0), 0),
    );
    expect(result.output).toContain(work.currentRunId);
  },
);

it('headless execution stops the whole request when interrupted during independent review', async () => {
  const controller = new AbortController();
  const pending = gate();
  const s = await setup({
    review: async (p) => {
      controller.abort();
      await pending.wait();
      return submitReview(p, 'revise');
    },
  });
  const sessionId = await s.session();
  const coordinator = s.server.coordinator;
  const running = executeOnce(
    new InProcessTransport(coordinator),
    { brief: 'Write an answer.', choice: { modelProfile: 'model-a' } },
    'live',
    {
      signal: controller.signal,
      waitForChange: () => new Promise((resolve) => setTimeout(resolve, 10)),
      start: async (input) =>
        (await s.work(sessionId, input.commandId, input.brief, reviewChoice)).body,
    },
  );
  await vi.waitFor(() => expect(pending.waiting).toBe(1));
  const requestId = coordinator.getRunSnapshot(s.inputs[0]!.runId)!.requestId;
  await vi.waitFor(() => expect(coordinator.getWorkRequest(requestId)?.phase).toBe('stopping'));
  pending.open();
  const result = await running;
  expect(result.status).toBe('cancelled');
  expect(coordinator.getWorkRequest(result.requestId!)).toMatchObject({
    round: 1,
    phase: 'cancelled',
  });
});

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
  const bundle = async (runId: string) =>
    (await s.send('GET', `/sessions/${id}/runs/${runId}/result-bundle`)).body.criteria;
  const original = await bundle(run);
  const final = await bundle(goal.latestResultRunId!);
  expect(original?.latestVerdict).toBe('revise');
  expect(original.review).toMatchObject({
    verdict: 'revise',
    findings: [{ criterion: 1, issue: 'Missing example' }],
  });
  expect(original.rows[0].reviewFindings).toMatchObject([
    { runId: run, round: 1, text: 'Missing example', severity: 'required' },
  ]);
  expect(final.latestVerdict).toBe('pass');
  expect(final.earlierReviews).toBe(1);
  expect(final.review).toMatchObject({ verdict: 'pass', findings: [] });
  expect(final.reviewPending).toBeUndefined();
  expect(final.rows[0].reviewFindings).toEqual([]);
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
    const pending = (await s.send('GET', `/sessions/${id}/runs/${first.body.runId}/result-bundle`))
      .body.criteria;
    expect(pending).toMatchObject({ reviewPending: true, latestVerdict: null });
    expect(pending.review).toBeUndefined();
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

it.each(['revising', 'awaiting_approval'])(
  'holds the queue through target validation when stopping during %s',
  async (phase) => {
    const s = await setup({ review: (p) => submitReview(p, 'revise') });
    const id = await s.session();
    const blocked = gate();
    const c = s.server.coordinator;
    const original = RunEndEvidence.prototype.readRunEndEvidence;
    const read = vi
      .spyOn(RunEndEvidence.prototype, 'readRunEndEvidence')
      .mockImplementation(async function (this: RunEndEvidence, ...args) {
        const first = s.runs(id)[0];
        if (first && c.getWorkRequest(first.requestId)?.phase === phase) await blocked.wait();
        return original.apply(this, args);
      });
    closes.push(() => {
      read.mockRestore();
      blocked.open();
    });
    const start = await s.work(
      id,
      'hold_guard',
      'Check the answer.',
      phase === 'revising' ? reviewChoice : approvalChoice,
    );
    const { requestId, runId } = start.body;
    const work = () => c.getWorkRequest(requestId)!;
    if (phase === 'awaiting_approval')
      await vi.waitFor(() => expect(work().phase).toBe(phase), wait);
    const adoption =
      phase === 'awaiting_approval'
        ? c.controlWork({
            requestId,
            runId,
            revision: work().revision,
            commandId: 'adopt',
            action: 'adopt',
            attemptId: work().approval!.attemptId,
            target: work().target!,
          })
        : null;
    await vi.waitFor(() => expect(blocked.waiting).toBeGreaterThan(0), wait);
    expect(
      (
        await s.send('POST', '/sessions/' + id + '/entries', {
          intent: 'queue',
          state: 'queued',
          text: 'Next.',
          start: { mode: 'mock', choice: { modelProfile: 'model-a' } },
        })
      ).ok,
    ).toBe(true);
    const response = await c.controlWork({
      requestId,
      runId,
      revision: work().revision,
      commandId: 'stop_target_guard',
      action: 'stop',
    });
    expect(work().phase).toBe('stopping');
    expect(response.status).toBe('accepted');
    expect(s.runs(id)).toHaveLength(1);
    expect((await s.read(id)).entries.at(-1)).toMatchObject({ state: 'queued' });
    blocked.open();
    if (adoption) expect((await adoption).error?.code).toBe('REVISION_CONFLICT');
    await vi.waitFor(() => expect(work().phase).toBe('cancelled'), wait);
    expect(work().approval?.decision).toBeUndefined();
    await vi.waitFor(() => expect(s.runs(id)).toHaveLength(2), wait);
    await vi.waitFor(() => expect(s.inputs.map((i) => i.round)).toEqual([1, 1]), wait);
    expect((await s.read(id)).entries.at(-1)).toMatchObject({ state: 'started' });
  },
);

const approvalChoice = {
  playbook: { kind: 'draft', content: { ...BUILTIN_PLAYBOOKS[0]!, userApproval: true } },
};
it.each(['review_only', 'work'])(
  'post-run approval of %s work holds the opposite manual task scope',
  async (taskScope) => {
    const s = await setup();
    const id = await s.session();
    const start = await s.work(id, 'before', 'Check the answer.', { ...approvalChoice, taskScope });
    expect(start.status).toBe(201);
    const c = s.server.coordinator;
    await vi.waitFor(
      () => expect(c.getWorkRequest(start.body.requestId)?.phase).toBe('awaiting_approval'),
      wait,
    );
    const another = await s.work(id, 'during_approval', 'Later.', {
      taskScope: taskScope === 'work' ? 'review_only' : 'work',
    });
    expect(reason(another)).toBe('RUN_ALREADY_ACTIVE');
    expect(s.runs(id)).toHaveLength(1);
  },
);

it.each(['reviewing', 'awaiting_approval', 'revised'])(
  'the start cancellation route follows the original request through %s',
  async (phase) => {
    const blocked = gate();
    const s = await setup({
      review: async (p, n) => {
        if (phase === 'reviewing') await blocked.wait();
        return submitReview(p, n === 1 ? 'revise' : 'pass');
      },
    });
    const id = await s.session();
    const start = await s.work(
      id,
      'follow_cancel',
      'Check the answer.',
      phase === 'awaiting_approval'
        ? approvalChoice
        : {
            ...reviewChoice,
            playbook: {
              kind: 'draft',
              content: { ...reviewChoice.playbook.content, userApproval: true },
            },
          },
    );
    const c = s.server.coordinator;
    const work = () => c.getWorkRequest(start.body.requestId)!;
    await vi.waitFor(
      () =>
        expect(work()).toMatchObject({
          phase: phase === 'reviewing' ? 'reviewing' : 'awaiting_approval',
          round: phase === 'revised' ? 2 : 1,
        }),
      wait,
    );
    const cancel = () =>
      s.send('POST', '/runs/follow_cancel/cancel', {
        sessionId: id,
        cancelCommandId: 'stop_current',
      });
    try {
      const first = await cancel();
      expect(first.body.start.runId).toBe(start.body.runId);
      expect(first.body.cancellation).toMatchObject({
        commandId: 'stop_current',
        runId: work().currentRunId,
      });
      blocked.open();
      await vi.waitFor(() => expect(work().phase).toBe('cancelled'), wait);
      expect((await cancel()).body).toEqual(first.body);
      expect(work().approval?.decision).toBeUndefined();
    } finally {
      blocked.open();
    }
  },
);

it('restarts the original input from a revision and preserves the playbook and reviewer in the new entry', async () => {
  const s = await setup({ review: (p, n) => submitReview(p, n === 1 ? 'revise' : 'pass') });
  const id = await s.session();
  const launch = await s.work(id, 'begin_review', 'Describe the example.', reviewChoice);
  const first = launch.body.runId;
  const { coordinator } = s.server;
  const initial = coordinator.getRunSnapshot(first)!;
  await vi.waitFor(
    () =>
      expect(coordinator.getWorkRequest(initial.requestId)).toMatchObject({
        phase: 'completed',
        round: 2,
      }),
    wait,
  );
  const revision = coordinator.getWorkRequest(initial.requestId)!.currentRunId;
  const point = { sourceRunId: revision, requestStart: true, contextOnly: true };
  const preview = await s.send('POST', '/runs/branch/preview', point);
  expect(preview.body).toMatchObject({ sourceRunId: first });
  const command = { ...point, commandId: 'branch_original', expectedHash: preview.body.hash };
  const { body } = await s.send('POST', '/runs/branch', command);
  expect(body).toMatchObject({ runId: expect.any(String), sessionId: expect.any(String) });
  const result = coordinator.getRunSnapshot(body.runId)!;
  expect(result).toMatchObject({
    round: 1,
    input: initial.input,
    playbook: initial.playbook,
    branchedFrom: { runId: first },
  });
  expect(result.requestId).not.toBe(initial.requestId);
  expect((await s.read(body.sessionId)).entries).toMatchObject([
    { text: 'Describe the example.', start: reviewChoice },
  ]);
  expect((await s.send('POST', '/runs/branch', command)).body.runId).toBe(body.runId);
  expect((await s.read(body.sessionId)).entries).toHaveLength(1);
  await vi.waitFor(
    () => expect(coordinator.getWorkRequest(result.requestId)?.phase).toBe('completed'),
    wait,
  );
});

it('keeps revisions under each comparison candidate and replays only the original starts', async () => {
  const s = await setup({ review: (p, n) => submitReview(p, n === 1 ? 'revise' : 'pass') });
  const parent = await s.session();
  const launch = () =>
    s.send('POST', `/sessions/${parent}/compare-launch`, {
      commandId: 'compare_with_review',
      prompt: 'Give an example.',
      mode: 'live',
      choices: ['model-a', 'model-b'].map((modelProfile) => ({ modelProfile })),
      ...reviewChoice,
    });
  const first = await launch();
  expect(first.body).toMatchObject({
    sides: [{ runId: expect.any(String) }, { runId: expect.any(String) }],
  });
  const { coordinator } = s.server;
  const sides = first.body.sides as { sessionId: string; runId: string }[];
  const get = (id: string) =>
    coordinator.getWorkRequest(coordinator.getRunSnapshot(id)!.requestId)!;
  await vi.waitFor(
    () => expect(sides.map((x) => get(x.runId).phase)).toEqual(['completed', 'completed']),
    wait,
  );
  expect(sides.map((x) => get(x.runId).round).sort()).toEqual([1, 2]);
  expect((await launch()).body).toEqual(first.body);
  expect(coordinator.listRuns()).toHaveLength(3);
  const groups = (await s.send('GET', `/sessions/${parent}/attempt-groups`)).body;
  expect(groups).toMatchObject([
    {
      origin: 'multi_model',
      members: sides.map((x) => ({
        requestId: get(x.runId).requestId,
        runId: x.runId,
        roundIds: get(x.runId).runIds,
        phase: 'completed',
      })),
    },
  ]);
  for (const { sessionId, runId } of sides) {
    expect((await s.read(sessionId)).entries).toMatchObject([{ runId, start: reviewChoice }]);
    const related = (await s.send('GET', `/sessions/${sessionId}/attempt-groups`)).body;
    if (get(runId).round === 2)
      expect(related).toContainEqual(
        expect.objectContaining({
          origin: 'request_round',
          relation: 'sequence',
          members: get(runId).runIds.map((id) => expect.objectContaining({ runId: id })),
        }),
      );
  }
});

it('asks for each investigation read without granting sibling or write access', async () => {
  const source = gitFixture({ 'left.txt': 'Left sample', 'right.txt': 'Right sample' });
  const attempts = new Map<string, boolean[]>();
  const reads = new Map<string, unknown>();
  const s = await setup({
    script: async (input, host) => {
      if (input.purpose === 'inspect') {
        const id = input.executionId;
        const path = attempts.size ? 'right.txt' : 'left.txt';
        const blocked: boolean[] = [];
        attempts.set(id, blocked);
        blocked.push(
          (await host.invokeTool({ name: 'write_file', args: { path, content: 'Overwritten' } }))
            .ok,
        );
        blocked.push(
          (
            await host.invokeTool({
              name: 'spawn_subagents',
              args: { tasks: [{ brief: 'Delegate again.' }] },
            })
          ).ok,
        );
        const read = await host.invokeTool({ name: 'read_file', args: { path } });
        reads.set(id, read);
        return finalReply(input, host, read.ok ? 'Read the sample.' : 'Read denied.');
      }
      const spawned = await host.invokeTool({
        name: 'spawn_subagents',
        args: { tasks: [{ brief: 'Inspect left.' }, { brief: 'Inspect right.' }] },
      });
      if (spawned.ok)
        await host.invokeTool({ name: 'await_tasks', args: { taskIds: spawned.result.taskIds } });
      return finalReply(input, host, 'Investigation closed.');
    },
  });
  const id = await s.session();
  expect((await s.send('PUT', '/projects/default/workspace', { path: source })).ok).toBe(true);
  expect((await s.send('POST', '/sessions/' + id + '/worktree', {})).ok).toBe(true);
  const launch = await s.work(id, 'read_once', 'Compare.', {
    playbook: { kind: 'draft', content: { ...BUILTIN_PLAYBOOKS[2]!, parallelInvestigation: true } },
    permissionMode: 'accept_checks',
  });
  expect(launch.status).toBe(201);
  const { runId, requestId } = launch.body;
  const c = s.server.coordinator;
  const projection = () => c.getSnapshot(runId).projection;
  const answers = new Map<string, string>();
  const work = () => c.getWorkRequest(requestId)!;
  while (work().phase !== 'completed') {
    const pending = () => {
      const p = projection();
      return Object.values(p.approvals)
        .filter((a) => a.status === 'pending' && a.tool)
        .map((a) => ({
          approval: a,
          name: p.toolCalls[a.tool!.toolCallId]!.name,
          owner: p.executions[a.tool!.executionId]!,
        }));
    };
    await vi.waitFor(() => {
      const cards = pending();
      if (cards.some((card) => card.owner.purpose === 'main') || work().phase === 'completed')
        return;
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.length + answers.size).toBe(2);
    }, wait);
    const cards = pending();
    const card = cards.find((item) => item.owner.purpose === 'main') ?? cards[0];
    if (!card) break;
    const { approval, owner, name } = card;
    let decision = 'approve';
    if (owner.purpose === 'inspect') {
      expect(name).toBe('read_file');
      if (!answers.size) expect(reads.size).toBe(0);
      else decision = 'reject';
      answers.set(owner.executionId, decision);
    } else expect(['spawn_subagents', 'await_tasks']).toContain(name);
    const result = await s.send('POST', '/runs/' + runId + '/commands', {
      schemaVersion: '0.1',
      runId,
      type: 'resolve_approval',
      commandId: 'decide_' + approval.approvalId,
      expectedControlRevision: projection().controlRevision,
      payload: {
        approvalId: approval.approvalId,
        decision,
        subjectVersionId: approval.subjectVersionIds[0],
        scope: 'once',
      },
    });
    expect(result.ok).toBe(true);
  }
  await vi.waitFor(() => expect(work().phase).toBe('completed'), wait);
  expect([...attempts.values()]).toEqual([
    [false, false],
    [false, false],
  ]);
  expect([...answers.values()]).toEqual(['approve', 'reject']);
  for (const [id, answer] of answers) {
    const read = reads.get(id);
    if (answer === 'approve')
      expect(read).toMatchObject({
        ok: true,
        result: { text: expect.stringMatching(/^(Right|Left) sample$/) },
      });
    else expect(read).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
  }
});

it('counts investigations across the whole request, including one that failed in an earlier round', async () => {
  const results: unknown[] = [];
  const orders: string[] = [];
  const s = await setup({
    review: (p, n) => submitReview(p, n === 1 ? 'revise' : 'pass'),
    script: async (input, host) => {
      if (input.purpose === 'inspect') {
        orders.push(input.runId);
        if (orders.length === 1) return { outcome: 'failed', error: 'Index unavailable' };
        return finalReply(input, host, 'A read-only finding.');
      }
      const tasks = results.length
        ? [{ brief: 'Avoid a third call.' }]
        : [{ brief: 'Check the index.' }, { brief: 'Compare the files.' }];
      const spawned = await host.invokeTool({ name: 'spawn_subagents', args: { tasks } });
      results.push(spawned);
      if (spawned.ok)
        await host.invokeTool({ name: 'await_tasks', args: { taskIds: spawned.result.taskIds } });
      return finalReply(input, host, 'Conclusion from available evidence.');
    },
  });
  const id = await s.session();
  const launch = await s.work(id, 'limited_investigations', 'Compare the facts.', {
    ...reviewChoice,
    playbook: {
      kind: 'draft',
      content: { ...reviewChoice.playbook.content, parallelInvestigation: true },
    },
  });
  const first = launch.body.runId;
  const { coordinator } = s.server;
  const initial = coordinator.getRunSnapshot(first)!;
  const work = () => coordinator.getWorkRequest(initial.requestId)!;
  await vi.waitFor(() => expect(work()).toMatchObject({ phase: 'completed', round: 2 }), wait);
  expect(results).toMatchObject([{ ok: true }, { ok: false, error: { code: 'LIMIT_REACHED' } }]);
  expect(orders).toEqual([first, first]);
  expect(coordinator.getSnapshot(work().currentRunId).projection.lastLimit).toMatchObject({
    limitKind: 'spawns',
    used: 2,
    max: 2,
  });
});
