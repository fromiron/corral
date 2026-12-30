// @vitest-environment jsdom
import { ApiError, RestCorralRepository } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import type { ProjectSummary, RunSummary, WorkSession } from '@corral/core';
import { DesignKitProvider, fontWeights, SidebarProvider } from '@corral/react/components';
import { act, type ComponentProps, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { currentProject, setCurrentProject } from '../projects.ts';
import { shortcutLabel } from '../shortcuts.ts';
import { useConnectionState } from './ConnectionIndicator.tsx';
import {
  followedRow,
  Sidebar,
  SidebarDrawer,
  setSidebarOpen,
  sidebarRowHeights,
} from './Sidebar.tsx';
import { forgetSharedPresenceHolds } from './useSettledPresence.ts';

const fixture = vi.hoisted(() => ({
  collapsed: {} as Record<string, boolean>,
  pathname: '/projects/alpha',
  scrollToIndex: vi.fn<(index: number) => void>(),
  virtualCount: 0,
  desktop: null as { droppedFolderPath(file: File): string | null } | null,
  navigate: vi.fn(),
  services: { repository: {}, mode: 'demo', live: false } as Record<string, unknown>,
  profiles: [] as { available: boolean }[] | null,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    hash,
    activeOptions: _activeOptions,
    ...props
  }: ComponentProps<'a'> & {
    to: string;
    params?: Record<string, string>;
    search?: unknown;
    hash?: string;
    activeOptions?: unknown;
  }) => (
    <a
      {...props}
      href={`${to.replace(/\$(\w+)/g, (_match, key: string) => params?.[key] ?? key)}${hash ? `#${hash}` : ''}`}
      // What the link carries in its search, as the router would write it.
      data-search={search === undefined ? undefined : JSON.stringify(search)}
    />
  ),
  useNavigate: () => fixture.navigate,
  useRouter: () => ({ invalidate: vi.fn(async () => {}) }),
  useRouterState: ({
    select,
  }: {
    select: (state: {
      location: { pathname: string; href: string; search: Record<string, unknown> };
      matches: [];
    }) => unknown;
  }) =>
    select({
      location: {
        pathname: fixture.pathname.split('?')[0] as string,
        href: fixture.pathname,
        search: Object.fromEntries(new URLSearchParams(fixture.pathname.split('?')[1] ?? '')),
      },
      matches: [],
    }),
}));
vi.mock('../services.tsx', () => ({
  useServices: () => fixture.services,
}));
vi.mock('../desktop.tsx', () => ({
  get desktop() {
    return fixture.desktop;
  },
}));
vi.mock('../shortcutBindings.ts', async (original) => ({
  ...(await original<typeof import('../shortcutBindings.ts')>()),
  useShortcutBindings() {},
}));
vi.mock('../pages/Workbench.tsx', async (original) => ({
  ...(await original<typeof import('../pages/Workbench.tsx')>()),
  useRemembered: () => useState(fixture.collapsed),
}));
vi.mock('./navigation.ts', async (original) => ({
  ...(await original<typeof import('./navigation.ts')>()),
  useSettingsNavigation: () => ({
    link: (section: string) => ({ to: '/', search: { settings: section } }),
  }),
}));
vi.mock('./useModels.ts', () => ({ useModelProfiles: () => fixture.profiles }));

interface VirtualOptions {
  count: number;
  estimateSize(index: number): number;
  getItemKey?(index: number): string | number;
}

// jsdom has no viewport layout. Keep an eight-row window while rendering the real
// Sidebar and kit hierarchy; moving to an unmounted row must change that window.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: VirtualOptions) => {
    const [start, setStart] = useState(0);
    const current = useRef({ options, start });
    current.current = { options, start };
    fixture.virtualCount = options.count;
    return useMemo(() => {
      // The real cache includes scrollMargin in `start`. Tests keep it at 0, so
      // a running sum matches what the sidebar subtracts back out.
      const sizeAt = (index: number) => current.current.options.estimateSize(index);
      return {
        getTotalSize: () =>
          Array.from({ length: current.current.options.count }, (_, index) => sizeAt(index)).reduce(
            (total, size) => total + size,
            0,
          ),
        get measurementsCache() {
          const { options: next } = current.current;
          let top = 0;
          return Array.from({ length: next.count }, (_, index) => {
            const size = sizeAt(index);
            const item = {
              index,
              key: next.getItemKey?.(index) ?? index,
              start: top,
              size,
              end: top + size,
              lane: 0,
            };
            top += size;
            return item;
          });
        },
        getVirtualItems: () => {
          const { options: next, start: first } = current.current;
          const offset = Math.min(first, Math.max(0, next.count - 8));
          let top = Array.from({ length: offset }, (_, index) => sizeAt(index)).reduce(
            (total, size) => total + size,
            0,
          );
          return Array.from({ length: Math.min(8, next.count - offset) }, (_, relative) => {
            const index = offset + relative;
            const size = sizeAt(index);
            const item = { index, key: next.getItemKey?.(index) ?? index, start: top, size };
            top += size;
            return item;
          });
        },
        measure: () => {},
        scrollToIndex: (index: number) => {
          fixture.scrollToIndex(index);
          setStart(Math.max(0, index - 3));
        },
      };
    }, []);
  },
}));

const createdAt = '2026-11-01T00:00:00.000Z';
const project = (projectId: string, name: string): ProjectSummary => ({
  projectId,
  name,
  description: '',
  revision: 1,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
});
const sessions: WorkSession[] = Array.from({ length: 500 }, (_, index) => ({
  sessionId: `session_${index}`,
  projectId: index === 499 ? 'beta' : 'alpha',
  choice: null,
  title: index === 123 ? 'Pinned conversation' : `Conversation ${index}`,
  objective: index === 250 ? 'Objective needle' : '',
  pinned: index === 123,
  revision: 1,
  createdAt,
  updatedAt: new Date(Date.parse(createdAt) - index * 1000).toISOString(),
  archivedAt: null,
  autoStart: true,
  entries: [],
}));
type Model = ComponentProps<typeof Sidebar>['model'];
const model: Model = {
  projects: [project('alpha', 'Alpha'), project('beta', 'Beta')],
  sessions,
  runs: [],
  inbox: 0,
  waiting: [],
  asks: {},
  terminalAttention: [],
  error: null,
  current: 'alpha',
};

const disposals: (() => Promise<void>)[] = [];
beforeEach(() => {
  fixture.desktop = null;
  fixture.collapsed = {};
  fixture.pathname = '/projects/alpha';
  fixture.navigate.mockClear();
  fixture.services = { repository: {}, mode: 'demo', live: false };
  fixture.profiles = [];
  fixture.virtualCount = 0;
  fixture.scrollToIndex.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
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
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  // Run ids repeat across cases; the views' shared memory of ended runs must not.
  forgetSharedPresenceHolds();
});

function TestSidebar({ model, drawer }: { model: Model; drawer?: boolean }) {
  const connection = useConnectionState();
  return drawer ? (
    <SidebarDrawer model={model} connection={connection} open onOpenChange={() => {}} />
  ) : (
    <Sidebar model={model} connection={connection} />
  );
}

async function mount(
  overrides: Partial<Model> = {},
  density: 'default' | 'compact' = 'default',
  open = true,
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const draw = (next: Partial<Model>) =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider size={density}>
          <SidebarProvider persist={false} shortcut={null} mobileBreakpoint={0} defaultOpen={open}>
            <TestSidebar model={{ ...model, ...next }} />
          </SidebarProvider>
        </DesignKitProvider>
      </IntlProvider>,
    );
  await act(async () => draw(overrides));
  lastDraw = draw;
  return container;
}
let lastDraw: ((next: Partial<Model>) => void) | null = null;
/** Draws the last mounted sidebar again with a new model, as the run list poll does. */
async function redraw(overrides: Partial<Model>) {
  await act(async () => lastDraw?.(overrides));
}

function conversationLinks(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLAnchorElement>('a[href^="/sessions/"]')];
}

const note = (link: Element | undefined) =>
  link?.querySelector('[data-session-line="note"]')?.textContent;

it('virtualizes 500 conversations with pins above projects', async () => {
  const container = await mount();
  const links = conversationLinks(container);
  expect(links.length).toBeGreaterThan(0);
  expect(links.length).toBeLessThan(30);
  expect(links[0]?.getAttribute('href')).toBe('/sessions/session_123');
  expect(links[1]?.getAttribute('href')).toBe('/sessions/session_0');
  expect(note(links[0])).toBe('Alpha');
  expect(links[0]?.closest('[data-sidebar="menu-sub"]')).toBeNull();
  const submenu = links[1]?.closest('[data-sidebar="menu-sub"]');
  expect(submenu?.tagName).toBe('UL');
  expect(
    submenu
      ?.closest('[data-sidebar="menu-item"]')
      ?.querySelector('a[href="/projects/alpha"]')
      ?.getAttribute('href'),
  ).toBe('/projects/alpha');
});

it('folds pins independently and returns the last pin to its folder', async () => {
  const items = [sessions[123]!, { ...sessions[499]!, pinned: true }];
  const container = await mount({ sessions: items });
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Pinned"]');
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  expect(conversationLinks(container).map((link) => link.getAttribute('href'))).toEqual([
    '/sessions/session_123',
    '/sessions/session_499',
  ]);
  expect(note(conversationLinks(container)[1])).toBe('Beta');
  expect(container.textContent).not.toContain(messages.Workbench.noSessions);
  await act(async () => toggle?.click());
  expect(conversationLinks(container)).toHaveLength(0);
  expect(container.querySelectorAll('a[data-project-row]')).toHaveLength(2);
  await redraw({ sessions: items.map((item) => ({ ...item, pinned: false })) });
  expect(container.querySelector('button[aria-label="Pinned"]')).toBeNull();
  expect(container.querySelectorAll('[data-sidebar="menu-sub"] [data-session-row]')).toHaveLength(
    2,
  );
});

