import { type MeetingConfig, MeetingState } from '@corral/contracts';
import { FakeClock } from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import { createKeyValueCorralRepository, decisionBrief, decisionSections } from '../src/index.ts';
import { editBoard, meetingBoardDraft } from '../src/meeting-board.ts';
import {
  activeMeetingDecision,
  MeetingDecisionsService,
  recordMeetingMinutes,
} from '../src/meeting-decisions.ts';
import type { RuntimeTransport } from '../src/transport.ts';

const config: MeetingConfig = {
  version: 1,
  participants: [
    { participantId: 'a', name: 'Architect', prompt: 'Plan.', modelProfile: 'model' },
    { participantId: 'b', name: 'Builder', prompt: 'Build.', modelProfile: 'model' },
  ],
  secretary: { modelProfile: 'model' },
};
const content = {
  goal: 'Keep one service',
  scope: ['API'],
  excludedScope: ['UI'],
  acceptanceCriteria: ['Existing calls work'],
  remainingDissent: ['Builder prefers two services'],
  evidence: ['Round one'],
  risks: ['Coupling'],
  actions: ['Keep the service', 'Check latency'],
  rejectedAlternatives: ['Split services'],
};
it('keeps user wording while omitting only empty handoff sections, including on an older saved brief', () => {
  const original = decisionBrief({ ...content, risks: ['(none recorded)'], evidence: [] });
  expect(original).toContain('Risks\n- (none recorded)');
  expect(original).not.toContain('Selected evidence');
  const legacy = original.replace(
    'Next actions\n',
    'Selected evidence\n(none recorded)\n\nNext actions\n',
  );
  const view = decisionSections(legacy);
  expect(view).toEqual(decisionSections(original));
  expect(view?.sections.find((s) => s.field === 'risks')?.lines).toEqual(['(none recorded)']);
  expect(view?.sections.find((s) => s.field === 'rejectedAlternatives')?.lines).toEqual([
    'Split services',
  ]);
  expect(
    decisionSections(decisionBrief({ ...content, goal: 'Two lines\nDo not truncate' })),
  ).toBeNull();
  expect(decisionSections(original + '\n\nUnexpected text')).toBeNull();
});
it('keeps option names and questions once when the minutes repeat their descriptions', () => {
  const board = {
    commands: [],
    challenges: [],
    alternativeGroups: [{ groupId: 'g', label: 'Database', cardIds: ['a', 'b'] }],
    cards: [
      { kind: 'claim' as const, cardId: 'a', title: 'SQLite', text: 'Single file', sourceRefs: [] },
      { kind: 'claim' as const, cardId: 'b', title: 'MySQL', text: 'MySQL.', sourceRefs: [] },
    ],
    cardDispositions: [
      { disposition: 'adopted' as const, field: 'scope' as const, cardId: 'a', itemId: 'ia' },
      { disposition: 'rejected' as const, cardId: 'b', itemId: 'ib' },
    ],
  };
  const draft = meetingBoardDraft(
    { ...content, scope: ['Single file.'], rejectedAlternatives: ['MySQL'] },
    board,
  );
  expect(draft.content.scope).toEqual(['Database: SQLite (Single file)']);
  expect(draft.content.rejectedAlternatives).toEqual(['Database: MySQL']);
  expect(meetingBoardDraft(draft.content, board)).toEqual(draft);
});

