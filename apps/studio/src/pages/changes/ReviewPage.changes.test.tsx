// @vitest-environment jsdom

import { ApiError, type ReviewCommentView, type WorkspaceBindingView } from '@corral/client';
import type { GitComparisonInput, GitComparisonView, TextAttachment } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { forgetKeptInputs } from '@corral/react';
import { Button } from '@corral/react/components';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import type { AttachmentCapture } from '../../workbench/context/bridge.ts';
import type { ReviewSearch } from '../../workbench/panels/routes.ts';
import { parseCommentBody } from '../../workbench/reviewComments.ts';
import {
  bundleCheck,
  planFile,
  resultBundle,
  wholeCopyPlan,
} from '../../workbench/runResult.fixture.ts';
import type { ReviewOpening } from '../../workbench/runReview.ts';
import { CommentsPanel, ReviewContent } from './ReviewPage.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  navigations: [] as unknown[],
  folder: { binding: null } as Record<string, unknown>,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../FilesViews.tsx', () => ({ useBinding: () => fixture.folder }));
vi.mock('./LspProposals.tsx', () => ({ LspProposals: () => null }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => async (options: unknown) => {
    fixture.navigations.push(options);
  },
}));
vi.mock('../../workbench/useModels.ts', () => ({ useModelProfiles: () => null }));
// The diff renderer needs real workers. This one reports line picks the way the renderer does
// (a finished range on the "after" side) and shows which range it is asked to highlight; the
// comment form the pick opens is the real one.
type Picked = { start: number; end: number; side: 'additions' | 'deletions' };
vi.mock('../../workbench/PierreCode.tsx', () => ({
  DiffCode: ({
    diff,
    selection,
    onPick,
    handle,
  }: {
    diff: unknown;
    selection?: Picked | null;
    onPick?: (range: Picked, opener: 'gutter' | 'lines') => void;
    handle?: { current: unknown };
  }) => {
    if (handle)
      handle.current = {
        focusGutterButton: () => {
          const plus = document.querySelector<HTMLElement>('[data-plus]');
          plus?.focus();
          return Boolean(plus);
        },
      };
    return diff === null ? null : (
      <div
        data-testid="diff"
        data-selection={selection ? `${selection.side}:${selection.start}-${selection.end}` : ''}
      >
        {onPick ? (
          <>
            <button
              type="button"
              onClick={() => onPick({ start: 1, end: 1, side: 'additions' }, 'lines')}
            >
              pick line 1
            </button>
            <button
              type="button"
              onClick={() => onPick({ start: 3, end: 2, side: 'additions' }, 'lines')}
            >
              pick lines 2-3
            </button>
            <button
              type="button"
              data-plus=""
              onClick={() => onPick({ start: 2, end: 2, side: 'additions' }, 'gutter')}
            >
              gutter line 2
            </button>
          </>
        ) : null}
      </div>
    );
  },
}));
vi.mock('@corral/react/components', async (original) => ({
  ...(await original<typeof import('@corral/react/components')>()),
  Select: ({
    value,
    label,
    options,
    onValueChange,
    onOpenChange,
  }: {
    value: string;
    label: string;
    options: { value: string; label: string; group?: string; disabled?: boolean }[];
    onValueChange: (value: string) => void;
    onOpenChange?: (open: boolean) => void;
  }) => (
    <select
      aria-label={label}
      value={value ?? ''}
      onFocus={() => onOpenChange?.(true)}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option
          key={option.value}
          value={option.value}
          data-group={option.group}
          disabled={option.disabled}
        >
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('use-intl', async (original) => {
  const actual = await original<typeof import('use-intl')>();
  return {
    ...actual,
    useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
      values ? `${namespace}.${key}:${JSON.stringify(values)}` : `${namespace}.${key}`,
    useFormatter: () => actual.createFormatter({ locale: 'en', timeZone: 'UTC' }),
  };
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  forgetKeptInputs();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const from = 'f'.repeat(40),
  to = 'e'.repeat(40),
  date = '2026-11-10T00:00:00Z';
const session: WorkSession = {
  sessionId: 'session_changes',
  projectId: 'project',
  choice: null,
  title: 'Changes',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  autoStart: true,
  entries: [],
};
const file = (path: string, provenance = 'managed_agent') => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  binary: false,
  provenance,
});

/** Reports this review width to whatever the view observes. */
function reviewWidth(width: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly report: ResizeObserverCallback;
      constructor(report: ResizeObserverCallback) {
        this.report = report;
      }
      observe(target: Element) {
        this.report(
          [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
}
const run = (runId: string, startedAt: string): RunSummary => ({
  runId,
  status: 'succeeded',
  requestId: runId,
  round: 1,
  projectId: 'project',
  sessionId: session.sessionId,
  startedAt,
});

/** The diff worker answers at once with a diff that has no hunks. */
class ImmediateWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(message: { path: string }) {
    queueMicrotask(() =>
      this.onmessage?.({ data: { diff: { name: message.path, hunks: [] } } } as MessageEvent),
    );
  }
  terminate() {}
}

function setValue(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

async function mount({
  search: initial = {},
  opening = undefined as ReviewOpening | undefined,
  files = ['README.md'],
  provenance = {} as Record<string, string>,
  duringCommand = [] as string[],
  reviewed = false,
  runs = [] as RunSummary[],
  groups = undefined as Record<string, { runs?: string[]; outside?: boolean }> | undefined,
  statuses = {} as Record<string, string>,
  runOrder = [] as string[],
  head = to,
  base = 'old line\nold second\nold third\n',
  attach = undefined as
    | ((attachment: TextAttachment, capture: AttachmentCapture) => void | Promise<void>)
    | undefined,
  noCopy = false,
  embedded = false,
  git = false,
  gitBrowse = {} as Record<string, unknown>,
  answer = undefined as
    | ((scope: { kind: string }) => Record<string, unknown> | undefined)
    | undefined,
} = {}) {
  fixture.navigations = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Worker', ImmediateWorker);
  const writes = {
    integrate: vi.fn(),
    integrationPlan: vi.fn(),
    decide: vi.fn(),
    revert: vi.fn(),
    restoreCheckpoint: vi.fn(),
    planHunks: vi.fn(),
    planCheckpointRestore: vi.fn(),
    recordFeedback: vi.fn(),
    feedbackText: vi.fn(),
  };
  let comments: ReviewCommentView[] = [];
  const addComment = vi.fn(async (_id: string, comment: Omit<ReviewCommentView, 'commentId'>) => {
    const added = {
      ...comment,
      commentId: `comment_${comments.length + 1}`,
      state: 'draft' as const,
      batchId: null,
      createdAt: date,
    };
    comments = [...comments, added];
    return added;
  });
  const startAuto = vi.fn();
  // What the copy holds now; a test changes it as a run would.
  const copy = { files, to: head, groups, runOrder };
  fixture.services = {
    mode: 'server',
    live: false,
    workspaceId: 'host',
    startAuto,
    transport: { listRuns: async () => runs },
    repository: { getSession: async () => session },
    workspaces: {
      ...writes,
      addComment,
      worktree: async () => (noCopy ? null : { missing: false, reviewed }),
      ...(git
        ? {
            gitCommits: vi.fn(async () => ({
              commits: [
                { sha: 'c'.repeat(40), subject: 'Fix the parser' },
                { sha: 'd'.repeat(40), subject: 'Add the parser' },
              ],
              head: 'c'.repeat(40),
              nextOffset: null,
              truncated: false,
            })),
            gitComparison: vi.fn(
              async (_scope, query: GitComparisonInput): Promise<GitComparisonView> =>
                query.path
                  ? {
                      kind: 'patch',
                      from,
                      to: head,
                      path: query.path,
                      patch:
                        'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-before\n+after\n',
                      binary: false,
                      truncated: false,
                    }
                  : {
                      kind: 'files',
                      from,
                      to: head,
                      files: files.map((path) => ({
                        path,
                        status: 'modified',
                        additions: 1,
                        deletions: 1,
                        binary: false,
                      })),
                      nextOffset: null,
                    },
            ),
            gitRefs: vi.fn(async () => ({ refs: [{ ref: 'refs/heads/main' }], nextOffset: null })),
          }
        : {}),
      ...gitBrowse,
      comments: async () => comments,
      changes: vi.fn(async (_session: string, scope: { kind: string }, group?: 'run') => ({
        from,
        to: copy.to,
        unavailable: null,
        files: copy.files.map((path) => ({
          ...file(path, provenance[path]),
          ...(duringCommand.includes(path) ? { commandWindow: true } : {}),
          ...(statuses[path] ? { status: statuses[path] } : {}),
          ...(group && copy.groups
            ? {
                runs: copy.groups[path]?.runs ?? [],
                outsideRuns: copy.groups[path]?.outside ?? false,
              }
            : {}),
        })),
        ...(group && copy.groups ? { runs: copy.runOrder } : {}),
        ...answer?.(scope),
      })),
      fileVersions: vi.fn(async (_s: string, _f: string, _t: string, path: string) => ({
        path,
        before: { kind: 'text', text: base },
        after: { kind: 'text', text: 'new line\nsecond line\nthird line\n' },
      })),
      hunks: async () => ({
        from,
        to: copy.to,
        path: copy.files[0],
        patchHash: 'c'.repeat(64),
        hunks: [{ id: 'd'.repeat(64), patch: '@@ -1 +1,3 @@\n-old line\n+new line' }],
      }),
      searchComparison: vi.fn(async () => ({
        from,
        to: copy.to,
        query: 'old',
        caseSensitive: false,
        matches: [
          {
            path: copy.files[0],
            side: 'base',
            line: 2,
            column: 1,
            length: 3,
            preview: 'old second',
            highlight: { start: 0, length: 3 },
          },
        ],
        searchedFiles: 1,
        totalFiles: 1,
        skippedFiles: 0,
        truncated: false,
      })),
      verifications: async () => [],
      fileOperations: async () => [],
      decisions: async () => [],
      integrations: async () => [],
    },
  };
  const searches: Partial<ReviewSearch>[] = [];
  type Host = { shown: boolean; copyChanged?: string; opening?: ReviewOpening };
  let setHost: (host: Host) => void = () => {};
  function Embedded() {
    const [search, setSearch] = useState<ReviewSearch>(initial);
    const [host, setHostState] = useState<Host>({ shown: true });
    setHost = (next) => {
      if (next.opening) setSearch(initial);
      setHostState(next);
    };
    return (
      <ReviewContent
        session={session}
        search={search}
        opening={host.opening ?? opening}
        onSearch={(patch) => {
          searches.push(patch);
          setSearch((previous) => ({ ...previous, ...patch }));
        }}
        {...(embedded ? { rangeSlot: null } : {})}
        shown={host.shown}
        copyChanged={host.copyChanged}
        {...(attach ? { onAttach: attach } : {})}
      />
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <Embedded />
      </IntlProvider>,
    ),
  );
  await act(async () => {});
  const fileButton = (path: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('nav button[data-review-file]')].find(
      (button) => button.textContent?.includes(path),
    );
  const scope = () =>
    container.querySelector<HTMLSelectElement>('select[aria-label="Files.scope"]');
  const button = (text: string, within: ParentNode = container) =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === text,
    );
  const click = async (text: string, within?: ParentNode) => {
    const target = button(text, within);
    if (!target) throw new Error(`Missing button ${text}`);
    await act(async () => target.click());
  };
  const host = async (next: Host) => {
    await act(async () => setHost(next));
    await act(async () => {});
  };
  return {
    container,
    writes,
    addComment,
    startAuto,
    searches,
    fileButton,
    scope,
    button,
    click,
    copy,
    host,
    changes: fixture.services.workspaces as { changes: ReturnType<typeof vi.fn> },
  };
}

it('never compares the previous file under the newly selected path', async () => {
  const view = await mount({ files: ['a.ts', 'b.ts'], search: { scope: 'session', file: 'a.ts' } });
  const worker = vi.spyOn(ImmediateWorker.prototype, 'postMessage');
  const files = fixture.services.workspaces as { fileVersions: ReturnType<typeof vi.fn> };
  files.fileVersions.mockResolvedValueOnce({
    path: 'b.ts',
    before: { kind: 'text', text: 'before B' },
    after: { kind: 'text', text: 'after B' },
  });
  try {
    await act(async () => view.fileButton('b.ts')?.click());
    expect(worker.mock.calls.map(([message]) => message)).toEqual([
      { path: 'b.ts', before: 'before B', after: 'after B' },
    ]);
    expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull();
  } finally {
    worker.mockRestore();
  }
});

const openMore = async (view: { container: HTMLElement }) => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const more = view.container.querySelector<HTMLButtonElement>(
    'button[aria-label="ReviewBar.more"]',
  );
  if (!more) throw new Error('Missing the other ways to apply');
  await act(async () => more.click());
  return (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.includes(name),
    );
};
const openPart = async (view: { container: HTMLElement }) => {
  const item = await openMore(view);
  await act(async () => item('Hunks.heading')?.click());
  await act(async () => {});
};

const openFind = async (view: { container: HTMLElement }) => {
  const find = view.container.querySelector<HTMLButtonElement>(
    'button[aria-label="ReviewFiles.find"]',
  );
  if (!find) throw new Error('Missing the way to find a file');
  await act(async () => find.click());
};

it('attaching parts of the change from the embedded review hands them to the host and goes nowhere (features/session-panel.md)', async () => {
  // Selection attach ends in the conversation, and a panel beside it stays as it is: the
  // session screen that hosts the review brings the conversation forward, not the review.
  const attach = vi.fn();
  const view = await mount({ search: { scope: 'session', file: 'README.md' }, attach });
  await openPart(view);
  const part = view.container.querySelector<HTMLElement>('[role=checkbox]');
  if (!part) throw new Error('Missing the part to pick');
  await act(async () => part.click());
  await view.click('Hunks.attachSelected');
  expect(attach).toHaveBeenCalledTimes(1);
  expect(attach.mock.calls[0]?.[0]).toMatchObject({
    provenance: { kind: 'hunk', path: 'README.md' },
  });
  expect(fixture.navigations).toEqual([]);
});

it('picking lines in the changes opens the comment form on that range and saves a draft for it', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  const field = (label: string) =>
    area.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  // Nothing is highlighted and no form is open until lines are picked.
  expect(area.querySelector('form')).toBeNull();
  expect(view.container.querySelector('[data-testid="diff"]')?.getAttribute('data-selection')).toBe(
    '',
  );

  await view.click('pick lines 2-3');
  // The form is in the decision area, with the picked side and lines filled in.
  expect(area.querySelector('form')).not.toBeNull();
  expect(
    area.querySelector<HTMLSelectElement>('select[aria-label="Desktop.commentSide"]')?.value,
  ).toBe('after');
  expect([field('Desktop.fromLine')?.value, field('Desktop.toLine')?.value]).toEqual(['3', '2']);
  expect(view.container.querySelector('[data-testid="diff"]')?.getAttribute('data-selection')).toBe(
    'additions:3-2',
  );
  const note = area.querySelector<HTMLTextAreaElement>('form textarea');
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Join these two lines.'));
  await view.click('Review.addComment');
  expect(view.addComment).toHaveBeenCalledTimes(1);
  expect(view.addComment.mock.calls[0]?.[1]).toMatchObject({
    path: 'README.md',
    from,
    to,
    side: 'after',
    startLine: 2,
    endLine: 3,
    quote: 'second line\nthird line',
    body: 'Join these two lines.',
  });
  // Saved as a draft the request will carry; the form closes and the highlight goes with it.
  expect(area.querySelector('form')).toBeNull();
  expect(document.activeElement).toBe(view.button('Review.addComment'));
  await view.click('Review.addComment');
  await act(async () => area.querySelector<HTMLElement>('form textarea')?.focus());
  await view.click('Review.cancel');
  expect(area.querySelector('form')).toBeNull();
  expect(document.activeElement).toBe(view.button('Review.addComment'));
  await view.click('ReviewBar.requestCount:{"count":1}', area);
  expect(area.textContent).toContain('README.md:2–3');
  await view.click('ReviewBar.cancel', area);
  expect(view.container.querySelector('[data-testid="diff"]')?.getAttribute('data-selection')).toBe(
    '',
  );

  // Typing the lines is the other way in: the same form, opened without a pick.
  await view.click('Review.addComment');
  const first = field('Desktop.fromLine');
  const last = field('Desktop.toLine');
  if (!first || !last) throw new Error('Missing the line fields');
  await act(async () => setValue(first, '1'));
  await act(async () => setValue(last, '1'));
  const again = area.querySelector<HTMLTextAreaElement>('form textarea');
  if (!again) throw new Error('Missing the comment field');
  await act(async () => setValue(again, 'Start with a title.'));
  await view.click('Review.addComment');
  expect(view.addComment.mock.calls[1]?.[1]).toMatchObject({
    startLine: 1,
    endLine: 1,
    quote: 'new line',
    body: 'Start with a title.',
  });
  for (const write of Object.values(view.writes)) expect(write).not.toHaveBeenCalled();
});

it('gives the focus back to the gutter button that opened the form, or to the toolbar once it is gone', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  const diff = view.container.querySelector<HTMLElement>('[data-testid="diff"]');
  const plus = view.container.querySelector<HTMLElement>('[data-plus]');
  const write = async (text: string) => {
    const note = area?.querySelector<HTMLTextAreaElement>('form textarea');
    if (!note) throw new Error('Missing the comment field');
    note.focus();
    await act(async () => setValue(note, text));
  };
  await view.click('gutter line 2');
  await write('Not this one.');
  await view.click('Review.cancel');
  expect(document.activeElement).toBe(plus);
  expect(diff?.dataset.selection).toBe('additions:2-2');
  await view.click('gutter line 2');
  await write('Name this line.');
  await view.click('Review.addComment');
  expect(view.addComment).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(plus);
  await view.click('gutter line 2');
  await write('Moved on.');
  plus?.removeAttribute('data-plus');
  await view.click('Review.cancel');
  expect(document.activeElement).toBe(view.button('Review.addComment'));
  expect(diff?.dataset.selection).toBe('');
});

it('a form opened at another range and moved onto lines with a kept comment shows that comment, and it stays kept (features/session-panel.md)', async () => {
  const first = await mount({ search: { scope: 'session', file: 'README.md' } });
  const areaOf = (view: typeof first) => {
    const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
    if (!area) throw new Error('Missing the decision area');
    return area;
  };
  const noteOf = (view: typeof first) =>
    areaOf(view).querySelector<HTMLTextAreaElement>('form textarea');
  await first.click('pick lines 2-3');
  const note = noteOf(first);
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Join these two lines.'));
  for (const cleanup of cleanups.splice(0)) await cleanup();

  // The form opens at its own range (line 1), then the person selects lines 2-3.
  const again = await mount({ search: { scope: 'session', file: 'README.md' } });
  await again.click('Review.addComment');
  expect(noteOf(again)?.value).toBe('');
  await again.click('pick lines 2-3');
  expect(noteOf(again)?.value).toBe('Join these two lines.');
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const later = await mount({ search: { scope: 'session', file: 'README.md' } });
  await later.click('pick lines 2-3');
  expect(noteOf(later)?.value).toBe('Join these two lines.');
});

it('a form holding text moved onto lines with a kept comment keeps its own text, and that is what is kept there (features/session-panel.md)', async () => {
  const first = await mount({ search: { scope: 'session', file: 'README.md' } });
  const noteOf = (view: typeof first) =>
    view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="review-actions"] form textarea',
    );
  await first.click('pick lines 2-3');
  const kept = noteOf(first);
  if (!kept) throw new Error('Missing the comment field');
  await act(async () => setValue(kept, 'Join these two lines.'));
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const again = await mount({ search: { scope: 'session', file: 'README.md' } });
  await again.click('pick line 1');
  const writing = noteOf(again);
  if (!writing) throw new Error('Missing the comment field');
  await act(async () => setValue(writing, 'Start with a title.'));
  await again.click('pick lines 2-3');
  expect(noteOf(again)?.value).toBe('Start with a title.');
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const later = await mount({ search: { scope: 'session', file: 'README.md' } });
  await later.click('pick lines 2-3');
  expect(noteOf(later)?.value).toBe('Start with a title.');
});

it('keeps a comment not added yet after the review goes, for the same file and lines, until it is added (features/session-panel.md)', async () => {
  const first = await mount({ search: { scope: 'session', file: 'README.md' } });
  const areaOf = (view: typeof first) => {
    const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
    if (!area) throw new Error('Missing the decision area');
    return area;
  };
  const noteOf = (view: typeof first) =>
    areaOf(view).querySelector<HTMLTextAreaElement>('form textarea');
  await first.click('pick lines 2-3');
  const note = noteOf(first);
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Join these two lines.'));
  // The 변경 tab closes: the review goes.
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const again = await mount({ search: { scope: 'session', file: 'README.md' } });
  await again.click('pick lines 2-3');
  expect(noteOf(again)?.value).toBe('Join these two lines.');
  await again.click('Review.addComment');
  expect(again.addComment).toHaveBeenCalledTimes(1);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  // Added: it goes.
  const after = await mount({ search: { scope: 'session', file: 'README.md' } });
  await after.click('pick lines 2-3');
  expect(noteOf(after)?.value).toBe('');
});

it('keeps the next draft on the same line when the first comment receipt arrives late', async () => {
  const search = { scope: 'session' as const, file: 'README.md' };
  const view = await mount({ search });
  const note = (shown: typeof view) =>
    shown.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="review-actions"] form textarea',
    );
  const real = view.addComment.getMockImplementation();
  const gate = Promise.withResolvers<void>();
  view.addComment.mockImplementationOnce(async (...args) => {
    await gate.promise;
    return (real as NonNullable<typeof real>)(...args);
  });
  await view.click('pick line 1');
  const field = note(view);
  if (!field) throw new Error('Missing the comment field');
  await act(async () => setValue(field, 'First comment'));
  await view.click('Review.addComment');
  await act(async () => setValue(field, 'Next comment'));
  await act(async () => gate.resolve());
  expect(note(view)?.value).toBe('Next comment');
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const again = await mount({ search });
  await again.click('pick line 1');
  expect(note(again)?.value).toBe('Next comment');
});