describe('the row a focus follows after its action', () => {
  type Rows = Parameters<typeof followedRow>[1];
  const alpha = { kind: 'project', project: project('alpha', 'Alpha') } as const;
  const conversation = (index: number, pinned = false) =>
    ({ kind: 'session', session: { ...sessions[index]!, pinned }, depth: 0 }) as const;
  const before: Rows = [alpha, conversation(0), conversation(1), conversation(2)];
  const follow = (key: string, now: Rows, shown = (index: number) => index >= 0) =>
    followedRow(key, before, now, shown);

  it('is the same conversation where pinning moved it', () => {
    expect(follow('session_2', before)).toBeNull();
    const pinned = [conversation(2, true), alpha, conversation(0), conversation(1)];
    expect(follow('session_2', pinned)).toBe(0);
  });

  it('stays beside the place it left when the row went out of view', () => {
    const pinned = [conversation(2, true), alpha, conversation(0), conversation(1)];
    expect(follow('session_2', pinned, (index) => index > 0)).toBe(3);
  });

  it('is the next conversation once it is archived, else the row above', () => {
    expect(follow('session_1', [alpha, conversation(0), conversation(2)])).toBe(2);
    expect(follow('session_2', [alpha, conversation(0), conversation(1)])).toBe(2);
  });
});

it('moves End to an unmounted conversation in the last project and Home back to the first', async () => {
  const container = await mount();
  const first = container.querySelector<HTMLAnchorElement>(
    '[data-sidebar-index] a[href="/projects/alpha"]',
  );
  if (!first) throw new Error('Missing first project link');
  expect(container.querySelector('a[href="/sessions/session_499"]')).toBeNull();
  await act(async () => {
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(fixture.scrollToIndex).toHaveBeenLastCalledWith(fixture.virtualCount - 1);
  expect(document.activeElement?.getAttribute('href')).toBe('/sessions/session_499');
  expect(conversationLinks(container).length).toBeLessThan(30);
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(document.activeElement?.getAttribute('href')).toBe('/sessions/session_123');
});

it('keeps list navigation away from conversation actions and opens their menu with ArrowDown', async () => {
  const container = await mount();
  const actions = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Actions for Pinned conversation"]',
  );
  if (!actions) throw new Error('Missing pinned conversation actions');
  const end = new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true });
  await act(async () => {
    actions.focus();
    actions.dispatchEvent(end);
  });
  expect(end.defaultPrevented).toBe(true);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(fixture.scrollToIndex).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(actions);
  await act(async () => {
    actions.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(fixture.scrollToIndex).not.toHaveBeenCalled();
  expect(document.activeElement?.getAttribute('href')).not.toBe('/sessions/session_0');
});

const run = (sessionId: string, status: RunSummary['status'], startedAt: string): RunSummary => ({
  runId: `${sessionId}:${startedAt}`,
  sessionId,
  projectId: 'alpha',
  requestId: `${sessionId}:${startedAt}`,
  round: 1,
  status,
  startedAt,
});
const attention = (kind: NeedsYouItem['kind'], sessionId: string): NeedsYouItem => ({
  projectId: 'alpha',
  kind,
  sessionId,
  sessionTitle: sessionId,
  runId: null,
  detail: null,
  ...(kind === 'uncertain_terminal' ? { terminalId: `${sessionId}_pty` } : {}),
});

/** Text a person reads: the kit draws each label twice, once hidden to reserve its bold width. */
function visibleText(element: Element | null | undefined) {
  if (!element) return undefined;
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim();
}

it('keeps the destinations above the scrolling conversations and creates chats in the current project', async () => {
  const container = await mount();
  const places = container.querySelector('nav[aria-label="Workspace navigation"]');
  expect(
    [...places!.querySelectorAll('a')].map((a) => [visibleText(a), a.getAttribute('href')]),
  ).toEqual([
    ['New conversation', '/projects/alpha'],
    ['Needs you', '/inbox'],
    ['Issues', '/issues'],
    ['Pull requests', '/pulls'],
    ['Library', '/library/skills'],
  ]);
  expect(places?.closest('[data-sidebar="content"]')).toBeNull();
  expect(container.querySelector('[data-sidebar="footer"]')?.textContent).toContain('Settings');
  expect(
    container.querySelector('[data-sidebar="footer"] button[aria-label="Usage"]'),
  ).not.toBeNull();
});

it.each(['/inbox', '/library/skills', '/projects', '/compare', '/runs/one'])(
  'keeps the same sidebar and conversations on %s',
  async (path) => {
    fixture.pathname = path;
    const container = await mount();
    expect(container.querySelector('[data-session-row="session_0"]')).not.toBeNull();
    expect(container.querySelector('[data-app-search]')).not.toBeNull();
    expect(container.querySelectorAll('[data-focus-region="sidebar"]')).toHaveLength(1);
  },
);

it.each([true, false])('keeps all its controls in one named region, open %s', async (open) => {
  const container = await mount({}, 'default', open);
  const areas = [...container.querySelectorAll('aside')];
  expect(areas.map((area) => area.getAttribute('aria-label'))).toEqual(['Sidebar']);
  const controls = [...container.querySelectorAll('button, input, a')];
  expect(controls.length).toBeGreaterThan(0);
  expect(controls.every((control) => areas[0]?.contains(control))).toBe(true);
});

it('folds to a strip of the same entries as icons, and leaves the hidden list out of reach', async () => {
  fixture.pathname = '/library/skills';
  const container = await mount({ inbox: 3, recent: 'session_7' }, 'default', false);
  const strip = container.querySelector('nav[data-focus-region="sidebar"]');
  expect(
    [...strip!.querySelectorAll('a, button')].map((item) => [
      item.getAttribute('aria-label'),
      item.getAttribute('href'),
    ]),
  ).toEqual([
    ['All projects', '/projects'],
    ['Commands and global search', null],
    ['New conversation', '/projects/alpha'],
    ['Needs you', '/inbox'],
    ['Issues', '/issues'],
    ['Pull requests', '/pulls'],
    ['Library', '/library/skills'],
    ['Chats', '/sessions/session_7'],
    ['Usage', null],
    ['Settings', null],
  ]);
  expect(strip?.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  expect(strip?.querySelector('[aria-current="page"]')?.getAttribute('aria-label')).toBe('Library');
  expect(strip?.querySelector('[data-count]')?.textContent).toBe('3');
  expect(container.querySelectorAll('[data-focus-region="sidebar"]')).toHaveLength(1);
  expect(container.querySelector('[data-session-row]')?.closest('[inert]')).not.toBeNull();
});

it('puts the number of Needs you items on its badge, never a count of its own', async () => {
  const container = await mount({
    runs: [
      run('session_0', 'awaiting_user', '2026-11-01T00:00:00Z'),
      run('session_1', 'running', '2026-11-01T00:00:00Z'),
    ],
    terminalAttention: [attention('uncertain_terminal', 'session_499')],
    // Every project's items: the run, the terminal and a request queued in another project.
    inbox: 3,
  });
  const needsYou = container.querySelector<HTMLAnchorElement>('a[href="/inbox"]');
  expect(visibleText(needsYou)).toBe('Needs you');
  const badge = needsYou?.parentElement?.querySelector('[aria-hidden="true"][data-count]');
  expect(badge?.textContent).toBe('3');
});

it('keeps Needs you without a number when it holds nothing, whatever the runs', async () => {
  const container = await mount({
    runs: [
      run('session_0', 'awaiting_user', '2026-11-01T00:00:00Z'),
      run('session_1', 'failed', '2026-11-01T00:00:00Z'),
    ],
  });
  const needsYou = container.querySelector<HTMLAnchorElement>('a[href="/inbox"]');
  expect(needsYou).not.toBeNull();
  expect(needsYou?.parentElement?.querySelector('[data-count]')).toBeNull();
});

it('marks the primary entry for the path active', async () => {
  fixture.pathname = '/library/resources';
  const container = await mount();
  expect(container.querySelector('a[href="/library/skills"]')?.getAttribute('aria-current')).toBe(
    'page',
  );
  expect(container.querySelector('a[href="/inbox"]')?.getAttribute('aria-current')).toBeNull();
});

it('opens the palette from the read-only search, carrying the typed character', async () => {
  const container = await mount();
  const requests: unknown[] = [];
  const listen = (event: Event) => requests.push((event as CustomEvent).detail);
  window.addEventListener('corral:open-palette', listen);
  try {
    const field = container.querySelector<HTMLInputElement>('[data-testid="sidebar-search"] input');
    if (!field) throw new Error('Missing search field');
    expect(field.readOnly).toBe(true);
    await act(async () => field.click());
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(requests).toEqual([{}, { query: 'm' }, {}]);
  } finally {
    window.removeEventListener('corral:open-palette', listen);
  }
});

it('marks a meeting with its own icon and shows a row menu only on hover or focus', async () => {
  fixture.pathname = '/sessions/session_1';
  const meeting = {
    ...(sessions[1] as WorkSession),
    pinned: true,
    meeting: { config: { version: 1, participants: [], secretary: { modelProfile: 'm' } } },
  } as unknown as WorkSession;
  const container = await mount({
    sessions: sessions.map((session) => (session.sessionId === 'session_1' ? meeting : session)),
  });
  const icon = (id: string) =>
    container
      .querySelector(`a[href="/sessions/${id}"] [data-session-mark] svg`)
      ?.getAttribute('class') ?? '';
  expect(icon('session_1')).not.toBe(icon('session_0'));
  expect(conversationLinks(container)[0]?.getAttribute('href')).toBe('/sessions/session_1');
  expect(note(conversationLinks(container)[0])).toBe('Alpha');
  const action = (title: string) =>
    container.querySelector(`button[aria-label="Actions for ${title}"]`);
  expect(action('Conversation 1')?.hasAttribute('data-show-on-hover')).toBe(true);
  expect(action('Pinned conversation')?.hasAttribute('data-show-on-hover')).toBe(true);
});

it('starts a meeting in a project from its row menu', async () => {
  const container = await mount();
  const requests: unknown[] = [];
  const listen = (event: Event) => requests.push((event as CustomEvent).detail);
  window.addEventListener('corral:new-meeting', listen);
  try {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Alpha project menu"]',
    );
    if (!trigger) throw new Error('Missing project actions');
    await act(async () => trigger.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (row) => visibleText(row) === 'New meeting',
    );
    if (!item) throw new Error('Missing New meeting');
    await act(async () => item.click());
    expect(requests).toEqual([{ projectId: 'alpha' }]);
  } finally {
    window.removeEventListener('corral:new-meeting', listen);
  }
});

it.each(['/projects/alpha', '/sessions/session_0'])(
  'pins a project and confirms its removal from %s',
  async (path) => {
    const remembered = currentProject();
    setCurrentProject('alpha');
    disposals.push(async () => setCurrentProject(remembered));
    fixture.services = { ...fixture.services, mode: 'server' };
    fixture.pathname = path;
    const write = vi
      .spyOn(RestCorralRepository.prototype, 'projectCommand')
      .mockImplementation(async (id, cmd) => ({
        projectId: id,
        type: cmd.type === 'pin_project' ? 'project.meta-updated' : 'project.deleted',
        revision: cmd.expectedRevision + 1,
        commandId: cmd.commandId,
        pinnedAt: null,
        deletedAt: null,
      }));
    disposals.push(async () => {
      write.mockRestore();
    });
    const items = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (row) => visibleText(row) === name,
      );
    const ps = [project('alpha', 'Alpha'), project('default', '')];
    const container = await mount({ projects: ps, sessions: [] });
    const menu = async (name: string) => {
      const trigger = container.querySelector<HTMLElement>(
        `button[aria-label="${name} project menu"]`,
      )!;
      const open = () => document.querySelectorAll('[role="menuitem"]');
      await vi.waitFor(() => expect(open()).toHaveLength(0), { timeout: 10000 });
      await act(async () => trigger.click());
      await vi.waitFor(() => expect(open().length).toBeGreaterThan(0), { timeout: 10000 });
    };
    await menu('Alpha');
    expect(items('Pin project')).toBeDefined();
    await act(async () => items('Pin project')!.click());
    expect(write).toHaveBeenLastCalledWith(
      'alpha',
      expect.objectContaining({ type: 'pin_project', pinned: true, expectedRevision: 1 }),
    );
    await redraw({
      projects: [{ ...ps[0]!, pinnedAt: createdAt, revision: 2 }, ps[1]!],
      sessions: [],
    });
    await menu('Alpha');
    expect(items('Unpin project')).toBeDefined();
    await act(async () => items('Unpin project')!.click());
    expect(write).toHaveBeenLastCalledWith(
      'alpha',
      expect.objectContaining({ type: 'pin_project', pinned: false, expectedRevision: 2 }),
    );
    await redraw({ projects: [{ ...ps[0]!, revision: 3 }, ps[1]!], sessions: [] });
    await menu('Alpha');
    await act(async () => items('Remove project')!.click());
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Remove Alpha?');
    expect(dialog.textContent).toContain('Files and conversations are kept.');
    expect(write).toHaveBeenCalledTimes(2);
    const cancel = [...dialog.querySelectorAll('button')].find((b) => visibleText(b) === 'Cancel');
    await act(async () => cancel!.click());
    await menu('Alpha');
    await act(async () => items('Remove project')!.click());
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const remove = [...dialog.querySelectorAll('button')].find((b) => visibleText(b) === 'Remove');
    await act(async () => remove!.click());
    expect(write).toHaveBeenLastCalledWith(
      'alpha',
      expect.objectContaining({ type: 'remove_project', expectedRevision: 3 }),
    );
    if (path === '/projects/alpha')
      expect(fixture.navigate).toHaveBeenCalledWith({ to: '/projects' });
    else expect(fixture.navigate).not.toHaveBeenCalled();
    expect(currentProject()).toBe('default');
    await menu('My project');
    expect(items('Pin project')).toBeDefined();
    expect(items('Remove project')).toBeUndefined();
  },
);

