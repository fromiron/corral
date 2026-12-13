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
    },
  });

  const groups = [...container.querySelectorAll<HTMLElement>('[data-project-group]')];
  expect(groups.map((group) => group.dataset.projectGroup)).toEqual(['alpha', 'beta']);

  const recent = container.querySelector('[data-tab-recent] a');
  expect(recent?.getAttribute('data-session-tab')).toBe('s4');
  expect(recent?.closest('[data-project-group]')).toBeNull();
  expect(container.querySelector('a[data-session-tab]')).toBe(recent);
  expect(container.querySelector('[data-project-group-toggle]')).toBeNull();
  const alphaLinks = [
    ...(groups[0]?.querySelectorAll<HTMLAnchorElement>('a[data-session-tab]') ?? []),
  ];
  const betaLinks = [
    ...(groups[1]?.querySelectorAll<HTMLAnchorElement>('a[data-session-tab]') ?? []),
  ];
  expect(alphaLinks.map((a) => a.dataset.sessionTab)).toEqual(['s1', 's3']);
  expect(betaLinks.map((a) => a.dataset.sessionTab)).toEqual(['s2']);

  expect(groups[0]?.textContent?.split('Alpha').length).toBe(2);
  expect(groups[1]?.textContent?.split('Beta').length).toBe(2);
  expect(groups[1]?.querySelector('[aria-expanded]')).toBeNull();
  expect(groups[1]?.querySelector('[data-crumb="project"]')).toBeNull();
  expect(container.querySelector('h2')?.textContent).toBe('Current chat');
  expect(container.querySelector('[data-topbar-tabs]')).not.toBeNull();
});

it('collapses and expands a narrow strip’s inactive project group while keeping all tabs reachable via Open conversations', async () => {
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
    desktop: false,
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

  await act(async () => toggle?.click());
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelectorAll('a[data-session-tab]')).toHaveLength(3);
  expect(container.querySelector('button[aria-label="Open conversations"]')).toBeNull();
  await act(async () => toggle?.click());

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
    desktop: false,
  });

  expect(container.querySelector('a[data-session-tab="s1"]')).not.toBeNull();
  expect(container.querySelector('a[data-session-tab="s2"]')).not.toBeNull();
  expect(container.querySelector('[data-project-group-toggle="alpha"]')).toBeNull();
  expect(container.querySelector('[data-project-group-toggle="beta"]')).not.toBeNull();
});

it('shows available pins from another project when the open project has no tabs', async () => {
  const { container } = await mount({
    tabs: [tab('s1', 'alpha', 'Alpha', 'Pinned'), tab('s2', 'alpha', 'Alpha', 'Recent', false)],
    activeId: undefined,
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    inlineBar: true,
    projectId: 'beta',
  });
  expect(container.querySelector('[data-project-group-toggle]')).toBeNull();
  expect(container.querySelector('[data-project-group="alpha"] a')?.textContent).toBe('Pinned');
  expect(container.querySelectorAll('a[data-session-tab]')).toHaveLength(2);
  expect(container.querySelector('a[data-session-tab]')?.textContent).toBe('Recent');
  expect(container.querySelector('button[aria-label="Open conversations"]')).toBeNull();
});

it('omits the project heading for one project beside a non-conversation path', async () => {
  const { container } = await mount({
    tabs: [
      tab('s1', 'alpha', 'Alpha', 'Pinned', true),
      tab('s2', 'alpha', 'Alpha', 'Recent', false),
    ],
    activeId: undefined,
    remove: vi.fn(),
    pending: null,
    togglePin: vi.fn(async () => {}),
    desktop: true,
    inlineBar: true,
  });

  expect(container.querySelectorAll('[data-project-group]')).toHaveLength(0);
  expect(container.querySelectorAll('a[data-session-tab]')).toHaveLength(2);
  expect(container.querySelector('h2')).toBeNull();
  expect(container.querySelector('[aria-current="page"]')).toBeNull();
});

it('keeps one title and a separate conversation picker when the active project changes', async () => {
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
    },
  });

  const checkInvariants = (activeId: string, inactiveProject: string) => {
    const nav = container.querySelector('nav[aria-label="Session tabs"]');
    const switcher = nav?.querySelector('button[aria-label="Switch conversation"]');
    expect(switcher).not.toBeNull();
    expect(switcher?.closest('[data-tab-trailing]')).not.toBeNull();
    expect(switcher?.closest('[data-project-group]')).toBeNull();
    expect(nav?.querySelectorAll('h2')).toHaveLength(1);
    expect(nav?.querySelector('h2 a')?.getAttribute('href')).toBe(`/sessions/${activeId}`);
    expect(nav?.querySelector('[data-project-group-toggle]')).toBeNull();
    expect(nav?.querySelector('[data-active-group] [aria-expanded]')).toBeNull();
    expect(container.querySelector('button[aria-label="Open conversations"]')).toBeNull();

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
    expect(nav?.querySelectorAll('[data-selected]')).toHaveLength(1);
    expect(nav?.querySelector('[data-selected] a')).toBe(activeLink);
    expect(nav?.querySelector('[data-crumb="current"]')).toBe(activeLink);
    expect(nav?.querySelector(`[data-project-group="${inactiveProject}"] a`)).not.toBeNull();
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
    },
  });

  checkInvariants('s1', 'beta');
});

it('keeps a non-interactive project caption before one or several inline tabs', async () => {
  const one = [tab('s1', 'alpha', 'Alpha', 'Meeting', true, true)];
  const two = [...one, tab('s2', 'alpha', 'Alpha', 'Notes', false)];
  const inline = {
    title: 'Meeting',
    switcher: <button type="button" aria-label="Switch conversation" />,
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
  expect(container.querySelector('[data-project-group="alpha"]')?.textContent).toBe('AlphaMeeting');
  expect(container.querySelector('[data-project-group-toggle]')).toBeNull();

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
  expect(container.querySelector('h2')?.textContent).toBe('Notes');
  expect(container.querySelector('[data-project-group="alpha"]')?.textContent).toBe('AlphaMeeting');
  expect(container.querySelector('[data-tab-recent]')?.textContent).toBe('Notes');
  expect(
    container.querySelector('[data-tab-recent] button[aria-label="Close Notes, Alpha"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-project-group-toggle]')).toBeNull();
});
