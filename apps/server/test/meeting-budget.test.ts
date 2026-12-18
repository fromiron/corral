import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MeetingView } from '@corral/contracts';
import { Gate, ScriptedAgentAdapter, simulatedMeetingNotes, simulatedReply } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { type ServerOptions, startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function temp() {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-budget-'));
  cleanup.push(async () => rmSync(root, { force: true, recursive: true }));
  return root;
}

async function meeting(workspace: string, options: Partial<ServerOptions>, savedPath?: string) {
  const token = 'local-meeting-budget-0123456789abcdef';
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter(script),
    ...options,
  });
  let closed = false;
  const close = async () => {
    if (!closed) await server.close();
    closed = true;
  };
  cleanup.push(close);
  const api = server.url + '/api/v1';
  const login = await fetch(api + '/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token }),
  });
  const headers = {
    origin: server.url,
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'content-type': 'application/json',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
  };
  const post = async (url: string, body: unknown) => {
    const response = await fetch(api + url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  const create = async () => {
    const { session } = await post('/sessions', {
      projectId: 'default',
      title: 'Planning',
      meeting: {
        version: 1,
        participants: [
          { participantId: 'first', name: 'First', prompt: '', modelProfile: 'model-a' },
          { participantId: 'second', name: 'Second', prompt: '', modelProfile: 'model-b' },
        ],
        secretary: { modelProfile: 'model-a' },
      },
    });
    return '/sessions/' + session.sessionId + '/meeting';
  };
  const path = savedPath ?? (await create());
  const read = async () => (await (await fetch(api + path, { headers })).json()) as MeetingView;
  return {
    path,
    statuses: () => server.coordinator.listRuns().map((run) => run.status),
    close,
    read,
    collaborate: () =>
      post(path + '/rounds', {
        kind: 'message',
        commandId: 'team',
        mode: 'mock',
        text: 'Plan it.',
        collaboration: 'verify',
      }),
    requestMinutes: () =>
      post(path + '/rounds', { kind: 'request_minutes', commandId: 'minutes', mode: 'mock' }),
    send: (commandId: string, blind = false) =>
      post(path + '/rounds', {
        kind: 'message',
        commandId,
        text: 'Plan it.',
        mode: options.live ? 'live' : 'mock',
        ...(blind ? { blind } : { mentions: ['first'] }),
      }),
    settled: () =>
      vi.waitFor(
        async () => {
          const view = await read();
          expect(view.rounds.some((round) => round.active)).toBe(false);
          expect(view.liveNotes?.readingRoundId).toBeNull();
          return view;
        },
        { timeout: 10000 },
      ),
  };
}

const limits = (view: MeetingView) => view.rounds.flatMap((round) => round.budgetLimit ?? []);
const script = { turns: 1, collaborate: false, appendNotes: false };

it('shares one budget across chained mentions and notes; replay and restart cannot refill it', async () => {
  const workspace = temp();
  let replies = 0;
  const notes = vi.fn(simulatedMeetingNotes);
  const options = {
    meetingBudget: { maxCalls: 4, maxConcurrent: 2 },
    agents: new ScriptedAgentAdapter({
      ...script,
      reply: (_turn, input) => {
        replies++;
        return input.agent.name === 'First' ? '@Second go on.' : '@First go on.';
      },
    }),
    simulatedMeetingNotes: notes,
  };
  const m = await meeting(workspace, options);
  const first = await Promise.all([m.send('first_message'), m.send('first_message')]);
  expect(first[0].roundId).toBe(first[1].roundId);
  const view = await m.settled();
  expect(replies + notes.mock.calls.length).toBe(4);
  expect(notes.mock.calls.length).toBeGreaterThan(0);
  expect(replies).toBeGreaterThan(1);
  expect(limits(view)).toEqual([{ kind: 'total', limit: 4 }]);
  expect(view.liveNotes?.readings.every((r) => !r.error)).toBe(true);
  expect(view.rounds[0]?.answers[0]?.status).toBe('answered');
  await m.close();
  const restarted = await meeting(workspace, options, m.path);
  expect((await restarted.send('first_message')).roundId).toBe(first[0].roundId);
  expect(limits(await restarted.read())).toEqual(limits(view));
  expect(replies + notes.mock.calls.length).toBe(4);
  await restarted.send('second_message');
  expect(limits(await restarted.settled())).toHaveLength(2);
  expect(replies + notes.mock.calls.length).toBe(8);
});

it.each([3, 5])(
  'shares %i calls across analysis, review and synthesis without replaying them',
  async (maxCalls) => {
    const workspace = temp();
    const reply = vi.fn(simulatedReply);
    const options = {
      meetingBudget: { maxCalls, maxConcurrent: 2 },
      agents: new ScriptedAgentAdapter({ ...script, reply }),
      simulatedMeetingNotes,
    };
    const m = await meeting(workspace, options);
    const sent = await m.collaborate();
    const view = await m.settled();
    const result = view.rounds.at(-1)?.answers[0];
    expect(view.minutes).toEqual([]);
    if (maxCalls === 3) {
      expect(limits(view)).toEqual([{ kind: 'total', limit: 3 }]);
      expect(result?.status).toBe('stopped');
    } else {
      expect(result?.verification).toEqual({
        evidence: [],
        dissent: [],
        unverified: ['All claims'],
      });
      expect(result?.text).toContain('Simulation');
    }
    await m.close();
    const reopened = await meeting(workspace, options, m.path);
    expect((await reopened.collaborate()).roundId).toBe(sent.roundId);
    expect((await reopened.settled()).rounds).toEqual(view.rounds);
    expect(reply).toHaveBeenCalledTimes(maxCalls);
  },
);

it('gives requested minutes one new budget, never a second call on replay or restart', async () => {
  const workspace = temp();
  const reply = vi.fn(simulatedReply);
  const options = {
    meetingBudget: { maxCalls: 1, maxConcurrent: 1 },
    agents: new ScriptedAgentAdapter({ ...script, reply }),
    simulatedMeetingNotes,
  };
  const m = await meeting(workspace, options);
  await m.send('question');
  expect(limits(await m.settled())).toEqual([{ kind: 'total', limit: 1 }]);
  const [first, replay] = await Promise.all([m.requestMinutes(), m.requestMinutes()]);
  expect(replay.roundId).toBe(first.roundId);
  expect((await m.settled()).rounds[1]).toMatchObject({
    message: null,
    selection: { reason: 'request_minutes' },
    answers: [{ participantId: 'secretary', status: 'answered' }],
  });
  await m.close();
  const reopened = await meeting(workspace, options, m.path);
  expect((await reopened.requestMinutes()).roundId).toBe(first.roundId);
  const view = await reopened.settled();
  expect(view.rounds).toHaveLength(2);
  expect(view.rounds[1]?.message).toBeNull();
  expect(view.rounds[1]?.selection?.reason).toBe('request_minutes');
  expect(limits(view)).toEqual([{ kind: 'total', limit: 1 }]);
  expect(reply).toHaveBeenCalledTimes(2);
});

it('refuses a racing participant before dispatch, leaving the admitted answer intact', async () => {
  const release = new Gate();
  let dispatched = 0;
  const m = await meeting(temp(), {
    meetingBudget: { maxCalls: 5, maxConcurrent: 1 },
    agents: new ScriptedAgentAdapter({
      ...script,
      beforeReply: async () => {
        dispatched++;
        await release.wait();
      },
    }),
  });
  try {
    await m.send('blind_message', true);
    await vi.waitFor(async () => {
      const view = await m.read();
      expect(view.rounds[0]?.answers.some((a) => a.status === 'stopped') || dispatched > 1).toBe(
        true,
      );
    });
    expect(dispatched).toBe(1);
  } finally {
    release.open();
  }
  const view = await m.settled();
  expect(m.statuses().sort()).toEqual(['cancelled', 'succeeded']);
  expect(limits(view)).toEqual([{ kind: 'concurrent', limit: 1 }]);
  expect(view.rounds[0]?.answers.map((answer) => answer.status).sort()).toEqual([
    'answered',
    'stopped',
  ]);
});

it.each([2, 3])(
  'reserves again on a secretary retry after a 503 with %i shared permits',
  async (maxCalls) => {
    const root = temp();
    const fake = fakeOpenAI({
      configDir: join(root, 'config'),
      env: { OPENAI_API_KEY: 'fixture' },
    });
    let replies = 0;
    fake.live.agents = () =>
      new ScriptedAgentAdapter({
        ...script,
        reply: () => {
          replies++;
          return 'Use the smaller scope.';
        },
      });
    fake.setResponses([
      async (_context, options, _state, model) => {
        await options?.onResponse?.({ status: 503, headers: {} }, model);
        return fauxAssistantMessage([], {
          stopReason: 'error',
          errorMessage: 'HTTP 503 service unavailable',
        });
      },
      fauxAssistantMessage(
        JSON.stringify({
          decisionPoints: [],
          agreements: [],
          remainingDissent: [],
          unverifiedFacts: [],
        }),
      ),
    ]);
    const m = await meeting(join(root, 'workspace'), {
      meetingBudget: { maxCalls, maxConcurrent: 1 },
      live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    });
    await m.send('with_notes');
    const view = await m.settled();
    expect(replies).toBe(1);
    expect(fake.seen.hostRequests).toHaveLength(maxCalls - 1);
    expect(limits(view)).toEqual(maxCalls === 2 ? [{ kind: 'total', limit: 2 }] : []);
    expect(view.liveNotes?.readings).toHaveLength(maxCalls - 2);
    expect(view.liveNotes?.readings.some((r) => r.error)).toBe(false);
  },
);

it('requires a fresh participant permit after a transient error, not just one per answer', async () => {
  const root = temp();
  const fake = fakeOpenAI({ configDir: join(root, 'config'), env: { OPENAI_API_KEY: 'fixture' } });
  fake.setResponses([
    async (_context, options, _state, model) => {
      await options?.onResponse?.({ status: 503, headers: {} }, model);
      return fauxAssistantMessage([], {
        stopReason: 'error',
        errorMessage: 'HTTP 503 service unavailable',
      });
    },
    fauxAssistantMessage('No budget to try this.'),
  ]);
  const m = await meeting(join(root, 'workspace'), {
    meetingBudget: { maxCalls: 1, maxConcurrent: 1 },
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
  });
  await m.send('worker_retry');
  const view = await m.settled();
  expect(m.statuses()).toEqual(['cancelled']);
  expect(fake.seen.tokens.length).toBe(1);
  expect(fake.seen.hostRequests.length).toBe(0);
  expect(limits(view)).toEqual([{ kind: 'total', limit: 1 }]);
  expect(view.rounds[0]?.answers[0]?.status).toBe('stopped');
});