const document = {
  issues: ['Split the service?'],
  claims: [{ roundId: 'r1', participantId: 'a', text: 'Keep one service.' }],
  agreements: [
    { text: 'Keep the API compatible.', supporters: [{ roundId: 'r1', participantId: 'a' }] },
  ],
  remainingDissent: [{ roundId: 'r1', participantId: 'b', text: 'Split the service.' }],
  unverifiedFacts: ['Actual latency'],
  candidates: [{ candidateId: 'keep', content }],
};
async function setup(text = JSON.stringify(document), failedParticipant = false) {
  const clock = new FakeClock();
  const data = new Map<string, string>();
  const repository = createKeyValueCorralRepository(
    {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      },
    },
    { clock, newSessionId: () => 'meeting' },
  );
  const created = await repository.createSession({
    projectId: 'default',
    title: 'Meeting',
    meeting: config,
  });
  if (!created.ok) throw new Error(created.message);
  const base = {
    commandId: 'c1',
    mode: 'mock' as const,
    message: 'Discuss',
    basedOnRoundId: null,
    rebuttalNo: null,
    createdAt: clock.nowIso(),
    stoppedAt: null,
  };
  await repository.updateSession('meeting', {
    expectedRevision: created.session.revision,
    meeting: {
      config,
      queued: null,
      rounds: [
        {
          ...base,
          roundId: 'r1',
          kind: 'all',
          participantIds: ['a', 'b'],
          answers: [
            { participantId: 'a', runId: 'run_a', state: 'started', detail: null },
            { participantId: 'b', runId: 'run_b', state: 'started', detail: null },
          ],
        },
        {
          ...base,
          roundId: 'r2',
          commandId: 'c2',
          kind: 'secretary',
          participantIds: ['secretary'],
          answers: [{ participantId: 'secretary', runId: 'run_s', state: 'started', detail: null }],
        },
      ],
    },
  });
  const transport = {
    getSnapshot: vi.fn(async (runId: string) => ({
      projection: {
        status: failedParticipant && runId === 'run_b' ? 'failed' : 'succeeded',
        output: { artifactVersionIds: ['artifact'] },
      },
    })),
    getArtifactText: vi.fn(async () => text),
    startRun: vi.fn(),
  } as unknown as RuntimeTransport;
  let next = 0;
  const service = new MeetingDecisionsService({
    repository,
    clock,
    transport,
    newDecisionId: () => `decision_${++next}`,
  });
  const state = async () => {
    const meeting = (await repository.getSession('meeting'))?.meeting;
    if (!meeting) throw new Error('fixture meeting missing');
    return meeting;
  };
  const minutes = async () => {
    const item = (await state()).minutes?.[0];
    if (!item) throw new Error('fixture minutes missing');
    return item;
  };
  const record = () => recordMeetingMinutes({ repository, transport, clock }, 'meeting', 'r2');
  return { repository, transport, service, state, minutes, record, clock };
}

