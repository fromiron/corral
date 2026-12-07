import type { AgentStartInput } from '@corral/contracts';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  asideDefinition,
  Coordinator,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';

// a session follow-up carries the session's earlier requests and answers as turns the
// Coordinator copies from its own records, instead of "Start from this earlier version".

const SESSION = 'session_chat';
const ended = (status: string) => ['succeeded', 'failed', 'cancelled'].includes(status);

function setup(
  options: { maxArtifactBytes?: number; gate?: Gate; namespace?: string } = {},
  store = new InMemoryRunStore(),
) {
  const starts: AgentStartInput[] = [];
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    // A second Coordinator on the same store needs its own IDs.
    ids: new SequentialIdFactory(options.namespace),
    policy: {
      ...SPEC_HARD_CAPS,
      maxArtifactBytes: options.maxArtifactBytes ?? SPEC_HARD_CAPS.maxArtifactBytes,
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      reply: (_turn, input) => `Answer to: ${input.inputs.find((i) => i.name === 'brief')?.text}`,
      beforeReply: async (turn, input) => {
        if (turn === 1) starts.push(JSON.parse(JSON.stringify(input)) as AgentStartInput);
        if (input.inputs.some((i) => i.text === 'HOLD')) await options.gate?.wait();
      },
      script: async (input) =>
        input.inputs.some((i) => i.text === 'FAIL')
          ? { outcome: 'failed', error: 'scripted' }
          : null,
    }),
  });
  return { coordinator, transport: new InProcessTransport(coordinator), starts, store };
}

type Setup = ReturnType<typeof setup>;

function begin(
  s: Setup,
  commandId: string,
  brief: string,
  extra: Record<string, unknown> = {},
  agents = ['writer'],
) {
  const definition = linearCorral(agents);
  definition.input = { ...definition.input, brief };
  return s.coordinator.startRun({
    schemaVersion: '0.1',
    commandId,
    definition,
    mode: 'mock',
    sessionId: SESSION,
    ...extra,
  } as Parameters<Coordinator['startRun']>[0]);
}

async function turn(
  s: Setup,
  commandId: string,
  brief: string,
  extra: Record<string, unknown> = {},
  agents?: string[],
) {
  const result = begin(s, commandId, brief, extra, agents);
  if (!result.runId) return { result, projection: null, runId: '' };
  const projection = await waitForProjection(s.transport, result.runId, (p) => ended(p.status));
  return { result, projection, runId: result.runId };
}

const startOf = (s: Setup, runId: string) => s.starts.filter((input) => input.runId === runId);
const briefOf = (input: AgentStartInput | undefined) =>
  input?.inputs.find((i) => i.name === 'brief')?.text;
const started = (s: Setup, runId: string) =>
  s.store.readEvents(runId, 0)[0]?.payload as Record<string, unknown>;

