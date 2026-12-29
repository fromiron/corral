// @vitest-environment jsdom
import assert from 'node:assert/strict';
import { enMessages as m } from '@corral/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registeredCommands } from '../../commandRegistry.ts';
import { createShellWorld, mountShell, stubBrowser } from './sessionShell.fixture.tsx';

vi.mock('../../workbench/PierreCode.tsx', () => ({
  SourceCode: ({ text, revealRange }: { text: string; revealRange?: { start: number } }) => (
    <pre data-search-line={revealRange?.start}>{text}</pre>
  ),
}));

beforeEach(() => {
  stubBrowser();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function contentResultsViewport() {
  // jsdom has no layout. Give the virtual list room to mount the result activated by Enter.
  return vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches('[role="dialog"] [role="listbox"]') ? 260 : 0;
  });
}

async function expectActiveResult(field: HTMLInputElement, name: string) {
  await vi.waitFor(
    () => {
      expect(field.getAttribute('aria-expanded')).toBe('true');
      const option = document.getElementById(field.getAttribute('aria-activedescendant') ?? '');
      expect(option?.getAttribute('aria-selected')).toBe('true');
      expect(option?.getAttribute('aria-label')).toBe(name);
    },
    { timeout: 10_000 },
  );
}

function shortcut(element: HTMLElement, shift = false) {
  const event = new KeyboardEvent('keydown', {
    key: 'f',
    code: 'KeyF',
    ctrlKey: true,
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}
async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
it('retries only the conversation worktree when project content search cannot read its target', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = world.services.workspaces;
  assert(api);
  const readCopy = vi.spyOn(api, 'worktree').mockRejectedValue(new Error('unavailable'));
  const content = vi.spyOn(api, 'searchContents');
  const readSource = vi.spyOn(api, 'readFile');
  const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
  try {
    await act(async () => {
      shortcut(document.body, true);
    });
    const dialog = () =>
      document.querySelector<HTMLElement>('[role="dialog"][aria-label="Search project contents"]');
    await vi.waitFor(() => expect(dialog()).toBeInstanceOf(HTMLElement), { timeout: 10_000 });
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Couldn’t read the worktree'), {
      timeout: 10_000,
    });
    const count = readCopy.mock.calls.length;
    const retry = [...(dialog()?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Try again',
    );
    assert(retry);
    await act(async () => retry.click());
    await vi.waitFor(() => expect(readCopy.mock.calls.length).toBeGreaterThan(count), {
      timeout: 10_000,
    });
    expect(readCopy.mock.calls.at(-1)?.[0]).toBe(world.sessionId);
    expect(content).not.toHaveBeenCalled();
    expect(readSource.mock.calls.some(([scope]) => scope.kind === 'project')).toBe(false);
  } finally {
    await shell.unmount();
  }
});

