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
  meetingTextKey as sameWords,
} from '@corral/contracts';
import { sha256Hex } from './definition-hash.ts';

type Card = MeetingBoardState['cards'][number];
type Group = MeetingBoardState['alternativeGroups'][number];
type DecisionField = Exclude<MeetingDecisionItemMeta['field'], 'agreements'>;
type Ruling = MeetingBoardState['cardDispositions'][number];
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

export { sameWords };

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
  let linked = false;
  const place = (card: Card) => {
    const at = cards.findIndex(
      (c) => c.kind === card.kind && sameWords(c.text) === sameWords(card.text),
    );
    const same = cards[at];
    if (!same) {
      cards.push(card);
      cardIds.push(card.cardId);
      return card.cardId;
    }
    const gained = {
      ...(!same.title && card.title ? { title: card.title } : {}),
      ...(card.importance === 'core' && same.importance !== 'core' ? core('core') : {}),
      ...(card.contests && !same.contests && card.contests !== same.cardId
        ? { contests: card.contests }
        : {}),
    };
    if (Object.keys(gained).length) {
      cards[at] = { ...same, ...gained };
      linked = true;
    }
    return same.cardId;
  };
  for (const card of added.cards) place(card);
  for (const { group, options } of added.points) {
    const distinct = options.filter(
      (option, at) =>
        options.findIndex((other) => sameWords(other.text) === sameWords(option.text)) === at,
    );
    const known = (option: Card) =>
      cards.find((c) => c.kind === 'claim' && sameWords(c.text) === sameWords(option.text))?.cardId;
    const kept = distinct.map((option) => known(option) ?? option.cardId);
    if (
      kept.length < 2 ||
      alternativeGroups.some(
        (g) =>
          sameWords(g.label) === sameWords(group.label) ||
          kept.every((id) => g.cardIds.includes(id)),
      )
    )
      continue;
    alternativeGroups.push({ ...group, cardIds: distinct.map(place) });
  }
  return {
    board: { ...board, cards, alternativeGroups },
    cardIds,
    changed:
      linked || cardIds.length > 0 || alternativeGroups.length > board.alternativeGroups.length,
  };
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
  const undisposed = (cardIds: readonly string[]) =>
    board.cardDispositions.filter((d) => !cardIds.includes(d.cardId));
  const ruledIn = meeting.rounds.at(-1)?.roundId;
  const ruling = (cardId: string, field: DecisionField | undefined): Ruling => {
    const at = { cardId, itemId: boardItemId(cardId), ...(ruledIn ? { roundId: ruledIn } : {}) };
    return field ? { disposition: 'adopted', field, ...at } : { disposition: 'rejected', ...at };
  };
  const choose = (cardIds: readonly string[], chosen: string, field: DecisionField) => {
    board.cardDispositions = [
      ...undisposed(cardIds),
      ...cardIds
        .filter((cardId) => board.cards.some((c) => c.cardId === cardId))
        .map((cardId) => ruling(cardId, cardId === chosen ? field : undefined)),
    ];
  };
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
      choose(group!.cardIds, action.cardId, action.field);
      break;
    case 'write_alternative': {
      const same = group!.cardIds.find((cardId) => {
        const option = board.cards.find((c) => c.cardId === cardId);
        return option && sameWords(option.text) === sameWords(action.text);
      });
      const cardId = same ?? `card_${id}`;
      if (!same) {
        board.cards.push({ cardId, kind: 'claim', text: action.text, sourceRefs: [] });
        group!.cardIds.push(cardId);
      }
      choose(group!.cardIds, cardId, 'scope');
      break;
    }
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
      board.cardDispositions = [
        ...undisposed([action.cardId]),
        ruling(action.cardId, action.field),
      ];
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

export const boardItemId = (cardId: string) => `item_${meetingCommandHash(cardId)}`;

export function meetingCardLine(board: MeetingBoardState, card: Card) {
  const question = board.alternativeGroups.find((group) =>
    group.cardIds.includes(card.cardId),
  )?.label;
  const { title, text } = card;
  const option = !title
    ? text
    : sameWords(title) === sameWords(text)
      ? title
      : `${title} (${text})`;
  return question &&
    sameWords(question) !== sameWords(title ?? text) &&
    sameWords(question) !== sameWords(text)
    ? `${question}: ${option}`
    : option;
}

export function boardRulings(board: MeetingBoardState) {
  const settled = new Set([
    ...board.cardDispositions.map((d) => d.cardId),
    ...board.alternativeGroups.flatMap((group) => group.cardIds),
  ]);
  return [
    ...board.cardDispositions,
    ...board.cards
      .filter((card) => card.kind === 'agreement' && !settled.has(card.cardId))
      .map(({ cardId }) => ({
        disposition: 'adopted' as const,
        field: 'agreements' as const,
        cardId,
        itemId: boardItemId(cardId),
      })),
  ];
}

