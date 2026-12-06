import {
  canonicalJson,
  type MeetingAnswerReference,
  type MeetingBoardRequest,
  MeetingBoardState,
  MeetingDecisionContent,
  type MeetingDecisionItemMeta,
  type MeetingDecisionPoint,
  type MeetingLiveNotesDocument,
  type MeetingMinutes,
  type MeetingNoteLine,
  type MeetingState,
} from '@corral/contracts';
import { sha256Hex } from './definition-hash.ts';

type Card = MeetingBoardState['cards'][number];
type Group = MeetingBoardState['alternativeGroups'][number];
type Entry = {
  kind: Card['kind'];
  title?: string | undefined;
  text: string;
  sourceRefs: MeetingAnswerReference[];
};
interface Notes {
  cards: Card[];
  points: { group: Omit<Group, 'cardIds'>; options: Card[] }[];
}

export const meetingCommandHash = (value: unknown) => sha256Hex(canonicalJson(value));
function emptyBoard(): MeetingBoardState {
  return { cards: [], alternativeGroups: [], challenges: [], cardDispositions: [], commands: [] };
}

export const meetingNoteLine = (line: MeetingNoteLine) =>
  typeof line === 'string' ? { text: line } : line;

const sameWords = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();

function notes(
  source: readonly string[],
  entries: readonly Entry[],
  decisionPoints: readonly MeetingDecisionPoint[],
): Notes {
  let made = 0;
  const card = ({ kind, title, text, sourceRefs }: Entry): Card => ({
    cardId: `card_${meetingCommandHash([...source, kind, made++])}`,
    kind,
    ...(title ? { title } : {}),
    text,
    sourceRefs,
  });
  return {
    cards: entries.map(card),
    points: decisionPoints.map((point, index) => ({
      group: {
        groupId: `group_${meetingCommandHash([...source, 'point', index])}`,
        label: point.title,
        proposedBy: 'secretary',
      },
      options: point.options.map(({ title, text, sources }) =>
        card({ kind: 'claim', title, text, sourceRefs: sources }),
      ),
    })),
  };
}

function minutesNotes(minutes: MeetingMinutes): Notes {
  const doc = minutes.document;
  if (!doc) return { cards: [], points: [] };
  return notes(
    [minutes.minutesId],
    [
      ...doc.issues.map((line) => ({
        kind: 'issue' as const,
        ...meetingNoteLine(line),
        sourceRefs: [],
      })),
      ...doc.claims.map(({ title, text, ...ref }) => ({
        kind: 'claim' as const,
        title,
        text,
        sourceRefs: [ref],
      })),
      ...doc.agreements.map(({ title, text, supporters }) => ({
        kind: 'agreement' as const,
        title,
        text,
        sourceRefs: supporters,
      })),
      ...doc.remainingDissent.map(({ title, text, ...ref }) => ({
        kind: 'dissent' as const,
        title,
        text,
        sourceRefs: [ref],
      })),
      ...doc.unverifiedFacts.map((line) => ({
        kind: 'unverified' as const,
        ...meetingNoteLine(line),
        sourceRefs: [],
      })),
      ...doc.candidates.map((candidate) => ({
        kind: 'candidate' as const,
        text: candidate.content.goal,
        sourceRefs: [],
      })),
    ],
    doc.decisionPoints ?? [],
  );
}

function withNotes(board: MeetingBoardState, added: Notes) {
  const cards = [...board.cards];
  const alternativeGroups = [...board.alternativeGroups];
  const cardIds: string[] = [];
  const place = (card: Card) => {
    const same = cards.find(
      (c) => c.kind === card.kind && sameWords(c.text) === sameWords(card.text),
    );
    if (same) return same.cardId;
    cards.push(card);
    cardIds.push(card.cardId);
    return card.cardId;
  };
  for (const card of added.cards) place(card);
  for (const { group, options } of added.points) {
    const known = (option: Card) =>
      cards.find((c) => c.kind === 'claim' && sameWords(c.text) === sameWords(option.text))?.cardId;
    const kept = [...new Set(options.map((option) => known(option) ?? option.cardId))];
    if (
      kept.length < 2 ||
      alternativeGroups.some(
        (g) =>
          sameWords(g.label) === sameWords(group.label) ||
          kept.every((id) => g.cardIds.includes(id)),
      )
    )
      continue;
    alternativeGroups.push({ ...group, cardIds: [...new Set(options.map(place))] });
  }
  return { board: { ...board, cards, alternativeGroups }, cardIds };
}