it('a comment added while its lines are changed is kept neither for the lines it was added on nor for the new ones (features/session-panel.md)', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const noteOf = (shown: typeof view) =>
    shown.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="review-actions"] form textarea',
    );
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  await view.click('pick lines 2-3');
  const note = noteOf(view);
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Join these two lines.'));
  // The add waits for its answer; meanwhile the person picks other lines.
  const real = view.addComment.getMockImplementation();
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  view.addComment.mockImplementationOnce(async (...args) => {
    await answered;
    return (real as NonNullable<typeof real>)(...args);
  });
  await view.click('Review.addComment');
  await view.click('pick line 1');
  await act(async () => answer());
  expect(view.addComment).toHaveBeenCalledTimes(1);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const later = await mount({ search: { scope: 'session', file: 'README.md' } });
  await later.click('pick line 1');
  expect(noteOf(later)?.value).toBe('');
  await later.click('pick lines 2-3');
  expect(noteOf(later)?.value).toBe('');
});

it('a comment not added yet is kept for the comparison it was written against, not for the same lines of another (features/session-panel.md)', async () => {
  const first = await mount({ search: { scope: 'session', file: 'README.md' } });
  const noteOf = (view: typeof first) =>
    view.container.querySelector<HTMLTextAreaElement>(
      '[data-testid="review-actions"] form textarea',
    );
  await first.click('pick lines 2-3');
  const note = noteOf(first);
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Join these two lines.'));
  for (const cleanup of cleanups.splice(0)) await cleanup();

  // A run moved the copy: the same file and lines, in another comparison.
  const moved = await mount({
    search: { scope: 'session', file: 'README.md' },
    head: 'd'.repeat(40),
  });
  await moved.click('pick lines 2-3');
  expect(noteOf(moved)?.value).toBe('');
  for (const cleanup of cleanups.splice(0)) await cleanup();

  // Back on the comparison it was written against, it is there.
  const back = await mount({ search: { scope: 'session', file: 'README.md' } });
  await back.click('pick lines 2-3');
  expect(noteOf(back)?.value).toBe('Join these two lines.');
});

