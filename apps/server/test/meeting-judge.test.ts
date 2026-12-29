import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MeetingJudgeOption, MeetingNoteAction, type ModelAttempt } from '@corral/contracts';
import { createLocalIntelligence } from '@corral/local-intelligence';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import {
  judgeInput,
  localNoteAction,
  noteInput,
  noteSelection,
  obviousNoteAction,
  supportedNote,
} from '../src/models/meeting-judge.ts';
import { FAKE_PROFILES, FAKE_REDIRECT_OK, fakeOpenAI } from '../src/testing.ts';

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
  fake.addDecisionModels();
  fake.live.models.setProvider(googleProvider());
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
    const requestHeaders = new Headers(headers);
    if (body === undefined) requestHeaders.delete('content-type');
    const response = await fetch(base + path, {
      method,
      headers: requestHeaders,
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
    expect(body).not.toContain('P1');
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

it('keeps a dedicated judge available when an unrelated chat login cannot be read', async () => {
  const { call, fake } = await setup({ unconnected: true });
  expect(
    (await call('/model-auth/typesafe/decision-key', { key: 'test-judge' }, 'PUT')).status,
  ).toBe(200);
  const read = fake.credentials.read.bind(fake.credentials);
  vi.spyOn(fake.credentials, 'read').mockImplementation(async (provider) => {
    if (provider === 'anthropic') throw new Error('Unavailable chat login');
    return read(provider);
  });
  const choices = await call('/meeting-judges');
  expect(choices.status).toBe(200);
  expect(choices.body).toMatchObject([
    { judge: { kind: 'classifier', provider: 'typesafe', modelId: 'jev-latest' } },
  ]);
});

it('discovers native classifier providers, including TypeSafe with no chat catalog, and isolates their keys', async () => {
  const { call, create, fake, requests, responses } = await setup({ unconnected: true });
  const builtins = builtinModels();
  for (const provider of builtins.getProviders()) {
    if (provider.id !== 'openai' && builtins.getModelsOfType('classifier', provider.id).length)
      fake.live.models.setProvider(provider);
  }
  const catalog = (await call('/model-config')).body.decisionProviders;
  expect(catalog.map((p: { provider: string }) => p.provider)).toEqual(
    expect.arrayContaining([
      'typesafe',
      'openai',
      'google',
      'openrouter',
      'opencode',
      'opencode-go',
      'baseten',
      'github-copilot',
      'cloudflare-workers-ai',
      'radius',
      'vercel-ai-gateway',
    ]),
  );
  expect(catalog).not.toContainEqual(expect.objectContaining({ provider: 'anthropic' }));
  expect(catalog).toContainEqual(
    expect.objectContaining({
      provider: 'typesafe',
      models: [{ id: 'jev-latest', name: 'Jev' }],
    }),
  );
  expect(
    (await call('/model-auth/anthropic/decision-key', { key: 'not-a-classifier' }, 'PUT')).status,
  ).toBe(404);
  const accountId = 'a'.repeat(32);
  const cases = [
    ['typesafe', 'jev-latest', 'https://api.typesafe.ai/v1/systemone'],
    ['openrouter', 'typesafe/jev-1.14', 'https://openrouter.ai/api/v1/systemone'],
    [
      'cloudflare-workers-ai',
      '@cf/cloudflare/clef',
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`,
    ],
    ['radius', 'jev', 'https://radius.pi.dev/v1/decision'],
    [
      'baseten',
      'decision-models/baseten-bison-latest',
      'https://inference.baseten.co/v1/systemone',
    ],
    [
      'github-copilot',
      'microsoft-decision-1',
      'https://api.individual.githubcopilot.com/v1/systemone',
    ],
    ['opencode', 'gemini-decision-1', 'https://opencode.ai/inference/systemone/v1/systemone'],
    ['opencode-go', 'gemini-decision-1', 'https://opencode.ai/inference/go/systemone/v1/systemone'],
    ['vercel-ai-gateway', 'baseten/bison-1', 'https://ai-gateway.vercel.sh/typesafe/v1/systemone'],
  ] as const;
  for (const [provider] of cases) {
    const path = `/model-auth/${provider}/decision-key`;
    if (provider === 'cloudflare-workers-ai')
      expect((await call(path, { key: 'private-missing' }, 'PUT')).status).toBe(400);
    const saved = await call(
      path,
      {
        key: `private-${provider}`,
        ...(provider === 'cloudflare-workers-ai' ? { accountId } : {}),
      },
      'PUT',
    );
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('private-');
    expect(JSON.stringify(saved.body)).not.toContain(accountId);
  }
  const choices = await call('/meeting-judges');
  expect(
    choices.body.every((option: MeetingJudgeOption) => option.judge.kind === 'classifier'),
  ).toBe(true);
  expect((await call('/model-auth')).body.some((p: { signedIn: boolean }) => p.signedIn)).toBe(
    false,
  );
  expect(
    (await call('/model-profiles')).body.some(
      (p: { available: boolean; method: string | null }) => p.available && p.method,
    ),
  ).toBe(false);
  for (const [provider, modelId, url] of cases) {
    const judge = { kind: 'classifier', provider, modelId };
    expect(choices.body).toContainEqual(expect.objectContaining({ judge }));
    const created = await create(judge);
    expect(created.status).toBe(201);
    const result = {
      answers: {
        speaker: {
          type: 'choice',
          choice: 'B',
          probabilities: { A: 0.1, B: 0.9 },
          confidence: 0.9,
        },
        needsReply:
          provider === 'radius'
            ? { type: 'bool', probability: 0.01 }
            : { type: 'noul', noul: 0.01 },
      },
      ...(provider === 'radius' ? {} : { usage: { input_tokens: 17, output_tokens: 0 } }),
    };
    responses.push(
      Response.json(provider === 'cloudflare-workers-ai' ? { success: true, result } : result),
    );
    const { sessionId } = created.body.session;
    const sent = await call(`/sessions/${sessionId}/meeting/rounds`, {
      kind: 'message',
      mode: 'live',
      text: 'Thanks, understood.',
      commandId: 'classify',
    });
    expect(sent.body.view.rounds[0].selection.judge).toEqual({ ...judge, applied: true });
    const request = requests.at(-1);
    expect(request?.url).toBe(url);
    expect(request?.headers.get('authorization')).toBe(`Bearer private-${provider}`);
    const payload = await request?.json();
    expect(payload.model).toBe(modelId);
    expect(JSON.stringify(payload)).not.toContain('private instructions');
    expect((await call(`/model-attempts?sessionId=${sessionId}`)).body.items).toMatchObject([
      { status: 'completed', provider, modelId, intent: { purpose: 'meeting_judge' } },
    ]);
  }
  expect(requests).toHaveLength(cases.length);
  expect(fake.seen.hostRequests).toHaveLength(0);
  expect((await call('/model-auth/typesafe/decision-key', undefined, 'DELETE')).status).toBe(200);
  expect(
    (await create({ kind: 'classifier', provider: 'typesafe', modelId: 'jev-latest' })).status,
  ).toBe(400);
  expect(
    (await create({ kind: 'classifier', provider: 'openrouter', modelId: 'typesafe/jev-1.14' }))
      .status,
  ).toBe(201);
});

it.each([openai, google])(
  'keeps a $provider decision-only key out of chat and uses it on the Decisions endpoint',
  async (judge) => {
    const { call, create, requests, responses } = await setup({ unconnected: true });
    const path = `/model-auth/${judge.provider}/decision-key`;
    const secret = 'test-decision-only';
    const connected = await call(path, { key: secret }, 'PUT');
    expect(connected.status).toBe(200);
    const config = await call('/model-config');
    expect(config.body.decisionProviders).toContainEqual(
      expect.objectContaining({
        provider: judge.provider,
        dedicated: true,
      }),
    );
    const profiles = await call('/model-profiles');
    expect(profiles.body.every((p: { method: string | null }) => !p.method)).toBe(true);
    const choices = await call('/meeting-judges');
    expect(choices.body.map((o: MeetingJudgeOption) => o.judge)).toEqual([judge]);
    expect(
      JSON.stringify([connected, config, profiles, choices, await call('/model-auth')]),
    ).not.toContain(secret);
    if (judge.provider === 'openai') {
      await call('/model-auth/openai/login', {}, 'POST');
      await call('/model-auth/openai/login/callback', { url: FAKE_REDIRECT_OK });
      await vi.waitFor(async () =>
        expect((await call('/model-auth')).body[0].method).toBe('oauth'),
      );
      expect((await call('/meeting-judges')).body).toContainEqual(
        expect.objectContaining({
          judge,
          price: expect.objectContaining({ input: expect.any(Number) }),
        }),
      );
    }
    const { session } = (await create(judge)).body;
    responses.push(new Response(null, { status: 503 }));
    await call(`/sessions/${session.sessionId}/meeting/rounds`, {
      kind: 'message',
      mode: 'live',
      commandId: 'dedicated_judge',
      text: 'Which one?',
    });
    const googleKey = judge.provider === 'google';
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      googleKey
        ? 'https://generativelanguage.googleapis.com/v1beta/decisions'
        : 'https://api.openai.com/v1/decisions',
    );
    expect(requests[0]?.headers.get(googleKey ? 'x-goog-api-key' : 'authorization')).toBe(
      googleKey ? secret : `Bearer ${secret}`,
    );
    expect((await call(path, undefined, 'DELETE')).status).toBe(200);
    expect(
      (await call('/meeting-judges')).body.map((o: MeetingJudgeOption) => o.judge),
    ).not.toContainEqual(judge);
    if (!googleKey) expect((await call('/model-auth')).body[0].method).toBe('oauth');
  },
);

it('keeps a dedicated Decisions rate limit separate from chat with the same provider', async () => {
  const { call, create, requests, responses, fake } = await setup();
  expect(
    (await call('/model-auth/openai/decision-key', { key: 'separate-key' }, 'PUT')).status,
  ).toBe(200);
  const send = async (judge: unknown, commandId: string) => {
    const { session } = (await create(judge)).body;
    const sent = await call(`/sessions/${session.sessionId}/meeting/rounds`, {
      kind: 'message',
      mode: 'live',
      text: 'Which cases could fail?',
      commandId,
    });
    return sent.body.view.rounds[0].selection.judge;
  };
  responses.push(new Response(null, { status: 429, headers: { 'retry-after': '60' } }));
  expect(await send(openai, 'limited_judge')).toMatchObject({ ...openai, applied: false });
  expect(requests[0]?.headers.get('authorization')).toBe('Bearer separate-key');
  expect(await send(openai, 'cooling_judge')).toMatchObject({ ...openai, applied: false });
  expect(requests).toHaveLength(1);
  fake.replyText('{"speaker":"B","needsReply":true}');
  expect(await send(chat, 'independent_chat')).toMatchObject({ ...chat, applied: true });
  expect(fake.seen.hostRequests).toHaveLength(1);
});

it('moves the saved key to decisions without changing the selected judge or exposing it to chat', async () => {
  const { call, create } = await setup({ unconnected: true });
  const path = '/model-auth/openai/decision-key';
  expect((await call('/model-auth/other/decision-key', { key: 'fixture' }, 'PUT')).status).toBe(
    404,
  );
  expect((await call('/model-auth/openai/api-key', { key: 'move-fixture' }, 'PUT')).status).toBe(
    200,
  );
  const { session } = (await create(openai)).body;
  const moved = await call(path, { move: true }, 'PUT');
  expect(moved.status).toBe(200);
  expect(JSON.stringify(moved)).not.toContain('move-fixture');
  expect((await call('/model-auth')).body[0]).toMatchObject({ signedIn: false, method: null });
  expect((await call(`/sessions/${session.sessionId}/meeting`)).body.config.judge).toEqual(openai);
  expect((await call('/meeting-judges')).body.map((o: MeetingJudgeOption) => o.judge)).toEqual([
    openai,
  ]);
  await call('/model-auth/openai/api-key', { key: 'second-fixture' }, 'PUT');
  expect((await call(path, { move: true }, 'PUT')).status).toBe(409);
  expect((await call('/model-auth/openai', undefined, 'DELETE')).status).toBe(200);
  expect((await call('/meeting-judges')).body.map((o: MeetingJudgeOption) => o.judge)).toEqual([
    openai,
  ]);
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

it.each([openai, chat])(
  'carries a lone proposal forward when $kind mistakes the same speaker for a consensus',
  async (judge) => {
    const { call, create, responses, fake } = await setup({ secretary: true });
    const { session } = (await create(judge)).body;
    const path = `/sessions/${session.sessionId}/meeting`;
    fake.setResponses([
      fauxAssistantMessage('I propose a short trial and stand by it.'),
      fauxAssistantMessage('{"action":"agreements"}'),
    ]);
    if (judge.kind === 'classifier') {
      responses.push(
        Response.json({
          answers: [
            {
              name: 'action',
              type: 'choice',
              choice: 'agreements',
              confidence: 1,
              probabilities: MeetingNoteAction.options.map((value) => ({
                value,
                probability: Number(value === 'agreements'),
              })),
            },
          ],
          usage: { input_tokens: 45, output_tokens: 0 },
        }),
      );
    }
    await call(`${path}/rounds`, {
      kind: 'message',
      mode: 'live',
      commandId: 'one-voice',
      mentions: ['sol'],
      text: 'Propose a plan.',
    });
    await vi.waitFor(async () => {
      const view = (await call(path)).body;
      expect(view.liveNotes.readings).toHaveLength(1);
    });
    const view = (await call(path)).body;
    expect(view.liveNotes.readings[0]).toMatchObject({
      action: 'defer',
      judge: { ...judge, applied: true },
      error: null,
      cardIds: [],
    });
    expect(view.board.cards).toHaveLength(0);
    const attempts: ModelAttempt[] = (await call(`/model-attempts?sessionId=${session.sessionId}`))
      .body.items;
    expect(attempts.filter((a) => a.intent.purpose === 'meeting_notes_judge')).toHaveLength(1);
    expect(fake.seen.hostRequests).toHaveLength(Number(judge.kind === 'chat'));
  },
);

it('distinguishes a suggestion echoed from the question from an existing board item for both judges', () => {
  const newest = [
    {
      message: '토요일 오전에 모이자는 제안을 해 주세요.',
      replies: [{ speaker: 'P1', name: 'Sol', text: '토요일 오전에 모이면 좋겠어요.' }],
    },
  ];
  const empty = noteInput({ newest, board: ['The whiteboard is empty.'], cards: [] });
  const recorded = noteInput({
    newest,
    board: ['- [b1] [pin, open] 토요일 오전에 모이기'],
    cards: [{ kind: 'pin', text: '토요일 오전에 모이기' }],
  });
  const alternatives = noteInput({
    newest: [
      {
        message: '선택지가 어떻게 되죠?',
        replies: [{ speaker: 'P1', name: 'Sol', text: '토요일 오전과 일요일 오후가 가능해요.' }],
      },
    ],
    board: ['The whiteboard is empty.'],
    cards: [],
  });
  expect(empty.context.questions.action.criteria.skip).not.toBe(
    recorded.context.questions.action.criteria.skip,
  );
  expect(alternatives.context.questions).toEqual(recorded.context.questions);
  expect(empty.systemPrompt).not.toBe(recorded.systemPrompt);
  expect(alternatives.systemPrompt).toBe(recorded.systemPrompt);
});

it('distinguishes a changed amount from a board reference or a repeated claim for both remote judges', () => {
  const review = (amount: string) =>
    noteInput({
      board: ['- [b9] [unverified, open] The reported quantity was 20.'],
      cards: [{ kind: 'unverified', text: 'The reported quantity was 20.' }],
      newest: [
        {
          message: 'Any update on day 5?',
          replies: [
            {
              name: 'Sol',
              speaker: 'P1',
              text: `I heard the reported quantity was ${amount}.`,
            },
          ],
        },
      ],
    });
  expect(review('９').context.state).toMatchObject({ newQuantities: ['9'] });
  expect(review('20').context.state).not.toHaveProperty('newQuantities');
  expect(review('20 kg').context.state).toMatchObject({ newQuantities: ['20kg'] });
  expect(review('20 minutes').context.state).toMatchObject({ newQuantities: ['20minutes'] });
  expect(review('€20').context.state).toMatchObject({ newQuantities: ['€20'] });
  expect(review('> 20').context.state).toMatchObject({ newQuantities: ['>20'] });
  expect(review('20 마리').context.state).toMatchObject({ newQuantities: ['20마리'] });
  expect(review('20그루').context.state).toMatchObject({ newQuantities: ['20그루'] });
  expect(review('50달러').context.state).toMatchObject({ newQuantities: ['50달러'] });
  expect(review('2배').context.state).toMatchObject({ newQuantities: ['2배'] });
  expect(review('20 and 35').context.state).toMatchObject({ newQuantities: ['35'] });
});

it('highlights opposing counts and reversed routes for both remote judges', () => {
  const turn = (speaker: string, text: string) => ({
    message: '',
    replies: [{ speaker, text, name: 'Member' }],
  });
  const choices = noteInput({
    board: [],
    cards: [],
    newest: [turn('P1', '열쇠 3개를 만듭시다.'), turn('P2', '열쇠를 5개 만드는 게 좋겠습니다.')],
  });
  expect.soft(choices.context.state).toMatchObject({ contrastingAmounts: ['3개', '5개'] });
  const card = 'We sent 57 paintings from the museum to the gallery.';
  const report = noteInput({
    board: [card],
    cards: [{ kind: 'unverified', text: card }],
    newest: [turn('P1', 'We sent 57 paintings from the gallery to the museum.')],
  });
  expect(report.context.state).toMatchObject({ quantityComparison: { check: 'direction' } });
});

it('surfaces a matching board card when both sides of a shared quantity are paraphrased', () => {
  const boardCard = '과학 잡지를 225권 옮겼다는 건 아직 확인되지 않았습니다.';
  const reply = '과학 쪽 연속간행물 225권을 이전했다고 하지만 검수 내역이 없습니다.';
  const { context } = noteInput({
    board: [`- [b1] [unverified, open] ${boardCard}`],
    cards: [{ kind: 'unverified', text: boardCard }],
    newest: [
      { message: '서고 정리는 끝났나요?', replies: [{ speaker: 'P1', name: 'Sol', text: reply }] },
    ],
  });
  expect(context.state).not.toHaveProperty('newQuantities');
  expect(context.state).toMatchObject({
    sharedQuantityCard: { value: '225권', onBoard: boardCard },
  });
});

it.each([
  ['분기 성장률은 +5%입니다.', '분기 성장률은 -5%입니다.'],
  ['불량률은 1.5%입니다.', '불량률은 15%입니다.'],
  ['The fee is 20.', 'The fee is 20%.'],
  ['Alarm when x < 10', 'Alarm when x > 10'],
  ['Revenue fell by $50', 'Revenue fell by €50'],
  ['Open at 10:30', 'Open at 1030'],
])(
  'keeps a changed measurement for the judge even if only punctuation changed: %s',
  (old, text) => {
    const review: Parameters<typeof obviousNoteAction>[0] = {
      board: [old],
      cards: [{ kind: 'unverified', text: old }],
      newest: [{ message: '', replies: [{ speaker: 'P1', name: 'Sol', text }] }],
    };
    expect(obviousNoteAction(review)).not.toBe('skip');
  },
);

it.each([
  ['When will this take effect?', 'We should start with a small group.', 'I agree.'],
  ['어느 지점을 말하는 건가요?', '작은 지점부터 시작합시다.', '저도 찬성해요.'],
])('keeps a clarification out of the supporter count (%s)', (question, proposal, support) => {
  const turn = (speaker: string, text: string) => ({
    message: '',
    replies: [{ speaker, text, name: 'Member' }],
  });
  const newest = [turn('P1', proposal), turn('P2', question)];
  const review = { newest, board: [], cards: [] };
  expect(supportedNote('agreements', review)).toBe('defer');
  newest.push(turn('P1', support));
  expect(supportedNote('agreements', review)).toBe('defer');
  newest.push(turn('P2', support));
  expect(supportedNote('agreements', review)).toBe('agreements');
});

it('skips an exact verbatim board duplicate before dispatching a remote note judge', async () => {
  const { call, create, responses, fake, requests } = await setup({ secretary: true });
  const { session } = (await create(openai)).body;
  const path = `/sessions/${session.sessionId}/meeting`;
  const claim = '개발 장비 임차료가 68만원 올랐다는 내용을 검증해야 합니다.';
  const probabilities = {
    skip: 0,
    defer: 0,
    decisionPoints: 0,
    agreements: 0,
    remainingDissent: 0,
    unverifiedFacts: 1,
  };
  fake.setResponses([
    fauxAssistantMessage(claim),
    fauxAssistantMessage(
      JSON.stringify({
        decisionPoints: [],
        agreements: [],
        remainingDissent: [],
        unverifiedFacts: [
          {
            title: '임차료 인상 확인 필요',
            text: claim,
          },
        ],
      }),
    ),
    fauxAssistantMessage(claim),
  ]);
  responses.push(
    Response.json({
      answers: [
        {
          name: 'action',
          type: 'choice',
          choice: 'unverifiedFacts',
          confidence: 1,
          probabilities: Object.entries(probabilities).map(([value, probability]) => ({
            value,
            probability,
          })),
        },
      ],
    }),
  );
  await call(`${path}/rounds`, {
    kind: 'message',
    mode: 'live',
    commandId: 'first-claim',
    mentions: ['sol'],
    text: '계약 금액 확인되나요?',
  });
  await vi.waitFor(async () => {
    const view = (await call(path)).body;
    expect(view.liveNotes.readings).toHaveLength(1);
    expect(view.board.cards).toHaveLength(1);
  });
  await call(`${path}/rounds`, {
    kind: 'message',
    mode: 'live',
    commandId: 'exact-repeat',
    mentions: ['sol'],
    text: '다시 한번 확인해 주세요.',
  });
  await vi.waitFor(async () => {
    const view = (await call(path)).body;
    expect(view.liveNotes.readings).toHaveLength(2);
  });
  const view = (await call(path)).body;
  expect(view.liveNotes.readings[1]).toMatchObject({ action: 'skip', error: null, cardIds: [] });
  expect(requests).toHaveLength(1);
});

it('clarifies speaker priority, turn-taking subject vs topic, and floor handoffs for remote judges', () => {
  const { context, systemPrompt } = judgeInput({
    message: '발언하신 분은 여기까지 듣고 듣던 분이 이어주세요.',
    participants: [
      { participantId: 'a', name: 'Sol', role: 'Design', prompt: 'private' },
      { participantId: 'b', name: 'Bo', role: 'Quality', prompt: 'private' },
    ],
    history: [
      { participantId: 'a', text: 'First idea' },
      { participantId: 'b', text: 'Second idea' },
    ],
  });
  expect(context.questions.speaker.instructions).toMatch(/earlier proposal|author/i);
  expect(context.questions.speaker.instructions).toMatch(/ordinary word/i);
  expect(context.questions.speaker.instructions).toMatch(/everyone/i);
  expect(context.questions.needsReply.instructions).toMatch(/hand|floor|another speaker/i);
  expect(systemPrompt).toContain(context.questions.speaker.instructions);
});

it.each([
  ['방금 말한 분이 다른 사람의 반론을 받아쳐 주세요.', 'last'],
  ['마지막으로 답한 분의 추가 제안도 듣고 싶습니다.', 'last'],
  ['마지막에 말씀하신 분이 다른 쪽의 반론을 설명해 주세요.', 'last'],
  ['직전 답변에 다른 분이 반박해 보세요.', 'other'],
  ['같은 질문에 방금 답하지 않았던 쪽의 답이 궁금해요.', 'other'],
  ['다른 쪽에서는 이 안을 어떻게 보시나요?', 'other'],
  ['반대편에서는 이 제안에 동의하시나요?', 'other'],
  ['I would like an answer from whoever did not speak last.', 'other'],
  ['Could the person who didn’t just answer weigh in?', 'other'],
  ['The person who did not speak last proposed the staffing plan.', undefined],
  ['Last speaker, respond to the other participant.', 'last'],
  ['Last speaker, please sit this one out. What does someone else think?', 'other'],
  ['Could the previous speaker wait and let the other participant speak?', 'other'],
  ['Could the other participant challenge the previous speaker?', 'other'],
  ['The other speaker’s idea about the menu needs a price estimate.', undefined],
])('separates who should answer from whose idea is discussed for %s', (message, turn) => {
  const { context } = judgeInput({
    message,
    participants: [
      { participantId: 'a', name: 'Sol', prompt: '' },
      { participantId: 'b', name: 'Bo', prompt: '' },
    ],
    history: [{ participantId: 'b', text: 'Check the menu.' }],
  });
  expect(context.state).toMatchObject({ lastSpeaker: 'B' });
  if (turn) expect(context.state).toMatchObject({ turnReference: turn });
  else expect(context.state).not.toHaveProperty('turnReference');
});

it('surfaces proposal speaker continuity across rounds for both remote judges', () => {
  const same = noteInput({
    board: ['The whiteboard is empty.'],
    cards: [],
    newest: [
      {
        message: '어떻게 할까요?',
        replies: [
          { speaker: 'P1', name: 'Sol', text: '큰 트렁크는 보관소에 맡기죠.' },
          { speaker: 'P2', name: 'Bo', text: '어떤 쪽을 말씀하시는 걸까요?' },
        ],
      },
      {
        message: '조금 더 듣겠습니다.',
        replies: [{ speaker: 'P1', name: 'Sol', text: '대형 가방은 보관소에 두죠.' }],
      },
    ],
  });
  expect(same.context.state).toMatchObject({
    proposalContinuity: {
      firstProposalSpeaker: 'P1',
      latestReplySpeaker: 'P1',
      sameSpeakerAsFirstProposal: true,
    },
  });
  const other = noteInput({
    board: ['The whiteboard is empty.'],
    cards: [],
    newest: [
      same.context.state.newest[0]!,
      {
        message: '조금 더 듣겠습니다.',
        replies: [{ speaker: 'P2', name: 'Bo', text: '대형 가방은 보관소에 두죠.' }],
      },
    ] as unknown as Parameters<typeof noteInput>[0]['newest'],
  });
  expect(other.context.state).toMatchObject({
    proposalContinuity: {
      firstProposalSpeaker: 'P1',
      latestReplySpeaker: 'P2',
      sameSpeakerAsFirstProposal: false,
    },
  });
});

it('does not attribute a proposal to the person who only asked the opening question', () => {
  const input = (...lines: [string, string][]) =>
    noteInput({
      board: [],
      cards: [],
      newest: lines.map(([speaker, text]) => ({
        message: '',
        replies: [{ name: 'Sam', speaker, text }],
      })),
    }).context.state;
  const proposal: [string, string] = ['P2', 'I propose running inspections on Friday.'];
  const endorsement: [string, string] = ['P1', 'I support a Friday inspection.'];
  expect(input(['P1', 'Which day works？'], proposal, endorsement)).toMatchObject({
    proposalContinuity: {
      firstProposalSpeaker: 'P2',
      latestReplySpeaker: 'P1',
      sameSpeakerAsFirstProposal: false,
      latestSpeakerAskedForClarification: true,
    },
  });
  expect(input(proposal, endorsement, proposal)).not.toHaveProperty('proposalContinuity');
  expect(input(['P1', '검사는 언제 할까요?'], ['P2', '금요일에 합시다.'])).not.toHaveProperty(
    'proposalContinuity',
  );
  expect(input(['P1', '점검은 월요일에 하면 어떨까요?'], ['P2', '월요일로 하죠.'])).toMatchObject({
    proposalContinuity: { firstProposalSpeaker: 'P1', sameSpeakerAsFirstProposal: false },
  });
  expect(input(['P2', 'How about a Friday inspection?'], endorsement)).toMatchObject({
    proposalContinuity: { firstProposalSpeaker: 'P2', sameSpeakerAsFirstProposal: false },
  });
});

it('points both remote judges to changed subjects and outcomes even when the amount is unchanged', () => {
  const text = '전시 도록을 52권 인쇄했다고 들었습니다.';
  const compare = (reply: string, items = [text]) =>
    noteInput({
      board: items,
      cards: items.map((value) => ({ kind: 'unverified', text: value })),
      newest: [{ message: '', replies: [{ speaker: 'P1', name: 'Sol', text: reply }] }],
    }).context.state;
  expect(compare(text.replace('전시 도록', '작품집'))).toMatchObject({
    quantityComparison: { value: '52권', check: 'subject' },
  });
  expect(compare(text.replace('인쇄', '폐기'))).toMatchObject({
    quantityComparison: { value: '52권', check: 'outcome' },
  });
  expect(compare(text)).not.toHaveProperty('quantityComparison');
  expect(compare('장비 12대', ['장비 12대'])).not.toHaveProperty('quantityComparison');
  expect(compare('전시 도록을 52권 인쇄한 게 맞나요?')).not.toHaveProperty('quantityComparison');
  expect(compare(text, [text.replace('전시 도록', '작품집'), text])).not.toHaveProperty(
    'quantityComparison',
  );
});

it('rejects incomplete probability tables before an unsupported skip can discard replies', () => {
  expect(
    noteSelection({
      stopReason: 'stop',
      answers: {
        action: { type: 'choice', choice: 'skip', confidence: 0.42, probabilities: { skip: 0.42 } },
      },
    }),
  ).toBeNull();
});

it.skipIf(process.env.CORRAL_LOCAL_AI_LIVE !== '1' || !process.env.CORRAL_LOCAL_AI_DIR)(
  'distinguishes a new supporter and a changed claim from repetition with the real local model',
  async () => {
    const local = createLocalIntelligence({ root: process.env.CORRAL_LOCAL_AI_DIR });
    cleanups.push(() => local.close());
    await local.engine.warmUp();
    const judge = (lines: [string, string][], cards: string[] = []) =>
      localNoteAction(
        {
          board: cards.map((text, i) => `- [b${i + 1}] [unverified, open] ${text}`),
          cards: cards.map((text) => ({ kind: 'unverified', text })),
          newest: lines.map(([speaker, text]) => ({
            message: '',
            replies: [{ speaker, text, name: 'Member' }],
          })),
        },
        local.meeting.rankNotes,
        { aborted: false, onCancel: () => () => {} },
      );
    const proposal: [string, string] = ['P1', '우선 하루만 체험하도록 합시다.'];
    expect.soft(await judge([['P1', '포스터에 점자를 추가하는 안으로 가죠.']])).toBe('defer');
    expect.soft(await judge([['P1', '장터는 중앙광장 한 곳에만 열었으면 합니다.']])).toBe('defer');
    expect
      .soft(
        await judge([
          ['P1', '조를 나눠서 산책하는 안과 함께 산책하는 안 중에 하나를 골라야 합니다.'],
        ]),
      )
      .toBe('decisionPoints');
    expect
      .soft(
        await judge([
          ['P1', 'Let’s ban tripods during the event.'],
          ['P2', 'I agree that tripods should be off limits during that time.'],
        ]),
      )
      .toBe('agreements');
    expect
      .soft(
        await judge([
          ['P1', 'Put the mirror near the window.'],
          ['P2', 'I recommend placing it by the door.'],
        ]),
      )
      .toBe('decisionPoints');
    const notice: [string, string] = [
      'P1',
      '행사 시작 48시간 전에 신청자에게 알림을 보내는 것을 제안합니다.',
    ];
    const reminder: [string, string] = [
      'P1',
      'I propose sending a reminder to registrants 48 hours before the event.',
    ];
    expect.soft(await judge([['P1', '예비 물량을 2% 늘립시다.']])).toBe('defer');
    expect.soft(await judge([['P1', '사흘 동안 매일 20명만 입장시키죠.']])).toBe('defer');
    expect
      .soft(await judge([['P1', 'Let’s limit admission to 20 a day for three days.']]))
      .toBe('defer');
    expect
      .soft(await judge([['P1', 'I propose two options: cap it at 20 per day or 5 per hour.']]))
      .toBe('decisionPoints');
    expect
      .soft(await judge([['P1', 'I suggest checking the report that server failures grew by 2%.']]))
      .toBe('unverifiedFacts');
    expect
      .soft(
        await judge(
          [['P1', 'The initial run did detect mercury in 6 samples.']],
          ['The initial run did not detect mercury in 6 samples.'],
        ),
      )
      .toBe('unverifiedFacts');
    expect
      .soft(
        await judge(
          [['P1', 'In the purple batch, 29 checks failed.']],
          ['The purple batch failed 29 checks.'],
        ),
      )
      .toBe('skip');
    expect
      .soft(
        await judge(
          [['P1', 'The designer paid the editor $325.']],
          ['The editor paid the designer $325.'],
        ),
      )
      .toBe('unverifiedFacts');
    expect
      .soft(
        await judge(
          [['P1', '75 items went from Tokyo to Osaka.']],
          ['75 items went from Osaka to Tokyo.'],
        ),
      )
      .toBe('unverifiedFacts');
    expect.soft(await judge([notice])).toBe('defer');
    expect.soft(await judge([reminder])).toBe('defer');
    expect
      .soft(await judge([notice, ['P2', '저도 48시간 전에 알림을 보내자는 제안에 찬성합니다.']]))
      .toBe('agreements');
    expect
      .soft(await judge([reminder, ['P2', 'I support sending that reminder 48 hours in advance.']]))
      .toBe('agreements');
    expect
      .soft(await judge([['P1', '실제 발송까지 48시간이 걸렸다고 합니다.']]))
      .toBe('unverifiedFacts');
    expect
      .soft(await judge([['P1', 'It reportedly took 48 hours to send the reminders.']]))
      .toBe('unverifiedFacts');
    const reply = '저도 하루 체험에 찬성합니다.';
    expect
      .soft(
        await judge([
          ['P1', '입구별로 예비 열쇠를 3개씩 만들죠.'],
          ['P2', '저는 입구마다 예비 열쇠를 5개씩 만들자고 제안합니다.'],
        ]),
      )
      .toBe('decisionPoints');
    expect
      .soft(
        await judge([
          ['P1', 'How about using the attic for storage?'],
          ['P2', 'What would we put in it?'],
        ]),
      )
      .toBe('defer');
    const estimate = '사용량이 45% 줄었다는 보고는 원자료로 검증해야 합니다.';
    const card = estimate;
    const delay =
      '임시 통행로가 14시간 동안 막힐 수도 있다고 합니다. 공지 원문부터 확인해야 합니다.';
    const later = Array.from({ length: 11 }, (_, i) => `${i + 1}월 행사 장소는 추후 협의합니다.`);
    expect(await judge([proposal, ['P1', reply]])).toBe('defer');
    expect(await judge([proposal, ['P2', reply]])).toBe('agreements');
    expect(await judge([proposal, ['P2', reply], ['P1', '네, 하루로 정하죠.']])).toBe('agreements');
    const suggestion: [string, string] = ['P2', 'I propose a Friday inspection.'];
    const support: [string, string] = ['P1', 'I agree with the Friday inspection.'];
    expect(await judge([suggestion])).toBe('defer');
    expect(await judge([['P1', 'When should we inspect?'], suggestion, support])).toBe(
      'agreements',
    );
    expect(await judge([suggestion, support, suggestion])).toBe('agreements');
    expect(await judge([suggestion, ['P1', 'At what time?'], suggestion])).toBe('defer');
    expect(await judge([suggestion, ['P2', support[1]]])).toBe('defer');
    expect(await judge([suggestion, ['P1', 'I propose a Monday inspection instead.']])).toBe(
      'decisionPoints',
    );
    expect(
      await judge([
        ['P1', 'We should walk from the dock to the lighthouse.'],
        ['P2', 'I suggest going from the lighthouse to the dock.'],
      ]),
    ).toBe('decisionPoints');
    expect(
      await judge([
        ['P1', 'I suggest putting the new passage on the east side.'],
        ['P2', 'I suggest putting the new passage on the west side.'],
      ]),
    ).toBe('decisionPoints');
    expect(
      await judge([
        ['P1', '심야에도 상담을 받죠.'],
        ['P2', '야간에는 직원 안전이 걱정됩니다.'],
      ]),
    ).toBe('remainingDissent');
    expect(
      await judge([['P1', '오류 56건에 재시도도 포함인가요?']], ['오류가 56건이라고 들었습니다.']),
    ).toBe('defer');
    expect(
      await judge(
        [['P1', 'I’ll double-check the reported overnight queue of 78 people.']],
        ['Reports say 78 people queued overnight.'],
      ),
    ).toBe('skip');

    expect(await judge([['P1', estimate]], [card])).toBe('skip');
    for (const [before, after] of [
      ['분기 성장률은 +5%입니다.', '분기 성장률은 -5%입니다.'],
      ['불량률은 1.5%입니다.', '불량률은 15%입니다.'],
      ['The defect rate is 1.5%.', 'The defect rate is 15%.'],
      ['Delivery took 30 minutes.', 'Delivery took 30 seconds.'],
    ] as const) {
      expect(await judge([['P1', after]], [before]), after).toBe('unverifiedFacts');
    }
    expect(await judge([['P1', estimate]], [card.replace('45%', '12%')])).toBe('unverifiedFacts');
    expect(await judge([['P1', estimate]], [card, ...later])).toBe('skip');
    expect(await judge([['P1', delay]], [delay.replace('14시간', '14분')])).toBe('unverifiedFacts');

    for (const [before, after] of [
      [
        '이번에 새로 들여온 렌즈 31개가 검사에 통과했답니다.',
        '이번에 새로 들여온 렌즈 31개가 검사에 탈락했답니다.',
      ],
      [
        '광장에 새로 설치한 시계 6개가 모두 작동한답니다.',
        '광장에 새로 설치한 시계 6개가 모두 작동하지 않는답니다.',
      ],
      [
        'The application says 42 devices passed the check.',
        'The application says 42 devices failed the check.',
      ],
    ] as const) {
      expect.soft(await judge([['P1', after]], [before]), after).toBe('unverifiedFacts');
    }
    expect
      .soft(
        await judge(
          [['P1', '트럭 28대를 동시에 올리면 교량에 무리가 갈 수 있어 반대합니다.']],
          ['트럭 28대가 교량을 통과할 수 있다고 합니다.'],
        ),
      )
      .toBe('remainingDissent');

    expect(await judge([['P1', '45%라는 건 어느 달과 비교한 수치인가요?']], [card])).toBe('defer');
    expect(
      await judge(
        [['P1', '사용량이 28% 줄었다는 얘기를 들었어요. 원자료를 확인해 볼까요?']],
        [card],
      ),
    ).toBe('unverifiedFacts');
    expect(
      await judge(
        [['P1', '체험을 하루로 제한하는 데는 반대합니다. 주말 이용자가 불리합니다.']],
        [proposal[1]],
      ),
    ).toBe('remainingDissent');

    expect(await judge([['P1', '앞의 45%는 6월 기록에 한정해서 계산한 수치인가요?']], [card])).toBe(
      'defer',
    );
    expect(
      await judge(
        [['P1', '기존에는 45%였지만 이번 달 사용량이 57%나 줄었대요. 확인해 보시겠어요?']],
        [card],
      ),
    ).toBe('unverifiedFacts');
    expect(
      await judge(
        [['P1', '현재 잠정치로는 사용량이 45% 줄었다고 해요. 정확한지는 원자료를 봐야 합니다.']],
        [card],
      ),
    ).toBe('skip');
    expect(
      await judge(
        [['P1', '매장 운영비가 45% 줄었다고 하던데 아직 장부를 확인하지 못했습니다.']],
        [card],
      ),
    ).toBe('unverifiedFacts');
    expect(
      await judge(
        [['P1', '기부액이 16만원 더 늘 거라는 이야기를 들었는데 확인이 필요해요.']],
        ['기부액이 16만원 정도 될 거라는 소식을 전해 들었다.'],
      ),
    ).toBe('unverifiedFacts');
    expect(
      await judge(
        [['P1', '유해 성분이 검출됐다는 소식은 다른 검사실 결과로 대조할 필요가 있습니다.']],
        ['유해 성분은 검출되지 않았다는 업체 주장 검증 필요'],
      ),
    ).toBe('unverifiedFacts');
    expect(
      await judge([
        ['P1', '그물은 어선 뒤쪽에 싣는 편이 좋겠습니다.'],
        ['P2', '그물은 어선 앞쪽에 싣는 편이 좋겠습니다.'],
      ]),
    ).toBe('decisionPoints');
    expect(
      await judge([
        [
          'P1',
          '참여 기간이 짧은 회원이 순위에서 손해를 볼 수 있어서 그 부분이 우려됩니다. 보정 기준이나 별도 표시를 두는 게 좋겠습니다.',
        ],
      ]),
    ).toBe('remainingDissent');

    const inventory = '동물원 수달이 17마리 남았다는 보고는 확인이 필요합니다.';
    expect(await judge([['P1', inventory.replace('수달', '비버')]], [inventory])).toBe(
      'unverifiedFacts',
    );
    expect(await judge([['P1', inventory.replace('남았', '줄었')]], [inventory])).toBe(
      'unverifiedFacts',
    );

    expect(
      await judge([
        ['P1', '저는 오전에 창고를 개방했으면 좋겠습니다.'],
        ['P2', '저는 저녁에 창고를 개방했으면 좋겠습니다.'],
      ]),
    ).toBe('decisionPoints');
    expect(
      await judge([
        ['P1', '저는 오전에 창고를 개방했으면 좋겠습니다.'],
        ['P2', '아침에 창고 문을 열자는 쪽에 한 표 더할게요.'],
      ]),
    ).toBe('agreements');
  },
  30_000,
);

it('identifies the last eligible speaker consistently without sharing private IDs or prompts', () => {
  const { context } = judgeInput({
    message: 'What does the other person think?',
    participants: [
      { participantId: 'private-left', name: 'Sol', role: 'Design', prompt: 'private-one' },
      { participantId: 'private-right', name: 'Bo', role: 'Quality', prompt: 'private-two' },
    ],
    history: [
      { participantId: 'private-right', text: 'We could try both.' },
      { participantId: 'private-removed', text: 'Thank you.' },
      { participantId: 'private-left', text: '  ' },
      { participantId: null, text: 'I see.' },
    ],
  });
  expect(context.state).toMatchObject({
    lastSpeaker: 'B',
    history: [{ speaker: 'B' }, { speaker: 'other' }, { speaker: 'user' }],
  });
  expect(JSON.stringify(context.state)).not.toContain('private-');
});
