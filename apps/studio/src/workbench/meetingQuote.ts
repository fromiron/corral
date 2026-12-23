import type { MeetingAnswerReference, MeetingConfig, TextAttachment } from '@corral/contracts';
import { createTextAttachment, currentMeetingBoard, type WorkSession } from '@corral/core';

export function answerQuote(
  { sessionId, config }: { sessionId: string; config: MeetingConfig },
  { roundId, participantId }: MeetingAnswerReference,
  text: string,
): TextAttachment | null {
  const speaker = config.participants.find((person) => person.participantId === participantId);
  const name = (speaker?.name ?? participantId).replace(/[/\\\p{Cc}]+/gu, ' ').trim();
  try {
    return createTextAttachment(`${name || participantId}.txt`, 'text/plain', text, {
      kind: 'meeting_answer',
      sessionId,
      roundId,
      participantId,
    });
  } catch {
    return null;
  }
}

export function earlierPins(sessions: readonly WorkSession[], sessionId: string) {
  return sessions
    .filter((session) => session.sessionId !== sessionId && !session.archivedAt)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .flatMap(({ sessionId, title, updatedAt, meeting }) => {
      if (!meeting) return [];
      const board = currentMeetingBoard(meeting);
      const rejected = new Set(
        board.cardDispositions.flatMap((ruled) =>
          ruled.disposition === 'rejected' ? [ruled.cardId] : [],
        ),
      );
      const pins = board.cards.flatMap((card) => {
        const [source] = card.sourceRefs;
        if (card.kind !== 'pin' || !source || rejected.has(card.cardId)) return [];
        const quote = answerQuote({ sessionId, config: meeting.config }, source, card.text);
        const speaker = meeting.config.participants.find(
          (person) => person.participantId === source.participantId,
        );
        return quote && speaker ? [{ cardId: card.cardId, quote, speaker }] : [];
      });
      return pins.length ? [{ sessionId, title, updatedAt, pins }] : [];
    });
}