it.each([true, false])(
  'only a desktop folder drop creates a project, and a bind retry reuses it (desktop=%s)',
  async (isDesktop) => {
    const folder = new File([], 'Alpine');
    const path = '/checkout/Alpine';
    const createProject = vi.fn(async () => ({ ok: true, project: project('dropped', 'Alpine') }));
    const bind = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'unreadable folder'))
      .mockResolvedValue({});
    fixture.services = {
      ...fixture.services,
      mode: 'server',
      repository: { createProject },
      workspaces: { bind },
    };
    fixture.desktop = isDesktop ? { droppedFolderPath: () => path } : null;
    const container = await mount({ sessions: [] });
    const surface = container
      .querySelector('[data-project-row="alpha"]')!
      .closest('[data-sidebar="group"]')!;
    const transfer = {
      types: ['Files'],
      items: [
        {
          kind: 'file',
          getAsFile: () => new File([], 'ignore.md'),
          webkitGetAsEntry: () => ({ isDirectory: false }),
        },
        { kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true }) },
      ],
      dropEffect: 'none',
    };
    const dispatch = (type: string) =>
      act(async () => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: transfer });
        surface.dispatchEvent(event);
      });
    await dispatch('dragover');
    expect(transfer.dropEffect).toBe(isDesktop ? 'copy' : 'none');
    await dispatch('drop');
    if (!isDesktop) {
      expect(createProject).not.toHaveBeenCalled();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      return;
    }
    expect(createProject).toHaveBeenCalledWith(expect.objectContaining({ name: 'Alpine' }));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      messages.Projects.folderRefused.TARGET_NOT_FOUND,
    );
    await dispatch('drop');
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledTimes(2);
    expect(bind).toHaveBeenLastCalledWith('dropped', path);
    expect(fixture.navigate).toHaveBeenCalledWith({
      to: '/projects/$projectId',
      params: { projectId: 'dropped' },
    });
  },
);

/** The header's Corral menu button. */
function corralMenu(container: HTMLElement) {
  const button = container.querySelector<HTMLElement>(
    '[data-sidebar="header"] [data-sidebar="menu-button"]',
  );
  if (!button) throw new Error('Missing the Corral menu');
  return button;
}

/** Hovers `element` long enough for a tooltip to open; returns what the page then reads. */
async function hover(element: Element) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('mouseenter'));
    element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1200)));
  return document.body.textContent ?? '';
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

