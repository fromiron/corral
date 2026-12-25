import type { MeetingAnswerReference, MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { firstLine, type OutlineItem } from '../../workbench/conversationOutline.ts';
import {
  type BoardCard,
  type BoardEntry,
  conclusionOf,
  type MeetingLanes,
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
  lanes,
  rows,
  handoffs,
  words,
}: {
  view: MeetingView;
  lanes: MeetingLanes;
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
  const decidedPlace = (roundId: string | null | undefined, part: string) => {
    const row = `${roundId}:decided`;
    return roundId && at.has(row) ? { row, part } : null;
  };

  const questions = view.rounds.flatMap((round): MeetingOutlineItem[] => {
    const row = `${round.roundId}:message`;
    if (round.message === null || round.selection?.reason === 'request_minutes' || !at.has(row))
      return [];
    return [{ id: row, kind: 'question', text: firstLine(round.message), row }];
  });

  const dissents = lanes.decide.flatMap((entry): MeetingOutlineItem[] => {
    if (entry.kind !== 'card' || hidden(entry.card)) return [];
    const place = entry.card.sourceRefs.flatMap(answerPlace)[0];
    return [
      {
        id: `dissent:${entry.id}`,
        kind: 'dissent',
        text: nameOfCard(entry.card),
        ...(place ?? { row: null, card: entry.id }),
      },
    ];
  });

  const said = (entry: BoardEntry): { text: string; card: string } | null => {
    if (entry.kind === 'card')
      return hidden(entry.card) ? null : { text: nameOfCard(entry.card), card: entry.id };
    const card = entry.cards[0];
    return !card || secret(entry.roundId) || entry.cards.every(hidden)
      ? null
      : {
          text: firstLine(`${entry.topic} · ${conclusionOf(entry) ?? words.none}`),
          card: card.cardId,
        };
  };
  const decisions = lanes.settled.flatMap((entry): MeetingOutlineItem[] => {
    const found = said(entry);
    const roundId = entry.kind === 'point' ? entry.ruledIn : entry.ruling?.roundId;
    return found
      ? [
          {
            id: `decision:${entry.id}`,
            kind: 'decision',
            text: found.text,
            ...(decidedPlace(roundId, entry.id) ?? { row: null, card: found.card }),
          },
        ]
      : [];
  });

  const goals = new Map((view.decisions ?? []).map((d) => [d.versionId, d.content.goal]));
  const handed = handoffs.map(
    (receipt): MeetingOutlineItem => ({
      id: `handoff:${receipt.sourceSessionId}:${receipt.commandId}`,
      kind: 'handoff',
      text: firstLine(goals.get(receipt.decisionVersionId) ?? receipt.targetTitle ?? receipt.brief),
      note: words.state(receipt.state),
      ...(at.has(`handoff:${receipt.commandId}`)
        ? { row: `handoff:${receipt.commandId}` }
        : { row: null, handoff: receipt.commandId }),
    }),
  );

  const place = (item: MeetingOutlineItem) =>
    item.row ? (at.get(item.row) ?? 0) : rows.length + KINDS.indexOf(item.kind ?? 'question');
  return [...questions, ...dissents, ...decisions, ...handed].sort((a, b) => place(a) - place(b));
}
