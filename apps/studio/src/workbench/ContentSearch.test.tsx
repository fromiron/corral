// @vitest-environment jsdom
import type { WorkspacesApi } from '@corral/client';
import type { ContentSearchResult, FileDocument, WorkspaceTarget } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ContentSearch } from './ContentSearch.tsx';
import type { DocumentStore } from './documents/store.ts';
import { cycleRegion } from './regionFocus.ts';

const service = vi.hoisted(() => ({ workspaces: null as unknown as WorkspacesApi }));
vi.mock('../services.tsx', () => ({ useServices: () => service }));
vi.mock('./EditProposalReview.tsx', () => ({
  EditProposals: ({ proposal }: { proposal?: { title: string } }) =>
    proposal ? <div data-edit-review>{proposal.title}</div> : null,
}));
const target: WorkspaceTarget = {
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
const match = {
  path: 'src/한글 파일.ts',
  sha256: 'a'.repeat(64),
  range: { startLine: 2, startColumn: 3, endLine: 2, endColumn: 8 },
  preview: '  greet(name);',
};
const file = {
  target,
  path: match.path,
  content: { kind: 'text', text: 'saved' },
  version: { sha256: match.sha256 },
} as FileDocument;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(editing = false, dirty = false, matches = [match]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(matches.length * 52);
  const api = {
    searchContents: vi.fn(
      async (
        _session: string,
        input: { queryId: string; query: string; caseSensitive: boolean },
        _signal?: AbortSignal,
      ): Promise<ContentSearchResult> => ({
        target,
        queryId: input.queryId,
        query: input.query,
        caseSensitive: input.caseSensitive,
        matches,
        scannedFiles: 2,
        skippedFiles: 1,
        truncated: false,
      }),
    ),
    readDocument: vi.fn(async (_session: string, path: string) => ({ ...file, path })),
  };
  service.workspaces = api as unknown as WorkspacesApi;
  const edits = {
    fileEditProposals: vi.fn(async () => []),
    previewFileEdits: vi.fn(async (_session: string, input: { replacement: string }) => ({
      proposals: [
        {
          proposalId: 'proposal_one',
          target,
          title: 'Replace greet',
          source: {
            kind: 'replace',
            query: 'greet',
            caseSensitive: false,
            replacement: input.replacement,
          },
          files: [
            {
              path: match.path,
              before: 'greet(name);',
              beforeHash: match.sha256,
              after: `${input.replacement}(name);`,
              afterHash: 'b'.repeat(64),
            },
          ],
          createdAt: '2026-10-24T00:00:00.000Z',
          hash: 'c'.repeat(64),
          dismissed: false,
          operationId: null,
        },
      ],
      unavailable: [],
    })),
  };
  const entry = {
    key: 'document',
    target,
    path: match.path,
    baseHash: match.sha256,
    dirty,
    pendingSave: null,
    text: 'saved',
  };
  const documents = { document: entry } as Record<string, typeof entry>;
  const owner = {
    open: vi.fn(async (_session: string, path: string) => {
      if (path === entry.path) return entry.key;
      documents[path] = { ...entry, key: path, path };
      return path;
    }),
    getState: () => ({ documents }),
    subscribe: () => () => {},
  } as unknown as DocumentStore;
  const open = vi.fn(() => true);
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const render = (value = target) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ContentSearch
            api={api}
            edits={editing ? (edits as unknown as WorkspacesApi) : undefined}
            owner={owner}
            sessionId={value.sessionId}
            target={value}
            onOpenDocument={open}
          />
        </IntlProvider>,
      ),
    );
  cleanups.push(async () => {
    await act(async () => root.unmount());
    element.remove();
  });
  await render();
  const input = element.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error('Content search input is missing');
  const query = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const search = async () =>
    act(async () => {
      element
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  const clickResult = async () =>
    act(async () => {
      [...element.querySelectorAll('button')]
        .find((button) => button.textContent?.includes(match.path))
        ?.click();
    });
  const press = (key: string) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  return {
    api,
    entry,
    owner,
    open,
    element,
    input,
    render,
    query,
    search,
    clickResult,
    edits,
    press,
  };
}
it('says unsaved drafts are left out only while this copy has one', async () => {
  const f = await mount(false, true);
  expect(f.element.textContent).toContain(messages.ContentSearch.diskOnly);
});

it('distinguishes matches on one line and opens the announced column', async () => {
  const second = { ...match, range: { ...match.range, startColumn: 18, endColumn: 23 } };
  const f = await mount(false, false, [match, second]);
  await f.query('greet');
  await f.search();
  const options = [...f.element.querySelectorAll('[role="option"]')];
  expect(options.map((option) => option.getAttribute('aria-label'))).toEqual([
    `Open ${match.path}:2:3`,
    `Open ${match.path}:2:18`,
  ]);
  await act(async () => {
    f.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(f.input.getAttribute('aria-activedescendant')).toBe(options[1]?.id);
  await f.search();
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({ path: match.path }), second.range);
});

const batch = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...match,
    path: index < count / 2 ? 'batch-other.md' : 'batch.md',
    range: {
      ...match.range,
      startLine: (index % (count / 2)) + 1,
      endLine: (index % (count / 2)) + 1,
    },
  }));