it.each([
  ['a demo', { mode: 'browser', live: false }, [], 'Demo · simulated', 'Demo'],
  [
    'a simulated local server',
    { mode: 'server', live: false },
    [],
    'Local · simulated',
    'Simulated',
  ],
] as const)(
  'names the connection state of %s once, as the header’s word',
  async (_name, services, profiles, state, word) => {
    fixture.services = { repository: {}, ...services };
    fixture.profiles = [...profiles];
    const container = await mount();
    const menu = corralMenu(container);
    // The row reads Corral and one whole word; the full state is only the button's name.
    expect(visibleText(menu)).toBe(`Corral${word}`);
    const mark = menu.querySelector('[data-testid="sidebar-connection"]');
    expect(mark?.textContent).toBe(word);
    // The word keeps its width; the name before it gives way first.
    expect(mark?.className).toContain('shrink-0');
    expect(menu.getAttribute('aria-label')).toContain(state);
    // No card, tooltip, menu line or second mark on the tile says it again.
    expect(container.querySelector('[data-testid="sidebar-status"]')).toBeNull();
    expect(menu.querySelector('.rounded-full')).toBeNull();
    const read = await hover(menu);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(occurrences(read, word)).toBe(1);
    // The full state is longer than the word, and only the button's name holds it.
    expect(read).not.toContain(state);
    await act(async () => menu.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    const popup = document.querySelector('[role="menu"]');
    expect(popup?.querySelector('[data-slot="menu-label"]')).toBeNull();
    expect(
      [...(popup?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => visibleText(item)),
    ).toEqual([messages.Shell.allProjects, messages.Shell.newProject]);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
  },
);

it('turns the demo word into the way back when a local server opened the demo', async () => {
  const leaveDemo = vi.fn();
  fixture.services = { repository: {}, mode: 'browser', live: false, leaveDemo };
  fixture.profiles = [];
  const container = await mount();
  const back = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${messages.Shell.leaveDemo}"]`,
  );
  expect(visibleText(back)).toBe(messages.Shell.stateDemo);
  // The word is said once: beside the menu, not in it as well.
  expect(visibleText(corralMenu(container))).toBe('Corral');
  await act(async () => back?.click());
  expect(leaveDemo).toHaveBeenCalledTimes(1);
});

// workbench.md: the sidebar does not keep a badge for a normal model connection; the header's
// word is only for no model, the demo and simulation.
it('shows no state word or mark for a live server with a model', async () => {
  fixture.services = { repository: {}, mode: 'server', live: true };
  fixture.profiles = [{ available: true }];
  const container = await mount();
  const menu = corralMenu(container);
  expect(visibleText(menu)).toBe('Corral');
  expect(container.querySelector('[data-testid="sidebar-connection"]')).toBeNull();
  expect(menu.querySelector('.rounded-full')).toBeNull();
  expect(document.body.textContent).not.toContain(messages.Shell.connected);
  // The menu's name keeps the state for screen readers, as it does for the other states.
  expect(menu.getAttribute('aria-label')).toBe(
    messages.Shell.workspaceMenuState.replace('{state}', messages.Shell.connected),
  );
  const read = await hover(menu);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(read).not.toContain(messages.Shell.connected);
});

// The logo is the symbol and the wordmark drawn as vectors in the text color; the name stays as
// text for screen readers and is not read twice.
it('puts the symbol and the wordmark together in the Corral menu, and links Projects to all projects', async () => {
  fixture.pathname = '/projects';
  fixture.services = { repository: {}, mode: 'server', live: true };
  fixture.profiles = [{ available: true }];
  const container = await mount();
  const menu = corralMenu(container);
  for (const brand of ['symbol', 'wordmark']) {
    const mark = menu.querySelector(`svg[data-brand="${brand}"]`);
    expect(mark?.getAttribute('fill')).toBe('currentColor');
    expect(mark?.closest('[aria-hidden="true"]')).not.toBeNull();
  }
  expect(occurrences(menu.textContent ?? '', 'Corral')).toBe(1);
  expect(visibleText(menu)).toBe('Corral');
  const all = container.querySelector('a[data-sidebar="group-label"]');
  expect([all?.textContent, all?.getAttribute('href'), all?.getAttribute('aria-current')]).toEqual([
    'Projects',
    '/projects',
    'page',
  ]);
});

it('does not announce a missing model before profiles load', async () => {
  fixture.services = { repository: {}, mode: 'server', live: true };
  fixture.profiles = null;
  const container = await mount();
  expect(container.querySelector('[data-testid="sidebar-connection"]')).toBeNull();
  expect(container.querySelector('[aria-label*="No model"]')).toBeNull();
});

it('marks Chats for running and unread conversations even in folded projects, excluding the open one', async () => {
  fixture.pathname = '/inbox';
  fixture.collapsed = { beta: true };
  const first = sessions[0];
  const last = sessions[499];
  if (!first || !last) throw new Error('Missing conversations');
  const background = {
    ...last,
    triage: { settled: true, reason: 'manual', settledAt: createdAt } as const,
    collaborationStatus: 'running' as const,
  };
  const unread = {
    ...first,
    readState: { unread: true, openedAt: null, seenRunId: null, latestRunId: 'last' },
  };
  const container = await mount({ sessions: [background, unread], inbox: 2 }, 'default', false);
  const chats = container.querySelector('nav a[aria-label="Chats"]');
  const mark = () => chats?.querySelector('[data-activity]');
  expect(chats?.getAttribute('aria-description')).toBe('Running and unread conversations');
  expect(mark()?.getAttribute('data-activity')).toBe('live');
  expect(mark()?.getAttribute('aria-hidden')).toBe('true');
  expect(chats?.querySelector('[data-count]')).toBeNull();
  expect(container.querySelector('nav[data-focus-region] [data-count]')?.textContent).toBe('2');
  fixture.pathname = '/sessions/session_0/review';
  await redraw({ sessions: [background, unread] });
  expect(chats?.getAttribute('aria-description')).toBe('Conversations running');
  expect(mark()?.getAttribute('data-activity')).toBe('live');
  fixture.pathname = '/sessions/session_499';
  await redraw({ sessions: [background, unread] });
  expect(chats?.getAttribute('aria-description')).toBe('Unread conversations');
  expect(mark()?.getAttribute('data-activity')).toBe('static');
  await redraw({
    sessions: [background, first],
    runs: [run('session_0', 'awaiting_user', createdAt)],
  });
  expect(chats?.hasAttribute('aria-description')).toBe(false);
  expect(mark()).toBeNull();
});

it('without a model, the header word is the one control that opens model settings', async () => {
  fixture.services = { repository: {}, mode: 'server', live: true };
  fixture.profiles = [];
  const container = await mount();
  const word = container.querySelector<HTMLElement>('[data-testid="sidebar-connection"]');
  expect(word?.tagName).toBe('BUTTON');
  expect(visibleText(word)).toBe(messages.Shell.stateNoModel);
  // Its name says where it leads and keeps the word it shows.
  expect(word?.getAttribute('aria-label')).toBe(messages.Shell.openModelSettings);
  expect(messages.Shell.openModelSettings).toContain(messages.Shell.stateNoModel);
  // Beside the Corral menu, not a button inside its button.
  expect(corralMenu(container).contains(word)).toBe(false);
  expect(visibleText(corralMenu(container))).toBe('Corral');
  expect(container.querySelector('[data-testid="sidebar-status"]')).toBeNull();
  const read = await hover(corralMenu(container));
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(occurrences(read, messages.Shell.stateNoModel)).toBe(1);
  expect(read).not.toContain(messages.Shell.noModel);
  await act(async () => word?.click());
  expect(fixture.navigate).toHaveBeenLastCalledWith({ to: '/', search: { settings: 'models' } });
});

it('names New conversation once: its tooltip holds only the shortcut', async () => {
  const container = await mount();
  const link = [
    ...container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Workspace navigation"] a'),
  ].find((item) => visibleText(item) === messages.Shell.newConversation);
  if (!link) throw new Error('Missing New conversation');
  // The kit draws a row's label twice (once hidden, to reserve its bold width).
  const before = occurrences(document.body.textContent ?? '', messages.Shell.newConversation);
  const read = await hover(link);
  const tip = document.querySelector('[role="tooltip"]');
  expect(tip?.textContent).toBe(shortcutLabel('session.new'));
  expect(occurrences(read, messages.Shell.newConversation)).toBe(before);
});

it('opens the projects page at its new-project form from the Corral menu', async () => {
  const container = await mount();
  await act(async () => corralMenu(container).click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const create = items.find((item) => item.textContent?.includes(messages.Shell.newProject));
  const all = items.find((item) => item.textContent?.includes(messages.Shell.allProjects));
  expect(create).toBeDefined();
  await act(async () => create?.click());
  expect(fixture.navigate).toHaveBeenLastCalledWith({ to: '/projects', hash: 'new-project' });
  await act(async () => corralMenu(container).click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes(messages.Shell.allProjects))
      ?.click(),
  );
  expect(all).toBeDefined();
  expect(fixture.navigate).toHaveBeenLastCalledWith({ to: '/projects' });
});

it('links the Projects heading’s "+" straight to the new-project form, named by its tooltip', async () => {
  const container = await mount();
  const heading = [...container.querySelectorAll<HTMLElement>('[data-sidebar="group-label"]')].find(
    (label) => label.textContent === messages.Workbench.sidebarProjects,
  );
  const create = heading
    ?.closest('[data-sidebar="group"]')
    ?.querySelector<HTMLElement>(
      `[data-sidebar="group-action"][aria-label="${messages.Shell.newProject}"]`,
    );
  if (!create) throw new Error('Missing New project beside the Projects heading');
  // A link, as New conversation is: the projects page's own New project stays the one button.
  expect(create.tagName).toBe('A');
  expect(create.getAttribute('href')).toBe('/projects#new-project');
  await hover(create);
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(messages.Shell.newProject);
});

it.each([
  ['default', { project: 32, session: 32, empty: 28 }],
  ['compact', { project: 28, session: 28, empty: 24 }],
] as const)(
  'lays the virtual list out at the %s density’s row heights, one line per session',
  async (density, heights) => {
    expect(sidebarRowHeights(density === 'compact')).toEqual(heights);
    const container = await mount(
      { projects: [project('alpha', 'Alpha'), project('beta', 'Beta'), project('empty', 'Empty')] },
      density,
    );
    const row = container.querySelector<HTMLElement>('a[href="/sessions/session_0"]');
    const item = row?.closest<HTMLElement>('[data-sidebar-index]');
    expect(item?.style.height).toBe(`${heights.session}px`);
    // The row is drawn at the height the list positions it by.
    expect(row?.className).toContain(density === 'compact' ? 'h-7' : 'h-8');
    const rows = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-sidebar="menu-sub"] [data-sidebar="menu-sub-item"]',
      ),
    ];
    const tops = rows.map((entry) => Number.parseFloat(entry.style.top));
    expect(tops.slice(1).map((top, index) => top - (tops[index] ?? 0))).toEqual(
      rows.slice(1).map(() => heights.session),
    );
    // The list's whole height: a section header, three projects, 500 sessions, one empty project's line.
    const list = container.querySelector<HTMLElement>('[data-sidebar-index]')?.parentElement;
    expect(list?.style.height).toBe(
      `${40 + 3 * heights.project + 500 * heights.session + heights.empty}px`,
    );
  },
);

it('says one short thing at a row’s end: what a person has to act on, else a draft, the project or the time', async () => {
  const at = '2026-11-01T00:00:00Z';
  const updatedAt = new Date(Date.now() - 7_500_000).toISOString();
  const container = await mount({
    sessions: [
      ...sessions.slice(0, 7),
      { ...sessions[7]!, pinned: true },
      { ...sessions[8]!, pinned: true },
    ].map((session) => ({ ...session, updatedAt })),
    runs: [
      run('session_0', 'awaiting_user', at),
      run('session_1', 'awaiting_user', at),
      run('session_2', 'failed', at),
      run('session_3', 'running', at),
      run('session_5', 'succeeded', at),
      run('session_7', 'failed', at),
    ],
    asks: { session_0: 'approval' },
    waiting: ['session_0', 'session_1', 'session_5'],
    terminalAttention: [attention('uncertain_terminal', 'session_4')],
  });
  const seen = Object.fromEntries(
    conversationLinks(container).map((link) => [
      link.getAttribute('href')?.replace('/sessions/session_', ''),
      note(link),
    ]),
  );
  // The eight-row window holds the pins and the first conversations.
  expect(seen).toMatchObject({
    7: messages.Presence.state.failed,
    8: 'Alpha',
    0: messages.Presence.need.approval,
    1: messages.Presence.state.awaiting_user,
    2: messages.Presence.state.failed,
    3: '2h',
  });
});

