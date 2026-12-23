import { expect, it } from 'vitest';
import { handoffSpeakers } from '../src/index.ts';

const said = (participantId: string) => ({ roundId: 'round_1', participantId });
const meeting = {
  config: {
    participants: [{ participantId: 'p1' }, { participantId: 'p2' }, { participantId: 'p3' }],
  },
  board: {
    cards: [
      {
        cardId: 'card_1',
        kind: 'issue' as const,
        text: 'Retry loses the draft',
        sourceRefs: [said('p2')],
      },
      { cardId: 'card_2', kind: 'dissent' as const, text: 'Too early', sourceRefs: [said('p3')] },
    ],
  },
};

it('finds who raised each criterion and who objected to it, in the roster order', () => {
  expect(
    handoffSpeakers(
      {
        criteria: ['Keeps the draft', 'Shows the reason', 'Added by the person'],
        criteriaItemMap: [
          {
            position: 1,
            itemId: 'i1',
            cardId: 'card_1',
            sourceRefs: [said('p2'), said('p2')],
            dissentCardIds: ['card_2'],
          },
          { position: 2, itemId: 'i2', sourceRefs: [said('p1'), said('p2')] },
          { position: 3, itemId: 'i3' },
        ],
      },
      meeting,
    ),
  ).toEqual([
    { participantId: 'p1', raised: ['Shows the reason'], objected: [] },
    { participantId: 'p2', raised: ['Keeps the draft', 'Shows the reason'], objected: [] },
    { participantId: 'p3', raised: [], objected: ['Too early'] },
  ]);
});

it('names nobody without a recorded source, a present participant or a card that still exists', () => {
  expect(handoffSpeakers({ criteria: ['One'] }, meeting)).toEqual([]);
  expect(
    handoffSpeakers(
      {
        criteria: ['One'],
        criteriaItemMap: [
          {
            position: 1,
            itemId: 'i1',
            sourceRefs: [said('secretary')],
            dissentCardIds: ['card_gone'],
          },
        ],
      },
      meeting,
    ),
  ).toEqual([]);
});
