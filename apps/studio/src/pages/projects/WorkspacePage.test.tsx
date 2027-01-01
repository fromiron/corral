// @vitest-environment jsdom

import assert from 'node:assert/strict';
import type { SessionEvidenceView, WorkspaceBindingView, WorktreeView } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import type { ProjectSummary, RunSummary, WorkSession } from '@corral/core';
import { createTextAttachment } from '@corral/core';
import { tabStripItem, tabStripList } from '@corral/react/components';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { firstChoiceKey, firstCreation, firstDraftKey } from '../../workbench/firstRequest.ts';
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { changePreferences } from '../../workbench/preferences.ts';
import { readComposerDraft, writeComposerDraft } from '../../workbench/sessionDraft.ts';
import { forgetSharedPresenceHolds } from '../../workbench/useSettledPresence.ts';
import { WorkspacePage } from './WorkspacePage.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  data: {} as Record<string, unknown>,
  /** Views reading the loader data, told when a test loads new data. */
  readers: new Set<() => void>(),
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', async () => {
  const { useSyncExternalStore } = await import('react');
  const listen = (change: () => void) => {
    fixture.readers.add(change);
    return () => fixture.readers.delete(change);
  };
  return {
    workspaceRoute: {
      useLoaderData: () => useSyncExternalStore(listen, () => fixture.data),
      useSearch: () => ({}),
    },
  };
});
vi.mock('../../workbench/ProjectMaterials.tsx', () => ({
  ProjectMaterials: () => <p>Project materials</p>,
}));
vi.mock('../../workbench/useModels.ts', () => ({ useModelProfiles: () => [] }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  changePreferences({ newAdvisor: null });
  localStorage.clear();
  sessionStorage.clear();
  // Run ids repeat across cases; the views' shared memory of ended runs must not.
  forgetSharedPresenceHolds();
});

const project: ProjectSummary = {
  projectId: 'alpha',
  name: 'Alpha',
  description: '',
  revision: 1,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
  archivedAt: null,
};
const session = (sessionId: string, title: string): WorkSession => ({
  sessionId,
  projectId: 'alpha',
  choice: null,
  title,
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
  archivedAt: null,
  autoStart: true,
  entries: [],
});
const pending = (sessionId: string): NeedsYouItem => ({
  projectId: 'alpha',
  kind: 'uncertain_write',
  sessionId,
  sessionTitle: 'Fix the build',
  runId: null,
  detail: null,
});
const binding: WorkspaceBindingView = {
  bindingId: 'binding_1',
  projectId: 'alpha',
  path: '/work/alpha',
  isGit: true,
  verifyCommands: [],
  checksRevision: 0,
  setupCommand: null,
  setupRevision: 0,
  lastSetupMs: null,
  status: { branch: 'main', head: 'abc1234', changed: 2 },
  missing: false,
};
const copy: WorktreeView = {
  sessionId: 'session_1',
  bindingId: 'binding_1',
  copyGeneration: 1,
  baseCommit: 'abc1234abc1234',
  createdAt: '2026-11-10T00:00:00.000Z',
  removedAt: null,
  reviewed: false,
  missing: false,
  setup: null,
};

beforeEach(() => {
  fixture.data = {
    project,
    projects: [project],
    runs: [],
    sessions: [session('session_1', 'Fix the build'), session('session_2', 'Plan the release')],
    totals: { runs: 0 },
  };
  fixture.services = {
    mode: 'server',
    live: false,
    models: null,
    persistent: true,
    repository: { listSessions: vi.fn(async () => []) },
    workspaces: {
      inbox: vi.fn(async () => [pending('session_1'), pending('session_2')]),
      sessionEvidence: vi.fn(async (): Promise<SessionEvidenceView[]> => []),
      binding: vi.fn(async () => binding),
      worktree: vi.fn(async (sessionId: string) => (sessionId === 'session_1' ? copy : null)),
      gitStatus: vi.fn(async () => {
        throw new Error('Git inspection requires the local server.');
      }),
    },
  };
});

function SettingsBridge({ children }: { children: ReactNode }) {
  const location = useRouterState({ select: (state) => state.location });
  return (
    <SettingsNavigationContext.Provider
      value={{
        projects: [project],
        returnTo: location.href,
        search: {},
        link: (section, projectId) => ({
          to: location.pathname,
          search: { ...location.search, settings: section, settingsProject: projectId },
          resetScroll: false,
        }),
      }}
    >
      {children}
    </SettingsNavigationContext.Provider>
  );
}

async function settle() {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function render(entry = '/projects/alpha') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRootRoute({
    component: () => (
      <SettingsBridge>
        <Outlet />
      </SettingsBridge>
    ),
  });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{path}</p> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/projects/$projectId',
        component: WorkspacePage,
      }),
      stub('/inbox'),
      stub('/sessions/$sessionId'),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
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
  return { container, router };
}

const tabs = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'),
];
const tabName = (tab: HTMLElement) =>
  (tab.querySelector('span > span:last-child')?.textContent ?? tab.textContent ?? '').trim();

it('has Conversations, Runs, Environment and Instructions & memory tabs, and no Teams tab', async () => {
  const { container } = await render();
  expect(tabs(container).map(tabName)).toEqual([
    'Conversations 2',
    'Runs',
    'Environment',
    'Instructions & memory',
  ]);
  expect(tabs(container).some((tab) => /^Teams/.test(tabName(tab)))).toBe(false);
  // The tabs are named for what they switch, not after the project they belong to.
  expect(container.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe(
    messages.Projects.tabsLabel,
  );
  expect(messages.Projects.tabsLabel).not.toBe(messages.Projects.label);
  expect(
    [...container.querySelectorAll('button')].some((button) => button.textContent === 'New Crew'),
  ).toBe(false);
});

it('adds Pull requests after the four tabs only for a GitHub origin, and forgets it without one', async () => {
  localStorage.setItem('corral:project-tab:alpha', JSON.stringify('pullRequests'));
  const plain = await render();
  expect(tabs(plain.container).map(tabName)).toHaveLength(4);
  expect(
    plain.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
  ).toContain('Conversations');
  for (const dispose of disposals.splice(0)) await dispose();
  fixture.data = { ...fixture.data, originRepository: 'acme/widgets' };
  const listProjectPullRequests = vi.fn(async () => ({
    kind: 'ready',
    repository: 'acme/widgets',
    filter: 'all',
    observedAt: '2026-12-07T09:30:00.000Z',
    truncated: false,
    items: [],
  }));
  fixture.services = { ...fixture.services, automation: { listProjectPullRequests } };
  const github = await render();
  expect(tabs(github.container).map(tabName).at(-1)).toBe('Pull requests');
  expect(
    github.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
  ).toContain('Pull requests');
  expect(listProjectPullRequests).toHaveBeenCalledWith('alpha', 'all');
});

it('opens Pull requests from its address only when the project has a GitHub origin', async () => {
  const selected = (container: HTMLElement) =>
    container.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '';
  const plain = await render('/projects/alpha#pull-requests');
  expect(selected(plain.container)).toContain('Conversations');
  for (const dispose of disposals.splice(0)) await dispose();
  fixture.data = { ...fixture.data, originRepository: 'acme/widgets' };
  fixture.services = {
    ...fixture.services,
    automation: {
      listProjectPullRequests: vi.fn(async () => ({
        kind: 'ready',
        repository: 'acme/widgets',
        filter: 'all',
        observedAt: '2026-12-07T09:30:00.000Z',
        truncated: false,
        items: [],
      })),
    },
  };
  const github = await render('/projects/alpha#pull-requests');
  expect(selected(github.container)).toContain('Pull requests');
  const conversations = tabs(github.container).find((tab) => /^Conversations/.test(tabName(tab)));
  expect(conversations).toBeDefined();
  await act(async () => conversations?.click());
  await settle();
  expect(selected(github.container)).toContain('Conversations');
  expect(github.router.state.location.href).toBe('/projects/alpha');
});

it('keeps the tab strip scrolling inside itself under a short fade, tighter where its place is narrow', async () => {
  const { container } = await render();
  const list = container.querySelector('[role="tablist"]');
  for (const name of tabStripList.split(' ')) expect(list?.classList.contains(name)).toBe(true);
  expect(tabs(container).every((tab) => tab.classList.contains(tabStripItem))).toBe(true);
  expect(list?.parentElement?.classList.contains('@container')).toBe(true);
});

it('starts a conversation with one action without a setup menu', async () => {
  const { container } = await render();
  const start = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'New conversation',
  );
  expect(start).toBeTruthy();
  expect(
    container.querySelector('button[aria-label="More ways to start a conversation"]'),
  ).toBeNull();
});