it('remembers only the explicit transcript switch, including off, before the first read in that workspace', async () => {
  const world = await createShellWorld({ server: true });
  const api = world.services.workspaces;
  assert(api);
  const read = vi.spyOn(api, 'searchSessions').mockImplementation(async (q) => ({
    indexVersion: 1,
    scope: q.includeTranscript ? 'private_transcript' : 'metadata',
    total: 0,
    hits: [],
  }));
  const open = async () => {
    const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('corral:search-sessions', { detail: 'fixture-needle' }));
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalled(), { timeout: 10_000 });
    const control =
      document.querySelector<HTMLButtonElement>(
        `[role="switch"][aria-label="${m.SessionSearch.private}"]`,
      ) ?? [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [role="switch"]')][0];
    assert(control);
    return { shell, control };
  };
  const first = await open();
  try {
    expect(read.mock.calls[0]?.[0].includeTranscript).toBe(false);
    await act(async () => first.control.click());
    await vi.waitFor(() => expect(read.mock.calls.at(-1)?.[0].includeTranscript).toBe(true), {
      timeout: 10_000,
    });
  } finally {
    await first.shell.unmount();
  }
  const preference = Object.keys(localStorage).filter((key) =>
    key.startsWith('corral:private-transcript-search:'),
  );
  expect(preference).toHaveLength(1);
  expect(localStorage.getItem(preference[0] ?? '')).toBe('true');
  const firstWorkspace = world.services.workspaceId;
  world.services.workspaceId = 'other-workspace';
  read.mockClear();
  const other = await open();
  try {
    expect(read.mock.calls[0]?.[0].includeTranscript).toBe(false);
  } finally {
    await other.shell.unmount();
  }
  if (firstWorkspace) world.services.workspaceId = firstWorkspace;
  else delete world.services.workspaceId;
  read.mockClear();
  const next = await open();
  try {
    expect(read.mock.calls[0]?.[0].includeTranscript).toBe(true);
    expect(next.control.getAttribute('aria-checked')).toBe('true');
    await act(async () => next.control.click());
    await vi.waitFor(() => expect(read.mock.calls.at(-1)?.[0].includeTranscript).toBe(false), {
      timeout: 10_000,
    });
  } finally {
    await next.shell.unmount();
  }
  read.mockClear();
  const last = await open();
  try {
    expect(read.mock.calls[0]?.[0].includeTranscript).toBe(false);
  } finally {
    await last.shell.unmount();
  }
});

it('finds loaded conversation words locally, wraps and leaves the composer draft intact', async () => {
  const world = await createShellWorld({ server: true });
  await world.services.repository.addSessionEntry(world.sessionId, {
    text: 'sample needle one, sample needle two',
    intent: 'next',
    state: 'refused',
    commandId: 'cmd_find_fixture',
  });
  const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
  try {
    const composer = document.querySelector<HTMLTextAreaElement>('[data-composer-input]');
    assert(composer);
    await act(async () => {
      composer.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        composer,
        'unsent fixture',
      );
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      shortcut(composer);
    });
    const field = () =>
      document.querySelector<HTMLInputElement>('input[aria-label="Find in conversation"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(field()), { timeout: 10_000 });
    const input = field();
    assert(input);
    await type(input, 'needle');
    const bar = input.closest('[role="search"]') ?? input.closest('search');
    assert(bar);
    expect(bar.textContent).toContain('1/2');
    await act(async () => {
      shortcut(input);
    });
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(bar.textContent).toContain('2/2');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe('unsent fixture');
  } finally {
    await shell.unmount();
  }
});

it('offers neither session search command on a bare project overview', async () => {
  const world = await createShellWorld({ server: true });
  const shell = await mountShell(world, [`/projects/${world.projectId}`]);
  try {
    expect(
      registeredCommands().filter((c) =>
        ['search:project-contents', 'search:conversation'].includes(c.id),
      ),
    ).toHaveLength(0);
    expect(shortcut(document.body, true).defaultPrevented).toBe(false);
    expect(shortcut(document.body).defaultPrevented).toBe(false);
  } finally {
    await shell.unmount();
  }
});

it('uses Mod+Shift+F and Enter to open a saved worktree hit after IME composition', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = world.services.workspaces;
  assert(api);
  const saved = await api.readDocument(world.sessionId, 'notes.md');
  assert(saved.version);
  const hash = saved.version.sha256;
  const range = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 6 };
  const search = vi.spyOn(api, 'searchContents').mockImplementation(async (_session, request) => ({
    ...request,
    caseSensitive: request.caseSensitive ?? false,
    matches: [{ path: 'notes.md', preview: 'first line', sha256: hash, range }],
    scannedFiles: 1,
    skippedFiles: 0,
    truncated: false,
  }));
  const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
  const viewport = contentResultsViewport();
  try {
    const opener = document.querySelector<HTMLTextAreaElement>('[data-composer-input]');
    assert(opener);
    await act(async () => {
      opener.focus();
      shortcut(opener, true);
    });
    const input = () =>
      document.querySelector<HTMLInputElement>('[role="dialog"] input[role="combobox"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(input()), { timeout: 10_000 });
    const field = input();
    assert(field);
    await act(async () => {
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await type(field, 'first');
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
      );
    });
    expect(search).not.toHaveBeenCalled();
    expect(input()).toBe(field);
    await act(async () => {
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await expectActiveResult(field, 'Open notes.md:1:1');
    expect(search).toHaveBeenCalledTimes(1);
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await vi.waitFor(() => expect(shell.router.state.location.search.file).toBe('notes.md'), {
      timeout: 10000,
    });
    expect(input()).toBeNull();
  } finally {
    viewport.mockRestore();
    await shell.unmount();
  }
});

