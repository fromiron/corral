import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type MeetingJudgeOption, MeetingNoteAction, type ModelAttempt } from '@corral/contracts';
import { createLocalIntelligence } from '@corral/local-intelligence';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { fauxAssistantMessage } from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import {
  judgeInput,
  localNoteAction,
  noteInput,
  noteSelection,
} from '../src/models/meeting-judge.ts';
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
  expect(review('20 마리').context.state).toMatchObject({ newQuantities: ['20마리'] });
  expect(review('20그루').context.state).toMatchObject({ newQuantities: ['20그루'] });
  expect(review('50달러').context.state).toMatchObject({ newQuantities: ['50달러'] });
  expect(review('2배').context.state).toMatchObject({ newQuantities: ['2배'] });
  expect(review('20 and 35').context.state).toMatchObject({ newQuantities: ['35'] });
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
  expect(context.questions.needsReply.instructions).toMatch(/hand|floor|another speaker/i);
  expect(systemPrompt).toContain(context.questions.speaker.instructions);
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
    const reply = '저도 하루 체험에 찬성합니다.';
    const estimate = '사용량이 45% 줄었다는 보고는 원자료로 검증해야 합니다.';
    const card = estimate;
    const delay =
      '임시 통행로가 14시간 동안 막힐 수도 있다고 합니다. 공지 원문부터 확인해야 합니다.';
    const later = Array.from({ length: 11 }, (_, i) => `${i + 1}월 행사 장소는 추후 협의합니다.`);
    expect(await judge([proposal, ['P1', reply]])).toBe('defer');
    expect(await judge([proposal, ['P2', reply]])).toBe('agreements');

    expect(await judge([['P1', estimate]], [card])).toBe('skip');
    expect(await judge([['P1', estimate]], [card.replace('45%', '12%')])).toBe('unverifiedFacts');
    expect(await judge([['P1', estimate]], [card, ...later])).toBe('skip');
    expect(await judge([['P1', delay]], [delay.replace('14시간', '14분')])).toBe('unverifiedFacts');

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