export function meetingBoardDraft(content: MeetingDecisionContent, board: MeetingBoardState) {
  const draft = MeetingDecisionContent.parse(content);
  const itemMetadata: MeetingDecisionItemMeta[] = [];
  const taken = new Set<string>();
  for (const ruling of boardRulings(board)) {
    const card = board.cards.find((c) => c.cardId === ruling.cardId);
    if (!card) continue;
    const field = ruling.disposition === 'rejected' ? 'rejectedAlternatives' : ruling.field;
    draft[field] ??= [];
    const lines = draft[field];
    const text = meetingCardLine(board, card);
    const keys = new Set([sameWords(card.text), sameWords(text)]);
    const same = lines.findIndex(
      (line, at) => !taken.has(`${field}:${at}`) && keys.has(sameWords(line)),
    );
    const index = same >= 0 ? same : lines.length;
    lines[index] = text;
    taken.add(`${field}:${index}`);
    itemMetadata.push({
      itemId: ruling.itemId,
      field,
      index,
      boardCardId: card.cardId,
      sourceRefs: card.sourceRefs,
    });
  }
  return { content: draft, itemMetadata };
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

const FILED: Record<DecisionField, string> = {
  scope: 'Accepted into scope',
  excludedScope: 'Excluded from scope',
  acceptanceCriteria: 'Accepted as an acceptance criterion',
  remainingDissent: 'Kept as remaining dissent',
  evidence: 'Accepted as evidence',
  risks: 'Accepted as a risk',
  actions: 'Accepted as an action',
  rejectedAlternatives: 'Rejected',
};
const TURNED_DOWN: ReadonlySet<DecisionField> = new Set(['excludedScope', 'rejectedAlternatives']);

export function meetingDecisionBrief(board: MeetingBoardState, supersedes = false): string[] {
  const clip = (text: string) =>
    text.length > DECISION_TEXT ? `${text.slice(0, DECISION_TEXT)}…` : text;
  const said = (card: Card) => clip(card.title ? `${card.title} (${card.text})` : card.text);
  const mark = (target: { importance?: MeetingImportance | undefined }) =>
    target.importance === 'core' ? ' [core]' : '';
  const ruling = new Map(board.cardDispositions.map((d) => [d.cardId, d]));
  const filed = (card: Card) => {
    const ruled = ruling.get(card.cardId);
    return ruled?.disposition === 'adopted' ? ruled.field : null;
  };
  const option = (card: Card) => {
    const field = filed(card);
    return field && field !== 'scope' && field !== 'rejectedAlternatives'
      ? `${said(card)} [${FILED[field].toLowerCase()}]`
      : said(card);
  };
  const grouped = new Set<string>();
  const settled: string[] = [];
  const agreed: string[] = [];
  const open: string[] = [];
  let ruledOut = false;
  for (const group of board.alternativeGroups) {
    const options = group.cardIds.flatMap((id) => {
      const card = board.cards.find((c) => c.cardId === id);
      if (!card || grouped.has(id)) return [];
      grouped.add(id);
      return [card];
    });
    const chosen = options.filter((card) => {
      const field = filed(card);
      return field !== null && !TURNED_DOWN.has(field);
    });
    const dropped = options.filter((card) => ruling.has(card.cardId) && !chosen.includes(card));
    const pending = options.filter((card) => !ruling.has(card.cardId));
    const head = `${mark(group)}: ${clip(group.label)}`;
    const names = (cards: readonly Card[], between: string) => cards.map(option).join(between);
    if (chosen.length || (dropped.length && !pending.length))
      settled.push(
        `- Decided${head} → ${chosen.length ? names(chosen, '; ') : 'none of the options'}${
          dropped.length ? `. Not chosen: ${names(dropped, '; ')}` : ''
        }${pending.length ? `. Not ruled on: ${names(pending, '; ')}` : ''}`,
      );
    else if (dropped.length) {
      ruledOut = true;
      open.push(
        `- Still open${head} (options: ${names(pending, ' | ')}). Ruled out: ${names(dropped, '; ')}`,
      );
    } else if (options.length) open.push(`- Still open${head} (options: ${names(options, ' | ')})`);
  }
  for (const card of board.cards) {
    if (grouped.has(card.cardId) || card.kind === 'candidate') continue;
    const ruled = ruling.get(card.cardId);
    if (ruled)
      settled.push(
        `- ${ruled.disposition === 'adopted' ? FILED[ruled.field] : 'Rejected'}${mark(card)}: ${said(card)}`,
      );
    else if (card.kind === 'agreement')
      agreed.push(`- Participants agree${mark(card)}: ${said(card)}`);
    else if (card.importance !== 'core') continue;
    else open.push(`- Not ruled on [core] (${card.kind}): ${said(card)}`);
  }
  if (!settled.length && !agreed.length && !open.length)
    return supersedes
      ? [
          'The meeting whiteboard holds none of the person’s decisions now. What an earlier whiteboard list in this conversation called decided, accepted, excluded or rejected has been reopened and no longer applies.',
        ]
      : [];
  return [
    'Where the person stands, from the meeting whiteboard:',
    ...[...settled, ...agreed, ...open].slice(-DECISION_LINES),
    ...(settled.length || ruledOut
      ? [
          'Lines marked decided, accepted, kept, excluded or rejected are settled, and so is an option listed as ruled out. Build on what was chosen, leave out what was excluded or rejected, and do not bring back an option the person did not choose unless they ask to reopen it.',
        ]
      : []),
    ...(agreed.length
      ? [
          'What the participants agree on is the common ground to build on unless the person objects; it is not a question to ask again.',
        ]
      : []),
    ...(open.length
      ? ['A line still open or not ruled on is a point the person has not settled yet.']
      : []),
    ...(supersedes
      ? [
          'This list is the whiteboard as it stands now and replaces every earlier one in this conversation: a ruling it no longer shows has been reopened.',
        ]
      : []),
  ];
}