it('shows only the selected run’s check failure in the sidebar without changing priority, count or navigation', async () => {
  const at = '2026-11-01T00:00:00Z';
  const listed = sessions.slice(0, 5);
  const runs = listed.map(({ sessionId }) => run(sessionId, 'succeeded', at));
  const failedChecks = new Map(
    runs.slice(0, 4).map((item) => {
      if (!item.sessionId) throw new Error('Missing session for a failed check');
      return [item.sessionId, item.runId] as const;
    }),
  );
  const rows = {
    sessions: listed,
    runs: [...runs, run('session_1', 'succeeded', '2026-11-01T00:00:01Z')],
    failedChecks,
    waiting: ['session_2'],
    terminalAttention: [attention('uncertain_terminal', 'session_3')],
  };
  const container = await mount(rows);
  const link = (n: number) => {
    const anchor = container.querySelector<HTMLAnchorElement>(`a[href="/sessions/session_${n}"]`);
    if (!anchor) throw new Error(`Missing conversation ${n}`);
    return anchor;
  };
  expect(note(link(0))).toBe(messages.Assistant.fact.checksFailed);
  expect(link(0).closest<HTMLElement>('[data-session-row]')?.dataset.sessionGroup).toBe(
    'completed',
  );
  expect(link(0).hasAttribute('data-search')).toBe(false);
  expect(note(link(1))).not.toBe(messages.Assistant.fact.checksFailed);
  expect(note(link(2))).toBe(messages.Shell.needsYou);
  expect(note(link(3))).toBe(messages.Sessions.terminalShort);
  expect(note(link(4))).not.toBe(messages.Assistant.fact.checksFailed);
  expect(visibleText(container.querySelector('a[href="/inbox"]'))).toBe('Needs you');
  await redraw({ ...rows, runs: [...runs, run('session_0', 'running', '2026-11-01T00:00:05Z')] });
  expect(note(link(0))).not.toBe(messages.Assistant.fact.checksFailed);
});

it('keeps a session row on one line: its mark takes the icon’s place and the word is read once', async () => {
  const container = await mount({
    runs: [run('session_0', 'awaiting_user', '2026-11-01T00:00:00Z')],
  });
  const waiting = container.querySelector('a[href="/sessions/session_0"]');
  const mark = waiting?.querySelector('[data-session-mark] [role="img"]');
  expect(mark?.getAttribute('aria-label')).toBe(messages.Presence.state.awaiting_user);
  expect(waiting?.querySelectorAll('[data-session-mark] svg')).toHaveLength(1);
  expect(waiting?.querySelector('[data-session-line="note"]')?.getAttribute('aria-hidden')).toBe(
    'true',
  );
  const idle = container.querySelector('a[href="/sessions/session_1"]');
  expect(idle?.querySelector('[role="img"][data-presence]')).toBeNull();
  expect(idle?.querySelectorAll('[data-session-mark] svg')).toHaveLength(1);
});

