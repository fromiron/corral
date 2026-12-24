// @vitest-environment jsdom
import type { MeetingBotsClient, PetsClient } from '@corral/client';
import type { MeetingBotBook, PetFace, SaveMeetingBot, SaveMeetingTeam } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SaveTeamDialog } from '../../workbench/MeetingBotEditor.tsx';
import { LibraryBots } from './LibraryBots.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));

const at = '2026-12-23T00:00:00.000Z';
const mina = {
  botId: 'bot_mina',
  name: 'Mina',
  role: 'Security',
  prompt: 'Look for leaks.',
  face: 'koala' as const,
  revision: 3,
  updatedAt: at,
};

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

async function open(
  book: MeetingBotBook,
  overrides: Partial<MeetingBotsClient> = {},
  pets?: PetsClient,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations = () => [];
  const saved: [string, SaveMeetingBot][] = [];
  const client = {
    list: async () => structuredClone(book),
    saveBot: async (botId: string, input: SaveMeetingBot) => {
      saved.push([botId, input]);
      return { ...input.draft, botId, revision: input.expectedRevision + 1, updatedAt: at };
    },
    removeBot: async () => {},
    removeTeam: async () => {},
    ...overrides,
  } as MeetingBotsClient;
  fixture.services = { mode: 'browser', live: false, meetingBots: client, pets };
  const toolbar = document.body.appendChild(document.createElement('div'));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  disposals.push(async () => {
    await act(async () => root.unmount());
    host.remove();
    toolbar.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <LibraryBots toolbar={toolbar} />
      </IntlProvider>,
    ),
  );
  return { host, toolbar, saved };
}

const button = (text: string, within: ParentNode = document) => {
  const found = [...within.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`no button ${text}`);
  return found;
};
const press = (text: string, within?: ParentNode) => act(async () => button(text, within).click());
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

it('keeps the built-in bot as it is and saves an edit of it as a new bot', async () => {
  const { host, saved } = await open({ bots: [], teams: [] });
  await press('First-time user', host);
  expect(dialog()?.textContent).toContain('New bot from a built-in one');
  expect([...(dialog()?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).not.toContain(
    'Delete',
  );
  await press('Save', dialog() as HTMLElement);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.[0]).toMatch(/^bot_/);
  expect(saved[0]?.[1]).toMatchObject({
    expectedRevision: 0,
    draft: { name: 'Moa', face: 'rabbit' },
  });
  expect(dialog()).toBeNull();
});

it('keeps what was written when another window saved first, and loads the saved one on request', async () => {
  const book: MeetingBotBook = { bots: [mina], teams: [] };
  const { host } = await open(book, {
    saveBot: async () => {
      book.bots = [{ ...mina, name: 'Mina two', revision: 4 }];
      throw Object.assign(new Error('changed'), { code: 'REVISION_CONFLICT' });
    },
  });
  await press('Mina', host);
  const name = () => dialog()?.querySelector<HTMLInputElement>('input[maxlength="40"]');
  await press('Save', dialog() as HTMLElement);
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    'changed in another window',
  );
  expect(name()?.value).toBe('Mina');
  await press('Load the saved version', dialog() as HTMLElement);
  expect(name()?.value).toBe('Mina two');
  expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
});

it('still offers the built-in bots when the saved ones cannot be read, and reads again on request', async () => {
  let down = true;
  const { host } = await open(
    { bots: [], teams: [] },
    {
      list: async () => {
        if (down) throw new Error('down');
        return { bots: [mina], teams: [] };
      },
    },
  );
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(button('First-time user', host)).toBeTruthy();
  down = false;
  await press('Try again', host);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button('Mina', host)).toBeTruthy();
});