export function currentMeetingBoard(meeting: MeetingState): MeetingBoardState {
  return (
    meeting.board ??
    (meeting.minutes ?? []).reduce(
      (board, minutes) => withNotes(board, minutesNotes(minutes)).board,
      emptyBoard(),
    )
  );
}
export function boardWithMinutes(meeting: MeetingState, minutes: MeetingMinutes) {
  return withNotes(currentMeetingBoard(meeting), minutesNotes(minutes)).board;
}
export function boardWithLiveNotes(
  meeting: MeetingState,
  roundId: string,
  doc: MeetingLiveNotesDocument,
) {
  return withNotes(
    currentMeetingBoard(meeting),
    notes(
      ['live', roundId],
      [
        ...doc.agreements.map(({ title, text, supporters }) => ({
          kind: 'agreement' as const,
          title,
          text,
          sourceRefs: supporters,
        })),
        ...doc.remainingDissent.map(({ title, text, ...ref }) => ({
          kind: 'dissent' as const,
          title,
          text,
          sourceRefs: [ref],
        })),
        ...doc.unverifiedFacts.map(({ title, text, sources }) => ({
          kind: 'unverified' as const,
          title,
          text,
          sourceRefs: sources ?? [],
        })),
      ],
      doc.decisionPoints,
    ),
  );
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
  const group =
    'groupId' in action
      ? board.alternativeGroups.find((g) => g.groupId === action.groupId)
      : undefined;
  if ('groupId' in action && !group) return invalid('Unknown alternative group.');
  const itemId = (cardId: string) => `item_${meetingCommandHash(cardId)}`;
  const undisposed = (cardIds: readonly string[]) =>
    board.cardDispositions.filter((d) => !cardIds.includes(d.cardId));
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
    case 'ungroup_alternatives':
      board.alternativeGroups = board.alternativeGroups.filter((g) => g !== group);
      break;
    case 'choose_alternative':
      if (!group!.cardIds.includes(action.cardId))
        return invalid('Choose one of the alternatives in this group.');
      board.cardDispositions = [
        ...undisposed(group!.cardIds),
        ...group!.cardIds
          .filter((cardId) => board.cards.some((c) => c.cardId === cardId))
          .map((cardId) =>
            cardId === action.cardId
              ? {
                  disposition: 'adopted' as const,
                  cardId,
                  itemId: itemId(cardId),
                  field: action.field,
                }
              : { disposition: 'rejected' as const, cardId, itemId: itemId(cardId) },
          ),
      ];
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
    case 'set_card_disposition':
      if ((action.disposition === 'adopted') !== Boolean(action.field))
        return invalid('Only adoption takes a decision field.');
      board.cardDispositions = undisposed([action.cardId]);
      board.cardDispositions.push(
        action.field
          ? {
              disposition: 'adopted',
              cardId: action.cardId,
              itemId: itemId(action.cardId),
              field: action.field,
            }
          : { disposition: 'rejected', cardId: action.cardId, itemId: itemId(action.cardId) },
      );
      break;
    case 'clear_card_disposition':
      if (
        new Set(action.cardIds).size !== action.cardIds.length ||
        action.cardIds.some((id) => !board.cards.some((c) => c.cardId === id))
      )
        return invalid('Choose distinct existing cards.');
      board.cardDispositions = undisposed(action.cardIds);
      break;
    case 'set_live_notes':
      break;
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
