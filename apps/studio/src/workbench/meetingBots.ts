import type { MeetingBotsClient } from '@corral/client';
import {
  MEETING_BOT_FACES,
  type MeetingBotBook,
  type MeetingBotDraft,
  type MeetingBotFace,
  type MeetingConfig,
  type MeetingTeamDraft,
  STARTER_BOT_PREFIX,
} from '@corral/contracts';
import { enMessages, koMessages } from '@corral/react';
import { useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';

export type BotCard = MeetingBotDraft & { botId: string; revision?: number };
type SpokenBot = Pick<MeetingBotDraft, 'name' | 'prompt' | 'role' | 'aliases'>;
export type TeamCard = MeetingTeamDraft & { teamId: string; revision?: number };

type Shelf = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; book: MeetingBotBook };

const STARTERS = [
  ['moa', 'rabbit'],
  ['loop', 'cat'],
  ['pin', 'bear'],
  ['nemo', 'owl'],
  ['danbi', 'penguin'],
  ['yeoul', 'fox'],
  ['orae', 'turtle'],
  ['ieum', 'dog'],
] as const satisfies readonly (readonly [string, MeetingBotFace])[];

const STARTER_TEAMS = [
  ['firstUse', ['moa', 'loop', 'pin']],
  ['launch', ['danbi', 'yeoul', 'loop']],
  ['trim', ['orae', 'moa', 'ieum']],
] as const;

const ALIASES_MAX = 8;
const CALLING_MAX = 40;

const starterId = (id: string) => `${STARTER_BOT_PREFIX}${id}`;

export const newBotId = () => `bot_${crypto.randomUUID().replaceAll('-', '')}`;
export const newTeamId = () => `team_${crypto.randomUUID().replaceAll('-', '')}`;

function createShelf(client: MeetingBotsClient | undefined) {
  let shelf: Shelf = client
    ? { state: 'loading' }
    : { state: 'ready', book: { bots: [], teams: [] } };
  const listeners = new Set<() => void>();
  let latest = 0;
  const show = (next: Shelf) => {
    shelf = next;
    for (const listener of listeners) listener();
  };
  const reload = async () => {
    if (!client) return;
    const mine = ++latest;
    try {
      const book = await client.list();
      if (mine === latest) show({ state: 'ready', book });
    } catch {
      if (mine === latest) show({ state: 'failed' });
    }
  };
  return {
    client,
    reload,
    read: () => shelf,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) void reload();
      return () => void listeners.delete(listener);
    },
  };
}

const shelves = new WeakMap<MeetingBotsClient, ReturnType<typeof createShelf>>();
const noShelf = createShelf(undefined);

function shelfOf(client: MeetingBotsClient | undefined) {
  if (!client) return noShelf;
  const known = shelves.get(client) ?? createShelf(client);
  shelves.set(client, known);
  return known;
}

const STARTER_NAMES = new Set(
  [enMessages, koMessages].flatMap(({ MeetingBots: { starterBot } }) =>
    STARTERS.map(([id]) => starterBot[id].name.toLocaleLowerCase()),
  ),
);

export const isStarterName = (name: string) => STARTER_NAMES.has(name.toLocaleLowerCase());

export function useMeetingBots() {
  const { meetingBots } = useServices();
  const t = useTranslations('MeetingBots');
  const shelf = shelfOf(meetingBots);
  const saved = useSyncExternalStore(shelf.subscribe, shelf.read, shelf.read);
  const book = saved.state === 'ready' ? saved.book : { bots: [], teams: [] };
  const bots: BotCard[] = [
    ...book.bots,
    ...STARTERS.map(([id, face]) => ({
      botId: starterId(id),
      face,
      name: t(`starterBot.${id}.name`),
      role: t(`starterBot.${id}.role`),
      description: t(`starterBot.${id}.description`),
      prompt: t(`starterBot.${id}.prompt`),
    })),
  ];
  const teams: TeamCard[] = [
    ...book.teams,
    ...STARTER_TEAMS.map(([id, members]) => ({
      teamId: starterId(id),
      name: t(`starterTeam.${id}`),
      botIds: members.map(starterId),
    })),
  ];
  return {
    state: saved.state,
    client: shelf.client,
    reload: shelf.reload,
    bots,
    teams,
    membersOf: (team: Pick<TeamCard, 'botIds'>) =>
      team.botIds.flatMap((id) => bots.find((bot) => bot.botId === id) ?? []),
  };
}

const SPARE_FACES = MEETING_BOT_FACES.filter((face) => face !== 'horse');

export function faceIn({ participants }: MeetingConfig, participantId: string) {
  const person = participants.find((item) => item.participantId === participantId);
  if (!person || person.face) return person?.face;
  const used = new Set(participants.map((item) => item.face));
  const spare = SPARE_FACES.filter((face) => !used.has(face));
  return spare[participants.filter((item) => !item.face).indexOf(person)];
}

export const facesOf = (bots: readonly BotCard[]) =>
  bots.map((bot) => ({ id: bot.botId, name: bot.name, face: bot.face }));

export type AliasProblem = 'tooManyAliases' | 'longAlias';

export const aliasProblem = (aliases: readonly string[]): AliasProblem | null =>
  aliases.length > ALIASES_MAX
    ? 'tooManyAliases'
    : aliases.some((alias) => alias.length > CALLING_MAX)
      ? 'longAlias'
      : null;

export const differsFrom = (bot: BotCard, said: SpokenBot) =>
  bot.name !== said.name ||
  bot.prompt !== said.prompt ||
  (bot.role ?? '') !== (said.role ?? '') ||
  (bot.aliases ?? []).join('\n') !== (said.aliases ?? []).join('\n');

export function parseAliases(text: string, name: string) {
  const unique = new Map<string, string>();
  for (const alias of text.split(/[,，、]/)) {
    const value = alias.trim();
    const key = value.toLowerCase();
    if (value && key !== name.trim().toLowerCase() && !unique.has(key)) unique.set(key, value);
  }
  return [...unique.values()];
}