it('opens a direct-folder match at its line with the current read-only bytes', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = world.services.workspaces;
  assert(api);
  const bound = await api.binding(world.projectId);
  assert(bound);
  vi.spyOn(api, 'worktree').mockResolvedValue(null);
  vi.spyOn(api, 'binding').mockResolvedValue({ ...bound, missing: false });
  localStorage.setItem('corral:work-place:' + world.sessionId, JSON.stringify('direct'));
  const source = vi.spyOn(api, 'readFile').mockResolvedValue({
    path: 'notes.md',
    content: { kind: 'text', text: 'first\ncurrent bytes' },
  });
  const copy = vi.spyOn(api, 'readDocument');
  const search = vi.spyOn(api, 'searchContents').mockImplementation(async (_id, req) => ({
    ...req,
    matches: [
      {
        path: 'notes.md',
        sha256: '0'.repeat(64),
        preview: 'old match',
        range: { startLine: 2, endLine: 2, startColumn: 1, endColumn: 4 },
      },
    ],
    scannedFiles: 1,
    skippedFiles: 0,
    truncated: false,
  }));
  const shell = await mountShell(world, [`/sessions/${world.sessionId}`]);
  const viewport = contentResultsViewport();
  try {
    await act(async () => {
      shortcut(document.body, true);
    });
    const dialog = () =>
      document.querySelector<HTMLElement>('[role="dialog"][aria-label="Search project contents"]');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Source folder'), {
      timeout: 10_000,
    });
    const field = dialog()?.querySelector<HTMLInputElement>('input[role="combobox"]');
    assert(field);
    await type(field, 'old');
    await expectActiveResult(field, 'Open notes.md:2:1');
    expect(search.mock.calls[0]?.[1].target).toEqual({
      kind: 'project',
      id: world.projectId,
      bindingId: bound.bindingId,
    });
    expect(dialog()?.querySelector('details')).toBeNull();
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await vi.waitFor(
      () =>
        expect(document.querySelector('[data-search-line="2"]')?.textContent).toBe(
          'first\ncurrent bytes',
        ),
      { timeout: 10_000 },
    );
    expect(shell.router.state.location.search).toMatchObject({
      target: 'original',
      file: 'notes.md',
    });
    expect(source).toHaveBeenCalledWith({ kind: 'project', id: world.projectId }, 'notes.md');
    expect(copy).not.toHaveBeenCalled();
  } finally {
    viewport.mockRestore();
    await shell.unmount();
  }
});

it('leaves Mod+F with a text field in the Files panel', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const shell = await mountShell(world, [`/sessions/${world.sessionId}?panel=files`]);
  try {
    const input = () =>
      document.querySelector<HTMLInputElement>(`input[aria-label="${m.Desktop.filterFiles}"]`);
    await vi.waitFor(() => expect(input()).toBeInstanceOf(HTMLInputElement), { timeout: 10_000 });
    const field = input();
    assert(field);
    await act(async () => {
      field.focus();
      expect(shortcut(field).defaultPrevented).toBe(false);
    });
    expect(document.activeElement).toBe(field);
    expect(document.querySelector('[data-conversation-find]')).toBeNull();
  } finally {
    await shell.unmount();
  }
});