it('records the decision from the bar, on the exact comparison', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  await view.click('ReviewBar.approve', area);
  expect(view.writes.decide).toHaveBeenLastCalledWith(session.sessionId, {
    from,
    to,
    decision: 'approved',
    note: '',
  });
  await view.click('ReviewBar.requestChanges', area);
  const note = area.querySelector<HTMLTextAreaElement>('[data-testid="review-request"] textarea');
  if (!note) throw new Error('Missing what to change');
  await act(async () => setValue(note, 'Keep the old name.'));
  await view.click('ReviewBar.recordOnly', area);
  expect(view.writes.decide).toHaveBeenLastCalledWith(session.sessionId, {
    from,
    to,
    decision: 'changes_requested',
    note: 'Keep the old name.',
  });
  expect(area.querySelector('[data-testid="review-request"]')).toBeNull();
  // Deciding is neither applying nor sending.
  expect(view.writes.integrate).not.toHaveBeenCalled();
  expect(view.writes.recordFeedback).not.toHaveBeenCalled();
  expect(view.startAuto).not.toHaveBeenCalled();
});

it('keeps what to change while the request is closed or the review goes, and Escape closes it', async () => {
  const noteOf = (container: HTMLElement) =>
    container.querySelector<HTMLTextAreaElement>('[data-testid="review-request"] textarea');
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  await view.click('ReviewBar.requestChanges');
  expect(document.activeElement).toBe(noteOf(view.container));
  await act(async () =>
    setValue(noteOf(view.container) as HTMLTextAreaElement, 'Keep the old name.'),
  );
  await act(async () =>
    noteOf(view.container)?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(noteOf(view.container)).toBeNull();
  expect(document.activeElement?.textContent).toBe('ReviewBar.requestChanges');
  expect(view.writes.decide).not.toHaveBeenCalled();
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const again = await mount({ search: { scope: 'session', file: 'README.md' } });
  await again.click('ReviewBar.requestChanges');
  expect(noteOf(again.container)?.value).toBe('Keep the old name.');
});

it('says in the decision area that the folder link could not be read, where a finished run would be applied', async () => {
  fixture.folder = { binding: undefined, failed: 'offline' };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  const unrun = await mount({ search: { scope: 'session', file: 'README.md' } });
  expect(
    unrun.container.querySelector('[data-testid="review-actions"]')?.textContent,
  ).not.toContain('Files.folderReadFailed');
  const view = await mount({
    search: { scope: 'session', file: 'README.md' },
    runs: [run('run_a', '2026-11-10T01:00:00Z')],
  });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  expect(area.textContent).toContain('Files.folderReadFailed');
  expect(area.textContent).not.toContain('Review.integrateHeading');
});

it('heads no evidence before there is any, and lists the drafts only in the request', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const evidence = view.container.querySelector<HTMLElement>('[data-testid="review-evidence"]');
  expect(evidence?.querySelector('[data-evidence]')).toBeNull();
  await view.click('pick line 1');
  const note = view.container.querySelector<HTMLTextAreaElement>('form textarea');
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Name the run.'));
  await view.click('Review.addComment');
  expect(view.container.textContent).not.toContain('Name the run.');
  expect(view.container.querySelector('[data-testid="review-summary"]')?.textContent).toContain(
    'ReviewFiles.comments:{"count":1}',
  );
  await view.click('ReviewBar.requestCount:{"count":1}');
  expect(view.container.querySelector('[data-testid="review-request"]')?.textContent).toContain(
    'Name the run.',
  );
});

it('writes a comment above the bar, so opening it never moves the decision', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  const decision = area?.querySelector<HTMLElement>('[data-testid="review-decision"]');
  if (!area || !decision) throw new Error('Missing the decision area');
  expect(decision.getAttribute('aria-label')).toBe('ReviewBar.area');
  const approve = view.button('ReviewBar.approve', decision);
  expect(approve).toBeDefined();
  await view.click('pick line 1');
  const form = area.querySelector('form');
  expect(form).not.toBeNull();
  expect(approve?.isConnected).toBe(true);
  expect(form?.compareDocumentPosition(approve as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // A long path keeps its file name: the form cuts it at the start.
  expect(form?.querySelector('[dir="rtl"]')?.textContent).toBe('README.md');
});

it.each([
  [700, 'below three columns'],
  [1200, 'in three columns'],
])('at %ipx (%s) the decision and sending stay in reach', async (width) => {
  reviewWidth(width);
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  await view.click('pick line 1');
  const note = area.querySelector<HTMLTextAreaElement>('form textarea');
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Name the run.'));
  await view.click('Review.addComment');
  const actions = ['ReviewBar.approve', 'ReviewBar.requestCount:{"count":1}'];
  const evidence = view.container.querySelector('[data-testid="review-evidence"]');
  expect(evidence?.contains(area)).toBe(false);
  for (const label of actions) expect(view.button(label, area)).toBeDefined();
  // Each action exists once.
  for (const label of actions)
    expect(
      [...view.container.querySelectorAll('button')].filter((item) => item.textContent === label),
    ).toHaveLength(1);
});

/** Whether a button draws as the kit's primary, told by the classes primary adds over tertiary. */
function isPrimary(button: HTMLButtonElement | undefined) {
  const classes = (variant: 'primary' | 'tertiary') => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(
      <Button size="compact" variant={variant}>
        label
      </Button>,
    );
    return new Set(host.querySelector('button')?.classList);
  };
  const tertiary = classes('tertiary');
  const marks = [...classes('primary')].filter((name) => !tertiary.has(name));
  if (!button) throw new Error('Missing the button');
  return marks.every((name) => button.classList.contains(name));
}

