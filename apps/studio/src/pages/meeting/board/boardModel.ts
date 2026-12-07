import type {
  MeetingAnswerReference,
  MeetingBoardState,
  MeetingDecisionContent,
  MeetingDecisionVersion,
  MeetingView,
} from '@corral/contracts';
import { activeMeetingDecision, meetingAnchored } from '@corral/core';

export type BoardCard = MeetingBoardState['cards'][number];
export type BoardDisposition = MeetingBoardState['cardDispositions'][number];
export type DecisionField = Exclude<keyof MeetingDecisionContent, 'goal'>;
export type AdoptField = Exclude<DecisionField, 'rejectedAlternatives'>;
export type Lane = 'decide' | 'verify' | 'settled';
export type LaneId = Lane | 'record';
export type Candidate = { candidateId: string; content: MeetingDecisionContent };
export type CandidateRef = { minutesId: string; candidate: Candidate };

export const LANES: readonly Lane[] = ['decide', 'verify', 'settled'];

export const ADOPT_FIELDS: readonly AdoptField[] = [
  'scope',
  'excludedScope',
  'acceptanceCriteria',
  'remainingDissent',
  'evidence',
  'risks',
  'actions',
];

export const defaultField = (card: BoardCard): AdoptField =>
  card.kind === 'unverified'
    ? 'risks'
    : card.kind === 'claim' || card.kind === 'pin'
      ? 'evidence'
      : 'scope';

export const letter = (index: number) => String.fromCharCode(65 + (index % 26));

export interface AlternativeEntry {
  kind: 'alternatives';
  id: string;
  groupId: string;
  label: string;
  proposedBySecretary: boolean;
  cards: BoardCard[];
  settled: boolean;
}
export interface CardEntry {
  kind: 'card';
  id: string;
  card: BoardCard;
}
export type BoardEntry = AlternativeEntry | CardEntry;

