import { MeetingConfig } from '@corral/contracts';
import { expect, it } from 'vitest';
import { type BotCard, parseAliases } from './meetingBots.ts';
import { blankDraft, draftsFrom, type RosterDraft, seatBots, seatsFor } from './meetingRoster.ts';

const bot = (botId: string, extra: Partial<BotCard> = {}): BotCard => ({
  botId,
  name: botId,
  prompt: '',
  face: 'cat',
  ...extra,
});
const names = (drafts: RosterDraft[]) => drafts.map((draft) => draft.name);
const defaults = () => [blankDraft('a'), blankDraft('b'), blankDraft('c')];

it('keeps participants the person wrote and drops untouched ones', () => {
  const [first, ...rest] = defaults() as [RosterDraft, ...RosterDraft[]];
  const roster = seatBots([{ ...first, name: 'Partner', kept: true }, ...rest], [bot('Moa')]);
  expect(names(roster)).toEqual(['Partner', 'Moa']);
  expect(seatsFor(roster)).toBe(5);
});

it('never leaves a meeting with fewer than two participants', () => {
  expect(names(seatBots(defaults(), [bot('Moa')]))).toEqual(['Moa', null]);
  const cleared = seatBots(seatBots(defaults(), [bot('Moa'), bot('Loop')]), []);
  expect(names(cleared)).toEqual([null, null, null]);
});

it('keeps what was changed on a bot that stays, and takes out the one no longer chosen', () => {
  const both = seatBots(defaults(), [bot('Moa'), bot('Loop')]);
  const edited = both.map((draft) =>
    draft.name === 'Moa' ? { ...draft, role: 'Only here', kept: true } : draft,
  );
  const roster = seatBots(edited, [bot('Moa'), bot('Pin')]);
  expect(names(roster)).toEqual(['Moa', 'Pin']);
  expect(roster[0]?.role).toBe('Only here');
});

it('gives bots that share a name or a calling a roster the meeting accepts', () => {
  const roster = seatBots(
    [],
    [
      bot('one', { name: 'Moa', aliases: ['Rabbit'] }),
      bot('two', { name: 'Moa', aliases: ['rabbit', 'Bunny'] }),
      bot('three', { name: '비서' }),
      bot('four', { name: 'Rabbit' }),
    ],
  );
  expect(names(roster)).toEqual(['Moa', 'Moa (2)', '비서 (2)', 'Rabbit']);
  const config = {
    version: 1,
    participants: roster.map((draft, index) => {
      const aliases = parseAliases(draft.aliases, draft.name ?? '');
      return {
        participantId: `p${index + 1}`,
        name: draft.name,
        prompt: draft.prompt,
        modelProfile: 'model-a',
        ...(aliases.length ? { aliases } : {}),
      };
    }),
    secretary: { modelProfile: 'model-a' },
  };
  expect(MeetingConfig.safeParse(config).success).toBe(true);
});

it('opens another meeting with the same people, whatever happened to their bots', () => {
  const [moa, model] = draftsFrom([
    {
      participantId: 'p1',
      botId: 'bot_gone',
      face: 'owl',
      name: 'Moa',
      aliases: ['Rabbit'],
      prompt: 'Speak.',
      modelProfile: 'one',
      reasoning: { mode: 'fixed', level: 'high' },
    },
    { participantId: 'p2', name: 'Two', prompt: '', modelProfile: 'two' },
  ]);
  expect(moa).toMatchObject({
    name: 'Moa',
    aliases: 'Rabbit',
    bot: { botId: 'bot_gone', face: 'owl' },
    wanted: { modelProfile: 'one', reasoning: { mode: 'fixed', level: 'high' } },
  });
  expect(model).toMatchObject({ name: 'Two', bot: undefined, wanted: { modelProfile: 'two' } });
});