it('while a comment is being written, adding it is the one primary action', async () => {
  reviewWidth(1200);
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const area = view.container.querySelector<HTMLElement>('[data-testid="review-actions"]');
  if (!area) throw new Error('Missing the decision area');
  const primaries = () =>
    [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .filter((button) => isPrimary(button))
      .map((button) => button.textContent);
  expect(primaries()).toEqual(['ReviewBar.approve']);

  await view.click('pick line 1');
  expect(primaries()).toEqual(['Review.addComment']);
  expect(isPrimary(view.button('ReviewBar.approve', area))).toBe(false);
  // Closing the form gives the decision its emphasis back.
  await view.click('Review.cancel');
  expect(primaries()).toEqual(['ReviewBar.approve']);

  // With a draft waiting, sending it leads; a second comment being written leads over both.
  await view.click('Review.addComment');
  const note = area.querySelector<HTMLTextAreaElement>('form textarea');
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Name the run.'));
  await view.click('Review.addComment');
  expect(primaries()).toEqual(['ReviewBar.requestCount:{"count":1}']);
  await view.click('Review.addComment');
  expect(primaries()).toEqual(['Review.addComment']);
  await view.click('Review.cancel');
  expect(primaries()).toEqual(['ReviewBar.requestCount:{"count":1}']);
});

it('marks only files not left as Corral wrote them, each source in its own words, with a tooltip that names it', async () => {
  const view = await mount({
    search: { scope: 'session' },
    files: ['corral.ts', 'outside.ts', 'mixed.ts', 'unknown.ts', 'formatted.ts'],
    duringCommand: ['formatted.ts'],
    provenance: {
      'outside.ts': 'external_observed',
      'mixed.ts': 'mixed',
      'unknown.ts': 'unknown',
      'formatted.ts': 'mixed',
    },
  });
  const badge = (path: string) =>
    [...(view.fileButton(path)?.querySelectorAll<HTMLElement>('[title]') ?? [])].find((node) =>
      node.textContent?.startsWith('Files.provenanceMark.'),
    );
  expect(badge('corral.ts')).toBeUndefined();
  expect(badge('outside.ts')?.textContent).toBe('Files.provenanceMark.external_observed');
  expect(badge('mixed.ts')?.textContent).toBe('Files.provenanceMark.mixed');
  expect(badge('formatted.ts')?.textContent).toBe('Files.provenanceMark.commandWindow');
  expect(badge('formatted.ts')?.getAttribute('title')).toBe('Files.provenance.commandWindow');
  expect(badge('outside.ts')?.textContent).not.toBe(badge('mixed.ts')?.textContent);
  expect(badge('outside.ts')?.getAttribute('title')).toBe('Files.provenance.external_observed');
  expect(badge('mixed.ts')?.getAttribute('title')).toBe('Files.provenance.mixed');
  expect(badge('unknown.ts')?.textContent).toBe('Files.provenanceMark.unknown');
  expect(badge('unknown.ts')?.getAttribute('title')).toBe('Files.provenance.unknown');
  // The badge sits under the name instead of taking the name's width beside the counts.
  const counts = [...(view.fileButton('outside.ts')?.querySelectorAll('span') ?? [])].find(
    (node) => node.textContent === '+1',
  );
  expect(counts?.parentElement?.contains(badge('outside.ts') ?? null)).toBe(false);
  // No icon stands for where a change came from.
  for (const path of ['corral.ts', 'outside.ts', 'mixed.ts'])
    expect(view.fileButton(path)?.querySelector('svg')).toBeNull();
  // Screen readers still hear every file's source.
  expect(view.fileButton('corral.ts')?.textContent).toContain('Files.provenance.managed_agent');
});

it('opens and closes each file in place below three columns, several at once', async () => {
  reviewWidth(700);
  const files = ['outside.ts', 'corral.ts', 'last.ts'];
  const view = await mount({
    search: { scope: 'session', file: 'outside.ts' },
    files,
    provenance: { 'outside.ts': 'external_observed' },
  });
  const open = () =>
    files.filter((path) => view.fileButton(path)?.getAttribute('aria-expanded') === 'true');
  const diffs = () => view.container.querySelectorAll('nav [data-testid="diff"]').length;
  // The row is the file's only head: it names the file and its source, and holds its tools.
  expect(open()).toEqual(['outside.ts']);
  expect(diffs()).toBe(1);
  expect(view.container.querySelector('[data-testid="file-diff"] h3')).toBeNull();
  expect(view.fileButton('outside.ts')?.textContent).toContain(
    'Files.provenanceMark.external_observed',
  );
  await act(async () => view.fileButton('corral.ts')?.click());
  expect(open()).toEqual(['outside.ts', 'corral.ts']);
  expect(diffs()).toBe(2);
  expect(view.searches.at(-1)).toEqual({ file: 'corral.ts' });
  await act(async () => view.fileButton('outside.ts')?.click());
  expect(open()).toEqual(['corral.ts']);
  // Closing is not choosing: the address stays on the file last opened.
  expect(view.searches.at(-1)).toEqual({ file: 'corral.ts' });
  await act(async () => view.fileButton('corral.ts')?.click());
  expect(open()).toEqual([]);
  expect(diffs()).toBe(0);
  const workspace = fixture.services.workspaces as { fileVersions: ReturnType<typeof vi.fn> };
  workspace.fileVersions.mockRejectedValueOnce(new Error('Comparison no longer available'));
  await act(async () => view.fileButton('outside.ts')?.click());
  expect(view.container.querySelector('nav [role="alert"]')?.textContent).toContain(
    'Comparison no longer available',
  );
  expect(diffs()).toBe(0);
});

const reviewMark = (view: { container: HTMLElement }, path: string) =>
  view.container.querySelector<HTMLButtonElement>(
    `button[aria-label="Files.reviewedFile · ${path}"]`,
  );

it('marking an open file reviewed closes it and opens the next one not reviewed yet', async () => {
  reviewWidth(700);
  const files = ['a.ts', 'b.ts', 'c.ts'];
  const view = await mount({ search: { scope: 'session' }, files });
  const open = () =>
    files.filter((path) => view.fileButton(path)?.getAttribute('aria-expanded') === 'true');
  // A closed file is marked where it is, and nothing opens.
  await act(async () => reviewMark(view, 'b.ts')?.click());
  expect(open()).toEqual(['a.ts']);
  await act(async () => reviewMark(view, 'a.ts')?.click());
  expect(reviewMark(view, 'a.ts')?.getAttribute('aria-pressed')).toBe('true');
  expect(open()).toEqual(['c.ts']);
  await act(async () => reviewMark(view, 'c.ts')?.click());
  expect(open()).toEqual([]);
  // Taking a mark back opens nothing either.
  await act(async () => reviewMark(view, 'a.ts')?.click());
  expect(reviewMark(view, 'a.ts')?.getAttribute('aria-pressed')).toBe('false');
  expect(open()).toEqual([]);
});

it('sums the changes in the head and keeps the search and filters behind one button until there are many files', async () => {
  const view = await mount({ search: { scope: 'session' }, files: ['a.ts', 'b.ts'] });
  expect(view.container.querySelector('[data-testid="review-summary"]')?.textContent).toBe(
    'Files.files:{"count":2}+2−2',
  );
  expect(view.container.querySelector('[data-testid="review-find"]')).toBeNull();
  await openFind(view);
  expect(view.container.querySelector('[data-testid="review-find"] search')).not.toBeNull();
  await openFind(view);
  expect(view.container.querySelector('[data-testid="review-find"]')).toBeNull();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const many = await mount({
    search: { scope: 'session' },
    files: Array.from({ length: 9 }, (_, index) => `${index}.ts`),
  });
  expect(many.container.querySelector('[data-testid="review-find"]')).not.toBeNull();
});

it('shows the shared empty view where there is no diff to read', async () => {
  const none = await mount({ search: { scope: 'session' }, files: [] });
  const empty = none.container.querySelector('[data-testid="no-changes"]');
  expect(empty?.getAttribute('data-slot')).toBe('empty-view');
  expect(empty?.textContent).toContain('Files.nothingChanged');
  expect(none.container.textContent).not.toContain('Files.chooseFile');
});

it('opens with the first changed file of the list, or the file the address names', async () => {
  // Build output is folded below the other files, so the first file shown is `b.ts`.
  const opened = await mount({
    search: { scope: 'session' },
    files: ['dist/out.js', 'b.ts', 'c.ts'],
  });
  const shown = () => opened.container.querySelector('section[aria-label]');
  expect(shown()?.getAttribute('aria-label')).toBe('b.ts');
  expect(shown()?.querySelector('[data-testid="diff"]')).not.toBeNull();
  expect(opened.fileButton('b.ts')?.getAttribute('aria-current')).toBe('true');
  expect(opened.container.textContent).not.toContain('Files.chooseFile');
  // Opening it is not a choice the address records.
  expect(opened.searches).toEqual([]);
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const named = await mount({
    search: { scope: 'session', file: 'c.ts' },
    files: ['dist/out.js', 'b.ts', 'c.ts'],
  });
  expect(named.container.querySelector('section[aria-label]')?.getAttribute('aria-label')).toBe(
    'c.ts',
  );
  expect(named.fileButton('c.ts')?.getAttribute('aria-current')).toBe('true');
});

it('offers no decision on a comparison with no changed files', async () => {
  for (const width of [1200, 600]) {
    reviewWidth(width);
    const view = await mount({ search: { scope: 'session' }, files: [] });
    expect(view.container.querySelector('[data-testid="review-actions"] button')).toBeNull();
    expect(view.button('ReviewBar.approve')).toBeUndefined();
    expect(view.button('ReviewBar.requestChanges')).toBeUndefined();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }
  // With a change to judge, both decisions are there.
  const changed = await mount({ search: { scope: 'session' }, files: ['a.ts'] });
  expect(changed.button('ReviewBar.approve')).toBeDefined();
  expect(changed.button('ReviewBar.requestChanges')).toBeDefined();
});

it('reads the changes again when shown again or when a run moves, keeping the place when nothing changed', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  const reads = () => view.changes.changes.mock.calls.length;
  // A comment being written on the selected file, and the file's row as it is now.
  await view.click('pick line 1');
  const note = view.container.querySelector<HTMLTextAreaElement>('form textarea');
  if (!note) throw new Error('Missing the comment field');
  await act(async () => setValue(note, 'Keep this draft.'));
  const row = view.fileButton('README.md');

  // Hidden and shown again with nothing changed: read again, and nothing moves.
  const before = reads();
  await view.host({ shown: false });
  expect(reads()).toBe(before);
  await view.host({ shown: true });
  expect(reads()).toBe(before + 1);
  expect(view.fileButton('README.md')).toBe(row);
  expect(view.container.querySelector<HTMLTextAreaElement>('form textarea')?.value).toBe(
    'Keep this draft.',
  );
  // Any other refresh (a working copy event) keeps the draft too.
  await act(async () => window.dispatchEvent(new Event('corral:workspace-changed')));
  await act(async () => {});
  expect(view.container.querySelector<HTMLTextAreaElement>('form textarea')?.value).toBe(
    'Keep this draft.',
  );

  // A run of the session changes the copy while the view is open: the list follows.
  view.copy.files = ['README.md', 'notes.md'];
  view.copy.to = 'd'.repeat(40);
  await view.host({ shown: true, copyChanged: 'run_1:succeeded' });
  expect(view.fileButton('notes.md')).toBeDefined();

  // Changed while hidden: showing the view again lists it.
  await view.host({ shown: false, copyChanged: 'run_1:succeeded' });
  view.copy.files = ['README.md', 'notes.md', 'later.md'];
  view.copy.to = 'c'.repeat(40);
  await view.host({ shown: true, copyChanged: 'run_1:succeeded' });
  expect(view.fileButton('later.md')).toBeDefined();
});

it('a replacement suggestion is only a comment: it never writes a file or applies anything', async () => {
  const view = await mount({ search: { scope: 'session', file: 'README.md' } });
  await view.click('pick line 1');
  // The kind is chosen in the form: comment, suggested deletion or suggested replacement.
  const kind = view.container.querySelector<HTMLSelectElement>(
    'form select[aria-label="Review.kindLabel"]',
  );
  expect([...(kind?.options ?? [])].map((option) => option.textContent)).toEqual([
    'Review.kindComment',
    'Review.kindDelete',
    'Review.kindReplace',
  ]);
  await act(async () => {
    if (!kind) throw new Error('Missing the comment kind');
    kind.value = 'replace';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(kind?.value).toBe('replace');
  const replacement = view.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Review.replaceWith"]',
  );
  expect(replacement?.value).toBe('new line');
  await act(async () => {
    if (replacement) setValue(replacement, 'newer line');
  });
  const add = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Review.addComment',
  );
  await act(async () => add?.click());

  expect(view.addComment).toHaveBeenCalledTimes(1);
  const comment = view.addComment.mock.calls[0]?.[1];
  expect(comment).toMatchObject({ path: 'README.md', from, to, quote: 'new line', side: 'after' });
  expect(parseCommentBody(comment?.body ?? '')).toEqual({
    kind: 'replace',
    original: 'new line',
    replacement: 'newer line',
    note: '',
  });
  for (const write of Object.values(view.writes)) expect(write).not.toHaveBeenCalled();
  expect(view.startAuto).not.toHaveBeenCalled();
  // The new draft reads back as a suggestion, not as raw markers.
  await view.click('ReviewBar.requestCount:{"count":1}');
  expect(view.container.textContent).toContain('Review.kinds.replace');
  expect(view.container.textContent).not.toContain('Suggested replacement:');
});

const conversationRanges = (view: { scope: () => HTMLSelectElement | null }) =>
  [...(view.scope()?.options ?? [])].filter(
    (option) => option.dataset.group === 'ReviewScope.conversation',
  );

it('an existing review address keeps its run and file, and names the run by number', async () => {
  const view = await mount({
    search: { scope: 'run', runId: 'run_b', file: 'b.ts' },
    files: ['a.ts', 'b.ts'],
    runs: [run('run_b', '2026-11-10T02:00:00Z'), run('run_a', '2026-11-10T01:00:00Z')],
  });
  expect(view.scope()?.value).toBe('run:run_b');
  // Only the chosen run is a range to pick; the others are reached from their groups or the
  // conversation (features/review-run-groups.md).
  const labels = conversationRanges(view).map((option) => option.textContent);
  expect(labels).toEqual(['Files.scopes.session', 'Workbench.runNumber:{"number":2}']);
  expect(labels.join()).not.toContain('run_b');
  expect(view.fileButton('b.ts')?.getAttribute('aria-current')).toBe('true');
  expect(view.fileButton('a.ts')?.getAttribute('aria-current')).toBeNull();
});

