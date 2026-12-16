// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  PullRequestMergeCommand,
  PullRequestMergeTarget,
  PullRequestView,
} from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { PullRequestSettlement } from './PullRequestSettlement.tsx';

const f = vi.hoisted(() => ({ services: {} as object }));
vi.mock('../services.tsx', () => ({ useServices: () => f.services }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => {} }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
Element.prototype.getAnimations ??= () => [];
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await act(async () => r.unmount());
  sessionStorage.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
const target: PullRequestMergeTarget = {
  repository: 'acme/widget',
  number: 71,
  copyGeneration: 2,
  head: { branch: 'feature', commit: 'a'.repeat(40) },
  base: { branch: 'release', commit: 'b'.repeat(40) },
};
const url = 'https://github.com/acme/widget/pull/71',
  mergeCommit = 'c'.repeat(40);
const summary = {
  number: 71,
  url,
  title: 'Release widget',
  state: 'open',
  headSha: target.head.commit,
  headRefName: 'feature',
  baseRefName: 'release',
  isDraft: false,
  checks: null,
  review: null,
  conflicting: false,
} as const;
const view = (aim: PullRequestMergeTarget | undefined = target): PullRequestView => ({
  kind: 'open',
  branch: 'feature',
  base: 'main',
  pr: summary,
  ...(aim ? { mergeTarget: aim } : {}),
  push: false,
  head: target.head.commit,
  observedAt: '2026-12-09T00:00:00.000Z',
  wakes: [],
});
const merged: PullRequestView = {
  kind: 'none',
  branch: 'feature',
  base: 'main',
  action: null,
  previous: { ...summary, state: 'merged' },
  head: target.head.commit,
  observedAt: '2026-12-09T00:00:00.000Z',
  wakes: [],
};
const button = (name: string, node: ParentNode = document) =>
  [...node.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  );
const dialog = () => document.querySelector('[role="dialog"]');
const click = async (name: string, node: ParentNode = document) => {
  const b = button(name, node);
  expect(b).toBeDefined();
  await act(async () => b?.click());
};
async function setup() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  const merge = vi.fn(async (_id: string, _c: PullRequestMergeCommand) => ({
    number: 71,
    url,
    mergeCommit,
  }));
  const remove = vi.fn(async (_id: string, _c: PullRequestMergeCommand) => ({
    number: 71,
    branch: 'feature',
  }));
  const read = vi.fn(async () => merged);
  const changed = vi.fn();
  f.services = {
    workspaceId: 'host',
    workspaces: { mergePullRequest: merge, deletePullRequestBranch: remove, pullRequest: read },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const render = async (v: PullRequestView) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <PullRequestSettlement
            sessionId="s"
            copyGeneration={
              v.kind === 'open' ? v.mergeTarget?.copyGeneration : target.copyGeneration
            }
            view={v}
            onChanged={changed}
          />
        </IntlProvider>,
      ),
    );
  await render(view());
  return { render, merge, remove, read, copy, container };
}

it('copies the link, pins the reviewed head and base and confirms branch deletion independently', async () => {
  const f = await setup();
  await click('Copy PR link');
  expect(f.copy).toHaveBeenCalledWith(url);
  await click('Merge PR');
  expect(f.merge).not.toHaveBeenCalled();
  const d = dialog();
  expect(d?.textContent).toContain('#71');
  expect(d?.textContent).toContain('feature');
  expect(d?.textContent).toContain('release');
  expect(d?.textContent).toContain(target.base.commit.slice(0, 7));
  await click('Merge', d!);
  expect(f.merge).toHaveBeenCalledOnce();
  expect(f.merge.mock.calls[0]?.[1].target).toEqual(target);
  expect(f.remove).not.toHaveBeenCalled();
  await f.render(merged);
  expect(f.container.textContent).toContain(mergeCommit.slice(0, 7));
  expect(f.container.textContent).toContain('Head at merge');
  expect(f.container.textContent).not.toContain('Remote branch deleted');
  await click('Delete remote branch');
  await click('Cancel', dialog()!);
  expect(f.remove).not.toHaveBeenCalled();
  await click('Delete remote branch');
  await click('Delete', dialog()!);
  expect(f.remove).toHaveBeenCalledOnce();
  expect(f.remove.mock.calls[0]?.[1].target).toEqual(target);
  expect(f.container.textContent).toContain('Remote branch deleted');
});
it('requires the server offer and refuses a confirmation whose base changed on screen', async () => {
  const f = await setup();
  const v = view();
  delete (v as Extract<PullRequestView, { kind: 'open' }>).mergeTarget;
  await f.render(v);
  expect(button('Merge PR')).toBeUndefined();
  await f.render(view());
  await click('Merge PR');
  await f.render(view({ ...target, base: { branch: 'release', commit: 'd'.repeat(40) } }));
  expect(button('Merge', dialog()!)?.disabled).toBe(true);
  await click('Merge', dialog()!);
  expect(f.merge).not.toHaveBeenCalled();
});
it('recovers a lost delete response with the original ID and never infers deletion from the merged PR', async () => {
  const f = await setup();
  await click('Merge PR');
  await click('Merge', dialog()!);
  await f.render(merged);
  f.remove.mockRejectedValueOnce(new ApiError(409, 'REQUEST_OUTCOME_UNKNOWN', 'internal text'));
  await click('Delete remote branch');
  await click('Delete', dialog()!);
  expect(f.container.textContent).not.toContain('Remote branch deleted');
  expect(f.container.textContent).not.toContain('internal text');
  await click('Check result');
  expect(f.remove.mock.calls[1]?.[1]).toEqual(f.remove.mock.calls[0]?.[1]);
  expect(f.container.textContent).toContain('Remote branch deleted');
});

it('labels a previously merged head as historical when only the ordinary PR read is available', async () => {
  const f = await setup();
  await f.render(merged);
  expect(f.container.textContent).toContain('Head at merge');
  expect(f.container.textContent).toContain(target.head.commit.slice(0, 7));
  expect(f.container.textContent).not.toContain('Remote branch deleted');
  expect(button('Delete remote branch')).toBeUndefined();
});

it('deletes the branch of a PR merged on GitHub from the server-issued target with nothing stored', async () => {
  const f = await setup();
  await f.render({ ...merged, deleteTarget: target });
  expect(sessionStorage.length).toBe(0);
  await click('Delete remote branch');
  await click('Delete', dialog()!);
  expect(f.remove).toHaveBeenCalledOnce();
  expect(f.remove.mock.calls[0]?.[1].target).toEqual(target);
  expect(f.container.textContent).toContain('Remote branch deleted');
  expect(button('Delete remote branch')).toBeUndefined();
});

it.each([{ repository: 'other/widget' }, { copyGeneration: 3 }])(
  'does not reuse merged receipts when the target changes %j',
  async (patch) => {
    const f = await setup();
    await click('Merge PR');
    await click('Merge', dialog()!);
    const next = { ...target, ...patch };
    await f.render({
      ...view(next),
      pr: { ...summary, url: 'https://github.com/' + next.repository + '/pull/71' },
    } as PullRequestView);
    expect(f.container.textContent).not.toContain(mergeCommit.slice(0, 7));
    expect(button('Delete remote branch')).toBeUndefined();
    expect(button('Merge PR')).toBeDefined();
  },
);
