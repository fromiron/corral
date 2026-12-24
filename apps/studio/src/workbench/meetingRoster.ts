import {
  type MeetingBotFace,
  type MeetingParticipant,
  type ModelChoice,
  SECRETARY_ID,
  TEAM_BOTS_MAX,
} from '@corral/contracts';
import { aliasProblem, type BotCard, parseAliases } from './meetingBots.ts';

export interface RosterDraft {
  key: string;
  name: string | null;
  aliases: string;
  role: string;
  prompt: string;
  choice: ModelChoice;
  wanted?: ModelChoice | undefined;
  bot?: { botId: string; face: MeetingBotFace } | undefined;
  face?: MeetingBotFace | undefined;
  kept?: boolean;
  open: boolean;
}

export const NO_MODEL: ModelChoice = { modelProfile: '' };

const RESERVED = [
  SECRETARY_ID,
  '비서',
  ...Array.from({ length: TEAM_BOTS_MAX }, (_, index) => `p${index + 1}`),
];

const reserved = (secretary?: string) =>
  secretary ? [...RESERVED, secretary.toLowerCase()] : RESERVED;

const newKey = () => `person_${crypto.randomUUID()}`;

export const blankDraft = (key = newKey(), kept = false): RosterDraft => ({
  key,
  name: null,
  aliases: '',
  role: '',
  prompt: '',
  choice: NO_MODEL,
  kept,
  open: false,
});

export const callingsOf = (drafts: readonly RosterDraft[], secretary?: string) =>
  new Set([
    ...reserved(secretary),
    ...drafts.flatMap((draft) =>
      draft.name === null
        ? []
        : [draft.name.trim(), ...parseAliases(draft.aliases, draft.name)].map((calling) =>
            calling.toLowerCase(),
          ),
    ),
  ]);

export function callingProblem(
  item: { key: string; name: string; aliases: string },
  drafts: readonly { key: string; name: string; aliases: string }[],
  secretary?: string,
) {
  const aliases = parseAliases(item.aliases, item.name);
  const others = drafts.filter((draft) => draft.key !== item.key);
  const taken = new Set([
    ...reserved(secretary),
    ...others.flatMap((draft) =>
      [draft.name.trim(), ...parseAliases(draft.aliases, draft.name)].map((calling) =>
        calling.toLowerCase(),
      ),
    ),
  ]);
  const isTaken = (calling: string) => taken.has(calling.trim().toLowerCase());
  const clash = aliases.find(isTaken);
  return {
    name: isTaken(item.name) ? ('nameTaken' as const) : null,
    aliases: aliasProblem(aliases) ?? (clash ? ('aliasTaken' as const) : null),
    clash,
  };
}

export function freeName(name: string, taken: ReadonlySet<string>, max = 40) {
  let free = name.slice(0, max);
  for (let number = 2; taken.has(free.toLowerCase()); number++) {
    const suffix = ` (${number})`;
    free = `${name.slice(0, max - suffix.length)}${suffix}`;
  }
  return free;
}

const isOffered = (draft: RosterDraft, offered: readonly BotCard[]) =>
  offered.some((bot) => bot.botId === draft.bot?.botId);

export const pickedBots = (drafts: readonly RosterDraft[], offered: readonly BotCard[]) =>
  drafts.flatMap((draft) => (draft.bot && isOffered(draft, offered) ? [draft.bot.botId] : []));

export const seatsFor = (drafts: readonly RosterDraft[], offered: readonly BotCard[]) =>
  TEAM_BOTS_MAX -
  drafts.filter((draft) => (draft.bot ? !isOffered(draft, offered) : draft.kept)).length;

export function seatBots(
  current: readonly RosterDraft[],
  bots: readonly BotCard[],
  offered: readonly BotCard[] = bots,
  secretary?: string,
) {
  const chosen = new Set(bots.map((bot) => bot.botId));
  const staying = current.filter((draft) =>
    draft.bot
      ? chosen.has(draft.bot.botId) || !isOffered(draft, offered)
      : draft.kept || !bots.length,
  );
  const seated = new Set(staying.map((draft) => draft.bot?.botId));
  const taken = callingsOf(staying, secretary);
  const named = bots
    .filter((bot) => !seated.has(bot.botId))
    .map((bot) => {
      const name = freeName(bot.name, taken);
      taken.add(name.toLowerCase());
      return { bot, name };
    });
  const joining = named.map(({ bot, name }): RosterDraft => {
    const aliases = (bot.aliases ?? []).filter((alias) => !taken.has(alias.toLowerCase()));
    for (const alias of aliases) taken.add(alias.toLowerCase());
    return {
      ...blankDraft(),
      name,
      aliases: aliases.join(', '),
      role: bot.role ?? '',
      prompt: bot.prompt,
      wanted: bot.model,
      bot: { botId: bot.botId, face: bot.face },
    };
  });
  const roster = [...staying, ...joining];
  return roster.length ? roster : Array.from({ length: 3 }, () => blankDraft());
}

export const sameBots = (drafts: readonly RosterDraft[], botIds: readonly string[]) =>
  drafts.length === botIds.length && botIds.every((id) => drafts.some((d) => d.bot?.botId === id));

export const draftsFrom = (participants: readonly MeetingParticipant[]) =>
  participants.map(
    ({ name, aliases, role, prompt, botId, face, participantId: _id, ...wanted }): RosterDraft => ({
      ...blankDraft(),
      name,
      aliases: aliases?.join(', ') ?? '',
      role: role ?? '',
      prompt,
      wanted,
      bot: botId && face ? { botId, face } : undefined,
      face,
      kept: true,
    }),
  );
