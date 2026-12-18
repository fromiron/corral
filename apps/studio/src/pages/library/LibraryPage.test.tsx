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
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { setCurrentProject } from '../../projects.ts';
import {
  SettingsNavigationContext,
  settingsItemOf,
  settingsOpenState,
} from '../../workbench/navigation.ts';
import { readComposerDraft } from '../../workbench/sessionDraft.ts';
import {
  LIBRARY_VIEWS,
  LibraryPage,
  type LibraryView,
  validateLibrarySearch,
} from './LibraryPage.tsx';
import { ResourceTable } from './LibraryResources.tsx';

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

/** Root layout's overlay link: the same work address with the settings dialog search added. */
function SettingsBridge({ children }: { children: ReactNode }) {
  const location = useRouterState({ select: (state) => state.location });
  return (
    <SettingsNavigationContext.Provider
      value={{
        projects: [],
        returnTo: location.href,
        search: {},
        link: (section, projectId, item) => ({
          to: location.pathname,
          search: { ...location.search, settings: section, settingsProject: projectId },
          resetScroll: false,
          state: (previous) =>
            settingsOpenState(previous, { overlay: false, owner: 'library', oneShot: false, item }),
        }),
      }}
    >
      {children}
    </SettingsNavigationContext.Provider>
  );
}

async function render(url: string, children?: ReactNode, locale: 'en' | 'ko' = 'en') {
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
      component: () => children ?? <LibraryPage view={view} />,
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
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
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

const byText = (container: HTMLElement, selector: string, text: string | RegExp) =>
  [...container.querySelectorAll<HTMLElement>(selector)].find((element) =>
    typeof text === 'string'
      ? element.textContent?.trim() === text
      : text.test(element.textContent ?? ''),
  );

const groupOf = (container: HTMLElement, group: string) =>
  container.querySelector<HTMLElement>(`[data-resource-group="${group}"]`);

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
  expect(tabs.map(name)).toEqual(['Playbooks', 'Skills', 'Resources']);
  expect(
    name(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') as HTMLElement),
  ).toBe(view[0]?.toUpperCase() + view.slice(1));
  if (view === 'skills') {
    expect(container.querySelector('table')?.textContent).toContain('Code review');
    expect(byText(container, 'button', 'Create skill')).toBeTruthy();
    expect(byText(container, 'button', 'Import')).toBeTruthy();
  }
});

it('keeps the view tabs scrolling inside themselves under a short fade, tighter where their place is narrow', async () => {
  const { container } = await render('/library/playbooks?project=project_1');
  const list = container.querySelector('[role="tablist"]');
  for (const name of tabStripList.split(' ')) expect(list?.classList.contains(name)).toBe(true);
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
  expect(tabs.every((tab) => tab.classList.contains(tabStripItem))).toBe(true);
  expect(list?.closest('.\\@container')).toBeTruthy();
});

it('uses the last opened project without a filter and offers a project filter', async () => {
  setCurrentProject('project_2');
  const { container } = await render('/library/playbooks');
  expect(
    container.querySelector('[role="combobox"][aria-label="Project"], [aria-label="Project"]'),
  ).toBeTruthy();
});

