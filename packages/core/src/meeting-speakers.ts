import type {
  MeetingAnswerReference,
  MeetingDecisionVersion,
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

type HandedDecision = Pick<MeetingDecisionVersion, 'versionId' | 'itemMetadata'> & {
  content: Pick<MeetingDecisionVersion['content'], 'scope' | 'agreements'>;
};

export function handoffSpeakers(
  handoff: Pick<MeetingHandoffReceipt, 'criteria' | 'criteriaItemMap'> &
    Partial<Pick<MeetingHandoffReceipt, 'decisionVersionId'>>,
  meeting: {
    config: { participants: readonly Pick<MeetingParticipant, 'participantId'>[] };
    board?: { cards: readonly SourcedCard[] } | undefined;
    decisions?: readonly HandedDecision[] | undefined;
  },
): HandoffSpeaker[] {
  const items = handoff.criteriaItemMap ?? [];
  const by = (participantId: string, refs: readonly MeetingAnswerReference[] = []) =>
    refs.some((ref) => ref.participantId === participantId);
  const objections = (meeting.board?.cards ?? []).filter((card) =>
    items.some((item) => item.dissentCardIds?.includes(card.cardId)),
  );
  const decision = meeting.decisions?.find(
    ({ versionId }) => versionId === handoff.decisionVersionId,
  );
  const scope = (decision?.itemMetadata ?? []).filter(
    ({ field }) => field === 'scope' || field === 'agreements',
  );
  return meeting.config.participants.flatMap(({ participantId }) => {
    const raised = [
      ...scope
        .filter((item) => by(participantId, item.sourceRefs))
        .flatMap(
          (item) =>
            decision?.content[item.field === 'scope' ? 'scope' : 'agreements']?.[item.index] ?? [],
        ),
      ...items
        .filter((item) => by(participantId, item.sourceRefs))
        .flatMap((item) => handoff.criteria?.[item.position - 1] ?? []),
    ];
    const objected = objections
      .filter((card) => by(participantId, card.sourceRefs))
      .map((card) => card.text);
    return raised.length || objected.length ? [{ participantId, raised, objected }] : [];
  });
}
