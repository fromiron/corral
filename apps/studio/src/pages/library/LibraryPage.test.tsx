// @vitest-environment jsdom
import type { HarnessEntryView, PackageView, ProjectToolConfigRevision } from '@corral/contracts';
import { type CorralRepository, createKeyValueCorralRepository } from '@corral/core';
import { emptyDraft, exportDefinition } from '@corral/react';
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
  let id = 0;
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
      newCorralId: () => `corral_${++id}`,
      newProjectId: () => `project_${++project}`,
      newSessionId: () => `session_${++session}`,
    },
  );
}

async function team(repository: CorralRepository, name: string, projectId: string) {
  const draft = emptyDraft('untitled', name);
  const result = await repository.save({
    definition: draft.definition,
    expectedDefinitionRevision: null,
    projectId,
  });
  if (!result.ok) throw new Error(result.message);
  return result.record.corralId;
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
      stub('/corrals/new/edit'),
      stub('/corrals/$corralId/edit'),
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
    agents: {
      list: vi.fn(async () => [
        {
          agentId: 'archived',
          role: { name: 'Retired editor', prompt: 'Revise the copy.' },
          updatedAt: '2026-11-10T00:00:00.000Z',
          archivedAt: '2026-11-11T00:00:00.000Z',
        },
      ]),
    },
    harnesses: harnesses(),
    workspaces: null,
  };
});