it('names the teams a deletion changes, asks once more, and sends the revision that was read', async () => {
  const removed: unknown[] = [];
  const team = (teamId: string, name: string, botIds: string[]) => ({
    teamId,
    name,
    botIds,
    revision: 1,
    updatedAt: at,
  });
  const { host } = await open(
    {
      bots: [mina],
      teams: [
        team('team_a', 'Launch', ['bot_mina', 'starter:loop']),
        team('team_b', 'Solo', ['bot_mina']),
        team('team_c', 'Other', ['starter:loop']),
      ],
    },
    { removeBot: async (...sent) => void removed.push(sent) },
  );
  await press('Security', host);
  await press('Delete', dialog() as HTMLElement);
  const warning = dialog()?.querySelector('[role="alert"]')?.textContent;
  expect(warning).toContain('leaves these teams: Launch.');
  expect(warning).toContain('go with it: Solo.');
  expect(warning).not.toContain('Other');
  expect(removed).toEqual([]);
  await press('Delete', dialog() as HTMLElement);
  expect(removed).toEqual([['bot_mina', { expectedRevision: 3 }]]);
  expect(dialog()).toBeNull();
});

it('deletes nothing that was changed elsewhere, and offers the saved one', async () => {
  const { host } = await open(
    { bots: [mina], teams: [] },
    {
      removeBot: async () => {
        throw Object.assign(new Error('changed'), { code: 'REVISION_CONFLICT' });
      },
    },
  );
  await press('Mina', host);
  await press('Delete', dialog() as HTMLElement);
  await press('Delete', dialog() as HTMLElement);
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    'changed in another window',
  );
  expect(button('Load the saved version', dialog() as HTMLElement)).toBeTruthy();
});

const type = (field: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string) =>
  act(async () => {
    if (!field) throw new Error('no field');
    const prototype =
      field instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const pressEscape = () =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });

it('closes at once when nothing was written, and otherwise keeps it until the person says so', async () => {
  const { host, saved } = await open({ bots: [mina], teams: [] });
  await press('Mina', host);
  await press('Cancel', dialog() as HTMLElement);
  expect(dialog()).toBeNull();

  await press('Mina', host);
  const prompt = () => dialog()?.querySelector('textarea');
  await type(prompt(), 'Look for lost orders.');
  await pressEscape();
  expect(prompt()?.value).toBe('Look for lost orders.');
  expect(dialog()?.textContent).toContain('changes you have not saved');
  await press('Keep editing', dialog() as HTMLElement);
  expect(dialog()?.textContent).not.toContain('changes you have not saved');
  await press('Cancel', dialog() as HTMLElement);
  await press('Discard changes', dialog() as HTMLElement);
  expect(dialog()).toBeNull();
  expect(saved).toEqual([]);
});

it('shows a calling it cannot save under its field', async () => {
  const { host, saved } = await open({ bots: [mina], teams: [] });
  await press('Mina', host);
  const field = dialog()?.querySelector<HTMLInputElement>('input[placeholder*="commas"]');
  await type(field, '1,2,3,4,5,6,7,8,9');
  expect(field?.getAttribute('aria-invalid')).toBe('true');
  expect(dialog()?.textContent).toContain('Up to eight names');
  expect(button('Save', dialog() as HTMLElement).disabled).toBe(true);
  await type(field, '1,2');
  await press('Save', dialog() as HTMLElement);
  expect(saved[0]?.[1].draft.aliases).toEqual(['1', '2']);
});

it('saves a team as the meeting has it: a changed bot as a new one, the bot itself untouched', async () => {
  const teams: unknown[] = [];
  await open(
    { bots: [mina], teams: [] },
    {
      saveTeam: async (_id, input) => {
        teams.push(input);
        return { ...input.draft, teamId: 'team_1', revision: 1, updatedAt: at };
      },
    },
  );
  const { revision: _revision, updatedAt: _at, ...person } = mina;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  disposals.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  const config = {
    version: 1 as const,
    participants: [
      { ...person, participantId: 'p1', modelProfile: 'one' },
      { ...person, participantId: 'p2', name: 'Mina for payments', modelProfile: 'one' },
    ],
    secretary: { modelProfile: 'one' },
  };
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SaveTeamDialog config={config} onClose={() => {}} />
      </IntlProvider>,
    ),
  );
  expect(dialog()?.textContent?.split('New bot')).toHaveLength(2);
  await type(dialog()?.querySelector('input'), 'Payments');
  await press('Save', dialog() as HTMLElement);
  expect(teams).toMatchObject([
    {
      draft: { name: 'Payments', botIds: ['bot_mina', expect.stringMatching(/^bot_/)] },
      newBots: [{ draft: { name: 'Mina for payments', prompt: 'Look for leaks.' } }],
    },
  ]);
});

