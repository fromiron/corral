// @vitest-environment jsdom
import type { WorkSession } from '@corral/core';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReviewSearch } from './panels/routes.ts';
import { type ChangesView, SessionChangesPanel } from './SessionChangesPanel.tsx';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

Element.prototype.getAnimations ??= () => [];

const fixture = vi.hoisted(() => ({
  reviewSearches: [] as ReviewSearch[],
  services: {} as Record<string, unknown>,
  folder: { binding: null } as Record<string, unknown>,
  href: '/sessions/session?panel=changes&review=true&scope=run&runId=run_2&file=a.ts',
}));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    search,
  }: {
    children?: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
  }) => (
    <a
      href={`${to.replace('$feature', params?.feature ?? '')}?${new URLSearchParams(search).toString()}`}
    >
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (state: { location: { href: string } }) => string }) =>
    select({ location: { href: fixture.href } }),
  useNavigate: () => vi.fn(),
}));
vi.mock('../pages/FilesViews.tsx', () => ({
  WorkingCopyPanel: () => <span>copy preparation</span>,
  useBinding: () => fixture.folder,
}));
vi.mock('./GitPanel.tsx', () => ({ GitPanel: () => <input aria-label="commit message" /> }));
vi.mock('./CheckpointPanel.tsx', () => ({
  CheckpointPanel: ({
    copy = true,
    onRead,
  }: {
    copy?: boolean;
    onRead?: (listed: boolean) => void;
  }) =>
    copy ? (
      <input aria-label="checkpoint name" />
    ) : (
      <p>
        original folder checkpoints
        <button type="button" onClick={() => onRead?.(true)}>
          lists some
        </button>
        <button type="button" onClick={() => onRead?.(false)}>
          lists none
        </button>
      </p>
    ),
}));
vi.mock('../pages/changes/ReviewPage.tsx', () => ({
  ReviewContent: ({
    search,
    onPrepareCopy,
  }: {
    search: ReviewSearch;
    onPrepareCopy?: () => void;
  }) => {
    fixture.reviewSearches.push(search);
    return (
      <div>
        <textarea aria-label="review draft" />
        <button type="button" onClick={onPrepareCopy}>
          prepare copy
        </button>
      </div>
    );
  },
  Checks: ({
    folderFailed,
    readFailureSaid,
  }: {
    folderFailed?: string | null;
    readFailureSaid?: boolean;
  }) => (
    <p>
      check records{folderFailed ? `, folder ${folderFailed}` : ''}
      {readFailureSaid ? ', said above' : ''}
    </p>
  ),
  ProofBriefPanel: ({ shown }: { shown: boolean }) => (
    <p data-testid="proof-brief-panel" data-shown={shown}>
      proof brief
    </p>
  ),
}));

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // The more menu asks whether the pointer is coarse when it opens.
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  fixture.reviewSearches = [];
  fixture.folder = { binding: null };
  fixture.services = {
    mode: 'server',
    workspaces: {
      worktree: vi.fn(async () => ({ missing: false })),
      gitStatus: vi.fn(async () => ({
        target: { kind: 'session' },
        head: { branch: 'corral/session-notes' },
      })),
      binding: vi.fn(async () => null),
    },
  };
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(
  initial: { review?: ReviewSearch; requested?: ChangesView } = {},
  routed = false,
) {
  const views: ChangesView[] = [];
  let address: ((view: ChangesView) => void) | undefined;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let hide: () => void = () => {};
  function Fixture() {
    const [visible, setVisible] = useState(true);
    hide = () => setVisible(false);
    const [search, setSearch] = useState<ReviewSearch | undefined>(initial.review);
    const [requested, setRequested] = useState<ChangesView | undefined>(initial.requested);
    address = (view) => {
      setSearch(undefined);
      setRequested(view);
    };
    return (
      <SessionChangesPanel
        session={{ sessionId: 'session', projectId: 'project' } as WorkSession}
        visible={visible}
        reviewSearch={search}
        requestedView={requested}
        onReviewChange={(next) => {
          setSearch(next);
          if (next) setRequested(undefined);
        }}
        onAttach={() => {}}
        {...(routed
          ? {
              onViewChange: (view: Exclude<ChangesView, 'review'>) => {
                views.push(view);
                setSearch(undefined);
                setRequested(view === 'checks' || view === 'brief' ? view : undefined);
              },
            }
          : {})}
      />
    );
  }
  await act(async () => root.render(<Fixture />));
  for (let i = 0; i < 3; i++) await act(async () => {});
  const tabs = () => [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  const tab = (name: string) => tabs().find((item) => tabName(item) === name);
  const choose = async (name: string) => {
    const item = tab(name);
    if (!item) throw new Error(`Missing tab ${name}`);
    await act(async () => item.click());
  };
  const selected = () => {
    const item = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    return item ? tabName(item) : null;
  };
  const ask = async (view: ChangesView) => {
    await act(async () => address?.(view));
    for (let i = 0; i < 3; i++) await act(async () => {});
  };
  return { container, tabs, tab, choose, selected, views, ask, hide: () => hide() };
}

/** The kit draws each label twice: a hidden bold sizer and the visible text. */
const tabName = (item: HTMLElement) =>
  [...item.querySelectorAll('span')].find(
    (span) => span.children.length === 0 && !span.closest('[aria-hidden="true"]'),
  )?.textContent ?? null;

it('keeps commit, review and checkpoint drafts while moving between the sub-views', async () => {
  const view = await mount();
  await view.choose('Review.tabReview');
  const draft = view.container.querySelector<HTMLTextAreaElement>('textarea');
  if (!draft) throw new Error('Missing review draft');
  draft.value = 'retain my review';

  await view.choose('Git.title');
  const commit = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="commit message"]',
  );
  if (!commit) throw new Error('Missing commit input');
  commit.value = 'retain my commit message';
  await view.choose('Checkpoints.tab');
  const name = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="checkpoint name"]',
  );
  if (!name) throw new Error('Missing checkpoint name');
  name.value = 'retain my checkpoint name';
  await view.choose('Checks.title');
  expect(view.container.textContent).toContain('check records');
  await view.choose('ProofBrief.tab');
  await view.choose('Review.tabReview');

  expect(view.container.querySelector('textarea')).toBe(draft);
  expect(draft.value).toBe('retain my review');
  expect(view.container.querySelector('input[aria-label="commit message"]')).toBe(commit);
  expect(commit.value).toBe('retain my commit message');
  expect(view.container.querySelector('input[aria-label="checkpoint name"]')).toBe(name);
  expect(name.value).toBe('retain my checkpoint name');

  const prepare = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'prepare copy',
  );
  await act(async () => prepare?.click());
  expect(view.selected()).toBe('Git.title');
});

