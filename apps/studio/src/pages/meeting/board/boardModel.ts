import type {
  MeetingAnswerReference,
  MeetingBoardState,
  MeetingDecisionContent,
  MeetingDecisionVersion,
  MeetingView,
} from '@corral/contracts';
import { activeMeetingDecision } from '@corral/core';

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

export interface BoardPulse {
  counts: Record<Lane, number>;
  fresh: Record<Lane, string | null>;
  gate: DecisionGate;
  reading: boolean;
  empty: boolean;
}

export function boardPulse(view: MeetingView, seen: number): BoardPulse {
  const layout = boardLanes(view);
  const unseen = new Set((view.board?.cards ?? []).slice(seen).map((card) => card.cardId));
  const fresh = (lane: Lane) =>
    layout.lanes[lane].flatMap(entryCards).find((card) => unseen.has(card.cardId))?.cardId ?? null;
  const gate = decisionGate(view);
  const counts = {
    decide: layout.lanes.decide.length,
    verify: layout.lanes.verify.length,
    settled: layout.lanes.settled.length,
  };
  const reading = Boolean(view.liveNotes?.readingRoundId);
  return {
    counts,
    fresh: { decide: fresh('decide'), verify: fresh('verify'), settled: fresh('settled') },
    gate,
    reading,
    empty: !reading && gate.kind === 'waiting' && LANES.every((lane) => counts[lane] === 0),
  };
}