describe('session conversation continuity', () => {
  it('a follow-up carries earlier requests and answers as turns and keeps its brief as typed', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', '피보나치 수열 설명해봐');
    const firstAnswer = first.projection?.output?.artifactVersionIds[0] ?? '';
    const answerText = s.coordinator.getArtifactText(first.runId, firstAnswer);
    expect(answerText).toBe('Answer to: 피보나치 수열 설명해봐');

    const second = await turn(s, 'cmd_second', '하이', {
      conversation: { throughRunId: first.runId },
    });
    expect(second.projection?.status).toBe('succeeded');
    const [input] = startOf(s, second.runId);
    // The new request is exactly what the person typed: no copied start point.
    expect(briefOf(input)).toBe('하이');
    expect(JSON.stringify(input?.inputs)).not.toContain('Start from this earlier version');
    expect(input?.conversation).toEqual({
      turns: [
        {
          runId: first.runId,
          request: '피보나치 수열 설명해봐',
          answer: answerText,
          status: 'succeeded',
        },
      ],
      omittedTurns: 0,
    });
    expect(started(s, second.runId).conversation).toMatchObject({
      throughRunId: first.runId,
      turns: [{ runId: first.runId, artifactVersionId: firstAnswer }],
      omittedTurns: 0,
    });
    expect(second.projection?.startedFrom).toBeNull();

    // The next follow-up renders the same first turn again, then appends the second.
    const third = await turn(s, 'cmd_third', '고마워', {
      conversation: { throughRunId: second.runId },
    });
    const [later] = startOf(s, third.runId);
    expect(later?.conversation?.turns.map((t) => [t.request, t.answer])).toEqual([
      ['피보나치 수열 설명해봐', answerText],
      ['하이', 'Answer to: 하이'],
    ]);
    expect(later?.conversation?.turns[0]).toEqual(input?.conversation?.turns[0]);
  });

  it('a request run again from its start carries the turns the original began with, and no later ones', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    await turn(s, 'cmd_three', 'Third question', { conversation: { throughRunId: second.runId } });
    const point = { sourceRunId: second.runId, requestStart: true as const };
    const preview = s.coordinator.branchPreview(point);
    const again = await s.coordinator.branchRun(
      { ...point, commandId: 'cmd_again', expectedHash: preview.hash },
      async () => ({ sessionId: 'session_again' }),
    );
    if (!again.runId) throw new Error(again.receipt.error?.message ?? 'the rerun did not start');
    const projection = await waitForProjection(s.transport, again.runId, (p) => ended(p.status));
    const [original] = startOf(s, second.runId);
    const [rerun] = startOf(s, again.runId);
    expect(briefOf(rerun)).toBe('Second question');
    expect(rerun?.conversation).toEqual(original?.conversation);
    expect(rerun?.conversation?.turns.map((t) => t.request)).toEqual(['First question']);
    expect(started(s, again.runId).conversation).toEqual(started(s, second.runId).conversation);
    expect(projection.branchedFrom).toMatchObject({
      runId: second.runId,
      artifactVersionId: null,
      kind: 'context_only',
    });

    const alone = s.coordinator.branchPreview({ sourceRunId: first.runId, requestStart: true });
    const firstAgain = await s.coordinator.branchRun(
      {
        sourceRunId: first.runId,
        requestStart: true,
        commandId: 'cmd_first_again',
        expectedHash: alone.hash,
      },
      async () => ({ sessionId: 'session_first_again' }),
    );
    if (!firstAgain.runId) throw new Error('the first request did not start again');
    await waitForProjection(s.transport, firstAgain.runId, (p) => ended(p.status));
    expect(startOf(s, firstAgain.runId)[0]?.conversation).toBeUndefined();

    const followUp = await turn(s, 'cmd_follow', 'And then?', {
      sessionId: 'session_again',
      conversation: { throughRunId: again.runId },
    });
    expect(startOf(s, followUp.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
      'Second question',
    ]);
  });

  it('a rerun of a rerun, and a fork of one, find the turns in the conversation they came from', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const again = async (sourceRunId: string, commandId: string, sessionId: string) => {
      const point = { sourceRunId, requestStart: true as const };
      const started = await s.coordinator.branchRun(
        { ...point, commandId, expectedHash: s.coordinator.branchPreview(point).hash },
        async () => ({ sessionId }),
      );
      if (!started.runId) throw new Error(started.receipt.error?.message ?? 'no rerun');
      await waitForProjection(s.transport, started.runId, (p) => ended(p.status));
      return started.runId;
    };
    const once = await again(second.runId, 'cmd_again', 'session_again');
    const twice = await again(once, 'cmd_again_again', 'session_again_again');
    expect(startOf(s, twice)[0]?.conversation).toEqual(startOf(s, second.runId)[0]?.conversation);
    const fork = await turn(s, 'cmd_fork_again', 'Second question', {
      sessionId: 'session_again',
      forkFrom: { runId: once, nodeId: 'writer' },
    });
    expect(fork.projection?.status).toBe('succeeded');
    expect(startOf(s, fork.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
    ]);
  });

  it('a rerun carries what its origin began with even when an earlier run ended only afterwards', async () => {
    const gate = new Gate();
    const s = setup({ gate });
    const held = begin(s, 'cmd_held', 'HOLD');
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    expect(startOf(s, second.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
    ]);
    gate.open();
    await waitForProjection(s.transport, held.runId ?? '', (p) => ended(p.status));
    const point = { sourceRunId: second.runId, requestStart: true as const };
    const rerun = await s.coordinator.branchRun(
      { ...point, commandId: 'cmd_again', expectedHash: s.coordinator.branchPreview(point).hash },
      async () => ({ sessionId: 'session_again' }),
    );
    await waitForProjection(s.transport, rerun.runId ?? '', (p) => ended(p.status));
    expect(startOf(s, rerun.runId ?? '')[0]?.conversation).toEqual(
      startOf(s, second.runId)[0]?.conversation,
    );
  });

  it('a fork does not take another conversation, and a run outside a conversation is not run again', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question');
    const forked = begin(s, 'cmd_fork', 'First question', {
      forkFrom: { runId: first.runId, nodeId: 'writer' },
      conversation: { throughRunId: second.runId },
    });
    expect(forked.receipt.error?.code).toBe('SCHEMA_INVALID');
    const definition = linearCorral(['writer']);
    const started = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_loose',
      definition,
      mode: 'mock',
    });
    const loose = { runId: started.runId ?? '' };
    await waitForProjection(s.transport, loose.runId, (p) => ended(p.status));
    expect(() =>
      s.coordinator.branchPreview({ sourceRunId: loose.runId, requestStart: true }),
    ).toThrow(/conversation/);
  });

  it('refuses to run a request again when a turn it began with is no longer on record', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const point = { sourceRunId: second.runId, requestStart: true as const };
    expect(s.coordinator.branchPreview(point).kind).toBe('context_only');
    const without = Object.assign(Object.create(s.store) as InMemoryRunStore, {
      getRun: (runId: string) => (runId === first.runId ? null : s.store.getRun(runId)),
    });
    const later = setup({ namespace: 'later' }, without);
    expect(() => later.coordinator.branchPreview(point)).toThrow(/began with/);
  });

  it('refuses to run a request again when the conversation it began with is larger than the cap now', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const tighter = setup({ maxArtifactBytes: 8, namespace: 'tight' }, s.store);
    expect(() =>
      tighter.coordinator.branchPreview({ sourceRunId: second.runId, requestStart: true }),
    ).toThrow(/larger than/);
    expect(
      s.coordinator.branchPreview({ sourceRunId: second.runId, requestStart: true }).kind,
    ).toBe('context_only');
  });

  it('a fork of the first step carries the turns its origin began with', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const fork = await turn(s, 'cmd_fork', 'Second question', {
      forkFrom: { runId: second.runId, nodeId: 'writer' },
    });
    expect(fork.projection?.status).toBe('succeeded');
    expect(startOf(s, fork.runId)[0]?.conversation).toEqual(
      startOf(s, second.runId)[0]?.conversation,
    );
  });

  it('the recorded request of an earlier start-from run is sent without its copied start point', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_a', 'Write a haiku.');
    const legacy = await turn(s, 'cmd_legacy', 'Shorter, please.', {
      startFrom: {
        runId: first.runId,
        artifactVersionId: first.projection?.output?.artifactVersionIds[0] ?? '',
      },
    });
    expect(briefOf(startOf(s, legacy.runId)[0])).toContain('Start from this earlier version');
    const next = await turn(s, 'cmd_next', 'Thanks.', {
      conversation: { throughRunId: legacy.runId },
    });
    expect(startOf(s, next.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'Write a haiku.',
      'Shorter, please.',
    ]);
  });

  it('a request without a result contributes its status, and later agents get no turns', async () => {
    const s = setup();
    const failed = await turn(s, 'cmd_fail', 'FAIL');
    expect(failed.projection?.status).toBe('failed');
    const next = await turn(
      s,
      'cmd_after',
      'Try again.',
      { conversation: { throughRunId: failed.runId } },
      ['writer', 'editor'],
    );
    const [writer, editor] = startOf(s, next.runId);
    expect(writer?.conversation?.turns).toEqual([
      { runId: failed.runId, request: 'FAIL', answer: null, status: 'failed' },
    ]);
    expect(started(s, next.runId).conversation).toMatchObject({
      turns: [{ runId: failed.runId, artifactVersionId: null }],
    });
    // The editor binds the writer's output, not the brief.
    expect(editor?.nodeId).toBe('editor');
    expect(editor?.conversation).toBeUndefined();
  });

  it('oversized history drops the oldest turns and then the newest answer', async () => {
    const s = setup({ maxArtifactBytes: 60 });
    const one = await turn(s, 'cmd_one', 'first question');
    const two = await turn(s, 'cmd_two', 'second question');
    const three = await turn(s, 'cmd_three', 'third', {
      conversation: { throughRunId: two.runId },
    });
    expect(startOf(s, three.runId)[0]?.conversation).toEqual({
      turns: [
        {
          runId: two.runId,
          request: 'second question',
          answer: 'Answer to: second question',
          status: 'succeeded',
        },
      ],
      omittedTurns: 1,
    });
    expect(one.runId).not.toBe('');

    const tight = setup({ maxArtifactBytes: 30, namespace: 'tight_' }, s.store);
    const four = await turn(tight, 'cmd_four', 'fourth', {
      conversation: { throughRunId: two.runId },
    });
    expect(startOf(tight, four.runId)[0]?.conversation).toEqual({
      turns: [
        {
          runId: two.runId,
          request: 'second question',
          answer: null,
          status: 'succeeded',
          answerOmitted: true,
        },
      ],
      omittedTurns: 1,
    });
  });

  it('refuses a conversation it cannot read from this session, and starts nothing', async () => {
    const gate = new Gate();
    const s = setup({ gate });
    const first = await turn(s, 'cmd_first', 'hello');
    const other = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_other_session',
      definition: linearCorral(['writer']),
      mode: 'mock',
      sessionId: 'session_other',
    });
    await waitForProjection(s.transport, other.runId!, (p) => ended(p.status));
    const active = begin(s, 'cmd_active', 'HOLD');
    expect(active.runId).not.toBeNull();
    const before = s.coordinator.listRuns().length;
    const refused = [
      begin(s, 'cmd_missing', 'x', { conversation: { throughRunId: 'run_missing' } }),
      begin(s, 'cmd_foreign', 'x', { conversation: { throughRunId: other.runId } }),
      begin(s, 'cmd_unended', 'x', { conversation: { throughRunId: active.runId } }),
      s.coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'cmd_no_session',
        definition: linearCorral(['writer']),
        mode: 'mock',
        conversation: { throughRunId: first.runId },
      } as Parameters<Coordinator['startRun']>[0]),
    ];
    for (const result of refused) {
      expect(result.runId).toBeNull();
      expect(result.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    }
    expect(s.coordinator.listRuns()).toHaveLength(before);
    gate.open();
    await waitForProjection(s.transport, active.runId!, (p) => ended(p.status));
  });

  it('a repeated start returns the same run, and a changed copy fails private export checks', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', 'hello');
    const request = { conversation: { throughRunId: first.runId } };
    const second = await turn(s, 'cmd_second', 'again', request);
    const repeat = begin(s, 'cmd_second', 'again', request);
    expect(repeat.runId).toBe(second.runId);
    expect(startOf(s, second.runId)).toHaveLength(1);

    const archive = exportRunArchive(s.store, second.runId, { privateTranscript: true });
    if (archive.visibility !== 'private') throw new Error('expected a private archive');
    expect(archive.artifacts.session_conversation).toBeUndefined();
    expect(archive.unavailableBodyRefs).toContain('session_conversation');
    expect(archive.conversationTurn?.request).toBe('again');
    expect(() => openRunArchive(archive)).not.toThrow();
    const tampered = JSON.parse(JSON.stringify(archive)) as typeof archive;
    tampered.conversationTurn!.request = 'changed';
    expect(() => openRunArchive(tampered)).toThrow(/conversation/);
  });
});

