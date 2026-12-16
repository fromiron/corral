// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  ProjectPullRequestFilter,
  ProjectPullRequestItem,
  ProjectPullRequestList,
} from '@corral/contracts';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ProjectPullRequests } from './ProjectPullRequests.tsx';

Element.prototype.getAnimations ??= () => [];
const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const OBSERVED = '2026-12-07T09:30:00.000Z';
const item = (
  number: number,
  extra: Partial<ProjectPullRequestItem> = {},
): ProjectPullRequestItem => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  isDraft: false,
  headRefName: `feature-${number}`,
  baseRefName: 'main',
  checks: null,
  author: 'octo',
  headRefOid: 'a'.repeat(40),
  isFork: false,
  reviewDecision: null,
  updatedAt: OBSERVED,
  linkedSession: null,
  ...extra,
});
const ready = (
  filter: ProjectPullRequestFilter,
  items: ProjectPullRequestItem[],
  truncated = false,
): Extract<ProjectPullRequestList, { kind: 'ready' }> => ({
  kind: 'ready',
  repository: 'acme/widgets',
  filter,
  observedAt: OBSERVED,
  truncated,
  items,
});

async function settle() {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function render(automation: Record<string, unknown>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.services = { mode: 'server', automation };
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/projects/$projectId',
        component: () => <ProjectPullRequests projectId="alpha" />,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/sessions/$sessionId',
        component: () => <p>session</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/projects/alpha'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const reactRoot = createRoot(container);
  disposals.push(async () => {
    await act(async () => reactRoot.unmount());
    container.remove();
  });
  await act(async () => {
    reactRoot.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  await settle();
  const row = (number: number) =>
    container.querySelector<HTMLElement>(`[data-pull-request-number="${number}"]`);
  const buttons = (scope: Element | null) =>
    [...(scope?.querySelectorAll<HTMLElement>('button, a') ?? [])].map((node) =>
      node.textContent?.trim(),
    );
  return { container, router, row, buttons };
}

it('gives each row one action: its linked session, a review to open, or GitHub for a fork', async () => {
  const list = ready('all', [
    item(1, {
      linkedSession: { sessionId: 'session_9', title: 'Review the parser', kind: 'review' },
    }),
    item(2),
    item(3, { isFork: true }),
  ]);
  const f = await render({ listProjectPullRequests: vi.fn(async () => list) });
  const linked = f.row(1)?.querySelector('a');
  expect(linked?.getAttribute('href')).toBe(
    '/sessions/session_9?panel=pr&repository=acme%2Fwidgets&pr=1',
  );
  expect(linked?.getAttribute('aria-label')).toBe('Open session: Review the parser');
  expect(f.row(1)?.querySelectorAll('button, a')).toHaveLength(1);
  expect(linked?.textContent).toContain('Review the parser');
  expect(f.row(2)?.querySelectorAll('button, a')).toHaveLength(1);
  expect(f.row(2)?.querySelector('button')?.textContent).toContain('#2');
  expect(f.row(2)?.querySelector('button')?.textContent).toContain('Change 2');
  expect(f.row(2)?.querySelector('button')?.textContent).toContain('Open review');
  expect(f.row(2)?.querySelector('button')?.getAttribute('aria-label')).toBeNull();
  const fork = f.row(3);
  expect(fork?.textContent).toContain('Fork');
  const link = fork?.querySelector('a');
  expect(f.buttons(fork)).toEqual(['View on GitHub']);
  expect(link?.getAttribute('href')).toBe('https://github.com/acme/widgets/pull/3');
  expect(link?.getAttribute('target')).toBe('_blank');
  expect(link?.getAttribute('rel')).toContain('noopener');
  const described = document.getElementById(link?.getAttribute('aria-describedby') ?? '');
  expect(described?.textContent).toBe(
    'A PR opened from a fork cannot be opened as a review session here.',
  );
});

it('makes each same-repo row one native link or button with title and badges inside, never a fork', async () => {
  const list = ready('all', [
    item(1, {
      linkedSession: { sessionId: 'session_9', title: 'Review the parser', kind: 'review' },
      checks: { passed: 1, failed: 0, pending: 0 },
    }),
    item(2, { isDraft: true }),
    item(3, { isFork: true }),
  ]);
  const f = await render({ listProjectPullRequests: vi.fn(async () => list) });
  for (const [number, tag, label] of [
    [1, 'A', 'Open session: Review the parser'],
    [2, 'BUTTON', null],
  ] as const) {
    const row = f.row(number);
    const targets = [...(row?.querySelectorAll<HTMLElement>('[data-row-target]') ?? [])];
    expect(targets).toHaveLength(1);
    const target = targets[0];
    expect(target?.tagName).toBe(tag);
    expect(target?.getAttribute('aria-label')).toBe(label);
    if (tag === 'BUTTON') {
      expect(target?.textContent).toContain(`#${number}`);
      expect(target?.textContent).toContain(`Change ${number}`);
      expect(target?.textContent).toContain('Open review');
    }
    expect(target?.querySelector(`[title="Change ${number}"]`)).not.toBeNull();
    expect(target?.querySelector('[data-slot="badge"]')).not.toBeNull();
    expect(target?.className).toContain('hover:bg-hover');
  }
  const fork = f.row(3);
  expect(fork?.querySelector('[data-row-target]')).toBeNull();
  expect(fork?.firstElementChild?.className).not.toContain('hover:bg-hover');
  expect(fork?.querySelector('a')?.textContent?.trim()).toBe('View on GitHub');
});

it('opens a review once and goes to its PR brief, and says why on that row when it cannot', async () => {
  const createPrReviewSession = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'pull request not found'))
    .mockResolvedValueOnce({
      session: {
        sessionId: 'session_new',
        reviewPrOrigin: { repository: 'acme/widgets', number: 7 },
      },
      created: true,
    });
  const f = await render({
    listProjectPullRequests: vi.fn(async () => ready('all', [item(7), item(8)])),
    createPrReviewSession,
  });
  const open = () => f.row(7)?.querySelector<HTMLButtonElement>('button[data-row-target]');
  await act(async () => open()?.click());
  await settle();
  const alerts = [...f.container.querySelectorAll('[role="alert"]')];
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toContain('#7');
  expect(f.row(7)?.parentElement?.contains(alerts[0] ?? null)).toBe(true);
  await act(async () => open()?.click());
  await settle();
  expect(createPrReviewSession).toHaveBeenCalledTimes(2);
  expect(createPrReviewSession).toHaveBeenLastCalledWith(
    'alpha',
    expect.objectContaining({ number: 7, expectedRepository: 'acme/widgets' }),
  );
  expect(f.router.state.location.pathname).toBe('/sessions/session_new');
  expect(f.router.state.location.search).toEqual({
    panel: 'pr',
    repository: 'acme/widgets',
    pr: 7,
    prView: 'brief',
  });
});

it('reads the new filter when it changes and never shows one filter’s rows under another', async () => {
  let release: (value: ProjectPullRequestList) => void = () => {};
  const listProjectPullRequests = vi.fn(
    async (_project: string, filter: ProjectPullRequestFilter) =>
      filter === 'all'
        ? ready('all', [item(1), item(2)])
        : new Promise<ProjectPullRequestList>((resolve) => {
            release = resolve;
          }),
  );
  const f = await render({ listProjectPullRequests });
  expect(f.row(1)).not.toBeNull();
  await act(async () => f.container.querySelector<HTMLButtonElement>('[role=combobox]')?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (node) => node.textContent === 'My PRs',
  );
  await act(async () => option?.focus());
  await act(async () =>
    option?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  await settle();
  expect(listProjectPullRequests).toHaveBeenLastCalledWith('alpha', 'mine');
  expect(f.row(1)).toBeNull();
  expect(f.container.querySelector('[role="status"]')?.textContent).toBe('Loading…');
  await act(async () => release(ready('mine', [item(5)])));
  await settle();
  expect(f.row(5)).not.toBeNull();
  expect(f.row(1)).toBeNull();
});

it('marks a cut list once, and names an empty list in one title line', async () => {
  const truncated = await render({
    listProjectPullRequests: vi.fn(async () => ready('all', [item(1)], true)),
  });
  expect(truncated.container.textContent).toContain('Partly read');
  for (const dispose of disposals.splice(0)) await dispose();
  const empty = await render({ listProjectPullRequests: vi.fn(async () => ready('all', [])) });
  const box = empty.container.querySelector('[data-slot="empty-state"]');
  expect(box?.textContent).toBe('No open pull requests');
  expect(empty.container.textContent).not.toContain('Partly read');
});

it('without gh says so alone, or above the last rows it observed', async () => {
  const alone = await render({
    listProjectPullRequests: vi.fn(async () => ({
      kind: 'gh_missing',
      repository: 'acme/widgets',
      filter: 'all',
      lastObserved: null,
    })),
  });
  expect(alone.container.querySelector('[data-slot="empty-state"]')?.textContent).toBe(
    'Install the GitHub CLI (gh) to see the pull request list here',
  );
  expect(alone.container.querySelector('time')).toBeNull();
  for (const dispose of disposals.splice(0)) await dispose();
  const kept = await render({
    listProjectPullRequests: vi.fn(async () => ({
      kind: 'gh_missing',
      repository: 'acme/widgets',
      filter: 'all',
      lastObserved: ready('all', [item(4)]),
    })),
  });
  expect(kept.container.querySelector('[role="alert"]')?.textContent).toBe(
    'Install the GitHub CLI (gh) to see the pull request list here',
  );
  expect(kept.row(4)).not.toBeNull();
  expect(kept.container.querySelector('time')?.getAttribute('dateTime')).toBe(OBSERVED);
  expect(kept.container.querySelector('[data-slot="empty-state"]')).toBeNull();
});

it('refreshes the signed-out project list after login elsewhere without offering a terminal', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'gh_signed_out', lastObserved: null })
      .mockResolvedValue(ready('all', [item(7)]));
    const f = await render({ listProjectPullRequests: list });
    expect(f.container.textContent).toContain('gh auth login');
    expect(f.buttons(f.container)).not.toContain('Sign in from the terminal');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(f.row(7)).not.toBeNull();
    expect(list.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ['alpha', 'all'],
      ['alpha', 'all'],
    ]);
  } finally {
    vi.useRealTimers();
  }
});
