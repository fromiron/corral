import {
  MEETING_BOT_FACES,
  MeetingBotDraft,
  MeetingTeamDraft,
  TEAM_BOTS_MAX,
} from '@corral/contracts';
import { redactCredentials } from '@corral/core';
import { z } from 'zod';
import { type BotCard, differsFrom, newBotId } from './meetingBots.ts';
import { freeName } from './meetingRoster.ts';

const TEAM_FILE_MAX_BYTES = 256 * 1024;

const TeamFile = z.strictObject({
  corralTeam: z.literal(1),
  name: MeetingTeamDraft.shape.name,
  bots: z
    .array(MeetingBotDraft.omit({ model: true }).extend({ face: z.enum(MEETING_BOT_FACES) }))
    .min(1)
    .max(TEAM_BOTS_MAX),
});
export type TeamFile = z.infer<typeof TeamFile>;

const HOME_FOLDER = /(?:\/(?:home|Users)\/|\b[A-Za-z]:[\\/]Users[\\/])[^\s\\/"'`<>|:]+/g;

export function writeTeamFile(name: string, members: readonly BotCard[]) {
  let masked = false;
  const shared = (text: string, max: number) => {
    const safe = redactCredentials(text, true).replace(HOME_FOLDER, '~');
    if (safe !== text) masked = true;
    return safe.slice(0, max).trim();
  };
  const spare = MEETING_BOT_FACES.filter((face) => !members.some((bot) => bot.face === face));
  const file: TeamFile = {
    corralTeam: 1,
    name: shared(name, 60),
    bots: members.map((bot) => ({
      name: shared(bot.name, 40),
      ...(bot.aliases?.length ? { aliases: bot.aliases.map((alias) => shared(alias, 40)) } : {}),
      ...(bot.role ? { role: shared(bot.role, 40) } : {}),
      ...(bot.description ? { description: shared(bot.description, 200) } : {}),
      prompt: shared(bot.prompt, 4000),
      face: MEETING_BOT_FACES.find((face) => face === bot.face) ?? spare.shift() ?? 'rabbit',
    })),
  };
  return { text: `${JSON.stringify(file, null, 2)}\n`, masked };
}

export async function readTeamFile(file: Blob): Promise<TeamFile | null> {
  if (file.size > TEAM_FILE_MAX_BYTES) return null;
  try {
    return TeamFile.parse(JSON.parse(await file.text()));
  } catch {
    return null;
  }
}

const numbered = (name: string, taken: Set<string>, max: number) => {
  const free = freeName(name, taken, max);
  taken.add(free.toLowerCase());
  return free;
};

export function arrivingTeam(
  file: TeamFile,
  library: { bots: readonly BotCard[]; teams: readonly { name: string }[] },
) {
  const taken = new Set(library.bots.map((bot) => bot.name.toLowerCase()));
  const used = new Set<string>();
  const members = file.bots.map((draft) => {
    const known = library.bots.find((bot) => !used.has(bot.botId) && !differsFrom(bot, draft));
    const botId = known?.botId ?? newBotId();
    used.add(botId);
    return known
      ? { botId, known: true, draft: known }
      : { botId, known: false, draft: { ...draft, name: numbered(draft.name, taken, 40) } };
  });
  return {
    name: numbered(file.name, new Set(library.teams.map((team) => team.name.toLowerCase())), 60),
    members,
  };
}
