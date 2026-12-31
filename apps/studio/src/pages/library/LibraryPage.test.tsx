// @vitest-environment jsdom
import type { HarnessEntryView, PackageView, ProjectToolConfigRevision } from '@corral/contracts';
import { type CorralRepository, createKeyValueCorralRepository } from '@corral/core';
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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { setCurrentProject } from '../../projects.ts';
import {
  LIBRARY_VIEWS,
  type LibraryView,
  libraryLink,
  SettingsNavigationContext,
  validateLibrarySearch,
} from '../../workbench/navigation.ts';
import { LibraryScreen } from './LibraryPage.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function memoryRepository(): CorralRepository {
  const values = new Map<string, string>();
  let project = 0;
  let session = 0;
  return createKeyValueCorralRepository(
    {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    {
      clock: { nowIso: () => '2026-11-10T00:00:00.000Z', monotonicMs: () => 0 },
      newProjectId: () => `project_${++project}`,
      newSessionId: () => `session_${++session}`,
    },
  );
}

function SettingsBridge({ children }: { children: ReactNode }) {
  const location = useRouterState({ select: (state) => state.location });
  return (
    <SettingsNavigationContext.Provider
      value={{
        projects: [],
        returnTo: location.href,
        search: {},
        link: (view, project, item) =>
          libraryLink(view as LibraryView, project ? { project } : {}, item),
      }}
    >
      {children}
    </SettingsNavigationContext.Provider>
  );
}