// docs/specs/features/presence.md: the exit grace, and one state name per screen.
describe('session row presence', () => {
  const T0 = Date.parse('2026-11-13T00:00:00Z');
  const first = '2026-11-13T00:00:00Z';
  const next = '2026-11-13T00:00:05Z';
  const row = (container: HTMLElement, id = 'session_0') =>
    container.querySelector<HTMLElement>(`[data-session-row="${id}"]`);
  const group = (container: HTMLElement, id = 'session_0') =>
    row(container, id)?.dataset.sessionGroup;
  /** The state a row says to assistive technology: its mark's name, once. */
  const label = (container: HTMLElement, id = 'session_0') => {
    const item = row(container, id);
    expect(item?.querySelector('[data-presence-label]')).toBeNull();
    return [...(item?.querySelectorAll('[role="img"][data-presence]') ?? [])].map((mark) =>
      mark.getAttribute('aria-label'),
    );
  };
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a row in progress when the next run starts within two seconds of the end', async () => {
    const container = await mount({ runs: [run('session_0', 'running', first)] });
    expect(group(container)).toBe('running');
    expect(label(container)).toEqual([messages.Presence.state.working]);
    await redraw({ runs: [run('session_0', 'succeeded', first)] });
    expect(group(container)).toBe('running');
    expect(label(container)).toEqual([messages.Presence.state.working]);
    await advance(1000);
    await redraw({
      runs: [run('session_0', 'succeeded', first), run('session_0', 'created', next)],
    });
    expect(group(container)).toBe('running');
    expect(label(container)).toEqual([messages.Presence.state.starting]);
    await advance(3000);
    expect(group(container)).toBe('running');
    expect(label(container)).toEqual([messages.Presence.state.starting]);
  });

  it('moves an ended run to Completed two seconds after the end was first seen, on one timer', async () => {
    const container = await mount({ runs: [run('session_0', 'running', first)] });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await redraw({ runs: [run('session_0', 'succeeded', first)] });
    await advance(1500);
    // The next poll judges again; the end of the hold does not move.
    await redraw({ runs: [run('session_0', 'succeeded', first)] });
    expect(group(container)).toBe('running');
    await advance(499);
    expect(group(container)).toBe('running');
    await advance(1);
    expect(group(container)).toBe('completed');
    expect(label(container)).toEqual([messages.Presence.state.succeeded]);
    const holds = timers.mock.calls.filter(([, delay]) => (delay ?? 0) > 0 && (delay ?? 0) <= 2000);
    expect(holds).toHaveLength(1);
    timers.mockRestore();
  });

  it('shows a run that waits for the person, fails or is paused at once', async () => {
    for (const [index, [status, shown]] of (
      [
        ['awaiting_user', 'attention'],
        ['failed', 'completed'],
        ['interrupted', 'completed'],
        ['paused', 'attention'],
      ] as const
    ).entries()) {
      // A run of its own each time: one seen ended never shows running again.
      const startedAt = `2026-11-13T00:00:0${index}Z`;
      const container = await mount({ runs: [run('session_0', 'running', startedAt)] });
      await redraw({ runs: [run('session_0', status, startedAt)] });
      expect([status, group(container)]).toEqual([status, shown]);
      // These four Run states share their presence kind's name.
      expect(label(container)).toEqual([messages.Presence.state[status]]);
      for (const dispose of disposals.splice(0)) await dispose();
    }
  });

  it('shows a pause or stop the person pressed at once', async () => {
    const container = await mount({ runs: [run('session_0', 'running', first)] });
    await redraw({ runs: [run('session_0', 'pausing', first)] });
    expect(label(container)).toEqual([messages.Presence.state.pausing]);
    await redraw({ runs: [run('session_0', 'cancelling', first)] });
    expect(label(container)).toEqual([messages.Presence.state.stopping]);
    await redraw({ runs: [run('session_0', 'cancelled', first)] });
    // Only an end from starting or working is held.
    expect(group(container)).toBe('cancelled');
    expect(label(container)).toEqual([messages.Presence.state.cancelled]);
  });

  // presence.md: a row with nothing to care for rests in the kit's resting colour once its last
  // run was seen here; every other row is lit, and one ended but unseen says Unread.
  it('rests a row with nothing to care for once its last run was seen here, and lights the rest', async () => {
    window.localStorage.clear();
    const ended = (sessionId: string, runId: string, status: RunSummary['status']) => ({
      ...run(sessionId, status, first),
      runId,
    });
    const readSessions = sessions.slice(0, 6).map((row, index) => ({
      ...row,
      readState: {
        openedAt: index < 3 ? first : null,
        seenRunId: index === 0 || index === 2 ? 'run_' + index : null,
        latestRunId: [0, 1, 2, 5].includes(index) ? 'run_' + index : null,
        unread: index === 1 || index === 5,
      },
    }));
    const container = await mount({
      sessions: readSessions,
      runs: [
        ended('session_0', 'run_0', 'succeeded'),
        ended('session_1', 'run_1', 'succeeded'),
        ended('session_2', 'run_2', 'failed'),
        ended('session_3', 'run_3', 'running'),
        ended('session_5', 'run_5', 'succeeded'),
      ],
    });
    const lit = (id: string) =>
      row(container, id)
        ?.querySelector('[data-session-line="title"]')
        ?.classList.contains('text-foreground');
    const spokenName = (id: string) => row(container, id)?.querySelector('a')?.textContent ?? '';
    expect(lit('session_0')).toBe(false);
    expect(spokenName('session_0')).not.toContain(messages.Sessions.unread);
    expect(lit('session_1')).toBe(true);
    expect(spokenName('session_1')).toContain(messages.Sessions.unread);
    expect(lit('session_2')).toBe(true);
    expect(lit('session_3')).toBe(true);
    expect(lit('session_4')).toBe(false);
    expect(lit('session_5')).toBe(true);
    expect(spokenName('session_5')).toContain(messages.Sessions.unread);
    // Something in Needs you for it (a queued request, a failed check, a PR item): lit.
    await redraw({
      waiting: ['session_0'],
      runs: [ended('session_0', 'run_0', 'succeeded')],
    });
    expect(lit('session_0')).toBe(true);
    window.localStorage.clear();
  });

  it('shows a run that ended long before the sidebar opened as Completed at once', async () => {
    const container = await mount({ runs: [run('session_0', 'succeeded', first)] });
    expect(group(container)).toBe('completed');
  });

  it('keeps every row the same height and structure whatever its state', async () => {
    const states = ['running', 'awaiting_user', 'succeeded', 'failed', 'paused'] as const;
    const container = await mount({
      sessions: sessions.slice(0, 6),
      runs: states.map((status, index) => run(`session_${index}`, status, first)),
      terminalAttention: [attention('uncertain_terminal', 'session_5')],
    });
    const shapes = [0, 1, 2, 3, 4, 5].map((index) => {
      const item = row(container, `session_${index}`);
      const button = item?.querySelector('[data-sidebar="menu-sub-button"]');
      return {
        item: item?.getAttribute('style'),
        button: button?.className,
        // Colour is the one difference a state may make (presence.md).
        lines: [...(button?.querySelectorAll('[data-session-line]') ?? [])].map(
          (line) =>
            `${line.getAttribute('data-session-line')}:${line.className.replace(/\s*\btext-(?:foreground|muted-foreground|warning|destructive)\b/, '')}`,
        ),
      };
    });
    const top = (style: string | null | undefined) => style?.replace(/top: [^;]+;/, '');
    for (const shape of shapes) {
      expect(top(shape.item)).toBe(top(shapes[0]?.item));
      expect(shape.button).toBe(shapes[0]?.button);
      expect(shape.lines).toEqual(shapes[0]?.lines);
    }
  });

  it('a conversation row opens it with neither panel nor compose, so it restores its own panel; a terminal to check opens that terminal', async () => {
    const container = await mount({
      runs: [run('session_0', 'awaiting_user', first)],
      terminalAttention: [attention('uncertain_terminal', 'session_1')],
    });
    const search = (id: string) => {
      const value = row(container, id)?.querySelector('a')?.getAttribute('data-search');
      return value ? JSON.parse(value) : {};
    };
    expect(search('session_0')).toEqual({});
    expect(search('session_1')).toEqual({ panel: 'terminal', terminal: 'session_1_pty' });
  });

  it('reads a state once: the word is hidden beside the mark that names it', async () => {
    const container = await mount({
      runs: [run('session_0', 'awaiting_user', first)],
      terminalAttention: [attention('uncertain_terminal', 'session_1')],
    });
    const name = messages.Presence.state.awaiting_user;
    expect(label(container)).toEqual([name]);
    expect(visibleText(row(container))).not.toContain(name);
    const link = row(container)?.querySelector('a');
    expect(link?.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(name);
    // A terminal to check keeps its words, which are not a run's state; no run, no mark.
    const terminal = row(container, 'session_1');
    expect(visibleText(terminal)).toContain(messages.Sessions.terminalNeedsAttention);
    expect(terminal?.querySelector('[role="img"][data-presence]')).toBeNull();
  });

  it('colours the mark by the tone and draws the kit glyph in that colour', async () => {
    const container = await mount({
      runs: [
        run('session_0', 'paused', first),
        run('session_1', 'created', first),
        run('session_2', 'failed', first),
        run('session_3', 'cancelled', first),
      ],
    });
    const mark = (id: string) => row(container, id)?.querySelector('[role="img"][data-presence]');
    expect(mark('session_0')?.className).toContain('text-warning');
    expect(mark('session_1')?.className).toContain('text-emphasis');
    expect(mark('session_2')?.className).toContain('text-destructive');
    // Neutral takes the secondary text color, which is also readable as a word.
    expect(mark('session_3')?.className).toContain('text-muted-foreground');
    expect(mark('session_3')?.getAttribute('title')).toBe(messages.Presence.state.cancelled);
    // The glyph takes the tone's colour, not the kit's own colour for the state.
    for (const id of ['session_0', 'session_1', 'session_2'])
      expect(mark(id)?.querySelector('svg')?.getAttribute('style') ?? '').not.toContain('color');
  });

  const archiveSession = sessions[0];
  if (!archiveSession) throw new Error('Missing archive fixture');
  const archive = async (container: HTMLElement) => {
    const trigger = row(container, archiveSession.sessionId)?.querySelector<HTMLButtonElement>(
      '[data-session-menu]',
    );
    if (!trigger) throw new Error('Missing session actions');
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      await vi.advanceTimersByTimeAsync(20);
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => visibleText(element) === messages.Sessions.archive,
    );
    if (!item) throw new Error('Missing Archive action');
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => {
      item.click();
      await vi.advanceTimersByTimeAsync(20);
    });
  };

  it.each(['finish', 'new run', 'leave and return'] as const)(
    'does not carry a late archive refusal over a %s',
    async (transition) => {
      const session = archiveSession;
      const response = Promise.withResolvers<{ ok: false; error: 'run_active'; message: string }>();
      const updateSession = vi.fn().mockReturnValue(response.promise);
      fixture.services = {
        ...fixture.services,
        repository: { getSession: vi.fn().mockResolvedValue(session), updateSession },
      };
      const initial = { runs: [run(session.sessionId, 'running', first)] };
      const container = await mount(initial);
      await archive(container);
      expect(updateSession).toHaveBeenCalledOnce();
      if (transition === 'leave and return') {
        fixture.pathname = '/sessions/session_1';
        await redraw(initial);
        fixture.pathname = '/projects/alpha';
        await redraw(initial);
      } else if (transition === 'finish') {
        await redraw({ runs: [run(session.sessionId, 'succeeded', first)] });
      } else {
        await redraw({ runs: [run(session.sessionId, 'running', '2026-11-14T00:00:00Z')] });
      }
      await act(async () => {
        response.resolve({ ok: false, error: 'run_active', message: 'Active run' });
      });
      expect(container.querySelector('[role="alert"]')).toBeNull();
    },
  );

  // The presentation hold never decides whether a session can be archived: the server does.
  it('reports an active-run archive refusal and retries with a fresh revision during the hold', async () => {
    const session = archiveSession;
    const getSession = vi
      .fn()
      .mockResolvedValueOnce({ ...session, revision: 2 })
      .mockResolvedValueOnce({ ...session, revision: 3 });
    const updateSession = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'run_active', message: 'Active run' })
      .mockResolvedValueOnce({ ok: true, session: { ...session, archivedAt: first } });
    fixture.services = { ...fixture.services, repository: { getSession, updateSession } };
    const container = await mount({ runs: [run(session.sessionId, 'running', first)] });
    await archive(container);
    expect(updateSession).toHaveBeenNthCalledWith(1, session.sessionId, {
      archived: true,
      expectedRevision: 2,
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      messages.Sessions.archiveActive,
    );
    expect(container.querySelector('[role="alert"]')?.getAttribute('aria-label')).toBe(
      session.title,
    );
    expect(row(container, session.sessionId)).not.toBeNull();

    await redraw({ runs: [run(session.sessionId, 'succeeded', first)] });
    expect(group(container)).toBe('running');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await archive(container);
    expect(getSession.mock.calls).toEqual([[session.sessionId], [session.sessionId]]);
    expect(updateSession).toHaveBeenNthCalledWith(2, session.sessionId, {
      archived: true,
      expectedRevision: 3,
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

// jsdom has no layout. Until the last row is mounted the guide is the submenu's
// left border: its length is the ul height, clipped by the wrapper's animated
// height. Once that row is mounted, the border stops and one stroke of the same
// colour runs down to the guide line's middle and rounds into that row only.
// A row's box is the absolute top/height the virtual list writes. Guide-line
// offsets are that row's own layout (title padding and leading, or the centered
// empty line), which the test supplies through offset* and the guide must read.
function px(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function guideLayout(compact: boolean) {
  const titleLeading = compact ? 18 : 20;
  return {
    titlePad: (sidebarRowHeights(compact).session - titleLeading) / 2,
    titleLeading,
    /** Vertical middle of a session title line, measured from the row's top. */
    sessionMiddle: sidebarRowHeights(compact).session / 2,
    projectRowHeight: sidebarRowHeights(compact).project + 8,
  };
}

function projectRow(container: HTMLElement, projectId: string) {
  const row = container
    .querySelector<HTMLElement>(`[data-sidebar-index] a[href="/projects/${projectId}"]`)
    ?.closest<HTMLElement>('[data-sidebar="menu-item"]');
  if (!row) throw new Error(`Missing ${projectId} project row`);
  return row;
}

/** The readings a real layout would give the guide line and its row. */
function installGuideLayout(compact: boolean) {
  const layout = guideLayout(compact);
  const captionLeading = compact ? 14 : 16;
  const proto = HTMLElement.prototype;
  const previous = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, 'offsetHeight'),
    offsetTop: Object.getOwnPropertyDescriptor(proto, 'offsetTop'),
    offsetLeft: Object.getOwnPropertyDescriptor(proto, 'offsetLeft'),
    offsetParent: Object.getOwnPropertyDescriptor(proto, 'offsetParent'),
  };
  const isProjectButton = (element: HTMLElement) =>
    element.dataset.sidebar === 'menu-button' &&
    Boolean(element.parentElement?.querySelector('[data-sidebar="menu-sub"]'));
  const isSubmenuRow = (element: HTMLElement) =>
    element.dataset.sidebar === 'menu-sub-item' ||
    (element.tagName === 'LI' &&
      element.dataset.sidebar !== 'menu-guide' &&
      element.parentElement?.dataset.sidebar === 'menu-sub');
  const guideParent = (element: HTMLElement): HTMLElement | null => {
    if (element.dataset.sidebarGuideLine !== undefined) {
      return (
        element.closest<HTMLElement>('[data-sidebar="menu-sub-button"]') ?? element.parentElement
      );
    }
    if (element.dataset.sidebar === 'menu-sub-button') {
      return element.closest<HTMLElement>('[data-sidebar="menu-sub-item"]');
    }
    if (isSubmenuRow(element)) return element.closest<HTMLElement>('[data-sidebar="menu-sub"]');
    return null;
  };

  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get() {
      const element = this as HTMLElement;
      if (isProjectButton(element)) return layout.projectRowHeight;
      if (element.dataset.sidebar === 'menu-sub') return px(element.style.height);
      if (element.dataset.sidebarGuideLine !== undefined) {
        return element.closest('[data-sidebar="menu-sub-button"]')
          ? layout.titleLeading
          : captionLeading;
      }
      if (isSubmenuRow(element)) return px(element.style.height);
      return 0;
    },
  });
  Object.defineProperty(proto, 'offsetTop', {
    configurable: true,
    get() {
      const element = this as HTMLElement;
      if (element.dataset.sidebarGuideLine !== undefined) {
        if (element.closest('[data-sidebar="menu-sub-button"]')) return layout.titlePad;
        const rowHeight = px(element.parentElement?.style.height ?? '');
        return (rowHeight - captionLeading) / 2;
      }
      if (element.dataset.sidebar === 'menu-sub-button') return 0;
      if (isSubmenuRow(element)) return px(element.style.top);
      return 0;
    },
  });
  Object.defineProperty(proto, 'offsetLeft', {
    configurable: true,
    get() {
      const element = this as HTMLElement;
      const left = element.style.left;
      if (left.endsWith('rem')) return Number.parseFloat(left) * 16;
      if (left.endsWith('px')) return px(left);
      return 0;
    },
  });
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get() {
      return guideParent(this as HTMLElement);
    },
  });

  return {
    layout,
    restore() {
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(proto, key, descriptor);
        else Reflect.deleteProperty(proto, key);
      }
    },
  };
}

function submenuRows(submenu: HTMLElement) {
  return [...submenu.querySelectorAll<HTMLElement>(':scope > li')].filter(
    (row) => row.dataset.sidebar !== 'menu-guide',
  );
}

