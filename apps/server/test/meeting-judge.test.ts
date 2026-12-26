import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MeetingJudgeOption, ModelAttempt } from '@corral/contracts';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const chat = { kind: 'chat', provider: 'openai', modelId: 'gpt-test-b', profileId: 'model-b' };
const openai = { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' };
const google = { kind: 'classifier', provider: 'google', modelId: 'gemini-decision-2' };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(
  options: { maxCalls?: number; unconnected?: boolean; secretary?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-meeting-judge-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakeOpenAI({
    configDir: join(root, 'credentials'),
    env: options.unconnected
      ? {}
      : { OPENAI_API_KEY: 'test-openai-key', GEMINI_API_KEY: 'test-google-key' },
  });
  const pi = fake.live.models;
  const original = pi.getProvider('openai');
  const decisions = openaiProvider();
  if (!original || !decisions.getAllModels || !decisions.classify || !decisions.filterAllModels)
    throw new Error('OpenAI classifier fixture unavailable');
  const classifiers = decisions.getAllModels().filter((m) => m.type === 'classifier');
  pi.setProvider({
    ...original,
    getAllModels: () => [...original.getModels(), ...classifiers],
    classify: decisions.classify,
    filterAllModels: decisions.filterAllModels,
  });
  pi.setProvider(googleProvider());
  const requests: Request[] = [];
  const responses: Response[] = [];
  const decisionFetch: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return responses.shift() ?? new Response(null, { status: 503 });
  };
  const token = 'test-bootstrap-meeting-judge-123456789';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    port: 0,
    bootstrapToken: token,
    meetingBudget: {
      maxConcurrent: 2,
      ...(options.maxCalls ? { maxCalls: options.maxCalls } : {}),
    },
    live: { ...fake.live, decisionFetch, defaultProfiles: async () => FAKE_PROFILES },
    agents: new ScriptedAgentAdapter({ turns: 1, collaborate: false, appendNotes: false }),
  });
  cleanups.push(() => server.close());
  const base = `${server.url}/api/v1`;
  const headers = new Headers({ 'content-type': 'application/json', origin: server.url });
  const login = await fetch(`${base}/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  const csrf = login.headers.get('x-corral-csrf');
  if (!cookie || !csrf) throw new Error('Missing session credentials');
  headers.set('cookie', cookie);
  headers.set('x-corral-csrf', csrf);
  const call = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const create = async (judge?: unknown, participants = 2) =>
    call('/sessions', {
      projectId: 'default',
      title: 'Review',
      meeting: {
        version: 1,
        judge,
        participants: [
          {
            participantId: 'sol',
            name: 'Sol',
            role: 'Designer',
            prompt: 'private instructions',
            modelProfile: 'model-a',
          },
          {
            participantId: 'luna',
            name: 'Luna',
            role: 'Tester',
            prompt: '',
            modelProfile: 'model-b',
          },
        ].slice(0, participants),
        secretary: {
          modelProfile: options.secretary ? 'model-a' : 'no-secretary',
          prompt: 'private secretary instructions',
        },
      },
    });
  return { fake, call, create, requests, responses };
}

it('uses only the connected chat profile, changes mode by revision, and replays without charging twice', async () => {
  const { fake, call, create, requests } = await setup();
  const choices = await call('/meeting-judges');
  expect(choices.status).toBe(200);
  expect(choices.body.map((o: { judge: unknown }) => o.judge)).toEqual(
    expect.arrayContaining([chat, openai, google]),
  );
  expect(choices.body).toContainEqual(
    expect.objectContaining({
      judge: openai,
      price: expect.objectContaining({ input: expect.any(Number) }),
    }),
  );
  expect(choices.body).toContainEqual(
    expect.objectContaining({ judge: google, price: { input: 0.1, output: 0 } }),
  );
  expect(
    choices.body.find(
      (o: MeetingJudgeOption) => o.judge.kind === 'chat' && o.judge.profileId === chat.profileId,
    )?.price,
  ).toBeUndefined();
  expect(JSON.stringify(choices.body)).not.toContain('test-openai-key');
  const { session } = (await create()).body;
  const path = `/sessions/${session.sessionId}/meeting`;
  const change = { expectedRevision: session.revision, judge: chat };
  const updated = await call(`${path}/judge`, change, 'PUT');
  expect(updated.body.view.config.judge).toEqual(chat);
  expect((await call(`${path}/judge`, { ...change, judge: null }, 'PUT')).status).toBe(409);
  expect(fake.seen.hostRequests).toHaveLength(0);
  fake.replyText('{"speaker":"B","needsReply":true}');
  const message = {
    kind: 'message',
    mode: 'live',
    text: 'Which cases could fail?',
    commandId: 'test_one',
  };
  const sent = await call(`${path}/rounds`, message);
  expect(sent.body.view.rounds[0]).toMatchObject({
    participantIds: ['luna'],
    selection: { judge: { ...chat, applied: true } },
  });
  expect((await call(`${path}/rounds`, message)).body.roundId).toBe(sent.body.roundId);
  expect(fake.seen.hostRequests).toHaveLength(1);
  expect(fake.seen.hostRequests[0]?.model).toBe('gpt-test-b');
  expect(fake.seen.hostRequests[0]?.text).not.toContain('private instructions');
  expect(requests).toHaveLength(0);
  await vi.waitFor(async () => {
    const view = (await call(path)).body;
    expect(view.rounds[0].active).toBe(false);
    expect(view.liveNotes.readingRoundId).toBeNull();
  });
  const reset = await call(
    `${path}/judge`,
    { judge: null, expectedRevision: (await call(path)).body.revision },
    'PUT',
  );
  expect(reset.status).toBe(200);
  expect(reset.body.view.config.judge).toBeUndefined();
  expect(reset.body.view.rounds[0].selection.judge).toMatchObject(chat);
  expect((await call(`${path}/rounds`, message)).body.roundId).toBe(sent.body.roundId);
  expect(fake.seen.hostRequests).toHaveLength(1);
});

it.each([openai, google])(
  'uses the selected $provider Decisions protocol and accounts for a silent turn',
  async (judge) => {
    const { fake, call, create, requests, responses } = await setup();
    const created = await create(judge);
    expect(created.status).toBe(201);
    const { sessionId } = created.body.session;
    const path = `/sessions/${sessionId}/meeting`;
    const isGoogle = judge.provider === 'google';
    responses.push(
      Response.json(
        isGoogle
          ? {
              answers: {
                speaker: {
                  type: 'choice',
                  choice: 'B',
                  probabilities: { A: 0.2, B: 0.8 },
                  confidence: 0.8,
                },
                needsReply: { type: 'noul', noul: 0.01, confidence: 0.99 },
              },
              usage: { total_input_tokens: 123, total_output_tokens: 0, total_tokens: 123 },
            }
          : {
              answers: [
                {
                  name: 'speaker',
                  type: 'choice',
                  choice: 'B',
                  probabilities: [
                    { value: 'A', probability: 0.2 },
                    { value: 'B', probability: 0.8 },
                  ],
                  confidence: 0.8,
                },
                { name: 'needsReply', type: 'predicate', probability: 0.01 },
              ],
              usage: { input_tokens: 123, output_tokens: 0 },
            },
      ),
    );
    const message = {
      kind: 'message',
      mode: 'live',
      commandId: 'thanks',
      text: 'Thanks, understood.',
    };
    const sent = await call(`${path}/rounds`, message);
    expect(sent.body.view.rounds[0]).toMatchObject({
      participantIds: [],
      selection: { judge: { ...judge, applied: true }, reason: 'no_reply_needed' },
    });
    expect((await call(`${path}/rounds`, message)).body.roundId).toBe(sent.body.roundId);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    if (!request) throw new Error('Missing decision request');
    expect(request.url).toBe(
      isGoogle
        ? 'https://generativelanguage.googleapis.com/v1beta/decisions'
        : 'https://api.openai.com/v1/decisions',
    );
    expect(request.headers.get(isGoogle ? 'x-goog-api-key' : 'authorization')).toBe(
      isGoogle ? 'test-google-key' : 'Bearer test-openai-key',
    );
    const body = await request.json();
    expect(body.model).toBe(judge.modelId);
    expect(JSON.stringify(body)).not.toContain('private instructions');
    expect(JSON.stringify(body)).toContain('Tester');
    expect(fake.seen.hostRequests).toHaveLength(0);
    const attempts: ModelAttempt[] = (await call(`/model-attempts?sessionId=${sessionId}`)).body
      .items;
    expect(attempts).toMatchObject([
      {
        provider: judge.provider,
        modelId: judge.modelId,
        status: 'completed',
        intent: { purpose: 'meeting_judge' },
        usage: {
          inputTokens: 123,
          outputTokens: 0,
          costStatus: 'estimated',
          costUsd: expect.closeTo(0.0000123, 9),
        },
      },
    ]);
    expect(JSON.stringify(attempts)).not.toContain(message.text);
  },
);

it.each([openai, google, chat])(
  'uses $kind on $provider after directed replies to decide whether to take notes',
  async (judge) => {
    const { call, create, responses, fake, requests } = await setup({ secretary: true });
    const { session } = (await create(judge)).body;
    const path = `/sessions/${session.sessionId}/meeting`;
    const probabilities = {
      skip: 1,
      defer: 0,
      decisionPoints: 0,
      agreements: 0,
      remainingDissent: 0,
      unverifiedFacts: 0,
    };
    fake.setResponses([fauxAssistantMessage('Hello!'), fauxAssistantMessage('{"action":"skip"}')]);
    if (judge.kind === 'classifier')
      responses.push(
        Response.json({
          answers:
            judge.provider === 'google'
              ? { action: { type: 'choice', choice: 'skip', confidence: 1, probabilities } }
              : [
                  {
                    name: 'action',
                    type: 'choice',
                    choice: 'skip',
                    confidence: 1,
                    probabilities: Object.entries(probabilities).map(([value, probability]) => ({
                      value,
                      probability,
                    })),
                  },
                ],
        }),
      );
    const message = {
      kind: 'message',
      mode: 'live',
      commandId: 'addressed',
      mentions: ['sol'],
      text: 'Good morning!',
    };
    await call(`${path}/rounds`, message);
    await vi.waitFor(async () => {
      const view = (await call(path)).body;
      expect(view.liveNotes.readings).toMatchObject([
        { action: 'skip', judge: { ...judge, applied: true }, error: null, cardIds: [] },
      ]);
    });
    await call(`${path}/rounds`, message);
    expect(requests.length + fake.seen.hostRequests.length).toBe(1);
    const body = requests[0]
      ? JSON.stringify(await requests[0].json())
      : fake.seen.hostRequests[0]?.text;
    expect(body).toContain('Good morning!');
    expect(body).not.toContain('private instructions');
    expect(body).not.toContain('private secretary instructions');
    const attempts: ModelAttempt[] = (await call(`/model-attempts?sessionId=${session.sessionId}`))
      .body.items;
    expect(attempts.filter((x) => x.intent.purpose === 'meeting_notes_judge')).toHaveLength(1);
  },
);

it('stores a workspace default by revision without rerouting existing rooms or losing chat profiles', async () => {
  const { call, create, fake, requests } = await setup();
  const { session } = (await create()).body;
  const path = '/settings/meeting-judge';
  const before = await call(path);
  expect(before.status).toBe(200);
  expect(before.body.choice).toBeNull();
  const put = (choice: unknown, expectedRevision: string) =>
    call(path, { choice, expectedRevision }, 'PUT');
  expect((await put({ ...openai, modelId: 'missing' }, before.body.revision)).status).toBe(400);
  const saved = await put(openai, before.body.revision);
  expect(saved.status).toBe(200);
  expect((await call(path)).body.choice).toEqual(openai);
  expect((await put(chat, before.body.revision)).status).toBe(409);
  expect((await call(`/sessions/${session.sessionId}/meeting`)).body.config.judge).toBeUndefined();
  const changed = await put(chat, saved.body.revision);
  expect(changed.body.choice).toEqual(chat);
  expect((await put(null, changed.body.revision)).body.choice).toBeNull();
  expect((await call('/model-config')).body.modelProfiles).toEqual(FAKE_PROFILES);
  expect(fake.seen.hostRequests).toHaveLength(0);
  expect(requests).toHaveLength(0);
});

it('does not offer or save a disconnected judge', async () => {
  const { call, create } = await setup({ unconnected: true });
  expect(await call('/meeting-judges')).toEqual({ status: 200, body: [] });
  expect((await create(google)).status).toBe(400);
  expect((await create(chat)).status).toBe(400);
});

it('rejects an external judge for a one-person meeting at creation as well as on edit', async () => {
  const { call, create } = await setup();
  expect((await create(google, 1)).status).toBe(400);
  const { session } = (await create(undefined, 1)).body;
  expect(
    (
      await call(
        `/sessions/${session.sessionId}/meeting/judge`,
        {
          expectedRevision: session.revision,
          judge: google,
        },
        'PUT',
      )
    ).status,
  ).toBe(400);
});

it('falls back before an unresponsive decision finishes and ignores its late choice', async () => {
  const { call, create, requests, responses } = await setup();
  const { session } = (await create(google)).body;
  const path = `/sessions/${session.sessionId}/meeting`;
  let finish!: () => void;
  const late = new ReadableStream({
    start(controller) {
      finish = () => {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({
              answers: {
                speaker: {
                  type: 'choice',
                  choice: 'B',
                  probabilities: { A: 0.1, B: 0.9 },
                  confidence: 0.9,
                },
                needsReply: { type: 'noul', noul: 0 },
              },
              usage: { total_input_tokens: 12, total_output_tokens: 0 },
            }),
          ),
        );
        controller.close();
      };
    },
  });
  responses.push(new Response(late));
  const message = { kind: 'message', mode: 'live', commandId: 'late', text: 'Any feedback?' };
  const pending = call(`${path}/rounds`, message);
  let returned = false;
  void pending.then(() => {
    returned = true;
  });
  try {
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await vi.waitFor(() => expect(requests[0]?.signal.aborted).toBe(true), { timeout: 6500 });
    await vi.waitFor(() => expect(returned).toBe(true));
  } finally {
    finish();
  }
  const sent = await pending;
  expect(sent.body.view.rounds[0].selection.judge).toEqual({ ...google, applied: false });
  await vi.waitFor(async () => {
    const attempts = (await call(`/model-attempts?sessionId=${session.sessionId}`)).body.items;
    expect(attempts).toContainEqual(
      expect.objectContaining({
        status: 'cancelled',
        modelId: google.modelId,
        usage: expect.objectContaining({ inputTokens: 12 }),
      }),
    );
  });
  const replay = await call(`${path}/rounds`, message);
  expect(replay.body.view.rounds[0].participantIds).toEqual(
    sent.body.view.rounds[0].participantIds,
  );
  expect(replay.body.view.rounds[0].selection.judge.applied).toBe(false);
  expect(requests).toHaveLength(1);
}, 12000);

it('counts a failed classifier against the message cap and never retries on another provider', async () => {
  const { call, create, requests, responses, fake } = await setup({ maxCalls: 1 });
  const created = await create(openai);
  expect(created.status).toBe(201);
  const path = `/sessions/${created.body.session.sessionId}/meeting`;
  responses.push(new Response(null, { status: 503 }));
  await call(`${path}/rounds`, {
    kind: 'message',
    mode: 'live',
    commandId: 'failure',
    text: 'Any feedback?',
  });
  await vi.waitFor(async () => {
    const round = (await call(path)).body.rounds[0];
    expect(round.selection.judge).toMatchObject({ ...openai, applied: false });
    expect(round.budgetLimit).toEqual({ kind: 'total', limit: 1 });
  });
  expect(requests).toHaveLength(1);
  expect(fake.seen.hostRequests).toHaveLength(0);
});