it('heads the project with its folder state, pending count and actions', async () => {
  const { container } = await render();
  // The path bar names the project; the page keeps the name for the outline only.
  expect(container.querySelector('h1')?.textContent).toBe('Alpha');
  expect(container.querySelector('h1')?.className).toContain('sr-only');
  const count = [...container.querySelectorAll('a')].find(
    (link) => link.textContent === '2 pending',
  );
  // Every inbox item of the project, leading to Needs you and back here.
  const inbox = new URL(count?.getAttribute('href') ?? '', 'http://x');
  expect(inbox.pathname).toBe('/inbox');
  expect(inbox.searchParams.get('returnTo')).toBe('/projects/alpha');
  expect(container.textContent).toContain('Source folder linked');
  const buttons = [...container.querySelectorAll('button')].map((button) => button.textContent);
  expect(buttons).toContain('New conversation');
  expect(buttons.some((text) => text?.includes('New meeting'))).toBe(true);
  // The sample-data preview is not a header action of its own.
  expect(
    [...container.querySelectorAll('a')].some((link) => link.textContent === 'Task board preview'),
  ).toBe(false);
});

it('keeps rename, archive and all projects in one more menu', async () => {
  const { container } = await render();
  const more = container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Alpha"]');
  expect(more).toBeTruthy();
  // The menu follows the start actions at the row's end, after New meeting.
  const order = [...container.querySelectorAll('button')].map(
    (button) => button.getAttribute('aria-label') ?? button.textContent,
  );
  expect(order.indexOf('Actions for Alpha')).toBeGreaterThan(
    order.findIndex((text) => text?.includes('New meeting')),
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  await act(async () => more?.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).toBeTruthy();
  const items = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  // The kit item repeats its label for layout; each row is read by what it starts with.
  const expected = ['Rename', 'Archive', 'All projects…'];
  expect(items).toHaveLength(expected.length);
  for (const [index, item] of items.entries())
    expect(item.textContent).toMatch(new RegExp(`^${expected[index]}`));
  // The task board preview is gone: nothing in the menu leads to a sample screen.
  expect(menu?.querySelector('a[href^="/preview"]')).toBeNull();
  expect(menu?.textContent).not.toMatch(/Task board|Preview/);
});

it('says the pending count once, in the header', async () => {
  const { container } = await render();
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]');
  expect(panel?.textContent).not.toMatch(/need(s)? you/);
  expect(container.textContent?.match(/2 pending/g)).toHaveLength(1);
});

const named = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].filter(
    (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
  );
const emptyBox = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[role="tabpanel"] [data-slot="empty-state"]');

it('shows one empty state holding the start when the project has no sessions', async () => {
  fixture.data = { ...fixture.data, sessions: [] };
  const createSession = vi.fn(async () => ({ ok: true, session: session('session_9', 'New') }));
  fixture.services = {
    ...fixture.services,
    repository: { listSessions: vi.fn(async () => []), createSession },
    workspaces: { ...(fixture.services.workspaces as object), inbox: vi.fn(async () => []) },
  };
  const { container, router } = await render();
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.querySelectorAll('[data-slot="empty-state"]')).toHaveLength(1);
  const box = emptyBox(container) as HTMLElement;
  expect(box.textContent).toContain(messages.Sessions.emptyTitle);
  // The old getting-started card and its separate sentence are gone.
  expect(container.textContent).not.toContain('Getting started');
  expect(panel.querySelectorAll('p').length).toBeLessThanOrEqual(1);
  // The first message starts here, under the words a blank conversation uses; a blank
  // conversation is the sidebar's to open.
  expect(box.querySelector('h3')?.textContent).toBe(messages.Desktop.homeTitle);
  expect(named(container, 'New conversation')).toHaveLength(0);
  expect(named(box, 'New meeting')).toHaveLength(0);
  expect(named(container, 'New meeting')).toHaveLength(1);
  expect(createSession).not.toHaveBeenCalled();
  expect(router.state.location.pathname).toBe('/projects/alpha');
});

it('keeps New conversation out of the header on every tab while nothing is listed, so no tab moves', async () => {
  const archived = { ...session('session_old', 'Old'), archivedAt: '2026-11-11T00:00:00.000Z' };
  fixture.data = { ...fixture.data, sessions: [archived] };
  const { container } = await render();
  const header = () => named(container, 'New conversation');
  expect(emptyBox(container)).not.toBeNull();
  expect(header()).toHaveLength(0);
  // Another tab: the header stays as it was, so the tab strip keeps its place.
  await act(async () => tabs(container)[1]?.click());
  expect(emptyBox(container)).toBeNull();
  expect(named(container, 'New conversation')).toHaveLength(0);
  expect(named(container, 'New meeting')).toHaveLength(1);
  await act(async () => tabs(container)[0]?.click());
  expect(emptyBox(container)).not.toBeNull();
  // Showing the archived conversation fills the list, so the start goes back up.
  const show = named(container, messages.Sessions.showArchived.replace('{count}', '1'));
  await act(async () => show[0]?.click());
  expect(emptyBox(container)).toBeNull();
  expect(header()).toHaveLength(1);
});

it('offers setup only in a working project', async () => {
  fixture.data = { ...fixture.data, sessions: [] };
  fixture.services = {
    ...fixture.services,
    live: true,
    models: { newConversationModel: async () => ({ choice: null, revision: '1' }) },
  };
  const first = await render();
  const box = emptyBox(first.container) as HTMLElement;
  const names = [...box.querySelectorAll('button, a')].map(
    (node) => node.getAttribute('aria-label') ?? node.textContent,
  );
  expect(names).toEqual([
    messages.Composer.attachmentActions,
    messages.FirstRequest.open,
    messages.Sessions.send,
    messages.Sessions.connectModel,
  ]);
  for (const dispose of disposals.splice(0)) await dispose();
  fixture.data = {
    ...fixture.data,
    project: { ...project, archivedAt: '2026-11-11T00:00:00.000Z' },
  };
  const { container } = await render();
  expect(
    [...(emptyBox(container)?.querySelectorAll('button, a') ?? [])].map((node) => node.textContent),
  ).toEqual([]);
  expect(named(container, 'New conversation')).toHaveLength(0);
});

