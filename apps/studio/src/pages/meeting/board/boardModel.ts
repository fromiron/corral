import type {
  MeetingAnswerReference,
  MeetingDecisionContent,
  MeetingView,
} from '@corral/contracts';
import type { BoardCard, BoardEntry, MeetingLanes, PointEntry } from '@corral/core';

export {
  type BoardCard,
  type BoardDisposition,
  type BoardEntry,
  type CardEntry,
  type MeetingLanes,
  meetingLanes,
  type PointEntry,
} from '@corral/core';

export type DecisionField = Exclude<keyof MeetingDecisionContent, 'goal' | 'agreements'>;
export type AdoptField = Exclude<DecisionField, 'rejectedAlternatives'>;

export const ADOPT_FIELDS: readonly AdoptField[] = [
  'scope',
  'excludedScope',
  'acceptanceCriteria',
  'remainingDissent',
  'evidence',
  'risks',
  'actions',
];

export const letter = (index: number) => String.fromCharCode(65 + (index % 26));
export const cardName = (card: BoardCard) => card.title ?? card.text;

const answered = (view: MeetingView, ref: MeetingAnswerReference) =>
  view.rounds
    .find((round) => round.roundId === ref.roundId)
    ?.answers.find(
      (answer) => answer.participantId === ref.participantId && answer.status === 'answered',
    ) ?? null;

export const pinSource = (view: MeetingView, card: BoardCard) =>
  card.kind === 'pin'
    ? null
    : (card.sourceRefs.find((ref) => answered(view, ref)?.text?.includes(card.text)) ?? null);

export const conclusionOf = (point: PointEntry) => point.chosen.map(cardName).join(' · ') || null;

export function filingsOf(entry: BoardEntry, board: MeetingView['board']) {
  if (entry.kind === 'card')
    return entry.ruling?.disposition === 'adopted'
      ? [{ card: entry.card, field: entry.ruling.field }]
      : [];
  return entry.chosen.flatMap((card) => {
    const ruling = board?.cardDispositions.find((item) => item.cardId === card.cardId);
    return ruling?.disposition === 'adopted' ? [{ card, field: ruling.field }] : [];
  });
}

export function filingTone(filings: ReturnType<typeof filingsOf>) {
  if (filings.some(({ field }) => field === 'risks')) return 'risk';
  return filings.some(
    ({ card, field }) =>
      field === 'remainingDissent' || (field === 'evidence' && card.kind === 'unverified'),
  )
    ? 'unresolved'
    : 'decided';
}

export const contestedName = (view: MeetingView, card: BoardCard) => {
  const board = view.board;
  if (!board || !card.contests) return null;
  const group = board.alternativeGroups.find(
    (g) => g.groupId === card.contests || g.cardIds.includes(card.contests ?? ''),
  );
  if (group) return group.topic ?? group.label;
  const target = board.cards.find((c) => c.cardId === card.contests);
  return target ? cardName(target) : null;
};

export const entryCards = (entry: BoardEntry) =>
  entry.kind === 'card' ? [entry.card] : entry.cards;

export const inRecord = (lanes: MeetingLanes, cardId: string) =>
  lanes.record.issues.some((card) => card.cardId === cardId) ||
  lanes.record.speakers.some((speaker) => speaker.cards.some((card) => card.cardId === cardId));

export function cardForLink(view: MeetingView, link: string | null | undefined): string | null {
  if (!link) return null;
  const board = view.board;
  if (board?.cards.some((card) => card.cardId === link)) return link;
  const disposed = board?.cardDispositions.find((d) => d.itemId === link)?.cardId;
  if (disposed) return disposed;
  for (const decision of view.decisions ?? [])
    for (const meta of decision.itemMetadata ?? [])
      if (meta.itemId === link && board?.cards.some((card) => card.cardId === meta.boardCardId))
        return meta.boardCardId ?? null;
  return null;
}

export type NoteKind = 'point' | 'agreement' | 'dissent' | 'unverified';
export const NOTE_KINDS: readonly NoteKind[] = ['point', 'agreement', 'dissent', 'unverified'];
export interface RoundNote {
  roundId: string;
  counts: Record<NoteKind, number>;
  open: number;
  target: string;
}

export function roundNotes(view: MeetingView, lanes: MeetingLanes): ReadonlyMap<string, RoundNote> {
  const notes = new Map<string, { counts: RoundNote['counts']; cards: string[]; open: string[] }>();
  const add = (roundId: string, kind: NoteKind, cardId: string, open: boolean) => {
    const note = notes.get(roundId) ?? {
      counts: { point: 0, agreement: 0, dissent: 0, unverified: 0 },
      cards: [],
      open: [],
    };
    notes.set(roundId, note);
    note.counts[kind] += 1;
    note.cards.push(cardId);
    if (open) note.open.push(cardId);
  };
  const points = [...lanes.decide, ...lanes.settled].filter((entry) => entry.kind === 'point');
  const grouped = new Set(points.flatMap((point) => point.cards.map((card) => card.cardId)));
  for (const point of points)
    if (point.roundId && point.cards[0])
      add(point.roundId, 'point', point.cards[0].cardId, !point.settled);
  const open = new Set(lanes.decide.map((entry) => entry.id));
  for (const reading of view.liveNotes?.readings ?? [])
    for (const id of reading.cardIds) {
      const card = view.board?.cards.find((c) => c.cardId === id);
      const kind = NOTE_KINDS.find((k) => k === card?.kind);
      if (kind && !grouped.has(id)) add(reading.roundId, kind, id, open.has(id));
    }
  return new Map(
    [...notes].map(([roundId, { counts, cards, open }]) => [
      roundId,
      { roundId, counts, open: open.length, target: open[0] ?? cards[0] ?? '' },
    ]),
  );
}

export const deferred = (entry: BoardEntry) =>
  entry.kind === 'card' &&
  entry.ruling?.disposition === 'adopted' &&
  entry.ruling.field === 'risks';
