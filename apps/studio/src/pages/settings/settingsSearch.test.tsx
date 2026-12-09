// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { ModelsApi } from '@corral/client';
import { DEFAULT_WORKTREE_CLEANUP } from '@corral/contracts';
import { enMessages, koMessages } from '@corral/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registeredCommands } from '../../commandRegistry.ts';
import { createShellWorld, mountShell, stubBrowser } from '../session/sessionShell.fixture.tsx';

beforeEach(() => {
  stubBrowser();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

async function enterText(field: HTMLInputElement | null, value: string) {
  assert(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it.each([
  ['ko', 'density'],
  ['en', 'density'],
  ['ko', 'run-completion-alerts'],
  ['en', 'run-completion-alerts'],
] as const)(
  'finds and focuses a setting by its other-language name in %s for %s',
  async (locale, row) => {
    localStorage.setItem('corral:locale', locale);
    const shell = await mountShell(await createShellWorld(), [
      '/projects/default?settings=shortcuts',
    ]);
    try {
      const shown = locale === 'ko' ? koMessages : enMessages;
      const other = locale === 'ko' ? enMessages : koMessages;
      const label = (m: typeof enMessages) =>
        row === 'density' ? m.Preferences.density : m.RunNotifications.title;
      const input = () =>
        document.querySelector<HTMLInputElement>('[data-settings-dialog] input[type="search"]');
      await vi.waitFor(() => expect(input()).toBeInstanceOf(HTMLInputElement));
      await enterText(input(), label(other));
      const result = [
        ...document.querySelectorAll<HTMLButtonElement>('[data-settings-dialog] button'),
      ].find((b) => b.getAttribute('aria-label')?.startsWith(`${label(shown)} (`));
      assert(result, label(shown));
      await act(async () => result.click());
      await vi.waitFor(() =>
        expect(document.activeElement?.getAttribute('data-settings-match')).toBe(row),
      );
      expect(shell.router.state.location.search.settings).toBe('general');
      expect(document.activeElement?.textContent).toContain(label(shown));
    } finally {
      await shell.unmount();
    }
  },
);

it('Change theme from the command palette opens and highlights the appearance control', async () => {
  const shell = await mountShell(await createShellWorld(), ['/projects/default']);
  try {
    const command = () => registeredCommands().find((item) => item.title === 'Change theme');
    await vi.waitFor(() => expect(command()).toBeDefined());
    await act(async () => {
      const selected = command();
      assert(selected);
      await selected.run();
    });
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-settings-match')).toBe('theme'),
    );
    expect(document.activeElement?.querySelector('[role="radiogroup"]')).not.toBeNull();
  } finally {
    await shell.unmount();
  }
});

it('keeps the shortcut editable after unbinding it and restores it from Settings', async () => {
  const shell = await mountShell(await createShellWorld(), [
    '/projects/default?settings=shortcuts',
  ]);
  try {
    const row = () => document.querySelector<HTMLElement>('[data-settings-row="shortcut:palette"]');
    await vi.waitFor(() => expect(row()).toBeInstanceOf(HTMLElement));
    const shortcut = row();
    assert(shortcut);
    const unbind = [...shortcut.querySelectorAll('button')].find((b) => b.textContent === 'Unbind');
    assert(unbind);
    await act(async () => {
      unbind.focus();
      unbind.click();
    });
    expect(row()?.textContent).toContain('Unbound');
    const edit = shortcut.querySelector<HTMLButtonElement>('button[aria-pressed]');
    assert(edit);
    expect(document.activeElement).toBe(edit);
    await act(async () => edit.click());
    await act(async () => {
      edit.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(row()?.textContent).toContain('Ctrl+Shift+K');
  } finally {
    await shell.unmount();
  }
});

it('honours the theme editor’s unsaved changes when revealing another general setting', async () => {
  const shell = await mountShell(await createShellWorld(), ['/projects/default?settings=general']);
  try {
    const create = () => document.querySelector<HTMLButtonElement>('[data-theme-new]');
    await vi.waitFor(() => expect(create()).toBeInstanceOf(HTMLButtonElement));
    const preset = document.querySelectorAll<HTMLElement>('[data-appearance] [role="radio"]')[3];
    assert(preset);
    await act(async () => preset.click());
    await act(async () => create()?.click());
    const name = document.querySelector<HTMLInputElement>('[data-theme-editor] input');
    await enterText(name, 'Working draft');
    const search = document.querySelector<HTMLInputElement>(
      '[data-settings-dialog] input[type="search"]',
    );
    const choose = async () => {
      await enterText(search, enMessages.Preferences.density);
      const result = [...document.querySelectorAll<HTMLButtonElement>('search button')].find((b) =>
        b.getAttribute('aria-label')?.startsWith(enMessages.Preferences.density),
      );
      assert(result);
      await act(async () => result.click());
    };
    const decision = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (b) => b.textContent === label,
      );
    await choose();
    await vi.waitFor(() => expect(decision(enMessages.SettingsDialog.keepEditing)).toBeDefined());
    await act(async () => decision(enMessages.SettingsDialog.keepEditing)?.click());
    expect(name?.value).toBe('Working draft');
    await choose();
    await act(async () => decision(enMessages.SettingsDialog.discard)?.click());
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-settings-match')).toBe('density'),
    );
    expect(document.querySelector('[data-theme-editor]')).toBeNull();
  } finally {
    await shell.unmount();
  }
});

it('opens the project permission row from a Korean search without changing its setting', async () => {
  const shell = await mountShell(await createShellWorld({ server: true }), [
    '/projects/default?settings=shortcuts',
  ]);
  try {
    const field = () =>
      document.querySelector<HTMLInputElement>('[data-settings-dialog] input[type="search"]');
    await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLInputElement));
    await enterText(field(), koMessages.PermissionDefaults.projectTitle);
    const result = [...document.querySelectorAll<HTMLButtonElement>('search button')].find(
      (b) => b.textContent === enMessages.PermissionDefaults.projectTitle,
    );
    assert(result, enMessages.PermissionDefaults.projectTitle);
    await act(async () => result.click());
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-settings-match')).toBe(
        'project-permissions',
      ),
    );
    expect(
      document.activeElement?.querySelector('[data-permission-defaults="project"]'),
    ).not.toBeNull();
  } finally {
    await shell.unmount();
  }
});

