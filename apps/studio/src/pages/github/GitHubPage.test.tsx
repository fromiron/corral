// @vitest-environment jsdom
import type { GitHubWorkList } from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { IssuesPage } from './GitHubPage.tsx';

const services = vi.hoisted(() => ({ mode: 'server', workspaceId: 'w', automation: {} as object }));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children }: { to: string; search?: object; children?: ReactNode }) => (
    <a href={`${to}?${new URLSearchParams(search as Record<string, string>)}`}>{children}</a>
  ),
}));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

async function mount(repositories: GitHubWorkList['repositories']) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  services.automation = {
    githubWork: async () => ({
      kind: 'issues',
      state: 'open',
      viewer: 'me',
      observedAt: '2026-12-23T00:00:00.000Z',
      repositories,
    }),
  };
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
        <IssuesPage />
      </IntlProvider>,
    ),
  );
  await vi.waitFor(() => expect(container.textContent).not.toContain(messages.GitHubWork.loading));
  return container;
}

it('offers only the way to a repository when no project has one', async () => {
  const container = await mount([]);
  expect(container.querySelector('input')).toBeNull();
  expect(container.querySelectorAll('button')).toHaveLength(0);
  const links = [...container.querySelectorAll('a')];
  expect(links.map((link) => link.textContent)).toEqual([messages.GitHubWork.connect]);
  expect(links[0]?.getAttribute('href')).toBe('/settings/project?projectId=default');
});

it('keeps search and filters when a repository is linked but has nothing open', async () => {
  const container = await mount([
    { repository: 'o/r', projects: [], items: [], next: null, failure: null },
  ] as unknown as GitHubWorkList['repositories']);
  expect(container.querySelector('input')).not.toBeNull();
  expect(container.textContent).toContain(messages.GitHubWork.noIssues);
});