it.each(['checkout.ts', 'cart.ts'])(
  'keeps the past check with its run and selects the current %s on View all changes',
  async (path) => {
    const view = await mount({
      search: { scope: 'run', runId: 'run_a', file: 'checkout.ts' },
      opening: {
        sessionId: session.sessionId,
        notice: 'changed',
        runId: 'run_a',
        from,
        to,
        checks: [bundleCheck('checkout check', 'pass', { tree: to })],
        checkQueue: [],
        criteria: resultBundle().criteria,
      },
      files: ['checkout.ts'],
      runs: [run('run_a', date)],
    });
    const status = () => view.container.querySelector('[role="status"]');
    expect(status()?.textContent).toBe('ReviewScope.opening.changed');
    expect(
      view.container.querySelector('[data-testid="run-result-checks"]')?.textContent,
    ).toContain('checkout check');
    expect(view.container.querySelector('[data-testid="apply-original"]')).toBeNull();
    view.copy.files = path === 'checkout.ts' ? ['cart.ts', path] : [path];
    view.copy.to = 'c'.repeat(40);
    await view.click('ReviewBar.openWhole');
    expect(view.scope()?.value).toBe('session');
    expect(view.fileButton(path)?.getAttribute('aria-current')).toBe('true');
    expect(view.container.textContent).not.toContain('ReviewScope.opening.changed');
    expect(view.container.textContent).not.toContain('checkout check');
  },
);

it('opens and scrolls to an old criterion once per visit, even as the workspace refreshes', async () => {
  const scroll = Element.prototype.scrollIntoView;
  const brought: string[] = [];
  Element.prototype.scrollIntoView = function () {
    if (this.getAttribute('aria-current') === 'true') brought.push(this.textContent ?? '');
  };
  cleanups.push(async () => {
    Element.prototype.scrollIntoView = scroll;
  });
  const opening: ReviewOpening = {
    sessionId: session.sessionId,
    notice: 'changed',
    runId: 'run_a',
    from,
    to,
    checks: [],
    checkQueue: [],
    criterion: { runId: 'run_a', versionId: 'old', number: 1, criterion: 1 },
    criteria: {
      versionId: 'old',
      candidateVersionId: null,
      latestVerdict: null,
      rows: [
        { index: 1, text: 'Checkout', reviewFindings: [], counterFindings: [], linkedChecks: [] },
      ],
    },
  };
  const view = await mount({
    search: { scope: 'run', runId: 'run_a' },
    opening,
    runs: [run('run_a', date)],
  });
  const head = () =>
    view.container.querySelector<HTMLButtonElement>(
      '[data-evidence="criteria"] button[aria-expanded]',
    );
  const first = brought.filter((text) => text.includes('Checkout'));
  expect(first.length).toBeGreaterThan(0);
  await act(async () => head()?.click());
  expect(head()?.getAttribute('aria-expanded')).toBe('false');
  await view.host({ shown: true, copyChanged: 'after save' });
  expect(head()?.getAttribute('aria-expanded')).toBe('false');
  expect(brought.filter((text) => text.includes('Checkout'))).toEqual(first);
  await view.host({ shown: true, copyChanged: 'after save', opening: { ...opening } });
  expect(head()?.getAttribute('aria-expanded')).toBe('true');
  expect(brought.filter((text) => text.includes('Checkout'))).toEqual([...first, ...first]);
});

it('shows what the agent ran beside that run only, not beside the whole conversation', async () => {
  const opening: ReviewOpening = {
    sessionId: session.sessionId,
    notice: 'changed',
    runId: 'run_a',
    from,
    to,
    checks: [],
    checkQueue: [],
    criteria: { versionId: null, candidateVersionId: null, latestVerdict: null, rows: [] },
    observedCommands: [
      {
        operationId: 'operation_1',
        outcome: 'exited',
        exitCode: 0,
        signal: null,
        durationMs: 10,
        endedAt: date,
        changedDuring: false,
        differsFromEnd: false,
        display: 'pnpm run test',
        cwd: '.',
        kind: 'test',
        earlier: [],
        truncated: false,
      },
    ],
  };
  const shown = async (search: ReviewSearch, given: ReviewOpening) => {
    const view = await mount({ search, opening: given, runs: [run('run_a', date)] });
    return view.container.querySelectorAll('[data-evidence="commands"] [data-testid="run-command"]')
      .length;
  };
  expect(await shown({ scope: 'run', runId: 'run_a' }, opening)).toBe(1);
  expect(await shown({ scope: 'run', runId: 'run_a' }, { ...opening, to: 'c'.repeat(40) })).toBe(0);
  expect(await shown({ scope: 'session' }, opening)).toBe(0);
});

it('clears the former file when View all changes has no files left', async () => {
  const view = await mount({
    search: { scope: 'run', runId: 'run_a', file: 'checkout.ts' },
    files: ['checkout.ts'],
    runs: [run('run_a', date)],
  });
  view.copy.files = [];
  view.copy.to = from;
  await view.click('ReviewBar.openWhole');
  expect(view.container.querySelector('[data-testid="no-changes"]')?.textContent).toContain(
    'Files.nothingChanged',
  );
  expect(view.container.querySelector('[data-testid="file-diff"]')).toBeNull();
});

it('explains a missing worktree when an answer opened the embedded review', async () => {
  const view = await mount({
    search: { scope: 'session' },
    opening: { sessionId: session.sessionId, notice: 'unknown', criteriaUnavailable: true },
    noCopy: true,
    embedded: true,
    runs: [run('run_a', date)],
  });
  expect(view.container.querySelector('[role="status"]')?.textContent).toContain(
    'Files.noCopyTitle',
  );
  expect(view.container.textContent).toContain('ReviewEvidence.criteriaUnavailableEmpty');
});

it('only names a missing worktree once in standalone review', async () => {
  const view = await mount({
    search: { scope: 'session' },
    opening: { sessionId: session.sessionId, notice: 'unknown' },
    noCopy: true,
  });
  expect(view.container.textContent?.match(/Files\.noCopyTitle/g)).toHaveLength(1);
});

it('leaves an unrelated replacement file closed until a person chooses it', async () => {
  reviewWidth(473);
  const view = await mount({
    search: { scope: 'session' },
    opening: { sessionId: session.sessionId, notice: 'replaced' },
    files: ['cart.ts'],
  });
  const row = view.fileButton('cart.ts');
  expect(row?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => row?.click());
  expect(row?.getAttribute('aria-expanded')).toBe('true');
  expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull();
  await view.host({
    shown: true,
    opening: { sessionId: session.sessionId, notice: 'replaced' },
  });
  expect(view.fileButton('cart.ts')?.getAttribute('aria-expanded')).toBe('false');
});

it.each(['replaced', 'unknown'] as const)(
  'uses a fresh current plan when the answer cannot be compared (%s)',
  async (notice) => {
    fixture.folder = { binding: { isGit: true }, failed: null };
    cleanups.push(async () => {
      fixture.folder = { binding: null };
    });
    const plan = vi.fn(async (_sessionId: string, runId?: string) => {
      if (runId)
        throw new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason: 'copy_changed' });
      return {
        ...wholeCopyPlan([planFile('cart.ts')]),
        copyTree: to,
        scope: { kind: 'whole_copy' },
      };
    });
    const view = await mount({
      search: { scope: 'session' },
      opening: { sessionId: session.sessionId, notice },
      files: ['cart.ts'],
      runs: [run('run_a', date)],
      gitBrowse: {
        runResultBundle: async () =>
          resultBundle({ changes: { kind: 'unavailable', reason: 'snapshot_missing' } }),
        wholeCopyPlan: plan,
      },
    });
    expect(
      view.container.querySelector<HTMLButtonElement>('[data-testid="apply-original"]')?.disabled,
    ).toBe(false);
    expect(plan).not.toHaveBeenCalledWith(session.sessionId, 'run_a');
    expect(view.fileButton('cart.ts')?.getAttribute('aria-current')).toBeNull();
    expect(view.container.querySelector('[data-testid="diff"]')).toBeNull();
  },
);

it('reads the new plan when reopening the same review after an external edit', async () => {
  fixture.folder = { binding: { isGit: true }, failed: null };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  const opening = { sessionId: session.sessionId, notice: 'replaced' } as const;
  const plan = vi.fn().mockResolvedValueOnce({
    ...wholeCopyPlan([planFile('cart.ts')]),
    copyTree: to,
    scope: { kind: 'whole_copy' },
  });
  const view = await mount({
    search: { scope: 'session' },
    opening,
    files: ['cart.ts'],
    gitBrowse: { wholeCopyPlan: plan },
  });
  view.copy.to = 'c'.repeat(40);
  view.copy.files.push('other.ts');
  plan.mockResolvedValueOnce({
    ...wholeCopyPlan([planFile('cart.ts'), planFile('other.ts')], 'c'),
    copyTree: view.copy.to,
    scope: { kind: 'whole_copy' },
  });
  await view.host({ shown: true, opening: { ...opening } });
  expect(view.fileButton('other.ts')).toBeDefined();
  expect(view.container.querySelector('[data-testid="apply-original"]')?.textContent).toBe(
    'ReviewBar.apply:{"count":2}',
  );
});

it.each(['stay', 'move'] as const)(
  'rechecks conflicting reads before any apply and respects focus while waiting (%s)',
  async (focus) => {
    fixture.folder = { binding: { isGit: true }, failed: null };
    cleanups.push(async () => {
      fixture.folder = { binding: null };
    });
    const fresh = 'c'.repeat(40);
    const plan = vi.fn(async () => ({ ...wholeCopyPlan([planFile('cart.ts')]), copyTree: fresh }));
    const view = await mount({
      search: { scope: 'session' },
      files: ['cart.ts'],
      gitBrowse: { wholeCopyPlan: plan },
    });
    const apply = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="apply-original"]');
    expect(apply()?.disabled).toBe(true);
    expect(view.container.textContent).toContain('RunResult.planMismatch');
    expect(view.container.textContent).not.toContain('RunResult.planChanged');
    const check = view.button('RunResult.checkAgain');
    const held = Promise.withResolvers<unknown>();
    view.changes.changes.mockReturnValueOnce(held.promise);
    check?.focus();
    await view.click('RunResult.checkAgain');
    expect(view.button('RunResult.checkAgain')?.disabled).toBe(true);
    expect(view.container.textContent).not.toContain('RunResult.planMismatch');
    expect(apply()?.disabled).toBe(true);
    if (focus === 'move') view.scope()?.focus();
    await act(async () =>
      held.resolve({ from, to: fresh, files: [file('cart.ts')], unavailable: null }),
    );
    expect(view.button('RunResult.checkAgain')).toBeUndefined();
    expect(apply()?.disabled).toBe(false);
    expect(document.activeElement).toBe(focus === 'stay' ? apply() : view.scope());
  },
);

