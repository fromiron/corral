import {
  canonicalJson,
  type MeetingAnswerReference,
  type MeetingBoardRequest,
  MeetingBoardState,
  MeetingDecisionContent,
  type MeetingDecisionItemMeta,
  type MeetingDecisionPoint,
  type MeetingImportance,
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
  importance?: MeetingImportance | undefined;
  contests?: string | undefined;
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

const core = (importance: MeetingImportance | undefined) =>
  importance === 'core' ? { importance } : {};

function notes(
  source: readonly string[],
  roundId: string,
  entries: readonly Entry[],
  decisionPoints: readonly MeetingDecisionPoint[],
): Notes {
  let made = 0;
  const card = ({ kind, title, text, sourceRefs, importance, contests }: Entry): Card => ({
    cardId: `card_${meetingCommandHash([...source, kind, made++])}`,
    kind,
    ...(title ? { title } : {}),
    text,
    sourceRefs,
    ...core(importance),
    ...(contests ? { contests } : {}),
  });
  return {
    cards: entries.map(card),
    points: decisionPoints.map((point, index) => ({
      group: {
        groupId: `group_${meetingCommandHash([...source, 'point', index])}`,
        label: point.title,
        proposedBy: 'secretary',
        ...(point.topic ? { topic: point.topic } : {}),
        ...core(point.importance),
        roundId,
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
    minutes.roundId,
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
      ...doc.agreements.map(({ title, text, supporters, importance }) => ({
        kind: 'agreement' as const,
        title,
        text,
        sourceRefs: supporters,
        importance,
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
      roundId,
      [
        ...doc.agreements.map(({ title, text, supporters, importance }) => ({
          kind: 'agreement' as const,
          title,
          text,
          sourceRefs: supporters,
          importance,
        })),
        ...doc.remainingDissent.map(({ title, text, importance, contests, ...ref }) => ({
          kind: 'dissent' as const,
          title,
          text,
          sourceRefs: [ref],
          importance,
          contests,
        })),
        ...doc.unverifiedFacts.map(({ title, text, sources, importance, contests }) => ({
          kind: 'unverified' as const,
          title,
          text,
          sourceRefs: sources ?? [],
          importance,
          contests,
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
    case 'set_anchor':
      if (
        !board.cards.some((c) => c.cardId === action.targetId) &&
        !board.alternativeGroups.some((g) => g.groupId === action.targetId)
      )
        return invalid('Unknown board card or alternative group.');
      board.anchors = [
        ...(board.anchors ?? []).filter((anchor) => anchor.targetId !== action.targetId),
        { targetId: action.targetId, anchored: action.anchored },
      ];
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

export function meetingAnchored(board: MeetingBoardState, targetId: string) {
  const set = board.anchors?.find((anchor) => anchor.targetId === targetId);
  if (set) return set.anchored;
  const target =
    board.alternativeGroups.find((group) => group.groupId === targetId) ??
    board.cards.find((card) => card.cardId === targetId);
  return target?.importance === 'core';
}

const DECISION_TEXT = 240;
const DECISION_LINES = 40;

const NOTED_KINDS: ReadonlySet<string> = new Set(['agreement', 'dissent', 'unverified']);
export function meetingNotedBrief(board: MeetingBoardState): string[] {
  const grouped = new Set(board.alternativeGroups.flatMap((group) => group.cardIds));
  const noted = board.cards
    .filter((card) => NOTED_KINDS.has(card.kind) && !grouped.has(card.cardId))
    .slice(-DECISION_LINES)
    .map((card) => {
      const text = card.title ? `${card.title}: ${card.text}` : card.text;
      return `- (${card.kind}) ${text.length > DECISION_TEXT ? `${text.slice(0, DECISION_TEXT)}…` : text}`;
    });
  if (!noted.length) return [];
  return [
    'Already written on the meeting whiteboard:',
    ...noted,
    'These lines stay on the whiteboard. Leave them out of the agreements, remaining dissent and unverified facts you write, even reworded; add only what they lack.',
  ];
}

export function meetingDecisionBrief(board: MeetingBoardState): string[] {
  const clip = (text: string) =>
    text.length > DECISION_TEXT ? `${text.slice(0, DECISION_TEXT)}…` : text;
  const said = (card: Card) => clip(card.title ? `${card.title} (${card.text})` : card.text);
  const mark = (targetId: string) => (meetingAnchored(board, targetId) ? ' [core]' : '');
  const ruling = new Map(board.cardDispositions.map((d) => [d.cardId, d.disposition]));
  const grouped = new Set<string>();
  const settled: string[] = [];
  const agreed: string[] = [];
  const open: string[] = [];
  for (const group of board.alternativeGroups) {
    const options = group.cardIds.flatMap((id) => {
      const card = board.cards.find((c) => c.cardId === id);
      if (!card || grouped.has(id)) return [];
      grouped.add(id);
      return [card];
    });
    const chosen = options.filter((card) => ruling.get(card.cardId) === 'adopted');
    const dropped = options.filter((card) => ruling.get(card.cardId) === 'rejected');
    if (chosen.length || dropped.length)
      settled.push(
        `- Decided${mark(group.groupId)}: ${clip(group.label)} → ${
          chosen.length ? chosen.map(said).join('; ') : 'none of the options'
        }${dropped.length ? `. Not chosen: ${dropped.map(said).join('; ')}` : ''}`,
      );
    else if (options.length && meetingAnchored(board, group.groupId))
      open.push(
        `- Still open [core]: ${clip(group.label)} (options: ${options.map(said).join(' | ')})`,
      );
  }
  for (const card of board.cards) {
    if (grouped.has(card.cardId) || card.kind === 'candidate') continue;
    const ruled = ruling.get(card.cardId);
    if (ruled)
      settled.push(
        `- ${ruled === 'adopted' ? 'Accepted' : 'Rejected'}${mark(card.cardId)}: ${said(card)}`,
      );
    else if (!meetingAnchored(board, card.cardId)) continue;
    else if (card.kind === 'agreement') agreed.push(`- Participants agree [core]: ${said(card)}`);
    else open.push(`- Not ruled on [core] (${card.kind}): ${said(card)}`);
  }
  if (!settled.length && !agreed.length && !open.length) return [];
  return [
    'Where the person stands, from the meeting whiteboard:',
    ...[...settled, ...agreed, ...open].slice(-DECISION_LINES),
    ...(settled.length
      ? [
          'Decided, accepted and rejected lines are settled. Build on what was chosen, and do not bring back an option the person did not choose unless they ask to reopen it.',
        ]
      : []),
    ...(agreed.length
      ? [
          'What the participants agree on is the common ground to build on unless the person objects; it is not a question to ask again.',
        ]
      : []),
    ...(open.length
      ? ['A line still open or not ruled on is a core point the person has not settled yet.']
      : []),
  ];
}