it('keeps the requested result on a short list while the next scroll event is pending', async () => {
  const matches = batch(10);
  const f = await mount(false, false, matches);
  await f.query('greet');
  await f.search();
  for (let i = 0; i < 5; i++) await f.press('ArrowDown');
  await f.press('Enter');
  expect(f.open).toHaveBeenCalledWith(
    expect.objectContaining({ path: 'batch.md' }),
    matches[5]?.range,
  );
});

it('opens the last of 160 matches on ArrowUp then Enter before scrolling settles', async () => {
  const matches = batch(160);
  const f = await mount(false, false, matches);
  await f.query('greet');
  await f.search();
  await f.press('ArrowUp');
  await f.press('Enter');
  expect(f.open).toHaveBeenCalledWith(
    expect.objectContaining({ path: 'batch.md' }),
    matches[159]?.range,
  );
});

it('keeps a single Tab stop on the visible match when the focused option scrolls away', async () => {
  const f = await mount(false, false, batch(20));
  await f.query('greet');
  await f.search();
  const list = f.element.querySelector<HTMLElement>('[role="listbox"]');
  const first = list?.querySelector<HTMLElement>('[role="option"]');
  if (!list || !first) throw new Error('Content matches are missing');
  await act(async () => first.focus());
  await act(async () => {
    list.scrollTop = 157;
    list.dispatchEvent(new Event('scroll'));
  });
  expect(first.isConnected).toBe(true);
  const active = list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!active) throw new Error('Selected match is missing');
  expect(active.getAttribute('aria-label')).toBe('Open batch-other.md:5:3');
  expect(f.input.getAttribute('aria-activedescendant')).toBe(active.id);
  expect(document.activeElement).toBe(active);
  expect([...list.querySelectorAll('button')].filter((button) => button.tabIndex === 0)).toEqual([
    active,
  ]);
});

it('ignores an earlier open that finishes after another match has opened', async () => {
  const second = { ...match, path: 'other.ts' };
  const f = await mount(false, false, [match, second]);
  await f.query('greet');
  await f.search();
  const first = Promise.withResolvers<FileDocument>();
  f.api.readDocument.mockReturnValueOnce(first.promise);
  await f.clickResult();
  await f.press('ArrowDown');
  await f.press('Enter');
  expect(f.open).toHaveBeenCalledWith(expect.objectContaining({ path: second.path }), second.range);
  await act(async () => first.resolve(file));
  expect(f.open).toHaveBeenCalledTimes(1);
});

it('exposes the entire location in a tooltip for paths that may truncate', async () => {
  const f = await mount();
  await f.query('greet');
  await f.search();
  expect(f.element.querySelector<HTMLElement>('[role="option"]')?.title).toBe(`${match.path}:2:3`);
});

it('lets focus leave inline results but keeps a popup in control of F6', async () => {
  const f = await mount();
  f.element.dataset.slot = 'side-panel-side';
  const composer = document.createElement('div');
  composer.dataset.focusRegion = 'composer';
  const field = document.createElement('textarea');
  field.dataset.composerInput = '';
  composer.append(field);
  document.body.append(composer);
  cleanups.push(async () => composer.remove());
  await f.query('greet');
  await f.search();
  f.input.focus();
  expect(cycleRegion(-1, () => true)).toBe(true);
  expect(document.activeElement).toBe(field);
  const popup = document.createElement('div');
  popup.setAttribute('role', 'listbox');
  composer.append(popup);
  expect(cycleRegion(1, () => true)).toBe(false);
  expect(document.activeElement).toBe(field);
});

it('consumes Escape only while there is a search to clear', async () => {
  const f = await mount();
  await f.query('greet');
  await f.search();
  const pressEscape = async () => {
    const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      f.input.dispatchEvent(key);
    });
    return key.defaultPrevented;
  };
  expect(await pressEscape()).toBe(true);
  expect(f.input.value).toBe('');
  expect(f.element.querySelector('[role="listbox"]')).toBeNull();
  expect(await pressEscape()).toBe(false);
});