it('holds a refreshed apply plan until the visible comparison catches up after a refusal', async () => {
  fixture.folder = { binding: { isGit: true }, failed: null };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  const fresh = 'c'.repeat(40);
  const row = planFile('cart.ts');
  const plan = vi
    .fn()
    .mockResolvedValueOnce({ ...wholeCopyPlan([row]), copyTree: to })
    .mockResolvedValue({ ...wholeCopyPlan([row], 'c'), copyTree: fresh });
  const apply = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason: 'copy_changed' }),
    );
  const view = await mount({
    search: { scope: 'session' },
    files: ['cart.ts'],
    runs: [run('run_2', date)],
    gitBrowse: {
      wholeCopyPlan: plan,
      applyWholeCopy: apply,
      runResultBundle: async () => resultBundle(),
    },
  });
  const button = () =>
    view.container.querySelector<HTMLButtonElement>('[data-testid="apply-original"]');
  const held = Promise.withResolvers<unknown>();
  view.changes.changes.mockReturnValueOnce(held.promise);
  await act(async () => button()?.click());
  expect(apply).toHaveBeenCalledTimes(1);
  expect(view.container.textContent).toContain('RunResult.planChanged');
  expect(view.button('RunResult.checkAgain')).toBeUndefined();
  expect(button()?.disabled).toBe(true);
  await act(async () => button()?.click());
  expect(apply).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve({ from, to, files: [file('cart.ts')], unavailable: null }));
  expect(view.container.textContent).toContain('RunResult.planMismatch');
  expect(view.container.textContent).not.toContain('RunResult.planChanged');
  expect(button()?.disabled).toBe(true);
  view.copy.to = fresh;
  await view.click('RunResult.checkAgain');
  expect(apply).toHaveBeenCalledTimes(1);
  const workspace = fixture.services.workspaces as { fileVersions: ReturnType<typeof vi.fn> };
  expect(workspace.fileVersions).toHaveBeenLastCalledWith(
    session.sessionId,
    from,
    fresh,
    'cart.ts',
  );
  expect(button()?.disabled).toBe(false);
  await act(async () => button()?.click());
  expect(apply.mock.calls.map(([, command]) => command.copyTree)).toEqual([to, fresh]);
  expect(apply.mock.calls[0]?.[1].operationId).not.toBe(apply.mock.calls[1]?.[1].operationId);
});

it('offers no run as a range while the whole conversation is compared', async () => {
  const view = await mount({
    search: { scope: 'session' },
    runs: [run('run_b', '2026-11-10T02:00:00Z'), run('run_a', '2026-11-10T01:00:00Z')],
  });
  expect(conversationRanges(view).map((option) => option.value)).toEqual(['session']);
});

it('offers "since last read" only once the copy has been marked read', async () => {
  const unread = await mount({ search: { scope: 'session' } });
  expect([...(unread.scope()?.options ?? [])].map((option) => option.value)).toEqual(['session']);
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const read = await mount({ search: { scope: 'session' }, reviewed: true });
  expect([...(read.scope()?.options ?? [])].map((option) => option.value)).toEqual([
    'session',
    'review',
  ]);
});

it('moves between files with the list and the brace keys, stopping at the ends', async () => {
  const view = await mount({ search: { scope: 'session' }, files: ['a.ts', 'b.ts', 'c.ts'] });
  // The list is the way between files; its head has no previous/next file arrows of its own.
  const arrows = [...view.container.querySelectorAll('nav button')].filter((button) =>
    ['Review.nextFile', 'Review.previousFile'].includes(button.getAttribute('aria-label') ?? ''),
  );
  expect(arrows).toHaveLength(0);
  const press = async (key: string, target: Element) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
    });
  // The review opens on the first file, so the next one is the second.
  const first = view.fileButton('a.ts');
  if (!first) throw new Error('Missing file row');
  expect(first.getAttribute('aria-current')).toBe('true');
  await press('}', first);
  expect(view.searches.at(-1)).toEqual({ file: 'b.ts' });
  expect(document.activeElement).toBe(view.fileButton('b.ts'));
  await press('}', document.activeElement as Element);
  expect(view.searches.at(-1)).toEqual({ file: 'c.ts' });
  expect(document.activeElement).toBe(view.fileButton('c.ts'));
  const count = view.searches.length;
  await press('}', document.activeElement as Element);
  expect(view.searches).toHaveLength(count);
  // A text field keeps its keys.
  await openFind(view);
  const filter = view.container.querySelector('input[aria-label="Files.filterSearch"]');
  if (!filter) throw new Error('Missing file filter');
  await press('{', filter);
  expect(view.searches).toHaveLength(count);
  await press('{', document.activeElement as Element);
  expect(view.searches.at(-1)).toEqual({ file: 'b.ts' });
});

it('marks a sent comment whose quoted range changed in the current comparison', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const earlier = (commentId: string, quote: string): ReviewCommentView => ({
    commentId,
    from: 'a'.repeat(40),
    to: 'b'.repeat(40),
    path: 'README.md',
    side: 'after',
    startLine: 1,
    endLine: 1,
    quote,
    body: commentId,
    state: 'submitted',
    batchId: 'batch',
    createdAt: date,
  });
  const fileVersions = vi.fn(async () => ({
    path: 'README.md',
    before: { kind: 'text', text: '' },
    after: { kind: 'text', text: '# Title\nbody' },
  }));
  fixture.services = { mode: 'server', workspaces: { fileVersions } };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        {
          <CommentsPanel
            session={session}
            runs={[]}
            comments={[
              earlier('comment_moved', '# Setup'),
              earlier('comment_same', '# Title'),
              { ...earlier('comment_draft', '# Setup\nintro'), endLine: 2, state: 'draft' },
            ]}
            current={{ from, to, unavailable: null, files: [] }}
            onChange={async () => {}}
          />
        }
      </IntlProvider>,
    ),
  );
  await act(async () => {});
  expect(fileVersions).toHaveBeenCalledWith(session.sessionId, from, to, 'README.md');
  const item = (id: string) =>
    [...container.querySelectorAll('li')].find((li) => li.textContent?.includes(id));
  expect(item('comment_moved')?.textContent).toContain('Review.rangeChanged');
  expect(item('comment_same')?.textContent).not.toContain('Review.rangeChanged');
  const draft = container.querySelector('[data-comment="comment_draft"]');
  expect(draft?.textContent).toContain('README.md:1–2');
  expect(draft?.textContent).toContain('Review.rangeChanged');
  expect(draft?.textContent).toContain('comment_draft');
  // The pinned quote and the existing state stay.
  expect(item('comment_moved')?.querySelector('blockquote')?.textContent).toBe('# Setup');
  expect(item('comment_moved')?.textContent).toContain('Review.commentState.submitted');
});

// features/review-run-groups.md: the whole-conversation list grouped by the run a file changed
// during.
const twoRuns = {
  files: ['a.ts', 'b.ts', 'c.ts'],
  runs: [run('run_b', '2026-11-10T02:00:00Z'), run('run_a', '2026-11-10T01:00:00Z')],
  runOrder: ['run_a', 'run_b'],
  groups: {
    'a.ts': { runs: ['run_a'] },
    'b.ts': { runs: ['run_a', 'run_b'] },
    'c.ts': { outside: true },
  },
};
const groupsShown = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('nav [data-review-group]')].map((group) => [
    group.querySelector('h4')?.textContent,
    [...group.querySelectorAll<HTMLElement>('[data-review-file]')].map(
      (row) => row.dataset.reviewFile,
    ),
  ]);
const rowsOf = (container: HTMLElement, path: string) => [
  ...container.querySelectorAll<HTMLButtonElement>(`nav button[data-review-file="${path}"]`),
];

it('groups the whole conversation by run, newest first, with what changed outside any run last', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  expect(view.changes.changes).toHaveBeenLastCalledWith(
    session.sessionId,
    { kind: 'session' },
    'run',
  );
  expect(groupsShown(view.container)).toEqual([
    ['Workbench.runNumber:{"number":2}1Files.files:{"count":1}', ['b.ts']],
    ['Workbench.runNumber:{"number":1}2Files.files:{"count":2}', ['a.ts', 'b.ts']],
    ['Files.outsideRuns1Files.files:{"count":1}', ['c.ts']],
  ]);
  // The head counts files, not rows: b.ts is one file in two groups.
  expect(view.container.querySelector('[data-testid="review-summary"] h3')?.textContent).toBe(
    'Files.files:{"count":3}',
  );
});

it('keeps the file open in a narrow review when View all changes groups the same path by run', async () => {
  reviewWidth(473);
  const view = await mount({
    ...twoRuns,
    search: { scope: 'run', runId: 'run_a', file: 'b.ts' },
  });
  const expanded = () =>
    rowsOf(view.container, 'b.ts').map((row) => row.getAttribute('aria-expanded'));
  expect(expanded()).toEqual(['true']);
  await view.click('ReviewBar.openWhole');
  expect(expanded()).toEqual(['true', 'false']);
  expect(view.container.querySelectorAll('nav [data-testid="diff"]')).toHaveLength(1);
});

it('opens on the first row as shown, and a file in two groups is one file whichever row is picked', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  const rows = rowsOf(view.container, 'b.ts');
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual(['true', 'true']);
  expect(rowsOf(view.container, 'a.ts')[0]?.getAttribute('aria-current')).toBeNull();
  await act(async () => rowsOf(view.container, 'a.ts')[0]?.click());
  await act(async () => rows[1]?.click());
  expect(view.searches.at(-1)).toEqual({ file: 'b.ts' });
  expect(view.searches.every((patch) => !('scope' in patch))).toBe(true);
});

it('the brace keys pass each file once in the order shown, although a file has two rows', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  const press = async (key: string) =>
    act(async () => {
      (document.activeElement ?? view.container).dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }),
      );
    });
  rowsOf(view.container, 'b.ts')[0]?.focus();
  await press('}');
  expect(view.searches.at(-1)).toEqual({ file: 'a.ts' });
  await press('}');
  expect(view.searches.at(-1)).toEqual({ file: 'c.ts' });
  const count = view.searches.length;
  await press('}');
  expect(view.searches).toHaveLength(count);
  await press('{');
  await press('{');
  expect(view.searches.at(-1)).toEqual({ file: 'b.ts' });
  expect(document.activeElement).toBe(rowsOf(view.container, 'b.ts')[0]);
});

const compareButton = (container: HTMLElement, runId: string) =>
  container.querySelector<HTMLButtonElement>(
    `nav [data-review-group="${runId}"] button[aria-label^="Files.compareRun"]`,
  );

it("a run group's compare button opens that run's comparison, and that range is not grouped", async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  const compare = compareButton(view.container, 'run_a');
  expect(compare?.getAttribute('aria-label')).toBe(
    'Files.compareRunNamed:{"run":"Workbench.runNumber:{\\"number\\":1}"}',
  );
  // The head is a label: nothing in it is pressed, and what changed outside runs has no button.
  expect(view.container.querySelector('nav h4 button')).toBeNull();
  expect(compare?.closest('h4')).toBeNull();
  expect(compareButton(view.container, 'outside')).toBeNull();
  await act(async () => compare?.click());
  await act(async () => {});
  expect(view.searches.at(-1)).toEqual({ scope: 'run', runId: 'run_a', file: undefined });
  expect(view.changes.changes).toHaveBeenLastCalledWith(session.sessionId, {
    kind: 'run',
    runId: 'run_a',
  });
  expect(groupsShown(view.container)).toEqual([]);
  expect(view.scope()?.value).toBe('run:run_a');
});

const rowName = (row: HTMLElement | undefined) => row?.querySelector('.sr-only')?.textContent;

