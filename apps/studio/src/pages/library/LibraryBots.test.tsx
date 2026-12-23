// @vitest-environment jsdom
import type { MeetingBotsClient, PetsClient } from '@corral/client';
import type { MeetingBotBook, PetFace, SaveMeetingBot } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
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

it('asks once more before deleting', async () => {
  const removed: string[] = [];
  const { host } = await open(
    { bots: [mina], teams: [] },
    { removeBot: async (id) => void removed.push(id) },
  );
  await press('Mina', host);
  await press('Delete', dialog() as HTMLElement);
  expect(removed).toEqual([]);
  await press('Delete', dialog() as HTMLElement);
  expect(removed).toEqual(['bot_mina']);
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