function readGuide(row: HTMLElement) {
  const button = row.querySelector<HTMLElement>(':scope > [data-sidebar="menu-button"]');
  const submenu = row.querySelector<HTMLElement>('[data-sidebar="menu-sub"]');
  if (!button || !submenu) throw new Error('Missing project guide');
  const origin = px(row.style.top) + button.offsetHeight;
  const turn = submenu.querySelector<HTMLElement>('[data-sidebar="menu-guide"]');
  const ulHeight = px(submenu.style.height);
  const drawn = turn ? px(turn.style.height) : ulHeight;
  const clip = submenu.parentElement?.style.height ?? '';
  const wrapperHeight = clip.endsWith('px') ? px(clip) : drawn;
  const rows = submenuRows(submenu);
  let lastBottom = origin;
  for (const item of rows) {
    lastBottom = Math.max(lastBottom, origin + px(item.style.top) + px(item.style.height));
  }
  return {
    origin,
    submenu,
    turn,
    rows,
    last: rows.at(-1) ?? null,
    drawn,
    guideBottom: origin + Math.min(drawn, wrapperHeight),
    lastBottom,
    ulHeight,
  };
}

/** The open guide ends on `kind`'s line and turns only into that last row. */
function expectElbow(row: HTMLElement, compact: boolean, kind: 'session' | 'empty') {
  const guide = readGuide(row);
  const layout = guideLayout(compact);
  const last = guide.last;
  if (!last || !guide.turn) throw new Error(`Missing ${kind} guide turn`);
  const middleInRow = kind === 'session' ? layout.sessionMiddle : px(last.style.height) / 2;
  const titleMiddle = guide.origin + px(last.style.top) + middleInRow;
  // The stroke's own length, not the submenu box: the line stops at the title
  // middle even while a collapse tween is still clipping it. Its last pixel row
  // is a whole one, so it lies within half a pixel of that middle.
  const strokeMiddle = guide.origin + guide.drawn - 0.5;
  expect(Number.isInteger(guide.drawn)).toBe(true);
  expect(Math.abs(strokeMiddle - titleMiddle)).toBeLessThanOrEqual(0.5);
  expect(titleMiddle).not.toBe(guide.lastBottom);
  expect(guide.submenu.className).toContain('border-transparent');
  expect(guide.submenu.className).not.toContain('border-border');
  // One box draws the line and its turn: its left and bottom edges, joined by
  // the control radius, with no second piece to leave a seam.
  const strokes = guide.turn.className.split(' ');
  expect(strokes).toEqual(expect.arrayContaining(['border-l', 'border-b', 'border-border']));
  expect(strokes).toContain('rounded-bl-lg');
  expect(guide.turn.children).toHaveLength(0);
  expect(guide.turn.style.transform).toBe('');
  expect(px(guide.turn.style.top)).toBe(0);
  // The stroke starts on the submenu's own border and stops at the row edge,
  // short of the icon or the empty line (another 0.5rem of padding inside the
  // row). The active and hover fills are the button box, which starts at that
  // edge.
  expect(px(guide.turn.style.left)).toBe(-1);
  const turnEnd = px(guide.turn.style.left) + px(guide.turn.style.width);
  expect(turnEnd).toBe(last.offsetLeft);
  expect(px(guide.turn.style.width)).toBeGreaterThan(1);
  expect(turnEnd).toBeLessThan(last.offsetLeft + 8);
  const content = last.querySelector<HTMLElement>('[data-sidebar="menu-sub-button"]') ?? last;
  expect(content.className).toContain(content === last ? 'px-2' : 'pl-2');
  expect(guide.rows.filter((item) => item.hasAttribute('data-sidebar-guide-end'))).toEqual([last]);
  expect(guide.submenu.querySelectorAll('[data-sidebar="menu-guide"]')).toHaveLength(1);
  for (const earlier of guide.rows.slice(0, -1)) {
    expect(earlier.querySelector('[data-sidebar="menu-guide"]')).toBeNull();
    expect(earlier.hasAttribute('data-sidebar-guide-end')).toBe(false);
    const earlierMiddle =
      guide.origin +
      px(earlier.style.top) +
      (earlier.querySelector('[data-sidebar="menu-sub-button"]')
        ? layout.sessionMiddle
        : px(earlier.style.height) / 2);
    expect(Math.abs(strokeMiddle - earlierMiddle)).toBeGreaterThan(0.5);
  }
  const clip = guide.submenu.parentElement?.style.height ?? '';
  if (clip.endsWith('px') && Math.abs(px(clip) - guide.ulHeight) < 0.01) {
    expect(Math.abs(guide.guideBottom - 0.5 - titleMiddle)).toBeLessThanOrEqual(0.5);
  }
  if (kind === 'empty') expect(last.textContent).toContain('No conversations yet.');
}

it.each(['default', 'compact'] as const)(
  'ends a project guide on the last row’s title at %s density',
  async (density) => {
    const compact = density === 'compact';
    const sessionCount = 12;
    const layout = installGuideLayout(compact);
    try {
      // The last session starts outside the eight-row window. The project button
      // is taller than its estimate; session rows stay on the estimate.
      const sample = sessions[0];
      if (!sample) throw new Error('Missing a session to copy');
      const guideSessions = Array.from({ length: sessionCount }, (_, index) => ({
        ...sample,
        sessionId: `guide_${index}`,
        projectId: 'alpha',
        pinned: false,
        title: `Guide ${index}`,
        updatedAt: new Date(Date.parse(createdAt) - index * 1000).toISOString(),
      }));
      const container = await mount(
        {
          projects: [project('alpha', 'Alpha'), project('beta', 'Beta')],
          sessions: guideSessions,
        },
        density,
      );
      expect(fixture.virtualCount).toBe(sessionCount + 3);
      expect(conversationLinks(container).length).toBeLessThan(sessionCount);
      expect(container.querySelector('a[href="/sessions/guide_11"]')).toBeNull();
      // The end row is not mounted, so the border still runs the submenu and
      // no turn is drawn on a row that only happens to be last on screen.
      const early = readGuide(projectRow(container, 'alpha'));
      expect(early.turn).toBeNull();
      expect(early.submenu.className).toContain('border-border');
      expect(early.submenu.className).not.toContain('border-transparent');

      const jumpToEnd = async () => {
        const first = container.querySelector<HTMLAnchorElement>(
          '[data-sidebar-index] a[href="/projects/alpha"]',
        );
        await act(async () => {
          first?.focus();
          first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        });
      };
      const expectGuides = () => {
        const alpha = readGuide(projectRow(container, 'alpha'));
        const nextTop = px(projectRow(container, 'beta').style.top);
        expectElbow(projectRow(container, 'alpha'), compact, 'session');
        expect(alpha.origin + alpha.drawn).toBeLessThanOrEqual(nextTop);
        // Beta has no sessions: the turn meets the centered empty line.
        expectElbow(projectRow(container, 'beta'), compact, 'empty');
      };
      // Opening the group tweens the wrapper for 160ms, and that height clips the
      // guide until it lands on the submenu.
      const settleGuide = async (projectId: string) => {
        for (let frame = 0; frame < 20; frame += 1) {
          const submenu = projectRow(container, projectId).querySelector<HTMLElement>(
            '[data-sidebar="menu-sub"]',
          );
          const clip = submenu?.parentElement?.style.height ?? '';
          if (clip.endsWith('px') && Math.abs(px(clip) - px(submenu?.style.height ?? '')) < 0.01) {
            return;
          }
          await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        }
        throw new Error(`Guide for ${projectId} did not finish opening`);
      };

      await jumpToEnd();
      expect(container.querySelector('a[href="/sessions/guide_11"]')).not.toBeNull();
      expect(conversationLinks(container).length).toBeLessThan(sessionCount);
      expectGuides();

      const toggle = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${messages.Desktop.toggleProject.replace('{name}', 'Alpha')}"]`,
      );
      if (!toggle) throw new Error('Missing project toggle');
      await act(async () => toggle.click());
      expect(container.querySelector('a[href="/sessions/guide_11"]')).toBeNull();
      await act(async () => toggle.click());
      await jumpToEnd();
      expect(container.querySelector('a[href="/sessions/guide_11"]')).not.toBeNull();
      await settleGuide('alpha');
      await settleGuide('beta');
      expectGuides();
    } finally {
      layout.restore();
    }
  },
  60000,
);

it.each(['default', 'compact'] as const)(
  'gives a project that scrolls into view the measured project-button height at %s density',
  async (density) => {
    const compact = density === 'compact';
    const estimated = sidebarRowHeights(compact);
    const alphaCount = 10;
    const betaCount = 2;
    const layout = installGuideLayout(compact);
    try {
      const sample = sessions[0];
      if (!sample) throw new Error('Missing a session to copy');
      const copied = (sessionId: string, projectId: string, title: string, index: number) => ({
        ...sample,
        sessionId,
        projectId,
        pinned: false,
        title,
        updatedAt: new Date(Date.parse(createdAt) - index * 1000).toISOString(),
      });
      const container = await mount(
        {
          projects: [project('alpha', 'Alpha'), project('beta', 'Beta'), project('gamma', 'Gamma')],
          sessions: [
            ...Array.from({ length: alphaCount }, (_, index) =>
              copied(`guide_${index}`, 'alpha', `Guide ${index}`, index),
            ),
            ...Array.from({ length: betaCount }, (_, index) =>
              copied(`beta_${index}`, 'beta', `Beta ${index}`, alphaCount + index),
            ),
          ],
        },
        density,
      );
      // Alpha, its sessions, beta, its sessions, gamma, and gamma's empty line.
      expect(fixture.virtualCount).toBe(alphaCount + betaCount + 4);
      expect(container.querySelector('a[href="/projects/beta"]')).toBeNull();

      const first = container.querySelector<HTMLAnchorElement>(
        '[data-sidebar-index] a[href="/projects/alpha"]',
      );
      await act(async () => {
        first?.focus();
        first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });

      const betaTop = px(projectRow(container, 'beta').style.top);
      const gammaTop = px(projectRow(container, 'gamma').style.top);
      expect(gammaTop - betaTop).toBe(
        layout.layout.projectRowHeight + betaCount * estimated.session,
      );
      const beta = readGuide(projectRow(container, 'beta'));
      expectElbow(projectRow(container, 'beta'), compact, 'session');
      expect(beta.origin + beta.drawn).toBeLessThanOrEqual(gammaTop);
      expectElbow(projectRow(container, 'gamma'), compact, 'empty');
    } finally {
      layout.restore();
    }
  },
);