it('links the first folder in the composer once, refreshes the project and focuses the remaining model action', async () => {
  fixture.data = { ...fixture.data, sessions: [] };
  const linking = Promise.withResolvers<WorkspaceBindingView>();
  const bind = vi.fn(() => linking.promise);
  const folder = vi.fn<() => Promise<WorkspaceBindingView | null>>(async () => null);
  fixture.services = {
    ...fixture.services,
    live: true,
    models: { newConversationModel: async () => ({ choice: null, revision: '1' }) },
    workspaces: { ...(fixture.services.workspaces as object), binding: folder, bind },
  };
  const { container, router } = await render();
  const box = emptyBox(container);
  assert(box);
  const link = named(box, messages.Files.link);
  expect(link).toHaveLength(1);
  const draft = box.querySelector('textarea');
  assert(draft && link[0]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      draft,
      'Keep this draft',
    );
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  draft.setSelectionRange(1, 3);
  await act(async () => link[0]?.click());
  await settle();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  assert(dialog);
  const path = dialog.querySelector('input');
  assert(path);
  expect(dialog.textContent).toContain(messages.Files.linkObservesOnly);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      path,
      binding.path,
    );
    path.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(bind).not.toHaveBeenCalled();
  const submit = named(dialog, messages.Files.link)[0];
  assert(submit);
  await act(async () => {
    submit.click();
    submit.click();
  });
  expect(bind).toHaveBeenCalledExactlyOnceWith(project.projectId, binding.path);
  folder.mockResolvedValue(binding);
  await act(async () => linking.resolve(binding));
  await settle();
  expect(router.state.location.href).toBe('/projects/alpha');
  expect(named(box, messages.Files.link)).toHaveLength(0);
  expect(box.textContent).toContain(messages.FirstRequest.worktree);
  expect([draft.value, draft.selectionStart, draft.selectionEnd]).toEqual([
    'Keep this draft',
    1,
    3,
  ]);
  const actions = box.querySelectorAll('[data-connect-model]');
  expect(actions).toHaveLength(1);
  expect(document.activeElement).toBe(actions[0]);
});

it('offers setup once when a first request still needs saving after the conversation appears', async () => {
  fixture.services = {
    ...fixture.services,
    live: true,
    models: { newConversationModel: async () => ({ choice: null, revision: '1' }) },
    workspaces: { ...(fixture.services.workspaces as object), binding: async () => null },
  };
  const services = fixture.services as never;
  firstCreation(services, project.projectId, 'New conversation');
  localStorage.setItem(
    firstDraftKey(services, project.projectId),
    JSON.stringify('Resume this request'),
  );
  const { container } = await render();
  expect(
    container.querySelector<HTMLTextAreaElement>('[data-testid="project-request"] textarea')?.value,
  ).toBe('Resume this request');
  const actions = [...container.querySelectorAll('[role="tabpanel"] :is(button, a)')].map(
    (item) => item.textContent,
  );
  expect(actions.filter((name) => name === messages.Files.link)).toHaveLength(1);
  expect(actions.filter((name) => name === messages.FirstRequest.connect)).toHaveLength(1);
});

it('keeps the connection and workspace settings when conversations exist', async () => {
  fixture.services = { ...fixture.services, live: true, models: {} };
  const { container } = await render();
  const links = [...container.querySelectorAll<HTMLAnchorElement>('[role="tabpanel"] a')];
  expect(
    links.find((link) => link.textContent === messages.Sessions.connectModel)?.search,
  ).toContain('settings=models');
  expect(links.some((link) => link.search.includes('settings=project'))).toBe(true);
});

it('opens the newest empty conversation instead of making another', async () => {
  const blank = (sessionId: string, updatedAt: string, extra: Partial<WorkSession> = {}) => ({
    ...session(sessionId, 'New conversation'),
    autoTitle: true,
    updatedAt,
    ...extra,
  });
  const later = '2026-11-12T00:00:00.000Z';
  const listSessions = vi.fn(async () => [
    blank('session_old', '2026-11-11T00:00:00.000Z'),
    blank('session_empty', '2026-11-11T12:00:00.000Z'),
    // A real draft, an existing request, a meeting or an existing project brief needs its own conversation.
    blank('session_asked', later, {
      entries: [{ entryId: 'e1' } as unknown as WorkSession['entries'][number]],
    }),
    blank('session_archived', later, { archivedAt: later }),
    blank('session_meeting', later, { meeting: {} as WorkSession['meeting'] }),
    blank('session_child', later, { parentSessionId: 'session_old' }),
    blank('session_purpose', later, { objective: 'Ship it' }),
    blank('session_criteria', later, { criteria: ['Tests pass'] }),
    // A conversation someone named is not empty, even without a request.
    { ...session('session_named', 'Plan'), updatedAt: later },
  ]);
  const createSession = vi.fn(async () => ({ ok: true, session: session('session_9', 'New') }));
  fixture.services = { ...fixture.services, repository: { listSessions, createSession } };
  const { container, router } = await render();
  const start = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'New conversation',
  );
  await act(async () => start?.click());
  await settle();
  expect(listSessions).toHaveBeenCalledWith('alpha');
  expect(createSession).not.toHaveBeenCalled();
  expect(router.state.location.pathname).toBe('/sessions/session_empty');
});

it('creates a conversation if the reusable-looking one holds an attachment-only draft', async () => {
  const prior = { ...session('session_attachment', 'New conversation'), autoTitle: true };
  const attachment = createTextAttachment('draft.txt', 'text/plain', 'Unsent notes.');
  writeComposerDraft(prior.sessionId, {
    ...readComposerDraft(prior.sessionId),
    attachments: [attachment],
  });
  const listSessions = vi.fn(async () => [prior]);
  const createSession = vi.fn(async () => ({ ok: true, session: session('session_9', 'New') }));
  fixture.services = { ...fixture.services, repository: { listSessions, createSession } };
  const { container, router } = await render();
  const start = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'New conversation',
  );
  await act(async () => start?.click());
  await settle();
  expect(createSession).toHaveBeenCalledTimes(1);
  expect(router.state.location.pathname).toBe('/sessions/session_9');
  expect(readComposerDraft(prior.sessionId).attachments).toEqual([attachment]);
  expect(readComposerDraft(prior.sessionId).text).toBe('');
});

it('applies the default advisor effort when opening a new conversation without a first draft', async () => {
  const advisor = { modelProfile: 'beta', reasoning: { mode: 'fixed', level: 'high' } } as const;
  changePreferences({ newAdvisor: advisor });
  const made = { ...session('session_9', 'New'), autoTitle: true };
  const listSessions = vi.fn(async (): Promise<WorkSession[]> => []);
  const createSession = vi.fn(async (_: { operationId?: string }) => ({ ok: true, session: made }));
  const updateSession = vi.fn(async () => ({
    ok: true,
    session: { ...made, advisor, revision: 2 },
  }));
  fixture.services = {
    ...fixture.services,
    live: true,
    repository: { listSessions, createSession, updateSession },
  };
  const { container, router } = await render();
  const start = async () => {
    await act(async () => named(container, 'New conversation')[0]?.click());
    await settle();
  };
  updateSession.mockResolvedValueOnce({ ok: false } as never);
  await start();
  expect(container.textContent).toContain(messages.FirstRequest.failed);
  listSessions.mockResolvedValue([made]);
  await start();
  expect(updateSession).toHaveBeenLastCalledWith(made.sessionId, { advisor, expectedRevision: 1 });
  expect(updateSession).toHaveBeenCalledTimes(2);
  expect(createSession.mock.calls[1]?.[0]?.operationId).toEqual(
    createSession.mock.calls[0]?.[0]?.operationId,
  );
  expect(router.state.location.pathname).toBe('/sessions/session_9');
});

