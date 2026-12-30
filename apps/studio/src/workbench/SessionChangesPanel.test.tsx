// @vitest-environment jsdom
import type { PullRequestView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { briefView } from '../pages/changes/brief/brief.fixture.tsx';
import { BriefAnchorContext } from './briefAnchor.ts';
import { type PreparedReader, prepareBriefReader } from './briefReading.ts';
import type { ReviewSearch } from './panels/routes.ts';
import { wholeCopyPlan } from './runResult.fixture.ts';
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
    ...rest
  }: {
    children?: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
  }) => (
    <a
      {...rest}
      href={`${to.replace('$feature', params?.feature ?? '').replace('$sessionId', params?.sessionId ?? '')}?${new URLSearchParams(search).toString()}`}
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
    shown,
    evidence,
    onPrepareCopy,
  }: {
    search: ReviewSearch;
    shown: boolean;
    evidence: boolean;
    onPrepareCopy?: () => void;
  }) => {
    fixture.reviewSearches.push(search);
    return (
      <div data-testid="review-content" data-shown={shown} data-evidence-read={evidence}>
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
  initial: {
    review?: ReviewSearch;
    requested?: ChangesView | 'brief';
    prepared?: PreparedReader;
  } = {},
  routed = false,
) {
  const views: ChangesView[] = [];
  let address: ((view: ChangesView | 'brief') => void) | undefined;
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
    const [requested, setRequested] = useState<ChangesView | 'brief' | undefined>(
      initial.requested,
    );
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
                setRequested(view === 'checks' ? view : undefined);
              },
            }
          : {})}
      />
    );
  }
  const { prepared } = initial;
  await act(async () =>
    root.render(
      <BriefAnchorContext
        value={prepared ? { sessionId: 'session', anchor: { at: 1, prepared } } : null}
      >
        <Fixture />
      </BriefAnchorContext>,
    ),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  const press = async (item: HTMLElement | undefined, name: string) => {
    if (!item) throw new Error(`Missing ${name}`);
    await act(async () => item.click());
  };
  const back = () =>
    [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'ReviewFiles.back',
    );
  const choose = async (next: ChangesView) => {
    if (next === 'review') return press(back(), 'the way back');
    await openMore({ container });
    const name = {
      git: 'Git.title',
      checkpoints: 'Checkpoints.tab',
      checks: 'ReviewFiles.menuChecks',
    }[next];
    await press(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
        item.textContent?.includes(name),
      ),
      name,
    );
  };
  const selected = () =>
    container.querySelector<HTMLElement>('[data-view]:not([hidden])')?.dataset.view;
  const title = () => container.querySelector('[data-testid="changes-view"]')?.textContent ?? null;
  const ask = async (view: ChangesView | 'brief') => {
    await act(async () => address?.(view));
    for (let i = 0; i < 3; i++) await act(async () => {});
  };
  return { container, choose, selected, title, back, views, ask, hide: () => hide() };
}

it('keeps commit, review and checkpoint drafts while moving between the views', async () => {
  const view = await mount();
  const draft = view.container.querySelector<HTMLTextAreaElement>('textarea');
  if (!draft) throw new Error('Missing review draft');
  draft.value = 'retain my review';

  await view.choose('git');
  const commit = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="commit message"]',
  );
  if (!commit) throw new Error('Missing commit input');
  commit.value = 'retain my commit message';
  await view.choose('checkpoints');
  const name = view.container.querySelector<HTMLInputElement>(
    'input[aria-label="checkpoint name"]',
  );
  if (!name) throw new Error('Missing checkpoint name');
  name.value = 'retain my checkpoint name';
  await view.choose('checks');
  expect(view.container.textContent).toContain('check records');
  await view.choose('review');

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
  expect(view.selected()).toBe('git');
});

it('shows the Brief for the confirmed copy while the branch and pull request are still loading', async () => {
  const remote = Promise.withResolvers<PullRequestView>();
  Object.assign(fixture.services.workspaces as object, { pullRequest: () => remote.promise });
  const view = await mount({ requested: 'brief' });
  const content = view.container.querySelector<HTMLElement>('[data-testid="review-content"]');
  expect(content?.dataset.evidenceRead).toBe('true');
  await act(async () => remote.resolve({ kind: 'hidden', reason: 'not_github' }));
  expect(view.container.querySelector('[data-testid="review-content"]')).toBe(content);
});

it.each([1, 2])(
  'opens only the confirmed generation while a copy read is stalled (%i)',
  async (generation) => {
    const api = fixture.services.workspaces as Parameters<typeof prepareBriefReader>[0];
    const target = wholeCopyPlan([]).target;
    const worktree = {
      sessionId: 'session',
      bindingId: target.bindingId,
      copyGeneration: generation,
      baseCommit: 'a'.repeat(40),
      reviewed: false,
      missing: false,
      setup: null,
      createdAt: '',
      removedAt: null,
    };
    const delayed = Promise.withResolvers<null>();
    vi.mocked(api.worktree).mockReturnValue(delayed.promise);
    const view = {
      ...briefView(),
      details: { target, worktree, workingHead: null, scenarios: [], reports: [] },
    };
    const request = Promise.resolve(view);
    const prepared = prepareBriefReader(api, 'session', 'en', request);
    await request;
    const { container } = await mount({ requested: 'brief', prepared });
    const evidence = () => container.querySelector('[data-evidence-read="true"]');
    if (generation === target.copyGeneration) {
      expect(evidence()).not.toBeNull();
      expect(api.worktree).not.toHaveBeenCalled();
      await act(async () => {
        window.dispatchEvent(new Event(WORKSPACE_CHANGED));
      });
    } else expect(evidence()).toBeNull();
    expect(api.worktree).toHaveBeenCalledTimes(1);
    await act(async () => delayed.resolve(null));
    expect(evidence()).toBeNull();
  },
);

