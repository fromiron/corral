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

it('finds who raised an adopted scope item of the handed-off decision, and nobody for a rejected one', () => {
  const content = {
    scope: ['Written by the secretary', 'Show it before it hides'],
    rejectedAlternatives: ['Fold instead'],
  };
  const itemMetadata = [
    { itemId: 's1', field: 'scope' as const, index: 0 },
    { itemId: 's2', field: 'scope' as const, index: 1, sourceRefs: [said('p2')] },
    { itemId: 'r1', field: 'rejectedAlternatives' as const, index: 0, sourceRefs: [said('p1')] },
  ];
  const decisions = [
    { versionId: 'decision_1', content, itemMetadata },
    {
      versionId: 'decision_2',
      content: { ...content, scope: ['Later'] },
      itemMetadata: [{ itemId: 's3', field: 'scope' as const, index: 0, sourceRefs: [said('p3')] }],
    },
  ];
  expect(handoffSpeakers({ decisionVersionId: 'decision_1' }, { ...meeting, decisions })).toEqual([
    { participantId: 'p2', raised: ['Show it before it hides'], objected: [] },
  ]);
});