it('reveals a cleanup rule and the project history by their other-language names without running cleanup', async () => {
  const world = await createShellWorld({ server: true });
  const posts: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (init.method && init.method !== 'GET') posts.push(init.method);
    if (url === '/api/v1/settings/worktree-cleanup')
      return Response.json({ revision: '1', rules: DEFAULT_WORKTREE_CLEANUP });
    return Response.json([]);
  });
  const shell = await mountShell(world, ['/projects/default?settings=shortcuts']);
  try {
    const pick = async (query: string, label: string) => {
      const field = () =>
        document.querySelector<HTMLInputElement>('[data-settings-dialog] input[type="search"]');
      await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLInputElement));
      await enterText(field(), query);
      const result = [...document.querySelectorAll<HTMLButtonElement>('search button')].find(
        (b) => b.textContent === label,
      );
      assert(result, label);
      await act(async () => result.click());
    };
    await pick(
      koMessages.WorktreeCleanup.card.worktreeAfterDays,
      enMessages.WorktreeCleanup.card.worktreeAfterDays,
    );
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-settings-match')).toBe(
        'cleanup:worktreeAfterDays',
      ),
    );
    await pick(koMessages.WorktreeCleanup.history, enMessages.WorktreeCleanup.history);
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('[role="tab"][aria-label="Cleanup history"]')
          ?.getAttribute('aria-selected'),
      ).toBe('true'),
    );
    expect(document.querySelector('[data-settings-dialog]')?.textContent).toContain(
      enMessages.WorktreeCleanup.noHistory,
    );
    expect(posts).toEqual([]);
  } finally {
    await shell.unmount();
  }
});

it('reveals the same model setting again after switching model tabs by hand', async () => {
  const world = await createShellWorld({ server: true });
  const unavailable = vi.fn(async () => Response.json({}, { status: 503 }));
  vi.stubGlobal('fetch', unavailable);
  world.services.models = new ModelsApi({ baseUrl: '', fetch: unavailable });
  world.services.live = true;
  const shell = await mountShell(world, ['/projects/default?settings=general']);
  try {
    const field = () => document.querySelector<HTMLInputElement>('input[type="search"]');
    await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLInputElement));
    const chooseUsage = async (visit: string) => {
      await enterText(field(), enMessages.Models.tabs.usage);
      const button = [...document.querySelectorAll<HTMLButtonElement>('search button')].find(
        (b) =>
          b.getAttribute('aria-label') ===
          `${enMessages.Models.tabs.usage} (${enMessages.Desktop.models})`,
      );
      assert(button);
      await act(async () => button.click());
      await vi.waitFor(
        () => {
          expect(document.activeElement?.getAttribute('data-settings-match'), visit).toBe(
            'models:usage',
          );
        },
        { timeout: 10_000 },
      );
    };
    await chooseUsage('first visit');
    const tab = document.querySelectorAll<HTMLButtonElement>(
      '[data-settings-section="models"] [role="tab"]',
    )[1];
    assert(tab);
    await act(async () => tab.click());
    expect(tab.getAttribute('aria-selected')).toBe('true');
    await chooseUsage('second visit');
  } finally {
    await shell.unmount();
  }
});
