import {
  type AgentConfig,
  type AgentStartInput,
  canonicalJson,
  type EvidenceSink,
  type ImageAttachment,
  type MeetingConfig,
  MeetingRound,
  type MeetingSelectionInput,
  type MeetingSelectorResult,
  MeetingView,
  SECRETARY_ID,
  type StartRunRequest,
} from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import { checkpointReferences } from '../src/context-checkpoint.ts';
import {
  Coordinator,
  createKeyValueCorralRepository,
  createTextAttachment,
  InMemoryRunStore,
  InProcessTransport,
  type MeetingBudgetState,
  MeetingBudgets,
  type MeetingNotesRequest,
  MeetingService,
  type MeetingServiceDeps,
  meetingAnswer,
  meetingDecisionBrief,
  typedMentions,
  withoutTypedMentions,
} from '../src/index.ts';
import { liveNotesRequest } from '../src/meeting-live-notes.ts';

// chat correction: user messages carry the conversation; legacy request IDs and
// reply batches still preserve cancellation, replay and saved answer references.

const CONFIG: MeetingConfig = {
  version: 1,
  participants: [
    {
      participantId: 'architect',
      name: 'Architect',
      prompt: 'Guard the structure.',
      modelProfile: 'model-a',
    },
    {
      participantId: 'builder',
      name: 'Builder',
      prompt: 'Think about building it.',
      modelProfile: 'model-b',
    },
    {
      participantId: 'tester',
      name: 'Tester',
      prompt: 'Look for failures.',
      modelProfile: 'model-a',
    },
  ],
  secretary: { modelProfile: 'model-b' },
};

function memoryStore() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

async function fixture(
  options: {
    /** Called as each answer starts; may block or throw. */
    onStart?: (input: AgentStartInput) => Promise<void> | void;
    reply?: (input: AgentStartInput) => string;
    config?: MeetingConfig;
    random?: () => number;
    persistent?: boolean;
    /** Chosen IDs, each given the same score so the policy keeps the selector's choice. */
    selectParticipants?: (input: MeetingSelectionInput) => Promise<string[] | null>;
    /** A selector's raw scores, for tests about the policy itself. */
    scoreParticipants?: (input: MeetingSelectionInput) => Promise<MeetingSelectorResult | null>;
    judgeParticipants?: MeetingServiceDeps['judgeParticipants'];
    judgeNotes?: MeetingServiceDeps['judgeNotes'];
    meetingPolicy?: { needsReplyThreshold: number };
    modelNames?: (profileId: string) => readonly string[];
    /** Images stored in the meeting's session; every model reads images when given. */
    images?: ImageAttachment[];
    takeNotes?: MeetingServiceDeps['takeNotes'];
    meetingBudgets?: MeetingBudgets;
    evidence?: EvidenceSink;
  } = {},
) {
  const { selectParticipants: chosen } = options;
  const scoreParticipants =
    options.scoreParticipants ??
    (chosen
      ? async (input: MeetingSelectionInput) => {
          const ids = await chosen(input);
          return ids && { scores: ids.map((participantId) => ({ participantId, score: 1 })) };
        }
      : undefined);
  const clock = new FakeClock();
  const seen: AgentStartInput[] = [];
  const scripted = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: (_turn, input) => options.reply?.(input) ?? `${input.agent.name} answers`,
  });
  const stored = options.images;
  const runStore = new InMemoryRunStore();
  const coordinator = new Coordinator({
    ...(options.meetingBudgets ? { meetingBudgets: options.meetingBudgets } : {}),
    ...(stored
      ? {
          images: {
            read: (_sessionId: string, reference: ImageAttachment) => {
              const image = stored.find((item) => item.imageId === reference.imageId);
              return image ? { ...image, data: 'AQID' } : null;
            },
          },
          models: {
            resolve: (profile: string) => ({
              ok: true as const,
              snapshot: {
                profile,
                provider: null,
                modelId: null,
                auth: 'mock' as const,
                imageInput: true,
              },
            }),
          },
        }
      : {}),
    ...(options.persistent
      ? {
          runtimeRecovery: { confirm: async () => {} },
          models: {
            resolve: (profile: string) => ({
              ok: true as const,
              snapshot: {
                profile,
                provider: 'fixture',
                modelId: 'fixture',
                auth: 'api_key' as const,
              },
            }),
          },
        }
      : {}),
    ...(options.evidence ? { evidence: options.evidence } : {}),
    store: runStore,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    agents: {
      start: async (input, host) => {
        seen.push(input);
        await options.onStart?.(input);
        return scripted.start(
          input,
          options.persistent
            ? {
                ...host,
                observe: async (observation) => {
                  await host.observe(observation);
                  if (observation.kind === 'model_completed') {
                    const context = {
                      messages: [
                        ...(input.resumeContext?.context.context.messages ?? []),
                        { role: 'user', content: input.inputs[0]!.text, timestamp: 1 },
                        {
                          role: 'assistant',
                          content: [{ type: 'text', text: observation.text }],
                          stopReason: 'stop',
                          timestamp: 2,
                        },
                      ],
                    };
                    await host.checkpointContext!({
                      version: 1,
                      piVersion: '1.3.0',
                      runtime: 'pi-core',
                      context,
                      contextHash: bytesToHex(sha256(utf8ToBytes(canonicalJson(context)))),
                    });
                  }
                },
              }
            : host,
        );
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const store = memoryStore();
  let next = 0;
  const repository = createKeyValueCorralRepository(store, {
    clock,
    newSessionId: () => `session_${++next}`,
  });
  let rounds = 0;
  const service = () =>
    new MeetingService({
      ...(options.meetingBudgets ? { meetingBudgets: options.meetingBudgets } : {}),
      repository,
      transport,
      clock,
      newRoundId: () => `round_${++rounds}`,
      random: options.random ?? (() => 0.999),
      ...(scoreParticipants ? { selectParticipants: scoreParticipants } : {}),
      ...(options.judgeParticipants ? { judgeParticipants: options.judgeParticipants } : {}),
      ...(options.judgeNotes ? { judgeNotes: options.judgeNotes } : {}),
      ...(options.meetingPolicy ? { meetingPolicy: options.meetingPolicy } : {}),
      ...(options.modelNames ? { modelNames: options.modelNames } : {}),
      ...(options.takeNotes ? { takeNotes: options.takeNotes } : {}),
      ...(options.persistent
        ? {
            continuation: (
              runId: string,
              sessionId: string,
              participantId: string,
              agent: AgentConfig,
              mode: 'mock' | 'live',
            ) => coordinator.meetingContinuation(runId, sessionId, participantId, agent, mode),
          }
        : {}),
    });
  const meetings = service();
  const created = await meetings.create({
    projectId: 'default',
    title: 'Design review',
    config: options.config ?? CONFIG,
  });
  if (!created.ok) throw new Error(created.message);
  const sessionId = created.session.sessionId;
  const send = (commandId: string, text: string, mentions?: string[]) =>
    meetings.send(sessionId, {
      kind: 'message',
      commandId,
      mode: options.persistent ? 'live' : 'mock',
      text,
      ...(mentions ? { mentions } : {}),
    });
  const rebut = (commandId: string, mentions?: string[]) =>
    meetings.send(sessionId, {
      kind: 'rebuttal',
      commandId,
      mode: 'mock',
      ...(mentions ? { mentions } : {}),
    });
  return {
    coordinator,
    store: runStore,
    transport,
    repository,
    meetings,
    service,
    sessionId,
    send,
    rebut,
    seen,
    clock,
  };
}

const brief = (input: AgentStartInput | undefined) =>
  input?.inputs.find((item) => item.name === 'brief')?.text ?? '';

async function viewOf(f: { meetings: MeetingService; sessionId: string }) {
  const view = await f.meetings.view(f.sessionId);
  if (!view) throw new Error('The meeting does not exist.');
  return view;
}

async function answeredTwice(evidence?: EvidenceSink) {
  const f = await fixture({ persistent: true, ...(evidence ? { evidence } : {}) });
  const settled = (round: number) => async () => {
    const answers = (await f.meetings.view(f.sessionId))?.rounds[round]?.answers ?? [];
    return (
      answers.length > 0 &&
      answers.every(
        (answer) =>
          answer.status === 'answered' && f.store.retainedArtifactBodies(answer.runId!) !== null,
      )
    );
  };
  for (const [round, text] of ['FIRST_CONTEXT', 'SECOND_CONTEXT'].entries()) {
    await f.send(`context_${round}`, text);
    await expect.poll(settled(round), { timeout: 10_000 }).toBe(true);
  }
  const view = await viewOf(f);
  const record = (runId: string) =>
    Object.values(f.store.getRun(runId)!.projection.runtimeCheckpoints ?? {}).at(-1)!;
  return {
    f,
    runs: (round: number) => view.rounds[round]!.answers.map((answer) => answer.runId!),
    context: (runId: string) =>
      [record(runId).contextRef, record(runId).manifestRef].map((id) =>
        f.store.getArtifactText(runId, id),
      ),
    contextBytes: (runId: string) => {
      const { contextRef, manifestRef } = record(runId);
      const context = f.store.getArtifactText(runId, contextRef)!;
      return [
        ...new Set([manifestRef, contextRef, ...checkpointReferences(JSON.parse(context))]),
      ].reduce((sum, id) => sum + utf8ToBytes(f.store.getArtifactText(runId, id)!).length, 0);
    },
  };
}

it('names only an unnamed meeting and keeps each question separate from the model brief', async () => {
  const f = await fixture();
  await f.send('named', 'A topic', ['tester']);
  await f.meetings.idle(f.sessionId);
  expect((await f.repository.getSession(f.sessionId))?.title).toBe('Design review');

  const created = await f.repository.createSession({
    projectId: 'default',
    title: 'Design review',
    autoTitle: true,
    meeting: CONFIG,
  });
  if (!created.ok) throw new Error(created.message);
  const id = created.session.sessionId;
  for (const [i, question] of ['Should we ship?\nConsider costs.', 'Why?'].entries()) {
    await f.meetings.send(id, {
      kind: 'message',
      mode: 'mock',
      commandId: 'question_' + i,
      text: question,
      mentions: ['tester'],
    });
    await f.meetings.idle(id);
    const run = f.coordinator.listRuns({ sessionId: id })[0]!;
    const snapshot = f.coordinator.getRunSnapshot(run.runId);
    expect(snapshot?.authoredRequest).toBe(question);
    expect(snapshot?.input.brief).toContain('Participants:');
    expect(await f.repository.getSession(id)).toMatchObject({
      title: 'Should we ship?',
      autoTitle: false,
    });
  }
});

describe('local meeting participant selection', () => {
  it('keeps ordinary words eligible for the judge and rotates if both selectors fail', async () => {
    const judge = { kind: 'classifier', provider: 'openai', modelId: 'example' } as const;
    const participants = CONFIG.participants.map((person, i) => ({
      ...person,
      name: ['아키텍트', '구현', '검증'][i] ?? person.name,
    }));
    const inputs: MeetingSelectionInput[] = [];
    const f = await fixture({
      config: { ...CONFIG, participants, judge },
      persistent: true,
      judgeParticipants: async ({ input }) => {
        inputs.push(input);
        if (inputs.length > 1) throw new Error('offline');
        return { scores: [{ participantId: 'tester', score: 1 }] };
      },
      selectParticipants: async () => null,
    });
    const questions = ['검증 없이 배포해도 될까요?', 'Can everyone edit the file?'];
    for (const [i, text] of questions.entries()) {
      await f.send(`question_${i}`, text);
      await f.meetings.idle(f.sessionId);
    }
    expect(inputs.map(({ message }) => message)).toEqual(questions);
    expect(inputs[0]?.participants.map(({ name }) => name)).toEqual(['아키텍트', '구현', '검증']);
    expect((await viewOf(f)).rounds).toMatchObject([
      { participantIds: ['tester'], selection: { reason: 'top_score', judge: { applied: true } } },
      { participantIds: ['builder'], selection: { reason: 'rotation', judge: { applied: false } } },
    ]);
  });

  it('keeps a bare probe with the last speaker and stops at a closing without paid calls', async () => {
    const judgeParticipants = vi.fn(async () => ({
      scores: [{ participantId: 'architect', score: 1 }],
      needsReply: 1,
    }));
    const f = await fixture({
      config: {
        ...CONFIG,
        judge: { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' },
      },
      persistent: true,
      judgeParticipants,
    });
    for (const [id, text, target] of [
      ['first', '어떤 정보가 더 필요해요?', 'tester'],
      ['probe', '왜?'],
      ['close', '네, 고맙습니다. 여기까지 할게요.'],
      ['new', '왜 이 구조를 선택했나요?'],
      ['ack', '네, 확인했습니다. 감사합니다!'],
      ['again', '감사합니다. 다음 단계는 무엇인가요?'],
      ['addressed', '고마워요!', 'builder'],
    ] as const) {
      await f.send(id, text, target ? [target] : undefined);
      await f.meetings.idle(f.sessionId);
    }
    const view = await viewOf(f);
    expect(view.rounds.map((r) => r.participantIds)).toEqual([
      ['tester'],
      ['tester'],
      [],
      ['architect'],
      [],
      ['architect'],
      ['builder'],
    ]);
    expect(view.rounds[1]?.selection?.reason).toBe('follow_up');
    expect(view.rounds[2]?.selection?.reason).toBe('closing');
    expect(judgeParticipants).toHaveBeenCalledTimes(2);
    expect(f.seen).toHaveLength(5);
  });

  it('respects the judge when a closing would otherwise restart the last speaker', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        judge: { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' },
      },
      persistent: true,
      judgeParticipants: async () => ({
        scores: [{ participantId: 'tester', score: 0.95 }],
        needsReply: 0.02,
      }),
    });
    await f.send('first', '어떤 버그였어?', ['tester']);
    await f.meetings.idle(f.sessionId);
    await f.send('closed', '이 정도면 자료가 충분하네요. 수고 많으셨습니다.');
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds.at(-1)).toMatchObject({
      participantIds: [],
      selection: { reason: 'no_reply_needed', judge: { applied: true } },
    });
    expect(f.seen).toHaveLength(1);
  });

  it('judges only unaddressed live questions and keeps the original choice on replay', async () => {
    const judge = { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' } as const;
    const judgeParticipants = vi.fn(async () => ({
      scores: [{ participantId: 'tester', score: 0.9 }],
      needsReply: 0.98,
    }));
    const f = await fixture({
      config: { ...CONFIG, judge },
      persistent: true,
      judgeParticipants,
      selectParticipants: async () => ['architect'],
    });
    await f.send('first', 'Who owns this?', ['builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('second', 'Builder, please explain.');
    await f.meetings.idle(f.sessionId);
    await f.meetings.send(f.sessionId, {
      commandId: 'blind',
      kind: 'message',
      mode: 'live',
      blind: true,
      text: 'Independent views?',
    });
    await f.meetings.idle(f.sessionId);
    expect(judgeParticipants).not.toHaveBeenCalled();
    const posted = await f.send('question', 'How can we catch regressions?');
    await f.meetings.idle(f.sessionId);
    expect(await f.send('question', 'How can we catch regressions?')).toEqual(posted);
    expect(judgeParticipants).toHaveBeenCalledOnce();
    const view = await viewOf(f);
    expect(view.rounds.at(-1)).toMatchObject({
      participantIds: ['tester'],
      selection: { judge: { ...judge, applied: true }, reason: 'top_score' },
    });
    expect(MeetingView.parse(view).config.judge).toEqual(judge);
  });

  it('retains local routing for mock runs, and uses it when the selected judge fails', async () => {
    const judge = {
      kind: 'chat',
      profileId: 'model-b',
      provider: 'openai',
      modelId: 'gpt-test-b',
    } as const;
    const judgeParticipants = vi.fn(async () => {
      throw new Error('offline');
    });
    const f = await fixture({
      config: { ...CONFIG, judge },
      judgeParticipants,
      selectParticipants: async () => ['builder'],
    });
    await f.send('mock', 'Test question?');
    await f.meetings.idle(f.sessionId);
    expect(judgeParticipants).not.toHaveBeenCalled();
    expect((await viewOf(f)).rounds[0]?.participantIds).toEqual(['builder']);
    await f.meetings.send(f.sessionId, {
      commandId: 'live',
      kind: 'message',
      mode: 'live',
      text: 'What about reliability?',
    });
    await f.meetings.idle(f.sessionId);
    expect(judgeParticipants).toHaveBeenCalledOnce();
    expect((await viewOf(f)).rounds.at(-1)).toMatchObject({
      participantIds: ['builder'],
      selection: { judge: { ...judge, applied: false } },
    });
  });

  it('uses posted conversation, selects only the recipient and reuses it on command replay', async () => {
    const select = vi.fn(async (_input: MeetingSelectionInput) => ['tester']);
    const f = await fixture({ selectParticipants: select });
    await f.send('selected', 'How would you reproduce it?');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Tester']);
    expect(await f.send('selected', 'How would you reproduce it?')).toMatchObject({ ok: true });
    expect(select).toHaveBeenCalledTimes(1);
    await f.send('followup', 'Why?');
    await f.meetings.idle(f.sessionId);
    expect(select.mock.calls[1]![0].history).toEqual([
      { id: 'round_1:message', participantId: null, text: 'How would you reproduce it?' },
      { id: `answer:${f.seen[0]!.runId}`, participantId: 'tester', text: 'Tester answers' },
    ]);
    expect(select.mock.calls[0]![0].participants).toEqual(
      CONFIG.participants.map(({ participantId, name, prompt }) => ({
        participantId,
        name,
        prompt,
      })),
    );
    expect(f.seen).toHaveLength(2);
    expect(await f.send('selected', 'How would you reproduce it?', ['tester'])).toMatchObject({
      ok: false,
      error: 'conflict',
    });
  });

  it('passes aliases to the selector and omits them when a participant has none', async () => {
    const select = vi.fn(async (_input: MeetingSelectionInput) => ['tester']);
    const f = await fixture({
      selectParticipants: select,
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'builder' ? { ...person, aliases: ['빌더'] } : person,
        ),
      },
    });
    await f.send('selected', 'Who should answer this?');
    await f.meetings.idle(f.sessionId);
    expect(select.mock.calls[0]![0].participants).toEqual([
      { participantId: 'architect', name: 'Architect', prompt: 'Guard the structure.' },
      {
        participantId: 'builder',
        name: 'Builder',
        aliases: ['빌더'],
        prompt: 'Think about building it.',
      },
      { participantId: 'tester', name: 'Tester', prompt: 'Look for failures.' },
    ]);
  });

  it('passes aliases and the role label to the selector and omits them when absent', async () => {
    const select = vi.fn(async (_input: MeetingSelectionInput) => ['tester']);
    const f = await fixture({
      selectParticipants: select,
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'builder'
            ? { ...person, aliases: ['빌더'], role: '구현' }
            : person,
        ),
      },
    });
    await f.send('selected', 'Who should answer this?');
    await f.meetings.idle(f.sessionId);
    expect(select.mock.calls[0]![0].participants).toEqual([
      { participantId: 'architect', name: 'Architect', prompt: 'Guard the structure.' },
      {
        participantId: 'builder',
        name: 'Builder',
        aliases: ['빌더'],
        role: '구현',
        prompt: 'Think about building it.',
      },
      { participantId: 'tester', name: 'Tester', prompt: 'Look for failures.' },
    ]);
  });

  it('explicit recipients bypass selection, including secretary requests', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ selectParticipants: select });
    await f.send('explicit', '@Builder Explain your view.');
    await f.meetings.idle(f.sessionId);
    await f.send('minutes_only', 'Summarize the discussion.', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(select).not.toHaveBeenCalled();
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Builder', 'Secretary']);
  });

  it('records a request for minutes without making the secretary instruction a person’s message', async () => {
    const f = await fixture();
    const action = { kind: 'request_minutes', commandId: 'minutes', mode: 'mock' } as const;
    expect(await f.meetings.send(f.sessionId, action)).toMatchObject({
      ok: false,
      error: 'invalid',
    });
    await f.send('topic', '@Builder Can we ship?');
    await f.meetings.idle(f.sessionId);
    const receipt = await f.meetings.send(f.sessionId, action);
    expect(receipt).toMatchObject({ ok: true, outcome: 'started' });
    await f.meetings.idle(f.sessionId);
    const reopened = f.service();
    const view = MeetingView.parse(await reopened.view(f.sessionId));
    expect(view.rounds[1]).toMatchObject({
      kind: 'secretary',
      message: null,
      participantIds: [SECRETARY_ID],
      selection: { strategy: 'explicit', reason: 'request_minutes' },
    });
    expect(f.seen.map(({ agent }) => agent.name)).toEqual(['Builder', 'Secretary']);
    const prompt = brief(f.seen[1]);
    expect(prompt).toContain('Person: @Builder Can we ship?');
    expect(prompt.match(/Person: /g)).toHaveLength(1);
    expect(prompt).toContain('Prepare meeting minutes');
    expect(await reopened.send(f.sessionId, action)).toEqual(receipt);
    expect(await reopened.send(f.sessionId, { ...action, mode: 'live' })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(await f.send('minutes', 'Prepare meeting minutes', [SECRETARY_ID])).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(await reopened.send(f.sessionId, { ...action, commandId: 'topic' })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    const extra = { ...action, commandId: 'forged', text: 'Extra text', mentions: ['builder'] };
    expect(await reopened.send(f.sessionId, extra)).toMatchObject({ ok: false, error: 'invalid' });
    await f.send('follow', '@Builder What is left to test?');
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(3);
    expect(brief(f.seen[2])).not.toContain('Prepare meeting minutes');
    await f.send('typed', 'Prepare meeting minutes', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds.at(-1)).toMatchObject({
      kind: 'secretary',
      message: 'Prepare meeting minutes',
      selection: { reason: 'composer_recipients' },
    });
    expect(brief(f.seen.at(-1))).toContain('Person: Prepare meeting minutes');
  });

  it.each([null, ['foreign'], [SECRETARY_ID], ['tester', 'tester']])(
    'falls back safely on an unusable selection %j',
    async (selected) => {
      const f = await fixture({ selectParticipants: async () => selected });
      await f.send('fallback', 'Compare your views.');
      await f.meetings.idle(f.sessionId);
      expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect']);
    },
  );

  it('persists explicit silence, replays it without judging, and starts no Run or rebuttal', async () => {
    const select = vi.fn(async () => ({
      scores: [{ participantId: 'tester', score: 0.9 }],
      needsReply: 0,
    }));
    const f = await fixture({ scoreParticipants: select });
    expect(await f.send('silent', 'Do not reply yet.')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    const view = (await f.meetings.view(f.sessionId))!;
    expect(MeetingView.safeParse(view).success).toBe(true);
    expect(view.rounds[0]).toMatchObject({ kind: 'all', participantIds: [], answers: [] });
    expect(view.rebuttal).toBeNull();
    expect(await f.rebut('no_rebuttal')).toMatchObject({ ok: false, error: 'invalid' });
    expect(await f.send('silent', 'Do not reply yet.')).toMatchObject({ ok: true });
    expect(select).toHaveBeenCalledOnce();
    expect(f.seen).toHaveLength(0);
  });

  it('allows empty recipients only for a silent general message with no answer records', () => {
    const round = {
      roundId: 'r',
      commandId: 'c',
      kind: 'all',
      message: 'Wait.',
      basedOnRoundId: null,
      rebuttalNo: null,
      participantIds: [],
      answers: [],
      createdAt: '2026-01-01T00:00:00Z',
      stoppedAt: null,
    };
    expect(MeetingRound.safeParse(round).success).toBe(true);
    for (const kind of ['mention', 'secretary', 'rebuttal'])
      expect(MeetingRound.safeParse({ ...round, kind }).success).toBe(false);
    expect(
      MeetingRound.safeParse({
        ...round,
        answers: [{ participantId: 'tester', runId: null, state: 'queued', detail: null }],
      }).success,
    ).toBe(false);
  });

  it('falls back to the latest permitted completed speaker when the selector fails', async () => {
    const select = vi.fn(async () => {
      throw new Error('unavailable');
    });
    const f = await fixture({ selectParticipants: select });
    await f.send('first', 'Your view?', ['builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('minutes', 'Summarize.', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    await f.send('followup', 'Why?');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Builder', 'Secretary', 'Builder']);
    expect((await viewOf(f)).rounds[2]?.selection).toEqual({
      strategy: 'fallback',
      reason: 'recent_speaker',
    });
  });

  it('rotates the persisted fallback when nobody has completed a reply, including after recreation', async () => {
    const f = await fixture({
      selectParticipants: async () => null,
      onStart: async () => {
        throw new Error('offline');
      },
    });
    await f.send('first', 'First idea?');
    await f.meetings.idle(f.sessionId);
    const service = f.service();
    await service.send(f.sessionId, {
      kind: 'message',
      commandId: 'second',
      mode: 'mock',
      text: 'Another idea?',
    });
    await service.idle(f.sessionId);
    await service.send(f.sessionId, {
      kind: 'message',
      commandId: 'third',
      mode: 'mock',
      text: 'Next idea?',
    });
    await service.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Builder', 'Tester']);
    for (const round of (await viewOf(f)).rounds)
      expect(round.selection).toEqual({ strategy: 'fallback', reason: 'rotation' });
  });

  it('does not expose running answers or future messages to the selector', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const select = vi.fn(async (_input: MeetingSelectionInput) => ['tester']);
    const f = await fixture({ selectParticipants: select, onStart: () => held });
    try {
      await f.send('first', 'First question.');
      await f.send('second', 'Second question.');
      expect(select.mock.calls[1]![0].history).toEqual([
        { id: 'round_1:message', participantId: null, text: 'First question.' },
      ]);
    } finally {
      release();
    }
    await f.meetings.idle(f.sessionId);
  });

  it('does not apply a late selection after the session revision changes', async () => {
    let release!: (ids: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    const select = vi.fn(() => pending);
    const f = await fixture({ selectParticipants: select });
    const sent = f.send('late_selection', 'Which approach fits?');
    await vi.waitFor(() => expect(select).toHaveBeenCalledOnce());
    const session = (await f.repository.getSession(f.sessionId))!;
    await f.repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      title: 'Changed',
    });
    release(['tester']);
    expect(await sent).toMatchObject({ ok: false, error: 'conflict' });
    expect(f.seen).toHaveLength(0);
  });
});

