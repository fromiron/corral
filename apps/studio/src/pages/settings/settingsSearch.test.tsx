// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { ModelsApi } from '@corral/client';
import { DEFAULT_WORKTREE_CLEANUP } from '@corral/contracts';
import { enMessages, koMessages } from '@corral/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registeredCommands } from '../../commandRegistry.ts';
import { holdCheck } from '../../workbench/checkHandoff.ts';
import { settingsOpenState } from '../../workbench/navigation.ts';
import { findSettings } from '../../workbench/settingsIndex.ts';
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
  ['ko', 'in-app-notifications'],
  ['en', 'in-app-notifications'],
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
        row === 'density'
          ? m.Preferences.density
          : row === 'in-app-notifications'
            ? m.InAppNotifications.title
            : m.RunNotifications.title;
      const input = () =>
        document.querySelector<HTMLInputElement>('[data-settings-screen] input[type="search"]');
      await vi.waitFor(() => expect(input()).toBeInstanceOf(HTMLInputElement));
      await enterText(input(), label(other));
      const result = [
        ...document.querySelectorAll<HTMLButtonElement>('[data-settings-screen] button'),
      ].find((b) => b.getAttribute('aria-label')?.startsWith(`${label(shown)} (`));
      assert(result, label(shown));
      await act(async () => {
        result.focus();
        result.click();
      });
      await vi.waitFor(() =>
        expect(document.activeElement?.getAttribute('data-settings-match')).toBe(row),
      );
      expect(shell.router.state.location.search.settings).toBe('general');
      expect(document.activeElement?.textContent).toContain(label(shown));
      if (row === 'in-app-notifications') {
        const requestPermission = vi.fn();
        vi.stubGlobal('Notification', { permission: 'default', requestPermission });
        const toggle = document.activeElement?.querySelector<HTMLElement>('[role="switch"]');
        assert(toggle);
        expect(toggle.getAttribute('aria-checked')).toBe('true');
        for (const checked of ['false', 'true']) {
          await act(async () => toggle.click());
          expect(toggle.getAttribute('aria-checked')).toBe(checked);
        }
        expect(requestPermission).not.toHaveBeenCalled();
      }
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
    const every = () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${enMessages.Themes.showAll}"]`,
      );
    await vi.waitFor(() => expect(every()).toBeInstanceOf(HTMLButtonElement));
    await act(async () => every()?.click());
    const create = () => document.querySelector<HTMLButtonElement>('[data-theme-new]');
    await vi.waitFor(() => expect(create()).toBeInstanceOf(HTMLButtonElement));
    const preset = document.querySelectorAll<HTMLElement>('[data-appearance] [role="radio"]')[3];
    assert(preset);
    await act(async () => preset.click());
    await act(async () => create()?.click());
    const name = document.querySelector<HTMLInputElement>('[data-theme-editor] input');
    await enterText(name, 'Working draft');
    const search = document.querySelector<HTMLInputElement>(
      '[data-settings-screen] input[type="search"]',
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
      document.querySelector<HTMLInputElement>('[data-settings-screen] input[type="search"]');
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
        document.querySelector<HTMLInputElement>('[data-settings-screen] input[type="search"]');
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
    expect(document.querySelector('[data-settings-screen]')?.textContent).toContain(
      enMessages.WorktreeCleanup.noHistory,
    );
    expect(posts).toEqual([]);
  } finally {
    await shell.unmount();
  }
});

it('finds connection settings in both languages without listing a chat profile editor', () => {
  const available = {
    desktop: false,
    server: true,
    project: true,
    serverVersion: true,
    models: true,
    tools: true,
  };
  for (const locale of [enMessages, koMessages]) {
    const results = findSettings(locale.Models.parts.connections, available);
    expect(results.some((row) => row.id === 'models:connections')).toBe(true);
  }
  for (const query of ['Profiles', '프로필']) {
    expect(findSettings(query, available).filter((row) => row.section === 'models')).toEqual([]);
  }
});

