import { MeetingConfig } from '@corral/contracts';
import { expect, it } from 'vitest';
import { type BotCard, parseAliases } from './meetingBots.ts';
import {
  blankDraft,
  callingProblem,
  draftsFrom,
  pickedBots,
  type RosterDraft,
  seatBots,
  seatsFor,
} from './meetingRoster.ts';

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
  expect(seatsFor(roster, [bot('Moa')])).toBe(5);
});

it('seats one bot alone, and never leaves a meeting with nobody', () => {
  expect(names(seatBots(defaults(), [bot('Moa')]))).toEqual(['Moa']);
  const offered = [bot('Moa'), bot('Loop')];
  expect(names(seatBots(seatBots(defaults(), offered), [], offered))).toEqual([null, null, null]);
});

it('changes nobody when no bot is chosen, whether they were written or not', () => {
  const [first, ...rest] = defaults() as [RosterDraft, ...RosterDraft[]];
  const roster = [{ ...first, name: 'Partner', kept: true }, ...rest];
  expect(seatBots(roster, [], [bot('Moa')])).toEqual(roster);
});

it('keeps the participant whose bot is gone when more bots are added', () => {
  const [carried] = draftsFrom([
    {
      participantId: 'p1',
      botId: 'bot_gone',
      face: 'owl',
      name: 'Nemo',
      prompt: '',
      modelProfile: 'one',
    },
  ]) as [RosterDraft];
  const offered = [bot('Moa'), bot('Loop')];
  expect(pickedBots([carried], offered)).toEqual([]);
  expect(seatsFor([carried], offered)).toBe(5);
  expect(names(seatBots([carried], [bot('Moa')], offered))).toEqual(['Nemo', 'Moa']);
});

it('keeps what was changed on a bot that stays, and takes out the one no longer chosen', () => {
  const both = seatBots(defaults(), [bot('Moa'), bot('Loop')]);
  const edited = both.map((draft) =>
    draft.name === 'Moa' ? { ...draft, role: 'Only here', kept: true } : draft,
  );
  const roster = seatBots(edited, [bot('Moa'), bot('Pin')], [bot('Moa'), bot('Loop'), bot('Pin')]);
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

it('says which calling the meeting would refuse before it is sent', () => {
  const moa = { key: 'a', name: 'Moa', aliases: 'Rabbit' };
  const problem = (name: string, aliases = '') =>
    callingProblem({ key: 'b', name, aliases }, [moa, { key: 'b', name, aliases }]);
  expect(problem('Loop', 'Cat')).toMatchObject({ name: null, aliases: null });
  expect(problem('rabbit').name).toBe('nameTaken');
  expect(problem('비서').name).toBe('nameTaken');
  expect(problem('Loop', 'Cat, moa')).toMatchObject({ aliases: 'aliasTaken', clash: 'moa' });
  expect(problem('Loop', 'a,b,c,d,e,f,g,h,i').aliases).toBe('tooManyAliases');
  expect(problem('Loop', 'x'.repeat(41)).aliases).toBe('longAlias');
});

it('renames a called bot that would answer to the assistant’s name', () => {
  expect(names(seatBots(defaults(), [bot('코리')], undefined, '코리'))).toEqual(['코리 (2)']);
  const drafts = [{ key: 'a', name: '코리', aliases: '' }];
  expect(callingProblem(drafts[0]!, drafts, '코리').name).toBe('nameTaken');
  expect(callingProblem(drafts[0]!, drafts).name).toBeNull();
});