describe('meeting selection record', () => {
  const named = {
    ...CONFIG,
    participants: CONFIG.participants.map((person) =>
      person.participantId === 'builder' ? { ...person, aliases: ['빌더'] } : person,
    ),
  };
  const selectionOf = async (f: Awaited<ReturnType<typeof fixture>>, n: number) =>
    (await f.meetings.view(f.sessionId))!.rounds[n]!.selection;

  it('refuses a message that asks for no recipients: nothing is posted and no one is asked', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ selectParticipants: select });
    expect(
      await f.meetings.send(f.sessionId, {
        kind: 'message',
        commandId: 'nobody',
        mode: 'mock',
        text: 'Just noting this.',
        recipients: 'none',
      } as never),
    ).toMatchObject({ ok: false, error: 'invalid' });
    expect((await f.meetings.view(f.sessionId))!.rounds).toHaveLength(0);
    expect(f.seen).toHaveLength(0);
    expect(select).not.toHaveBeenCalled();
  });

  it('records a composer choice as explicit and a typed mention as mention', async () => {
    const f = await fixture({ selectParticipants: async () => ['tester'] });
    await f.send('chosen', 'Your view?', ['builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('typed', '@Architect your view?');
    await f.meetings.idle(f.sessionId);
    await f.send('minutes', 'Summarize.', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(await selectionOf(f, 0)).toEqual({
      strategy: 'explicit',
      reason: 'composer_recipients',
    });
    expect(await selectionOf(f, 1)).toEqual({ strategy: 'mention', reason: 'mention' });
    expect(await selectionOf(f, 2)).toEqual({
      strategy: 'explicit',
      reason: 'composer_recipients',
    });
  });

  it('records an address-rule choice as address', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ config: named, selectParticipants: select });
    await f.send('called', '빌더야 어떻게 생각해?');
    await f.meetings.idle(f.sessionId);
    expect(await selectionOf(f, 0)).toEqual({ strategy: 'address', reason: 'addressed' });
    expect(select).not.toHaveBeenCalled();
  });

  it('records the selector scores the policy kept', async () => {
    const f = await fixture({
      scoreParticipants: async () => ({
        scores: [
          { participantId: 'architect', score: 0.1 },
          { participantId: 'builder', score: Number.NaN },
          { participantId: 'tester', score: 0.6 },
          { participantId: 'foreign', score: 0.9 },
        ],
      }),
    });
    await f.send('scored', 'How would you reproduce it?');
    await f.meetings.idle(f.sessionId);
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds[0]!.participantIds).toEqual(['tester']);
    expect(view.rounds[0]?.selection).toEqual({
      strategy: 'selector',
      scores: [
        { participantId: 'architect', score: 0.1 },
        { participantId: 'tester', score: 0.6 },
      ],
      reason: 'top_score',
    });
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Tester']);
  });

  it('records the fallback when the selector has no judgement, and when there is no selector', async () => {
    const judged = await fixture({ selectParticipants: async () => null });
    await judged.send('fallback', 'Compare your views.');
    await judged.meetings.idle(judged.sessionId);
    expect(await selectionOf(judged, 0)).toEqual({ strategy: 'fallback', reason: 'rotation' });
    const plain = await fixture();
    await plain.send('everyone', 'Compare your views.');
    await plain.meetings.idle(plain.sessionId);
    expect(await selectionOf(plain, 0)).toEqual({ strategy: 'fallback', reason: 'analysis_off' });
    expect(plain.seen).toHaveLength(3);
  });

  it('records a mention that a participant wrote as mention', async () => {
    const f = await fixture({
      reply: (input) => (input.agent.name === 'Builder' ? 'Over to you, @Tester.' : 'Agreed.'),
    });
    await f.send('chosen', 'Your view?', ['builder']);
    await vi.waitFor(async () =>
      expect((await f.meetings.view(f.sessionId))!.rounds).toHaveLength(2),
    );
    await f.meetings.idle(f.sessionId);
    expect(await selectionOf(f, 1)).toEqual({ strategy: 'mention', reason: 'participant_mention' });
  });

  it('keeps the previous speaker continuing when the selector says no reply is needed', async () => {
    const f = await fixture({
      scoreParticipants: async () => ({
        scores: [
          { participantId: 'builder', score: 0.8 },
          { participantId: 'tester', score: 0.2 },
        ],
        needsReply: 0.1,
      }),
    });
    await f.send('first', 'Your view?', ['builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('second', 'And then?');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Builder', 'Builder']);
    expect(await selectionOf(f, 1)).toEqual({
      strategy: 'selector',
      scores: [
        { participantId: 'builder', score: 0.8 },
        { participantId: 'tester', score: 0.2 },
      ],
      reason: 'continuity',
    });
  });

  it('respects a local selector closing decision when the message is not a question or follow-up', async () => {
    const f = await fixture({
      scoreParticipants: async () => ({
        scores: [
          { participantId: 'builder', score: 0.8 },
          { participantId: 'tester', score: 0.2 },
        ],
        needsReply: 0,
      }),
    });
    await f.send('first', 'Your view?', ['builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('second', '결정은 주말에 하면 되겠다. 둘 다 수고 많았어.');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Builder']);
    expect(await selectionOf(f, 1)).toMatchObject({
      strategy: 'selector',
      reason: 'no_reply_needed',
    });
  });

  it('records a selector judgement that no reply is needed', async () => {
    const f = await fixture({
      scoreParticipants: async () => ({
        scores: [{ participantId: 'tester', score: 0.8 }],
        needsReply: 0.1,
      }),
    });
    await f.send('quiet', 'Thanks, all.');
    await f.meetings.idle(f.sessionId);
    const [round] = (await viewOf(f)).rounds;
    expect(round?.participantIds).toEqual([]);
    expect(round?.selection).toEqual({
      strategy: 'selector',
      scores: [{ participantId: 'tester', score: 0.8 }],
      reason: 'no_reply_needed',
    });
    expect(f.seen).toHaveLength(0);
  });

  it('applies the meeting policy it is given', async () => {
    const scoreParticipants = async () => ({
      scores: [{ participantId: 'tester', score: 0.8 }],
      needsReply: 0.3,
    });
    const lenient = await fixture({
      scoreParticipants,
      meetingPolicy: { needsReplyThreshold: 0.2 },
    });
    await lenient.send('m', 'Anything else?');
    await lenient.meetings.idle(lenient.sessionId);
    expect(lenient.seen.map((input) => input.agent.name)).toEqual(['Tester']);
    const standard = await fixture({ scoreParticipants });
    await standard.send('m', 'Anything else?');
    await standard.meetings.idle(standard.sessionId);
    expect(standard.seen).toHaveLength(0);
  });

  it('records the recipients saved with an old waiting message', async () => {
    const f = await fixture();
    const session = await f.repository.getSession(f.sessionId);
    if (!session?.meeting) throw new Error('The meeting does not exist.');
    await f.repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      meeting: {
        ...session.meeting,
        queued: { commandId: 'waiting', mode: 'mock', text: 'left over', mentions: ['tester'] },
      },
    });
    expect(await f.meetings.sendQueued(f.sessionId)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(await selectionOf(f, 0)).toEqual({ strategy: 'explicit', reason: 'saved_recipients' });
  });

  it('refuses a selection whose reason does not belong to its strategy', () => {
    const round = {
      roundId: 'r',
      commandId: 'c',
      kind: 'all',
      message: 'Hello.',
      basedOnRoundId: null,
      rebuttalNo: null,
      participantIds: ['tester'],
      answers: [],
      createdAt: '2026-01-01T00:00:00Z',
      stoppedAt: null,
    };
    const valid = (selection: unknown) => MeetingRound.safeParse({ ...round, selection }).success;
    expect(valid({ strategy: 'selector', reason: 'top_score' })).toBe(true);
    expect(valid({ strategy: 'none', reason: 'no_recipients' })).toBe(false);
    expect(valid({ strategy: 'explicit', reason: 'mention' })).toBe(false);
    expect(valid({ strategy: 'fallback', reason: 'addressed' })).toBe(false);
    expect(valid({ strategy: 'mention', reason: 'rotation' })).toBe(false);
    expect(
      valid({
        strategy: 'fallback',
        reason: 'Meeting analysis is off; every permitted participant replies.',
      }),
    ).toBe(false);
    expect(MeetingRound.safeParse(round).success).toBe(true);
  });
});

describe('meeting address rules', () => {
  const named = {
    ...CONFIG,
    participants: CONFIG.participants.map((person) =>
      person.participantId === 'builder' ? { ...person, aliases: ['빌더'] } : person,
    ),
  };
  const answered = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.seen.map((input) => input.agent.name).toSorted();

  it('asks who the message calls without consulting the selector', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ config: named, selectParticipants: select });
    await f.send('called', '빌더야 어떻게 생각해?');
    await f.meetings.idle(f.sessionId);
    expect(select).not.toHaveBeenCalled();
    expect(answered(f)).toEqual(['Builder']);
  });

  it('works with no local selector at all', async () => {
    const f = await fixture({ config: named });
    await f.send('called', 'Builder, what do you think?');
    await f.meetings.idle(f.sessionId);
    expect(answered(f)).toEqual(['Builder']);
    await f.send('others', 'Tester 빼고 다들 어때?');
    await f.meetings.idle(f.sessionId);
    expect(answered(f)).toEqual(['Architect', 'Builder', 'Builder']);
    expect(MeetingView.parse(await viewOf(f)).rounds[1]?.selection).toEqual({
      strategy: 'address',
      reason: 'everyone',
      exclusions: [{ participantIds: ['tester'], phrase: 'Tester 빼고' }],
    });
  });

  it('reuses the stored recipients when a command is sent again', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ config: named, selectParticipants: select });
    await f.send('called', '빌더야 어때?');
    await f.meetings.idle(f.sessionId);
    expect(await f.send('called', '빌더야 어때?')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(answered(f)).toEqual(['Builder']);
  });

  it('lets @mentions and chosen recipients win over the message', async () => {
    const select = vi.fn(async () => ['tester']);
    const f = await fixture({ config: named, selectParticipants: select });
    await f.send('typed', '@Tester 빌더야 어때?');
    await f.meetings.idle(f.sessionId);
    expect(answered(f)).toEqual(['Tester']);
    await f.send('chosen', '빌더 말고 다들 어때?', ['builder']);
    await f.meetings.idle(f.sessionId);
    expect(answered(f)).toEqual(['Builder', 'Tester']);
    expect(select).not.toHaveBeenCalled();
  });

  it('keeps a ruled-out participant out of the selector and every fallback', async () => {
    const select = vi.fn(async (_input: MeetingSelectionInput) => null as string[] | null);
    const f = await fixture({ selectParticipants: select });
    await f.send('first', 'Tester 어떻게 재현해?', ['tester']);
    await f.meetings.idle(f.sessionId);
    // Tester is now the recent speaker, the fallback's first choice.
    await f.send('second', 'Tester 말고 답해줘');
    await f.meetings.idle(f.sessionId);
    expect(select.mock.calls[0]![0].participants.map((p) => p.participantId)).toEqual([
      'architect',
      'builder',
    ]);
    expect(f.seen.at(-1)!.agent.name).not.toBe('Tester');
    expect(f.seen).toHaveLength(2);
    expect((await viewOf(f)).rounds[1]?.selection).toMatchObject({
      strategy: 'fallback',
      exclusions: [{ participantIds: ['tester'], phrase: 'Tester 말고' }],
    });
  });

  it('does not trust a selector that names a ruled-out participant', async () => {
    const f = await fixture({ selectParticipants: async () => ['tester'] });
    await f.send('second', 'Tester 빼고 답해줘');
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0]!.agent.name).not.toBe('Tester');
  });

  it('hands a conflict to the selector with the exclusion still applied', async () => {
    const select = vi.fn(async (input: MeetingSelectionInput) => [
      input.participants[0]!.participantId,
    ]);
    const f = await fixture({ selectParticipants: select });
    await f.send('conflict', 'Tester, 어때? Tester는 빼고');
    await f.meetings.idle(f.sessionId);
    expect(select.mock.calls[0]![0].participants.map((p) => p.participantId)).toEqual([
      'architect',
      'builder',
    ]);
    expect(answered(f)).toEqual(['Architect']);
  });

  it('never calls the secretary from the message', async () => {
    const f = await fixture({ selectParticipants: async () => null });
    await f.send('secretary', '비서야 정리해줘');
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0]!.agent.name).not.toBe('Secretary');
  });
});

describe('names called in a text', () => {
  const people = {
    participants: [
      { participantId: 'p1', name: 'Kim', prompt: '', modelProfile: 'a' },
      { participantId: 'p2', name: 'Kim Lee', prompt: '', modelProfile: 'b', aliases: ['리'] },
    ],
    secretary: { modelProfile: 'a', name: '코리' },
  };
  const called = (text: string) =>
    typedMentions(text, people).map(({ participantId, start, end }) => [
      participantId,
      text.slice(start, end),
    ]);

  it('takes the longest name, a calling and the secretary, and leaves addresses and file lines', () => {
    expect(called('@Kim Lee, @리 @코리 @Kim')).toEqual([
      ['p2', '@Kim Lee'],
      ['p2', '@리'],
      [SECRETARY_ID, '@코리'],
      ['p1', '@Kim'],
    ]);
    expect(called('kim@Kim.dev @src/Kim.ts:L3')).toEqual([]);
    expect(called('@Kimchi')).toEqual([[null, '@']]);
  });

  it('takes out every call of one participant and nothing else', () => {
    const drop = (text: string, id: string) =>
      withoutTypedMentions(text, people, (one) => one === id);
    expect(drop('@Kim Lee and @Kim, then @리 again', 'p2')).toBe('and @Kim, then again');
    expect(drop('@Kimchi  stays', 'p1')).toBe('@Kimchi  stays');
  });
});