it('opens on the Brief, ahead of Review, while the session has a worktree', async () => {
  const view = await mount();
  expect(view.tabs().map(tabName)).toEqual([
    'ProofBrief.tab',
    'Review.tabReview',
    'Git.title',
    'Checkpoints.tab',
    'Checks.title',
  ]);
  expect(view.selected()).toBe('ProofBrief.tab');
  const panel = view.container.querySelector('[data-testid="proof-brief-panel"]');
  expect(panel?.getAttribute('data-shown')).toBe('true');
  await view.choose('Git.title');
  expect(panel?.isConnected).toBe(true);
  expect(panel?.getAttribute('data-shown')).toBe('false');
});

it('opens an existing review address on the Review sub-view with its selection', async () => {
  const review: ReviewSearch = { scope: 'run', runId: 'run_2', file: 'a.ts' };
  const view = await mount({ review }, true);
  expect(view.selected()).toBe('Review.tabReview');
  expect(fixture.reviewSearches.at(-1)).toEqual(review);
  await view.choose('Git.title');
  expect(view.views).toEqual(['git']);
  await view.choose('Review.tabReview');
  expect(view.selected()).toBe('Review.tabReview');
  expect(fixture.reviewSearches.at(-1)).toEqual(review);
});

it('opens Checks when the address asks for it and reports each sub-view it moves to', async () => {
  const view = await mount({ requested: 'checks' }, true);
  expect(view.selected()).toBe('Checks.title');
  expect(view.container.textContent).toContain('check records');
  await view.choose('Checkpoints.tab');
  expect(view.selected()).toBe('Checkpoints.tab');
  await view.choose('Git.title');
  await view.choose('Checks.title');
  expect(view.views).toEqual(['checkpoints', 'git', 'checks']);
  expect(view.selected()).toBe('Checks.title');
});

it('opens the Brief whenever the address asks for it, whichever sub-view was chosen before', async () => {
  const view = await mount({ review: { scope: 'session' } }, true);
  expect(view.selected()).toBe('Review.tabReview');
  await view.ask('brief');
  expect(view.selected()).toBe('ProofBrief.tab');
  await view.choose('Checkpoints.tab');
  expect(view.selected()).toBe('Checkpoints.tab');
  await view.ask('brief');
  expect(view.selected()).toBe('ProofBrief.tab');
  await view.choose('Review.tabReview');
  await view.choose('ProofBrief.tab');
  expect(view.views).toEqual(['checkpoints', 'brief']);
});

it('tells Checks when the folder link could not be read', async () => {
  fixture.folder = { binding: undefined, failed: 'offline' };
  const view = await mount({ requested: 'checks' }, true);
  expect(view.container.textContent).toContain('check records, folder offline');
  expect(view.container.textContent).not.toContain('said above');
});

it('leaves the folder failure to the worktree setup above Checks while there is no worktree', async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  fixture.folder = { binding: undefined, failed: 'offline' };
  const view = await mount({ requested: 'checks' }, true);
  expect(view.container.textContent).toContain('copy preparation');
  expect(view.container.textContent).toContain('check records, folder offline, said above');
});

it('lets Checks say its own failures while there is no worktree and the folder link is read', async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  const view = await mount({ requested: 'checks' }, true);
  expect(view.container.textContent).toContain('copy preparation');
  expect(view.container.textContent).toContain('check records');
  expect(view.container.textContent).not.toContain('said above');
});

