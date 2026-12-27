import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { expect, it } from 'vitest';
import { meetingLanes } from './board/boardModel.ts';
import { meetingOutline } from './meetingOutline.ts';

type Round = MeetingView['rounds'][number];
const said = (participantId: string, status: 'answered' | 'running' = 'answered') => ({
  participantId,
  runId: `run_${participantId}`,
  status,
  text: status === 'answered' ? 'Said' : null,
  detail: null,
  usage: null,
});
const round = (roundId: string, change: Partial<Round> = {}) =>
  ({
    roundId,
    commandId: roundId,
    kind: 'all',
    message: `Question ${roundId}\nmore`,
    basedOnRoundId: null,
    rebuttalNo: null,
    participantIds: ['p1', 'p2'],
    createdAt: 'x',
    stoppedAt: null,
    active: false,
    answers: [said('p1'), said('p2')],
    ...change,
  }) as Round;
const card = (cardId: string, change: Record<string, unknown> = {}) => ({
  cardId,
  kind: 'dissent',
  text: `Text of ${cardId}`,
  sourceRefs: [],
  ...change,
});
function meeting(change: Record<string, unknown>) {
  return {
    sessionId: 'meeting',
    revision: 1,
    config: { participants: [] },
    queued: null,
    ...change,
    board: {
      cards: [],
      alternativeGroups: [],
      challenges: [],
      cardDispositions: [],
      commands: [],
      ...(change.board as object | undefined),
    },
  } as unknown as MeetingView;
}
const list = (view: MeetingView, rows: string[], handoffs: Partial<MeetingHandoffReceipt>[] = []) =>
  meetingOutline({
    view,
    lanes: meetingLanes(view),
    rows,
    handoffs: handoffs as MeetingHandoffReceipt[],
    words: { none: 'None of these', state: ({ state, result }) => result?.phase ?? state },
  });

it('lists what people asked, not requests for minutes or turns without a message', () => {
  const view = meeting({
    rounds: [
      round('r1'),
      round('r2', {
        message: 'Sum up',
        selection: { reason: 'request_minutes' } as unknown as NonNullable<Round['selection']>,
      }),
      round('r3', { message: null }),
    ],
  });
  expect(list(view, ['r1:message', 'r1:p1', 'r2:message'])).toEqual([
    { id: 'r1:message', kind: 'question', text: 'Question r1', row: 'r1:message' },
  ]);
});

it('places a dissent at the answer that raised it, in the order of the conversation', () => {
  const view = meeting({
    rounds: [
      round('r1'),
      round('r2', { blind: true }),
      round('r3', { collaboration: 'synthesize', blind: true }),
    ],
    board: {
      cards: [
        card('blind', { sourceRefs: [{ roundId: 'r2', participantId: 'p2' }] }),
        card('plain', { sourceRefs: [{ roundId: 'r1', participantId: 'p1' }] }),
        card('team', { sourceRefs: [{ roundId: 'r3', participantId: 'p1' }] }),
        card('ruled', { sourceRefs: [{ roundId: 'r1', participantId: 'p1' }] }),
      ],
      cardDispositions: [{ cardId: 'ruled', itemId: 'i', disposition: 'rejected' }],
    },
  });
  const rows = ['r1:message', 'r1:p1', 'r1:p2', 'r2:message', 'r2:blind', 'r3:message'];
  expect(list(view, rows).map(({ id, row, part }) => [id, row, part])).toEqual([
    ['r1:message', 'r1:message', undefined],
    ['dissent:plain', 'r1:p1', undefined],
    ['r2:message', 'r2:message', undefined],
    ['dissent:blind', 'r2:blind', 'r2:p2'],
    ['r3:message', 'r3:message', undefined],
    // An answer read in its own reader is no row of the conversation.
    ['dissent:team', null, undefined],
    ['decision:ruled', null, undefined],
  ]);
});

it('places what the person decided where it was decided, and lists no candidate, open choice or plain agreement', () => {
  const view = meeting({
    rounds: [round('r1')],
    board: {
      cards: [
        card('a', { kind: 'claim', title: 'Friday' }),
        card('b', { kind: 'claim', title: 'Monday' }),
        card('c', { kind: 'claim', title: 'Red' }),
        card('goal', { kind: 'candidate' }),
        card('agreed', { kind: 'agreement' }),
      ],
      alternativeGroups: [
        { groupId: 'day', label: 'Which day?', topic: 'Day', cardIds: ['a', 'b'], roundId: 'r1' },
        { groupId: 'color', label: 'Which color?', cardIds: ['c'], roundId: 'r1' },
      ],
      cardDispositions: [
        { cardId: 'a', itemId: 'ia', disposition: 'adopted', field: 'scope', roundId: 'r1' },
        { cardId: 'b', itemId: 'ib', disposition: 'rejected', roundId: 'r1' },
      ],
    },
  });
  const decided = list(view, ['r1:message', 'r1:notes', 'r1:decided']).filter(
    (item) => item.kind === 'decision',
  );
  expect(decided).toEqual([
    { id: 'decision:day', kind: 'decision', text: 'Day · Friday', row: 'r1:decided', part: 'day' },
  ]);
});

it('leaves out whatever a sealed round raised until it opens', () => {
  const of = (status: 'answered' | 'running') =>
    meeting({
      rounds: [round('r1', { blind: true, answers: [said('p1'), said('p2', status)] as never })],
      board: {
        cards: [
          card('early', { sourceRefs: [{ roundId: 'r1', participantId: 'p1' }] }),
          card('a', { kind: 'claim' }),
        ],
        alternativeGroups: [
          { groupId: 'g', label: 'Secret choice', cardIds: ['a'], roundId: 'r1' },
        ],
        cardDispositions: [{ cardId: 'a', itemId: 'i', disposition: 'adopted', field: 'scope' }],
      },
    });
  const rows = ['r1:message', 'r1:blind'];
  expect(list(of('running'), rows).map((item) => item.id)).toEqual(['r1:message']);
  expect(list(of('answered'), rows).map((item) => item.id)).toEqual([
    'r1:message',
    'dissent:early',
    'decision:g',
  ]);
});

it('tells handoffs of the same title apart by their meeting and command', () => {
  const view = meeting({ rounds: [round('r1')] });
  const handoff = { sourceSessionId: 'meeting', targetTitle: 'Work', state: 'started' as const };
  expect(
    list(
      view,
      ['r1:message', 'handoff:one'],
      [
        { ...handoff, commandId: 'one' },
        { ...handoff, commandId: 'two' },
      ],
    ).slice(1),
  ).toEqual([
    {
      id: 'handoff:meeting:one',
      kind: 'handoff',
      text: 'Work',
      note: 'started',
      row: 'handoff:one',
    },
    {
      id: 'handoff:meeting:two',
      kind: 'handoff',
      text: 'Work',
      note: 'started',
      row: null,
      handoff: 'two',
    },
  ]);
});
