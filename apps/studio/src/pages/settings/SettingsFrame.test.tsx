// @vitest-environment jsdom
import type { ProjectSummary } from '@corral/core';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { SettingsContent } from '../../workbench/SettingsContent.tsx';

// The settings frame owns the one page heading (docs/specs/workbench.md#문맥형-설정).

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const project = { projectId: 'alpha', name: 'Alpha' } as ProjectSummary;

async function render(content: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const root = createRootRoute({
    component: () => (
      <SettingsNavigationContext.Provider
        value={{
          projects: [project],
          projectId: 'alpha',
          returnTo: '/projects/alpha',
          search: {},
          overlay: true,
          link: (section) => ({
            to: '/projects/alpha',
            search: { settings: section },
            resetScroll: false,
          }),
        }}
      >
        {content}
      </SettingsNavigationContext.Provider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/projects/$projectId' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/projects/alpha?settings=general'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const reactRoot = createRoot(container);
  cleanups.push(async () => {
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
  await act(async () => vi.dynamicImportSettled());
  return container;
}

const browserDemo = {
  mode: 'browser',
  live: false,
  models: null,
  harnesses: null,
  workspaces: null,
  repository: { listProjects: async () => [project] },
  serverVersion: null,
};

const title = (container: HTMLElement) =>
  container.querySelector('[data-settings-header] h1')?.textContent;

it.each([
  ['general', messages.Desktop.general],
  ['shortcuts', messages.Desktop.shortcuts],
  ['about', messages.Desktop.about],
  ['models', messages.Desktop.models],
  ['usage', messages.Usage.heading],
  ['project', 'Alpha'],
] as const)(
  'heads the %s page once, with its name and no line under it',
  async (section, label) => {
    fixture.services = browserDemo;
    const container = await render(<SettingsContent section={section} />);
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(title(container)).toBe(label);
    expect(container.querySelector('[data-settings-header] p')).toBeNull();
  },
);

it('gives each part of General one heading, and rows with controls under it', async () => {
  fixture.services = browserDemo;
  const container = await render(<SettingsContent section="general" />);
  const parts = [...container.querySelectorAll('main h2')].map((heading) => heading.textContent);
  expect(parts.length).toBeGreaterThan(1);
  expect(new Set(parts).size).toBe(parts.length);
  for (const heading of container.querySelectorAll('main h2'))
    expect(container.querySelector(`section[aria-labelledby="${heading.id}"]`)).not.toBeNull();
});

it('keeps what belongs to the library out of a project’s settings', async () => {
  fixture.services = browserDemo;
  const container = await render(<SettingsContent section="project" />);
  for (const name of [messages.Resources.skills, messages.Resources.hooks, messages.Resources.mcp])
    expect(container.querySelector('main')?.textContent).not.toContain(name);
});

it('keeps the project heading and lets the user retry a failed page download', async () => {
  fixture.services = browserDemo;
  vi.doMock('./ProjectSettingsPage.tsx', () => {
    throw new TypeError('Failed to fetch dynamically imported module');
  });
  const container = await render(<SettingsContent section="project" />).finally(() =>
    vi.doUnmock('./ProjectSettingsPage.tsx'),
  );
  expect(title(container)).toBe('Alpha');
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(messages.Studio.pageFailed);
  const retry = alert?.querySelector('button');
  expect(retry?.textContent).toBe(messages.Studio.retry);
  await act(async () => retry?.click());
  await act(async () => vi.dynamicImportSettled());
  expect(container.querySelector('main')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