it('reveals the same model setting again after focus moved elsewhere on the page', async () => {
  const world = await createShellWorld({ server: true });
  const unavailable = vi.fn(async () => Response.json({}, { status: 503 }));
  vi.stubGlobal('fetch', unavailable);
  world.services.models = new ModelsApi({ baseUrl: '', fetch: unavailable });
  world.services.live = true;
  const shell = await mountShell(world, ['/projects/default?settings=general']);
  try {
    const field = () => document.querySelector<HTMLInputElement>('input[type="search"]');
    await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLInputElement));
    const name = enMessages.Models.parts.localAi;
    const chooseLocalAi = async (visit: string) => {
      await enterText(field(), name);
      const button = [...document.querySelectorAll<HTMLButtonElement>('search button')].find(
        (b) => b.getAttribute('aria-label') === `${name} (${enMessages.Desktop.models})`,
      );
      assert(button);
      await act(async () => button.click());
      await vi.waitFor(
        () => {
          expect(document.activeElement?.getAttribute('data-settings-match'), visit).toBe(
            'models:localAi',
          );
        },
        { timeout: 10_000 },
      );
    };
    await chooseLocalAi('first visit');
    await act(async () => field()?.focus());
    await chooseLocalAi('second visit');
  } finally {
    await shell.unmount();
  }
});

it('finds the workspace auto-resume switch in Korean, preserves focus and reconciles a conflicting save', async () => {
  const world = await createShellWorld({ server: true });
  let enabled = true,
    revision = 3;
  const writes: unknown[] = [];
  const wait = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (url === '/api/v1/settings/recovery') {
      if (init.method === 'PUT') {
        const change = JSON.parse(String(init.body));
        writes.push(change);
        if (writes.length === 1) {
          await wait.promise;
          enabled = false;
          revision++;
          return Response.json(
            { error: { code: 'REVISION_CONFLICT', message: 'private fixture' } },
            { status: 409 },
          );
        }
        enabled = change.autoResumeInterruptedRuns;
        revision++;
      }
      return Response.json({ autoResumeInterruptedRuns: enabled, revision });
    }
    if (url === '/api/v1/settings/worktree-cleanup')
      return Response.json({ revision: '1', rules: DEFAULT_WORKTREE_CLEANUP });
    return Response.json([]);
  });
  const shell = await mountShell(world, ['/projects/default?settings=shortcuts']);
  try {
    await enterText(
      document.querySelector('[data-settings-screen] input[type="search"]'),
      '중단된 실행 자동으로 이어 가기',
    );
    const item = [...document.querySelectorAll<HTMLButtonElement>('search button')].find(
      (b) => b.textContent === 'Automatically resume interrupted runs',
    );
    assert(item, 'missing auto-resume setting');
    await act(async () => item.click());
    const row = () => document.querySelector<HTMLElement>('[data-settings-match="auto-resume"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(row()));
    const toggle = row()?.querySelector<HTMLElement>('[role="switch"]');
    assert(toggle);
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await act(async () => {
      toggle.focus();
      toggle.click();
      toggle.click();
    });
    expect(writes).toEqual([{ autoResumeInterruptedRuns: false, expectedRevision: 3 }]);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(toggle);
    await act(async () => wait.resolve());
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(row()?.textContent).toContain('The setting changed elsewhere');
    expect(document.activeElement).toBe(toggle);
    expect(writes).toHaveLength(1);
    await act(async () => {
      for (const type of ['keydown', 'keyup']) {
        toggle.dispatchEvent(
          new KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
        );
      }
    });
    await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(writes[1]).toEqual({ autoResumeInterruptedRuns: true, expectedRevision: 4 });
  } finally {
    wait.resolve();
    await shell.unmount();
  }
});

