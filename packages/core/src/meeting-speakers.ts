import type {
  MeetingAnswerReference,
  MeetingHandoffReceipt,
  MeetingParticipant,
} from '@corral/contracts';

export interface HandoffSpeaker {
  participantId: string;
  raised: string[];
  objected: string[];
}

interface SourcedCard {
  cardId: string;
  text: string;
  sourceRefs: readonly MeetingAnswerReference[];
}

export function handoffSpeakers(
  handoff: Pick<MeetingHandoffReceipt, 'criteria' | 'criteriaItemMap'>,
  meeting: {
    config: { participants: readonly Pick<MeetingParticipant, 'participantId'>[] };
    board?: { cards: readonly SourcedCard[] } | undefined;
  },
): HandoffSpeaker[] {
  const items = handoff.criteriaItemMap ?? [];
  const by = (participantId: string, refs: readonly MeetingAnswerReference[] = []) =>
    refs.some((ref) => ref.participantId === participantId);
  const objections = (meeting.board?.cards ?? []).filter((card) =>
    items.some((item) => item.dissentCardIds?.includes(card.cardId)),
  );
  return meeting.config.participants.flatMap(({ participantId }) => {
    const raised = items
      .filter((item) => by(participantId, item.sourceRefs))
      .flatMap((item) => handoff.criteria?.[item.position - 1] ?? []);
    const objected = objections
      .filter((card) => by(participantId, card.sourceRefs))
      .map((card) => card.text);
    return raised.length || objected.length ? [{ participantId, raised, objected }] : [];
  });
}
