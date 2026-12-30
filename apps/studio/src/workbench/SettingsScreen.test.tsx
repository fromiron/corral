// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { HarnessApi, type ModelsApi } from '@corral/client';
import { enMessages } from '@corral/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { briefView } from '../pages/changes/brief/brief.fixture.tsx';
import {
  createShellWorld,
  mountShell,
  settle,
  stubBrowser,
} from '../pages/session/sessionShell.fixture.tsx';

beforeEach(() => {
  stubBrowser();
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.isConnected ? [{ width: 1, height: 1 }] : []) as unknown as DOMRectList;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const screen = () => document.querySelector<HTMLElement>('[data-settings-screen]');
const composer = () =>
  document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"] textarea');
const pressEscape = (target: Element | null) =>
  act(async () => {
    target?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });

async function openOverWork() {
  const world = await createShellWorld();
  const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
  await vi.waitFor(() => expect(composer()).toBeInstanceOf(HTMLTextAreaElement));
  const field = composer();
  assert(field);
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      'half a thought',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const entry = [...document.querySelectorAll<HTMLElement>('a, button')].find((each) =>
    each.textContent?.includes(enMessages.Desktop.settings),
  );
  assert(entry, 'the settings entry of the sidebar');
  await act(async () => {
    entry.focus();
    entry.click();
  });
  await vi.waitFor(() => expect(screen()).not.toBeNull());
  await settle();
  return { world, shell, field, entry };
}

it('covers the work without unmounting it, and leads back to the same place and draft', async () => {
  const { world, shell, field, entry } = await openOverWork();
  try {
    expect(field.isConnected).toBe(true);
    expect(field.closest('[inert]')).not.toBeNull();
    expect(screen()?.contains(document.activeElement)).toBe(true);
    const back = screen()?.querySelector<HTMLElement>(
      `button[aria-label="${enMessages.SettingsDialog.close}"]`,
    );
    await act(async () => back?.click());
    await vi.waitFor(() => expect(screen()).toBeNull());
    expect(shell.router.state.location.pathname).toBe(`/sessions/${world.sessionId}`);
    expect(composer()).toBe(field);
    expect(field.value).toBe('half a thought');
    await vi.waitFor(() => expect(document.activeElement).toBe(entry));
  } finally {
    await shell.unmount();
  }
});

it.each(['wait', 'search'])(
  'opens preview services from the Brief when project tools arrive late (%s)',
  async (action) => {
    const resize = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class extends ResizeObserver {
        notify: () => void;
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          this.notify = () => callback([], this);
        }
        override observe(target: Element) {
          if (target.matches('main.settings-content')) resize.add(this.notify);
        }
        override disconnect() {
          resize.delete(this.notify);
        }
      },
    );
    const world = await createShellWorld({ server: true, folder: true });
    const brief = briefView({ sessionId: world.sessionId });
    assert(world.services.workspaces);
    Object.assign(world.services.workspaces, {
      proofBrief: async () => brief,
      changes: async () => ({ files: [], from: brief.baseTree, to: brief.headTree }),
      verifications: async () => [],
      proofCaptureOptions: async () => ({
        baseTree: brief.baseTree,
        headTree: brief.headTree,
        copyGeneration: 1,
        candidates: [],
      }),
    });
    const api = new HarnessApi({ baseUrl: '', fetch: async () => Response.json([]) });
    world.services.harnesses = api;
    const tools = vi.spyOn(api, 'projectTools').mockResolvedValue(null);
    const pending = Promise.withResolvers<null>();
    const path = `/sessions/${world.sessionId}?panel=changes&brief=true`;
    const shell = await mountShell(world, [path]);
    try {
      const trigger = () =>
        [...document.querySelectorAll('button')].find(
          (button) => button.textContent === enMessages.BriefCapture.open,
        );
      await vi.waitFor(() => expect(trigger()).toBeDefined(), { timeout: 5000 });
      await act(async () => {
        trigger()?.focus();
        trigger()?.click();
      });
      const link = document.querySelector<HTMLAnchorElement>('[role="dialog"] a');
      assert(link);
      expect(link.textContent).toBe(enMessages.Checks.openProjectTools);
      tools.mockReturnValue(pending.promise);
      await act(async () => {
        link.focus();
        link.click();
      });
      await act(async () => vi.dynamicImportSettled());
      await vi.waitFor(() => expect(screen()?.querySelector('main')).toBeTruthy());
      expect(screen()?.querySelector('[data-settings-row="preview-services"]')).toBeNull();
      const search = screen()?.querySelector<HTMLInputElement>('input[type="search"]');
      assert(search);
      if (action === 'search') await act(async () => search.focus());
      await act(async () => pending.resolve(null));
      const row = screen()?.querySelector<HTMLElement>('[data-settings-row="preview-services"]');
      assert(row);
      if (action === 'search') {
        expect(document.activeElement).toBe(search);
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
            search,
            enMessages.BriefCapture.services,
          );
          search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => {
          search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(search.value).toBe('');
      }
      expect(document.activeElement?.getAttribute('data-settings-match')).toBe('preview-services');
      expect(document.activeElement).toBe(row);
      const reveal = vi.fn();
      row.scrollIntoView = reveal;
      Object.defineProperty(row, 'offsetTop', { value: 950, configurable: true });
      for (const notify of resize) notify();
      expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
      await act(async () => search.focus());
      Object.defineProperty(row, 'offsetTop', { value: 1100 });
      for (const notify of resize) notify();
      expect(reveal).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(search);
      await pressEscape(search);
      await vi.waitFor(() => expect(screen()).toBeNull());
      expect(shell.router.state.location.href).toBe(path);
    } finally {
      pending.resolve(null);
      await shell.unmount();
    }
  },
);

