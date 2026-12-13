// @vitest-environment jsdom
import { DesignKitProvider } from '@corral/react/components';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SessionTabs } from './SessionTabs.tsx';

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  pathname: '/sessions/s2',
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    activeOptions: _activeOptions,
    state: _state,
    ...props
  }: ComponentProps<'a'> & {
    to: string;
    params?: Record<string, string>;
    activeOptions?: unknown;
    state?: unknown;
  }) => (
    <a {...props} href={to.replace(/\$(\w+)/g, (_match, key: string) => params?.[key] ?? key)} />
  ),
  useNavigate: () => fixture.navigate,
  useRouter: () => ({
    invalidate: vi.fn(async () => {}),
    state: { location: { pathname: fixture.pathname } },
  }),
}));

const disposals: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  fixture.navigate.mockClear();
  fixture.pathname = '/sessions/s2';
});

afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

const tab = (
  sessionId: string,
  projectId: string,
  project: string,
  title: string,
  pinned = true,
  meeting = false,
) => ({
  sessionId,
  projectId,
  project,
  title,
  pinned,
  meeting,
  revision: 1,
});

async function mount(props: ComponentProps<typeof SessionTabs>) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const draw = (next: ComponentProps<typeof SessionTabs>) =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <SessionTabs {...next} />
        </DesignKitProvider>
      </IntlProvider>,
    );
  await act(async () => draw(props));
  return {
    container,
    rerender: (next: ComponentProps<typeof SessionTabs>) => act(async () => draw(next)),
  };
}

it('groups multi-project tabs by first-seen project without repeating per-tab project badges', async () => {
  const { container } = await mount({
    tabs: [
      tab('s1', 'alpha', 'Alpha', 'Meeting', true, true),
      tab('s2', 'beta', 'Beta', 'Design review', true),
      tab('s3', 'alpha', 'Alpha', 'Notes', true),
      tab('s4', 'beta', 'Beta', 'Current chat', false),
    ],
    activeId: 's4',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Current chat',
      switcher: <button type="button" aria-label="Switch conversation" />,
      projectSwitcher: (
        <button type="button" data-crumb="project" aria-label="Switch project: Beta">
          Beta
        </button>
      ),
    },
  });

  const groups = [...container.querySelectorAll<HTMLElement>('[data-project-group]')];
  expect(groups.map((group) => group.dataset.projectGroup)).toEqual(['alpha', 'beta']);

  const alphaLinks = [
    ...(groups[0]?.querySelectorAll<HTMLAnchorElement>('a[data-session-tab]') ?? []),
  ];
  const betaLinks = [
    ...(groups[1]?.querySelectorAll<HTMLAnchorElement>('a[data-session-tab]') ?? []),
  ];
  expect(alphaLinks.map((a) => a.dataset.sessionTab)).toEqual(['s1', 's3']);
  expect(betaLinks.map((a) => a.dataset.sessionTab)).toEqual(['s2', 's4']);

  expect(groups[0]?.textContent?.split('Alpha').length).toBe(2);
  expect(groups[1]?.textContent?.split('Beta').length).toBe(2);
  expect(groups[1]?.querySelector('[data-crumb="project"]')).not.toBeNull();
  expect(groups[1]?.querySelector('h2')?.textContent).toContain('Current chat');
  expect(container.querySelector('[data-topbar-tabs]')).not.toBeNull();
});

it('collapses and expands an inactive project group while keeping all tabs reachable via Open conversations', async () => {
  const { container, rerender } = await mount({
    tabs: [
      tab('s1', 'alpha', 'Alpha', 'Meeting', true, true),
      tab('s2', 'alpha', 'Alpha', 'Notes', true),
      tab('s3', 'beta', 'Beta', 'Active chat', false),
    ],
    activeId: 's3',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Active chat',
      switcher: <button type="button" aria-label="Switch conversation" />,
      projectSwitcher: (
        <button type="button" data-crumb="project" aria-label="Switch project: Beta">
          Beta
        </button>
      ),
    },
  });

  const toggle = container.querySelector<HTMLButtonElement>('[data-project-group-toggle="alpha"]');
  expect(toggle).not.toBeNull();
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');

  await act(async () => toggle?.click());
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  expect(toggle?.textContent).toContain('2');
  expect(container.querySelector('a[data-session-tab="s1"]')).toBeNull();
  expect(container.querySelector('a[data-session-tab="s2"]')).toBeNull();
  expect(container.querySelector('a[data-session-tab="s3"]')).not.toBeNull();
  expect(container.querySelector('button[aria-label="Open conversations"]')).not.toBeNull();

  // Counterexample: navigating into a session inside a collapsed group always shows that group open.
  await rerender({
    tabs: [
      tab('s1', 'alpha', 'Alpha', 'Meeting', true, true),
      tab('s2', 'alpha', 'Alpha', 'Notes', true),
      tab('s3', 'beta', 'Beta', 'Active chat', false),
    ],
    activeId: 's1',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Meeting',
      switcher: <button type="button" aria-label="Switch conversation" />,
      projectSwitcher: (
        <button type="button" data-crumb="project" aria-label="Switch project: Alpha">
          Alpha
        </button>
      ),
    },
  });

  expect(container.querySelector('a[data-session-tab="s1"]')).not.toBeNull();
  expect(container.querySelector('a[data-session-tab="s2"]')).not.toBeNull();
});