it('names the narrow drawer as the navigation region, not as the command that opens it', async () => {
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
        <DesignKitProvider>
          <SidebarProvider persist={false} shortcut={null} mobileBreakpoint={0}>
            <TestSidebar model={model} drawer />
          </SidebarProvider>
        </DesignKitProvider>
      </IntlProvider>,
    ),
  );
  const drawer = document.querySelector('[role="dialog"]');
  // The dialog names it; a region inside would say it twice.
  expect(drawer?.querySelector('aside')).toBeNull();
  const title = document.getElementById(drawer?.getAttribute('aria-labelledby') ?? '');
  expect(title?.textContent).toBe(messages.Shell.title);
  const header = drawer?.querySelector('[data-sidebar="header"]');
  expect(header?.querySelector('svg[data-brand="symbol"]')).toBeTruthy();
  expect(header?.querySelector('svg[data-brand="wordmark"]')).toBeTruthy();
  expect(drawer?.querySelector('nav a[href="/inbox"]')?.textContent).toContain('Needs you');
});

it('gives unseen success one static mark, keeps waiting and failure glyphs, and makes every unread title strong', async () => {
  const viewed = sessions.slice(0, 4).map((s, i) => ({
    ...s,
    readState: { openedAt: null, seenRunId: null, latestRunId: 'old_' + i, unread: true },
  }));
  const runs = ['succeeded', 'failed', 'running', 'awaiting_user'].map((status, i) => ({
    ...run(viewed[i]!.sessionId, status as RunSummary['status'], createdAt),
    runId: 'old_' + i,
  }));
  const c = await mount({ sessions: viewed, runs });
  const rows = [...c.querySelectorAll<HTMLElement>('[data-session-row]')];
  expect(rows).toHaveLength(4);
  expect(rows[0]!.querySelector('[data-unread-dot]')).not.toBeNull();
  const emphasis = document.createElement('span').style;
  emphasis.fontVariationSettings = fontWeights.semibold;
  for (const row of rows) {
    expect(row.textContent?.match(/Unread/g)).toHaveLength(1);
    expect(
      row.querySelector<HTMLElement>('[data-session-line="title"]')?.style.fontVariationSettings,
    ).toBe(emphasis.fontVariationSettings);
  }
  for (const row of rows.slice(1)) {
    expect(row.querySelector('[data-unread-dot]')).toBeNull();
    expect(row.querySelector('[data-presence]')).not.toBeNull();
  }
});

it('keeps the focused settle action and undo in the same row, and offers the matching read action', async () => {
  const item = {
      ...sessions[0]!,
      readState: { openedAt: null, seenRunId: null, latestRunId: 'run_one', unread: true },
    },
    beside = sessions[1]!;
  let change = 1;
  const api = {
    settleSession: vi.fn(async () => ({ settled: true, undoRevision: ++change })),
    undoSessionSettle: vi.fn(async () => ({ revision: ++change, triage: null })),
    markSessionOpened: vi.fn(async () => ({ ...item.readState, unread: false })),
    markSessionUnread: vi.fn(async () => item.readState),
  };
  fixture.services.workspaces = api;
  const c = await mount({
    sessions: [item, beside],
    runs: [run(item.sessionId, 'succeeded', createdAt)],
  });
  const locate = () => c.querySelector<HTMLElement>(`[data-session-row="${item.sessionId}"]`)!;
  const button = (name: string) =>
    [...locate().querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.getAttribute('aria-label') === name || b.textContent === name,
    );
  const check = button('Settle');
  expect(check).toBeDefined();
  check!.focus();
  await act(async () => check!.click());
  await redraw({
    sessions: [
      { ...item, revision: 2, triage: { settled: true, reason: 'manual', settledAt: createdAt } },
      beside,
    ],
  });
  const undo = button('Undo');
  expect(undo).toBe(document.activeElement);
  expect([...c.querySelectorAll('[data-session-row]')].at(0)).toBe(locate());
  const originalRow = locate();
  await act(async () => undo!.click());
  expect(locate()).toBe(originalRow);
  expect(button('Settle')).toBe(document.activeElement);
  expect(api.undoSessionSettle).toHaveBeenCalledWith(item.sessionId, 2);
  await redraw({ sessions: [{ ...item, revision: 3 }, beside] });
  const menu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const openMenu = async (row: HTMLElement) => {
    const trigger = row.querySelector<HTMLButtonElement>('[data-session-menu]')!;
    await vi.waitFor(() => expect(menu()).toHaveLength(0), { timeout: 10000 });
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(() => expect(menu().length).toBeGreaterThan(0), { timeout: 10000 });
  };
  const itemNamed = (name: string) => menu().find((element) => visibleText(element) === name);
  await openMenu(locate());
  expect(itemNamed('Mark unread')).toBeUndefined();
  await act(async () => itemNamed('Mark read')!.click());
  expect(api.markSessionOpened).toHaveBeenCalledWith(item.sessionId, 'run_one');
  await redraw({
    sessions: [{ ...item, revision: 3, readState: { ...item.readState, unread: false } }, beside],
  });
  await openMenu(locate());
  expect(itemNamed('Mark read')).toBeUndefined();
  await act(async () => itemNamed('Mark unread')!.click());
  expect(api.markSessionUnread).toHaveBeenCalledWith(item.sessionId, 'run_one');
  await openMenu(c.querySelector<HTMLElement>(`[data-session-row="${beside.sessionId}"]`)!);
  expect(itemNamed('Mark unread')).toBeUndefined();
  expect(itemNamed('Mark read')).toBeUndefined();
});

it('keeps the open conversation in place when Corral settles it, and points a project of settled conversations to them', async () => {
  const triage = { settled: true, reason: 'proof_approved', settledAt: createdAt } as const;
  const open = { ...sessions[499]!, triage };
  fixture.pathname = `/sessions/${open.sessionId}`;
  const c = await mount({ sessions: [sessions[0]!, open] });
  expect(c.querySelector(`[data-session-row="${open.sessionId}"]`)).not.toBeNull();
  fixture.pathname = '/projects/alpha';
  await redraw({ sessions: [sessions[0]!, open] });
  expect(c.querySelector(`[data-session-row="${open.sessionId}"]`)).toBeNull();
  expect(c.textContent).not.toContain('No conversations yet.');
  const settled = [...c.querySelectorAll<HTMLAnchorElement>('a[href="/projects/beta"]')].find(
    (link) => link.textContent === '1 settled conversation',
  );
  expect(settled).toBeDefined();
});

it.each(['undo', 'rename', 'restart'] as const)(
  'retains the last pinned row and focus over a folded folder until %s',
  async (outcome) => {
    fixture.collapsed = { alpha: true };
    const item = sessions[123]!;
    const triage = { settled: true, reason: 'manual', settledAt: createdAt } as const;
    fixture.services.workspaces = {
      settleSession: async () => ({ ...triage, undoRevision: 2 }),
      undoSessionSettle: async () => {
        if (outcome === 'restart') throw new ApiError(409, 'REVISION_CONFLICT', 'Expired');
        return { revision: 3, triage: null };
      },
    };
    const container = await mount({ sessions: [item] });
    const locate = () => container.querySelector<HTMLElement>('[data-session-row]');
    const row = locate()!;
    const check = row.querySelector<HTMLButtonElement>('[aria-label="Settle"]')!;
    await act(async () => {
      check.focus();
      check.click();
    });
    const settled = { ...item, pinned: false, revision: 2, triage };
    await redraw({ sessions: [settled] });
    expect(locate()).toBe(row);
    const undo = row.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    expect(undo).toBe(document.activeElement);
    if (outcome === 'rename')
      await redraw({ sessions: [{ ...settled, title: 'Renamed', revision: 3 }] });
    else await act(async () => undo.click());
    if (outcome === 'undo') {
      expect(locate()).toBe(row);
      expect(row.querySelector('[aria-label="Settle"]')).toBe(document.activeElement);
      await redraw({ sessions: [{ ...item, revision: 3 }] });
      expect(locate()).toBe(row);
    } else {
      expect(locate()).toBeNull();
      expect(container.querySelector('[aria-label="Pinned"]')).toBeNull();
    }
  },
);

describe('showing the sidebar from the keyboard', () => {
  /** jsdom focuses hidden elements; a browser refuses until the pane's visibility changes. */
  function reopen(hiddenFrames: number) {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    const page = document.createElement('div');
    page.innerHTML =
      '<button data-sidebar-show></button><button data-sidebar-hide></button><input>';
    document.body.append(page);
    onTestFinished(() => {
      page.remove();
      vi.unstubAllGlobals();
    });
    const [show, hide] = page.querySelectorAll('button');
    const other = page.querySelector('input');
    if (!show || !hide || !other) throw new Error('Missing controls');
    let hidden = hiddenFrames;
    const focus = hide.focus.bind(hide);
    hide.focus = () => {
      if (hidden <= 0) focus();
    };
    show.focus();
    setSidebarOpen(true);
    return {
      show,
      hide,
      other,
      frame() {
        hidden -= 1;
        for (const run of frames.splice(0)) run(0);
        return frames.length;
      },
    };
  }

  it('moves the focus to the hide button once the pane is visible', () => {
    const { show, hide, frame } = reopen(3);
    frame();
    // The browser drops the focus when the show button leaves the page.
    show.blur();
    frame();
    expect(document.activeElement).toBe(document.body);
    expect(frame()).toBe(0);
    expect(document.activeElement).toBe(hide);
  });

  it('leaves the focus where the person moved it meanwhile', () => {
    const { other, frame } = reopen(1);
    other.focus();
    expect(frame()).toBe(0);
    expect(document.activeElement).toBe(other);
  });
});
