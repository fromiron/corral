import { z } from 'zod';
import { Identifier } from './ids.ts';
import { MeetingBotFace, MeetingParticipant } from './meeting.ts';
import { ModelChoice } from './model-choice.ts';

export const STARTER_BOT_PREFIX = 'starter:';
export const TEAM_BOTS_MAX = 6;

export const MeetingBotDraft = MeetingParticipant.pick({
  name: true,
  aliases: true,
  role: true,
  prompt: true,
}).extend({
  face: MeetingBotFace,
  description: z.string().trim().min(1).max(200).optional(),
  model: ModelChoice.optional(),
});
export type MeetingBotDraft = z.infer<typeof MeetingBotDraft>;

const saved = { revision: z.int().positive(), updatedAt: z.string() };

export const MeetingBot = MeetingBotDraft.extend({ botId: Identifier, ...saved });
export type MeetingBot = z.infer<typeof MeetingBot>;

export const MeetingTeamDraft = z.strictObject({
  name: z.string().trim().min(1).max(60),
  botIds: z
    .array(Identifier)
    .min(1)
    .max(TEAM_BOTS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'A bot joins a team once'),
  secretary: ModelChoice.optional(),
});
export type MeetingTeamDraft = z.infer<typeof MeetingTeamDraft>;

export const MeetingTeam = MeetingTeamDraft.safeExtend({ teamId: Identifier, ...saved });
export type MeetingTeam = z.infer<typeof MeetingTeam>;

export const MeetingBotBook = z.strictObject({
  bots: z.array(MeetingBot),
  teams: z.array(MeetingTeam),
});
export type MeetingBotBook = z.infer<typeof MeetingBotBook>;

const expectedRevision = z.int().min(0);
export const RemoveMeetingItem = z.strictObject({ expectedRevision });
export type RemoveMeetingItem = z.infer<typeof RemoveMeetingItem>;
export const SaveMeetingBot = z.strictObject({ expectedRevision, draft: MeetingBotDraft });
export type SaveMeetingBot = z.infer<typeof SaveMeetingBot>;
export const SaveMeetingTeam = z.strictObject({
  expectedRevision,
  draft: MeetingTeamDraft,
  newBots: z
    .array(z.strictObject({ botId: Identifier, draft: MeetingBotDraft }))
    .max(TEAM_BOTS_MAX)
    .optional(),
});
export type SaveMeetingTeam = z.infer<typeof SaveMeetingTeam>;