it('gives the model picked for the first request to the conversation New conversation opens', async () => {
  const choice = { modelProfile: 'beta', reasoning: { mode: 'fixed', level: 'high' } };
  const made = session('session_9', 'New');
  const listSessions = vi.fn(async () => [
    { ...session('session_empty', 'New conversation'), autoTitle: true },
  ]);
  const createSession = vi.fn(async (_: { operationId?: string }) => ({ ok: true, session: made }));
  const updateSession = vi.fn(async (_id: string, patch: object) => ({
    ok: true,
    session: { ...made, ...patch, revision: made.revision + 1 },
  }));
  const setNewConversationModel = vi.fn();
  fixture.services = {
    ...fixture.services,
    models: {
      newConversationModel: async () => ({ choice: null, revision: '1' }),
      setNewConversationModel,
    },
    repository: { listSessions, createSession, updateSession },
  };
  const key = firstChoiceKey(fixture.services as never, 'alpha');
  localStorage.setItem(key, JSON.stringify(choice));
  const { container, router } = await render();
  const start = async () => {
    await act(async () => named(container, 'New conversation')[0]?.click());
    await settle();
  };
  updateSession.mockResolvedValueOnce({ ok: false } as never);
  await start();
  expect(router.state.location.pathname).toBe('/projects/alpha');
  expect(container.textContent).toContain(messages.FirstRequest.failed);
  expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual(choice);
  await start();
  expect(updateSession).toHaveBeenLastCalledWith('session_9', { choice, expectedRevision: 1 });
  expect(createSession.mock.calls[1]?.[0]).toEqual(createSession.mock.calls[0]?.[0]);
  expect(router.state.location.pathname).toBe('/sessions/session_9');
  expect(localStorage.getItem(key)).toBeNull();
  expect(setNewConversationModel).not.toHaveBeenCalled();
});

it('lets the group name a session without a run; its row says neither that nor "no runs"', async () => {
  fixture.services = {
    ...fixture.services,
    workspaces: { ...(fixture.services.workspaces as object), inbox: vi.fn(async () => []) },
  };
  const { container } = await render();
  const rows = [...container.querySelectorAll<HTMLElement>('[role="tabpanel"] li')];
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.closest('details')?.querySelector('summary')?.textContent).toBe(
      `${messages.Sessions.listState.empty}2`,
    );
    expect(row.textContent).not.toContain(messages.Sessions.listState.empty);
    expect(row.textContent).not.toMatch(/no runs/);
  }
});

it('shows the source folder and each working copy, saying where nothing is known', async () => {
  const { container } = await render();
  const environment = tabs(container).find((tab) => tabName(tab) === 'Environment');
  await act(async () => environment?.click());
  await settle();
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.textContent).toContain('Source folder');
  expect(panel.textContent).toContain('main');
  const settings = [...panel.querySelectorAll('a')].find(
    (link) => link.textContent === 'Open project settings',
  );
  const href = new URL(settings?.getAttribute('href') ?? '', 'http://x');
  expect(href.searchParams.get('settings')).toBe('project');
  expect(href.searchParams.get('settingsProject')).toBe('alpha');
  const row = [...panel.querySelectorAll('tr')].find((tr) =>
    tr.textContent?.includes('Fix the build'),
  );
  expect(row).toBeTruthy();
  // Branch and changes are not reported for this copy: neither reads as "none".
  expect(row?.textContent?.match(/No information/g)?.length).toBe(2);
  expect(panel.textContent).not.toContain('Plan the release');
  // The folder's state is said once, in the header above the tabs.
  expect(
    container.textContent?.match(new RegExp(messages.Workspace.folder.ready, 'g')),
  ).toHaveLength(1);
  expect(panel.textContent).not.toContain(messages.Workspace.folder.ready);
});

it.each([
  [true, messages.Git.detached],
  [false, 'No information'],
] as const)(
  'a detached worktree says so in the branch cell only for a review session (%s)',
  async (review, branch) => {
    fixture.data.sessions = [
      {
        ...session('session_1', 'Fix the build'),
        ...(review ? { reviewPrOrigin: { number: 128 } as WorkSession['reviewPrOrigin'] } : {}),
      },
    ];
    const workspaces = fixture.services.workspaces as Record<string, unknown>;
    workspaces.gitStatus = vi.fn(async () => ({ head: { branch: null }, entries: [] }));
    const { container } = await render();
    const environment = tabs(container).find((tab) => tabName(tab) === 'Environment');
    await act(async () => environment?.click());
    await settle();
    const row = [...container.querySelectorAll('[role="tabpanel"] tr')].find((tr) =>
      tr.textContent?.includes('Fix the build'),
    );
    expect(row?.querySelectorAll('td')[1]?.textContent).toBe(branch);
  },
);

