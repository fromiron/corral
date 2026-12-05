import {
  canonicalJson,
  type MeetingBoardRequest,
  MeetingBoardState,
  MeetingDecisionContent,
  type MeetingDecisionItemMeta,
  type MeetingMinutes,
  type MeetingState,
} from '@corral/contracts';
import { sha256Hex } from './definition-hash.ts';

export const meetingCommandHash = (value: unknown) => sha256Hex(canonicalJson(value));
function emptyBoard(): MeetingBoardState {
  return { cards: [], alternativeGroups: [], challenges: [], cardDispositions: [], commands: [] };
}

function minuteCards(minutes: MeetingMinutes): MeetingBoardState['cards'] {
  const doc = minutes.document;
  if (!doc) return [];
  const cards: MeetingBoardState['cards'] = [];
  const add = (
    kind: (typeof cards)[number]['kind'],
    text: string,
    sourceRefs: (typeof cards)[number]['sourceRefs'] = [],
  ) => {
    cards.push({
      kind,
      text,
      sourceRefs,
      cardId: `card_${meetingCommandHash([minutes.minutesId, kind, cards.length])}`,
    });
  };
  for (const text of doc.issues) add('issue', text);
  for (const { text, ...ref } of doc.claims) add('claim', text, [ref]);
  for (const { text, supporters } of doc.agreements) add('agreement', text, supporters);
  for (const { text, ...ref } of doc.remainingDissent) add('dissent', text, [ref]);
  for (const text of doc.unverifiedFacts) add('unverified', text);
  for (const candidate of doc.candidates) add('candidate', candidate.content.goal);
  return cards;
}
export function currentMeetingBoard(meeting: MeetingState): MeetingBoardState {
  return meeting.board ?? { ...emptyBoard(), cards: meeting.minutes?.flatMap(minuteCards) ?? [] };
}
export function boardWithMinutes(meeting: MeetingState, minutes: MeetingMinutes) {
  const board = currentMeetingBoard(meeting);
  return { ...board, cards: [...board.cards, ...minuteCards(minutes)] };
}

export function editBoard(
  meeting: MeetingState,
  request: MeetingBoardRequest,
  quote: string | null,
  roundId: string,
) {
  const board = MeetingBoardState.parse(currentMeetingBoard(meeting));
  const { commandId, action } = request;
  const hash = meetingCommandHash(request);
  const id = meetingCommandHash(commandId);
  const invalid = (message: string) => ({ ok: false, message }) as const;
  const card = 'cardId' in action ? board.cards.find((c) => c.cardId === action.cardId) : undefined;
  if ('cardId' in action && !card) return invalid('Unknown board card.');
  switch (action.kind) {
    case 'pin_passage':
      if (!quote?.includes(action.text))
        return invalid('Select a passage from a successful answer.');
      board.cards.push({
        cardId: `card_${id}`,
        kind: 'pin',
        text: action.text,
        sourceRefs: [action.source],
      });
      break;
    case 'group_alternatives':
      if (
        new Set(action.cardIds).size !== action.cardIds.length ||
        action.cardIds.some((id) => !board.cards.some((c) => c.cardId === id))
      )
        return invalid('Choose distinct existing cards.');
      board.alternativeGroups.push({
        groupId: `group_${id}`,
        label: action.label,
        cardIds: action.cardIds,
      });
      break;
    case 'challenge_card':
      if (
        new Set(action.participantIds).size !== action.participantIds.length ||
        action.participantIds.some(
          (id) => !meeting.config.participants.some((p) => p.participantId === id),
        )
      )
        return invalid('Choose distinct meeting participants.');
      board.challenges.push({
        cardId: action.cardId,
        roundId,
        participantIds: action.participantIds,
      });
      break;
    case 'set_card_disposition': {
      if ((action.disposition === 'adopted') !== Boolean(action.field))
        return invalid('Only adoption takes a decision field.');
      const itemId = `item_${meetingCommandHash(action.cardId)}`;
      board.cardDispositions = board.cardDispositions.filter((d) => d.cardId !== action.cardId);
      board.cardDispositions.push(
        action.field
          ? { disposition: 'adopted', cardId: action.cardId, itemId, field: action.field }
          : { disposition: 'rejected', cardId: action.cardId, itemId },
      );
      break;
    }
  }
  board.commands.push({
    commandId,
    hash,
    ...(action.kind === 'challenge_card' ? { roundId } : {}),
  });
  return { ok: true, board, card } as const;
}

export function meetingBoardDraft(content: MeetingDecisionContent, board: MeetingBoardState) {
  const draft = MeetingDecisionContent.parse(content);
  const itemMetadata: MeetingDecisionItemMeta[] = [];
  for (const disposition of board.cardDispositions) {
    const card = board.cards.find((c) => c.cardId === disposition.cardId);
    if (!card) continue;
    const field =
      disposition.disposition === 'rejected' ? 'rejectedAlternatives' : disposition.field;
    const index = draft[field].push(card.text) - 1;
    itemMetadata.push({
      itemId: disposition.itemId,
      field,
      index,
      boardCardId: card.cardId,
      sourceRefs: card.sourceRefs,
    });
  }
  return { content: draft, itemMetadata };
}