it('duplicates what is written now as a new bot and leaves the first one alone', async () => {
  const { host, saved } = await open({ bots: [{ ...mina, aliases: ['Min'] }], teams: [] });
  await press('Mina', host);
  await type(dialog()?.querySelector('textarea'), 'Look for lost orders.');
  await press('Duplicate', dialog() as HTMLElement);
  expect(saved).toEqual([]);
  expect([...(dialog()?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).not.toContain(
    'Delete',
  );
  await press('Save', dialog() as HTMLElement);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.[0]).not.toBe('bot_mina');
  expect(saved[0]?.[1]).toEqual({
    expectedRevision: 0,
    draft: {
      name: 'Mina (2)',
      role: 'Security',
      prompt: 'Look for lost orders.',
      face: 'koala',
    },
  });
});

it('makes a bot while choosing a team’s members and comes back with it chosen', async () => {
  const book: MeetingBotBook = { bots: [mina], teams: [] };
  const teams: unknown[] = [];
  const { toolbar } = await open(book, {
    saveBot: async (botId, { draft }) => {
      const made = { ...draft, botId, revision: 1, updatedAt: at };
      book.bots = [made, ...book.bots];
      return made;
    },
    saveTeam: async (_id, input) => {
      teams.push(input.draft);
      return { ...input.draft, teamId: 'team_1', revision: 1, updatedAt: at };
    },
  });
  await press('New team', toolbar);
  const team = dialog() as HTMLElement;
  const chosen = () =>
    [...team.querySelectorAll('[role="checkbox"][aria-label][aria-checked="true"]')].map((box) =>
      box.getAttribute('aria-label'),
    );
  await type(team.querySelector('input'), 'Orders');
  await act(async () => team.querySelector<HTMLElement>('[role="checkbox"]')?.click());
  await type(team.querySelector<HTMLInputElement>('input[type="search"]'), 'Taro');
  await press('called “Taro”', team);
  const editor = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
  await press('Save', editor);
  expect(teams).toEqual([]);
  expect(chosen()).toEqual([expect.stringContaining('Taro'), expect.stringContaining('Mina')]);
  await press('Save', team);
  expect(teams).toMatchObject([{ botIds: ['bot_mina', expect.stringMatching(/^bot_/)] }]);
});

it('gives a new bot the look and name of an imported pet, and offers the installed ones', async () => {
  const drawn: PetFace = `pet:${'a'.repeat(64)}`;
  const installed: PetFace = `pet:${'b'.repeat(64)}`;
  const { toolbar, saved } = await open(
    { bots: [], teams: [] },
    {},
    {
      save: async () => drawn,
      installed: async () => [{ name: 'Rocky', face: installed }],
      draw: async () => new Blob(),
    },
  );
  await press('New bot', toolbar);
  const within = dialog() as HTMLElement;
  expect(within.querySelector('input[aria-label="Rocky"]')).toBeTruthy();
  const input = within.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
  const choose = async (files: File[]) => {
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((done) => setTimeout(done, 20));
    });
  };
  await choose([new File(['{}'], 'pet.json')]);
  expect(within.querySelector('[role="alert"]')?.textContent).toContain('not a readable Codex pet');
  await choose([
    new File(['{"displayName":"Tilly"}'], 'pet.json'),
    new File(['picture'], 'spritesheet.webp'),
  ]);
  expect(within.querySelector('[role="alert"]')).toBeNull();
  await press('Save', within);
  expect(saved[0]?.[1].draft).toMatchObject({ name: 'Tilly', face: drawn });
});

