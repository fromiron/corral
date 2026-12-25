import type { MeetingConfig, MeetingParticipant, TextAttachment } from '@corral/contracts';

/** What a new meeting opens with instead of the defaults. */
export interface NewMeetingSeed {
  participants?: MeetingParticipant[];
  secretary?: MeetingConfig['secretary'];
  title?: string;
  draft?: { text: string; attachments: TextAttachment[] };
  addPeople?: boolean;
  offer?: {
    question: string;
    start(asked: { title: string; question: string; meeting: MeetingConfig }): Promise<void>;
  };
}

export interface NewMeetingRequest {
  projectId: string;
  seed?: NewMeetingSeed | undefined;
}

export const NEW_MEETING = 'corral:new-meeting';

/** Opens the same new-meeting dialog as the project page, from the sidebar or the palette. */
export function openNewMeeting(projectId: string, seed?: NewMeetingSeed) {
  window.dispatchEvent(
    new CustomEvent<NewMeetingRequest>(NEW_MEETING, { detail: { projectId, seed } }),
  );
}
