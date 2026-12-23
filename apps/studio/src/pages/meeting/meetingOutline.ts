import type { MeetingAnswerReference, MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { firstLine, type OutlineItem } from '../../workbench/conversationOutline.ts';
import {
  type BoardCard,
  boardLanes,
  conclusionOf,
  type DecisionTrail,
  entryCards,
  LANES,
} from './board/boardModel.ts';

type Round = MeetingView['rounds'][number];

const UNSETTLED = new Set(['waiting', 'running']);
export const sealed = (round: Round) =>
  Boolean(round.blind) &&
  round.kind !== 'synthesis' &&
  round.answers.some((answer) => UNSETTLED.has(answer.status));

export interface MeetingOutlineItem extends OutlineItem {
  card?: string;
  handoff?: string;
}

const KINDS = ['question', 'dissent', 'decision', 'handoff'] as const;
const nameOfCard = (card: BoardCard) => firstLine(card.title ?? card.text);

export function meetingOutline({
  view,
  trail,
  rows,
  handoffs,
  words,
}: {
  view: MeetingView;
  trail: DecisionTrail;
  rows: readonly string[];
  handoffs: readonly MeetingHandoffReceipt[];
  words: { none: string; state(state: MeetingHandoffReceipt['state']): string };
}): MeetingOutlineItem[] {
  const at = new Map(rows.map((row, index) => [row, index]));
  const roundOf = new Map(view.rounds.map((round) => [round.roundId, round]));
  const secret = (roundId: string | null | undefined) => {
    const round = roundId ? roundOf.get(roundId) : undefined;
    return Boolean(round && sealed(round));
  };
  const hidden = (card: BoardCard) =>
    card.sourceRefs.length > 0 && card.sourceRefs.every((ref) => secret(ref.roundId));

  const answerPlace = ({ roundId, participantId }: MeetingAnswerReference) => {
    const round = roundOf.get(roundId);
    const answered = round?.answers.some(
      (answer) => answer.participantId === participantId && answer.status === 'answered',
    );
    if (!round || !answered || round.collaboration || sealed(round)) return [];
    const row = `${roundId}:${round.blind ? 'blind' : participantId}`;
    if (!at.has(row)) return [];
    return [{ row, ...(round.blind ? { part: `${roundId}:${participantId}` } : {}) }];
  };
  const notesPlace = (roundId: string | null | undefined, part: string) => {
    const row = `${roundId}:notes`;
    return roundId && at.has(row) ? { row, part } : null;
  };

  const questions = view.rounds.flatMap((round): MeetingOutlineItem[] => {
    const row = `${round.roundId}:message`;
    if (round.message === null || round.selection?.reason === 'request_minutes' || !at.has(row))
      return [];
    return [{ id: row, kind: 'question', text: firstLine(round.message), row }];
  });

  const { lanes, dispositions } = boardLanes(view);
  const single = LANES.flatMap((lane) => lanes[lane]).flatMap((entry) =>
    entry.kind === 'card' ? entryCards(entry) : [],
  );
  const dissents = single
    .filter((card) => card.kind === 'dissent' && !dispositions.has(card.cardId) && !hidden(card))
    .map((card): MeetingOutlineItem => {
      const place = card.sourceRefs.flatMap(answerPlace)[0];
      return {
        id: `dissent:${card.cardId}`,
        kind: 'dissent',
        text: nameOfCard(card),
        ...(place ?? { row: null, card: card.cardId }),
      };
    });

  const decisions = [
    ...trail.points
      .filter((point) => point.settled && !secret(point.roundId) && !point.cards.every(hidden))
      .map(
        (point): MeetingOutlineItem => ({
          id: `decision:${point.id}`,
          kind: 'decision',
          text: firstLine(`${point.topic} · ${conclusionOf(point) ?? words.none}`),
          ...(notesPlace(point.roundId, point.id) ?? {
            row: null,
            card: point.cards[0]?.cardId ?? '',
          }),
        }),
      ),
    ...single
      .filter((card) => dispositions.has(card.cardId) && !hidden(card))
      .map((card): MeetingOutlineItem => {
        const raisedIn = [...trail.rounds].find(([, notes]) => notes.raised.includes(card))?.[0];
        return {
          id: `decision:${card.cardId}`,
          kind: 'decision',
          text: nameOfCard(card),
          ...(notesPlace(raisedIn, card.cardId) ?? { row: null, card: card.cardId }),
        };
      }),
  ];

  const goals = new Map((view.decisions ?? []).map((d) => [d.versionId, d.content.goal]));
  const handed = handoffs.map(
    (receipt): MeetingOutlineItem => ({
      id: `handoff:${receipt.sourceSessionId}:${receipt.commandId}`,
      kind: 'handoff',
      text: firstLine(goals.get(receipt.decisionVersionId) ?? receipt.targetTitle ?? receipt.brief),
      note: words.state(receipt.state),
      row: null,
      handoff: receipt.commandId,
    }),
  );

  const place = (item: MeetingOutlineItem) =>
    item.row ? (at.get(item.row) ?? 0) : rows.length + KINDS.indexOf(item.kind ?? 'question');
  return [...questions, ...dissents, ...decisions, ...handed].sort((a, b) => place(a) - place(b));
}
