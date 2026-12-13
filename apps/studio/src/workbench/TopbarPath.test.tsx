// @vitest-environment jsdom
import type { ProjectSummary, WorkSession } from '@corral/core';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { TopbarPath } from './TopbarPath.tsx';
import { TOPBAR_TIERS, topbarLayout } from './topbarTier.ts';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
// The bar's tier is measured in the browser; here a test names the tier it is at.
const fixture = vi.hoisted(() => ({ tier: 0 }));
vi.mock('./TopbarSlot.tsx', async (original) => ({
  ...(await original<typeof import('./TopbarSlot.tsx')>()),
  useTopbarLayout: () => topbarLayout(fixture.tier),
}));

const createdAt = '2026-11-01T00:00:00.000Z';
const alpha: ProjectSummary = {
  projectId: 'alpha',
  name: 'Alpha',
  description: '',
  revision: 1,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
};

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  fixture.tier = 0;
});

async function render(props: Partial<ComponentProps<typeof TopbarPath>>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TopbarPath
          pathname="/"
          projects={[alpha]}
          sessions={[]}
          runs={[]}
          pageTitle=""
          onOpenSession={() => {}}
          crumbs={() => {}}
          {...props}
        />
      </IntlProvider>,
    ),
  );
  return container;
}

it.each([
  ['/inbox', 'Needs you'],
  ['/library/teams', 'Library'],
  ['/projects', 'All projects'],
  ['/replay', 'Replay'],
  ['/review/session_1', 'Brief'],
])(
  'starts the path on %s with the page name instead of the project placeholder',
  async (pathname, name) => {
    const container = await render({ pathname });
    const nav = container.querySelector('nav');
    expect(nav?.textContent?.trim()).toBe(name);
    expect(nav?.textContent).not.toContain('All projects…');
    expect(nav?.querySelector('[data-crumb="project"]')).toBeNull();
  },
);

it('keeps the project menu at the start of a project’s path', async () => {
  const container = await render({ pathname: '/projects/alpha', projectId: 'alpha' });
  const switcher = container.querySelector('nav button[data-crumb="project"]');
  expect(switcher?.getAttribute('aria-label')).toBe('Switch project: Alpha');
  expect(switcher?.textContent).toContain('Alpha');
});

const session = {
  sessionId: 'current',
  projectId: 'alpha',
  title: 'Fix the login redirect',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
  entries: [],
} as unknown as WorkSession;

it.each(TOPBAR_TIERS.map((tier, index) => [tier, index] as const))(
  'keeps the open session’s name in the path at the %s tier',
  async (_tier, index) => {
    fixture.tier = index;
    const container = await render({
      pathname: '/sessions/current',
      projectId: 'alpha',
      sessionId: 'current',
      sessions: [session],
      pageTitle: session.title,
    });
    const name = container.querySelector('nav [data-crumb="current"]');
    expect(name?.tagName).toBe('H2');
    expect(name?.querySelector('[data-crumb-label]')?.textContent).toBe('Fix the login redirect');
    // The project stays reachable: by name while there is room, then as its icon.
    const project = container.querySelector('nav button[data-crumb="project"]');
    expect(project?.getAttribute('aria-label')).toBe('Switch project: Alpha');
    if (topbarLayout(index).project === 'name') expect(project?.textContent).toContain('Alpha');
    else {
      expect(project?.textContent).toBe('');
      expect(project?.querySelector('svg')).not.toBeNull();
    }
  },
);

it('keeps a page’s own name at the narrowest tier', async () => {
  fixture.tier = TOPBAR_TIERS.length - 1;
  const container = await render({ pathname: '/inbox' });
  const name = container.querySelector('nav [data-crumb="current"]');
  expect(name?.textContent).toBe('Needs you');
  expect(name?.getAttribute('aria-current')).toBe('page');
});

const parent = {
  ...session,
  sessionId: 'parent',
  title: 'Rework the sign-in flow',
} as WorkSession;
const child = {
  ...session,
  sessionId: 'child',
  title: 'Try the cookie fix',
  parentSessionId: 'parent',
} as WorkSession;

it.each(TOPBAR_TIERS.map((tier, index) => [tier, index] as const))(
  'opens the parent of a sub-session with no commits from the path at the %s tier',
  async (_tier, index) => {
    fixture.tier = index;
    const opened: string[] = [];
    const container = await render({
      pathname: '/sessions/child',
      projectId: 'alpha',
      sessionId: 'child',
      parentSessionId: 'parent',
      sessions: [parent, child],
      pageTitle: child.title,
      onOpenSession: (sessionId) => opened.push(sessionId),
    });
    const crumbs = [...container.querySelectorAll('nav [data-crumb]')].map((item) =>
      item.getAttribute('data-crumb'),
    );
    expect(crumbs).toEqual(['project', 'parent', 'current']);
    const crumb = container.querySelector<HTMLElement>('nav [data-crumb="parent"]');
    expect(crumb?.getAttribute('aria-label')).toBe(
      'Open parent conversation: Rework the sign-in flow',
    );
    if (topbarLayout(index).project === 'name')
      expect(crumb?.textContent).toBe('Rework the sign-in flow');
    else expect(crumb?.querySelector('svg')).not.toBeNull();
    await act(async () => crumb?.click());
    expect(opened).toEqual(['parent']);
  },
);

it('leaves the parent out of the path when the parent is not listed', async () => {
  const container = await render({
    pathname: '/sessions/child',
    projectId: 'alpha',
    sessionId: 'child',
    parentSessionId: 'archived-parent',
    sessions: [child],
    pageTitle: child.title,
  });
  expect(container.querySelector('nav [data-crumb="parent"]')).toBeNull();
  expect(container.querySelector('nav [data-crumb="current"]')).not.toBeNull();
});

it.each(TOPBAR_TIERS.map((tier, index) => [tier, index] as const))(
  'starts the sub-session path with its tab strip at the %s tier',
  async (_tier, index) => {
    fixture.tier = index;
    const container = await render({
      pathname: '/sessions/child',
      projectId: 'alpha',
      sessionId: 'child',
      parentSessionId: 'parent',
      sessions: [parent, child],
      pageTitle: child.title,
      sessionTab: ({ switcher, parentCrumb }) => (
        <nav aria-label="Session tabs">
          {parentCrumb}
          {switcher}
        </nav>
      ),
    });
    const project = container.querySelector<HTMLButtonElement>('button[data-crumb="project"]');
    const strip = container.querySelector('nav[aria-label="Session tabs"]');
    expect(project).toBeNull();
    expect(container.querySelector('nav')?.firstElementChild).toBe(strip);
    expect(strip?.querySelector('[data-crumb="parent"]')?.getAttribute('aria-label')).toBe(
      'Open parent conversation: Rework the sign-in flow',
    );
    const picker = strip?.querySelector('button[aria-label="Switch conversation"]');
    expect(picker?.getAttribute('aria-haspopup')).toBe('menu');
    if (topbarLayout(index).project === 'name') expect(picker?.textContent).toBe('Conversation');
    else expect(picker?.querySelector('svg')).not.toBeNull();
  },
);