it('opens on the changes with their evidence, and every other view has one way back', async () => {
  const view = await mount();
  const content = () => view.container.querySelector<HTMLElement>('[data-testid="review-content"]');
  expect(view.selected()).toBe('review');
  expect(view.container.querySelector('[role="tab"]')).toBeNull();
  expect(view.title()).toBeNull();
  expect(view.back()).toBeUndefined();
  expect(content()?.dataset).toMatchObject({ shown: 'true', evidenceRead: 'true' });
  await view.choose('git');
  expect(view.title()).toBe('Git.title');
  expect(content()?.dataset.shown).toBe('false');
  await view.choose('review');
  expect(view.selected()).toBe('review');
  expect(content()?.dataset.shown).toBe('true');
});

it('opens an existing review address on the changes with its selection', async () => {
  const review: ReviewSearch = { scope: 'run', runId: 'run_2', file: 'a.ts' };
  const view = await mount({ review }, true);
  expect(view.selected()).toBe('review');
  expect(fixture.reviewSearches.at(-1)).toEqual(review);
  await view.choose('git');
  expect(view.views).toEqual(['git']);
  await view.choose('review');
  expect(view.selected()).toBe('review');
  expect(fixture.reviewSearches.at(-1)).toEqual(review);
});

it('opens Checks when the address asks for it and reports each view it moves to', async () => {
  const view = await mount({ requested: 'checks' }, true);
  expect(view.selected()).toBe('checks');
  expect(view.container.textContent).toContain('check records');
  await view.choose('checkpoints');
  expect(view.selected()).toBe('checkpoints');
  await view.choose('git');
  await view.choose('checks');
  expect(view.views).toEqual(['checkpoints', 'git', 'checks']);
  expect(view.selected()).toBe('checks');
});

it('opens the changes, the whole conversation, whenever the address asks for the brief', async () => {
  const view = await mount({ review: { scope: 'run', runId: 'run_2' } }, true);
  await view.ask('brief');
  expect(view.selected()).toBe('review');
  expect(fixture.reviewSearches.at(-1)).toEqual({});
  await view.choose('checkpoints');
  expect(view.selected()).toBe('checkpoints');
  await view.ask('brief');
  expect(view.selected()).toBe('review');
  expect(view.views).toEqual(['checkpoints']);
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

it('offers the reading view of this conversation only from a whole comparison', async () => {
  const view = await mount({ review: { scope: 'session' } });
  await openMore(view);
  const reader = document.querySelector<HTMLElement>('a[href^="/review/session"]');
  expect(reader?.textContent).toContain('ProofBrief.readingView');
});

it('keeps a past run separate from the conversation reading view', async () => {
  const view = await mount({ review: { scope: 'run', runId: 'past' } });
  await openMore(view);
  expect(document.body.textContent).not.toContain('ProofBrief.readingView');
  expect(document.body.textContent).not.toContain('ProofBrief.copyLink');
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

it("shows the setup and only the original folder's checkpoints on Checkpoints while there is no worktree, and keeps the Git view and the check records", async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  const view = await mount();
  const checkpointForm = () => view.container.querySelector('input[aria-label="checkpoint name"]');
  await view.choose('checkpoints');
  expect(view.selected()).toBe('checkpoints');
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
  await view.choose('git');
  expect(view.container.querySelector('input[aria-label="commit message"]')).not.toBeNull();
  await view.choose('checks');
  expect(view.container.textContent).toContain('check records');
  expect(checkpointForm()).toBeNull();
});

it('shows the working copy setup once, whichever view is open, while there is no copy', async () => {
  (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(async () => null);
  const view = await mount();
  const setups = () => view.container.textContent?.split('copy preparation').length ?? 0;
  expect(view.selected()).toBe('review');
  expect(
    view.container.querySelector<HTMLElement>('[data-testid="review-content"]')?.dataset
      .evidenceRead,
  ).toBe('false');
  expect(setups()).toBe(2);
  // A direct conversation has a review too: it reads what the conversation kept, under the setup.
  expect(view.container.querySelector('textarea[aria-label="review draft"]')).not.toBeNull();
  for (const next of ['git', 'checks'] as const) {
    await view.choose(next);
    expect(setups()).toBe(2);
  }
});

it('reads no evidence while Changes is behind a PR', async () => {
  const view = await mount();
  const read = () =>
    view.container.querySelector<HTMLElement>('[data-testid="review-content"]')?.dataset
      .evidenceRead;
  expect(read()).toBe('true');
  await act(async () => view.hide());
  expect(read()).toBe('false');
});