it('keeps single-project tabs flat without project group capsules', async () => {
  const { container } = await mount({
    tabs: [
      tab('s1', 'alpha', 'Alpha', 'Pinned', true),
      tab('s2', 'alpha', 'Alpha', 'Recent', false),
    ],
    activeId: 's2',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Recent',
      switcher: <button type="button" aria-label="Switch conversation" />,
    },
  });

  expect(container.querySelectorAll('[data-project-group]')).toHaveLength(0);
  expect(container.querySelectorAll('a[data-session-tab]')).toHaveLength(2);
  expect(container.querySelector('h2')?.textContent).toContain('Recent');
});

it('keeps active and inactive tab anatomy invariant and parks the conversation switcher outside tab pills', async () => {
  const tabs = [
    tab('s1', 'alpha', 'Alpha', 'Meeting', true, true),
    tab('s2', 'beta', 'Beta', 'Design review', true),
  ];
  const { container, rerender } = await mount({
    tabs,
    activeId: 's2',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Design review',
      switcher: <button type="button" aria-label="Switch conversation" />,
      projectSwitcher: (
        <button type="button" data-crumb="project" aria-label="Switch project: Beta">
          Beta
        </button>
      ),
    },
  });

  const checkInvariants = (activeId: string, inactiveProject: string) => {
    const nav = container.querySelector('nav[aria-label="Session tabs"]');
    const switcher = nav?.querySelector('button[aria-label="Switch conversation"]');
    expect(switcher).not.toBeNull();
    expect(switcher?.closest('[data-tab-trailing]')).not.toBeNull();
    expect(switcher?.closest('[data-selected]')).toBeNull();

    const links = [...container.querySelectorAll<HTMLAnchorElement>('a[data-session-tab]')];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.querySelector('svg')).not.toBeNull();
      expect(link.className).toContain('max-w-48');
      expect(link.querySelector('.session-tab-label')?.getAttribute('data-label')).toBe(
        link.textContent,
      );
    }
    const activeLink = container.querySelector(`a[data-session-tab="${activeId}"]`);
    expect(activeLink?.getAttribute('aria-current')).toBe('page');
    const toggle = container.querySelector(`[data-project-group-toggle="${inactiveProject}"]`);
    expect(toggle?.querySelector('svg')).not.toBeNull();
  };

  checkInvariants('s2', 'alpha');

  await rerender({
    tabs,
    activeId: 's1',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: {
      title: 'Meeting',
      switcher: <button type="button" aria-label="Switch conversation" />,
      projectSwitcher: (
        <button type="button" data-crumb="project" aria-label="Switch project: Alpha">
          Alpha
        </button>
      ),
    },
  });

  checkInvariants('s1', 'beta');
});

it('keeps single-project desktop inline tabs in a project capsule across 1-tab and multi-tab states', async () => {
  const one = [tab('s1', 'alpha', 'Alpha', 'Meeting', true, true)];
  const two = [...one, tab('s2', 'alpha', 'Alpha', 'Notes', false)];
  const inline = {
    title: 'Meeting',
    switcher: <button type="button" aria-label="Switch conversation" />,
    projectSwitcher: (
      <button type="button" data-crumb="project" aria-label="Switch project: Alpha">
        Alpha
      </button>
    ),
  };
  const { container, rerender } = await mount({
    tabs: one,
    activeId: 's1',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline,
  });

  expect(container.querySelectorAll('[data-project-group="alpha"]')).toHaveLength(1);
  expect(container.querySelector('[data-topbar-single-tab]')).not.toBeNull();
  expect(
    container.querySelector('[data-project-group="alpha"] [data-crumb="project"]'),
  ).not.toBeNull();

  await rerender({
    tabs: two,
    activeId: 's2',
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inline: { ...inline, title: 'Notes' },
  });

  expect(container.querySelectorAll('[data-project-group="alpha"]')).toHaveLength(1);
  expect(container.querySelector('[data-topbar-tabs]')).not.toBeNull();
  expect(container.querySelectorAll('a[data-session-tab]')).toHaveLength(2);
});