it('searches saved content and opens the existing document with the exact range', async () => {
  const f = await mount();
  await f.query('greet');
  await f.search();
  // Saved files are all there is to search: nothing to say about drafts.
  expect(f.element.textContent).not.toContain(messages.ContentSearch.diskOnly);
  expect(f.element.textContent).toContain('1 match in 2 files; 1 file skipped');
  f.entry.baseHash = 'c'.repeat(64);
  f.owner.refresh = vi.fn(async () => {
    f.entry.baseHash = match.sha256;
  });
  await f.clickResult();
  expect(f.owner.refresh).toHaveBeenCalledWith('document');
  expect(f.api.readDocument).toHaveBeenCalledWith('session', match.path);
  expect(f.open).toHaveBeenCalledWith(
    { documentKey: 'document', target, path: match.path },
    match.range,
  );
});
it('cancels requests and prevents late search or open responses from crossing query and copy changes', async () => {
  const f = await mount();
  let resolve!: (result: ContentSearchResult) => void;
  f.api.searchContents.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await f.query('first');
  await f.search();
  const [, input, signal] = f.api.searchContents.mock.calls[0]!;
  await f.query('second');
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    resolve({
      target,
      queryId: input.queryId,
      query: input.query,
      caseSensitive: input.caseSensitive,
      matches: [match],
      scannedFiles: 1,
      skippedFiles: 0,
      truncated: false,
    }),
  );
  expect(f.element.textContent).not.toContain(match.path);
  await f.search();
  let finishRead!: (file: FileDocument) => void;
  f.api.readDocument.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finishRead = done;
      }),
  );
  await f.clickResult();
  await f.render({ ...target, copyGeneration: 2 });
  await act(async () => finishRead(file));
  expect(f.open).not.toHaveBeenCalled();
});
it('leaves the skipped clause out when no file was skipped', async () => {
  const f = await mount();
  f.api.searchContents.mockImplementationOnce(async (_target, input) => ({
    target,
    queryId: input.queryId,
    query: input.query,
    caseSensitive: input.caseSensitive,
    matches: [match],
    scannedFiles: 1,
    skippedFiles: 0,
    truncated: false,
  }));
  await f.query('greet');
  await f.search();
  expect(f.element.textContent).toContain('1 match in 1 file');
  expect(f.element.textContent).not.toContain('skipped');
});
it('rejects stale disk results and preserves unsaved drafts without jumping to disk coordinates', async () => {
  const f = await mount();
  await f.query('greet');
  await f.search();
  f.api.readDocument.mockResolvedValueOnce({
    ...file,
    version: { ...file.version!, sha256: 'b'.repeat(64) },
  });
  await f.clickResult();
  expect(f.element.textContent).toContain(messages.ContentSearch.stale);
  expect(f.owner.open).not.toHaveBeenCalled();
  f.entry.dirty = true;
  f.entry.text = 'my unsaved draft';
  await f.clickResult();
  expect(f.element.textContent).toContain(messages.ContentSearch.draft);
  expect(f.entry.text).toBe('my unsaved draft');
  expect(f.open).not.toHaveBeenCalled();
});

it('previews literal replacement before applying and refuses affected unsaved drafts', async () => {
  const f = await mount(true);
  await f.query('greet');
  await f.search();
  const replacement = f.element.querySelector<HTMLInputElement>('input[aria-label="Replace with"]');
  expect(replacement).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      replacement,
      'welcome',
    );
    replacement?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const preview = () =>
    [...f.element.querySelectorAll('button')].find(
      (button) => button.textContent === 'Review replacement',
    );
  await act(async () => preview()?.click());
  expect(f.edits.previewFileEdits).toHaveBeenCalledWith(
    'session',
    expect.objectContaining({
      target,
      kind: 'replace',
      query: 'greet',
      replacement: 'welcome',
      caseSensitive: false,
    }),
    expect.any(AbortSignal),
  );
  expect(f.element.querySelector('[data-edit-review]')?.textContent).toBe('Replace greet');
  expect(f.open).not.toHaveBeenCalled();
  f.entry.dirty = true;
  f.entry.text = 'my draft';
  await act(async () => preview()?.click());
  expect(f.edits.previewFileEdits).toHaveBeenCalledTimes(1);
  expect(f.entry.text).toBe('my draft');
});

it('ignores a slow document open from one search surface after another surface opens a file', async () => {
  const first = await mount();
  const second = await mount();
  let resolveFirst!: (doc: FileDocument) => void;
  first.api.readDocument.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolveFirst = done;
      }),
  );
  await first.query('greet');
  await first.search();
  await second.query('greet');
  await second.search();
  await first.clickResult();
  await second.clickResult();
  expect(second.open).toHaveBeenCalledTimes(1);
  await act(async () => resolveFirst(file));
  expect(first.open).not.toHaveBeenCalled();
});
