// @vitest-environment jsdom
import type { HarnessApi } from '@corral/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider, useTranslations } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { HookManager } from './HookManager.tsx';

const api = {
  entries: vi.fn(async (): Promise<unknown[]> => []),
  readEntry: vi.fn(() => new Promise(() => {})),
  resource: vi.fn(() => new Promise(() => {})),
  trust: vi.fn(async () => {}),
};
const navigation = vi.hoisted(() => ({ item: undefined as string | undefined }));
vi.mock('../../services.tsx', () => ({ useServices: () => ({ harnesses: api }) }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null }));
vi.mock('../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ item: navigation.item, link: () => ({ to: '/' }) }),
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => (action: () => Promise<unknown>) => action(),
}));
vi.mock('../../workbench/harness/ConfirmAction.tsx', () => ({
  useManagementConfirmation: () => ({ request: () => {}, dialog: null }),
}));
vi.mock('../../workbench/harness/ResourceEditor.tsx', () => ({ ResourceEditor: () => null }));
vi.mock('../../workbench/harness/SkillQualityPanel.tsx', () => ({ SkillQualityPanel: () => null }));
// The package manager's own section starts with its heading, as the real one does.
vi.mock('../../workbench/harness/PackageManager.tsx', () => ({
  PackageManager: function Packages() {
    const t = useTranslations('Packages');
    return (
      <section aria-label={t('title')}>
        <h3>{t('title')}</h3>
      </section>
    );
  },
}));

const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
  navigation.item = undefined;
  api.entries.mockImplementation(async () => []);
});

async function show() {
  const container = document.createElement('div');
  const toolbar = document.createElement('div');
  const host = document.createElement('div');
  container.append(toolbar, host);
  document.body.append(container);
  const root = createRoot(host);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const page = () => (
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <HookManager api={api as unknown as HarnessApi} toolbar={toolbar} />
    </IntlProvider>
  );
  await act(async () => root.render(page()));
  rerender = () => act(async () => root.render(page()));
  return container;
}
let rerender = async () => {};

const hook = {
  kind: 'extension',
  resourceHash: 'hash_1',
  entry: 'extensions/hook.ts',
  name: 'Format on save',
  description: '',
  archivedAt: null,
  successor: null,
  profiles: [],
  managementRevision: 1,
  resource: { name: 'format-pack', trustedAt: null, sourceKind: 'local', version: '1.0.0' },
};

it('keeps the packages under an empty library, with one empty state that carries Add', async () => {
  const container = await show();
  expect(container.textContent).toContain(messages.Resources.emptyHooks);
  expect(container.querySelector('h3')?.textContent).toBe(messages.Packages.title);
  expect(container.querySelector('input')).toBeNull();
});

it('tells what was written here from what came as an extension', async () => {
  api.entries.mockResolvedValueOnce([
    hook,
    {
      ...hook,
      resourceHash: 'hash_4',
      name: 'My notifier',
      resource: { ...hook.resource, sourceLabel: 'Created in Corral' },
    },
  ]);
  const container = await show();
  const shelf = (name: string) =>
    container.querySelector(`section[aria-label="${name}"]`)?.textContent ?? '';
  expect(shelf(messages.Resources.hookGroup)).toContain('My notifier');
  expect(shelf(messages.Resources.hookGroup)).not.toContain('Format on save');
  expect(shelf(messages.Resources.extensionGroup)).toContain('Format on save');
});

it('closes the chosen hook with Escape and returns to its row', async () => {
  api.entries.mockResolvedValue([hook, second]);
  const container = await show();
  const row = container.querySelector<HTMLButtonElement>('[data-library-item]');
  await act(async () => row?.click());
  expect(details(container)).toBe('Format on save');
  await act(async () => {
    container
      .querySelector('aside button')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((done) => requestAnimationFrame(done));
  });
  expect(container.querySelector('aside')).toBeNull();
  expect(document.activeElement).toBe(row);
});

const second = { ...hook, resourceHash: 'hash_2', name: 'Notify on finish' };
const archivedHook = {
  ...hook,
  resourceHash: 'hash_3',
  name: 'Old formatter',
  archivedAt: '2026-11-01T00:00:00.000Z',
};
const NAMES = ['Format on save', 'Notify on finish', 'Old formatter'];
const nameOf = (button: Element) => NAMES.find((name) => button.textContent?.includes(name));
const pressed = (container: HTMLElement) =>
  [...container.querySelectorAll('button[aria-pressed="true"]')].map(nameOf);
const details = (container: HTMLElement) => container.querySelector('aside h2')?.textContent;
// The page's one switch: Show archived items.
const archivedSwitch = (container: HTMLElement) => container.querySelector('[role="switch"]');

// features/library.md: Manage opens the section with the resource it came from chosen.
it('chooses the resource Manage carried once the library has loaded', async () => {
  navigation.item = 'hash_2:extensions/hook.ts';
  api.entries.mockResolvedValue([hook, second]);
  const container = await show();
  expect(pressed(container)).toEqual(['Notify on finish']);
  expect(details(container)).toBe('Notify on finish');
});

it('shows archived items to choose an archived resource Manage carried', async () => {
  navigation.item = 'hash_3:extensions/hook.ts';
  api.entries.mockResolvedValue([hook, archivedHook]);
  const container = await show();
  expect(archivedSwitch(container)?.getAttribute('aria-checked')).toBe('true');
  expect(pressed(container)).toEqual(['Old formatter']);
  expect(details(container)).toBe('Old formatter');
});

it('opens only the section when the carried resource is gone or is a package', async () => {
  for (const item of ['hash_9:extensions/hook.ts', 'hash_1']) {
    navigation.item = item;
    api.entries.mockResolvedValue([hook, second]);
    const container = await show();
    expect(pressed(container)).toEqual([]);
    expect(details(container)).toBeUndefined();
    expect(archivedSwitch(container)).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    for (const dispose of cleanup.splice(0)) act(dispose);
  }
});

it('follows the person’s own choice after a re-render or a refetch', async () => {
  navigation.item = 'hash_2:extensions/hook.ts';
  api.entries.mockResolvedValue([hook, second]);
  const container = await show();
  const first = [...container.querySelectorAll('button[aria-pressed]')].find(
    (button) => nameOf(button) === 'Format on save',
  );
  await act(async () => (first as HTMLButtonElement | undefined)?.click());
  expect(pressed(container)).toEqual(['Format on save']);
  await rerender();
  expect(pressed(container)).toEqual(['Format on save']);
  const trust = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === messages.Harness.trust,
  );
  await act(async () => trust?.click());
  expect(api.trust).toHaveBeenCalled();
  expect(api.entries.mock.calls.length).toBeGreaterThan(1);
  expect(pressed(container)).toEqual(['Format on save']);
});