it('says one failure when the worktree and the folder link both fail, and Try again reads both again', async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => {
    throw new Error('offline');
  });
  fixture.folder = { binding: undefined, failed: 'offline' };
  const view = await mount({ requested: 'checks' }, true);
  expect(view.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(view.container.textContent).toContain('check records, folder offline, said above');
  const asked = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, asked);
  cleanups.push(async () => window.removeEventListener(WORKSPACE_CHANGED, asked));
  const again = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Files.retry',
  );
  await act(async () => again?.click());
  expect(asked).toHaveBeenCalledOnce();
});

const openMore = async (view: { container: HTMLElement }) => {
  const more = view.container.querySelector<HTMLButtonElement>('button[aria-label="Review.more"]');
  if (!more) throw new Error('Missing the more menu');
  await act(async () => more.click());
};

it('names the copy branch in the more menu, not in the head', async () => {
  const view = await mount({ review: {} });
  expect(view.container.textContent).not.toContain('corral/session-notes');
  await openMore(view);
  expect(document.querySelector('[role="menu"]')?.textContent).toContain('corral/session-notes');
});

it('marks the whole copy read from the more menu and tells the open views', async () => {
  const markReviewed = vi.fn(async () => null);
  (fixture.services.workspaces as Record<string, unknown>).markReviewed = markReviewed;
  const view = await mount({ review: {} });
  const changed = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, changed);
  cleanups.push(async () => window.removeEventListener(WORKSPACE_CHANGED, changed));
  await openMore(view);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
    row.textContent?.includes('Files.markReviewed'),
  );
  expect(item).toBeDefined();
  await act(async () => item?.click());
  expect(markReviewed).toHaveBeenCalledExactlyOnceWith('session');
  expect(changed).toHaveBeenCalledTimes(1);
});

it('copies the address of the Brief reader from the more menu', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  cleanups.push(async () => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  const view = await mount({ review: {} });
  await openMore(view);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
    row.textContent?.includes('ProofBrief.copyLink'),
  );
  await act(async () => item?.click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/review/session`);
  const said = [...view.container.querySelectorAll('[role="status"]')].map((n) => n.textContent);
  expect(said).toContain('ProofBrief.linkCopied');
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

it('says in one line under the head when the link could not be copied', async () => {
  const writeText = vi.fn(async () => Promise.reject(new Error('denied')));
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  cleanups.push(async () => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  const view = await mount({ review: {} });
  await openMore(view);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
    row.textContent?.includes('ProofBrief.copyLink'),
  );
  await act(async () => item?.click());
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
    'ProofBrief.copyLinkFailed',
  );
  const said = [...view.container.querySelectorAll('[role="status"]')].map((n) => n.textContent);
  expect(said).not.toContain('ProofBrief.linkCopied');
});

it("shows the setup and only the original folder's checkpoints on Checkpoints while there is no worktree, and keeps the sub-views and the Git view", async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  const view = await mount();
  const checkpointForm = () => view.container.querySelector('input[aria-label="checkpoint name"]');
  await view.choose('Checkpoints.tab');
  expect(view.selected()).toBe('Checkpoints.tab');
  // The setup stands over this view only once the view has read that it has nothing to list.
  const press = (name: string) =>
    act(async () =>
      [...view.container.querySelectorAll('button')]
        .find((button) => button.textContent === name)
        ?.click(),
    );
  expect(view.container.textContent).not.toContain('copy preparation');
  await press('lists none');
  expect(view.container.textContent?.split('copy preparation')).toHaveLength(2);
  await press('lists some');
  expect(view.container.textContent).not.toContain('copy preparation');
  expect(view.container.textContent).toContain('original folder checkpoints');
  expect(checkpointForm()).toBeNull();
  expect(view.tabs()).toHaveLength(5);
  await view.choose('Git.title');
  expect(view.container.querySelector('input[aria-label="commit message"]')).not.toBeNull();
  await view.choose('Checks.title');
  expect(view.container.textContent).toContain('check records');
  expect(checkpointForm()).toBeNull();
});

it('shows the working copy setup once, whichever sub-view is open, while there is no copy', async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  const view = await mount();
  const setups = () => view.container.textContent?.split('copy preparation').length ?? 0;
  // Without a worktree there is no brief to read, so the view opens on Review.
  expect(view.selected()).toBe('Review.tabReview');
  expect(view.container.querySelector('[data-testid="proof-brief-panel"]')).toBeNull();
  expect(setups()).toBe(2);
  // A direct conversation has a review too: it reads what the conversation kept, under the setup.
  expect(view.container.querySelector('textarea[aria-label="review draft"]')).not.toBeNull();
  for (const tab of ['Git.title', 'Checks.title']) {
    await view.choose(tab);
    expect(setups()).toBe(2);
  }
});

it('does not mount a second Brief reader while Changes is behind a PR', async () => {
  const view = await mount();
  expect(view.container.querySelector('[data-testid="proof-brief-panel"]')).not.toBeNull();
  await act(async () => view.hide());
  expect(view.container.querySelector('[data-testid="proof-brief-panel"]')).toBeNull();
});