it('lets a read failure retry the setting without sending a write and keeps the saved value after a failed change', async () => {
  const world = await createShellWorld({ server: true });
  let broken = true;
  const writes: unknown[] = [];
  const failure = () =>
    Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'private failure' } },
      { status: 503 },
    );
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    if (url === '/api/v1/settings/recovery') {
      if (init.method === 'PUT') {
        writes.push(JSON.parse(String(init.body)));
        return failure();
      }
      return broken ? failure() : Response.json({ autoResumeInterruptedRuns: true, revision: 7 });
    }
    if (url === '/api/v1/settings/worktree-cleanup')
      return Response.json({ revision: '1', rules: DEFAULT_WORKTREE_CLEANUP });
    return Response.json([]);
  });
  const shell = await mountShell(world, ['/projects/default?settings=general']);
  try {
    const row = () => document.querySelector<HTMLElement>('[data-settings-row="auto-resume"]');
    await vi.waitFor(() =>
      expect(row()?.textContent).toContain(enMessages.PullRequests.commentWatch.readFailed),
    );
    expect(row()?.querySelector('[role="switch"]')).toBeNull();
    broken = false;
    const retry = [...(row()?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Try again',
    );
    assert(retry);
    await act(async () => retry.click());
    const toggle = row()?.querySelector<HTMLElement>('[role="switch"]');
    assert(toggle);
    expect(writes).toEqual([]);
    await act(async () => {
      toggle.focus();
      toggle.click();
    });
    await vi.waitFor(() =>
      expect(row()?.textContent).toContain(enMessages.PullRequests.commentWatch.writeFailed),
    );
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(toggle);
    expect(writes).toEqual([{ autoResumeInterruptedRuns: false, expectedRevision: 7 }]);
    expect(row()?.textContent).not.toContain('private failure');
  } finally {
    await shell.unmount();
  }
});

it('writes a handed-over command into the check draft once, never again from history', async () => {
  const world = await createShellWorld();
  const binding = await world.services.workspaces?.bind('default', 'demo://example-repo');
  assert(binding);
  const shell = await mountShell(world, ['/projects/default']);
  const { history } = shell.router;
  const field = () =>
    document.querySelector<HTMLTextAreaElement>('[data-settings-row="checks"] textarea');
  const open = async (candidate: string, section: 'project' | 'general' = 'project') => {
    await act(async () => {
      await shell.router.navigate({
        to: '/projects/$projectId',
        params: { projectId: 'default' },
        search: { settings: section, settingsProject: 'default' },
        state: (previous) =>
          settingsOpenState(previous, {
            owner: 'test',
            oneShot: false,
            item: 'row:checks',
            candidate,
          }),
      });
    });
    if (section === 'project')
      await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLTextAreaElement));
  };
  const candidate = { name: 'test', argv: ['pnpm', 'run', 'test'] };
  const offer = (bindingId: string) =>
    holdCheck({
      projectId: 'default',
      bindingId,
      checksRevision: binding.checksRevision,
      candidates: [candidate],
    });
  const leave = async () => {
    await act(async () => history.back());
    const discard = [...document.querySelectorAll('button')].find(
      (item) => item.textContent === enMessages.SettingsDialog.discard,
    );
    if (discard) await act(async () => discard.click());
    await vi.waitFor(() => expect(field()).toBeNull());
  };
  try {
    const reference = offer(binding.bindingId);
    await open(reference);
    await vi.waitFor(() => expect(field()?.value).toBe('test = pnpm run test'));
    expect(document.activeElement).toBe(field());
    expect(shell.router.state.location.href).not.toContain(reference);
    await leave();
    await act(async () => history.forward());
    await vi.waitFor(() => expect(field()).toBeInstanceOf(HTMLTextAreaElement));
    expect(field()?.value).toBe('');
    await leave();
    await open(offer('another_binding'));
    expect(field()?.value).toBe('');
    await leave();
    await open(
      holdCheck({
        projectId: 'default',
        bindingId: binding.bindingId,
        checksRevision: binding.checksRevision + 1,
        candidates: [candidate],
        manifest: true,
      }),
    );
    expect(field()?.value).toBe('');
    await leave();
    const unread = offer(binding.bindingId);
    await open(unread, 'general');
    await leave();
    await open(unread);
    expect(field()?.value).toBe('');
  } finally {
    await shell.unmount();
  }
});
