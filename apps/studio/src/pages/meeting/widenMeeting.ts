import { type MeetingView, SECRETARY_ID, type TextAttachment } from '@corral/contracts';
import { createTextAttachment, validTextAttachments } from '@corral/core';
import type { NewMeetingSeed } from '../../workbench/newMeetingRequest.ts';

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

export const canWiden = (view: MeetingView, answer: Answer) =>
  view.config.participants.length === 1 &&
  answer.participantId !== SECRETARY_ID &&
  answer.status === 'answered' &&
  Boolean(answer.text?.trim());

export function answerQuote(
  view: Pick<MeetingView, 'sessionId' | 'config'>,
  source: { roundId: string; participantId: string },
  text: string,
): TextAttachment | null {
  const { sessionId, config } = view;
  const { roundId, participantId } = source;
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

export function widenedMeeting({
  view,
  round,
  answer,
  passage,
  title,
}: {
  view: MeetingView;
  round: Round;
  answer: Answer;
  passage: string | null;
  title: string;
}): NewMeetingSeed | null {
  const source = { roundId: round.roundId, participantId: answer.participantId };
  const quote = answerQuote(view, source, passage ?? answer.text ?? '');
  const attachments = [...(round.attachments ?? []), quote];
  if (!validTextAttachments(attachments)) return null;
  return {
    title,
    participants: view.config.participants,
    secretary: view.config.secretary,
    draft: { text: round.challengeCardId ? '' : (round.message ?? ''), attachments },
    addPeople: true,
  };
}
