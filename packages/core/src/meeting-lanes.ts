import type { MeetingBoardState, MeetingView } from '@corral/contracts';

export type BoardCard = MeetingBoardState['cards'][number];
export type BoardDisposition = MeetingBoardState['cardDispositions'][number];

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