// glossary.md, "Terms with an explanation": the worktree list's section label explains the term by one
// icon right after it, outside the heading.
it('explains the worktree once, after the label of the worktree list', async () => {
  const { container } = await render();
  const environment = tabs(container).find((tab) => tabName(tab) === 'Environment');
  await act(async () => environment?.click());
  await settle();
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  const hints = [...panel.querySelectorAll<HTMLElement>('[data-term-hint]')];
  expect(hints).toHaveLength(1);
  const hint = hints[0] as HTMLElement;
  expect(hint.dataset.termHint).toBe('paddock');
  const terms = messages.Terms as Record<string, string | { name: string; meaning: string }>;
  expect(hint.getAttribute('aria-label')).toBe(messages.Terms.about.replace('{term}', 'Worktree'));
  expect(document.getElementById(hint.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    (terms.paddock as { meaning: string } | undefined)?.meaning,
  );
  const label = [...panel.querySelectorAll('h2')].find((h2) =>
    h2.textContent?.startsWith(messages.Workspace.environment.copies),
  );
  expect(label).toBeDefined();
  expect(label?.contains(hint)).toBe(false);
  expect(label?.nextElementSibling).toBe(hint);
});

it('stops reading working copies once the Environment tab is left', async () => {
  const ids = Array.from({ length: 8 }, (_, index) => `session_${index + 1}`);
  fixture.data = { ...fixture.data, sessions: ids.map((id) => session(id, `Session ${id}`)) };
  const reads: (() => void)[] = [];
  const workspaces = fixture.services.workspaces as Record<string, ReturnType<typeof vi.fn>>;
  workspaces.worktree = vi.fn(
    (sessionId: string) =>
      new Promise<WorktreeView>((resolve) => {
        reads.push(() => resolve({ ...copy, sessionId }));
      }),
  );
  workspaces.gitStatus = vi.fn(async () => ({ head: { branch: 'main' }, entries: [] }));
  const { container } = await render();
  const environment = tabs(container).find((tab) => tabName(tab) === 'Environment');
  await act(async () => environment?.click());
  await settle();
  // A few at a time: the first batch is in flight.
  expect(workspaces.worktree).toHaveBeenCalledTimes(4);
  const sessionsTab = tabs(container).find((tab) => tabName(tab).startsWith('Conversations'));
  await act(async () => sessionsTab?.click());
  await settle();
  for (const read of reads.splice(0)) await act(async () => read());
  await settle();
  expect(workspaces.worktree).toHaveBeenCalledTimes(4);
  expect(workspaces.gitStatus).not.toHaveBeenCalled();
});

it('reads every working copy of the project in one request', async () => {
  const workspaces = fixture.services.workspaces as Record<string, ReturnType<typeof vi.fn>>;
  let signal: AbortSignal | undefined;
  workspaces.projectWorktrees = vi.fn(async (_projectId: string, given: AbortSignal) => {
    signal = given;
    return [{ worktree: copy, git: { branch: 'fix/build', changed: 3 } }];
  });
  const { container } = await render();
  const open = (name: string) =>
    act(async () =>
      tabs(container)
        .find((tab) => tabName(tab).startsWith(name))
        ?.click(),
    );
  await open('Environment');
  await settle();
  const table = container.querySelector('table');
  expect(table?.textContent).toContain('Fix the build');
  expect(table?.textContent).toContain('fix/build');
  expect(table?.textContent).not.toContain('Plan the release');
  expect(workspaces.projectWorktrees).toHaveBeenCalledTimes(1);
  expect(workspaces.worktree).not.toHaveBeenCalled();
  await open('Conversations');
  expect(signal?.aborted).toBe(true);

  workspaces.projectWorktrees.mockRejectedValue(new Error('offline'));
  await open('Environment');
  await settle();
  expect(container.querySelector('table')?.textContent).toContain('Plan the release');
});

// The Sessions tab groups sessions by state (docs/specs/workbench.md#세션-목록의-상태와-처리할-항목).
const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T00:00:00.000Z`;
const ran = (sessionId: string, status: RunSummary['status']): RunSummary => ({
  runId: `run_${sessionId}`,
  sessionId,
  projectId: 'alpha',
  requestId: `run_${sessionId}`,
  round: 1,
  status,
  startedAt: at(9),
});
const inboxItem = (
  kind: NeedsYouItem['kind'],
  sessionId: string,
  detail: string | null = null,
): NeedsYouItem => ({
  projectId: 'alpha',
  kind,
  sessionId,
  sessionTitle: sessionId,
  runId: null,
  detail,
});

/**
 * A waits for the person, B failed, C runs, D has only a purpose, E finished, X was cancelled
 * and Y is empty.
 */
function stateFixture(inbox: () => Promise<NeedsYouItem[]>) {
  fixture.data = {
    ...fixture.data,
    sessions: [
      { ...session('A', 'Answer the question'), updatedAt: at(5) },
      { ...session('B', 'Build the report'), updatedAt: at(4) },
      { ...session('C', 'Crunch the numbers'), updatedAt: at(3) },
      { ...session('D', 'Draft the plan'), objective: 'Plan the release', updatedAt: at(2) },
      { ...session('E', 'Edit the notes'), updatedAt: at(1) },
      { ...session('X', 'Cancelled export'), updatedAt: at(6) },
      { ...session('Y', 'Blank page'), updatedAt: at(7) },
    ],
    runs: [
      ran('A', 'awaiting_user'),
      ran('B', 'failed'),
      ran('C', 'running'),
      ran('E', 'succeeded'),
      ran('X', 'cancelled'),
    ],
  };
  const read = vi.fn(inbox);
  fixture.services = {
    ...fixture.services,
    workspaces: { ...(fixture.services.workspaces as object), inbox: read },
  };
  return read;
}
/** B's failed run left writes to confirm. */
const waitingItems = () => [inboxItem('uncertain_write', 'B', '2')];

/** Each group as shown: its disclosure, its list's name and the sessions listed in it. */
function groups(container: HTMLElement) {
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  return [...panel.querySelectorAll<HTMLDetailsElement>('details')].map((details) => {
    const list = details.querySelector<HTMLElement>('ul');
    const label = list?.getAttribute('aria-labelledby');
    return {
      details,
      name: label ? document.getElementById(label)?.textContent : null,
      rows: [...details.querySelectorAll<HTMLAnchorElement>('li a[href^="/sessions/"]')].map(
        (link) => new URL(link.href, 'http://x').pathname.split('/')[2],
      ),
    };
  });
}

async function search(container: HTMLElement, value: string) {
  const field = container.querySelector<HTMLInputElement>('input[type="search"]');
  if (!field) throw new Error('no search field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

// docs/specs/features/presence.md "벗어날 때의 유예": the grace on the Sessions tab's groups.
describe('the exit grace on the session groups', () => {
  const later = (sessionId: string, status: RunSummary['status']): RunSummary => ({
    ...ran(sessionId, status),
    runId: `run_${sessionId}_next`,
    startedAt: at(10),
  });
  const where = (container: HTMLElement, id: string) =>
    groups(container).find((group) => group.rows.includes(id))?.name;
  /** Every heading's count is the number of rows its group shows. */
  const countsMatch = (container: HTMLElement) => {
    for (const group of groups(container))
      expect(group.details.querySelector('summary h3')?.textContent).toBe(
        `${group.name}${group.rows.length}`,
      );
  };
  /** The run list poll: new runs, drawn again. */
  async function poll(runs: RunSummary[]) {
    await act(async () => {
      fixture.data = { ...fixture.data, runs };
      for (const reader of fixture.readers) reader();
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const base = () =>
    (fixture.data as { runs: RunSummary[] }).runs.filter((r) => r.sessionId !== 'C');

  let container: HTMLElement;
  beforeEach(async () => {
    stateFixture(async () => []);
    ({ container } = await render());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a row in progress when its next run starts within two seconds of the end', async () => {
    expect(where(container, 'C')).toBe('In progress');
    await poll([...base(), ran('C', 'succeeded')]);
    expect(where(container, 'C')).toBe('In progress');
    countsMatch(container);
    await advance(1000);
    await poll([...base(), ran('C', 'succeeded'), later('C', 'created')]);
    await advance(3000);
    expect(where(container, 'C')).toBe('In progress');
    countsMatch(container);
  });

  it('moves a row to Ended two seconds after the end, without a next run', async () => {
    await poll([...base(), ran('C', 'succeeded')]);
    await advance(1500);
    await poll([...base(), ran('C', 'succeeded')]);
    expect(where(container, 'C')).toBe('In progress');
    await advance(500);
    expect(where(container, 'C')).toBe('Ended');
    countsMatch(container);
  });

  it('moves a row that waits for the person to Needs attention, and a failed one to Ended, at once', async () => {
    await poll([...base(), ran('C', 'awaiting_user')]);
    expect(where(container, 'C')).toBe('Needs attention');
    countsMatch(container);
    await poll([...base(), later('C', 'running')]);
    expect(where(container, 'C')).toBe('In progress');
    await poll([...base(), later('C', 'failed')]);
    expect(where(container, 'C')).toBe('Ended');
    countsMatch(container);
    // Ended does not name the failure: the row does, once.
    const row = container.querySelector(`[role="tabpanel"] [data-session-row="C"]`);
    expect(
      [...(row?.querySelectorAll('[data-presence-label]') ?? [])].map((el) => el.textContent),
    ).toEqual([messages.Presence.state.failed]);
    expect(row?.querySelector('[data-presence-label]')?.getAttribute('data-presence-label')).toBe(
      'run:run_C_next',
    );
  });
});

it('groups the sessions by state, in order, each headed by its name and count', async () => {
  stateFixture(async () => waitingItems());
  const { container } = await render();
  expect(groups(container).map(({ name, rows }) => [name, rows])).toEqual([
    ['Needs attention', ['A', 'B']],
    ['In progress', ['C']],
    ['No run yet', ['D']],
    ['Ended', ['E']],
    ['Cancelled', ['X']],
    ['Empty conversation', ['Y']],
  ]);
  // The header is the group's name and its number of sessions, as Needs you heads its groups,
  // one level under the tab's own Sessions heading.
  const tabHeadings = container.querySelectorAll('[role="tabpanel"] h2');
  expect([...tabHeadings].map((heading) => heading.textContent)).toEqual([
    messages.Sessions.heading,
  ]);
  for (const group of groups(container)) {
    const heading = group.details.querySelector('summary h3');
    expect(heading?.textContent).toBe(`${group.name}${group.rows.length}`);
  }
  // No status filter: the groups are the states.
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.querySelector('[role="combobox"]')).toBeNull();
  expect(panel.textContent).not.toMatch(/All statuses|Session status/);
  expect(panel.querySelector('[aria-label="Session status"]')).toBeNull();
});

it('starts Cancelled and Empty conversation collapsed and every other group open', async () => {
  stateFixture(async () => waitingItems());
  const { container } = await render();
  expect(groups(container).map(({ name, details }) => [name, details.open])).toEqual([
    ['Needs attention', true],
    ['In progress', true],
    ['No run yet', true],
    ['Ended', true],
    ['Cancelled', false],
    ['Empty conversation', false],
  ]);
  // A collapsed group opens from its header, and stays open through the next render.
  const empty = groups(container).find((group) => group.name === 'Empty conversation');
  const summary = empty?.details.querySelector<HTMLElement>('summary');
  expect(summary?.textContent).toBe('Empty conversation1');
  await act(async () => summary?.click());
  await settle();
  await search(container, 'x');
  await search(container, '');
  expect(groups(container).find((group) => group.name === 'Empty conversation')?.details.open).toBe(
    true,
  );
  expect(
    empty?.details.querySelector('button[aria-label="Archive empty conversation: Blank page"]'),
  ).toBeTruthy();
});

it('keeps only matching rows while searching, with every group open', async () => {
  stateFixture(async () => waitingItems());
  const { container } = await render();
  // Titles and purposes match: A, D (by its purpose too), X and Y.
  await search(container, 'an');
  expect(groups(container).map(({ name, rows, details }) => [name, rows, details.open])).toEqual([
    ['Needs attention', ['A'], true],
    ['No run yet', ['D'], true],
    ['Cancelled', ['X'], true],
    ['Empty conversation', ['Y'], true],
  ]);
  // Without a query the groups are as they started.
  await search(container, '');
  expect(groups(container)).toHaveLength(6);
  expect(groups(container).find((group) => group.name === 'Cancelled')?.details.open).toBe(false);
  await search(container, 'nothing like this');
  expect(groups(container)).toEqual([]);
  expect(container.textContent).toContain(messages.Sessions.noMatches);
});

it('groups by run state alone when the first inbox read fails, says so once and retries', async () => {
  let fail = true;
  const read = stateFixture(async () => {
    if (fail) throw new Error('inbox unavailable');
    return waitingItems();
  });
  const { container } = await render();
  expect(read).toHaveBeenCalledTimes(1);
  expect(groups(container).map(({ name, rows }) => [name, rows])).toEqual([
    ['Needs attention', ['A']],
    ['In progress', ['C']],
    ['No run yet', ['D']],
    ['Ended', ['B', 'E']],
    ['Cancelled', ['X']],
    ['Empty conversation', ['Y']],
  ]);
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  // Its own words: not the Needs you line, which here would read as the project failing.
  const failure = messages.Sessions.reviewLoadFailed;
  expect(failure).toBe("Couldn't load what needs you.");
  expect(panel.textContent?.split(failure)).toHaveLength(2);
  // A failed read is not "nothing needs you".
  expect(container.textContent).not.toContain(messages.Inbox.empty);
  expect(container.textContent).not.toMatch(/nothing (to review|needs you)/i);
  const retry = [...panel.querySelectorAll('button')].filter(
    (button) => button.textContent === messages.Sessions.retry,
  );
  expect(retry).toHaveLength(1);
  fail = false;
  await act(async () => retry[0]?.click());
  await settle();
  expect(read).toHaveBeenCalledTimes(2);
  expect(panel.textContent).not.toContain(failure);
  expect(groups(container).find((group) => group.name === 'Needs attention')?.rows).toEqual([
    'A',
    'B',
  ]);
});

it('keeps the last items and says so when a later inbox read fails', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    let fail = false;
    const read = stateFixture(async () => {
      if (fail) throw new Error('inbox unavailable');
      return waitingItems();
    });
    const { container } = await render();
    const attention = () =>
      groups(container).find((group) => group.name === 'Needs attention')?.rows;
    expect(attention()).toEqual(['A', 'B']);
    fail = true;
    await act(async () => vi.advanceTimersByTime(5000));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
    expect(panel.textContent?.split(messages.Sessions.reviewLoadFailed)).toHaveLength(2);
    expect(attention()).toEqual(['A', 'B']);
  } finally {
    vi.useRealTimers();
  }
});

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A row's text: its title, then its facts joined by " · ", ending with when it last changed,
 * worded as the sidebar words it: the time alone, never "Saved …".
 */
function rowText(title: string, ...facts: string[]) {
  const saved = escaped(messages.Workspace.updated.replace('{time}', ''));
  const shown = facts.map((fact) => `${escaped(fact)} · `).join('');
  return new RegExp(`^${escaped(title)}${shown}(?!${saved})[^·]+$`);
}

it('says on each row only what its group does not', async () => {
  stateFixture(async () => [...waitingItems(), inboxItem('uncertain_write', 'F')]);
  const data = fixture.data as { sessions: WorkSession[]; runs: RunSummary[] };
  data.runs = [...data.runs, ran('G', 'failed')];
  data.sessions = [
    ...data.sessions.map((item) => (item.sessionId === 'E' ? { ...item, pinned: true } : item)),
    { ...session('F', 'Fix the upload'), updatedAt: at(8) },
    { ...session('G', 'Grade the essays'), updatedAt: at(0) },
    {
      ...session('S', 'Ship the brief'),
      updatedAt: at(9),
      triage: { settled: true, reason: 'proof_approved' },
    },
  ];
  const { container } = await render();
  const row = (id: string) =>
    container.querySelector<HTMLAnchorElement>(`[role="tabpanel"] [data-session-row="${id}"] > a`);
  const oneRun = '1 run';
  // Settled: the group says Settled; the row says only what settled it.
  expect(groups(container).find((group) => group.name === 'Settled')?.rows).toEqual(['S']);
  expect(row('S')?.textContent).toContain(messages.SessionTriage.reason.proof_approved);
  expect(row('S')?.textContent).not.toContain(messages.Sessions.listState.settled);
  // Needs attention: why it is there. A session without a run never says it is empty.
  expect(row('A')?.textContent).toMatch(
    rowText('Answer the question', messages.Presence.state.awaiting_user, oneRun),
  );
  expect(row('F')?.textContent).toMatch(
    rowText('Fix the upload', messages.Inbox.kind.uncertain_write),
  );
  // A failed run with writes to confirm: the writes, not the failure, are why.
  expect(row('B')?.textContent).toMatch(
    rowText('Build the report', messages.Inbox.kind.uncertain_write, oneRun),
  );
  // Completed: a run that failed says so; one that succeeded says nothing.
  expect(groups(container).find((group) => group.name === 'Ended')?.rows).toEqual(['E', 'G']);
  expect(row('G')?.textContent).toMatch(
    rowText('Grade the essays', messages.Presence.state.failed, oneRun),
  );
  expect(
    row('G')?.querySelector('[data-presence-label]')?.getAttribute('data-presence-label'),
  ).toBe('run:run_G');
  // Every other group: no state word.
  expect(row('C')?.textContent).toMatch(rowText('Crunch the numbers', oneRun));
  expect(row('D')?.textContent).toMatch(rowText('Draft the plan'));
  expect(row('E')?.textContent).toMatch(rowText('Edit the notes', oneRun));
  expect(row('X')?.textContent).toMatch(rowText('Cancelled export', oneRun));
  expect(row('Y')?.textContent).toMatch(rowText('Blank page'));
  // Pinned is the sidebar's pin icon with its name, not a word.
  const pin = row('E')?.querySelector('svg[role="img"]');
  expect(pin?.getAttribute('aria-label')).toBe(messages.Sessions.pinned);
  expect(row('C')?.querySelector('svg[role="img"]')).toBeNull();
  expect(container.querySelector('[role="tabpanel"]')?.textContent).not.toContain(
    messages.Sessions.pinned,
  );
});

it('says a conversation active again after settling once, with one reason and not the old settled one', async () => {
  stateFixture(async () => []);
  const data = fixture.data as { sessions: WorkSession[]; runs: RunSummary[] };
  data.runs = [...data.runs, ran('R', 'succeeded')];
  data.sessions = [
    ...data.sessions,
    {
      ...session('R', 'Resume the brief'),
      updatedAt: at(9),
      triage: {
        settled: false,
        reason: 'proof_approved',
        settledAt: at(2),
        resurfaced: { reason: 'approval', at: at(9) },
      },
    },
  ];
  const { container } = await render();
  const text =
    container.querySelector(`[role="tabpanel"] [data-session-row="R"] > a`)?.textContent ?? '';
  expect(text).toContain(
    messages.SessionTriage.resurfacedWithReason.replace(
      '{reason}',
      messages.SessionTriage.resurface.approval,
    ),
  );
  expect(text).not.toContain(messages.SessionTriage.reason.proof_approved);
});

it('keys every state name a Needs attention row writes by the run it names', async () => {
  // C runs, and a decision of its run waits: the reason is the decision's run.
  stateFixture(async () => [{ ...inboxItem('decision', 'C'), runId: 'run_C' }]);
  const { container } = await render();
  const labels = (id: string) =>
    [
      ...(container
        .querySelector(`[role="tabpanel"] [data-session-row="${id}"]`)
        ?.querySelectorAll('[data-presence-label]') ?? []),
    ].map((label) => [label.textContent, label.getAttribute('data-presence-label')]);
  expect(labels('C')).toEqual([[messages.Presence.state.awaiting_user, 'run:run_C']]);
  // A run that waits names itself.
  expect(labels('A')).toEqual([[messages.Presence.state.awaiting_user, 'run:run_A']]);
});

it('gives a row the time as the sidebar does, without "Saved"', async () => {
  fixture.data = {
    ...fixture.data,
    sessions: [{ ...session('session_1', 'Fix the build'), updatedAt: new Date().toISOString() }],
  };
  const workspaces = fixture.services.workspaces as Record<string, unknown>;
  fixture.services = { ...fixture.services, workspaces: { ...workspaces, inbox: async () => [] } };
  const { container } = await render();
  const row = container.querySelector('[role="tabpanel"] a[href^="/sessions/session_1"]');
  expect(row?.textContent).toBe(`Fix the build${messages.Sessions.justNow}`);
  expect(container.querySelector('[role="tabpanel"]')?.textContent).not.toContain(
    messages.Workspace.updated.replace(' {time}', ''),
  );
});

// What a row says of its recorded check, decision and applying
// (docs/specs/features/session-evidence.md).
const fact = messages.Sessions.fact;
const evidence = (
  sessionId: string,
  change: Partial<SessionEvidenceView> = {},
): SessionEvidenceView => ({
  sessionId,
  check: null,
  decision: null,
  integration: null,
  ...change,
});
const checked = (
  verdict: NonNullable<SessionEvidenceView['check']>['verdict'],
  writesSince = false,
) => ({ name: 'Unit tests', verdict, writesSince });
const approved = (writesSince = false) => ({ decision: 'approved' as const, writesSince });
function evidenceFixture(read: () => Promise<SessionEvidenceView[]>) {
  const spy = vi.fn(read);
  const workspaces = fixture.services.workspaces as Record<string, unknown>;
  fixture.services = { ...fixture.services, workspaces: { ...workspaces, sessionEvidence: spy } };
  return spy;
}
const rowOf = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLAnchorElement>(`[role="tabpanel"] [data-session-row="${id}"] > a`);
const panelOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
const retries = (container: HTMLElement) =>
  [...panelOf(container).querySelectorAll('button')].filter(
    (button) => button.textContent === messages.Sessions.retry,
  );

it('a conversation row opens it with neither panel nor compose, so it restores its own panel', async () => {
  stateFixture(async () => waitingItems());
  const { container } = await render();
  const link = rowOf(container, 'A');
  expect(link).not.toBeNull();
  expect(new URL(link?.href ?? '', 'http://x').search).toBe('');
});

it('says Checks passed first on a row whose latest check passed with nothing written since', async () => {
  stateFixture(async () => waitingItems());
  const read = evidenceFixture(async () => [
    evidence('E', { check: checked('pass') }),
    evidence('A', { check: checked('pass') }),
  ]);
  const { container } = await render();
  expect(read).toHaveBeenCalledWith('alpha');
  expect(rowOf(container, 'E')?.textContent).toMatch(
    rowText('Edit the notes', fact.checks_passed, '1 run'),
  );
  // Ahead of what the group puts on the row.
  expect(rowOf(container, 'A')?.textContent).toMatch(
    rowText(
      'Answer the question',
      fact.checks_passed,
      messages.Presence.state.awaiting_user,
      '1 run',
    ),
  );
});

it('says Changed after checks once Corral wrote after the check, and Checks passed nowhere', async () => {
  stateFixture(async () => waitingItems());
  evidenceFixture(async () => [evidence('E', { check: checked('pass', true) })]);
  const { container } = await render();
  expect(rowOf(container, 'E')?.textContent).toMatch(
    rowText('Edit the notes', fact.changed_after_checks, '1 run'),
  );
  expect(container.textContent).not.toContain(fact.checks_passed);
});

it('shows no check fact for a check that was cancelled, failed or could not decide', async () => {
  stateFixture(async () => waitingItems());
  evidenceFixture(async () => [
    // A cancelled or still running check has not completed: the server sends none.
    evidence('E', { check: null }),
    evidence('X', { check: checked('inconclusive') }),
    evidence('C', { check: checked('not_evaluated') }),
    evidence('B', { check: checked('fail') }),
  ]);
  const { container } = await render();
  expect(rowOf(container, 'E')?.textContent).toMatch(rowText('Edit the notes', '1 run'));
  expect(rowOf(container, 'X')?.textContent).toMatch(rowText('Cancelled export', '1 run'));
  expect(rowOf(container, 'C')?.textContent).toMatch(rowText('Crunch the numbers', '1 run'));
  // A failed check is its run's result to say.
  expect(rowOf(container, 'B')?.textContent).toMatch(
    rowText('Build the report', messages.Inbox.kind.uncertain_write, '1 run'),
  );
  expect(container.textContent).not.toContain(fact.checks_passed);
  expect(container.textContent).not.toContain(fact.changed_after_checks);
});

it('says Approved · Applied in that order, after the check', async () => {
  stateFixture(async () => waitingItems());
  evidenceFixture(async () => [
    evidence('C', { integration: 'applied', decision: approved() }),
    evidence('E', { integration: 'applied', decision: approved(), check: checked('pass') }),
    evidence('D', { decision: { decision: 'changes_requested', writesSince: false } }),
    // Applying that did not finish cleanly is its run's result to say; it never reads as applied.
    evidence('X', { integration: 'partial', decision: approved() }),
  ]);
  const { container } = await render();
  expect(rowOf(container, 'C')?.textContent).toMatch(
    rowText('Crunch the numbers', fact.approved, fact.applied, '1 run'),
  );
  expect(rowOf(container, 'E')?.textContent).toMatch(
    rowText('Edit the notes', fact.checks_passed, fact.approved, fact.applied, '1 run'),
  );
  expect(rowOf(container, 'D')?.textContent).toMatch(
    rowText('Draft the plan', fact.changes_requested),
  );
  expect(rowOf(container, 'X')?.textContent).toMatch(
    rowText('Cancelled export', fact.approved, '1 run'),
  );
});

it('drops Approved once Corral wrote after it', async () => {
  stateFixture(async () => waitingItems());
  evidenceFixture(async () => [evidence('E', { decision: approved(true) })]);
  const { container } = await render();
  expect(rowOf(container, 'E')?.textContent).toMatch(rowText('Edit the notes', '1 run'));
  expect(container.textContent).not.toContain(fact.approved);
});

it('never moves a session to another group for its facts', async () => {
  stateFixture(async () => waitingItems());
  evidenceFixture(async () =>
    ['A', 'B', 'C', 'D', 'E', 'X', 'Y'].map((id) =>
      evidence(id, { check: checked('pass'), decision: approved(), integration: 'applied' }),
    ),
  );
  const { container } = await render();
  expect(rowOf(container, 'Y')?.textContent).toContain(fact.applied);
  expect(groups(container).map(({ name, rows }) => [name, rows])).toEqual([
    ['Needs attention', ['A', 'B']],
    ['In progress', ['C']],
    ['No run yet', ['D']],
    ['Ended', ['E']],
    ['Cancelled', ['X']],
    ['Empty conversation', ['Y']],
  ]);
});

it('drops every fact and says so in one line with a retry when a later evidence read fails', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    let fail = false;
    const inbox = stateFixture(async () => waitingItems());
    const read = evidenceFixture(async () => {
      if (fail) throw new Error('evidence unavailable');
      return [evidence('E', { check: checked('pass') })];
    });
    const { container } = await render();
    expect(rowOf(container, 'E')?.textContent).toContain(fact.checks_passed);
    fail = true;
    // Read on the inbox's schedule.
    await act(async () => vi.advanceTimersByTime(5000));
    await settle();
    expect(inbox).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
    // The last values are gone: no row says what can no longer be read.
    expect(container.textContent).not.toContain(fact.checks_passed);
    const panel = panelOf(container);
    expect(panel.textContent?.split(messages.Sessions.evidenceLoadFailed)).toHaveLength(2);
    expect(panel.textContent).not.toContain(messages.Sessions.reviewLoadFailed);
    // A failed read is not "no record".
    expect(container.textContent).not.toContain(messages.Sessions.notChecked);
    expect(container.textContent).not.toMatch(/no (record|check|decision)/i);
    // The inbox still groups the sessions.
    expect(groups(container).find((group) => group.name === 'Needs attention')?.rows).toEqual([
      'A',
      'B',
    ]);
    expect(retries(container)).toHaveLength(1);
    fail = false;
    await act(async () => retries(container)[0]?.click());
    await settle();
    expect(panel.textContent).not.toContain(messages.Sessions.evidenceLoadFailed);
    expect(rowOf(container, 'E')?.textContent).toContain(fact.checks_passed);
  } finally {
    vi.useRealTimers();
  }
});

it('says one line with one retry when both reads fail, and the retry reads both', async () => {
  const inbox = stateFixture(async () => {
    throw new Error('inbox unavailable');
  });
  const read = evidenceFixture(async () => {
    throw new Error('evidence unavailable');
  });
  const { container } = await render();
  const panel = panelOf(container);
  const line = messages.Sessions.reviewAndEvidenceLoadFailed;
  expect(panel.textContent?.split(line)).toHaveLength(2);
  expect(panel.textContent).not.toContain(messages.Sessions.reviewLoadFailed);
  expect(panel.textContent).not.toContain(messages.Sessions.evidenceLoadFailed);
  expect(retries(container)).toHaveLength(1);
  await act(async () => retries(container)[0]?.click());
  await settle();
  expect(inbox).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(panel.textContent?.split(line)).toHaveLength(2);
});

it('never lets an older evidence answer replace a newer one', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    stateFixture(async () => waitingItems());
    const answers: { resolve(list: SessionEvidenceView[]): void; reject(error: Error): void }[] =
      [];
    evidenceFixture(() => new Promise((resolve, reject) => answers.push({ resolve, reject })));
    const { container } = await render();
    await act(async () => vi.advanceTimersByTime(5000));
    await act(async () => vi.advanceTimersByTime(5000));
    await settle();
    expect(answers).toHaveLength(3);
    // The newest read answers first; the older ones arrive late, one with values, one failed.
    await act(async () => answers[2]?.resolve([evidence('E', { check: checked('pass', true) })]));
    await settle();
    await act(async () => answers[0]?.resolve([evidence('E', { check: checked('pass') })]));
    await act(async () => answers[1]?.reject(new Error('late failure')));
    await settle();
    expect(rowOf(container, 'E')?.textContent).toContain(fact.changed_after_checks);
    expect(container.textContent).not.toContain(fact.checks_passed);
    expect(container.textContent).not.toContain(messages.Sessions.evidenceLoadFailed);
  } finally {
    vi.useRealTimers();
  }
});

it('reads no evidence without a server workspace, as in the browser demo', async () => {
  stateFixture(async () => waitingItems());
  const read = evidenceFixture(async () => [evidence('E', { check: checked('pass') })]);
  fixture.services = { ...fixture.services, mode: 'browser' };
  const { container } = await render();
  expect(read).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain(fact.checks_passed);
  expect(container.textContent).not.toContain(messages.Sessions.evidenceLoadFailed);
});

it('reads neither list and shows no facts or failure without any workspace client', async () => {
  stateFixture(async () => waitingItems());
  fixture.services = { ...fixture.services, workspaces: null };
  const { container } = await render();
  expect(rowOf(container, 'E')?.textContent).toMatch(rowText('Edit the notes', '1 run'));
  expect(retries(container)).toHaveLength(0);
});

it('never calls a fact or the criteria verified, confirmed or met, in either language', () => {
  for (const catalog of [messages, ko]) {
    const { fact, evidenceLoadFailed, reviewAndEvidenceLoadFailed, criteria } = catalog.Sessions;
    const words = JSON.stringify({
      fact,
      evidenceLoadFailed,
      reviewAndEvidenceLoadFailed,
      criteria,
    });
    expect(words).not.toMatch(/verified|confirmed|criteria met|검증됨|완료 확인|기준 충족/i);
  }
});