describe('a team file', () => {
  const pet: PetFace = `pet:${'c'.repeat(64)}`;
  const tilly = {
    ...mina,
    botId: 'bot_tilly',
    name: 'Tilly',
    prompt: 'Read /home/gildong/Toys/shop. Compare /library/bots. password=hunter2',
    face: pet,
    model: { modelProfile: 'profile_private' },
  };
  const review = {
    teamId: 'team_review',
    name: 'Review',
    botIds: ['bot_mina', 'bot_tilly', 'starter:moa'],
    secretary: { modelProfile: 'profile_private' },
    revision: 1,
    updatedAt: at,
  };
  const book = { bots: [mina, tilly], teams: [review] };

  async function exported() {
    const written: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (blob: Blob) => {
          written.push(blob);
          return 'blob:team';
        },
        revokeObjectURL() {},
      }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { host } = await open(book);
    await press('Review', host);
    await press('Export', dialog() as HTMLElement);
    click.mockRestore();
    const text = await (written[0] as Blob).text();
    const notice = dialog()?.textContent;
    await disposals.pop()?.();
    return { text, notice };
  }

  async function bring(into: MeetingBotBook, text: string) {
    const teams: [string, SaveMeetingTeam][] = [];
    const saveTeam = async (teamId: string, input: SaveMeetingTeam) => {
      teams.push([teamId, input]);
      if (teams.length === 1) throw new Error('lost');
      return { ...input.draft, teamId, revision: 1, updatedAt: at };
    };
    const view = await open(into, { saveTeam });
    const input = view.toolbar.querySelector<HTMLInputElement>('input[type="file"]');
    Object.defineProperty(input, 'files', { value: [new File([text], 'team.json')] });
    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((done) => setTimeout(done, 20));
    });
    return { ...view, teams };
  }

  it('leaves models, pets, ids, passwords and the home folder out', async () => {
    const { text, notice } = await exported();
    for (const secret of [
      'profile_private',
      pet,
      'bot_',
      'team_',
      'starter:',
      'hunter2',
      'gildong',
    ])
      expect(text).not.toContain(secret);
    const file = JSON.parse(text);
    expect(file.bots.map((bot: { name: string }) => bot.name)).toEqual(['Mina', 'Tilly', 'Moa']);
    expect(file.bots[1].prompt).toContain('Read ~/Toys/shop. Compare /library/bots.');
    expect(new Set(file.bots.map((bot: { face: string }) => bot.face)).size).toBe(3);
    expect(notice).toContain('left out of the file');
  });

  it('uses the bots that are already here, numbers the rest and keeps their ids on a retry', async () => {
    const { text } = await exported();
    const { teams } = await bring(book, text);
    const within = dialog() as HTMLElement;
    expect(within.querySelector('input')?.value).toBe('Review (2)');
    await press('Mina', within);
    expect(within.textContent).toContain('Look for leaks.');
    await press('Save', within);
    expect(within.querySelector('[role="alert"]')?.textContent).toContain('Could not save');
    await press('Save', within);
    expect(teams).toHaveLength(2);
    expect(teams[1]).toEqual(teams[0]);
    expect(teams[1]?.[0]).not.toBe('team_review');
    expect(teams[1]?.[1]).toMatchObject({
      expectedRevision: 0,
      draft: { name: 'Review (2)', botIds: ['bot_mina', expect.any(String), 'starter:moa'] },
      newBots: [{ draft: { name: 'Tilly (2)' } }],
    });
    expect(dialog()).toBeNull();
  });

  it('opens nothing when one bot in the file is not valid', async () => {
    const { text } = await exported();
    const file = JSON.parse(text);
    file.bots[2].name = ' ';
    const { host, teams } = await bring(book, JSON.stringify(file));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('team.json');
    expect(dialog()).toBeNull();
    expect(teams).toEqual([]);
  });
});
