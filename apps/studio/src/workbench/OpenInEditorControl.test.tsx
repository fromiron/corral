// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { EditorBridge, EditorId } from '../../../desktop/src/editor-bridge.ts';
import { OpenInEditorControl } from './OpenInEditorControl.tsx';

Element.prototype.getAnimations ??= () => [];
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

function bridge() {
  let preferredEditor: EditorId | null = 'vscode';
  const editors: EditorBridge = {
    listEditors: vi.fn<EditorBridge['listEditors']>(async () => ({
      editors: ['vscode', 'zed'],
      preferredEditor,
    })),
    preferEditor: vi.fn<EditorBridge['preferEditor']>(async (id) => {
      preferredEditor = id;
      return { ok: true };
    }),
    openWorktree: vi.fn<EditorBridge['openWorktree']>(async () => ({ ok: true })),
    revealWorktree: vi.fn<EditorBridge['revealWorktree']>(async () => ({ ok: true })),
  };
  vi.stubGlobal('corralDesktop', { editors });
  return editors;
}

async function render(copyGeneration: number | undefined) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const dispose = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  cleanup.push(dispose);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <OpenInEditorControl sessionId="session_1" copyGeneration={copyGeneration} />
      </IntlProvider>,
    ),
  );
  const primary = () => host.querySelector<HTMLButtonElement>('button:not([aria-haspopup])');
  const openMenu = () => click(host.querySelector<HTMLButtonElement>('button[aria-haspopup]'));
  return { host, dispose, primary, openMenu };
}

async function click(element: HTMLElement | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => element?.click());
}

function menuItem(role: string, name: string) {
  return [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find((row) =>
    row.textContent?.startsWith(name),
  );
}

it('hides the split button on the web and in a desktop session without an active copy', async () => {
  vi.stubGlobal('corralDesktop', undefined);
  const web = await render(4);
  expect(web.host.querySelector('button')).toBeNull();
  const editors = bridge();
  const noCopy = await render(undefined);
  expect(noCopy.host.querySelector('button')).toBeNull();
  expect(editors.listEditors).not.toHaveBeenCalled();
});

it('opens the remembered editor, persists a new preference, and reveals without changing it', async () => {
  const editors = bridge();
  const first = await render(4);
  expect(first.primary()?.textContent).toBe('Open in VS Code');
  await click(first.primary());
  expect(editors.openWorktree).toHaveBeenLastCalledWith('session_1', 'vscode', 4);
  await first.openMenu();
  expect(menuItem('menuitemradio', 'VS Code')?.getAttribute('aria-checked')).toBe('true');
  await click(menuItem('menuitemradio', 'Zed'));
  expect(editors.preferEditor).toHaveBeenCalledExactlyOnceWith('zed');
  expect(editors.openWorktree).toHaveBeenCalledTimes(1);
  expect(first.primary()?.textContent).toBe('Open in Zed');
  await first.dispose();

  const reopened = await render(4);
  expect(reopened.primary()?.textContent).toBe('Open in Zed');
  await reopened.openMenu();
  await click(menuItem('menuitem', 'Reveal in file manager'));
  expect(editors.revealWorktree).toHaveBeenCalledExactlyOnceWith('session_1', 4);
  expect(reopened.primary()?.textContent).toBe('Open in Zed');
});

it('announces a generation mismatch and leaves the original request untouched', async () => {
  const editors = bridge();
  vi.mocked(editors.openWorktree).mockResolvedValue({ ok: false, reason: 'generation_mismatch' });
  const { host, primary } = await render(4);
  await click(primary());
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'The worktree changed. Refresh this conversation.',
  );
  expect(editors.openWorktree).toHaveBeenCalledExactlyOnceWith('session_1', 'vscode', 4);
  expect(editors.revealWorktree).not.toHaveBeenCalled();
});