describe('meeting callings by model', () => {
  const rounds = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (await viewOf(f)).rounds.map(({ kind, participantIds }) => ({ kind, participantIds }));

  it('takes a model only one participant uses as an @mention, not counting the secretary', async () => {
    const f = await fixture();
    expect(await f.send('unique', '@model-b 어떻게 생각해?')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(await rounds(f)).toEqual([{ kind: 'mention', participantIds: ['builder'] }]);
  });

  it('refuses an @mention of a model two participants share', async () => {
    const f = await fixture();
    expect(await f.send('shared', '@model-a 어떻게 생각해?')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('takes the model names the host shows, whole, in an @mention and in the message', async () => {
    const f = await fixture({
      modelNames: (profileId) =>
        profileId === 'model-b' ? ['Fixture · GPT-6 Luna', 'gpt-6-luna', 'GPT-6 Luna'] : [],
    });
    expect(await f.send('id', '@GPT-6-Luna 어떻게 생각해?')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(await f.send('name', 'GPT-6 Luna, 어떻게 생각해?')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(await f.send('part', '@GPT-6 어떻게 생각해?')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
    expect(await rounds(f)).toEqual([
      { kind: 'mention', participantIds: ['builder'] },
      { kind: 'all', participantIds: ['builder'] },
    ]);
    expect((await viewOf(f)).rounds[1]!.selection).toEqual({
      strategy: 'address',
      reason: 'addressed',
    });
  });

  it('lets an alias win over the same text as another participant’s model', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'tester' ? { ...person, aliases: ['model-b'] } : person,
        ),
      },
    });
    await f.send('alias', '@model-b 확인해 줘');
    await f.meetings.idle(f.sessionId);
    await f.send('called', 'model-b, 어떻게 생각해?');
    await f.meetings.idle(f.sessionId);
    expect(await rounds(f)).toEqual([
      { kind: 'mention', participantIds: ['tester'] },
      { kind: 'all', participantIds: ['tester'] },
    ]);
  });

  it('ignores a participant’s @mention of a shared model and follows a unique one', async () => {
    const f = await fixture({
      reply: (input) =>
        input.agent.name === 'Architect' ? '@model-a and @model-b, please look.' : 'Looking.',
    });
    await f.send('c1', 'Review this', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Builder']);
  });
});

describe('meeting fallback turns', () => {
  const duo: MeetingConfig = {
    version: 1,
    participants: [
      { participantId: 'sol', name: '솔', prompt: '', modelProfile: 'model-a' },
      { participantId: 'luna', name: '루나', aliases: ['달'], prompt: '', modelProfile: 'model-b' },
    ],
    secretary: { modelProfile: 'model-b' },
  };
  const said = (f: Awaited<ReturnType<typeof fixture>>) => f.seen.map((input) => input.agent.name);
  const reasons = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (await viewOf(f)).rounds.map((round) => round.selection?.reason);

  it('gives a new question to whoever has not spoken, and a follow-up to the last speaker', async () => {
    const f = await fixture({ config: duo, selectParticipants: async () => null });
    for (const [command, text] of [
      ['dinner', '저녁 메뉴는 뭐가 좋을까?'],
      ['other', '다른 메뉴는?'],
      ['why', '왜?'],
      ['called', '루나 어떻게 생각해?'],
      ['moon', '달 생각은 어때?'],
    ])
      await f.send(command!, text!).then(() => f.meetings.idle(f.sessionId));
    expect(said(f)).toEqual(['솔', '루나', '루나', '루나', '루나']);
    expect(await reasons(f)).toEqual([
      'rotation',
      'rotation',
      'recent_speaker',
      'addressed',
      'addressed',
    ]);
  });

  it('skips who already spoke when the rotation reaches them', async () => {
    const f = await fixture({ selectParticipants: async () => null });
    for (const [command, text, to] of [
      ['first', 'First topic?'],
      ['second', 'Your view?', 'builder'],
      ['third', 'Another topic?'],
      ['fourth', 'Why?'],
    ])
      await f.send(command!, text!, to ? [to] : undefined).then(() => f.meetings.idle(f.sessionId));
    expect(said(f)).toEqual(['Architect', 'Builder', 'Tester', 'Tester']);
    expect(await reasons(f)).toEqual([
      'rotation',
      'composer_recipients',
      'rotation',
      'recent_speaker',
    ]);
  });

  it('counts a failed answer as a turn so a failing participant does not take every question', async () => {
    const f = await fixture({
      selectParticipants: async () => null,
      onStart: (input) => {
        if (input.agent.name === 'Tester') throw new Error('offline');
      },
    });
    await f.send('first', 'First topic?');
    await f.meetings.idle(f.sessionId);
    await f.send('second', 'Tester, what do you think?');
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds[1]!.answers[0]!.status).toBe('failed');
    await f.send('third', 'Next topic?');
    await f.meetings.idle(f.sessionId);
    expect(said(f)).toEqual(['Architect', 'Tester', 'Builder']);
  });
});

describe('meeting messages', () => {
  it('each participant reuses its own completed context and receives only newly posted messages', async () => {
    const f = await fixture({ persistent: true });
    await f.send('first_context', 'ORIGINAL_MEETING_INPUT');
    await expect
      .poll(async () =>
        (await f.meetings.view(f.sessionId))?.rounds[0]?.answers.every(
          (a) => a.status === 'answered',
        ),
      )
      .toBe(true);
    await f.send('second_context', 'FOLLOW_UP_ONLY');
    await expect
      .poll(async () =>
        (await f.meetings.view(f.sessionId))?.rounds[1]?.answers.every(
          (a) => a.status === 'answered',
        ),
      )
      .toBe(true);
    for (const input of f.seen.slice(0, 3)) expect(brief(input)).toContain('Conversation so far:');
    const second = f.seen.slice(3);
    expect(second).toHaveLength(3);
    for (const input of second) {
      expect(JSON.stringify(input.resumeContext)).toContain('ORIGINAL_MEETING_INPUT');
      expect(brief(input)).toContain('FOLLOW_UP_ONLY');
      expect(brief(input)).not.toContain('ORIGINAL_MEETING_INPUT');
      // a continuation names its content as new, not as the whole conversation.
      expect(brief(input)).toContain('Messages posted since your last reply:');
      expect(brief(input)).not.toContain('Conversation so far:');
      expect(JSON.stringify(input.resumeContext)).toContain(`${input.agent.name} answers`);
      expect(brief(input)).not.toContain(`${input.agent.name} answers`);
    }
  });
  // #205, docs/specs/api-contract.md "산출물 본문 수명": the meeting record and the answer's
  // artifact body both stay after the same participant answers again.
  it('keeps an earlier answer readable after the same participant answers again', async () => {
    let said = 0;
    const f = await fixture({ reply: (input) => `${input.agent.name} answer ${++said}` });
    const answered = (round: number) =>
      expect
        .poll(async () =>
          (await f.meetings.view(f.sessionId))?.rounds[round]?.answers.every(
            (a) => a.status === 'answered',
          ),
        )
        .toBe(true);
    await f.send('first', 'FIRST');
    await answered(0);
    const before = (await f.meetings.view(f.sessionId))!.rounds[0]!.answers;
    await f.send('second', 'SECOND');
    await answered(1);
    const view = (await f.meetings.view(f.sessionId))!;
    const earlier = view.rounds[0]!.answers;
    for (const answer of earlier) {
      const run = (await f.transport.getSnapshot(answer.runId!)).projection;
      const id = run.output!.artifactVersionIds[0]!;
      expect(await f.transport.getArtifactText(answer.runId!, id)).toBe(answer.text);
    }
    expect(earlier.map((a) => a.text)).toEqual(before.map((a) => a.text));
    expect(earlier.every((a) => a.status === 'answered' && /answer \d/.test(a.text ?? ''))).toBe(
      true,
    );
    expect(view.rounds[1]!.answers.every((a) => /answer \d/.test(a.text ?? ''))).toBe(true);
    // The meeting record is not a chat turn: the round prompt is never handed out as one.
    expect(f.coordinator.getConversationTurn(earlier[0]!.runId!)).toBeNull();
  });

  it('keeps only each participant’s latest context when the budget refuses the earlier ones', async () => {
    const m = await answeredTwice();
    for (const runId of m.runs(0)) expect(m.context(runId), runId).toEqual([null, null]);
    for (const runId of m.runs(1)) expect(m.context(runId), runId).not.toContain(null);
  });

  it('asks the budget for an earlier context once a newer answer settles and keeps what it admits', async () => {
    const asked: [string, string, number][] = [];
    const m = await answeredTwice({
      push: () => {},
      admitTierB: (sessionId, runId, bytes) => {
        asked.push([sessionId, runId, bytes]);
        return true;
      },
    });
    for (const runId of m.runs(0)) {
      expect(m.context(runId), runId).not.toContain(null);
      expect(asked).toContainEqual([m.f.sessionId, runId, m.contextBytes(runId)]);
    }
    for (const runId of m.runs(1)) expect(asked.map(([, id]) => id)).not.toContain(runId);
  });

  it('neutral participants carry dinner suggestions into ordinary follow-up questions', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((participant) => ({ ...participant, prompt: '' })),
      },
      reply: () => '김치찌개가 좋겠어요.',
    });
    await f.send('dinner', '오늘 저녁 뭐 먹을까?');
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.minutes).toEqual([]);
    await f.send('why', '왜 그 메뉴를 추천해?', ['builder']);
    await f.meetings.idle(f.sessionId);
    const input = f.seen.at(-1)!;
    expect(input.agent.name).toBe('Builder');
    expect(brief(input)).toContain('오늘 저녁 뭐 먹을까?');
    expect(brief(input)).toContain('김치찌개가 좋겠어요.');
    expect(brief(input)).toContain('왜 그 메뉴를 추천해?');
    const count = f.seen.length;
    await f.meetings.view(f.sessionId);
    expect(f.seen).toHaveLength(count);
    expect((await f.meetings.view(f.sessionId))!.minutes).toEqual([]);
  });

  it('independent replies share a snapshot and command replay does not duplicate their starts', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({
      onStart: async () => {
        await held;
      },
    });
    try {
      expect(await f.send('c1', '니들 배고프냐')).toMatchObject({ ok: true });
      expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Builder', 'Tester']);
      const waiting = (await f.meetings.view(f.sessionId))!.rounds[0]!;
      expect(waiting.active).toBe(true);
      expect(waiting.answers.map((item) => item.status)).toEqual(['running', 'running', 'running']);
      expect(waiting.answers.slice(1).every((item) => item.runId !== null)).toBe(true);
      expect(await f.send('c1', '니들 배고프냐')).toMatchObject({ ok: true });
      expect(f.seen).toHaveLength(3);
    } finally {
      release();
    }
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Builder', 'Tester']);
    expect(brief(f.seen[0]!)).not.toContain('Builder answers');
    expect(brief(f.seen[1]!)).not.toContain('Architect answers');
    expect(brief(f.seen[1]!)).not.toContain('Tester answers');
    expect(brief(f.seen[2]!)).not.toContain('Architect answers');
    expect(brief(f.seen[2]!)).not.toContain('Builder answers');
    expect(new Set(f.seen.map(brief)).size).toBe(1);
    for (const input of f.seen) {
      expect(input.agent.allowedWorkTools).toEqual([]);
      expect(input.agent.allowedCollaborationTools).toEqual([]);
    }
    const first = (await f.meetings.view(f.sessionId))!.rounds[0]!;
    expect(first.answers.map((item) => item.status)).toEqual(['answered', 'answered', 'answered']);
  });

  it('shuffles each message once and keeps the saved order on replay and reopen', async () => {
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(0.999);
    const f = await fixture({ random });
    await f.send('c1', 'First');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Builder', 'Tester', 'Architect']);
    const first = (await f.meetings.view(f.sessionId))!.rounds[0]!;
    expect(first.participantIds).toEqual(['builder', 'tester', 'architect']);
    expect(await f.send('c1', 'First')).toMatchObject({ ok: true, roundId: first.roundId });
    expect((await f.service().view(f.sessionId))!.rounds[0]!.participantIds).toEqual(
      first.participantIds,
    );
    expect(random).toHaveBeenCalledTimes(2);
    expect(f.seen).toHaveLength(3);
    await f.send('c2', 'Second');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.slice(3).map((input) => input.agent.name)).toEqual([
      'Architect',
      'Builder',
      'Tester',
    ]);
    expect(random).toHaveBeenCalledTimes(4);
  });

  it('only the speaking participant receives its role instructions', async () => {
    const f = await fixture();
    await f.send('c1', 'How are you?');
    await f.meetings.idle(f.sessionId);
    for (const input of f.seen) {
      const own = CONFIG.participants.find((participant) => participant.name === input.agent.name)!;
      expect(input.agent.prompt).toContain(own.prompt);
      for (const other of CONFIG.participants.filter((participant) => participant !== own)) {
        expect(brief(input)).not.toContain(other.prompt);
        expect(input.agent.prompt).not.toContain(other.prompt);
      }
    }
  });

  it('stopping the independent batch cancels every started reply', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held });
    await f.send('c1', 'Pause before anyone else speaks');
    const id = (await f.meetings.view(f.sessionId))!.rounds[0]!.roundId;
    await f.meetings.stop(f.sessionId, id);
    release();
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(3);
    const after = (await f.meetings.view(f.sessionId))!.rounds[0]!;
    expect(after.answers.map((item) => item.status)).toEqual(['stopped', 'stopped', 'stopped']);
    expect(after.active).toBe(false);
  });

  it('reopening pending speakers after restart never calls them automatically', async () => {
    const f = await fixture();
    await f.send('c1', 'Saved conversation');
    await f.meetings.idle(f.sessionId);
    const session = (await f.repository.getSession(f.sessionId))!;
    const first = session.meeting!.rounds[0]!;
    await f.repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      meeting: {
        ...session.meeting!,
        rounds: [
          {
            ...first,
            answers: first.answers.map((answer, index) =>
              index === 0
                ? answer
                : {
                    ...answer,
                    state: 'queued',
                    runId: null,
                  },
            ),
          },
        ],
      },
    });
    const reopened = await f.service().view(f.sessionId);
    expect(reopened!.rounds[0]!.answers.map((answer) => answer.status)).toEqual([
      'answered',
      'not_started',
      'not_started',
    ]);
    expect(reopened!.rounds[0]!.active).toBe(false);
    expect(f.seen).toHaveLength(3);
  });

  it.each([
    '@src/app.ts:L1-L3을 확인해 주세요',
    '@src/app.ts:L1, @src/other.ts:L2 check',
    'Check @src/app.ts:L1.',
    'Check (@src/app.ts:L1) please',
    '@"my file.ts":L2-L4에서 확인',
    'Check @builder.ts:L1.',
    '@src/@scope/builder.ts:L1을 확인해 주세요',
    '(@"src/@architect file.ts":L4-L7)를 확인',
  ])('keeps the whole team when a reference touches prose: %s', async (message) => {
    const f = await fixture();
    expect(await f.send('reference', message)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))?.rounds[0]).toMatchObject({
      message,
      kind: 'all',
      participantIds: ['architect', 'builder', 'tester'],
    });
  });

  it('keeps file line references in the message without addressing a participant', async () => {
    const f = await fixture();
    const text = '(@builder.ts:L1), @"src/a @tester.ts":L2-L4에서 @architect review this';
    expect(await f.send('file', text)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    const view = await f.meetings.view(f.sessionId);
    expect(view?.rounds[0]).toMatchObject({ message: text, participantIds: ['architect'] });
    expect(await f.send('address', '@main.ts:L1 Builder, what do you think?')).toMatchObject({
      ok: true,
    });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))?.rounds[1]?.participantIds).toEqual(['builder']);
    expect(await f.send('unknown', '@nobody please check @main.ts:L1')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('reads no mention in a quoted record, and still sends it to the chosen participant', async () => {
    const f = await fixture();
    const text = 'Result: moved to @tanstack/react-router. @Tester was not asked.';
    expect(await f.send('typed', text)).toMatchObject({ ok: false, error: 'invalid' });
    expect(
      await f.meetings.send(
        f.sessionId,
        { kind: 'message', commandId: 'quoted', mode: 'mock', text, mentions: ['architect'] },
        { quotedText: true },
      ),
    ).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))?.rounds[0]).toMatchObject({
      message: text,
      participantIds: ['architect'],
    });
  });

  it('checks the addressee immediately before a parenthesized file reference', async () => {
    const f = await fixture();
    const message = '@architect(@builder.ts:L1) 이 부분을 확인해 주세요';
    expect(await f.send('adjacent', message)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))?.rounds[0]).toMatchObject({
      message,
      kind: 'mention',
      participantIds: ['architect'],
    });
    expect(await f.send('unknown', '@nobody(@builder.ts:L1) 확인')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('@mentions narrow a round, and the secretary is called on its own', async () => {
    const f = await fixture();
    await f.send('c1', '@builder how long would it take?');
    await f.meetings.idle(f.sessionId);
    await f.send('c2', 'And the risks?', ['tester']);
    await f.meetings.idle(f.sessionId);
    await f.send('c3', '@비서 summarise please');
    await f.meetings.idle(f.sessionId);
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds.map((round) => [round.kind, round.participantIds])).toEqual([
      ['mention', ['builder']],
      ['mention', ['tester']],
      ['secretary', [SECRETARY_ID]],
    ]);
    const secretary = f.seen.at(-1)!;
    expect(secretary.modelProfile).toBe('model-b');
    expect(secretary.agent.prompt).toMatch(/do not give opinions/i);
    expect(await f.send('c4', '@secretary and @builder together?')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('the secretary answers to the name it was given, and to its old callings', async () => {
    const f = await fixture({
      config: { ...CONFIG, secretary: { ...CONFIG.secretary, name: '코리' } },
    });
    await f.send('c1', '@builder how long would it take?');
    await f.meetings.idle(f.sessionId);
    for (const [id, text] of [
      ['c2', '@코리 정리해 줘'],
      ['c3', '@비서 다시'],
    ] as const) {
      await f.send(id, text);
      await f.meetings.idle(f.sessionId);
    }
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds.map((round) => round.kind)).toEqual(['mention', 'secretary', 'secretary']);
    expect(f.seen.at(-1)!.agent).toMatchObject({ name: '코리', allowedWorkTools: [] });
  });

  it('legacy reply requests preserve context without a two-reply product limit', async () => {
    const f = await fixture();
    expect(await f.rebut('r0')).toMatchObject({ ok: false, error: 'invalid' });
    await f.send('c1', 'Monolith or services?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rebuttal).toEqual({
      basedOnRoundId: (await f.meetings.view(f.sessionId))!.rounds[0]!.roundId,
      rebuttalNo: 1,
    });
    expect(await f.rebut('r1')).toMatchObject({ ok: true, outcome: 'started' });
    await f.meetings.idle(f.sessionId);
    const rebuttal = f.seen.slice(2);
    expect(rebuttal.map((input) => input.agent.name)).toEqual(['Architect', 'Builder']);
    for (const input of rebuttal) {
      expect(brief(input)).toContain('Architect answers');
      expect(brief(input)).toContain('Builder answers');
      expect(brief(input)).toMatch(/respond.*messages/i);
    }
    expect(await f.rebut('r2', ['builder'])).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(await f.rebut('r3')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds.slice(1).map((round) => round.selection)).toEqual(
      Array(3).fill({ strategy: 'explicit', reason: 'rebuttal' }),
    );
    expect(
      view.rounds.map((round) => [round.kind, round.rebuttalNo, round.participantIds]),
    ).toEqual([
      ['mention', null, ['architect', 'builder']],
      ['rebuttal', 1, ['architect', 'builder']],
      ['rebuttal', 2, ['builder']],
      ['rebuttal', 3, ['builder']],
    ]);
    expect(view.rebuttal?.rebuttalNo).toBe(4);
  });

  it('agent mentions call the named participant, including a previous speaker, once per posted answer', async () => {
    let architectReplies = 0;
    const f = await fixture({
      reply: (input) =>
        input.agent.name === 'Architect'
          ? ++architectReplies === 1
            ? '@Tester what do you think? @Tester'
            : 'Agreed.'
          : '@Architect I prefer soup. @Unknown @Tester @비서',
    });
    const first = await f.send('c1', 'Pick dinner', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Tester', 'Architect']);
    expect(brief(f.seen[1]!)).toContain('@Tester what do you think?');
    expect(brief(f.seen[2]!)).toContain('I prefer soup.');
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds[1]).toMatchObject({
      message: null,
      replyTo: { roundId: view.rounds[0]!.roundId, participantId: 'architect' },
    });
    expect(view.minutes).toEqual([]);
    expect(await f.send('c1', 'Pick dinner', ['architect'])).toEqual(first);
    await f.service().view(f.sessionId);
    expect(f.seen).toHaveLength(3);
  });

  it('a posted mention follows the independent batch as a separate sequential response', async () => {
    const f = await fixture({
      reply: (input) =>
        input.agent.name === 'Architect' ? '@Tester please weigh in.' : 'My opinion.',
    });
    await f.send('c1', 'Dinner?');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual([
      'Architect',
      'Builder',
      'Tester',
      'Tester',
    ]);
    expect(brief(f.seen[3]!)).toContain('@Tester please weigh in.');
    expect(brief(f.seen[3]!)).toContain('My opinion.');
  });

  it('a formatted mention still addresses the named participant', async () => {
    const f = await fixture({
      reply: (input) => (input.agent.name === 'Architect' ? '**@Tester**, do you agree?' : 'Yes.'),
    });
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Tester']);
  });

  it('plain names, quoted tags, code and self tags do not call participants or the secretary', async () => {
    const f = await fixture({
      reply: () => 'Tester could help. @Architect @비서 @Unknown\n> @Tester quoted\n`@Builder`',
    });
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(1);
  });

  it('multiple human messages post immediately and replace unstarted replies after the current speaker finishes', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held, reply: () => 'I heard you.' });
    try {
      await f.send('c1', 'first question');
      expect(await f.send('c2', 'second question')).toMatchObject({ ok: true, outcome: 'started' });
      expect(await f.send('c3', 'third question', ['builder'])).toMatchObject({ ok: true });
      expect(await f.send('c3', 'third question', ['builder'])).toMatchObject({ ok: true });
      const pending = (await f.meetings.view(f.sessionId))!;
      expect(pending.rounds.map((round) => round.message)).toEqual([
        'first question',
        'second question',
        'third question',
      ]);
      expect(pending.queued).toBeNull();
      expect(f.seen).toHaveLength(3);
    } finally {
      release();
    }
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual([
      'Architect',
      'Builder',
      'Tester',
      'Builder',
    ]);
    expect(brief(f.seen[3]!)).toContain('second question');
    expect(brief(f.seen[3]!)).toContain('third question');
    expect(brief(f.seen[3]!)).toContain('I heard you.');
  });

  it('a new human message supersedes late agent mentions and stop cancels pending replies too', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held, reply: () => '@Tester answer me.' });
    await f.send('c1', 'First', ['architect']);
    await f.send('c2', 'Latest', ['builder']);
    const current = (await f.meetings.view(f.sessionId))!;
    await f.meetings.stop(f.sessionId, current.rounds[0]!.roundId);
    release();
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(1);
    expect((await f.meetings.view(f.sessionId))!.rounds.every((round) => !round.active)).toBe(true);
  });

  it('a late mention yields to newer human input, and a stale stop cannot cancel that input', async () => {
    let release!: () => void;
    let releaseBuilder!: () => void;
    const architect = new Promise<void>((resolve) => {
      release = resolve;
    });
    const builder = new Promise<void>((resolve) => {
      releaseBuilder = resolve;
    });
    const f = await fixture({
      onStart: (input) => (input.agent.name === 'Architect' ? architect : builder),
      reply: (input) =>
        input.agent.name === 'Architect' ? '@Tester please respond.' : 'New message received.',
    });
    try {
      await f.send('c1', 'First', ['architect']);
      const first = (await f.meetings.view(f.sessionId))!.rounds[0]!;
      await f.send('c2', 'Latest', ['builder']);
      release();
      await vi.waitFor(() => expect(f.seen).toHaveLength(2));
      expect(f.seen[1]!.agent.name).toBe('Builder');
      await f.meetings.stop(f.sessionId, first.roundId);
      expect((await f.meetings.view(f.sessionId))!.rounds[1]!.active).toBe(true);
    } finally {
      release();
      releaseBuilder();
    }
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(2);
    expect((await f.meetings.view(f.sessionId))!.rounds[1]!.answers[0]!.status).toBe('answered');
  });

  it('stopping a round cancels every answer, keeps what arrived, and a late answer stays out', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({
      onStart: async (input) => {
        if (input.agent.name === 'Builder') await held;
      },
    });
    await f.send('c1', 'question');
    await vi.waitFor(async () =>
      expect(
        (await f.meetings.view(f.sessionId))!.rounds[0]!.answers.find(
          (a) => a.participantId === 'architect',
        )?.status,
      ).toBe('answered'),
    );
    const roundId = (await f.meetings.view(f.sessionId))!.rounds[0]!.roundId;
    expect(await f.meetings.stop(f.sessionId, roundId)).toMatchObject({ ok: true });
    release();
    await f.meetings.idle(f.sessionId);
    const round = (await f.meetings.view(f.sessionId))!.rounds[0]!;
    expect(round.stoppedAt).not.toBeNull();
    expect(round.active).toBe(false);
    expect(round.answers.find((a) => a.participantId === 'architect')).toMatchObject({
      status: 'answered',
      text: 'Architect answers',
    });
    expect(round.answers.find((a) => a.participantId === 'builder')?.status).toBe('stopped');
    expect(round.answers.find((a) => a.participantId === 'builder')?.text).toBeNull();
  });

  it('a failed participant shows as failed, the rest answer, and nothing retries', async () => {
    const f = await fixture({
      onStart: (input) => {
        if (input.agent.name === 'Builder') throw new Error('HTTP 500: provider unavailable');
      },
    });
    await f.send('c1', 'question');
    await f.meetings.idle(f.sessionId);
    const round = (await f.meetings.view(f.sessionId))!.rounds[0]!;
    expect(round.answers.map((a) => a.status)).toEqual(['answered', 'failed', 'answered']);
    expect(round.answers.find((answer) => answer.status === 'failed')?.detail).toContain(
      'HTTP 500: provider unavailable',
    );
    expect(f.seen).toHaveLength(3);
  });

  it('reopening only reads; a waiting message left by a restart needs the person to send it', async () => {
    const f = await fixture();
    await f.send('c1', 'first');
    await f.meetings.idle(f.sessionId);
    const runs = (await f.coordinator.listRuns()).length;
    const session = (await f.repository.getSession(f.sessionId))!;
    // A restart left a message waiting: storage has it, no service is driving it.
    await f.repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      meeting: {
        ...session.meeting!,
        queued: { commandId: 'waiting', mode: 'mock', text: 'left over', mentions: [] },
      },
    });
    const restarted = f.service();
    const reopened = (await restarted.view(f.sessionId))!;
    expect(reopened.rounds).toHaveLength(1);
    expect(reopened.queued?.text).toBe('left over');
    expect((await f.coordinator.listRuns()).length).toBe(runs);
    expect(await restarted.sendQueued(f.sessionId)).toMatchObject({ ok: true, outcome: 'started' });
    await restarted.idle(f.sessionId);
    const after = (await restarted.view(f.sessionId))!;
    expect(after.rounds.map((round) => round.message)).toEqual(['first', 'left over']);
    expect(after.queued).toBeNull();
  });

  it('the same message command again returns the same round without new answers', async () => {
    const f = await fixture();
    const first = await f.send('c1', 'question');
    await f.meetings.idle(f.sessionId);
    const again = await f.send('c1', 'question');
    expect(again).toMatchObject({
      ok: true,
      outcome: 'started',
      roundId: (first as { roundId: string }).roundId,
    });
    expect(f.seen).toHaveLength(3);
    expect(await f.send('c1', 'a different question')).toMatchObject({
      ok: false,
      error: 'conflict',
    });
  });

  it('keeps folderless ACP participants able to consult read-only sources without granting access to project tools', () => {
    const config = {
      ...CONFIG,
      participants: CONFIG.participants.map((p) =>
        p.participantId === 'builder' ? { ...p, externalAgent: { agentId: 'external_one' } } : p,
      ),
    };
    const role = meetingAnswer(config, 'builder', 'brief', false, [], true).main;
    expect(role.allowedWorkTools).toEqual([]);
    expect(role.prompt).toContain('Do not inspect local files');
    expect(role.prompt).not.toContain('Do not use tools');
  });

  it('a meeting origin cannot lift limits from a Run with tools or from another session', async () => {
    const f = await fixture();
    const answer = meetingAnswer(CONFIG, 'builder', 'brief');
    const start = (commandId: string, change: Partial<StartRunRequest>) =>
      f.transport.startRun({
        schemaVersion: '0.1',
        commandId,
        ...answer,
        mode: 'mock',
        sessionId: f.sessionId,
        meeting: { sessionId: f.sessionId, roundId: 'round_x', participantId: 'builder' },
        ...change,
      });
    const refusedChanges: [string, Partial<StartRunRequest>][] = [
      ['files', { main: { ...answer.main, allowedWorkTools: ['read_file'] } }],
      ['consultations', { advisor: { ...answer.main, name: 'Advisor', outputContract: 'notes' } }],
      ['elsewhere', { sessionId: 'session_other' }],
    ];
    for (const [commandId, change] of refusedChanges) {
      const refused = await start(commandId, change);
      expect(refused.runId).toBeNull();
      expect(refused.receipt.error?.code).toBe('CAPABILITY_DENIED');
    }
    expect((await start('fine', {})).runId).toBeTruthy();
  });

  it('retries cannot change the participants, mode, or command kind', async () => {
    const f = await fixture();
    await f.send('c1', 'question', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(await f.send('c1', 'question', ['builder'])).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(
      await f.meetings.send(f.sessionId, {
        kind: 'message',
        commandId: 'c1',
        mode: 'live',
        text: 'question',
        mentions: ['architect'],
      }),
    ).toMatchObject({ ok: false, error: 'conflict' });
    await f.rebut('r1', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(await f.rebut('r1', ['builder'])).toMatchObject({ ok: false, error: 'conflict' });
    expect(f.seen).toHaveLength(2);
  });

  it('typed mentions match multiword participant names and do not treat email addresses as mentions', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((participant) =>
          participant.participantId === 'architect'
            ? { ...participant, name: 'Lead Architect' }
            : participant,
        ),
      },
    });
    await f.send('c1', '@Lead Architect, check this.');
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[0]!.participantIds).toEqual(['architect']);
    await f.send('c2', 'Send mail to support@builder');
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[1]!.participantIds).toEqual([
      'architect',
      'builder',
      'tester',
    ]);
    expect(await f.send('c3', '@Nobody please answer')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('resolves an @alias with the same case and boundary rules as a display name', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'builder' ? { ...person, aliases: ['빌더', 'Maker'] } : person,
        ),
      },
    });
    expect(await f.send('alias', '@maker, please look.')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[0]).toMatchObject({
      kind: 'mention',
      participantIds: ['builder'],
    });
    expect(await f.send('korean', '@빌더 확인해 줘')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[1]!.participantIds).toEqual(['builder']);
    expect(await f.send('both', '@Architect and @maker.')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[2]!.participantIds).toEqual([
      'architect',
      'builder',
    ]);
    expect(await f.send('prefix', '@Makerly please')).toMatchObject({
      ok: false,
      error: 'invalid',
    });
  });

  it('an agent @alias asks that participant to reply', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'tester' ? { ...person, aliases: ['Checker'] } : person,
        ),
      },
      reply: (input) => (input.agent.name === 'Architect' ? '@checker please look.' : 'Looking.'),
    });
    await f.send('c1', 'Review this', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Tester']);
  });

  it('does not treat a role label as an @mention', async () => {
    const f = await fixture({
      config: {
        ...CONFIG,
        participants: CONFIG.participants.map((person) =>
          person.participantId === 'builder' ? { ...person, role: '구현' } : person,
        ),
      },
    });
    expect(await f.send('role', '@구현 please')).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('keeps a meeting saved without role labels loading and answering', async () => {
    const f = await fixture();
    const session = (await f.repository.getSession(f.sessionId))!;
    expect(session.meeting?.config.participants.every((person) => !('role' in person))).toBe(true);
    const saved = await f.repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      meeting: session.meeting,
    });
    expect(saved.ok).toBe(true);
    await f.send('c1', 'Hello');
    await f.meetings.idle(f.sessionId);
    expect(f.seen.map((input) => input.agent.name)).toEqual(['Architect', 'Builder', 'Tester']);
  });

  it('a waiting message can be edited without starting it, and stale edits cannot replace a later message', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({
      onStart: async (input) => {
        if (brief(input).includes('first question')) await held;
      },
    });
    try {
      await f.send('c1', 'first question');
      const session = (await f.repository.getSession(f.sessionId))!;
      await f.repository.updateSession(f.sessionId, {
        expectedRevision: session.revision,
        meeting: {
          ...session.meeting!,
          queued: { commandId: 'c2', mode: 'mock', text: 'old question', mentions: [] },
        },
      });
      expect(
        await f.meetings.editQueued(f.sessionId, {
          commandId: 'c2',
          mode: 'mock',
          text: '@builder corrected question',
          mentions: [],
        }),
      ).toMatchObject({ ok: true, outcome: 'updated' });
      expect(
        await f.meetings.editQueued(f.sessionId, {
          commandId: 'old-command',
          mode: 'mock',
          text: 'stale edit',
          mentions: [],
        }),
      ).toMatchObject({ ok: false, error: 'conflict' });
      expect(f.seen).toHaveLength(3);
    } finally {
      release();
    }
    await f.meetings.idle(f.sessionId);
    const view = (await f.meetings.view(f.sessionId))!;
    expect(view.rounds[1]).toMatchObject({
      message: '@builder corrected question',
      participantIds: ['builder'],
    });
    expect(f.seen).toHaveLength(4);
  });

  it('a failed answer-record save cancels dispatched runs and reports the storage failure', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held });
    const update = f.repository.updateSession.bind(f.repository);
    vi.spyOn(f.repository, 'updateSession').mockImplementation((sessionId, input) =>
      input.meeting?.rounds.some((round) =>
        round.answers.some((answer) => answer.state === 'started'),
      )
        ? Promise.resolve({ ok: false, error: 'storage_unavailable', message: 'Disk full' })
        : update(sessionId, input),
    );
    try {
      expect(await f.send('c1', 'question')).toMatchObject({
        ok: false,
        error: 'storage_unavailable',
      });
      const runs = await f.coordinator.listRuns();
      expect(runs).toHaveLength(1);
      release();
      await vi.waitFor(async () => {
        for (const run of runs)
          expect((await f.transport.getSnapshot(run.runId)).projection.status).toBe('cancelled');
      });
    } finally {
      release();
    }
  });

  it('an unavailable snapshot cannot start another round while the participant may still be running', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held });
    await f.send('c1', 'first question');
    const snapshot = vi
      .spyOn(f.transport, 'getSnapshot')
      .mockRejectedValue(new Error('Temporarily unavailable'));
    try {
      expect(await f.send('c2', 'second question')).toMatchObject({ ok: true, outcome: 'started' });
      expect((await f.meetings.view(f.sessionId))!.rounds).toHaveLength(2);
      expect(f.seen).toHaveLength(3);
    } finally {
      snapshot.mockRestore();
      release();
    }
    await f.meetings.idle(f.sessionId);
  });

  it('/반론 remains ordinary message text and does not require a prior discussion', async () => {
    const f = await fixture();
    expect(await f.send('r1', '/반론 @Builder 이 의견은 어때?')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds[0]).toMatchObject({
      kind: 'mention',
      message: '/반론 @Builder 이 의견은 어때?',
      rebuttalNo: null,
      participantIds: ['builder'],
    });
  });

  it('selected evidence is captured in every participant input and immutable for retries', async () => {
    const f = await fixture();
    const attachment = createTextAttachment(
      'chosen.txt',
      'text/plain',
      'Only this selected evidence.',
    );
    const request = {
      kind: 'message' as const,
      commandId: 'c1',
      mode: 'mock' as const,
      text: 'Discuss this evidence.',
      attachments: [attachment],
    };
    expect(await f.meetings.send(f.sessionId, request)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    for (const input of f.seen) expect(brief(input)).toContain(attachment.text);
    expect((await f.meetings.view(f.sessionId))!.rounds[0]!.attachments).toEqual([attachment]);
    expect(await f.meetings.send(f.sessionId, { ...request, attachments: [] })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(
      await f.meetings.send(f.sessionId, {
        ...request,
        commandId: 'c2',
        attachments: [{ ...attachment, text: 'Changed without rehashing' }],
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    expect(f.seen).toHaveLength(3);
  });

  it('attached images reach every participant of their message and pin it for replays', async () => {
    const image: ImageAttachment = {
      kind: 'image_attachment',
      imageId: 'image_screen',
      name: 'screen.png',
      mime: 'image/png',
      bytes: 3,
      sha256: 'a'.repeat(64),
      width: 1,
      height: 1,
    };
    const f = await fixture({ images: [image] });
    const request = {
      kind: 'message' as const,
      commandId: 'c1',
      mode: 'mock' as const,
      text: 'What do you see?',
      images: [image],
    };
    expect(await f.meetings.send(f.sessionId, request)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(3);
    for (const input of f.seen) {
      expect(input.images).toEqual([{ ...image, data: 'AQID' }]);
      expect(brief(input)).toContain('Attached images: ["screen.png"]');
    }
    const first = (await viewOf(f)).rounds[0]!;
    expect(first.images).toEqual([image]);
    expect(first.answers.map((answer) => answer.status)).toEqual([
      'answered',
      'answered',
      'answered',
    ]);
    expect((await f.service().view(f.sessionId))!.rounds[0]!.images).toEqual([image]);
    expect(await f.meetings.send(f.sessionId, request)).toEqual({
      ok: true,
      outcome: 'started',
      roundId: first.roundId,
    });
    expect(await f.meetings.send(f.sessionId, { ...request, images: [] })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    expect(f.seen).toHaveLength(3);
    await f.send('c2', 'And the next step?');
    await f.meetings.idle(f.sessionId);
    const later = f.seen.slice(3);
    expect(later.length).toBeGreaterThan(0);
    for (const input of later) {
      expect(input.images).toBeUndefined();
      expect(brief(input)).toContain('Attached images: ["screen.png"]');
    }
  });

  it('an image this meeting does not hold refuses each answer instead of sending without it', async () => {
    const f = await fixture({ images: [] });
    expect(
      await f.meetings.send(f.sessionId, {
        kind: 'message',
        commandId: 'c1',
        mode: 'mock',
        text: 'Look at this.',
        images: [
          {
            kind: 'image_attachment',
            imageId: 'image_elsewhere',
            name: 'elsewhere.png',
            mime: 'image/png',
            bytes: 3,
            sha256: 'b'.repeat(64),
            width: 1,
            height: 1,
          },
        ],
      }),
    ).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(0);
    const answers = (await viewOf(f)).rounds[0]!.answers;
    expect(answers.map((answer) => answer.status)).toEqual(['refused', 'refused', 'refused']);
    expect(answers[0]!.detail).toContain('image input is unavailable');
  });

  it('total saved rounds have no meeting usage cap', async () => {
    const f = await fixture();
    const session = (await f.repository.getSession(f.sessionId))!;
    const rounds: MeetingRound[] = Array.from({ length: 1000 }, (_, index) => ({
      roundId: `history_${index}`,
      commandId: `history_command_${index}`,
      mode: 'mock',
      kind: 'all',
      message: 'Recorded question',
      basedOnRoundId: null,
      rebuttalNo: null,
      participantIds: CONFIG.participants.map((participant) => participant.participantId),
      answers: CONFIG.participants.map((participant) => ({
        participantId: participant.participantId,
        state: 'not_started',
        runId: null,
        detail: null,
      })),
      createdAt: f.clock.nowIso(),
      stoppedAt: null,
    }));
    expect(
      await f.repository.updateSession(f.sessionId, {
        expectedRevision: session.revision,
        meeting: { ...session.meeting!, rounds },
      }),
    ).toMatchObject({ ok: true });
    expect(await f.send('next', 'The next question')).toMatchObject({
      ok: true,
      outcome: 'started',
    });
    await f.meetings.idle(f.sessionId);
    expect((await f.meetings.view(f.sessionId))!.rounds).toHaveLength(1001);
    expect(f.seen).toHaveLength(3);
  });
});

it('independent participants start together with the same posted-message snapshot', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture({ onStart: () => held });
  try {
    await f.send('parallel_message', 'Give your independent view.');
    await vi.waitFor(() => expect(f.seen).toHaveLength(3), { timeout: 250 });
    for (const input of f.seen) {
      expect(input.inputs.find((source) => source.name === 'criteria')?.text).toContain(
        `Reply as ${input.agent.name}`,
      );
    }
    const briefs = f.seen.map((input) =>
      input.inputs
        .filter((source) => source.name !== 'criteria')
        .map((source) => source.text)
        .join('\n'),
    );
    expect(briefs[0]).toContain('Give your independent view.');
    expect(new Set(briefs).size).toBe(1);
    expect(briefs[0]).not.toContain('Architect answers');
  } finally {
    release();
    await f.meetings.idle(f.sessionId);
  }
});

it('a parallel answer completing before the first participant still schedules its mention once', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let builderReplies = 0;
  const f = await fixture({
    onStart: (input) => (input.agent.name === 'Architect' ? held : undefined),
    reply: (input) =>
      input.agent.name === 'Builder' && builderReplies++ === 0
        ? '@Tester Please examine this.'
        : `${input.agent.name} done`,
  });
  await f.send('mentions_parallel', 'Compare your views.');
  release();
  await f.meetings.idle(f.sessionId);
  expect(f.seen.filter((input) => input.agent.name === 'Tester')).toHaveLength(2);
  const total = f.seen.length;
  await f.meetings.view(f.sessionId);
  expect(f.seen).toHaveLength(total);
});

describe('meeting mention chain limit', () => {
  /**
   * Architect and Builder call each other until `mentions` of their replies have mentioned
   * someone; Tester only acknowledges.
   */
  const pingPong = (mentions: number, extra: Parameters<typeof fixture>[0] = {}) => {
    let replies = 0;
    return fixture({
      ...extra,
      reply: (input) =>
        input.agent.name === 'Tester'
          ? 'Noted.'
          : ++replies <= mentions
            ? `@${input.agent.name === 'Architect' ? 'Builder' : 'Architect'} your turn.`
            : 'Done.',
    });
  };
  /** Mention rounds after the person's last message. */
  const chainAfterLastMessage = (view: MeetingView) => {
    const last = view.rounds.findLastIndex((round) => round.message !== null);
    return view.rounds
      .slice(last + 1)
      .filter((round) => round.kind === 'mention' && round.message === null).length;
  };
  /** Where a chain stopped at its limit, and whose mentions it did not follow. */
  const stops = (view: MeetingView) =>
    view.rounds.flatMap((round) =>
      round.chainLimit ? [{ roundId: round.roundId, ...round.chainLimit }] : [],
    );
  /** The rounds a message carried on: mention rounds answering a source before it. */
  const carried = (view: MeetingView, message: string) => {
    const at = view.rounds.findIndex((round) => round.message === message);
    return view.rounds
      .slice(at + 1)
      .filter((round) => {
        const source = view.rounds.findIndex((item) => item.roundId === round.replyTo?.roundId);
        return source !== -1 && source < at;
      })
      .map((round) => ({ participantIds: round.participantIds, replyTo: round.replyTo }));
  };

  it('stops before the ninth mention response without asking, and its reason stays after a restart', async () => {
    const f = await pingPong(100);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(9);
    const view = await viewOf(f);
    expect(MeetingView.safeParse(view).success).toBe(true);
    expect(view.rounds).toHaveLength(9);
    expect(chainAfterLastMessage(view)).toBe(8);
    expect(stops(view)).toEqual([{ roundId: view.rounds[8]?.roundId, participantId: 'architect' }]);
    expect(view).not.toHaveProperty('hold');
    expect(view.rounds.every((round) => !round.active)).toBe(true);
    const reopened = await viewOf({ meetings: f.service(), sessionId: f.sessionId });
    expect(stops(reopened)).toEqual(stops(view));
    expect(f.seen).toHaveLength(9);
  });

  it('records nothing while a chain stays at eight mention responses or fewer', async () => {
    for (const [mentions, runs] of [
      [8, 9],
      [7, 8],
    ] as const) {
      const f = await pingPong(mentions);
      await f.send('c1', 'Go', ['architect']);
      await f.meetings.idle(f.sessionId);
      expect(f.seen).toHaveLength(runs);
      const view = await viewOf(f);
      expect(stops(view)).toEqual([]);
      expect(chainAfterLastMessage(view)).toBe(mentions);
    }
  });

  it('the person’s next message is answered, carries the held mention on, and the chain counts again from it', async () => {
    const f = await pingPong(100);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    const held = await viewOf(f);
    const first = stops(held);
    const sent = await f.send('c2', 'Keep going', ['architect']);
    expect(sent).toMatchObject({ ok: true, outcome: 'started', roundId: expect.any(String) });
    const posted = await viewOf(f);
    expect(posted.rounds[9]).toMatchObject({
      roundId: sent.ok ? sent.roundId : '',
      message: 'Keep going',
      participantIds: ['architect'],
    });
    expect(carried(posted, 'Keep going')).toEqual([
      {
        participantIds: ['builder'],
        replyTo: { roundId: held.rounds[8]?.roundId, participantId: 'architect' },
      },
    ]);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(18);
    expect(f.seen[9]?.agent.name).toBe('Architect');
    const view = await viewOf(f);
    const resumed = view.rounds[10];
    const input = f.seen.find((item) => item.runId === resumed?.answers[0]?.runId);
    expect(input?.agent.name).toBe('Builder');
    expect(brief(input)).toContain('@Builder your turn.');
    expect(brief(input)).toContain('Keep going');
    expect(chainAfterLastMessage(view)).toBe(8);
    // The first stop keeps its reason; the chain from the message stops again, later.
    expect(stops(view)[0]).toEqual(first[0]);
    expect(stops(view)).toHaveLength(2);
    expect(
      view.rounds.findIndex((round) => round.roundId === stops(view)[1]?.roundId),
    ).toBeGreaterThan(9);
  });

  it('the next message carries on every mention the stopped chain left, earlier ones too', async () => {
    let replies = 0;
    const f = await fixture({
      reply: (input) => {
        replies++;
        if (input.agent.name === 'Tester') return '@Architect from Tester.';
        if (replies === 1) return '@Builder @Tester what do you think?';
        return replies <= 10
          ? `@${input.agent.name === 'Architect' ? 'Builder' : 'Architect'} your turn.`
          : 'Done.';
      },
    });
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    const held = await viewOf(f);
    // Tester waited in the first mention round and answered only after the stop.
    expect(f.seen.map((input) => input.agent.name).at(-1)).toBe('Tester');
    expect(f.seen).toHaveLength(10);
    const first = held.rounds[1];
    expect(first?.participantIds).toEqual(['builder', 'tester']);
    // A later source does not add a second stop.
    expect(stops(held)).toEqual([{ roundId: held.rounds[8]?.roundId, participantId: 'architect' }]);
    expect(held.rounds).toHaveLength(9);
    expect(await f.send('c2', 'Carry on', ['tester'])).toMatchObject({
      ok: true,
      outcome: 'started',
    });
    expect(carried(await viewOf(f), 'Carry on')).toEqual([
      {
        participantIds: ['architect'],
        replyTo: { roundId: first?.roundId, participantId: 'tester' },
      },
      {
        participantIds: ['builder'],
        replyTo: { roundId: held.rounds[8]?.roundId, participantId: 'architect' },
      },
    ]);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(
      view.rounds.every((round) => round.answers.every((answer) => answer.status === 'answered')),
    ).toBe(true);
    expect(f.seen).toHaveLength(14);
  });

  it('a legacy rebuttal round does not count toward the chain', async () => {
    let mentions = 7;
    let replies = 0;
    const f = await fixture({
      reply: (input) =>
        ++replies <= mentions
          ? `@${input.agent.name === 'Architect' ? 'Builder' : 'Architect'} your turn.`
          : 'Done.',
    });
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(8);
    mentions = 100;
    expect(await f.rebut('r1')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.rounds.filter((round) => round.kind === 'rebuttal')).toHaveLength(1);
    expect(chainAfterLastMessage(view)).toBe(8);
    expect(f.seen).toHaveLength(10);
    expect(stops(view).map((stop) => stop.roundId)).toEqual([view.rounds.at(-1)?.roundId]);
  });

  it('a late stop of an earlier finished message still leaves the held mentions to the next message', async () => {
    const f = await pingPong(100);
    await f.send('c0', 'Hello', ['tester']);
    await f.meetings.idle(f.sessionId);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    const held = await viewOf(f);
    expect(stops(held)).toHaveLength(1);
    expect(await f.meetings.stop(f.sessionId, held.rounds[0]?.roundId ?? '')).toMatchObject({
      ok: true,
    });
    await f.send('c2', 'Again', ['tester']);
    expect(carried(await viewOf(f), 'Again')).toEqual([
      {
        participantIds: ['builder'],
        replyTo: { roundId: held.rounds[9]?.roundId, participantId: 'architect' },
      },
    ]);
    await f.meetings.idle(f.sessionId);
  });

  it('a stop of the stopped chain: the next message carries nothing on, and the reason stays', async () => {
    const f = await pingPong(100);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    const held = await viewOf(f);
    const first = stops(held);
    expect(first).toHaveLength(1);
    expect(await f.meetings.stop(f.sessionId, first[0]?.roundId ?? '')).toMatchObject({
      ok: true,
    });
    await f.send('c2', 'New topic', ['tester']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(carried(view, 'New topic')).toEqual([]);
    expect(stops(view)).toEqual(first);
    expect(f.seen).toHaveLength(10);
  });

  it('the same message sent again carries the held mentions on only once', async () => {
    const f = await pingPong(100);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    const first = await f.send('c2', 'Keep going', ['architect']);
    const posted = await viewOf(f);
    expect(await f.send('c2', 'Keep going', ['architect'])).toEqual(first);
    expect(carried(await viewOf(f), 'Keep going')).toEqual(carried(posted, 'Keep going'));
    await f.meetings.idle(f.sessionId);
    expect(carried(await viewOf(f), 'Keep going')).toHaveLength(1);
    expect(f.seen).toHaveLength(18);
  });

  it('a message with no stopped chain carries nothing on', async () => {
    const f = await pingPong(2);
    await f.send('c1', 'Go', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(3);
    await f.send('c2', 'Next', ['tester']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(carried(view, 'Next')).toEqual([]);
    expect(stops(view)).toEqual([]);
    expect(f.seen).toHaveLength(4);
  });
});

describe('one collaborative answer', () => {
  const request = {
    kind: 'message',
    mode: 'mock',
    commandId: 'collaborate',
    collaboration: 'verify',
    text: 'Ship now?',
    attachments: [createTextAttachment('log.txt', 'text/plain', 'Build passed. Tests pending.')],
  } as const;
  const send = (f: Awaited<ReturnType<typeof fixture>>) =>
    f.meetings.send(f.sessionId, { ...request, attachments: [...request.attachments] });

  it('waits for both batches, filters repeated reviews and checks quoted evidence before display', async () => {
    const f = await fixture({
      selectParticipants: async () => ['tester'],
      reply: (input) => {
        if (input.agent.name === 'Secretary')
          return JSON.stringify({
            conclusion: 'Wait for tests.',
            evidence: [
              { source: 'log.txt', quote: 'Build passed.' },
              { source: 'log.txt', quote: 'All tests passed.' },
            ],
            dissent: Array.from({ length: 2 }, () => ({
              issue: 'Timing',
              positions: [
                {
                  stance: 'Ship today',
                  sources: [{ roundId: 'round_1', participantId: 'builder', quote: 'Ship today' }],
                },
                {
                  stance: 'Wait',
                  sources: [{ roundId: 'round_1', participantId: 'architect', quote: 'Wait.' }],
                },
              ],
            })),
            unverified: ['Test outcome'],
          });
        if (input.agent.prompt.includes('NO_CHANGE'))
          return input.agent.name === 'Tester' ? 'NO_CHANGE' : 'Missing regression coverage.';
        return input.agent.name === 'Builder' ? 'Ship today' : 'Wait. @Builder';
      },
    });
    expect(await send(f)).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    const view = MeetingView.parse(await viewOf(f));
    expect(view.rounds.map((r) => r.kind)).toEqual(['all', 'review', 'synthesis']);
    expect(view.minutes).toEqual([]);
    expect(f.seen).toHaveLength(7);
    expect(new Set(f.seen.slice(0, 3).map(brief)).size).toBe(1);
    expect(brief(f.seen[0])).not.toContain('Ship today');
    for (const reviewer of f.seen.slice(3, 6)) {
      expect(brief(reviewer)).toContain('Ship today');
      expect(brief(reviewer)).toContain('Wait. @Builder');
      expect(brief(reviewer)).not.toContain('Missing regression coverage.');
    }
    const synthesis = brief(f.seen.at(-1));
    expect(synthesis.match(/Missing regression coverage/g)).toHaveLength(1);
    expect(synthesis).not.toContain('NO_CHANGE');
    expect(view.rounds[2]?.answers).toMatchObject([
      {
        text: 'Wait for tests.',
        verification: {
          evidence: [{ source: 'log.txt', quote: 'Build passed.' }],
          dissent: [
            {
              issue: 'Timing',
              positions: [
                {
                  stance: 'Ship today',
                  sources: [{ roundId: 'round_1', participantId: 'builder', quote: 'Ship today' }],
                },
                {
                  stance: 'Wait',
                  sources: [{ roundId: 'round_1', participantId: 'architect', quote: 'Wait.' }],
                },
              ],
            },
          ],
          unverified: ['Test outcome', 'All tests passed.'],
        },
      },
    ]);
    expect(await send(f)).toMatchObject({ ok: true });
    expect(await f.send(request.commandId, request.text)).toMatchObject({ error: 'conflict' });
    expect(f.seen).toHaveLength(7);
  });

  it('keeps the real caveat but not a reviewer’s unsupported claim that another participant omitted it', async () => {
    const original = '행사일과 현재 시각이 없어 지금 신청이 가능한지는 확인할 수 없습니다.';
    const missed = '두 답변 모두 마감 여부를 다루지 않았습니다.';
    const addition = '18명이 언제 기준인지 알 수 없습니다.';
    const reviewer = { roundId: 'round_2', participantId: 'builder' };
    const f = await fixture({
      reply: (input) => {
        if (input.agent.name === 'Secretary')
          return JSON.stringify({
            conclusion: '문서 기준으로 6석이 남습니다.',
            evidence: [],
            dissent: [
              {
                issue: '마감 누락',
                positions: [
                  { stance: missed, sources: [{ ...reviewer, quote: missed }] },
                  {
                    stance: '접수 가능',
                    sources: [
                      { roundId: 'round_1', participantId: 'architect', quote: '현재도 신청 가능' },
                    ],
                  },
                ],
              },
              {
                issue: '마감 누락',
                positions: [
                  { stance: missed, sources: [{ ...reviewer, quote: missed }] },
                  { stance: '반대', sources: [{ ...reviewer, quote: addition }] },
                ],
              },
              'Other people missed it',
            ],
            unverified: [
              {
                text: '신청 마감 시점',
                sources: [{ roundId: 'round_1', participantId: 'architect', quote: original }],
              },
              {
                text: addition,
                sources: [
                  { ...reviewer, quote: addition },
                  { ...reviewer, quote: 'not found' },
                ],
              },
            ],
          });
        if (input.agent.prompt.includes('NO_CHANGE'))
          return input.agent.name === 'Builder' ? missed + ' ' + addition : 'NO_CHANGE';
        return input.agent.name === 'Architect' ? original : '6석이 남습니다.';
      },
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    const answer = MeetingView.parse(await viewOf(f)).rounds[2]!.answers[0]!;
    expect(answer).toMatchObject({
      status: 'answered',
      verification: {
        dissent: [],
        incomplete: true,
        unverified: [
          { text: '신청 마감 시점', sources: [{ participantId: 'architect', quote: original }] },
          { text: addition, sources: [{ ...reviewer, quote: addition }] },
        ],
      },
    });
    expect(JSON.stringify(answer)).not.toContain(missed);
    expect(brief(f.seen.at(-1))).toContain(missed);
  });

  it('retains opposing primary sources, normalizes their quotes and rejects unrelated rounds, silence and malformed sources', async () => {
    const first = { roundId: 'round_1', participantId: 'architect', quote: '배포 가능' };
    const other = { roundId: 'round_2', participantId: 'builder', quote: '테스트가 필요합니다.' };
    const f = await fixture({
      reply: (input) => {
        if (input.agent.name === 'Secretary')
          return JSON.stringify({
            conclusion: '현 상태에서 배포는 보류합니다.',
            evidence: [],
            dissent: [
              {
                issue: '지금 배포할 수 있나',
                positions: [
                  {
                    stance: '가능',
                    sources: [first, first, { ...first, roundId: 'round_previous' }, null],
                  },
                  {
                    stance: '보류',
                    sources: [
                      other,
                      { ...other, participantId: 'tester', quote: 'NO_CHANGE' },
                      { ...other, participantId: 'secretary' },
                    ],
                  },
                ],
              },
            ],
            unverified: [],
          });
        if (input.agent.prompt.includes('NO_CHANGE'))
          return input.agent.name === 'Builder' ? other.quote : 'NO_CHANGE';
        return input.agent.name === 'Architect' ? '배포   가능'.normalize('NFD') : '추가 확인 중';
      },
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    const restored = await f.service().view(f.sessionId);
    const result = MeetingView.parse(restored).rounds[2]!.answers[0]!;
    expect(result.verification?.dissent).toEqual([
      {
        issue: '지금 배포할 수 있나',
        positions: [
          { stance: '가능', sources: [first] },
          { stance: '보류', sources: [other] },
        ],
      },
    ]);
    expect(brief(f.seen.at(-1))).toContain('participantId=builder');
    const shared = brief(f.seen.at(-1))
      .split('\n')
      .find((line) => line.includes('추가 확인 중'));
    expect(shared).toContain('participantId=builder');
    expect(shared).toContain('participantId=tester');
    await f.send('after', 'Why?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain('지금 배포할 수 있나');
    expect(brief(f.seen.at(-1))).not.toContain('테스트가 필요합니다.');
  });

  it('reads existing plain-text reports without inventing sources even after restarting', async () => {
    const f = await fixture({
      reply: (input) =>
        input.agent.name === 'Secretary'
          ? JSON.stringify({
              conclusion: 'Earlier answer',
              evidence: [],
              dissent: ['Existing difference'],
              unverified: ['Existing gap'],
            })
          : 'Draft',
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    const session = (await f.repository.getSession(f.sessionId))!;
    const legacy = JSON.parse(JSON.stringify(session.meeting));
    delete legacy.rounds[2].reportVersion;
    delete legacy.rounds[2].completion;
    expect(
      await f.repository.updateSession(f.sessionId, {
        meeting: legacy,
        expectedRevision: session.revision,
      }),
    ).toMatchObject({ ok: true });
    const restored = await f.service().view(f.sessionId);
    expect(MeetingView.parse(restored).rounds[2]?.answers[0]).toMatchObject({
      status: 'answered',
      text: 'Earlier answer',
      verification: { dissent: ['Existing difference'], unverified: ['Existing gap'] },
    });
  });

  it('seals early review replies, then restores both measured times without restarting the clock', async () => {
    const gate = new Gate();
    const f = await fixture({
      onStart: (input) =>
        input.agent.name === 'Builder' && input.agent.prompt.includes('NO_CHANGE')
          ? gate.wait()
          : undefined,
    });
    let seenStart: string | undefined;
    try {
      await send(f);
      await vi.waitFor(async () =>
        expect((await viewOf(f)).rounds[1]?.answers[0]?.status).toBe('answered'),
      );
      const answering = (await viewOf(f)).rounds[1]!.answers;
      expect(answering[0]?.text).toBeNull();
      expect(answering[0]?.endedAt).toEqual(expect.any(String));
      seenStart = answering[1]?.startedAt;
      expect(seenStart).toEqual(expect.any(String));
      f.clock.advance(75000);
    } finally {
      gate.open();
      await f.meetings.idle(f.sessionId);
    }
    const review = MeetingView.parse(await f.service().view(f.sessionId)).rounds[1]!;
    expect(review.answers[0]?.text).toContain('Architect answers');
    expect(review.answers[1]?.startedAt).toBe(seenStart);
    expect(Date.parse(review.answers[1]!.endedAt!) - Date.parse(seenStart!)).toBe(75000);
  });

  it('distinguishes a completed review without additions from a claim, including Korean replies', async () => {
    const f = await fixture({
      reply: (input) => {
        if (input.agent.name === 'Secretary')
          return JSON.stringify({
            conclusion: '원래 정원을 적용합니다.',
            evidence: [],
            dissent: [],
            unverified: [
              {
                text: '의견이 없어서 승인 여부 미확인',
                sources: [{ roundId: 'round_2', participantId: 'builder', quote: '변경 없음' }],
              },
            ],
          });
        if (!input.agent.prompt.includes('NO_CHANGE')) return '최대 정원은 24명입니다.';
        if (input.agent.name === 'Architect') return 'NO_CHANGE';
        if (input.agent.name === 'Builder') return '변경 없음';
        return '변경 없음. 단, 신청 마감일은 확인해야 합니다.';
      },
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.rounds[1]?.answers[1]?.text).toBe('변경 없음');
    const synthesis = brief(f.seen.at(-1));
    expect(synthesis.match(/review completed without additions/g)).toHaveLength(2);
    expect(synthesis).toContain('변경 없음. 단, 신청 마감일은 확인해야 합니다.');
    expect(view.rounds[2]?.answers[0]).toMatchObject({
      status: 'answered',
      verification: { unverified: [], incomplete: true },
    });
  });

  it('keeps collaborative analysis and review read-only even when a passage is known', async () => {
    const f = await fixture();
    await send(f);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    for (const round of view.rounds.slice(0, 2)) {
      const answer = round.answers[0]!;
      expect(answer.text).toContain('Architect answers');
      expect(
        await f.meetings.board(f.sessionId, {
          commandId: `pin-${round.kind}`,
          expectedRevision: view.revision,
          action: {
            kind: 'pin_passage',
            source: { roundId: round.roundId, participantId: answer.participantId },
            text: 'Architect answers',
          },
        }),
      ).toMatchObject({ ok: false, error: 'invalid' });
    }
  });

  it('keeps ordinary synthesis separate from minutes and verification', async () => {
    const f = await fixture();
    await f.meetings.send(f.sessionId, {
      ...request,
      attachments: [],
      collaboration: 'synthesize',
    });
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.rounds.at(-1)?.answers).toMatchObject([{ text: 'Secretary answers' }]);
    expect(view.rounds.at(-1)?.answers[0]).not.toHaveProperty('verification');
    expect(view.minutes).toEqual([]);
  });

  it.each(['analysis', 'review'])(
    'posts a follow-up during %s without replacing or changing the question',
    async (stage) => {
      const gate = new Gate();
      const f = await fixture({
        onStart: (input) =>
          input.agent.prompt.includes('NO_CHANGE') === (stage === 'review') &&
          input.agent.name !== 'Secretary'
            ? gate.wait()
            : undefined,
      });
      const ask = () =>
        f.meetings.send(f.sessionId, { ...request, attachments: [], collaboration: 'synthesize' });
      try {
        await ask();
        await vi.waitFor(() => expect(gate.waiting).toBe(3));
        await f.send('later', 'Follow-up only', ['builder']);
        await f.send('later', 'Follow-up only', ['builder']);
        const view = await viewOf(f);
        expect(view.rounds.at(-1)).toMatchObject({
          message: 'Follow-up only',
          answers: [{ status: 'waiting' }],
        });
        expect(view.rounds[2]?.answers).toMatchObject([{ status: 'waiting' }]);
      } finally {
        gate.open();
        await f.meetings.idle(f.sessionId);
      }
      expect(f.seen.map((i) => i.agent.name).slice(6)).toEqual(['Secretary', 'Builder']);
      for (const input of f.seen.slice(0, 7)) expect(brief(input)).not.toContain('Follow-up only');
      expect(brief(f.seen.at(-1))).toContain('Secretary answers');
      expect(brief(f.seen.at(-1))).toContain('Follow-up only');
    },
  );

  it('keeps two collaborative questions in order even when the first has no usable analyses', async () => {
    const gate = new Gate();
    const f = await fixture({
      onStart: async (input) => {
        if (!brief(input).includes('Second question')) {
          await gate.wait();
          throw new Error('offline');
        }
      },
    });
    try {
      await send(f);
      await vi.waitFor(() => expect(gate.waiting).toBe(3));
      await f.meetings.send(f.sessionId, {
        ...request,
        commandId: 'another',
        text: 'Second question',
        attachments: [],
        collaboration: 'synthesize',
      });
      expect((await viewOf(f)).rounds[3]?.answers.map((a) => a.status)).toEqual([
        'waiting',
        'waiting',
        'waiting',
      ]);
    } finally {
      gate.open();
      await f.meetings.idle(f.sessionId);
    }
    const view = await viewOf(f);
    expect(view.rounds[2]?.answers[0]?.status).toBe('not_started');
    expect(view.rounds.at(-1)?.answers[0]?.text).toBe('Secretary answers');
    expect(f.seen).toHaveLength(10);
  });

  it('ignores a late synthesis after stop and runs the separate waiting question', async () => {
    const gate = new Gate();
    const f = await fixture({
      onStart: (input) => (input.agent.name === 'Secretary' ? gate.wait() : undefined),
    });
    const dispatch = f.transport.sendCommand.bind(f.transport);
    f.transport.sendCommand = async (command) => {
      if (command.type === 'cancel') {
        gate.open();
        await vi.waitFor(() =>
          expect(f.store.getRun(command.runId)?.projection.status).toBe('succeeded'),
        );
      }
      return dispatch(command);
    };
    try {
      await f.meetings.send(f.sessionId, {
        ...request,
        attachments: [],
        collaboration: 'synthesize',
      });
      await vi.waitFor(() => expect(gate.waiting).toBe(1));
      await f.send('later', 'After stopping', ['architect']);
      await f.meetings.stop(f.sessionId, (await viewOf(f)).rounds[2]!.roundId);
    } finally {
      gate.open();
      await f.meetings.idle(f.sessionId);
    }
    const view = await viewOf(f);
    expect(view.rounds[2]?.answers[0]).toMatchObject({ status: 'stopped', text: null });
    expect(view.rounds[3]?.answers[0]?.status).toBe('answered');
    expect(brief(f.seen.at(-1))).not.toContain('Secretary answers');
    expect(brief(f.seen.at(-1))).toContain('After stopping');
    expect(view.rounds[1]?.answers.every((a) => a.status === 'answered')).toBe(true);
  });

  it.each([
    ['missing sections', { conclusion: 'No checks' }],
    [
      'no readable section',
      { conclusion: 'No checks', evidence: null, dissent: {}, unverified: 'none' },
    ],
  ])('rejects a verification report with %s', async (_reason, report) => {
    const f = await fixture({
      reply: (input) => (input.agent.name === 'Secretary' ? JSON.stringify(report) : 'Draft'),
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds.at(-1)).toMatchObject({
      completion: { outcome: 'failed' },
      answers: [{ status: 'failed', text: null }],
    });
  });

  it('keeps readable parts of a report, crediting the exact formatted passage only', async () => {
    const original = '정원은 **18명**입니다.';
    const source = { roundId: 'round_1', participantId: 'architect', quote: original };
    const f = await fixture({
      reply: (input) =>
        input.agent.name === 'Secretary'
          ? JSON.stringify({
              conclusion: '확인이 필요합니다.',
              evidence: {},
              dissent: [],
              unverified: [
                { text: '현재 인원', sources: [{ ...source, quote: '정원은 18명입니다.' }] },
                { text: '정원 변경 여부', sources: [source] },
              ],
            })
          : original,
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds.at(-1)?.answers[0]).toMatchObject({
      status: 'answered',
      verification: {
        incomplete: true,
        unverified: [{ text: '정원 변경 여부', sources: [source] }],
      },
    });
  });

  it('records one failed question if the coordinator refuses to start the secretary', async () => {
    const f = await fixture();
    const start = f.transport.startRun.bind(f.transport);
    f.transport.startRun = (input) =>
      start(
        'meeting' in input && input.meeting?.participantId === SECRETARY_ID
          ? { ...input, sessionId: 'session_other' }
          : input,
      );
    const posted = await send(f);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.rounds[0]?.answers.every((a) => a.status === 'answered')).toBe(true);
    expect(view.rounds[1]?.answers.every((a) => a.status === 'answered')).toBe(true);
    expect(view.rounds[2]).toMatchObject({
      active: false,
      answers: [{ status: 'refused', runId: null }],
      completion: { outcome: 'failed', runId: null },
    });
    expect(await send(f)).toEqual(posted);
    expect((await viewOf(f)).rounds).toEqual(view.rounds);
  });

  it('does not show malformed reports as verified or pass raw reports into later questions', async () => {
    const f = await fixture({
      reply: (input) => (input.agent.name === 'Secretary' ? '{invalid report}' : 'Draft only'),
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds.at(-1)?.answers[0]).toMatchObject({
      status: 'failed',
      text: null,
    });
    await f.send('next', 'Anything else?', ['tester']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).not.toMatch(/invalid report|Draft only/);
  });

  it('does not commission a review or a conclusion when every analysis fails', async () => {
    const f = await fixture({
      onStart: () => {
        throw new Error('offline');
      },
    });
    await send(f);
    await f.meetings.idle(f.sessionId);
    expect(f.seen).toHaveLength(3);
    const result = (await viewOf(f)).rounds.at(-1);
    expect(result?.active).toBe(false);
    expect(result?.answers[0]?.status).toBe('not_started');
  });

  it('stops a review by the original question ID even after analysis completes', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({
      onStart: (input) => (input.agent.prompt.includes('NO_CHANGE') ? held : undefined),
    });
    try {
      await send(f);
      await vi.waitFor(() => expect(f.seen).toHaveLength(6));
      await f.meetings.stop(f.sessionId, (await viewOf(f)).rounds[0]!.roundId);
    } finally {
      release();
      await f.meetings.idle(f.sessionId);
    }
    expect(f.seen).toHaveLength(6);
    expect((await viewOf(f)).rounds.at(-1)?.answers[0]?.status).toBe('stopped');
  });

  it('does not let stopped reviews delay an independent blind question during a later reply', async () => {
    const team = new Gate();
    const ordinary = new Gate();
    const f = await fixture({
      onStart: (input) =>
        input.agent.prompt.includes('Analyze independently') ? team.wait() : ordinary.wait(),
    });
    try {
      await send(f);
      await vi.waitFor(() => expect(team.waiting).toBe(3));
      await f.send('later', 'Ongoing ordinary answer', ['tester']);
      await f.meetings.stop(f.sessionId, (await viewOf(f)).rounds[0]!.roundId);
      team.open();
      await vi.waitFor(() => expect(ordinary.waiting).toBe(1));
      await f.meetings.send(f.sessionId, {
        kind: 'message',
        mode: 'mock',
        commandId: 'blind',
        blind: true,
        text: 'An independent question',
      });
      const rounds = (await viewOf(f)).rounds;
      expect(rounds[3]?.answers[0]?.status).toBe('running');
      expect(rounds.at(-1)?.answers.map((a) => a.status)).toEqual([
        'running',
        'running',
        'running',
      ]);
    } finally {
      team.open();
      ordinary.open();
      await f.meetings.idle(f.sessionId);
    }
  });

  it('stopping analysis stops queued reviews and synthesis too', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ onStart: () => held });
    try {
      expect(await send(f)).toMatchObject({ ok: true });
      await f.meetings.stop(f.sessionId, (await viewOf(f)).rounds[0]!.roundId);
    } finally {
      release();
      await f.meetings.idle(f.sessionId);
    }
    expect(f.seen).toHaveLength(3);
    expect((await viewOf(f)).rounds.every((round) => !round.active)).toBe(true);
  });
});

it('broadcasts a blind message on one shared snapshot with selection disabled', async () => {
  const f = await fixture();
  expect(
    await f.meetings.send(f.sessionId, {
      kind: 'message',
      mode: 'mock',
      commandId: 'blind1',
      blind: true,
      text: 'Independent assessment',
    }),
  ).toMatchObject({ ok: true });
  await f.meetings.idle(f.sessionId);
  expect(f.seen).toHaveLength(CONFIG.participants.length);
  expect(new Set(f.seen.map(brief)).size).toBe(1);
  expect((await viewOf(f)).rounds[0]).toMatchObject({
    blind: true,
    active: false,
    synthesisReady: true,
  });
});

it('pins sourced passages, groups alternatives, challenges a card and records a disposition', async () => {
  const f = await fixture();
  await f.send('s1', 'Evaluate', [CONFIG.participants[0]!.participantId]);
  await f.meetings.idle(f.sessionId);
  const view = () => viewOf(f);
  const round = (await view()).rounds[0]!;
  const ref = { roundId: round.roundId, participantId: round.answers[0]!.participantId };
  const update = async (command: import('@corral/contracts').MeetingBoardAction, id: string) =>
    f.meetings.board(f.sessionId, {
      commandId: id,
      expectedRevision: (await view()).revision,
      action: command,
    });
  for (const [i, text] of ['answers', CONFIG.participants[0]!.name].entries())
    expect(await update({ kind: 'pin_passage', source: ref, text }, `pin${i}`)).toMatchObject({
      ok: true,
    });
  const [a, b] = (await view()).board!.cards.map((c) => c.cardId);
  expect(
    await update({ kind: 'group_alternatives', label: 'Options', cardIds: [a!, b!] }, 'group'),
  ).toMatchObject({ ok: true });
  expect(
    await update(
      {
        kind: 'challenge_card',
        prompt: '이 선택에 반론을 제시해 주세요.',
        cardId: a!,
        participantIds: [CONFIG.participants[1]!.participantId],
        mode: 'mock',
      },
      'challenge',
    ),
  ).toMatchObject({ ok: true });
  await f.meetings.idle(f.sessionId);
  expect((await view()).rounds.at(-1)).toMatchObject({
    challengeCardId: a,
    message: '이 선택에 반론을 제시해 주세요. Options: answers',
    participantIds: [CONFIG.participants[1]!.participantId],
  });
  expect(
    await update(
      {
        kind: 'set_card_disposition',
        cardId: a!,
        field: 'acceptanceCriteria',
        disposition: 'adopted',
      },
      'use',
    ),
  ).toMatchObject({ ok: true });
  expect(
    await update({ kind: 'set_card_disposition', cardId: b!, disposition: 'rejected' }, 'reject'),
  ).toMatchObject({ ok: true });
  expect((await view()).board?.cardDispositions).toHaveLength(2);
  expect(
    await f.meetings.board(f.sessionId, {
      expectedRevision: 1,
      commandId: 'stale',
      action: { kind: 'pin_passage', source: ref, text: 'answers' },
    }),
  ).toMatchObject({ ok: false, error: 'conflict' });
});

it('starts the whole blind batch while an earlier speaker is still answering', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture({ onStart: () => held });
  try {
    await f.send('prior', 'Original question', ['architect']);
    await f.meetings.send(f.sessionId, {
      kind: 'message',
      text: 'Independent follow-up',
      commandId: 'blind_now',
      mode: 'mock',
      blind: true,
    });
    const latest = (await viewOf(f)).rounds.at(-1)!;
    expect(latest.answers.map((a) => a.status)).toEqual(CONFIG.participants.map(() => 'running'));
  } finally {
    release();
    await f.meetings.idle(f.sessionId);
  }
});

it('chooses one alternative for the whole group, reopens it, and ungroups without losing cards', async () => {
  const f = await fixture();
  await f.send('s1', 'Evaluate', ['architect']);
  await f.meetings.idle(f.sessionId);
  const round = (await viewOf(f)).rounds[0]!;
  const source = { roundId: round.roundId, participantId: 'architect' };
  const update = async (action: import('@corral/contracts').MeetingBoardAction, id: string) =>
    f.meetings.board(f.sessionId, {
      commandId: id,
      expectedRevision: (await viewOf(f)).revision,
      action,
    });
  for (const [i, text] of ['Architect', 'answers', 'Architect answers'].entries())
    await update({ kind: 'pin_passage', source, text }, `pin${i}`);
  const [a, b, c] = (await viewOf(f)).board!.cards.map((card) => card.cardId);
  await update({ kind: 'group_alternatives', label: 'Options', cardIds: [a!, b!] }, 'group');
  const groupId = (await viewOf(f)).board!.alternativeGroups[0]!.groupId;

  expect(
    await update({ kind: 'choose_alternative', groupId, cardId: c!, field: 'scope' }, 'outside'),
  ).toMatchObject({ ok: false, error: 'invalid' });
  expect(
    await update(
      { kind: 'choose_alternative', groupId: 'group_missing', cardId: a!, field: 'scope' },
      'missing',
    ),
  ).toMatchObject({ ok: false, error: 'invalid' });

  const choose = {
    commandId: 'choose',
    expectedRevision: (await viewOf(f)).revision,
    action: { kind: 'choose_alternative', groupId, cardId: b!, field: 'scope' },
  } as const;
  expect(await f.meetings.board(f.sessionId, choose)).toMatchObject({ ok: true });
  expect(await f.meetings.board(f.sessionId, choose)).toMatchObject({ ok: true });
  expect((await viewOf(f)).board!.cardDispositions).toEqual([
    expect.objectContaining({ cardId: a, disposition: 'rejected' }),
    expect.objectContaining({ cardId: b, disposition: 'adopted', field: 'scope' }),
  ]);

  expect(
    await update({ kind: 'clear_card_disposition', cardIds: [a!, 'card_missing'] }, 'bad_clear'),
  ).toMatchObject({ ok: false, error: 'invalid' });
  expect(
    await update({ kind: 'clear_card_disposition', cardIds: [a!, b!] }, 'reopen'),
  ).toMatchObject({ ok: true });
  expect((await viewOf(f)).board!.cardDispositions).toEqual([]);

  await update({ kind: 'set_card_disposition', cardId: a!, disposition: 'rejected' }, 'reject');
  expect(await update({ kind: 'ungroup_alternatives', groupId }, 'ungroup')).toMatchObject({
    ok: true,
  });
  const board = (await viewOf(f)).board!;
  expect(board.alternativeGroups).toEqual([]);
  expect(board.cards.map((card) => card.cardId)).toEqual([a, b, c]);
  expect(board.cardDispositions).toEqual([expect.objectContaining({ cardId: a })]);
  expect(await update({ kind: 'ungroup_alternatives', groupId }, 'ungroup_again')).toMatchObject({
    ok: false,
    error: 'invalid',
  });
});

describe('secretary live notes', () => {
  const ref = (roundId: string, participantId: string) => ({ roundId, participantId });
  it('recognizes a readback of the same cited report even when the secretary paraphrased it', async () => {
    const reports = [
      ['tester', 'The reported cancellation rate is 1.5%.'],
      ['tester', 'The reported cancellation rate is 15%.'],
      ['tester', 'The reported cancellation rate is 15%.'],
      ['builder', 'The reported cancellation rate is 15%.'],
    ] as const;
    let statement = '';
    const judged: string[] = [];
    const f = await fixture({
      persistent: true,
      reply: () => statement,
      judgeNotes: async (request) => {
        judged.push(request.roundId);
        return { action: 'unverifiedFacts', remote: true };
      },
      takeNotes: async ({ roundId, answers }) =>
        JSON.stringify({
          decisionPoints: [],
          agreements: [],
          remainingDissent: [],
          unverifiedFacts: [
            {
              text: 'Check cancellations at ' + (statement.includes('1.5') ? '1.5%' : '15%'),
              sources: [ref(roundId, answers.at(-1)!.participantId)],
            },
          ],
        }),
    });
    for (const [i, [speaker, text]] of reports.entries()) {
      statement = text;
      await f.send(`readback_${i}`, 'Read the latest figure.', [speaker]);
      await f.meetings.idle(f.sessionId);
    }
    const view = await viewOf(f);
    expect(judged).toEqual(['round_1', 'round_2', 'round_4']);
    expect(view.liveNotes?.readings[2]).toMatchObject({ action: 'skip', cardIds: [], error: null });
    expect(view.board?.cards).toHaveLength(2);
  });

  it('keeps numerical corrections on the board while collapsing punctuation-only repeats', async () => {
    const reports = [
      '성장률은 +5%입니다.',
      '성장률은 −5%입니다.',
      '성장률은 -5%입니다!',
      'The rate is 1.5%.',
      'The rate is 15%.',
      'Alarm if x < 10',
      'Alarm if x > 10',
      'ALARM if x > 10.',
    ];
    let report = '';
    const f = await fixture({
      persistent: true,
      reply: () => report,
      takeNotes: async () =>
        JSON.stringify({
          decisionPoints: [],
          agreements: [],
          remainingDissent: [],
          unverifiedFacts: [{ text: report }],
        }),
    });
    const expected = reports.filter((_, i) => i !== 2 && i !== 7);
    for (const [i, line] of reports.entries()) {
      report = line;
      await f.send(`report_${i}`, 'What changed?', ['tester']);
      await f.meetings.idle(f.sessionId);
    }
    expect((await viewOf(f)).board?.cards.map((card) => card.text)).toEqual(expected);
  });

  it('requires two different successful speakers for an agreement, even across several replies', async () => {
    const takeNotes = async (request: MeetingNotesRequest) =>
      JSON.stringify({
        decisionPoints: [],
        remainingDissent: [],
        unverifiedFacts: [],
        agreements: [
          { text: 'A single recommendation', supporters: [ref('round_1', 'tester')] },
          {
            text: 'Two turns by the same speaker',
            supporters: [ref('round_1', 'tester'), ref('round_2', 'tester')],
          },
          {
            text: 'Two people agree',
            supporters: [ref('round_1', 'tester'), ref(request.roundId, 'architect')],
          },
        ],
      });
    const f = await fixture({ takeNotes, persistent: true });
    for (const [i, who] of ['tester', 'tester', 'architect'].entries()) {
      await f.send(`opinion_${i}`, 'What do you recommend?', [who]);
      await f.meetings.idle(f.sessionId);
    }
    expect((await viewOf(f)).board?.cards).toEqual([
      expect.objectContaining({
        kind: 'agreement',
        text: 'Two people agree',
        sourceRefs: [ref('round_1', 'tester'), ref('round_3', 'architect')],
      }),
    ]);
  });

  it('never counts an empty answer as a speaker or a source for an agreement', async () => {
    const f = await fixture();
    await f.send('opinions', 'What do you suggest?', ['architect', 'tester']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    const round = view.rounds[0]!;
    const request = liveNotesRequest({
      sessionId: f.sessionId,
      config: CONFIG,
      board: view.board!,
      rounds: [
        {
          ...round,
          answers: round.answers.map((answer) =>
            answer.participantId === 'tester' ? { ...answer, text: ' \n\t' } : answer,
          ),
        },
      ],
      coveredRoundIds: new Set(),
    });
    expect(request.review.newest[0]?.replies.map((r) => r.name)).toEqual(['Architect']);
    expect(request.answers.map((answer) => answer.participantId)).toEqual(['architect']);
  });

  it('keeps board card titles in display lines without polluting review card text', async () => {
    const f = await fixture();
    await f.send('report', '개발 장비 임차료가 68만원 올랐다는 내용을 검증해야 합니다.', [
      'architect',
    ]);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    const round = view.rounds[0]!;
    const request = liveNotesRequest({
      sessionId: f.sessionId,
      config: CONFIG,
      board: {
        ...view.board!,
        cards: [
          {
            cardId: 'card_titled',
            kind: 'unverified',
            title: '장비 임차료 인상',
            text: '개발 장비 임차료가 68만원 올랐다는 내용을 검증해야 합니다.',
            sourceRefs: [],
          },
        ],
      },
      rounds: [round],
      coveredRoundIds: new Set(),
    });
    expect(request.review.board[0]).toContain(
      '장비 임차료 인상: 개발 장비 임차료가 68만원 올랐다는 내용을 검증해야 합니다.',
    );
    expect(request.review.cards).toEqual([
      {
        kind: 'unverified',
        text: '개발 장비 임차료가 68만원 올랐다는 내용을 검증해야 합니다.',
      },
    ]);
  });

  const notesOf = (request: MeetingNotesRequest) => {
    const [first, second] = request.answers.filter((a) => a.roundId === request.roundId);
    return JSON.stringify({
      decisionPoints:
        first && second
          ? [
              {
                title: `Which way for ${request.roundId}?`,
                options: [
                  { title: 'A', text: `${first.name} way ${request.roundId}`, sources: [first] },
                  { text: `${second.name} way ${request.roundId}`, sources: [second] },
                ].map(({ sources, ...option }) => ({
                  ...option,
                  sources: sources.map((a) => ref(a.roundId, a.participantId)),
                })),
              },
            ]
          : [],
      agreements:
        first && second
          ? [
              {
                title: 'Tests first',
                text: 'Run the tests before release',
                supporters: [
                  ref(first.roundId, first.participantId),
                  ref(second.roundId, second.participantId),
                ],
              },
            ]
          : [],
      remainingDissent: [],
      unverifiedFacts: [{ text: `Unchecked in ${request.roundId}` }],
    });
  };

  it('skips small talk, defers unfinished discussion and focuses the secretary on the next change', async () => {
    const judge = { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' } as const;
    const judgeNotes = vi
      .fn<NonNullable<MeetingServiceDeps['judgeNotes']>>()
      .mockResolvedValueOnce({ action: 'skip', remote: true })
      .mockResolvedValueOnce({ action: 'defer', remote: true })
      .mockResolvedValueOnce({ action: 'remainingDissent', remote: true })
      .mockResolvedValueOnce({ action: 'unverifiedFacts', remote: true });
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const f = await fixture({
      config: { ...CONFIG, judge },
      persistent: true,
      judgeNotes,
      takeNotes,
    });
    for (const [id, question] of [
      ['one', 'Good morning'],
      ['two', 'An initial suggestion'],
      ['three', 'An objection'],
    ] as const) {
      await f.send(id, question, ['architect']);
      await f.meetings.idle(f.sessionId);
    }
    await f.send('three', 'An objection', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(judgeNotes).toHaveBeenCalledTimes(3);
    expect(takeNotes).toHaveBeenCalledOnce();
    const request = takeNotes.mock.calls[0]?.[0];
    expect(request?.systemPrompt).toContain('Focus on remainingDissent');
    const newest = request?.content.split('Newest replies:')[1];
    expect(newest).toContain('An initial suggestion');
    expect(newest).toContain('An objection');
    expect(newest).not.toContain('Good morning');
    const identities = request?.review.newest.flatMap((round) =>
      round.replies.map((reply) => reply.speaker),
    );
    expect(identities).toEqual([expect.any(String), identities?.[0]]);
    expect(identities).not.toContain('architect');
    const view = MeetingView.parse(await viewOf(f));
    expect(view.liveNotes?.readings).toMatchObject([
      { action: 'skip', cardIds: [], error: null },
      { action: 'defer', cardIds: [], error: null },
      { action: 'remainingDissent', judge: { ...judge, applied: true }, error: null },
    ]);
    expect(view.decisions).toEqual([]);
    await f.send('four', 'More evidence', ['tester']);
    await f.meetings.idle(f.sessionId);
    const next = takeNotes.mock.calls[1]?.[0].content.split('Newest replies:')[1];
    expect(next).toContain('More evidence');
    expect(next).not.toContain('An initial suggestion');
    expect(takeNotes.mock.calls[1]?.[0].review.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'unverified',
          text: expect.stringContaining('Unchecked in'),
        }),
      ]),
    );
  });

  it('keeps a proposal with no card available to a later supporter, then retires both replies', async () => {
    const reviewed: string[][] = [];
    const judgeNotes: NonNullable<MeetingServiceDeps['judgeNotes']> = async (request) => {
      const messages = request.review.newest.map(({ message }) => message);
      reviewed.push(messages);
      const action =
        messages.length > 1 ? 'agreements' : messages[0] === 'Proposal' ? 'decisionPoints' : 'skip';
      return { action, remote: false };
    };
    const f = await fixture({
      persistent: true,
      judgeNotes,
      takeNotes: async (request) =>
        JSON.stringify({
          agreements:
            request.roundId === 'round_2'
              ? [
                  {
                    text: 'Try a single morning session',
                    supporters: [ref('round_1', 'architect'), ref('round_2', 'tester')],
                  },
                ]
              : [],
        }),
    });
    for (const [id, text, who] of [
      ['one', 'Proposal', 'architect'],
      ['two', 'Endorsement', 'tester'],
      ['three', 'Thanks', 'builder'],
    ] as const) {
      await f.send(id, text, [who]);
      await f.meetings.idle(f.sessionId);
    }
    expect(reviewed).toEqual([['Proposal'], ['Proposal', 'Endorsement'], ['Thanks']]);
    expect((await viewOf(f)).board?.cards).toMatchObject([
      {
        kind: 'agreement',
        sourceRefs: [ref('round_1', 'architect'), ref('round_2', 'tester')],
      },
    ]);
  });

  it('cancels a pending notes decision when paused and never sends a late result to the secretary', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const judgeNotes = vi.fn<NonNullable<MeetingServiceDeps['judgeNotes']>>(
      (_request, _judge, stop) =>
        new Promise((resolve) =>
          stop.onCancel(() => resolve({ action: 'unverifiedFacts', remote: false })),
        ),
    );
    const f = await fixture({ persistent: true, judgeNotes, takeNotes });
    await f.send('one', 'Check the facts', ['architect']);
    await vi.waitFor(() => expect(judgeNotes).toHaveBeenCalledOnce());
    await f.meetings.board(f.sessionId, {
      commandId: 'pause',
      expectedRevision: (await viewOf(f)).revision,
      action: { kind: 'set_live_notes', paused: true },
    });
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).not.toHaveBeenCalled();
    expect((await viewOf(f)).liveNotes).toMatchObject({ paused: true, readings: [] });
  });

  it('reads a finished round once with the secretary model and only adds cards', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Compare the two designs', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(1);
    const request = takeNotes.mock.calls[0]![0];
    expect(request).toMatchObject({ roundId: 'round_1', modelProfile: 'model-b', mode: 'mock' });
    expect(request.content).toContain('Newest replies:');
    expect(request.content).toContain('[roundId=round_1] Architect [participantId=architect]');
    const view = await viewOf(f);
    expect(view.board).toMatchObject({
      cards: [
        { kind: 'agreement', title: 'Tests first', text: 'Run the tests before release' },
        { kind: 'unverified', text: 'Unchecked in round_1' },
        { kind: 'claim', title: 'A', sourceRefs: [ref('round_1', 'architect')] },
        { kind: 'claim', sourceRefs: [ref('round_1', 'builder')] },
      ],
      alternativeGroups: [{ label: 'Which way for round_1?', proposedBy: 'secretary' }],
      cardDispositions: [],
    });
    expect(view.decisions).toEqual([]);
    expect(view.liveNotes).toMatchObject({
      available: true,
      paused: false,
      readingRoundId: null,
      readings: [{ roundId: 'round_1', error: null }],
    });
    expect(view.liveNotes!.readings[0]!.cardIds).toEqual(view.board!.cards.map((c) => c.cardId));

    await f.meetings.view(f.sessionId);
    const restarted = f.service();
    await restarted.view(f.sessionId);
    await restarted.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(1);
  });

  it('takes no notes and reports none available when no secretary note-taker is wired', async () => {
    const f = await fixture();
    await f.send('s1', 'Compare', ['architect']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.liveNotes).toEqual({
      available: false,
      paused: false,
      readingRoundId: null,
      readings: [],
    });
    expect(view.board?.cards).toEqual([]);
  });

  it('waits for every blind answer before reading, and never shows a sealed answer', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const f = await fixture({
      takeNotes,
      onStart: (input) => (input.agent.name === 'Tester' ? held : undefined),
    });
    await f.meetings.send(f.sessionId, {
      kind: 'message',
      commandId: 'blind1',
      mode: 'mock',
      blind: true,
      text: 'Independent assessment',
    });
    await vi.waitFor(async () =>
      expect(
        (await viewOf(f)).rounds[0]!.answers.filter((a) => a.status === 'answered'),
      ).toHaveLength(2),
    );
    expect(takeNotes).not.toHaveBeenCalled();
    const sealed = (await viewOf(f)).rounds;
    const early = liveNotesRequest({
      sessionId: f.sessionId,
      config: CONFIG,
      board: {
        cards: [],
        alternativeGroups: [],
        challenges: [],
        cardDispositions: [],
        commands: [],
      },
      rounds: [
        ...sealed,
        { ...sealed[0]!, roundId: 'round_later', blind: false, answers: [], participantIds: [] },
      ],
      coveredRoundIds: new Set(),
    });
    expect(early.answers).toEqual([]);
    expect(early.review.newest.flatMap((round) => round.replies)).toEqual([]);
    expect(early.content).not.toContain('answers');

    release();
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(1);
    const shown = takeNotes.mock.calls[0]![0].review.newest.flatMap((round) => round.replies);
    expect(new Set(shown.map((entry) => entry.speaker)).size).toBe(3);
    expect(takeNotes.mock.calls[0]![0].answers.map((a) => a.participantId).sort()).toEqual([
      'architect',
      'builder',
      'tester',
    ]);
  });

  it('keeps a sealed blind round’s answers out of every input started before it opens', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let testerStarts = 0;
    const f = await fixture({
      onStart: (input) =>
        input.agent.name === 'Tester' && ++testerStarts === 1 ? held : undefined,
    });
    const blind = (commandId: string, text: string) =>
      f.meetings.send(f.sessionId, { kind: 'message', commandId, mode: 'mock', blind: true, text });
    await blind('blind1', 'Independent assessment');
    await vi.waitFor(async () =>
      expect(
        (await viewOf(f)).rounds[0]!.answers.filter((a) => a.status === 'answered'),
      ).toHaveLength(2),
    );
    const before = f.seen.length;
    expect(await blind('blind2', 'A second question')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(f.seen.length).toBe(before + 3));
    for (const input of f.seen.slice(before)) {
      expect(brief(input)).toContain('Person: Independent assessment');
      expect(brief(input)).not.toMatch(/\[roundId=round_1\] (Architect|Builder|Tester)/u);
    }

    release();
    await f.meetings.idle(f.sessionId);
    await f.send('s3', 'Now that it is open?', ['builder']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain('[roundId=round_1] Architect [participantId=architect]');
    expect(brief(f.seen.at(-1))).toContain('[roundId=round_1] Tester [participantId=tester]');
  });

  it('hands a continued participant the blind answers that were sealed when it last spoke', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let testerStarts = 0;
    const f = await fixture({
      persistent: true,
      onStart: (input) =>
        input.agent.name === 'Tester' && ++testerStarts === 1 ? held : undefined,
    });
    const blind = (commandId: string, text: string) =>
      f.meetings.send(f.sessionId, { kind: 'message', commandId, mode: 'live', blind: true, text });
    await f.send('open', 'Ordinary opening', ['architect']);
    await f.meetings.idle(f.sessionId);
    await blind('blind1', 'Independent assessment');
    await vi.waitFor(async () =>
      expect(
        (await viewOf(f)).rounds[1]!.answers.filter((a) => a.status === 'answered'),
      ).toHaveLength(2),
    );
    await blind('blind2', 'A second question');
    release();
    await f.meetings.idle(f.sessionId);
    await f.send('s3', 'Now openly?', ['architect']);
    await f.meetings.idle(f.sessionId);
    for (const input of f.seen.slice(1, -1)) expect(input.resumeContext).toBeUndefined();
    const final = f.seen.at(-1);
    expect(JSON.stringify(final?.resumeContext)).toContain('Ordinary opening');
    expect(JSON.stringify(final?.resumeContext)).not.toContain('Independent assessment');
    const resumed = brief(final);
    expect(resumed).not.toContain('Ordinary opening');
    expect(resumed).toContain('Independent assessment');
    expect(resumed).toContain('Messages posted since your last reply:');
    expect(resumed).toContain('[roundId=round_2] Builder [participantId=builder]');
    expect(resumed).toContain('[roundId=round_2] Tester [participantId=tester]');
    expect(resumed).toContain('[roundId=round_3] Builder [participantId=builder]');
  });
  it('starts an ordinary reply from the public record when only blind replies preceded it', async () => {
    const f = await fixture({ persistent: true });
    await f.meetings.send(f.sessionId, {
      kind: 'message',
      commandId: 'first_blind',
      mode: 'live',
      blind: true,
      text: 'First assessment',
    });
    await f.meetings.idle(f.sessionId);
    await f.send('ordinary', 'Compare the replies', ['architect']);
    await f.meetings.idle(f.sessionId);
    const final = f.seen.at(-1);
    expect(final?.resumeContext).toBeUndefined();
    expect(brief(final)).toContain('Conversation so far:');
    expect(brief(final)).toContain('[roundId=round_1] Architect [participantId=architect]');
    expect(brief(final)).toContain('[roundId=round_1] Tester [participantId=tester]');
  });

  it('adds a link or a decision point made only of lines the board already holds', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => {
      const [first, second] = request.answers.filter((a) => a.roundId === request.roundId);
      const point = (title: string, one: string, other: string) => ({
        title,
        options: [
          { text: one, sources: [ref(first!.roundId, first!.participantId)] },
          { text: other, sources: [ref(second!.roundId, second!.participantId)] },
        ],
      });
      const nothing = { agreements: [], remainingDissent: [], unverifiedFacts: [] };
      if (request.roundId === 'round_1')
        return JSON.stringify({
          ...nothing,
          decisionPoints: [point('Which storage?', 'SQLite', 'Files')],
          unverifiedFacts: [{ text: 'Nobody measured the load' }],
        });
      if (request.roundId === 'round_2')
        return JSON.stringify({
          ...nothing,
          decisionPoints: [point('Which cache?', 'Redis', 'In memory')],
        });
      return JSON.stringify({
        ...nothing,
        decisionPoints: [point('Which to build first?', 'sqlite.', 'Redis')],
        unverifiedFacts: [
          { text: 'nobody measured the load!', importance: 'core', contests: 'b1' },
        ],
      });
    });
    const f = await fixture({ takeNotes });
    const update = async (action: import('@corral/contracts').MeetingBoardAction, id: string) =>
      f.meetings.board(f.sessionId, {
        commandId: id,
        expectedRevision: (await viewOf(f)).revision,
        action,
      });
    await f.send('s1', 'Storage?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'Cache?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const before = (await viewOf(f)).board!;
    const load = before.cards.find((card) => card.kind === 'unverified')!;
    await update(
      { kind: 'set_card_disposition', cardId: load.cardId, disposition: 'rejected' },
      'reject',
    );

    await f.send('s3', 'Order?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    const board = view.board!;
    const idOf = (text: string) => board.cards.find((card) => card.text === text)!.cardId;
    expect(board.cards.map((card) => card.cardId)).toEqual(before.cards.map((card) => card.cardId));
    expect(board.cards.find((card) => card.cardId === load.cardId)).toMatchObject({
      text: 'Nobody measured the load',
      importance: 'core',
      contests: before.alternativeGroups[0]!.groupId,
    });
    expect(board.alternativeGroups).toHaveLength(3);
    expect(board.alternativeGroups[2]).toMatchObject({
      label: 'Which to build first?',
      cardIds: [idOf('SQLite'), idOf('Redis')],
      roundId: 'round_3',
    });
    expect(board.cardDispositions).toEqual([
      expect.objectContaining({ cardId: load.cardId, disposition: 'rejected' }),
    ]);
    expect(view.liveNotes!.readings.at(-1)).toMatchObject({
      roundId: 'round_3',
      cardIds: [],
      error: null,
    });
  });

  it('drops only the items that cite someone who did not answer successfully', async () => {
    const takeNotes = vi.fn(async () =>
      JSON.stringify({
        decisionPoints: [
          {
            title: 'Kept with two real options',
            options: [
              { text: 'Option one', sources: [ref('round_1', 'architect')] },
              { text: 'Option two', sources: [ref('round_1', 'builder')] },
              { text: 'Option from nobody', sources: [ref('round_1', 'tester')] },
            ],
          },
          {
            title: 'Dropped: one real option left',
            options: [
              { text: 'Only real', sources: [ref('round_1', 'architect')] },
              { text: 'Invented', sources: [ref('round_9', 'architect')] },
            ],
          },
        ],
        agreements: [
          {
            text: 'Silence is not agreement',
            supporters: [ref('round_1', 'architect'), ref('round_1', 'tester')],
          },
          { text: 'The secretary agrees', supporters: [ref('round_1', SECRETARY_ID)] },
          {
            text: 'Real agreement',
            supporters: [ref('round_1', 'architect'), ref('round_1', 'builder')],
          },
        ],
        remainingDissent: [
          { ...ref('round_1', 'builder'), text: 'Real dissent' },
          { ...ref('round_1', 'builder') },
          { ...ref('round_2', 'builder'), text: 'Future round' },
        ],
        unverifiedFacts: [
          { text: 'Fact with no source' },
          { text: 'Fact from nobody', sources: [ref('round_1', 'tester')] },
          'not an object',
        ],
        extra: 'ignored',
      }),
    );
    const f = await fixture({
      takeNotes,
      reply: (input) => {
        if (input.agent.name === 'Tester') throw new Error('tester failed');
        return `${input.agent.name} answers`;
      },
    });
    await f.send('s1', 'Compare', ['architect', 'builder', 'tester']);
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.rounds[0]!.answers.find((a) => a.participantId === 'tester')?.status).toBe(
      'failed',
    );
    expect(view.board!.cards.map((card) => card.text)).toEqual([
      'Real agreement',
      'Real dissent',
      'Fact with no source',
      'Option one',
      'Option two',
    ]);
    expect(view.board!.alternativeGroups.map((group) => group.label)).toEqual([
      'Kept with two real options',
    ]);
    expect(view.liveNotes!.readings).toMatchObject([{ roundId: 'round_1', error: null }]);
  });

  it('keeps the meeting going when the notes are unreadable, unavailable or declined', async () => {
    const answers: (() => Promise<string | null>)[] = [
      async () => 'Sure! Here are my notes: nothing.',
      async () => {
        throw new Error('provider outage');
      },
      async () => null,
      async () => '```json\n{"agreements":"none"}\n```',
    ];
    const takeNotes = vi.fn((_request: MeetingNotesRequest) => answers.shift()!());
    const f = await fixture({ takeNotes });
    for (const id of ['s1', 's2', 's3', 's4']) {
      expect(await f.send(id, `Message ${id}`, ['architect'])).toMatchObject({ ok: true });
      await f.meetings.idle(f.sessionId);
    }
    const view = await viewOf(f);
    expect(view.rounds.map((round) => round.answers[0]!.status)).toEqual([
      'answered',
      'answered',
      'answered',
      'answered',
    ]);
    expect(view.board?.cards).toEqual([]);
    expect(view.liveNotes!.readings).toMatchObject([
      { roundId: 'round_1', error: 'unreadable', cardIds: [] },
      { roundId: 'round_2', error: 'unavailable', cardIds: [] },
      { roundId: 'round_4', error: null, cardIds: [] },
    ]);
    const retried = takeNotes.mock.calls[3]![0];
    const newest = retried.content.slice(retried.content.indexOf('Newest replies:'));
    expect(newest).toContain('[roundId=round_1]');
    expect(newest).toContain('[roundId=round_3]');
  });

  it('never repeats what the board already holds, across rounds and the secretary minutes', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const f = await fixture({
      takeNotes,
      reply: (input) =>
        input.agent.name === 'Secretary'
          ? JSON.stringify({
              issues: [{ title: 'Timing', text: 'When to release' }],
              claims: [],
              agreements: [
                {
                  text: 'run the tests before RELEASE.',
                  supporters: [ref('round_1', 'architect')],
                },
              ],
              remainingDissent: [],
              unverifiedFacts: ['Unchecked in round_1'],
              decisionPoints: [
                {
                  title: 'which way for round_1',
                  options: [
                    { text: 'Architect way round_1', sources: [ref('round_1', 'architect')] },
                    { text: 'Builder way round_1', sources: [ref('round_1', 'builder')] },
                  ],
                },
              ],
              candidates: [],
            })
          : `${input.agent.name} answers`,
    });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const first = (await viewOf(f)).board!;
    await f.send('s2', 'And again', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const second = (await viewOf(f)).board!;
    expect(
      second.cards.filter((card) => card.text === 'Run the tests before release'),
    ).toHaveLength(1);
    expect(second.cards).toHaveLength(first.cards.length + 3);
    expect(second.alternativeGroups).toHaveLength(2);

    await f.send('s3', 'Summarise', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(2);
    const third = (await viewOf(f)).board!;
    expect(third.cards.slice(0, second.cards.length)).toEqual(second.cards);
    expect(third.cards.slice(second.cards.length)).toMatchObject([
      { kind: 'issue', title: 'Timing', text: 'When to release' },
    ]);
    expect(third.alternativeGroups).toEqual(second.alternativeGroups);
  });

  it('keeps what the person did while the secretary was reading, and blocks nothing', async () => {
    let finish!: (text: string) => void;
    const reading = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const requests: MeetingNotesRequest[] = [];
    const takeNotes = vi.fn((request: MeetingNotesRequest) => {
      requests.push(request);
      return requests.length === 1 ? reading : Promise.resolve(notesOf(request));
    });
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await vi.waitFor(async () =>
      expect((await viewOf(f)).liveNotes!.readingRoundId).toBe('round_1'),
    );
    const update = async (action: import('@corral/contracts').MeetingBoardAction, id: string) =>
      f.meetings.board(f.sessionId, {
        commandId: id,
        expectedRevision: (await viewOf(f)).revision,
        action,
      });
    const source = ref('round_1', 'architect');
    expect(await update({ kind: 'pin_passage', source, text: 'Architect' }, 'pin1')).toMatchObject({
      ok: true,
    });
    expect(await update({ kind: 'pin_passage', source, text: 'answers' }, 'pin2')).toMatchObject({
      ok: true,
    });
    const [a, b] = (await viewOf(f)).board!.cards.map((card) => card.cardId);
    await update({ kind: 'group_alternatives', label: 'Mine', cardIds: [a!, b!] }, 'group');
    await update({ kind: 'set_card_disposition', cardId: a!, disposition: 'rejected' }, 'reject');
    expect(await f.send('s2', 'Next question', ['tester'])).toMatchObject({ ok: true });
    await vi.waitFor(async () =>
      expect((await viewOf(f)).rounds[1]!.answers[0]!.status).toBe('answered'),
    );

    finish(notesOf(requests[0]!));
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(view.board!.cards.slice(0, 2).map((card) => card.kind)).toEqual(['pin', 'pin']);
    expect(view.board!.alternativeGroups[0]).toMatchObject({ label: 'Mine', cardIds: [a, b] });
    expect(view.board!.alternativeGroups[0]).not.toHaveProperty('proposedBy');
    expect(view.board!.cardDispositions).toEqual([
      expect.objectContaining({ cardId: a, disposition: 'rejected' }),
    ]);
    expect(view.board!.commands.map((command) => command.commandId)).toEqual([
      'pin1',
      'pin2',
      'group',
      'reject',
    ]);
    expect(view.board!.cards.map((card) => card.text)).toContain('Run the tests before release');
    expect(view.liveNotes!.readings.map((r) => r.roundId)).toEqual(['round_1', 'round_2']);
  });

  it('pausing discards the reading in flight and reads nothing until resumed', async () => {
    let cancelled = false;
    const takeNotes = vi.fn(
      (request: MeetingNotesRequest, signal: { onCancel(fn: () => void): () => void }) =>
        takeNotes.mock.calls.length === 1
          ? new Promise<string>((resolve) => {
              signal.onCancel(() => {
                cancelled = true;
                resolve(notesOf(request));
              });
            })
          : Promise.resolve(notesOf(request)),
    );
    const f = await fixture({ takeNotes });
    const pause = async (paused: boolean, id: string) =>
      f.meetings.board(f.sessionId, {
        commandId: id,
        expectedRevision: (await viewOf(f)).revision,
        action: { kind: 'set_live_notes', paused },
      });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await vi.waitFor(async () =>
      expect((await viewOf(f)).liveNotes!.readingRoundId).toBe('round_1'),
    );
    expect(await pause(true, 'pause')).toMatchObject({ ok: true });
    await f.meetings.idle(f.sessionId);
    expect(cancelled).toBe(true);
    await f.send('s2', 'While paused', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(1);
    expect(await viewOf(f)).toMatchObject({
      board: { cards: [] },
      liveNotes: { paused: true, readings: [] },
    });

    expect(await pause(false, 'resume')).toMatchObject({ ok: true });
    await f.send('s3', 'After resuming', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).toHaveBeenCalledTimes(2);
    const view = await viewOf(f);
    expect(view.liveNotes).toMatchObject({ paused: false, readings: [{ roundId: 'round_3' }] });
    expect(view.board!.cards.length).toBeGreaterThan(0);
  });

  it('reads neither the secretary round nor a round the person stopped', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => notesOf(request));
    const f = await fixture({
      takeNotes,
      onStart: (input) => (input.agent.name === 'Builder' ? held : undefined),
    });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await vi.waitFor(async () =>
      expect(
        (await viewOf(f)).rounds[0]!.answers.find((a) => a.participantId === 'architect')?.status,
      ).toBe('answered'),
    );
    await f.meetings.stop(f.sessionId, 'round_1');
    release();
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'Summarise', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(takeNotes).not.toHaveBeenCalled();
    expect((await viewOf(f)).liveNotes!.readings).toEqual([]);
  });

  it('keeps the topic, the core mark and the round a decision point came from', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => {
      const supporters = request.answers.map((a) => ref(a.roundId, a.participantId));
      return JSON.stringify({
        decisionPoints: [
          {
            title: 'Which storage?',
            topic: 'Storage',
            importance: 'core',
            options: request.answers.map((answer) => ({
              text: `${answer.name} storage`,
              sources: [ref(answer.roundId, answer.participantId)],
            })),
          },
        ],
        agreements: [
          {
            text: 'Ship behind a flag',
            importance: 'core',
            supporters,
          },
          {
            text: 'Name it later',
            importance: 'vital',
            supporters,
          },
        ],
        remainingDissent: [],
        unverifiedFacts: [],
      });
    });
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const board = (await viewOf(f)).board!;
    expect(board.alternativeGroups).toEqual([
      expect.objectContaining({ topic: 'Storage', importance: 'core', roundId: 'round_1' }),
    ]);
    expect(board.cards.filter((card) => card.kind === 'agreement')).toEqual([
      expect.objectContaining({ text: 'Ship behind a flag', importance: 'core' }),
      expect.not.objectContaining({ importance: expect.anything() }),
    ]);
  });

  it('links a dissent to the whiteboard line it contests and drops a reference it was not shown', async () => {
    const takeNotes = vi.fn(async (request: MeetingNotesRequest) => {
      const [first, second] = request.answers.filter((a) => a.roundId === request.roundId);
      if (request.roundId === 'round_1')
        return JSON.stringify({
          decisionPoints: [
            {
              title: 'Which storage?',
              options: [first!, second!].map((answer) => ({
                text: `${answer.name} storage`,
                sources: [ref(answer.roundId, answer.participantId)],
              })),
            },
          ],
          agreements: [],
          remainingDissent: [],
          unverifiedFacts: [],
        });
      expect(request.content).toContain('- [b1] [decision point] Which storage?');
      return JSON.stringify({
        decisionPoints: [],
        agreements: [],
        remainingDissent: [
          {
            ...ref(first!.roundId, first!.participantId),
            text: 'It will not scale',
            contests: '[b1]',
          },
          { ...ref(first!.roundId, first!.participantId), text: 'It costs more', contests: 'b9' },
        ],
        unverifiedFacts: [],
      });
    });
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Compare', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'Any objection?', ['architect']);
    await f.meetings.idle(f.sessionId);
    const board = (await viewOf(f)).board!;
    const groupId = board.alternativeGroups[0]!.groupId;
    expect(board.cards.filter((card) => card.kind === 'dissent')).toEqual([
      expect.objectContaining({ text: 'It will not scale', contests: groupId }),
      expect.not.objectContaining({ contests: expect.anything() }),
    ]);
  });
});

describe('the person’s decisions reach later answers', () => {
  const ref = (roundId: string, participantId: string) => ({ roundId, participantId });
  const takeNotes = async (request: MeetingNotesRequest) => {
    const [first, second] = request.answers.filter((a) => a.roundId === request.roundId);
    return JSON.stringify({
      decisionPoints:
        request.roundId === 'round_1' && first && second
          ? [
              {
                title: 'Which soup?',
                importance: 'core',
                options: [
                  { title: 'Kalguksu', text: 'Noodles in broth', sources: [first] },
                  { title: 'Yukgaejang', text: 'Spicy beef soup', sources: [second] },
                ].map(({ sources, ...option }) => ({
                  ...option,
                  sources: sources.map((a) => ref(a.roundId, a.participantId)),
                })),
              },
            ]
          : [],
      agreements: [],
      remainingDissent: [],
      unverifiedFacts: [],
    });
  };
  const command = async (
    f: Awaited<ReturnType<typeof fixture>>,
    commandId: string,
    action: import('@corral/contracts').MeetingBoardAction,
  ) =>
    f.meetings.board(f.sessionId, {
      commandId,
      expectedRevision: (await viewOf(f)).revision,
      action,
    });

  it('keeps a decision through 22 human messages with a fresh call budget for each', async () => {
    const states = new Map<string, MeetingBudgetState>();
    const meetingBudgets = new MeetingBudgets({
      reserve(_session, id, update) {
        const state = update(states.get(id) ?? null);
        states.set(id, state);
        return state;
      },
      release(_session, id) {
        states.get(id)!.active--;
      },
      stops: () =>
        new Map(
          [...states].flatMap(([id, state]) => (state.stop ? [[id, state.stop] as const] : [])),
        ),
    });
    const f = await fixture({
      meetingBudgets,
      takeNotes: async (request, _signal, reserve) => {
        const release = reserve();
        if (!release) return null;
        try {
          return await takeNotes(request);
        } finally {
          release();
        }
      },
    });
    await f.send('start', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const board = (await viewOf(f)).board!;
    expect(
      await command(f, 'choose', {
        kind: 'choose_alternative',
        groupId: board.alternativeGroups[0]!.groupId,
        cardId: board.cards.find((card) => card.title === 'Yukgaejang')!.cardId,
        field: 'scope',
      }),
    ).toMatchObject({ ok: true });
    for (let i = 1; i < 22; i++) {
      await f.send('question_' + i, 'Side dish ' + i + '?', ['architect']);
      await f.meetings.idle(f.sessionId);
      expect(f.seen).toHaveLength(i + 2);
      expect(brief(f.seen.at(-1))).toContain('Decided [core]: Which soup? → Yukgaejang');
    }
    expect(states.size).toBe(22);
    expect([...states.values()].every((state) => !state.stop && state.active === 0)).toBe(true);
    expect((await viewOf(f)).rounds.every((round) => !round.budgetLimit)).toBe(true);
  });

  it('says nothing about the whiteboard while it is empty', async () => {
    const f = await fixture({ takeNotes: async () => null });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'And a side?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).not.toContain('from the meeting whiteboard');
  });

  it('tells every later participant and the secretary what was chosen and what was not', async () => {
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const board = (await viewOf(f)).board!;
    const group = board.alternativeGroups[0]!;
    const yukgaejang = board.cards.find((card) => card.title === 'Yukgaejang')!;
    expect(
      await command(f, 'choose', {
        kind: 'choose_alternative',
        groupId: group.groupId,
        cardId: yukgaejang.cardId,
        field: 'scope',
      }),
    ).toMatchObject({ ok: true });

    await f.send('s2', 'What goes with it?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const decided =
      '- Decided [core]: Which soup? → Yukgaejang (Spicy beef soup). Not chosen: Kalguksu (Noodles in broth)';
    for (const input of f.seen.slice(-2)) {
      expect(brief(input)).toContain('Where the person stands, from the meeting whiteboard:');
      expect(brief(input)).toContain(decided);
      expect(brief(input)).toContain('do not bring back an option the person did not choose');
      expect(brief(input).indexOf(decided)).toBeGreaterThan(
        brief(input).indexOf('What goes with it?'),
      );
    }

    await f.send('s3', 'Write it up', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.at(-1)!.agent.name).toBe('Secretary');
    expect(brief(f.seen.at(-1))).toContain(decided);
  });

  it('follows a changed choice, and lists an open decision', async () => {
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const group = (await viewOf(f)).board!.alternativeGroups[0]!;
    await f.send('s2', 'Anything else?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain(
      '- Still open [core]: Which soup? (options: Kalguksu (Noodles in broth) | Yukgaejang (Spicy beef soup))',
    );

    const [kalguksu] = group.cardIds;
    await command(f, 'choose', {
      kind: 'choose_alternative',
      groupId: group.groupId,
      cardId: kalguksu!,
      field: 'scope',
    });
    await command(f, 'reopen', { kind: 'clear_card_disposition', cardIds: group.cardIds });
    await command(f, 'reject', {
      kind: 'set_card_disposition',
      cardId: kalguksu!,
      disposition: 'rejected',
    });
    await f.send('s4', 'Then?', ['builder']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain(
      '- Still open [core]: Which soup? (options: Yukgaejang (Spicy beef soup)). Ruled out: Kalguksu (Noodles in broth)',
    );
    expect(brief(f.seen.at(-1))).not.toContain('→ Kalguksu');
    expect(brief(f.seen.at(-1))).not.toContain('none of the options');

    const [, yukgaejang] = group.cardIds;
    await command(f, 'reject_other', {
      kind: 'set_card_disposition',
      cardId: yukgaejang!,
      disposition: 'rejected',
    });
    await f.send('s5', 'So?', ['builder']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain(
      '- Decided [core]: Which soup? → none of the options. Not chosen: Kalguksu (Noodles in broth); Yukgaejang (Spicy beef soup)',
    );
  });

  it('names where an adopted line was filed instead of calling every adoption accepted', () => {
    const line = (cardId: string, kind: 'issue' | 'claim' | 'unverified', text: string) => ({
      cardId,
      kind,
      text,
      sourceRefs: [],
    });
    const adopted = (
      cardId: string,
      field: Exclude<import('@corral/contracts').MeetingDecisionItemMeta['field'], 'agreements'>,
    ) => ({
      disposition: 'adopted' as const,
      field,
      cardId,
      itemId: `item_${cardId}`,
    });
    const lines = meetingDecisionBrief({
      cards: [
        line('dashboard', 'issue', 'Add a dashboard'),
        line('export', 'issue', 'CSV export'),
        line('load', 'unverified', 'Load is unmeasured'),
        line('quote', 'claim', 'Users asked for it'),
        line('done', 'issue', 'Exports open in a spreadsheet'),
        line('first', 'issue', 'Write the exporter'),
        line('later', 'issue', 'Builder still wants PDF'),
        line('pdf', 'issue', 'PDF export'),
        line('sqlite', 'claim', 'SQLite'),
        line('files', 'claim', 'Files'),
      ],
      alternativeGroups: [
        { groupId: 'store', label: 'Which store?', cardIds: ['sqlite', 'files'] },
      ],
      challenges: [],
      cardDispositions: [
        adopted('dashboard', 'excludedScope'),
        adopted('export', 'scope'),
        adopted('load', 'risks'),
        adopted('quote', 'evidence'),
        adopted('done', 'acceptanceCriteria'),
        adopted('first', 'actions'),
        adopted('later', 'remainingDissent'),
        { disposition: 'rejected', cardId: 'pdf', itemId: 'item_pdf' },
        adopted('sqlite', 'scope'),
        adopted('files', 'excludedScope'),
      ],
      commands: [],
    });
    expect(lines).toEqual(
      expect.arrayContaining([
        '- Decided: Which store? → SQLite. Not chosen: Files [excluded from scope]',
        '- Excluded from scope: Add a dashboard',
        '- Accepted into scope: CSV export',
        '- Accepted as a risk: Load is unmeasured',
        '- Accepted as evidence: Users asked for it',
        '- Accepted as an acceptance criterion: Exports open in a spreadsheet',
        '- Accepted as an action: Write the exporter',
        '- Kept as remaining dissent: Builder still wants PDF',
        '- Rejected: PDF export',
      ]),
    );
    expect(lines.join('\n')).not.toContain('Accepted: ');
  });

  it('tells a continued participant when a decision it saw was changed or reopened', async () => {
    const f = await fixture({
      persistent: true,
      takeNotes: async (request) => (await takeNotes(request)).replace('"importance":"core",', ''),
    });
    const resumed = () => {
      const input = f.seen.at(-1)!;
      expect(input.agent.name).toBe('Architect');
      expect(brief(input)).toContain('Messages posted since your last reply:');
      return brief(input);
    };
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const group = (await viewOf(f)).board!.alternativeGroups[0]!;
    const [kalguksu, yukgaejang] = group.cardIds;
    await f.send('s2', 'Before I choose?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(resumed()).toContain('- Still open: Which soup?');
    expect(resumed()).not.toContain('are settled');

    await command(f, 'choose', {
      kind: 'choose_alternative',
      groupId: group.groupId,
      cardId: kalguksu!,
      field: 'scope',
    });
    await f.send('s3', 'What goes with it?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(resumed()).toContain('- Decided: Which soup? → Kalguksu (Noodles in broth)');

    await command(f, 'choose_other', {
      kind: 'choose_alternative',
      groupId: group.groupId,
      cardId: yukgaejang!,
      field: 'scope',
    });
    await f.send('s4', 'And now?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(resumed()).toContain('- Decided: Which soup? → Yukgaejang (Spicy beef soup)');
    expect(resumed()).toContain('replaces every earlier one in this conversation');

    await command(f, 'reopen', { kind: 'clear_card_disposition', cardIds: group.cardIds });
    await f.send('s5', 'Thinking again.', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(resumed()).toContain('- Still open: Which soup?');
    expect(resumed()).toContain('a ruling it no longer shows has been reopened');
    expect(resumed()).not.toContain('Decided');
    const empty = { ...(await viewOf(f)).board!, alternativeGroups: [], cards: [] };
    expect(meetingDecisionBrief(empty, true).join('\n')).toContain(
      'holds none of the person’s decisions now',
    );
  });

  it('carries a core agreement as common ground, not as a question still to rule on', async () => {
    const f = await fixture({
      takeNotes: async (request) =>
        JSON.stringify({
          decisionPoints: [],
          agreements:
            request.roundId === 'round_1'
              ? [
                  {
                    title: 'Soup it is',
                    text: 'Everyone wants soup',
                    importance: 'core',
                    supporters: request.answers
                      .filter((a) => a.roundId === request.roundId)
                      .map((a) => ref(a.roundId, a.participantId)),
                  },
                ]
              : [],
          remainingDissent: [],
          unverifiedFacts: [],
        }),
    });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'Which one?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain(
      '- Participants agree [core]: Soup it is (Everyone wants soup)',
    );
    expect(brief(f.seen.at(-1))).toContain('not a question to ask again');
    expect(brief(f.seen.at(-1))).not.toContain('Not ruled on');
    expect(brief(f.seen.at(-1))).not.toContain('has not settled yet');
  });

  it('shows the secretary what the whiteboard already holds so the minutes do not restate it', async () => {
    const f = await fixture({
      takeNotes: async (request) =>
        JSON.stringify({
          decisionPoints: [],
          agreements: [],
          remainingDissent: [],
          unverifiedFacts:
            request.roundId === 'round_1'
              ? [{ title: 'Price', text: 'Nobody checked the price' }]
              : [],
        }),
    });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'Which one?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).not.toContain('Already written on the meeting whiteboard');

    await f.send('s3', 'Write it up', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect(f.seen.at(-1)!.agent.name).toBe('Secretary');
    expect(brief(f.seen.at(-1))).toContain(
      'Already written on the meeting whiteboard:\n- (unverified) Price: Nobody checked the price',
    );
    expect(brief(f.seen.at(-1))).toContain('add only what they lack');
  });

  it('gives a blind round the same decisions without any answer of that round', async () => {
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const board = (await viewOf(f)).board!;
    await command(f, 'choose', {
      kind: 'choose_alternative',
      groupId: board.alternativeGroups[0]!.groupId,
      cardId: board.alternativeGroups[0]!.cardIds[0]!,
      field: 'scope',
    });
    const before = f.seen.length;
    await f.meetings.send(f.sessionId, {
      kind: 'message',
      blind: true,
      commandId: 'blind',
      mode: 'mock',
      text: 'Spicy or mild?',
    });
    await f.meetings.idle(f.sessionId);
    const briefs = f.seen.slice(before).map(brief);
    expect(briefs.length).toBeGreaterThan(1);
    expect(new Set(briefs).size).toBe(1);
    expect(briefs[0]).toContain('- Decided [core]: Which soup? → Kalguksu (Noodles in broth)');
    expect(briefs[0]).not.toMatch(/\[roundId=round_2\] (Architect|Builder|Tester)/u);
  });

  it('takes an answer the person wrote as the choice, once, and keeps it as an option', async () => {
    const f = await fixture({ takeNotes });
    await f.send('s1', 'Soup tonight?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    const group = (await viewOf(f)).board!.alternativeGroups[0]!;
    const write = {
      commandId: 'write',
      expectedRevision: (await viewOf(f)).revision,
      action: { kind: 'write_alternative', groupId: group.groupId, text: 'Cold noodles' },
    } as const;
    expect(await f.meetings.board(f.sessionId, write)).toMatchObject({ ok: true });
    expect(await f.meetings.board(f.sessionId, write)).toMatchObject({ ok: true });
    const board = (await viewOf(f)).board!;
    const own = board.cards.filter((card) => card.text === 'Cold noodles');
    expect(own).toEqual([expect.objectContaining({ kind: 'claim', sourceRefs: [] })]);
    expect(board.alternativeGroups[0]!.cardIds).toEqual([...group.cardIds, own[0]!.cardId]);
    expect(board.cardDispositions).toEqual([
      ...group.cardIds.map((cardId) =>
        expect.objectContaining({ cardId, disposition: 'rejected', roundId: 'round_1' }),
      ),
      expect.objectContaining({
        cardId: own[0]!.cardId,
        disposition: 'adopted',
        field: 'scope',
        roundId: 'round_1',
      }),
    ]);

    await command(f, 'reopen', {
      kind: 'clear_card_disposition',
      cardIds: board.alternativeGroups[0]!.cardIds,
    });
    await command(f, 'same', {
      kind: 'write_alternative',
      groupId: group.groupId,
      text: 'cold noodles.',
    });
    const again = (await viewOf(f)).board!;
    expect(again.alternativeGroups[0]!.cardIds).toHaveLength(3);
    expect(again.cardDispositions.find((d) => d.disposition === 'adopted')?.cardId).toBe(
      own[0]!.cardId,
    );
    expect(
      await command(f, 'missing', { kind: 'write_alternative', groupId: 'none', text: 'x' }),
    ).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('treats an agreement as settled until the person takes it out', async () => {
    const f = await fixture({
      takeNotes: async (request) =>
        JSON.stringify({
          decisionPoints: [],
          agreements:
            request.roundId === 'round_1'
              ? [
                  {
                    title: 'Eat in',
                    text: 'Dinner is at home',
                    supporters: request.answers.map((a) => ref(a.roundId, a.participantId)),
                  },
                ]
              : [],
          remainingDissent: [],
          unverifiedFacts: [],
        }),
    });
    await f.send('s1', 'Dinner?', ['architect', 'builder']);
    await f.meetings.idle(f.sessionId);
    await f.send('s2', 'And?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain('- Participants agree: Eat in (Dinner is at home)');
    const [card] = (await viewOf(f)).board!.cards;
    await command(f, 'out', {
      kind: 'set_card_disposition',
      cardId: card!.cardId,
      disposition: 'rejected',
    });
    await f.send('s3', 'So?', ['architect']);
    await f.meetings.idle(f.sessionId);
    expect(brief(f.seen.at(-1))).toContain('- Rejected: Eat in (Dinner is at home)');
    expect(brief(f.seen.at(-1))).not.toContain('Participants agree:');
  });
});

describe('a meeting with one participant', () => {
  const SOLO: MeetingConfig = { ...CONFIG, participants: [CONFIG.participants[0]!] };

  it('answers every message, consults no selector and offers no rebuttal', async () => {
    const select = vi.fn(async () => ({ scores: [], needsReply: 0 }));
    const f = await fixture({
      config: SOLO,
      scoreParticipants: select,
      meetingPolicy: { needsReplyThreshold: 0.9 },
    });
    await f.send('first', 'Is a retry safe here?');
    await f.meetings.idle(f.sessionId);
    const view = await viewOf(f);
    expect(select).not.toHaveBeenCalled();
    expect(view.rounds[0]).toMatchObject({
      participantIds: ['architect'],
      selection: { strategy: 'fallback', reason: 'only_participant' },
    });
    expect(view.rebuttal).toBeNull();
    expect(await f.rebut('rebuttal')).toMatchObject({ ok: false, error: 'invalid' });
    expect(f.seen[0]!.agent.prompt).not.toContain('other AI models');
  });

  it('refuses the questions that need several people and starts nothing', async () => {
    const f = await fixture({ config: SOLO });
    for (const extra of [{ blind: true }, { collaboration: 'synthesize' as const }])
      expect(
        await f.meetings.send(f.sessionId, {
          kind: 'message',
          commandId: `several_${Object.keys(extra)[0]}`,
          mode: 'mock',
          text: 'What do you all think?',
          ...extra,
        }),
      ).toMatchObject({ ok: false, error: 'invalid' });
    expect((await viewOf(f)).rounds).toEqual([]);
    expect(f.seen).toEqual([]);
  });

  it('still leaves the secretary to the person', async () => {
    const f = await fixture({ config: SOLO });
    await f.send('to_secretary', 'Sum it up.', [SECRETARY_ID]);
    await f.meetings.idle(f.sessionId);
    expect((await viewOf(f)).rounds[0]?.participantIds).toEqual([SECRETARY_ID]);
    expect(f.seen[0]!.agent.prompt).toContain('one participant');
  });
});
