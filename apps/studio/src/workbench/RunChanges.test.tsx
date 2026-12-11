// @vitest-environment jsdom
import type { ChangeSetView } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { RunChanges } from './RunChanges.tsx';

// The run's change chip: how many files the run changed, with their line counts when it changed
// any.

const services = vi.hoisted(() => ({
  workspaces: { changes: (() => {}) as unknown as () => Promise<ChangeSetView> },
}));
const changes = vi.fn<() => Promise<ChangeSetView>>();
services.workspaces.changes = changes;
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
    params: _params,
    ...props
  }: {
    children?: ReactNode;
    to: string;
    search?: unknown;
    params?: unknown;
  }) => (
    <a {...props} href={to} data-search={JSON.stringify(search ?? null)}>
      {children}
    </a>
  ),
}));

const disposals: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
  changes.mockReset();
});

const file = (path: string, additions: number, deletions: number) =>
  ({
    path,
    additions,
    deletions,
    status: 'modified',
    binary: false,
    provenance: 'managed_agent',
  }) as ChangeSetView['files'][number];

async function chip(files: ChangeSetView['files'], locale: 'en' | 'ko' = 'en') {
  return (await tile(files, locale)).querySelector('[data-testid="run-change-summary"]')
    ?.textContent;
}

async function tile(files: ChangeSetView['files'], locale: 'en' | 'ko' = 'en', absent?: ReactNode) {
  if (files) changes.mockResolvedValue({ from: 'a', to: 'b', unavailable: null, files });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale={locale} messages={locale === 'en' ? messages : ko} timeZone="UTC">
        <RunChanges sessionId="session" runId="run" absent={absent} />
      </IntlProvider>,
    ),
  );
  return container;
}

const search = (link: Element | null | undefined) =>
  JSON.parse(link?.getAttribute('data-search') ?? 'null');

it('lists the files in the row the review uses, each opening the review of that run at that file', async () => {
  const container = await tile([
    ...Array.from({ length: 9 }, (_, index) => file(`src/file-${index}.ts`, 1, 0)),
    { ...file('up/merged.ts', 2, 2), provenance: 'pulled_in' },
  ]);
  const summary = container.querySelector('[data-testid="run-change-summary"]');
  expect(summary?.getAttribute('href')).toBe('/sessions/$sessionId');
  expect(search(summary)).toEqual({ panel: 'changes', review: true, scope: 'run', runId: 'run' });
  const rows = () => [...container.querySelectorAll('a[data-review-file]')];
  expect(rows()).toHaveLength(8);
  expect(rows()[0]?.getAttribute('href')).toBe('/sessions/$sessionId');
  expect(search(rows()[0])).toEqual({
    panel: 'changes',
    review: true,
    scope: 'run',
    runId: 'run',
    file: 'src/file-0.ts',
  });
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent === '2 more')
      ?.click(),
  );
  expect(rows()).toHaveLength(10);
  expect(rows()[9]?.textContent).toContain('Pulled in');
});

it('says what it was given, with no link and no retry, when the conversation kept nothing to compare', async () => {
  const { ApiError } = await import('@corral/client');
  changes.mockRejectedValue(new ApiError(404, 'TARGET_NOT_FOUND', 'No worktree'));
  const container = await tile(null as never, 'en', <p>No worktree</p>);
  expect(container.textContent).toBe('No worktree');
});

it.each([
  ['en', 'No changes'],
  ['ko', '변경 없음'],
] as const)('a run that changed no file says only that (%s)', async (locale, words) => {
  expect(await chip([], locale)).toBe(words);
});

it.each([
  ['en', '2 changed files · +5 −1'],
  ['ko', '바뀐 파일 2개 · +5 −1'],
] as const)('a run that changed files counts them and their lines (%s)', async (locale, words) => {
  expect(await chip([file('a.ts', 3, 1), file('b.ts', 2, 0)], locale)).toBe(words);
});