it('a file in more than one group shows no status or line counts on its rows; one in a single group does', async () => {
  const view = await mount({
    search: { scope: 'session' },
    ...twoRuns,
    statuses: { 'a.ts': 'added', 'b.ts': 'added' },
  });
  const [inSecond, inFirst] = rowsOf(view.container, 'b.ts');
  for (const row of [inSecond, inFirst]) {
    expect(rowName(row)).toBe('b.ts \u00b7 Files.provenance.managed_agent');
    expect(row?.querySelector('[title="Files.status.added"]')).toBeNull();
    expect(row?.textContent).not.toContain('+1');
  }
  const single = rowsOf(view.container, 'a.ts')[0];
  expect(rowName(single)).toBe(
    'a.ts \u00b7 Files.status.added \u00b7 +1 \u22121 \u00b7 Files.provenance.managed_agent',
  );
  expect(single?.querySelector('[title="Files.status.added"]')?.textContent).toBe('A');
  // Counted from the answer, not from the groups left on screen by a filter.
  await openFind(view);
  const filter = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="Files.filterSearch"]',
  );
  if (!filter) throw new Error('Missing file filter');
  await act(async () => setValue(filter, 'b.ts'));
  expect(rowsOf(view.container, 'b.ts').map(rowName)).toEqual([
    'b.ts \u00b7 Files.provenance.managed_agent',
    'b.ts \u00b7 Files.provenance.managed_agent',
  ]);
});

it('the kind filter goes by the whole-conversation status, shown on the row or not', async () => {
  const view = await mount({
    search: { scope: 'session' },
    ...twoRuns,
    statuses: { 'b.ts': 'added' },
  });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  await openFind(view);
  const trigger = view.container.querySelector<HTMLButtonElement>(
    'nav button[aria-label="Files.filterFiles"]',
  );
  await act(async () => {
    trigger?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    trigger?.click();
  });
  let added: HTMLElement | undefined;
  await vi.waitFor(() => {
    added = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
      (item.getAttribute('aria-label') ?? item.textContent ?? '').includes('Files.status.added'),
    );
    expect(added).toBeDefined();
  });
  await act(async () => added?.click());
  expect(groupsShown(view.container).map(([, rows]) => rows)).toEqual([['b.ts'], ['b.ts']]);
});

it('a generated file listed once in its folded group keeps its status and line counts', async () => {
  const view = await mount({
    search: { scope: 'session' },
    ...twoRuns,
    files: [...twoRuns.files, 'pnpm-lock.yaml'],
    groups: { ...twoRuns.groups, 'pnpm-lock.yaml': { runs: ['run_a', 'run_b'] } },
  });
  expect(rowName(rowsOf(view.container, 'pnpm-lock.yaml')[0])).toBe(
    'pnpm-lock.yaml \u00b7 Files.status.modified \u00b7 +1 \u22121 \u00b7 Files.provenance.managed_agent',
  );
});

it('keeps a list whose files all changed during one run flat', async () => {
  const view = await mount({
    search: { scope: 'session' },
    files: ['a.ts', 'b.ts'],
    runs: [run('run_a', '2026-11-10T01:00:00Z')],
    runOrder: ['run_a'],
    groups: { 'a.ts': { runs: ['run_a'] }, 'b.ts': { runs: ['run_a'] } },
  });
  expect(groupsShown(view.container)).toEqual([]);
  expect(view.fileButton('a.ts')?.getAttribute('aria-current')).toBe('true');
  expect(view.fileButton('b.ts')).toBeDefined();
});

it('filters rows inside the groups and hides a group left without rows', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  await openFind(view);
  const filter = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="Files.filterSearch"]',
  );
  if (!filter) throw new Error('Missing file filter');
  await act(async () => setValue(filter, 'b.ts'));
  expect(groupsShown(view.container).map(([, rows]) => rows)).toEqual([['b.ts'], ['b.ts']]);
  await act(async () => setValue(filter, 'c.ts'));
  expect(groupsShown(view.container)).toEqual([
    ['Files.outsideRuns1Files.files:{"count":1}', ['c.ts']],
  ]);
});

it('leaves generated and lock files in their one folded group, outside the run groups', async () => {
  const view = await mount({
    search: { scope: 'session' },
    ...twoRuns,
    files: [...twoRuns.files, 'pnpm-lock.yaml'],
    groups: { ...twoRuns.groups, 'pnpm-lock.yaml': { runs: ['run_a', 'run_b'] } },
  });
  expect(groupsShown(view.container).flatMap(([, rows]) => rows)).not.toContain('pnpm-lock.yaml');
  expect(rowsOf(view.container, 'pnpm-lock.yaml')).toHaveLength(1);
  expect(rowsOf(view.container, 'pnpm-lock.yaml')[0]?.closest('details')).not.toBeNull();
});

it('a run not yet in the run list still heads its group, without a number', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns, runs: [] });
  expect(compareButton(view.container, 'run_a')?.getAttribute('aria-label')).toBe(
    'Files.compareRun',
  );
  expect(groupsShown(view.container).map(([head]) => head)).toEqual([
    'Files.run1Files.files:{"count":1}',
    'Files.run2Files.files:{"count":2}',
    'Files.outsideRuns1Files.files:{"count":1}',
  ]);
});

it('regroups when a new answer moves a file to another group', async () => {
  const view = await mount({ search: { scope: 'session' }, ...twoRuns });
  view.copy.groups = { ...twoRuns.groups, 'c.ts': { runs: ['run_b'] } };
  await view.host({ shown: true, copyChanged: 'run_b:succeeded' });
  expect(groupsShown(view.container).map(([, rows]) => rows)).toEqual([
    ['b.ts', 'c.ts'],
    ['a.ts', 'b.ts'],
  ]);
});

it('a search jump in the raw view shows the side it found and marks the line', async () => {
  reviewWidth(1280);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const scrolled = vi.fn();
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrolled;
  cleanups.push(async () => {
    Element.prototype.scrollIntoView = scroll;
  });
  const view = await mount();
  await openFind(view);
  const input = view.container.querySelector<HTMLInputElement>('search input');
  if (!input) throw new Error('Missing comparison search');
  await act(async () => setValue(input, 'old'));
  await act(async () => input.form?.requestSubmit());
  await act(async () => {});
  const match = view.container.querySelector<HTMLButtonElement>(
    '[data-testid="comparison-search-match"]',
  );
  await act(async () => match?.click());
  await act(async () => {});
  await view.click('Files.raw');
  const line = view.container.querySelector('[data-testid="raw-jump-line"]');
  expect(line?.textContent).toBe('old second');
  expect(line?.closest('pre')?.textContent).toBe('old line\nold second\nold third\n');
  expect(scrolled.mock.contexts).toContain(line);
});

it('a raw jump finds lines that end in a lone carriage return and downloads the side it shows', async () => {
  reviewWidth(1280);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  const blobs: Blob[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return 'blob:download';
  };
  URL.revokeObjectURL = () => {};
  const anchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = () => {};
  cleanups.push(async () => {
    Element.prototype.scrollIntoView = scroll;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    HTMLAnchorElement.prototype.click = anchorClick;
  });
  const base = 'old line\rold second\rold third\r';
  const view = await mount({ base });
  await openFind(view);
  const input = view.container.querySelector<HTMLInputElement>('search input');
  if (!input) throw new Error('Missing comparison search');
  await act(async () => setValue(input, 'old'));
  await act(async () => input.form?.requestSubmit());
  await act(async () => {});
  const match = view.container.querySelector<HTMLButtonElement>(
    '[data-testid="comparison-search-match"]',
  );
  await act(async () => match?.click());
  await act(async () => {});
  await view.click('Files.raw');
  const line = view.container.querySelector('[data-testid="raw-jump-line"]');
  expect(line?.textContent).toBe('old second');
  expect(line?.closest('pre')?.textContent).toBe(base);
  await view.click('Files.downloadFile');
  expect(await blobs.at(-1)?.text()).toBe(base);
});

const foldsShown = (container: HTMLElement) =>
  [...container.querySelectorAll('nav details')].map((fold) => [
    fold.querySelector('summary')?.textContent,
    [...fold.querySelectorAll<HTMLElement>('button[data-review-file]')].map(
      (row) => row.dataset.reviewFile,
    ),
  ]);

it('folds the files a command pulled in under their own count, before the generated files, and hides none', async () => {
  const view = await mount({
    search: { scope: 'session' },
    files: ['a.ts', 'dist/out.js', 'pnpm-lock.yaml', 'up/one.ts', 'up/two.ts'],
    provenance: {
      'pnpm-lock.yaml': 'pulled_in',
      'up/one.ts': 'pulled_in',
      'up/two.ts': 'pulled_in',
    },
  });
  expect(foldsShown(view.container)).toEqual([
    ['Files.pulledIn:{"count":3}', ['pnpm-lock.yaml', 'up/one.ts', 'up/two.ts']],
    ['Files.generatedGroup:{"count":1}', ['dist/out.js']],
  ]);
  expect(view.container.querySelector('section[aria-label]')?.getAttribute('aria-label')).toBe(
    'a.ts',
  );
  const row = view.fileButton('up/one.ts');
  expect(row?.textContent).toContain('Files.provenance.pulled_in');
  expect(row?.querySelector('[title="Files.provenance.pulled_in"]')).toBeNull();
  await act(async () => row?.click());
  expect(view.searches.at(-1)).toEqual({ file: 'up/one.ts' });
});

it('keeps pulled-in files out of the run groups of the whole conversation', async () => {
  const view = await mount({
    search: { scope: 'session' },
    files: ['a.ts', 'b.ts', 'up/one.ts'],
    provenance: { 'up/one.ts': 'pulled_in' },
    runs: [run('run_a', '2026-11-10T01:00:00Z'), run('run_b', '2026-11-10T02:00:00Z')],
    runOrder: ['run_a', 'run_b'],
    groups: {
      'a.ts': { runs: ['run_a'] },
      'b.ts': { runs: ['run_b'] },
      'up/one.ts': { runs: ['run_b'] },
    },
  });
  const grouped = [...view.container.querySelectorAll('[data-review-group]')].flatMap((group) =>
    [...group.querySelectorAll<HTMLElement>('button[data-review-file]')].map(
      (row) => row.dataset.reviewFile,
    ),
  );
  expect(grouped.toSorted()).toEqual(['a.ts', 'b.ts']);
  expect(foldsShown(view.container)).toEqual([['Files.pulledIn:{"count":1}', ['up/one.ts']]]);
});

it('reads one comparison when the folder settles after a worktree is available', async () => {
  fixture.folder = { binding: undefined, failed: null };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  const view = await mount({ embedded: true, search: { scope: 'session' }, files: ['one.ts'] });
  fixture.folder = { binding: { isGit: true }, failed: null };
  await view.host({ shown: true });
  expect(view.fileButton('one.ts')).toBeDefined();
  expect(view.changes.changes).toHaveBeenCalledTimes(1);
  await view.host({ shown: true, copyChanged: 'new-record' });
  expect(view.changes.changes).toHaveBeenCalledTimes(2);
});

it('keeps only worktree setup before the first run, without hiding a recorded direct comparison', async () => {
  fixture.folder = { binding: { isGit: true }, failed: null };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  let recorded = false;
  const view = await mount({
    embedded: true,
    noCopy: true,
    search: { scope: 'session' },
    files: ['made.txt'],
    answer: () =>
      recorded ? undefined : { from: null, to: null, files: [], unavailable: 'no_command' },
  });
  expect(view.container.querySelector('nav')).toBeNull();
  expect(view.container.textContent).not.toContain('Files.noBaseline');
  recorded = true;
  await view.host({ shown: true, copyChanged: 'new-record' });
  expect(view.fileButton('made.txt')?.getAttribute('aria-current')).toBe('true');
  expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull();
});

