// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { enMessages } from '@corral/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