describe('side question (features/transparent-context.md 곁질문)', () => {
  const ask = (s: Setup, commandId: string, question: string, extra: Record<string, unknown>) =>
    s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId,
      definition: asideDefinition({ sessionId: SESSION, question, modelProfile: 'mock-default' }),
      mode: 'mock',
      sessionId: SESSION,
      ...extra,
    } as Parameters<Coordinator['startRun']>[0]);

  it('reads the ended turns, and stays out of run lists and the turns a follow-up carries', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', '첫 요청');
    const aside = ask(s, 'cmd_aside', '무슨 뜻인가요?', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    expect(aside.receipt.error).toBeUndefined();
    const asideRunId = aside.runId ?? '';
    const answered = await waitForProjection(s.transport, asideRunId, (p) => ended(p.status));
    expect(answered.status).toBe('succeeded');
    const [asked] = startOf(s, asideRunId);
    expect(briefOf(asked)).toBe('무슨 뜻인가요?');
    expect(asked?.conversation?.turns.map((t) => t.request)).toEqual(['첫 요청']);

    expect(s.coordinator.listRuns().map((run) => run.runId)).toEqual([first.runId]);
    const follow = await turn(s, 'cmd_follow', '다음', {
      conversation: { throughRunId: first.runId },
    });
    expect(startOf(s, follow.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      '첫 요청',
    ]);
    const throughAside = begin(s, 'cmd_through_aside', '곁질문까지', {
      conversation: { throughRunId: asideRunId },
    });
    expect(throughAside.receipt.error?.code).toBe('TARGET_NOT_FOUND');
  });

  it('leaves the results of the conversation it answers about readable', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_kept', '결과를 남겨요');
    const output = first.projection?.output?.artifactVersionIds[0] ?? '';
    expect(s.coordinator.getArtifactText(first.runId, output)).toBe('Answer to: 결과를 남겨요');
    const aside = ask(s, 'cmd_aside_kept', '요약해 주세요', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    await waitForProjection(s.transport, aside.runId ?? '', (p) => ended(p.status));
    expect(s.coordinator.getArtifactText(first.runId, output)).toBe('Answer to: 결과를 남겨요');
    expect(s.coordinator.getConversationTurn(aside.runId ?? '')?.answer).toBe(
      'Answer to: 요약해 주세요',
    );
  });

  it('settles only itself, never sweeping the ordinary runs beside it', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_swept_first', '첫 요청');
    const second = await turn(s, 'cmd_swept_second', '둘째 요청', {
      conversation: { throughRunId: first.runId },
    });
    const swept: string[] = [];
    const retain = s.store.retainArtifactBodies.bind(s.store);
    s.store.retainArtifactBodies = (runId, ids) => {
      swept.push(runId);
      retain(runId, ids);
    };
    const aside = ask(s, 'cmd_aside_swept', '곁질문', {
      aside: true,
      conversation: { throughRunId: second.runId },
    });
    await waitForProjection(s.transport, aside.runId ?? '', (p) => ended(p.status));
    expect(swept).not.toContain(first.runId);
    expect(swept).not.toContain(second.runId);
  });

  it('answers a refused aside resend with its first refusal after another turn ended', async () => {
    const s = setup();
    const question = '무엇을 바꿨나요?';
    const refused = ask(s, 'cmd_aside_refused', question, {
      aside: true,
      conversation: { throughRunId: 'run_missing' },
    });
    expect(refused.runId).toBeNull();
    const code = refused.receipt.error?.code;
    expect(code).toBeDefined();
    const ended = await turn(s, 'cmd_after_refusal', '다음 요청');
    const again = ask(s, 'cmd_aside_refused', question, {
      aside: true,
      conversation: { throughRunId: ended.runId },
    });
    expect(again).toMatchObject({ runId: null, receipt: { error: { code } } });
    expect(
      ask(s, 'cmd_aside_refused', '다른 질문', {
        aside: true,
        conversation: { throughRunId: ended.runId },
      }).receipt.error?.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('keeps an ordinary team named aside_planner visible and refuses ordinary definitions flagged as aside', async () => {
    const s = setup();
    const planner = linearCorral(['writer']);
    planner.id = 'aside_planner';
    planner.input = { ...planner.input, brief: '계획 세우기' };
    const started = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_aside_planner',
      definition: planner,
      mode: 'mock',
      sessionId: SESSION,
    });
    expect(started.receipt.error).toBeUndefined();
    const plannerRunId = started.runId ?? '';
    await waitForProjection(s.transport, plannerRunId, (p) => ended(p.status));
    expect(s.coordinator.listRuns().map((run) => run.runId)).toEqual([plannerRunId]);
    const follow = await turn(s, 'cmd_follow_planner', '다음 단계', {
      conversation: { throughRunId: plannerRunId },
    });
    expect(startOf(s, follow.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      '계획 세우기',
    ]);
    expect(begin(s, 'cmd_flagged', '평범한 요청', { aside: true }).receipt.error?.code).toBe(
      'CAPABILITY_DENIED',
    );
  });

  it('preserves aside classification in private run archives and rejects tampering', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_arch_first', '첫 요청');
    const aside = ask(s, 'cmd_arch_aside', '곁질문', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    const runId = aside.runId ?? '';
    await waitForProjection(s.transport, runId, (p) => ended(p.status));
    const archive = exportRunArchive(s.store, runId, { privateTranscript: true });
    if (archive.visibility !== 'private') throw new Error('expected private archive');
    expect(archive.snapshot.aside).toBe(true);
    expect(() => openRunArchive(archive)).not.toThrow();
    const tampered = JSON.parse(JSON.stringify(archive)) as typeof archive;
    delete tampered.snapshot.aside;
    expect(() => openRunArchive(tampered)).toThrow();
  });
});