describe('structured minutes and human decisions', () => {
  it('records sourced dissent and candidates once, without executing them', async () => {
    const f = await setup();
    expect((await f.record()).ok).toBe(true);
    const first = await f.minutes();
    expect(first.document).toEqual(document);
    expect(first.error).toBeNull();
    await f.record();
    expect((await f.state()).minutes).toHaveLength(1);
    expect(activeMeetingDecision(await f.state(), 'keep')).toBeNull();
    expect(f.transport.startRun).not.toHaveBeenCalled();
  });

  it('rejects claims or agreement attributed to a failed participant and preserves the error', async () => {
    const f = await setup(
      JSON.stringify({
        ...document,
        agreements: [
          { text: 'Everyone agrees', supporters: [{ roundId: 'r1', participantId: 'b' }] },
        ],
      }),
      true,
    );
    expect((await f.record()).ok).toBe(true);
    const minutes = await f.minutes();
    expect(minutes.document).toBeNull();
    expect(minutes.error).toMatch(/answer|respond/i);
    await f.record();
    expect((await f.state()).minutes).toHaveLength(1);
  });

  it('drops what nobody backed (an option, the decision point it leaves with one option, an agreement) and keeps the rest', async () => {
    const backed = (title: string, participantId: string) => ({
      title,
      text: title,
      sources: [{ roundId: 'r1', participantId }],
    });
    const f = await setup(
      JSON.stringify({
        ...document,
        agreements: [
          ...document.agreements,
          { title: 'Friday', text: 'The person chose Friday.', supporters: [] },
        ],
        decisionPoints: [
          {
            title: 'Sync on reconnect?',
            options: [backed('Automatic', 'a'), { title: 'Manual', text: 'A button', sources: [] }],
          },
          {
            title: 'One service or two?',
            options: [
              backed('One', 'a'),
              backed('Two', 'b'),
              { title: 'Three', text: 'Nobody said this', sources: [] },
            ],
          },
        ],
      }),
    );
    await f.record();
    const minutes = await f.minutes();
    expect(minutes.error).toBeNull();
    expect(minutes.document).toEqual({
      ...document,
      decisionPoints: [
        { title: 'One service or two?', options: [backed('One', 'a'), backed('Two', 'b')] },
      ],
    });
  });

  it('keeps the minutes and their candidate when two options turn out to be the same line', async () => {
    const said = (text: string, participantId: string) => ({
      text,
      sources: [{ roundId: 'r1', participantId }],
    });
    const f = await setup(
      JSON.stringify({
        ...document,
        decisionPoints: [
          {
            title: 'Which store?',
            options: [
              said('Use SQLite', 'a'),
              said('Use SQLite.', 'b'),
              { text: 'Use files', sources: [] },
            ],
          },
          {
            title: 'One service or two?',
            options: [{ ...said('Keep one service', 'a'), title: 'One' }, said('Two', 'b')],
          },
        ],
      }),
    );
    expect(await f.record()).toMatchObject({ ok: true });
    const state = await f.state();
    expect(MeetingState.safeParse(state).success).toBe(true);
    expect((await f.minutes()).document?.candidates).toEqual(document.candidates);
    expect(state.board?.alternativeGroups.map((group) => group.label)).toEqual([
      'One service or two?',
    ]);
    expect(state.board?.cards.map((card) => card.text)).not.toContain('Use SQLite');
    const board = state.board!;
    const cardId = board.alternativeGroups[0]!.cardIds[0]!;
    const draft = meetingBoardDraft(content, {
      ...board,
      cardDispositions: [{ disposition: 'adopted', field: 'scope', cardId, itemId: 'picked' }],
    });
    expect(draft.content.scope).toContain('One service or two?: One (Keep one service.)');
    expect(state.board?.cards.filter((card) => card.kind === 'candidate')).toHaveLength(1);
  });

  it('malformed output is a visible failure, never guessed into a candidate', async () => {
    const f = await setup('Everyone approved. Execute now.');
    await f.record();
    const minutes = await f.minutes();
    expect(minutes.document).toBeNull();
    expect(minutes.error).toMatch(/structured|JSON/i);
    expect(
      await f.service.adopt('meeting', {
        commandId: 'adopt',
        minutesId: minutes.minutesId,
        candidateId: 'keep',
        content,
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('moves one fact between fields without duplicating it and clears its filing', async () => {
    const f = await setup();
    await f.record();
    const meeting = await f.state();
    const fact = meeting.board?.cards.find((card) => card.kind === 'unverified');
    if (!fact) throw Error('Missing unverified card');
    const { cardId } = fact;
    let itemId: string | undefined;
    for (const field of ['evidence', 'risks', 'actions', 'acceptanceCriteria'] as const) {
      const result = editBoard(
        meeting,
        {
          commandId: field,
          expectedRevision: 1,
          action: { kind: 'set_card_disposition', cardId, disposition: 'adopted', field },
        },
        null,
        '',
      );
      if (!result.ok) throw Error(result.message);
      meeting.board = result.board;
      itemId ??= result.board.cardDispositions[0]?.itemId;
      expect(result.board.cardDispositions).toMatchObject([
        { cardId, itemId, field, disposition: 'adopted' },
      ]);
      const draft = meetingBoardDraft(content, result.board);
      const sections = decisionSections(decisionBrief(draft.content))?.sections;
      if (!sections) throw Error('Missing decision sections');
      expect(
        sections
          .filter((section) => section.lines.includes('Actual latency'))
          .map((section) => section.field),
      ).toEqual([field]);
    }
    const cleared = editBoard(
      meeting,
      {
        commandId: 'undo',
        expectedRevision: 1,
        action: { kind: 'clear_card_disposition', cardIds: [cardId] },
      },
      null,
      '',
    );
    if (!cleared.ok) throw Error(cleared.message);
    expect(cleared.board.cardDispositions).toEqual([]);
    expect(cleared.board.cards).toContainEqual(fact);
  });

  it('keeps the visible decision when a card is reopened after the click', async () => {
    const f = await setup();
    await f.record();
    const session = (await f.repository.getSession('meeting'))!;
    const meeting = session.meeting!;
    const board = meeting.board!;
    const cardId = board.cards.find((c) => c.kind === 'claim')!.cardId;
    const chosen = editBoard(
      meeting,
      {
        commandId: 'choose',
        expectedRevision: session.revision,
        action: {
          kind: 'set_card_disposition',
          cardId,
          disposition: 'adopted',
          field: 'scope',
        },
      },
      null,
      '',
    );
    if (!chosen.ok) throw Error(chosen.message);
    const draft = meetingBoardDraft(content, chosen.board);
    const saved = await f.service.adopt('meeting', { commandId: 'freeze', ...draft });
    expect(saved).toMatchObject({
      ok: true,
      decision: {
        content: draft.content,
        itemMetadata: expect.arrayContaining(draft.itemMetadata),
      },
    });
    expect((await f.state()).board!.cardDispositions).toEqual([]);
  });

  it('saves a decision the person hands over without a secretary draft, agreements included', async () => {
    const f = await setup();
    await f.record();
    const { board } = await f.state();
    if (!board) throw new Error('fixture board missing');
    const agreement = board.cards.find((card) => card.kind === 'agreement');
    if (!agreement) throw new Error('fixture agreement missing');
    const draft = meetingBoardDraft({ ...content, scope: [] }, board);
    expect(draft.content.scope).toEqual([]);
    expect(decisionBrief(draft.content)).toContain('Participant agreements\n- ' + agreement.text);
    const saved = await f.service.adopt('meeting', {
      commandId: 'by_hand',
      content: draft.content,
      itemMetadata: draft.itemMetadata,
    });
    expect(saved).toMatchObject({
      ok: true,
      decision: { content: { agreements: [agreement.text] } },
    });
    if (!saved.ok) return;
    expect(
      saved.decision.itemMetadata?.find((item) => item.field === 'agreements')?.boardCardId,
    ).toBe(agreement.cardId);
    expect(activeMeetingDecision(await f.state(), saved.decision.versionId)).toEqual(
      saved.decision,
    );
    expect(
      await f.service.adopt('meeting', { commandId: 'half', minutesId: 'r2', content }),
    ).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('does not turn a saved goal into a generated one on replay without an adoption hash', async () => {
    const f = await setup();
    const session = await f.repository.getSession('meeting');
    if (!session?.meeting) throw new Error('fixture meeting missing');
    const request = { commandId: 'saved', content };
    const saved = {
      ...request,
      versionId: 'v1',
      supersedesVersionId: null,
      createdAt: f.clock.nowIso(),
    };
    await f.repository.updateSession('meeting', {
      expectedRevision: session.revision,
      meeting: { ...session.meeting, decisions: [saved] },
    });
    expect(await f.service.adopt('meeting', { ...request, generatedGoal: true })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
  });

  it('edits create new immutable versions and withdrawal is an idempotent human record', async () => {
    const f = await setup();
    await f.record();
    const minutesId = (await f.minutes()).minutesId;
    const request = {
      commandId: 'adopt1',
      minutesId,
      candidateId: 'keep',
      content: { ...content, actions: ['Check latency'] },
    };
    const first = await f.service.adopt('meeting', request);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await f.service.adopt('meeting', request)).toEqual(first);
    expect(await f.service.adopt('meeting', { ...request, content })).toMatchObject({
      ok: false,
      error: 'conflict',
    });
    const updated = await f.service.adopt('meeting', {
      ...request,
      commandId: 'adopt2',
      supersedesVersionId: first.decision.versionId,
      content: { ...content, goal: 'Validate before keeping' },
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const state = await f.state();
    expect(state.decisions).toHaveLength(2);
    expect(state.decisions?.[0]?.content).toEqual(request.content);
    expect(activeMeetingDecision(state, first.decision.versionId)).toBeNull();
    expect(activeMeetingDecision(state, updated.decision.versionId)).toEqual(updated.decision);
    const withdrawal = {
      commandId: 'withdraw',
      versionId: updated.decision.versionId,
      reason: 'Need further discussion',
    };
    const result = await f.service.withdraw('meeting', withdrawal);
    expect(result.ok).toBe(true);
    expect(await f.service.withdraw('meeting', withdrawal)).toEqual(result);
    expect(activeMeetingDecision(await f.state(), updated.decision.versionId)).toBeNull();
    expect((await f.state()).decisionWithdrawals).toHaveLength(1);
    expect(f.transport.startRun).not.toHaveBeenCalled();
  });

  it('old stored meetings remain valid, and non-secretary rounds cannot become minutes', async () => {
    const f = await setup();
    const state = await f.state();
    expect(MeetingState.safeParse(state).success).toBe(true);
    expect(
      await recordMeetingMinutes(
        { repository: f.repository, transport: f.transport, clock: f.clock },
        'meeting',
        'r1',
      ),
    ).toMatchObject({ ok: false, error: 'invalid' });
    expect((await f.state()).minutes ?? []).toEqual([]);
  });

  it('a storage failure does not acknowledge adoption or consume its command', async () => {
    const f = await setup();
    await f.record();
    const minutesId = (await f.minutes()).minutesId;
    const update = vi
      .spyOn(f.repository, 'updateSession')
      .mockResolvedValueOnce({ ok: false, error: 'storage_unavailable', message: 'disk full' });
    const input = { commandId: 'adopt1', minutesId, candidateId: 'keep', content };
    expect(await f.service.adopt('meeting', input)).toMatchObject({
      ok: false,
      error: 'storage_unavailable',
    });
    expect((await f.state()).decisions ?? []).toHaveLength(0);
    expect((await f.service.adopt('meeting', input)).ok).toBe(true);
    update.mockRestore();
  });
  it('unavailable source records retry safely, while cancelled secretary output stays unadoptable', async () => {
    const f = await setup();
    vi.mocked(f.transport.getSnapshot).mockRejectedValueOnce(new Error('temporarily offline'));
    expect(await f.record()).toMatchObject({ ok: false, error: 'storage_unavailable' });
    expect((await f.state()).minutes ?? []).toHaveLength(0);
    expect((await f.record()).ok).toBe(true);
    const g = await setup();
    const session = await g.repository.getSession('meeting');
    if (!session?.meeting) throw new Error('fixture meeting missing');
    await g.repository.updateSession('meeting', {
      expectedRevision: session.revision,
      meeting: {
        ...session.meeting,
        rounds: session.meeting.rounds.map((round) =>
          round.roundId === 'r2' ? { ...round, stoppedAt: g.clock.nowIso() } : round,
        ),
      },
    });
    expect(await g.record()).toMatchObject({ ok: false, error: 'invalid' });
    expect((await g.state()).minutes ?? []).toHaveLength(0);
  });

  it('concurrent retries create one version and stale replacements cannot fork it', async () => {
    const f = await setup();
    await f.record();
    const source = (await f.state()).minutes?.[0];
    if (!source) throw new Error('fixture minutes missing');
    const input = { commandId: 'adopt', minutesId: source.minutesId, candidateId: 'keep', content };
    const results = await Promise.all([
      f.service.adopt('meeting', input),
      f.service.adopt('meeting', input),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect((await f.state()).decisions).toHaveLength(1);
    const first = results[0];
    if (!first?.ok) throw new Error('decision missing');
    const changes = await Promise.all([
      f.service.adopt('meeting', {
        ...input,
        commandId: 'replace1',
        supersedesVersionId: first.decision.versionId,
      }),
      f.service.adopt('meeting', {
        ...input,
        commandId: 'replace2',
        supersedesVersionId: first.decision.versionId,
      }),
    ]);
    expect(changes.filter((result) => result.ok)).toHaveLength(1);
    expect(changes.filter((result) => !result.ok)).toEqual([
      expect.objectContaining({ error: 'conflict' }),
    ]);
    expect((await f.state()).decisions).toHaveLength(2);
  });
});

it('preserves host item ids through an edited and reordered decision', async () => {
  const f = await setup();
  await f.record();
  const req = { minutesId: 'r2', candidateId: 'keep', commandId: 'adopt', content };
  const first = await f.service.adopt('meeting', req);
  if (!first.ok) throw Error(first.message);
  const actions = first.decision.itemMetadata!.filter((m) => m.field === 'actions');
  expect(actions).toHaveLength(2);
  const changed = await f.service.adopt('meeting', {
    ...req,
    commandId: 'edit',
    supersedesVersionId: first.decision.versionId,
    content: { ...content, actions: ['Recheck latency', 'Keep the service'] },
    itemMetadata: [
      { ...actions[1]!, index: 0 },
      { ...actions[0]!, index: 1 },
    ],
  });
  expect(changed).toMatchObject({
    ok: true,
    decision: { itemMetadata: expect.arrayContaining([{ ...actions[1], index: 0 }]) },
  });
});

it('checks edited provenance against succeeded participant runs before saving the new version', async () => {
  const f = await setup();
  await f.record();
  const base = { minutesId: 'r2', candidateId: 'keep', content, commandId: 'adopt' };
  const first = await f.service.adopt('meeting', base);
  if (!first.ok) throw Error(first.message);
  const item = first.decision.itemMetadata![0]!;
  const edit = { ...base, commandId: 'replace', supersedesVersionId: first.decision.versionId };
  expect(
    await f.service.adopt('meeting', {
      ...edit,
      itemMetadata: [{ ...item, sourceRefs: [{ roundId: 'missing', participantId: 'a' }] }],
    }),
  ).toMatchObject({ ok: false, error: 'invalid' });
  expect(
    await f.service.adopt('meeting', {
      ...edit,
      itemMetadata: [{ ...item, sourceRefs: [{ roundId: 'r1', participantId: 'a' }] }],
    }),
  ).toMatchObject({ ok: true });
});