it.each(['session', 'run'] as const)(
  'names a missing comparison for the chosen %s scope',
  async (scope) => {
    const view = await mount({
      search: scope === 'run' ? { scope, runId: 'run_a' } : { scope },
      runs: [run('run_a', '2026-11-10T01:00:00Z')],
      files: [],
      answer: () => ({ from: null, to: null, unavailable: 'snapshot_missing' }),
    });
    expect(view.container.querySelector('[data-testid="no-changes"]')?.textContent).toBe(
      scope === 'run' ? 'Files.noBaseline' : 'ReviewScope.fileEvidenceUnavailable',
    );
  },
);

it('reads the changes of a conversation that works in the source folder, without a worktree', async () => {
  fixture.folder = {
    binding: {
      bindingId: 'source-link',
      projectId: session.projectId,
      path: '/workspace/source',
      isGit: true,
      verifyCommands: [],
      checksRevision: 0,
      setupCommand: null,
      setupRevision: 0,
      lastSetupMs: null,
      status: null,
      missing: false,
    } satisfies WorkspaceBindingView,
    failed: null,
  };
  cleanups.push(async () => {
    fixture.folder = { binding: null };
  });
  const view = await mount({ search: { scope: 'session' }, files: ['made.txt'], noCopy: true });
  expect(view.changes.changes).toHaveBeenLastCalledWith(
    'session_changes',
    { kind: 'session' },
    'run',
  );
  expect(view.container.querySelector('[data-testid="review-empty"]')).toBeNull();
  expect(view.fileButton('made.txt')?.getAttribute('aria-current')).toBe('true');
  expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull();
  expect(optionsOf(view).map((option) => option.value)).toEqual(['session']);
});

it('says there is nothing to compare only when the server has no copy and no record for the conversation', async () => {
  const view = await mount({
    search: { scope: 'session' },
    noCopy: true,
    answer: () => {
      throw new ApiError(404, 'TARGET_NOT_FOUND', 'this session has no working copy');
    },
  });
  expect(view.container.querySelector('[data-testid="review-empty"]')?.textContent).toContain(
    'Files.noCopyTitle',
  );
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

const optionsOf = (view: { scope: () => HTMLSelectElement | null }) => [
  ...(view.scope()?.options ?? []),
];
const picker = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
const pick = async (select: HTMLSelectElement | null, value: string) => {
  if (!select) throw new Error('Missing picker');
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {});
};
const twoEnded = [run('run_b', '2026-11-10T02:00:00Z'), run('run_a', '2026-11-10T01:00:00Z')];

it('offers the conversation and Git ranges without unrelated requests', async () => {
  const view = await mount({
    search: { scope: 'call', runId: 'run_b', toolCallId: 'call_1' },
    runs: twoEnded,
    reviewed: true,
    git: true,
  });
  expect(optionsOf(view).map((option) => [option.dataset.group, option.textContent])).toEqual([
    ['ReviewScope.conversation', 'Files.scopes.session'],
    ['ReviewScope.conversation', 'Files.scopes.review'],
    ['ReviewScope.conversation', 'ReviewScope.call'],
    ['ReviewScope.git', 'ReviewScope.commit'],
    ['ReviewScope.git', 'ReviewScope.branch'],
  ]);
  expect(view.scope()?.value).toBe('call:run_b:call_1');
  expect(view.changes.changes).toHaveBeenLastCalledWith('session_changes', {
    kind: 'call',
    runId: 'run_b',
    toolCallId: 'call_1',
  });
});

it('shows only the hash of a write no snapshot holds, in the place of its diff', async () => {
  const view = await mount({
    search: { scope: 'call', runId: 'run_b', toolCallId: 'call_1' },
    runs: twoEnded,
    answer: () => ({
      from: null,
      to: null,
      files: [{ ...file('notes.md'), beforeBlob: null, afterBlob: 'a1b2c3d4e5f6'.repeat(4) }],
    }),
  });
  expect(view.fileButton('notes.md')).toBeDefined();
  expect(view.container.querySelector('[data-testid="diff"]')).toBeNull();
  expect(view.container.querySelector('section[aria-label="notes.md"]')?.textContent).toBe(
    'ReviewScope.hashOnly:{"hash":"a1b2c3d4"}',
  );
});

it('compares the end of this run with the end of another run, and says why when the two cannot be compared', async () => {
  const other: Record<string, unknown> = {};
  const view = await mount({
    search: { scope: 'runs', runId: 'run_b', otherRunId: 'run_x' },
    runs: twoEnded,
    files: ['a.ts'],
    answer: (scope) => (scope.kind === 'runs' ? other : undefined),
  });
  expect(view.changes.changes).toHaveBeenLastCalledWith('session_changes', {
    kind: 'runs',
    runId: 'run_b',
    otherRunId: 'run_x',
  });
  expect(view.scope()?.value).toBe('runs');
  expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull();
  expect(view.container.querySelector<HTMLElement>('[data-testid="review-actions"]')).toBeNull();
  expect(view.container.querySelector('[data-testid="review-decision"]')).toBeNull();
  Object.assign(other, { from: null, to: null, unavailable: 'other_project', files: [] });
  await view.host({ shown: true, copyChanged: 'again' });
  expect(view.container.querySelector('[data-testid="no-changes"]')?.textContent).toBe(
    'ReviewScope.noFileCompare:{"reason":"ReviewScope.reason.other_project"}',
  );
  expect(view.container.querySelector('[data-testid="diff"]')).toBeNull();
});

it('compares a commit or a branch picked in the Git group through the same diff, with no decision area', async () => {
  const view = await mount({ search: { scope: 'git' }, files: ['a.ts'], git: true });
  expect(view.scope()?.value).toBe('commit');
  expect(view.changes.changes).not.toHaveBeenCalled();
  const commits = picker(view.container, 'ReviewScope.commit');
  expect([...(commits?.options ?? [])].map((option) => option.textContent)).toEqual([
    'Fix the parser',
    'Add the parser',
  ]);
  await pick(commits, 'd'.repeat(40));
  expect(view.changes.changes).not.toHaveBeenCalled();
  expect(fixture.services.workspaces).toMatchObject({ gitComparison: expect.any(Function) });
  const gitComparison = vi.mocked(
    (fixture.services.workspaces as { gitComparison: (...args: unknown[]) => unknown })
      .gitComparison,
  );
  expect(gitComparison).toHaveBeenCalledWith(
    { kind: 'session', id: 'session_changes' },
    { commit: 'd'.repeat(40), ignoreWhitespace: false },
  );
  expect(view.fileButton('a.ts')?.getAttribute('aria-current')).toBe('true');
  await vi.waitFor(
    () => expect(view.container.querySelector('[data-testid="diff"]')).not.toBeNull(),
    { timeout: 10_000 },
  );
  expect(view.container.querySelector<HTMLElement>('[data-testid="review-actions"]')).toBeNull();
  expect(view.button('pick line 1')).toBeUndefined();

  await pick(view.scope(), 'branch');
  expect(view.scope()?.value).toBe('branch');
  expect(picker(view.container, 'ReviewScope.commit')).toBeNull();
  await act(async () => picker(view.container, 'Git.baseBranch')?.focus());
  await act(async () => {});
  await pick(picker(view.container, 'Git.baseBranch'), 'refs/heads/main');
  expect(gitComparison).toHaveBeenCalledWith(
    { kind: 'session', id: 'session_changes' },
    { baseRef: 'refs/heads/main', ignoreWhitespace: false },
  );
});

it('pins Git pages and file reads, wraps locally and refreshes a stale branch comparison', async () => {
  const head = 'a'.repeat(40);
  const older = 'b'.repeat(40);
  const revisedTo = 'c'.repeat(40);
  const scope = { kind: 'session', id: 'session_changes' };
  const gitCommits = vi.fn(async (_scope, { offset }: { offset?: number }) => ({
    head,
    commits: [{ sha: offset ? older : head, subject: offset ? 'Earlier change' : 'Latest change' }],
    nextOffset: offset ? null : 1,
    truncated: false,
  }));
  let stale = false;
  let target = to;
  const gitComparison = vi.fn(
    async (_scope, input: GitComparisonInput): Promise<GitComparisonView> => {
      if (stale && input.baseRef && input.path)
        throw new ApiError(409, 'REVISION_CONFLICT', 'private backend detail');
      if (input.path)
        return {
          kind: 'patch',
          from,
          to: target,
          path: input.path,
          patch: '',
          binary: true,
          truncated: false,
        };
      return {
        kind: 'files',
        from,
        to: target,
        files: [
          {
            path: input.offset ? 'older.bin' : 'preview.bin',
            status: 'added',
            additions: null,
            deletions: null,
            binary: true,
          },
        ],
        nextOffset: input.offset ? null : 1,
      };
    },
  );
  const view = await mount({ git: true, gitBrowse: { gitCommits, gitComparison } });
  await pick(view.scope(), 'commit');
  const commit = () => picker(view.container, 'ReviewScope.commit');
  await pick(commit(), 'more');
  expect(gitCommits).toHaveBeenLastCalledWith(scope, { offset: 1, head });
  expect([...(commit()?.options ?? [])].map((option) => option.textContent)).toEqual([
    'Latest change',
    'Earlier change',
  ]);
  await pick(commit(), older);
  expect(gitComparison).toHaveBeenCalledWith(
    scope,
    expect.objectContaining({ commit: older, from, to, path: 'preview.bin' }),
  );
  expect(view.container.textContent).toContain('Files.binary');
  await view.click('Git.history.more');
  expect(gitComparison).toHaveBeenCalledWith(
    scope,
    expect.objectContaining({ commit: older, from, to, offset: 1 }),
  );
  expect(view.fileButton('older.bin')).toBeDefined();
  await act(async () => view.fileButton('older.bin')?.click());
  expect(gitComparison).toHaveBeenLastCalledWith(
    scope,
    expect.objectContaining({ commit: older, from, to, path: 'older.bin' }),
  );
  const count = gitComparison.mock.calls.length;
  await view.click('Git.history.wrap');
  expect(view.button('Git.history.wrap')?.getAttribute('aria-pressed')).toBe('false');
  expect(gitComparison).toHaveBeenCalledTimes(count);
  await view.click('Git.history.whitespace');
  expect(gitComparison.mock.calls.slice(count).map(([, input]) => input.ignoreWhitespace)).toEqual([
    true,
    true,
  ]);

  await pick(view.scope(), 'branch');
  await act(async () => picker(view.container, 'Git.baseBranch')?.focus());
  stale = true;
  await pick(picker(view.container, 'Git.baseBranch'), 'refs/heads/main');
  expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
    'Git.history.changed',
  );
  expect(view.container.textContent).not.toContain('private backend detail');
  stale = false;
  target = revisedTo;
  await view.click('Git.refresh');
  expect(gitComparison).toHaveBeenLastCalledWith(
    scope,
    expect.objectContaining({
      baseRef: 'refs/heads/main',
      from,
      to: revisedTo,
      path: 'preview.bin',
      ignoreWhitespace: true,
    }),
  );
  expect(view.container.textContent).toContain('Files.binary');
});