it('adds the settings dialog to the current library address from Manage', async () => {
  const { container, router } = await render(
    '/library/resources?project=project_1&returnTo=%2Fsessions%2Fsession_a',
  );
  const manage = container.querySelector<HTMLAnchorElement>('a[aria-label="Manage Local tools"]');
  expect(manage).toBeTruthy();
  await act(async () => manage?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/library/resources');
  expect(router.state.location.search).toMatchObject({
    project: 'project_1',
    returnTo: '/sessions/session_a',
    settings: 'mcp',
    settingsProject: 'project_1',
  });
  expect(container.textContent).not.toContain('Code review');
  const skill = container.querySelector<HTMLAnchorElement>('a[href^="/library/skills"]');
  expect(skill?.search).toContain('project=project_1');
  expect(new URLSearchParams(skill?.search).get('returnTo')).toBe('/sessions/session_a');
  const hook = container.querySelector<HTMLAnchorElement>(
    'a[aria-label="Manage Notify on finish"]',
  );
  expect(new URL(hook?.href ?? '', 'http://x').searchParams.get('settings')).toBe('hooks');
});

// features/library.md: Manage opens the dialog with that resource chosen. The row's key rides in
// history state; the address carries only the section and project.
it('carries the managed row’s key to the dialog, outside the address', async () => {
  const { container, router } = await render('/library/resources?project=project_1');
  const open = async (label: string) => {
    const link = container.querySelector<HTMLAnchorElement>(`a[aria-label="Manage ${label}"]`);
    expect(link).toBeTruthy();
    await act(async () => link?.click());
    await settle();
    const { location } = router.state;
    const carried = settingsItemOf(location.state);
    expect(location.href).not.toContain(encodeURIComponent(String(carried)));
    expect(Object.values(location.search)).not.toContain(carried);
    await act(async () => router.history.back());
    await settle();
    expect(router.state.location.search).not.toHaveProperty('settings');
    expect(settingsItemOf(router.state.location.state)).toBeUndefined();
    return { section: (location.search as { settings?: string }).settings, carried };
  };
  expect(await open('Notify on finish')).toEqual({
    section: 'hooks',
    carried: `${hash(2)}:extensions/hook.ts`,
  });
  expect(await open('Local tools')).toEqual({ section: 'mcp', carried: 'mcp_local' });
  expect(await open('lint-pack')).toEqual({ section: 'hooks', carried: hash(3) });
});

it('shows a failed group with its failure and a retry while the other groups stay', async () => {
  const packages = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([packageView('lint-pack', 3)]);
  fixture.services = { ...fixture.services, harnesses: harnesses({ packages }) };
  const { container } = await render('/library/resources?project=project_1');
  const group = groupOf(container, 'packages') as HTMLElement;
  expect(group.textContent).toContain('Could not load Packages.');
  expect(group.textContent).not.toContain('None');
  expect(group.querySelector('[role="alert"]')).toBeTruthy();
  expect(groupOf(container, 'hooks')?.textContent).toContain('Notify on finish');
  expect(groupOf(container, 'mcp')?.textContent).toContain('Local tools');
  const retry = byText(group, 'button', 'Try again');
  await act(async () => retry?.click());
  await settle();
  expect(packages).toHaveBeenCalledTimes(2);
  expect(groupOf(container, 'packages')?.textContent).toContain('lint-pack');
  expect(groupOf(container, 'packages')?.textContent).not.toContain('Could not load');
});

it('shows a refused package with its limit reason and the next step', async () => {
  const { container } = await render(
    '/library/resources',
    <ResourceTable
      group="packages"
      projectId="project_1"
      rows={[
        {
          key: 'refused',
          name: 'huge-pack',
          scope: 'personal',
          state: 'refused',
          issue: 'package_limit',
        },
      ]}
    />,
  );
  expect(container.textContent).toContain('Not installed');
  expect(container.textContent).toContain(
    'Install refused: the package is over the size or file-count limit.',
  );
  expect(container.textContent).toContain(
    'Leave out files it does not need or split the package, then review it again.',
  );
});

it('says when a package with a root SKILL.md was read as one Skill', async () => {
  const { container } = await render('/library/resources?project=project_1');
  const packages = groupOf(container, 'packages') as HTMLElement;
  const row = [...packages.querySelectorAll('tr')].find((tr) =>
    tr.textContent?.includes('writing-skill'),
  );
  expect(row?.textContent).toContain('read as one Skill');
  expect(row?.textContent).toContain('move SKILL.md into a skills folder');
});

it('shows the browser demo one empty state that says resources need the local server', async () => {
  fixture.services = { ...fixture.services, mode: 'browser', harnesses: null };
  const { container } = await render('/library/resources');
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.querySelectorAll('.border-dashed')).toHaveLength(1);
  expect(panel.textContent?.match(/Available with the local server/g)).toHaveLength(1);
  expect(panel.querySelector('a[href^="/library/skills"]')).toBeTruthy();
  for (const group of ['skills', 'hooks', 'extensions', 'packages', 'mcp'])
    expect(groupOf(container, group)).toBeNull();
  expect(panel.textContent).not.toContain('None');
  expect(panel.querySelector('[role="alert"]')).toBeNull();
});

it('shows one empty state with a way to add each kind when nothing is installed', async () => {
  fixture.services = {
    ...fixture.services,
    harnesses: harnesses({
      entries: vi.fn(async () => []),
      packages: vi.fn(async () => []),
      projectTools: vi.fn(async () => ({ ...mcp, mcpServers: [] })),
    }),
  };
  const { container } = await render('/library/resources?project=project_1');
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.querySelectorAll('.border-dashed')).toHaveLength(1);
  expect(panel.textContent).not.toContain('None');
  for (const group of ['skills', 'hooks', 'extensions', 'packages', 'mcp'])
    expect(groupOf(container, group)).toBeNull();
  const sections = [...panel.querySelectorAll<HTMLAnchorElement>('a[aria-label^="Manage "]')].map(
    (link) => new URL(link.href, 'http://x').searchParams.get('settings'),
  );
  expect(new Set(sections)).toEqual(new Set(['hooks', 'mcp']));
  expect(panel.querySelector('a[href^="/library/skills"]')).toBeTruthy();
});