async function render(url: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRootRoute({
    component: () => (
      <SettingsBridge>
        <Outlet />
      </SettingsBridge>
    ),
  });
  const stub = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => <p data-testid="elsewhere">{path}</p>,
    });
  const views = LIBRARY_VIEWS.map((view: LibraryView) =>
    createRoute({
      getParentRoute: () => root,
      path: `/library/${view}`,
      component: LibraryScreen,
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren([
      ...views,
      stub('/sessions/$sessionId'),
      stub('/projects/$projectId'),
    ]),
    history: createMemoryHistory({ initialEntries: [url] }),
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

async function settle() {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

const pending = () => new Promise<never>(() => {});
const byText = (container: HTMLElement, selector: string, text: string | RegExp) =>
  [...container.querySelectorAll<HTMLElement>(selector)].find((element) =>
    typeof text === 'string'
      ? element.textContent?.trim() === text
      : text.test(element.textContent ?? ''),
  );

const resource = {
  license: null,
  packagePath: null,
  extensions: [] as string[],
  skills: [] as { name: string; description: string; entry: string }[],
  createdAt: '2026-11-10T00:00:00.000Z',
  trustedAt: '2026-11-10T00:00:00.000Z',
};
const hash = (n: number) => `sha256:${String(n).repeat(64)}`;

function entry(
  kind: 'skill' | 'extension',
  name: string,
  sourceLabel: string,
  n: number,
): HarnessEntryView {
  return {
    resourceHash: hash(n),
    entry: kind === 'skill' ? 'skills/SKILL.md' : 'extensions/hook.ts',
    kind,
    name,
    description: '',
    managementRevision: 1,
    archivedAt: null,
    successor: null,
    profiles: [],
    resource: {
      ...resource,
      hash: hash(n),
      name: 'corral-managed-resource',
      version: '1.0.0',
      sourceKind: 'local',
      sourceLabel,
      fileCount: 2,
    },
  };
}

function packageView(
  name: string,
  n: number,
  change: Partial<PackageView['resource']> = {},
): PackageView {
  return {
    managementRevision: 1,
    status: 'enabled',
    updatedAt: null,
    manifest: null,
    profiles: [],
    resource: {
      ...resource,
      hash: hash(n),
      name,
      version: '1.2.3',
      sourceKind: 'npm',
      sourceLabel: `npm:${name}@1.2.3`,
      files: [],
      ...change,
    },
  };
}

const mcp: ProjectToolConfigRevision = {
  projectId: 'alpha',
  revision: 3,
  hash: hash(9),
  checks: [],
  lspServers: [],
  mcpServers: [
    {
      id: 'mcp_local',
      name: 'Local tools',
      transport: 'stdio',
      argv: ['/usr/local/bin/tool-server', '--token=abc123'],
    },
    {
      id: 'mcp_remote',
      name: 'Remote search',
      transport: 'http',
      url: 'https://search.example/mcp?token=abc123',
      enabled: false,
    },
  ],
} as unknown as ProjectToolConfigRevision;

const profile = {
  profileId: 'writer',
  revision: 1,
  name: 'Writer',
  policy: 'strict',
  resources: [],
  allowedTools: ['read'],
  startupCommands: [],
  managementRevision: 0,
  archivedAt: null,
  usages: [],
};

function harnesses(overrides: Record<string, unknown> = {}) {
  return {
    entries: vi.fn(async () => [
      entry('skill', 'Code review', 'Created in Corral', 1),
      entry('extension', 'Notify on finish', 'Created in Corral', 2),
      entry('extension', 'lint-hook.ts', '/home/me/private/lint-pack', 3),
    ]),
    packages: vi.fn(async () => [
      packageView('lint-pack', 3, {
        sourceLabel: '/home/me/private/lint-pack',
        sourceKind: 'local',
      }),
      packageView('writing-skill', 4, {
        skills: [{ name: 'writing', description: '', entry: 'SKILL.md' }],
      }),
    ]),
    projectTools: vi.fn(async () => mcp),
    mcpHistory: vi.fn(async () => []),
    mcpUsages: vi.fn(async () => []),
    mcpAddReceipts: vi.fn(async () => ({ receipts: [] })),
    resources: vi.fn(async () => []),
    resource: vi.fn(pending),
    readEntry: vi.fn(pending),
    skillEvaluations: vi.fn(pending),
    skillAdoptions: vi.fn(pending),
    skillPreview: vi.fn(pending),
    profileManagement: vi.fn(async () => [profile]),
    default: vi.fn(async (scope: string, scopeId = 'default') => ({
      scope,
      scopeId,
      revision: 0,
      binding: null,
    })),
    ...overrides,
  };
}

let repository: CorralRepository;
beforeEach(async () => {
  repository = memoryRepository();
  await repository.createProject({ name: 'Alpha' });
  await repository.createProject({ name: 'Beta' });
  fixture.services = {
    mode: 'server',
    persistent: true,
    repository,
    transport: {},
    harnesses: harnesses(),
    workspaces: null,
  };
});

it('keeps a project filter and an in-app return address', () => {
  expect(
    validateLibrarySearch({ project: 'project_a', returnTo: '/sessions/session_a#draft' }),
  ).toEqual({ project: 'project_a', returnTo: '/sessions/session_a#draft' });
  for (const search of [
    { project: '' },
    { project: 'x'.repeat(257) },
    { project: ['project_a'] },
    { returnTo: 'https://example.org' },
    { returnTo: '//example.org' },
    { returnTo: '/settings/skills' },
  ])
    expect(validateLibrarySearch(search)).toEqual({});
});

it.each(LIBRARY_VIEWS)('frames the %s view with the library title and its tab', async (view) => {
  const { container } = await render(`/library/${view}?project=project_1`);
  expect(container.querySelector('h1')?.textContent).toBe('Library');
  expect(container.querySelector('[data-library-view]')?.getAttribute('data-library-view')).toBe(
    view,
  );
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
  const name = (tab: HTMLElement) => tab.querySelector('span > span:last-child')?.textContent;
  expect(tabs.map(name)).toEqual(LIBRARY_VIEWS.map((each) => messages.Library.view[each]));
  expect(
    name(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') as HTMLElement),
  ).toBe(messages.Library.view[view]);
  if (view === 'skills') {
    expect(container.textContent).toContain('Code review');
    expect(byText(container, 'button', 'Create skill')).toBeTruthy();
    expect(byText(container, 'button', 'Import')).toBeTruthy();
  }
});

it('keeps the view tabs scrolling inside themselves under a short fade, tighter where their place is narrow', async () => {
  const { container } = await render('/library/skills?project=project_1');
  const list = container.querySelector('[role="tablist"]');
  for (const name of tabStripList.split(' ')) expect(list?.classList.contains(name)).toBe(true);
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
  expect(tabs.every((tab) => tab.classList.contains(tabStripItem))).toBe(true);
  expect(list?.closest('.\\@container')).toBeTruthy();
});

it('uses the last opened project without a filter and offers a project filter', async () => {
  setCurrentProject('project_2');
  const { container } = await render('/library/skills');
  expect(
    container.querySelector('[role="combobox"][aria-label="Project"], [aria-label="Project"]'),
  ).toBeTruthy();
});

it('opens a Harness from the skill that uses it, chosen, with nothing of it in the address', async () => {
  const used = {
    ...entry('skill', 'Code review', 'Created in Corral', 1),
    profiles: [{ profileId: 'writer', revision: 1, name: 'Writer' }],
  };
  fixture.services = {
    ...fixture.services,
    harnesses: harnesses({ entries: vi.fn(async () => [used]) }),
  };
  const { container, router } = await render('/library/skills?project=project_1');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-library-item]')?.click());
  await settle();
  await act(async () => byText(container, 'aside a', 'Writer')?.click());
  await settle();
  expect(router.state.location.href).toBe('/library/harness?project=project_1');
  expect(container.querySelector('aside')?.getAttribute('aria-label')).toBe('Writer');
});

it('keeps an unsaved harness when settings search points at a row of the same view', async () => {
  const { container, router } = await render('/library/harness?project=project_1');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-library-item]')?.click());
  await settle();
  const name = [...container.querySelectorAll<HTMLInputElement>('aside input')].find(
    (input) => input.value === 'Writer',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(name, 'Mine');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    void router.navigate(libraryLink('harness', { project: 'project_1' }, 'row:harness-list'));
  });
  await settle();
  expect(name.isConnected).toBe(true);
  expect(name.value).toBe('Mine');
});

it('closes the open detail with Escape from the row that opened it', async () => {
  const { container } = await render('/library/skills?project=project_1');
  const row = container.querySelector<HTMLButtonElement>('[data-library-item]')!;
  row.focus();
  await act(async () => row.click());
  await settle();
  expect(container.querySelector('aside')).not.toBeNull();
  await act(async () => {
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  expect(container.querySelector('aside')).toBeNull();
});

it.each([
  ['mcp', 'Remote search'],
  ['hooks', 'Notify on finish'],
  ['harness', 'Writer'],
] as const)('lists what the %s view holds, without local paths or tokens', async (view, name) => {
  const { container } = await render(`/library/${view}?project=project_1`);
  expect(container.textContent).toContain(name);
  expect(container.textContent).not.toMatch(/\/home\/|\/usr\/|token|abc123/);
});

it.each(['mcp', 'hooks', 'harness'] as const)(
  'says once that the %s view needs the local server in the browser demo',
  async (view) => {
    fixture.services = { ...fixture.services, mode: 'browser', harnesses: null };
    const { container } = await render(`/library/${view}`);
    expect(container.textContent?.split(messages.Library.localOnly)).toHaveLength(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  },
);

it('preserves project and return path when changing library views', async () => {
  const { container, router } = await render(
    '/library/mcp?project=project_1&returnTo=%2Fsessions%2Fs',
  );
  const tab = container.querySelector<HTMLElement>('[role="tab"][data-view="skills"]');
  await act(async () => tab?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/library/skills');
  expect(router.state.location.search).toEqual({ project: 'project_1', returnTo: '/sessions/s' });
});

it('keeps the pressed tab and its focus while the view changes', async () => {
  const { container, router } = await render('/library/skills');
  const tab = container.querySelector<HTMLElement>('[role="tab"][data-view="bots"]');
  if (!tab) throw new Error('Missing the bots tab');
  await act(async () => {
    tab.focus();
    tab.click();
  });
  await settle();
  expect(router.state.location.pathname).toBe('/library/bots');
  expect(tab.isConnected).toBe(true);
  expect(document.activeElement).toBe(tab);
});
