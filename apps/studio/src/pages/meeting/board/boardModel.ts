import type {
  MeetingAnswerReference,
  MeetingBoardState,
  MeetingDecisionContent,
  MeetingView,
} from '@corral/contracts';

export type BoardCard = MeetingBoardState['cards'][number];
export type BoardDisposition = MeetingBoardState['cardDispositions'][number];
export type DecisionField = Exclude<keyof MeetingDecisionContent, 'goal'>;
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

export interface PointEntry {
  kind: 'point';
  id: string;
  question: string;
  topic: string;
  roundId: string | null;
  cards: BoardCard[];
  chosen: BoardCard[];
  passed: ReadonlySet<string>;
  settled: boolean;
  ruledIn: string | null;
  core: boolean;
  contested: boolean;
}
export interface CardEntry {
  kind: 'card';
  id: string;
  card: BoardCard;
  ruling: BoardDisposition | null;
  core: boolean;
  contested: boolean;
}
export type BoardEntry = PointEntry | CardEntry;

export interface MeetingLanes {
  decide: BoardEntry[];
  verify: CardEntry[];
  settled: BoardEntry[];
  agreed: CardEntry[];
  record: {
    issues: BoardCard[];
    speakers: { participantId: string | null; cards: BoardCard[] }[];
    count: number;
  };
  decided: number;
  open: number;
  empty: boolean;
}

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

const coreFirst = <T extends { core: boolean }>(entries: T[]) =>
  entries.toSorted((a, b) => Number(b.core) - Number(a.core));

export function meetingLanes(view: MeetingView): MeetingLanes {
  const record: MeetingLanes['record'] = { issues: [], speakers: [], count: 0 };
  const lanes: MeetingLanes = {
    decide: [],
    verify: [],
    settled: [],
    agreed: [],
    record,
    decided: 0,
    open: 0,
    empty: true,
  };
  const board = view.board;
  if (!board) return lanes;
  const rulings = new Map(board.cardDispositions.map((d, at) => [d.cardId, { ...d, at }]));
  const roundAt = new Map(view.rounds.map((round, index) => [round.roundId, index]));
  const readIn = new Map(
    (view.liveNotes?.readings ?? []).flatMap((reading) =>
      reading.cardIds.map((id) => [id, reading.roundId] as const),
    ),
  );
  const contests = new Set(
    board.cards.flatMap((card) =>
      card.contests && !rulings.has(card.cardId) ? [card.contests] : [],
    ),
  );
  const ruledAt = new Map<string, number>();
  const grouped = new Set<string>();
  for (const group of board.alternativeGroups) {
    const cards = group.cardIds.flatMap((id) => {
      const card = board.cards.find((c) => c.cardId === id);
      if (!card || grouped.has(id)) return [];
      grouped.add(id);
      return [card];
    });
    if (!cards.length) continue;
    const spoken = cards
      .flatMap((card) => card.sourceRefs.map((ref) => ref.roundId))
      .filter((id) => roundAt.has(id))
      .toSorted((a, b) => (roundAt.get(b) ?? 0) - (roundAt.get(a) ?? 0))[0];
    const roundId =
      [group.roundId, ...cards.map((card) => readIn.get(card.cardId)), spoken].find(
        (id) => id !== undefined && roundAt.has(id),
      ) ?? null;
    const settled = cards.every((card) => rulings.has(card.cardId));
    const entry: PointEntry = {
      kind: 'point',
      id: group.groupId,
      question: group.label,
      topic: group.topic ?? group.label,
      roundId,
      cards,
      chosen: cards.filter((card) => rulings.get(card.cardId)?.disposition === 'adopted'),
      passed: new Set(
        cards
          .filter((card) => rulings.get(card.cardId)?.disposition === 'rejected')
          .map((card) => card.cardId),
      ),
      settled,
      ruledIn: settled
        ? (cards.map((card) => rulings.get(card.cardId)?.roundId).find(Boolean) ?? null)
        : null,
      core: group.importance === 'core',
      contested: contests.has(group.groupId) || cards.some((card) => contests.has(card.cardId)),
    };
    if (settled)
      ruledAt.set(entry.id, Math.max(...cards.map((c) => rulings.get(c.cardId)?.at ?? 0)));
    lanes[settled ? 'settled' : 'decide'].push(entry);
  }
  for (const card of board.cards) {
    if (grouped.has(card.cardId) || card.kind === 'candidate') continue;
    const ruling = rulings.get(card.cardId) ?? null;
    const entry: CardEntry = {
      kind: 'card',
      id: card.cardId,
      card,
      ruling,
      core: card.importance === 'core',
      contested: contests.has(card.cardId),
    };
    if (ruling) {
      ruledAt.set(card.cardId, rulings.get(card.cardId)?.at ?? 0);
      lanes.settled.push(entry);
    } else if (card.kind === 'dissent') lanes.decide.push(entry);
    else if (card.kind === 'unverified') lanes.verify.push(entry);
    else if (card.kind === 'agreement') lanes.agreed.push(entry);
    else if (card.kind === 'issue') record.issues.push(card);
    else {
      const participantId = card.sourceRefs[0]?.participantId ?? null;
      const speaker = record.speakers.find((s) => s.participantId === participantId);
      if (speaker) speaker.cards.push(card);
      else record.speakers.push({ participantId, cards: [card] });
    }
  }
  record.count =
    record.issues.length + record.speakers.reduce((sum, speaker) => sum + speaker.cards.length, 0);
  const taken = lanes.settled.filter(
    (entry) =>
      entry.kind === 'point' ||
      entry.card.kind !== 'agreement' ||
      entry.ruling?.disposition === 'adopted',
  );
  const decided = taken.length + lanes.agreed.length;
  return {
    decide: coreFirst(lanes.decide),
    verify: coreFirst(lanes.verify),
    settled: lanes.settled.toSorted((a, b) => (ruledAt.get(b.id) ?? 0) - (ruledAt.get(a.id) ?? 0)),
    agreed: coreFirst(lanes.agreed),
    record,
    decided,
    open: lanes.decide.length,
    empty:
      !lanes.settled.length && !lanes.agreed.length && !lanes.decide.length && !lanes.verify.length,
  };
}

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

export type RulingWord = 'accepted' | 'passed' | 'dropped' | 'checked' | 'later' | AdoptField;
export function rulingWord(card: BoardCard, ruling: BoardDisposition): RulingWord {
  if (ruling.disposition === 'rejected') return card.kind === 'agreement' ? 'dropped' : 'passed';
  if (card.kind === 'dissent' && ruling.field === 'scope') return 'accepted';
  if (card.kind === 'unverified' && ruling.field === 'evidence') return 'checked';
  if (card.kind === 'unverified' && ruling.field === 'risks') return 'later';
  return ruling.field === 'rejectedAlternatives' ? 'passed' : ruling.field;
}
