import type { MeetingBotBook, MeetingBotDraft } from '@corral/contracts';
import { FakeClock } from '@corral/testkit';
import { expect, it } from 'vitest';
import { MeetingBots } from '../src/index.ts';

const loop: MeetingBotDraft = { name: 'Loop', prompt: 'Look for lost input.', face: 'cat' };
const pin: MeetingBotDraft = { name: 'Pin', prompt: 'Keep it small.', face: 'bear' };

function fixture() {
  let saved = JSON.stringify({ bots: [], teams: [] } satisfies MeetingBotBook);
  let writes = 0;
  const bots = new MeetingBots(
    {
      read: () => JSON.parse(saved),
      write: (book) => {
        writes += 1;
        saved = JSON.stringify(book);
      },
    },
    new FakeClock(),
  );
  return { bots, writes: () => writes };
}

it('returns the saved bot when a lost reply is resent, and refuses a stale edit', () => {
  const { bots, writes } = fixture();
  const first = bots.saveBot('bot_loop', { expectedRevision: 0, draft: loop });
  expect(bots.saveBot('bot_loop', { expectedRevision: 0, draft: loop })).toEqual(first);
  expect(writes()).toBe(1);

  bots.saveBot('bot_loop', { expectedRevision: 1, draft: { ...loop, name: 'Loop 2' } });
  expect(() =>
    bots.saveBot('bot_loop', { expectedRevision: 1, draft: { ...loop, name: 'Mine' } }),
  ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  expect(bots.list().bots).toMatchObject([{ name: 'Loop 2', revision: 2 }]);
});

it('takes a removed bot out of its teams and drops a team left empty', () => {
  const { bots } = fixture();
  bots.saveBot('bot_loop', { expectedRevision: 0, draft: loop });
  bots.saveTeam('team_mixed', {
    expectedRevision: 0,
    draft: { name: 'Mixed', botIds: ['bot_loop', 'starter:moa'] },
  });
  bots.saveTeam('team_alone', {
    expectedRevision: 0,
    draft: { name: 'Alone', botIds: ['bot_loop'] },
  });
  bots.removeBot('bot_loop', { expectedRevision: 1 });
  bots.removeBot('bot_loop', { expectedRevision: 1 });
  expect(bots.list()).toMatchObject({
    bots: [],
    teams: [{ teamId: 'team_mixed', botIds: ['starter:moa'], revision: 2 }],
  });
});

it('removes nothing that was changed after it was read', () => {
  const { bots } = fixture();
  bots.saveBot('bot_loop', { expectedRevision: 0, draft: loop });
  bots.saveTeam('team_1', {
    expectedRevision: 0,
    draft: { name: 'One', botIds: ['bot_loop', 'starter:moa'] },
  });
  bots.saveBot('bot_loop', { expectedRevision: 1, draft: { ...loop, name: 'Loop 2' } });
  const conflict = expect.objectContaining({ code: 'REVISION_CONFLICT' });
  expect(() => bots.removeBot('bot_loop', { expectedRevision: 1 })).toThrow(conflict);
  expect(() => bots.removeTeam('team_1', { expectedRevision: 2 })).toThrow(conflict);
  expect(bots.list()).toMatchObject({
    bots: [{ name: 'Loop 2' }],
    teams: [{ botIds: ['bot_loop', 'starter:moa'], revision: 1 }],
  });
});

it('saves a team and its new bots together or not at all', () => {
  const { bots } = fixture();
  const newBots = [{ botId: 'bot_pin', draft: pin }];
  expect(() =>
    bots.saveTeam('team_1', {
      expectedRevision: 0,
      draft: { name: 'Launch', botIds: ['bot_pin', 'bot_missing'] },
      newBots,
    }),
  ).toThrow(expect.objectContaining({ code: 'SCHEMA_INVALID' }));
  expect(bots.list()).toEqual({ bots: [], teams: [] });

  const request = {
    expectedRevision: 0,
    draft: { name: 'Launch', botIds: ['bot_pin', 'starter:loop'] },
    newBots,
  };
  const team = bots.saveTeam('team_1', request);
  expect(bots.saveTeam('team_1', request)).toEqual(team);
  expect(bots.list()).toMatchObject({ bots: [{ botId: 'bot_pin' }], teams: [{ name: 'Launch' }] });
});

it('never replaces a starter bot', () => {
  const { bots } = fixture();
  expect(() => bots.saveBot('starter:loop', { expectedRevision: 0, draft: loop })).toThrow(
    expect.objectContaining({ code: 'SCHEMA_INVALID' }),
  );
});