it('keeps a project filter, a draft request and an in-app return address', () => {
  expect(
    validateLibrarySearch({ project: 'project_a', returnTo: '/sessions/session_a#draft' }),
  ).toEqual({ project: 'project_a', returnTo: '/sessions/session_a#draft' });
  expect(validateLibrarySearch({ project: 'project_a', draft: '1' })).toEqual({
    project: 'project_a',
    draft: true,
  });
  expect(validateLibrarySearch({ agent: 'agent_42' })).toEqual({ agent: 'agent_42' });
  for (const search of [
    { project: '' },
    { project: 'x'.repeat(257) },
    { project: ['project_a'] },
    { agent: 42 },
    { agent: '../other-project' },
    { returnTo: 'https://example.org' },
    { returnTo: '//example.org' },
    { returnTo: '/settings/skills' },
    { draft: 'yes' },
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
  expect(tabs.map(name)).toEqual(['Corrals', 'Agents', 'Skills', 'Templates', 'Resources']);
  expect(
    name(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') as HTMLElement),
  ).toBe(view === 'teams' ? 'Corrals' : view[0]?.toUpperCase() + view.slice(1));
  if (view === 'skills') {
    expect(container.querySelector('table')?.textContent).toContain('Code review');
    expect(byText(container, 'button', 'Create skill')).toBeTruthy();
    expect(byText(container, 'button', 'Import')).toBeTruthy();
  }
});

it('keeps the view tabs scrolling inside themselves under a short fade, tighter where their place is narrow', async () => {
  const { container } = await render('/library/templates?project=project_1');
  const list = container.querySelector('[role="tablist"]');
  for (const name of tabStripList.split(' ')) expect(list?.classList.contains(name)).toBe(true);
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
  expect(tabs.every((tab) => tab.classList.contains(tabStripItem))).toBe(true);
  expect(list?.closest('.\\@container')).toBeTruthy();
});

it('opens the linked archived original and keeps the project and return path when switching views', async () => {
  const { container, router } = await render(
    '/library/agents?project=project_1&agent=archived&returnTo=%2Fsessions%2Fs',
  );
  expect(container.querySelector('table button[aria-pressed="true"]')?.textContent).toContain(
    'Retired editor',
  );
  const tab = container.querySelector<HTMLElement>('[role="tab"][data-view="templates"]');
  expect(tab).toBeTruthy();
  await act(async () => tab?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/library/templates');
  expect(router.state.location.search).toEqual({ project: 'project_1', returnTo: '/sessions/s' });
});

it('opens an unsaved new team in the filtered project without changing the list', async () => {
  await team(repository, 'Alpha reviewers', 'project_1');
  await team(repository, 'Beta writers', 'project_2');
  const { container, router } = await render('/library/teams?project=project_1');
  expect(container.textContent).toContain('Alpha reviewers');
  expect(container.textContent).not.toContain('Beta writers');
  const create = byText(container, 'a', 'New Corral');
  expect(create).toBeTruthy();
  await act(async () => create?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/corrals/new/edit');
  expect(router.state.location.search).toEqual({ project: 'project_1' });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(await repository.list()).toHaveLength(2);
  await act(async () => router.history.back());
  await settle();
  expect(container.textContent).toContain('Alpha reviewers');
  expect(await repository.list()).toHaveLength(2);
});

it('still imports a JSON definition as a saved team, not a new-team draft', async () => {
  const { container, router } = await render('/library/teams?project=project_2');
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('Missing JSON import');
  const source = exportDefinition(emptyDraft('untitled', 'Imported team'));
  Object.defineProperty(input, 'files', { value: [{ text: async () => source }] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
  const [saved] = await repository.list();
  expect(saved).toMatchObject({ name: 'Imported team', projectId: 'project_2' });
  expect(router.state.location.pathname).toBe(`/corrals/${saved?.corralId}/edit`);
});

it('uses the last opened project without a filter and offers a project filter', async () => {
  await team(repository, 'Alpha reviewers', 'project_1');
  await team(repository, 'Beta writers', 'project_2');
  setCurrentProject('project_2');
  const { container } = await render('/library/teams');
  expect(container.textContent).toContain('Beta writers');
  expect(container.textContent).not.toContain('Alpha reviewers');
  expect(
    container.querySelector('[role="combobox"][aria-label="Project"], [aria-label="Project"]'),
  ).toBeTruthy();
});

it('opens a team detail with a conversation, the editor and a duplicate', async () => {
  const id = await team(repository, 'Alpha reviewers', 'project_1');
  const { container, router } = await render('/library/teams?project=project_1');
  const name = byText(container, 'button', 'Alpha reviewers');
  await act(async () => name?.click());
  const detail = container.querySelector<HTMLElement>('[aria-label="Corral details"]');
  expect(detail).toBeTruthy();
  expect(detail?.querySelector(`a[href="/corrals/${id}/edit"]`)?.textContent).toBe('Edit');
  const duplicate = byText(detail as HTMLElement, 'button', 'Duplicate');
  await act(async () => duplicate?.click());
  await settle();
  expect((await repository.list()).map((item) => item.name)).toContain('Alpha reviewers copy');
  // The copy is shown next; the original is one click away.
  expect(container.querySelector('[aria-label="Corral details"] h2')?.textContent).toContain(
    'Alpha reviewers copy',
  );
  await act(async () => byText(container, 'button', 'Alpha reviewers')?.click());
  const start = byText(container, 'button', 'New conversation with this Corral');
  await act(async () => start?.click());
  await settle();
  expect(router.state.location.pathname).toMatch(/^\/sessions\/session_1$/);
  expect((await repository.getSession('session_1'))?.corralId).toBe(id);
});

it('moves a team from its Move to… button and menu of projects, beside Edit and Duplicate', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const id = await team(repository, 'Alpha reviewers', 'project_1');
  const { container } = await render('/library/teams?project=project_1');
  const detail = container.querySelector<HTMLElement>('[aria-label="Corral details"]');
  // A button like Edit and Duplicate, never a select showing its placeholder.
  expect(detail?.querySelector('[data-slot="select-trigger"]')).toBeNull();
  expect(detail?.textContent).not.toContain('Select…');
  const move = byText(detail as HTMLElement, 'button', messages.Projects.moveChoose);
  expect(move).toBeTruthy();
  await act(async () => {
    move?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    move?.click();
  });
  await settle();
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  // Other active projects only; the team's own project is not a destination.
  expect(items.map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual([
    'My project',
    'Beta',
  ]);
  await act(async () => items[1]?.click());
  await settle();
  expect((await repository.list()).find((item) => item.corralId === id)?.projectId).toBe(
    'project_2',
  );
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

it('puts New Corral inside the empty box and Import at the end of the tab row, with no button to the templates', async () => {
  const { container } = await render('/library/teams?project=project_1');
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  const state = panel.querySelector<HTMLElement>('[data-slot="empty-state"]') as HTMLElement;
  expect(panel.querySelectorAll('.border-dashed')).toHaveLength(1);
  // No pointer to templates "below": they are on their own tab.
  expect(panel.textContent).not.toMatch(/below/i);
  expect(byText(state, 'a', 'New Corral')?.getAttribute('href')).toBe(
    '/corrals/new/edit?project=project_1',
  );
  // The box holds the panel's one action, and nothing stands under the box.
  expect([...panel.querySelectorAll('button, a')].map((item) => item.textContent)).toEqual([
    'New Corral',
  ]);
  expect(panel.querySelectorAll('input[type="file"]')).toHaveLength(0);
  // The storage note is not a sentence under the list.
  expect(panel.textContent).not.toContain('saved in this app data folder');
  // Import stands where it does beside a list of teams, on the tab row, and New Corral is on
  // screen once.
  const importJson = byText(container, 'button', 'Import JSON') as HTMLElement;
  let row = container.querySelector<HTMLElement>('[role="tablist"]')?.parentElement;
  while (row && !row.contains(importJson)) row = row.parentElement;
  expect(row && !row.contains(panel)).toBe(true);
  expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
  expect(container.querySelectorAll('a[href^="/corrals/new/edit"]')).toHaveLength(1);
  expect(byText(container, 'button', 'Browse templates')).toBeUndefined();
});

// The empty Corral list keeps to its one title line and its one action; no second line explains
// or urges.
it.each(['en', 'ko'] as const)(
  'heads an empty Corral list with its title and New Corral alone, no line under it (%s)',
  async (locale) => {
    const text = locale === 'ko' ? ko : messages;
    const { container } = await render('/library/teams?project=project_1', undefined, locale);
    const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
    const state = panel.querySelector('[data-slot="empty-state"]') as HTMLElement;
    expect(state.querySelector('b')?.textContent).toBe(text.Workspace.empty);
    expect(state.querySelectorAll('p')).toHaveLength(0);
    expect(state.textContent).toBe(`${text.Workspace.empty}${text.Workspace.new}`);
  },
);

it('shows the twelve templates in order, each with a picture of its team, and marks the ones that change nothing', async () => {
  const { container } = await render('/library/templates?project=project_1');
  const cards = [...container.querySelectorAll<HTMLElement>('[data-library-view] article')];
  const title = (card: HTMLElement) =>
    card.querySelector('h2 [data-slot="card-title"] > span:last-child')?.textContent;
  expect(cards.map(title)).toEqual([
    'Single agent',
    'Implement and review',
    'Feature',
    'Bug fix',
    'Refactoring',
    'Performance',
    'Build and break',
    'Adversarial review',
    'Technical decision',
    'Code investigation',
    'Research team',
    'Empty',
  ]);
  // The picture of each team: its roles in order, the ones that run at once together, the
  // stretch that repeats as a loop with its rounds, a called role under its caller.
  const read = (list: Element): unknown[] =>
    [...list.children].map((item) => {
      const loop = item.querySelector(':scope > [data-shape="loop"] > ol');
      if (loop) return { loop: loop.getAttribute('aria-label'), steps: read(loop) };
      const together = item.querySelector(':scope > ul');
      const names = (selector: string) =>
        [...item.querySelectorAll(selector)].map((node) => node.textContent);
      if (together)
        return { [together.getAttribute('aria-label') ?? '']: names('[data-shape="role"]') };
      const [name] = names('[data-shape="role"]');
      const called = names('ul[aria-label="Calls"] [data-shape="called"]');
      return called.length ? { role: name, calls: called } : name;
    });
  const shape = (card: HTMLElement) => {
    const list = card.querySelector('ol[aria-label="Roles"]');
    return list ? read(list) : [];
  };
  const loop = (...steps: unknown[]) => ({ loop: 'Repeats up to 2 rounds', steps });
  expect(cards.map(shape)).toEqual([
    ['Agent 1'],
    [loop('Implementation', 'Review')],
    ['Design', loop('Implementation', 'Verification')],
    ['Cause investigation', loop('Fix', 'Verification')],
    ['Behavior pin', loop('Restructuring', 'Verification')],
    ['Baseline', loop('Improvement', 'Re-measurement')],
    [{ loop: 'Repeats up to 3 rounds', steps: ['Build', 'Break', 'Verdict'] }],
    ['Scope', { 'At the same time': ['Challenge A', 'Challenge B'] }, 'Verdict'],
    ['Framing', { 'At the same time': ['Option A research', 'Option B research'] }, 'Decision'],
    ['Scope', { 'At the same time': ['Trace', 'History'] }, 'Writing'],
    [{ role: 'Researcher', calls: ['Research Helper'] }, loop('Writer', 'Reviewer')],
    [],
  ]);
  // The rounds are on the loop for the eye too; a role's name is in its card once.
  expect(cards[2]?.querySelector('[data-shape="loop"] > [aria-hidden]')?.textContent).toBe('2');
  expect(cards[2]?.textContent?.split('Implementation')).toHaveLength(2);
  expect(cards[10]?.textContent?.split('Research Helper')).toHaveLength(2);
  const readOnly = (card: HTMLElement) =>
    [...card.querySelectorAll('[data-slot="card-action"]')].some(
      (mark) => mark.textContent === 'Read-only',
    );
  // library.md: only the single agent, the technical decision and the research team change
  // nothing; the adversarial review and the code investigation run commands.
  expect(cards.map(readOnly)).toEqual([
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    true,
    false,
    true,
    false,
  ]);
  // The name and the picture only: no sentence retelling the flow.
  const ids = [
    'starter',
    'implement-review',
    'feature',
    'bug-fix',
    'refactor',
    'performance',
    'build-and-break',
    'adversarial-review',
    'tech-decision',
    'code-investigation',
    'research-team',
    'blank',
  ] as const;
  for (const [index, card] of cards.entries()) {
    expect(card.querySelector('[data-slot="card-description"]')).toBeNull();
    const id = ids[index] as (typeof ids)[number];
    expect(card.textContent).not.toContain(messages.Workspace.template[id].body);
  }
  // Two quiet actions named for their template; the empty canvas has no conversation to start.
  const actions = (card: HTMLElement) =>
    [...card.querySelectorAll('button, a')].map((button) => [
      button.textContent,
      button.getAttribute('aria-label'),
    ]);
  expect(cards.map(actions)).toEqual(
    cards.map((card, index) => {
      const name = title(card);
      const edit = ['Edit a copy', `Edit a copy of ${name}`];
      return index === 11 ? [edit] : [['New conversation', `New conversation with ${name}`], edit];
    }),
  );
  // Neither is the screen's primary button: tertiary, then ghost.
  for (const card of cards) {
    const buttons = [...card.querySelectorAll('button, a')];
    expect(buttons.filter((button) => button.className.includes('text-background'))).toEqual([]);
    expect(buttons.at(-1)?.className).toContain('text-muted-foreground');
  }
  expect(cards[0]?.querySelector('button')?.className).not.toContain('text-muted-foreground');
  // A card's name is the next heading level under the page's, none skipped.
  expect(cards.map((card) => card.querySelector('h2, h3, h4')?.tagName)).toEqual(
    cards.map(() => 'H2'),
  );
  // No label over the grid: the tab already names it.
  expect(container.textContent).not.toContain('Start from a template');
  expect(container.querySelector('[role="tabpanel"] section[aria-label]')).toBeNull();
});

it('starts a new conversation in the project with the template chosen', async () => {
  const { container, router } = await render('/library/templates?project=project_1');
  const start = container.querySelector<HTMLElement>(
    'button[aria-label="New conversation with Bug fix"]',
  );
  await act(async () => start?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/projects/project_1');
  expect(router.state.location.search).toMatchObject({ newSession: true });
  expect(JSON.parse(localStorage.getItem('corral:new-session:v1:project_1') ?? '{}').corralId).toBe(
    'template:bug-fix',
  );
});

it('opens the unsaved editor with the assistant from the templates toolbar', async () => {
  const { container, router } = await render('/library/templates?project=project_1');
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(byText(panel, 'a,button', 'Draft from a goal')).toBeUndefined();
  const action = byText(container, 'a', 'Draft from a goal');
  expect(action).toBeTruthy();
  await act(async () => action?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/corrals/new/edit');
  expect(router.state.location.search).toEqual({ project: 'project_1', assistant: 1 });
  expect(await repository.list()).toHaveLength(0);
  // The other views have nothing to draft.
  const teams = await render('/library/teams?project=project_1');
  expect(byText(teams.container, 'a,button', 'Draft from a goal')).toBeUndefined();
});

it('names every template’s roles in Korean on a Korean screen', async () => {
  const { container } = await render('/library/templates?project=project_1', undefined, 'ko');
  const cards = [...container.querySelectorAll<HTMLElement>('[data-library-view] article')];
  const roles = (card: HTMLElement) =>
    [
      ...card.querySelectorAll(
        'ol[aria-label="역할"] :is([data-shape="role"], [data-shape="called"])',
      ),
    ].map((step) => step.textContent);
  expect(roles(cards[0] as HTMLElement)).toEqual(['에이전트 1']);
  expect(roles(cards[2] as HTMLElement)).toEqual(['설계', '구현', '검증']);
  expect(roles(cards[6] as HTMLElement)).toEqual(['구현', '반증', '판정']);
  expect(roles(cards[7] as HTMLElement)).toEqual(['범위 정리', '반증 A', '반증 B', '심사']);
  expect(roles(cards[10] as HTMLElement)).toEqual(['조사자', '조사 보조', '작성자', '검토자']);
  // The picture's own names are Korean too.
  expect(cards[2]?.querySelector('ol[aria-label="최대 2회 반복"]')).not.toBeNull();
  expect(cards[6]?.querySelector('ol[aria-label="최대 3회 반복"]')).not.toBeNull();
  expect(cards[7]?.querySelector('ul[aria-label="동시에"]')).not.toBeNull();
  expect(cards[10]?.querySelector('ul[aria-label="불러 쓰는 역할"]')).not.toBeNull();
  for (const card of cards)
    for (const step of roles(card))
      expect([step, /[A-Za-z]{2,}/.test(step ?? '')]).toEqual([step, false]);
  const labels = [...(cards[0] as HTMLElement).querySelectorAll('button, a')].map((button) => [
    button.textContent,
    button.getAttribute('aria-label'),
  ]);
  expect(labels).toEqual([
    ['새 대화', '단일 에이전트 템플릿으로 새 대화'],
    ['사본 편집', '단일 에이전트 사본 편집'],
  ]);
});

it.each([
  ['Adversarial review', { template: 'adversarial-review' }],
  ['Empty', {}],
] as const)('opens an unsaved template copy of %s without creating a team', async (name, query) => {
  const { container, router } = await render('/library/templates?project=project_2');
  const copy = container.querySelector<HTMLAnchorElement>(`a[aria-label="Edit a copy of ${name}"]`);
  expect(copy).toBeTruthy();
  await act(async () => copy?.click());
  await settle();
  expect(router.state.location.pathname).toBe('/corrals/new/edit');
  expect(router.state.location.search).toEqual({ project: 'project_2', ...query });
  expect(await repository.list()).toHaveLength(0);
});

it.each(['teams', 'templates'])('hides creation for archived projects on %s', async (view) => {
  const project = (await repository.listProjects()).find((item) => item.projectId === 'project_1');
  if (!project) throw new Error('Missing fixture project');
  await repository.updateProject(project.projectId, {
    expectedRevision: project.revision,
    archived: true,
  });
  const { container } = await render(`/library/${view}?project=project_1`);
  expect(container.textContent).toContain(messages.Projects.archivedNote);
  expect(container.querySelector('a[href^="/corrals/new/edit"]')).toBeNull();
  expect(container.querySelector('input[type="file"], article')).toBeNull();
});

it("counts the project's teams on the Teams tab and names the list nowhere else", async () => {
  await team(repository, 'Alpha reviewers', 'project_1');
  await team(repository, 'Alpha writers', 'project_1');
  await team(repository, 'Beta writers', 'project_2');
  const { container } = await render('/library/teams?project=project_1');
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
  const name = (tab: HTMLElement) => tab.querySelector('span > span:last-child')?.textContent;
  expect(tabs.map(name)).toEqual(['Corrals 2', 'Agents', 'Skills', 'Templates', 'Resources']);
  const panel = container.querySelector<HTMLElement>('[role="tabpanel"]') as HTMLElement;
  expect(panel.textContent).not.toContain(messages.Library.teams.list);
  expect(panel.querySelector('h2:not(section h2)')).toBeNull();
  // Where teams are kept stays one click away, with the list's actions at the end of the tab row.
  const storage = container.querySelector('button[aria-label="Where Corrals are saved"]');
  const create = byText(container, 'a', 'New Corral');
  expect(storage).not.toBeNull();
  expect(storage?.parentElement?.parentElement?.contains(create ?? null)).toBe(true);
  expect(panel.contains(storage)).toBe(false);
});

it("heads the chosen team's detail with its name and leaves the row's details to the row", async () => {
  await team(repository, 'Alpha reviewers', 'project_1');
  const { container } = await render('/library/teams?project=project_1');
  const detail = container.querySelector<HTMLElement>('section[aria-label="Corral details"]');
  expect(detail?.querySelector('h2')?.textContent).toContain('Alpha reviewers');
  const row = container.querySelector('tbody tr');
  expect(row?.textContent).toContain('Version 1');
  expect(detail?.textContent).not.toContain('Version');
  expect(detail?.textContent).not.toContain('Saved');
});

it('keeps the version and saved time on one line and lets the team name give way', async () => {
  await team(repository, 'Research brief (collaboration) with a long name', 'project_1');
  const { container } = await render('/library/teams?project=project_1');
  const [name, version, saved] = [
    ...(container.querySelector('tbody tr')?.querySelectorAll<HTMLElement>('td') ?? []),
  ];
  expect(version?.textContent).toContain('Version 1');
  // Narrow, these cells never break onto a second line...
  expect(version?.className).toMatch(/\bwhitespace-nowrap\b/);
  expect(saved?.className).toMatch(/\bwhitespace-nowrap\b/);
  // ...and the name column is the one that is cut short.
  expect(name?.querySelector('button')?.className).toMatch(/\btruncate\b/);
  expect(name?.className).toMatch(/\bmax-w-0\b/);
});

it('selects a team by its whole row', async () => {
  await team(repository, 'Alpha reviewers', 'project_1');
  await team(repository, 'Alpha writers', 'project_1');
  const { container } = await render('/library/teams?project=project_1');
  const rows = [...container.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  expect(rows.map((row) => row.dataset.selected)).toEqual(['true', 'false']);
  await act(async () => byText(container, 'button', 'Alpha writers')?.click());
  expect(rows.map((row) => row.dataset.selected)).toEqual(['false', 'true']);
});

it('never shows local paths or tokens in resource rows', async () => {
  const { container } = await render('/library/resources?project=project_1');
  const text = container.textContent ?? '';
  expect(text).toContain('lint-pack');
  expect(text).toContain('Remote search');
  expect(text).not.toMatch(/\/home\/|\/usr\/|token|abc123|npm:/);
});

/** Hovers `element` long enough for a tooltip to open. */
async function hover(element: Element) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('mouseenter'));
    element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1200)));
}

/** What an element's aria-describedby reads, in order. */
const described = (element: Element | null | undefined) =>
  (element?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

// glossary.md, "Terms with an explanation": the Corral tab's tooltip explains the term; its name, its
// selection and the other tabs stay as they were, and the screen has no Corral icon.
it.each(['en', 'ko'] as const)(
  'explains Corral in the tooltip of the Corral tab only (%s)',
  async (locale) => {
    const text = locale === 'ko' ? ko : messages;
    await team(repository, 'Alpha writers', 'project_1');
    const { container, router } = await render(
      '/library/templates?project=project_1',
      undefined,
      locale,
    );
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')];
    const [corral, ...others] = tabs;
    if (!corral) throw new Error('missing tab');
    const name = corral.textContent;
    expect(described(corral)).toBe(text.Terms.corral.meaning);
    for (const tab of others) expect(described(tab)).toBe('');
    await hover(corral);
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.querySelector('[data-term-name]')?.textContent).toBe(text.Terms.corral.name);
    expect(tip?.querySelector('[data-term-meaning]')?.textContent).toBe(text.Terms.corral.meaning);
    // Under the tab, where the row is empty, never over the page's title above it.
    expect(tip?.getAttribute('data-side')).toBe('bottom');
    expect(tip?.getAttribute('data-align')).toBe('start');
    // Still the tab it was: its name and what pressing it does.
    expect(corral.textContent).toBe(name);
    await act(async () => corral.click());
    await settle();
    expect(router.state.location.pathname).toBe('/library/teams');
    expect(container.querySelectorAll('[data-term-hint]')).toHaveLength(0);
  },
);
