import {
  type Clock,
  canonicalJson,
  type MeetingBot,
  type MeetingBotBook,
  MeetingBotDraft,
  type MeetingTeam,
  MeetingTeamDraft,
  type RemoveMeetingItem,
  type SaveMeetingBot,
  type SaveMeetingTeam,
  STARTER_BOT_PREFIX,
} from '@corral/contracts';

export class MeetingBotError extends Error {
  readonly code: 'REVISION_CONFLICT' | 'SCHEMA_INVALID';
  constructor(code: MeetingBotError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface MeetingBotStore {
  read(): MeetingBotBook;
  write(book: MeetingBotBook): void;
}

function put<T extends { revision: number; updatedAt: string }>(
  items: T[],
  sameId: (item: T) => boolean,
  expectedRevision: number,
  sameDraft: (item: T) => boolean,
  make: (saved: { revision: number; updatedAt: string }) => T,
  updatedAt: string,
): { items: T[]; item: T } {
  const current = items.find(sameId);
  if (current && current.revision === expectedRevision + 1 && sameDraft(current))
    return { items, item: current };
  if ((current?.revision ?? 0) !== expectedRevision)
    throw new MeetingBotError('REVISION_CONFLICT', 'This was changed elsewhere. Reload it first.');
  const item = make({ revision: expectedRevision + 1, updatedAt });
  return { item, items: [item, ...items.filter((other) => !sameId(other))] };
}

function readBefore(current: { revision: number }, { expectedRevision }: RemoveMeetingItem) {
  if (current.revision !== expectedRevision)
    throw new MeetingBotError('REVISION_CONFLICT', 'This was changed elsewhere. Reload it first.');
}

const same = (first: unknown, second: unknown) => canonicalJson(first) === canonicalJson(second);

export class MeetingBots {
  private readonly store: MeetingBotStore;
  private readonly clock: Pick<Clock, 'nowIso'>;
  constructor(store: MeetingBotStore, clock: Pick<Clock, 'nowIso'>) {
    this.store = store;
    this.clock = clock;
  }

  list(): MeetingBotBook {
    return this.store.read();
  }

  saveBot(botId: string, request: SaveMeetingBot): MeetingBot {
    const book = this.store.read();
    const { items, item } = this.putBot(book.bots, botId, request);
    if (items !== book.bots) this.store.write({ ...book, bots: items });
    return item;
  }

  removeBot(botId: string, request: RemoveMeetingItem) {
    const { bots, teams } = this.store.read();
    const current = bots.find((bot) => bot.botId === botId);
    if (!current) return;
    readBefore(current, request);
    this.store.write({
      bots: bots.filter((bot) => bot.botId !== botId),
      teams: teams.flatMap((team) => {
        if (!team.botIds.includes(botId)) return [team];
        const botIds = team.botIds.filter((id) => id !== botId);
        return botIds.length ? [{ ...team, botIds, revision: team.revision + 1 }] : [];
      }),
    });
  }

  saveTeam(teamId: string, { expectedRevision, newBots = [], ...request }: SaveMeetingTeam) {
    const book = this.store.read();
    const draft = MeetingTeamDraft.parse(request.draft);
    const bots = newBots.reduce(
      (saved, bot) =>
        this.putBot(saved, bot.botId, { expectedRevision: 0, draft: bot.draft }).items,
      book.bots,
    );
    const known = (id: string) =>
      id.startsWith(STARTER_BOT_PREFIX) || bots.some((bot) => bot.botId === id);
    if (!draft.botIds.every(known))
      throw new MeetingBotError('SCHEMA_INVALID', 'The team names a bot that is not saved.');
    const { items, item } = put<MeetingTeam>(
      book.teams,
      (team) => team.teamId === teamId,
      expectedRevision,
      ({ teamId: _id, revision: _revision, updatedAt: _at, ...kept }) => same(kept, draft),
      (saved) => ({ ...draft, teamId, ...saved }),
      this.clock.nowIso(),
    );
    if (items !== book.teams || bots !== book.bots) this.store.write({ bots, teams: items });
    return item;
  }

  removeTeam(teamId: string, request: RemoveMeetingItem): void {
    const book = this.store.read();
    const current = book.teams.find((team) => team.teamId === teamId);
    if (!current) return;
    readBefore(current, request);
    this.store.write({ ...book, teams: book.teams.filter((team) => team !== current) });
  }

  private putBot(bots: MeetingBot[], botId: string, request: SaveMeetingBot) {
    if (botId.startsWith(STARTER_BOT_PREFIX))
      throw new MeetingBotError('SCHEMA_INVALID', 'A starter bot cannot be changed.');
    const draft = MeetingBotDraft.parse(request.draft);
    return put<MeetingBot>(
      bots,
      (bot) => bot.botId === botId,
      request.expectedRevision,
      ({ botId: _id, revision: _revision, updatedAt: _at, ...kept }) => same(kept, draft),
      (saved) => ({ ...draft, botId, ...saved }),
      this.clock.nowIso(),
    );
  }
}
