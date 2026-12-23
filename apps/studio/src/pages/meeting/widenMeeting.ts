import { type MeetingView, SECRETARY_ID } from '@corral/contracts';
import { validTextAttachments } from '@corral/core';
import { answerQuote } from '../../workbench/meetingQuote.ts';
import type { NewMeetingSeed } from '../../workbench/newMeetingRequest.ts';

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

export const canWiden = (view: MeetingView, answer: Answer) =>
  view.config.participants.length === 1 &&
  answer.participantId !== SECRETARY_ID &&
  answer.status === 'answered' &&
  Boolean(answer.text?.trim());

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
