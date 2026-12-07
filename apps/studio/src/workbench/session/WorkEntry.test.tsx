// @vitest-environment jsdom
import type { PullRequestView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WORKSPACE_CHANGED } from '../workspaceEvents.ts';
import { useWorkView, WorkEntry } from './WorkEntry.tsx';

Element.prototype.getAnimations ??= () => [];
const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('use-intl', () => {
  const say = (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join(',')})` : `${namespace}.${key}`;
  return {
    useTranslations: (namespace: string) =>
      Object.assign(say(namespace), {
        rich: (key: string, values: Record<string, unknown>) =>
          say(namespace)(key, { sha: values.sha }),
      }),
    useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
  };
});
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, search }: { children?: React.ReactNode; search?: unknown }) => (
    <a href="/" data-search={JSON.stringify(search)}>
      {children}
    </a>
  ),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};

const PR_HEAD = 'c'.repeat(40);
const seen = { head: PR_HEAD, observedAt: '2026-12-07T09:30:00.000Z', wakes: [] };
const open: PullRequestView = {
  kind: 'open',
  branch: 'corral/fix-abc123',
  base: 'main',
  push: false,
  pr: {
    number: 12,
    url: 'https://github.com/acme/widgets/pull/12',
    title: 'Fix the login check',
    state: 'open',
    isDraft: false,
    checks: { passed: 3, failed: 0, pending: 0 },
    review: null,
    conflicting: false,
    headSha: PR_HEAD,
  },
  ...seen,
};

function Harness() {
  const view = useWorkView('s1', true, '');
  return view ? <WorkEntry sessionId="s1" view={view} /> : null;
}

async function render(view: PullRequestView, extra: Record<string, unknown> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const pullRequestPassive = vi.fn(async (_sessionId: string) => view);
  const pullRequest = vi.fn(async () => view);
  fixture.services = { workspaces: { pullRequestPassive, pullRequest, ...extra } };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => root.render(<Harness />));
  await settle();
  const chip = () => container.querySelector<HTMLButtonElement>('[data-work-entry]');
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const reveal = async () => {
    await act(async () => chip()?.click());
    await settle();
  };
  return { container, chip, button, reveal, pullRequestPassive, pullRequest };
}

it('reads the PR without acknowledging it and shows the branch and PR number', async () => {
  const f = await render(open);
  expect(f.pullRequestPassive.mock.calls).toEqual([['s1']]);
  expect(f.pullRequest).not.toHaveBeenCalled();
  expect(f.chip()?.textContent).toContain('corral/fix-abc123');
  expect(f.chip()?.textContent).toContain('#12');
  expect(f.chip()?.hasAttribute('data-stale')).toBe(false);
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settle();
  expect(f.pullRequestPassive).toHaveBeenCalledTimes(2);
  expect(f.pullRequest).not.toHaveBeenCalled();
});

it('marks the chip and its popover stale when the copy moved past the PR head', async () => {
  const f = await render({ ...open, head: 'd'.repeat(40) });
  expect(f.chip()?.hasAttribute('data-stale')).toBe(true);
  expect(f.chip()?.textContent).toContain('Provenance.stale');
  await f.reveal();
  const stale = document.querySelector<HTMLElement>('[data-provenance="stale"]');
  expect(stale?.textContent).toContain('ccccccc');
  expect(stale?.textContent).toContain('ddddddd');
  const link = document.querySelector<HTMLAnchorElement>(
    'a[href="https://github.com/acme/widgets/pull/12"]',
  );
  expect(link?.textContent).toContain('Fix the login check');
});

it('opens the Changes tab and the same PR dialog from its popover', async () => {
  const pullRequestDraft = vi.fn(async () => ({
    title: 'Fix the login check',
    body: '',
    head: { branch: 'corral/fix-abc123', commit: 'a'.repeat(40) },
    base: 'main',
    source: 'commits',
  }));
  const f = await render(
    {
      kind: 'none',
      branch: 'corral/fix-abc123',
      base: 'main',
      action: 'open',
      previous: null,
      ...seen,
    },
    { pullRequestDraft },
  );
  expect(f.chip()?.textContent).not.toContain('#');
  await f.reveal();
  const changes = [...document.querySelectorAll<HTMLAnchorElement>('a[data-search]')].find(
    (node) => node.textContent === 'PullRequests.work.openChanges',
  );
  expect(JSON.parse(changes?.dataset.search ?? '{}')).toEqual({ panel: 'changes' });
  await act(async () => f.button('PullRequests.open')?.click());
  await settle();
  expect(pullRequestDraft).toHaveBeenCalledTimes(1);
  expect(document.querySelector<HTMLInputElement>('input[name="pull-request-title"]')?.value).toBe(
    'Fix the login check',
  );
});

it('has no chip without a copy on a branch, and the branch alone when GitHub is not read', async () => {
  expect((await render({ kind: 'hidden', reason: 'detached' })).chip()).toBeNull();
  const f = await render({ kind: 'gh_missing', branch: 'corral/fix-abc123' });
  expect(f.chip()?.textContent).toBe('corral/fix-abc123');
  await f.reveal();
  expect(document.body.textContent).toContain('PullRequests.ghMissing');
});