it('lists only the groups that have items or failed, and keeps the others one click away', async () => {
  const packages = vi.fn().mockRejectedValue(new Error('offline'));
  fixture.services = {
    ...fixture.services,
    harnesses: harnesses({
      entries: vi.fn(async () => [entry('skill', 'Code review', 'Created in Corral', 1)]),
      packages,
      projectTools: vi.fn(async () => ({ ...mcp, mcpServers: [] })),
    }),
  };
  const { container, router } = await render('/library/resources?project=project_1');
  expect(groupOf(container, 'skills')).toBeNull();
  expect(container.textContent).not.toContain('Code review');
  expect(container.querySelector('a[href^="/library/skills"]')).toBeTruthy();
  expect(groupOf(container, 'packages')?.textContent).toContain('Could not load Packages.');
  for (const group of ['hooks', 'extensions', 'mcp']) expect(groupOf(container, group)).toBeNull();
  expect(container.textContent).not.toContain('None');
  const mcpManage = container.querySelector<HTMLAnchorElement>(
    'a[aria-label="Manage MCP servers"]',
  );
  expect(new URL(mcpManage?.href ?? '', 'http://x').searchParams.get('settings')).toBe('mcp');
  const hooksManage = container.querySelector<HTMLAnchorElement>('a[aria-label="Manage Hooks"]');
  expect(new URL(hooksManage?.href ?? '', 'http://x').searchParams.get('settings')).toBe('hooks');
  // An empty group's Add opens the section with nothing to choose.
  await act(async () => hooksManage?.click());
  await settle();
  expect(router.state.location.search).toMatchObject({ settings: 'hooks' });
  expect(settingsItemOf(router.state.location.state)).toBeUndefined();
});

it('prevents creating a playbook conversation in an archived project', async () => {
  const view = 'playbooks';
  const project = (await repository.listProjects()).find((item) => item.projectId === 'project_1');
  if (!project) throw new Error('Missing fixture project');
  await repository.updateProject(project.projectId, {
    expectedRevision: project.revision,
    archived: true,
  });
  const { container } = await render(`/library/${view}?project=project_1`);
  expect(container.textContent).toContain(messages.Playbooks.archived);
  expect(
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => button.textContent === messages.Playbooks.use && button.disabled,
    ),
  ).toHaveLength(3);
});

it('never shows local paths or tokens in resource rows', async () => {
  const { container } = await render('/library/resources?project=project_1');
  const text = container.textContent ?? '';
  expect(text).toContain('lint-pack');
  expect(text).toContain('Remote search');
  expect(text).not.toMatch(/\/home\/|\/usr\/|token|abc123|npm:/);
});

it('preserves project and return path when changing library views', async () => {
  const { container, router } = await render(
    '/library/resources?project=project_1&returnTo=%2Fsessions%2Fs',
  );
  const tab = container.querySelector<HTMLElement>('[role="tab"][data-view="playbooks"]');
  await act(async () => tab?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/library/playbooks');
  expect(router.state.location.search).toEqual({ project: 'project_1', returnTo: '/sessions/s' });
});
it.each(['en', 'ko'] as const)(
  'starts a fresh %s draft with only the chosen playbook',
  async (locale) => {
    const text = locale === 'en' ? messages : ko;
    const { container, router } = await render(
      '/library/playbooks?project=project_2',
      undefined,
      locale,
    );
    const names = [...container.querySelectorAll('li h3')];
    expect(names.map((h) => h.textContent)).toEqual(Object.values(text.Playbooks.names));
    const use = names[0]?.closest('li')?.querySelector<HTMLButtonElement>('button');
    expect(use?.getAttribute('aria-label')).toContain(text.Playbooks.names['fix-bug']);
    await act(async () => use?.click());
    await settle();
    const [created] = await repository.listSessions('project_2');
    expect(created?.playbook ?? null).toBeNull();
    expect(router.state.location.pathname).toBe('/sessions/' + created?.sessionId);
    expect(readComposerDraft(created!.sessionId).playbook).toMatchObject({
      kind: 'saved',
      ref: { scope: 'builtin', id: 'fix-bug', hash: expect.any(String) },
    });
    expect(await repository.listSessions('project_1')).toHaveLength(0);
  },
);