it('returns from model connections to the remaining first-request action, preserving the selection', async () => {
  const world = await createShellWorld({ server: true });
  let connected = false;
  world.services.live = true;
  world.services.models = {
    profiles: async () =>
      connected
        ? [
            {
              profileId: 'alpha',
              provider: 'alpha',
              available: true,
              method: 'api_key',
              source: 'connection',
              modelId: 'alpha',
              modelName: 'Alpha',
              providerName: 'Alpha',
            },
          ]
        : [],
    auth: async () => [],
    catalog: async () => [],
    config: async () => null,
    localAi: async () => null,
    newConversationModel: async () => ({ choice: null, revision: '1' }),
  } as unknown as ModelsApi;
  const shell = await mountShell(world, ['/projects/default']);
  try {
    const card = document.querySelector('[data-testid="project-request"]');
    assert(card);
    const input = card.querySelector('textarea');
    const link = card.querySelector<HTMLElement>('[data-connect-model]');
    assert(input && link);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        input,
        'Keep the text',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.setSelectionRange(3, 7);
      link.focus();
      link.click();
    });
    await settle();
    expect(screen()?.querySelector('[data-settings-match="models:connections"]')).toBeInstanceOf(
      HTMLElement,
    );
    await pressEscape(screen());
    await settle();
    expect(document.activeElement).toBe(link);
    await act(async () => link.click());
    await settle();
    connected = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(link.isConnected).toBe(false);
    expect(card.querySelector('[data-first-folder]')?.textContent).toBe(enMessages.Files.link);
    await pressEscape(screen());
    await settle();
    expect(screen()).toBeNull();
    expect(shell.router.state.location.href).toBe('/projects/default');
    expect(input.value).toBe('Keep the text');
    expect([input.selectionStart, input.selectionEnd]).toEqual([3, 7]);
    expect(document.activeElement?.textContent).toBe(enMessages.Files.link);
  } finally {
    await shell.unmount();
  }
});

it('leaves on Escape, but not on the Escape that clears its search or closes a popup', async () => {
  const { shell } = await openOverWork();
  try {
    const search = screen()?.querySelector<HTMLInputElement>('input[type="search"]');
    assert(search);
    await act(async () => {
      search.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        search,
        'density',
      );
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pressEscape(search);
    expect(search.value).toBe('');
    expect(screen()).not.toBeNull();

    const language = screen()?.querySelector<HTMLElement>(
      `[role="combobox"][aria-label="${enMessages.Desktop.language}"]`,
    );
    assert(language);
    await act(async () => language.click());
    const option = document.querySelector('[role="option"]');
    assert(option);
    await pressEscape(option);
    expect(screen()).not.toBeNull();

    await vi.waitFor(() => expect(language.getAttribute('aria-expanded')).toBe('false'));
    await pressEscape(screen());
    await vi.waitFor(() => expect(screen()).toBeNull());
  } finally {
    await shell.unmount();
  }
});

it('closes open search results first, wherever the focus is', async () => {
  const { shell } = await openOverWork();
  try {
    const search = screen()?.querySelector<HTMLInputElement>('input[type="search"]');
    assert(search);
    for (const from of [screen(), document.body]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          search,
          'density',
        );
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => (document.activeElement as HTMLElement).blur());
      await pressEscape(from);
      expect(search.value).toBe('');
      expect(screen()).not.toBeNull();
    }
  } finally {
    await shell.unmount();
  }
});

it('leaves on Escape after focus fell to the page, as from a button that turned off', async () => {
  const { shell } = await openOverWork();
  try {
    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await pressEscape(document.body);
    await vi.waitFor(() => expect(screen()).toBeNull());
  } finally {
    await shell.unmount();
  }
});
