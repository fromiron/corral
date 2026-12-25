// @vitest-environment jsdom
import type { ProjectSummary } from '@corral/core';
import { SidebarProvider } from '@corral/react/components';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from './navigation.ts';
import { SettingsNavigation } from './SettingsNavigation.tsx';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search: _search,
    activeOptions: _activeOptions,
    activeProps: _activeProps,
    inactiveProps: _inactiveProps,
    resetScroll: _resetScroll,
    replace: _replace,
    state: _state,
    hash: _hash,
    params: _params,
    ...props
  }: ComponentProps<'a'> & Record<string, unknown> & { to: string }) => <a {...props} href={to} />,
  useNavigate: () => vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; search: object } }) => unknown;
  }) => select({ location: { pathname: '/projects/b', search: {} } }),
}));

afterEach(() => vi.unstubAllGlobals());

const project = (projectId: string, name: string) => ({ projectId, name }) as ProjectSummary;

async function render(section: string, projectId?: string, inbox = 0) {
  const onLeave = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SettingsNavigationContext.Provider
          value={{
            projects: [project('a', 'Alpha'), project('b', 'Beta')],
            ...(projectId ? { projectId } : {}),
            returnTo: '/projects/b',
            search: {},
            section,
            link: (key, project) => ({
              to: `/settings/${key}${project ? `/${project}` : ''}`,
              search: {},
              resetScroll: false,
            }),
          }}
        >
          <SidebarProvider persist={false} shortcut={null}>
            <SettingsNavigation inbox={inbox} onLeave={onLeave} find={null} />
          </SidebarProvider>
        </SettingsNavigationContext.Provider>
      </IntlProvider>,
    ),
  );
  return {
    container: document.body,
    onLeave,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const current = (container: HTMLElement) =>
  [...container.querySelectorAll('a[aria-current="page"]')].map((link) =>
    link.getAttribute('href'),
  );

it('gives every project a row of its own and marks only the one shown', async () => {
  const { container, cleanup } = await render('project', 'b');
  try {
    const group = container.querySelector<HTMLElement>('[aria-label="Project"]');
    expect(
      [...(group?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href')),
    ).toEqual(['/settings/project/a', '/settings/project/b']);
    expect(current(container)).toEqual(['/settings/project/b']);
  } finally {
    await cleanup();
  }
});

it('marks no project while a section of the app is shown', async () => {
  const { container, cleanup } = await render('general', 'b');
  try {
    expect(current(container)).toEqual(['/settings/general']);
  } finally {
    await cleanup();
  }
});

it('sends its Needs you row to Needs you, not to the project page', async () => {
  const { container, cleanup } = await render('general', 'b', 2);
  try {
    const row = [...container.querySelectorAll('a')].find((link) =>
      link.textContent?.includes('Needs you'),
    );
    expect(row?.getAttribute('href')).toBe('/inbox');
  } finally {
    await cleanup();
  }
});

it('leads back to the work from its first row', async () => {
  const { container, onLeave, cleanup } = await render('general', 'b');
  try {
    const first = container.querySelector<HTMLButtonElement>('nav button');
    expect(first?.getAttribute('aria-label')).toBe(messages.SettingsDialog.close);
    await act(async () => first?.click());
    expect(onLeave).toHaveBeenCalledOnce();
  } finally {
    await cleanup();
  }
});