export interface BoardLanes {
  lanes: Record<Lane, BoardEntry[]>;
  record: {
    issues: BoardCard[];
    speakers: { participantId: string | null; cards: BoardCard[] }[];
    count: number;
  };
  dispositions: ReadonlyMap<string, BoardDisposition>;
  total: number;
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

export function challengeAwaited(view: MeetingView, cardId: string) {
  return (view.board?.challenges ?? []).some(
    (challenge) =>
      challenge.cardId === cardId &&
      !view.rounds
        .find((round) => round.roundId === challenge.roundId)
        ?.answers.some((answer) => answer.status === 'answered'),
  );
}

export function boardLanes(view: MeetingView): BoardLanes {
  const board = view.board;
  const lanes: Record<Lane, BoardEntry[]> = { decide: [], verify: [], settled: [] };
  const record: BoardLanes['record'] = { issues: [], speakers: [], count: 0 };
  const dispositions = new Map((board?.cardDispositions ?? []).map((d) => [d.cardId, d]));
  if (!board) return { lanes, record, dispositions, total: 0 };
  const grouped = new Set<string>();
  for (const group of board.alternativeGroups) {
    const cards = group.cardIds.flatMap((id) => {
      const card = board.cards.find((c) => c.cardId === id);
      if (!card || grouped.has(id)) return [];
      grouped.add(id);
      return [card];
    });
    if (!cards.length) continue;
    const settled = cards.every((card) => dispositions.has(card.cardId));
    lanes[settled ? 'settled' : 'decide'].push({
      kind: 'alternatives',
      id: group.groupId,
      groupId: group.groupId,
      label: group.label,
      proposedBySecretary: group.proposedBy === 'secretary',
      cards,
      settled,
    });
  }
  for (const card of board.cards) {
    if (grouped.has(card.cardId) || card.kind === 'candidate') continue;
    const entry: CardEntry = { kind: 'card', id: card.cardId, card };
    if (dispositions.has(card.cardId)) lanes.settled.push(entry);
    else if (challengeAwaited(view, card.cardId)) lanes.verify.push(entry);
    else if (card.kind === 'dissent') lanes.decide.push(entry);
    else if (card.kind === 'unverified') lanes.verify.push(entry);
    else if (card.kind === 'agreement') lanes.settled.push(entry);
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
  return {
    lanes,
    record,
    dispositions,
    total: LANES.reduce((sum, lane) => sum + lanes[lane].length, record.count),
  };
}

export function laneOfCard(layout: BoardLanes, cardId: string): LaneId | null {
  for (const lane of LANES)
    if (
      layout.lanes[lane].some((entry) =>
        entry.kind === 'card'
          ? entry.card.cardId === cardId
          : entry.cards.some((card) => card.cardId === cardId),
      )
    )
      return lane;
  const inRecord =
    layout.record.issues.some((card) => card.cardId === cardId) ||
    layout.record.speakers.some((speaker) => speaker.cards.some((card) => card.cardId === cardId));
  return inRecord ? 'record' : null;
}

export const entryCards = (entry: BoardEntry) =>
  entry.kind === 'card' ? [entry.card] : entry.cards;

export const firstLane = (layout: BoardLanes): Lane =>
  LANES.find((lane) => layout.lanes[lane].length > 0) ?? 'decide';

export function cardForLink(view: MeetingView, link: string | null | undefined): string | null {
  if (!link) return null;
  const board = view.board;
  if (board?.cards.some((card) => card.cardId === link)) return link;
  const disposed = board?.cardDispositions.find((d) => d.itemId === link)?.cardId;
  if (disposed) return disposed;
  for (const decision of view.decisions ?? [])
    for (const meta of decision.itemMetadata ?? [])
      if (meta.itemId === link && meta.boardCardId) return meta.boardCardId;
  return null;
}

export type DecisionGate =
  | { kind: 'decision'; decision: MeetingDecisionVersion; number: number }
  | { kind: 'candidates'; candidates: CandidateRef[] }
  | { kind: 'waiting' };

export function meetingCandidates(view: MeetingView): CandidateRef[] {
  return (view.minutes ?? []).toReversed().flatMap((minutes) =>
    (minutes.document?.candidates ?? []).map((candidate) => ({
      minutesId: minutes.minutesId,
      candidate,
    })),
  );
}

export const adoptedFrom = (view: MeetingView, ref: CandidateRef) =>
  (view.decisions ?? []).some(
    (decision) =>
      decision.minutesId === ref.minutesId && decision.candidateId === ref.candidate.candidateId,
  );

export function decisionGate(view: MeetingView): DecisionGate {
  const decisions = view.decisions ?? [];
  const at = decisions.findLastIndex((decision) =>
    Boolean(activeMeetingDecision(view, decision.versionId)),
  );
  const decision = decisions[at];
  if (decision) return { kind: 'decision', decision, number: at + 1 };
  const all = meetingCandidates(view);
  const candidates = [
    ...all.filter((ref) => !adoptedFrom(view, ref)),
    ...all.filter((ref) => adoptedFrom(view, ref)),
  ];
  return candidates.length ? { kind: 'candidates', candidates } : { kind: 'waiting' };
}

export function openItems(view: MeetingView) {
  const disposed = new Set((view.board?.cardDispositions ?? []).map((d) => d.cardId));
  const open = (kind: BoardCard['kind']) =>
    (view.board?.cards ?? []).filter((card) => card.kind === kind && !disposed.has(card.cardId))
      .length;
  return { dissent: open('dissent'), unverified: open('unverified') };
}

export function unfiledDispositions(view: MeetingView, decision: MeetingDecisionVersion) {
  const filed = new Set((decision.itemMetadata ?? []).map((item) => item.itemId));
  return (view.board?.cardDispositions ?? []).filter(
    (d) => !filed.has(d.itemId) && view.board?.cards.some((card) => card.cardId === d.cardId),
  ).length;
}

export type NoteKind = 'agreement' | 'dissent' | 'unverified';
const NOTE_KINDS: readonly NoteKind[] = ['agreement', 'dissent', 'unverified'];

export interface DecisionPoint {
  id: string;
  question: string;
  topic: string;
  roundId: string | null;
  cards: BoardCard[];
  chosen: BoardCard[];
  passed: ReadonlySet<string>;
  settled: boolean;
  anchored: boolean;
  contested: boolean;
}
export interface RoundNotes {
  points: DecisionPoint[];
  raised: BoardCard[];
  counts: Record<NoteKind, number>;
  first: string | null;
}
export interface AnchorItem {
  id: string;
  label: string;
  value: string | null;
  state: 'decided' | 'open' | 'review' | 'contesting';
  note: NoteKind | null;
  roundId: string | null;
  cardId: string;
}
export interface DecisionTrail {
  points: DecisionPoint[];
  rounds: ReadonlyMap<string, RoundNotes>;
  anchors: AnchorItem[];
  decided: number;
  open: number;
  reading: boolean;
  empty: boolean;
}

export const conclusionOf = (point: DecisionPoint) =>
  point.chosen.map((card) => card.title ?? card.text).join(' · ') || null;

export const contestedName = (view: MeetingView, card: BoardCard) => {
  const board = view.board;
  if (!board || !card.contests) return null;
  const group = board.alternativeGroups.find(
    (g) => g.groupId === card.contests || g.cardIds.includes(card.contests ?? ''),
  );
  if (group) return group.topic ?? group.label;
  const target = board.cards.find((c) => c.cardId === card.contests);
  return target ? (target.title ?? target.text) : null;
};

export function decisionTrail(view: MeetingView): DecisionTrail {
  const board = view.board;
  const reading = Boolean(view.liveNotes?.readingRoundId);
  const rounds = new Map<string, RoundNotes>();
  if (!board)
    return { points: [], rounds, anchors: [], decided: 0, open: 0, reading, empty: !reading };
  const layout = boardLanes(view);
  const ruled = layout.dispositions;
  const roundAt = new Map(view.rounds.map((round, index) => [round.roundId, index]));
  const readings = view.liveNotes?.readings ?? [];
  const readRound = new Map(
    readings.flatMap((reading) => reading.cardIds.map((id) => [id, reading.roundId] as const)),
  );
  const contests = new Set(
    board.cards.flatMap((card) =>
      card.contests && !ruled.has(card.cardId) ? [card.contests] : [],
    ),
  );
  const notesOf = (roundId: string) => {
    const known = rounds.get(roundId);
    if (known) return known;
    const made: RoundNotes = {
      points: [],
      raised: [],
      counts: { agreement: 0, dissent: 0, unverified: 0 },
      first: null,
    };
    rounds.set(roundId, made);
    return made;
  };
  const grouped = new Set<string>();
  const entries = new Map(
    [...layout.lanes.decide, ...layout.lanes.settled].flatMap((entry) =>
      entry.kind === 'alternatives' ? [[entry.groupId, entry] as const] : [],
    ),
  );
  const points = board.alternativeGroups.flatMap((group) => {
    const entry = entries.get(group.groupId);
    if (!entry) return [];
    for (const card of entry.cards) grouped.add(card.cardId);
    const sourced = entry.cards
      .flatMap((card) => card.sourceRefs.map((ref) => ref.roundId))
      .filter((id) => roundAt.has(id))
      .sort((a, b) => (roundAt.get(b) ?? 0) - (roundAt.get(a) ?? 0))[0];
    const roundId =
      [group.roundId, entry.cards.map((card) => readRound.get(card.cardId)).find(Boolean)].find(
        (id) => id !== undefined && roundAt.has(id),
      ) ??
      sourced ??
      null;
    const point: DecisionPoint = {
      id: entry.groupId,
      question: entry.label,
      topic: group.topic ?? entry.label,
      roundId,
      cards: entry.cards,
      chosen: entry.cards.filter((card) => ruled.get(card.cardId)?.disposition === 'adopted'),
      passed: new Set(
        entry.cards
          .filter((card) => ruled.get(card.cardId)?.disposition === 'rejected')
          .map((card) => card.cardId),
      ),
      settled: entry.settled,
      anchored: meetingAnchored(board, entry.groupId),
      contested:
        contests.has(entry.groupId) || entry.cards.some((card) => contests.has(card.cardId)),
    };
    if (roundId) notesOf(roundId).points.push(point);
    return [point];
  });
  for (const reading of readings) {
    if (!roundAt.has(reading.roundId)) continue;
    for (const id of reading.cardIds) {
      const card = board.cards.find((c) => c.cardId === id);
      const kind = NOTE_KINDS.find((k) => k === card?.kind);
      if (!card || !kind || grouped.has(id)) continue;
      const notes = notesOf(reading.roundId);
      if (meetingAnchored(board, id) || (card.contests && !ruled.has(id))) notes.raised.push(card);
      else {
        notes.counts[kind] += 1;
        notes.first ??= id;
      }
    }
  }
  const anchors: AnchorItem[] = [];
  for (const point of points)
    if (point.anchored)
      anchors.push({
        id: point.id,
        label: point.topic,
        value: point.settled ? conclusionOf(point) : null,
        state: !point.settled ? 'open' : point.contested ? 'review' : 'decided',
        note: null,
        roundId: point.roundId,
        cardId: point.cards[0]?.cardId ?? '',
      });
  for (const card of board.cards) {
    if (grouped.has(card.cardId) || card.kind === 'candidate') continue;
    if (!meetingAnchored(board, card.cardId)) continue;
    anchors.push({
      id: card.cardId,
      label: card.title ?? card.text,
      value: card.title ? card.text : null,
      state: !(ruled.has(card.cardId) || card.kind === 'agreement')
        ? contestedName(view, card)
          ? 'contesting'
          : 'open'
        : contests.has(card.cardId)
          ? 'review'
          : 'decided',
      note: NOTE_KINDS.find((kind) => kind === card.kind) ?? null,
      roundId: readRound.get(card.cardId) ?? null,
      cardId: card.cardId,
    });
  }
  const placed = new Map<string, number>([
    ...board.alternativeGroups.map(
      (group, index) => [group.groupId, board.cards.length + index] as const,
    ),
    ...board.cards.map((card, index) => [card.cardId, index] as const),
  ]);
  for (const point of points)
    placed.set(point.id, Math.max(...point.cards.map((card) => placed.get(card.cardId) ?? 0)));
  anchors.sort((a, b) => (placed.get(b.id) ?? 0) - (placed.get(a.id) ?? 0));
  const decided =
    points.filter((point) => point.settled).length +
    layout.lanes.settled.filter((entry) => entry.kind === 'card' && ruled.has(entry.card.cardId))
      .length;
  const open = layout.lanes.decide.length;
  return {
    points,
    rounds,
    anchors,
    decided,
    open,
    reading,
    empty: !reading && layout.total === 0 && decisionGate(view).kind === 'waiting',
  };
}
