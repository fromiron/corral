// @vitest-environment jsdom
import type { GitHubWorkList } from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { IssuesPage } from './GitHubPage.tsx';
import { initial, readViews } from './views.ts';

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

it('merges saved issue views with a peer write even before its storage event arrives', async () => {
  const key = 'corral:github-views:w:issues';
  const words = messages.GitHubWork;
  disposals.push(async () => localStorage.removeItem(key));
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const page = await mount([
    { repository: 'o/r', projects: [], items: [], next: null, failure: null },
  ] as unknown as GitHubWorkList['repositories']);
  const click = async (parent: ParentNode, selector: string, label: string) => {
    const button = await vi.waitFor(() => {
      const item = [...parent.querySelectorAll<HTMLElement>(selector)].find((node) =>
        node.textContent?.includes(label),
      );
      if (!item) throw new Error('Missing ' + label);
      return item;
    });
    await act(async () => {
      if (label === words.views) {
        button.focus();
        button.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
        );
      } else button.click();
    });
  };
  await click(page, 'button', words.views);
  await click(document, '[role="menuitem"]', words.saveView);
  const field = await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
    if (!input) throw new Error('Missing view name');
    return input;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'Beta');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  localStorage.setItem(key, JSON.stringify([{ name: 'Alpha', filters: initial }]));
  await click(document, '[role="dialog"] button', words.save);
  expect(readViews(key).map((v) => v.name)).toEqual(['Alpha', 'Beta']);
  localStorage.setItem(key, JSON.stringify([{ name: 'Gamma', filters: initial }]));
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  await click(page, 'button', words.views);
  await click(document, '[role="menuitem"]', 'Gamma');
});
