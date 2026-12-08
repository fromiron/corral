// @vitest-environment jsdom
import type { JoinWorktrees, Receipt } from '@corral/contracts';
import type { ApprovalView } from '@corral/core';
import { ApprovalPanel, type MergeInGit } from '@corral/react/components';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith, sessionStore } from '../../../../packages/react/src/stories/fixtures.tsx';
import { branchToMerge, useJoinBranches, useMergeInGit } from './mergeInGit.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const TREE = 'a'.repeat(40);
const arm = (armIndex: number, changedFiles: string[]) => ({
  armIndex,
  firstStepLabel: `Step ${armIndex}`,
  ref: `refs/corral/run/run_1/arm/split_1/${armIndex}`,
  treeHash: TREE,
  changedFiles,
});
const join = (extra: Partial<JoinWorktrees> = {}): JoinWorktrees => ({
  purpose: 'join_worktrees',
  splitActivationId: 'split_1',
  arms: [arm(2, ['src/a.ts']), arm(0, ['README.md']), arm(1, ['src/a.ts', 'src/b.ts'])],
  canApply: false,
  mergeStatus: 'conflict',
  mergedTreeHash: null,
  conflictFiles: ['src/a.ts'],
  controlRevision: 3,
  ...extra,
});
const made = [0, 1, 2].map((armIndex) => ({
  armIndex,
  branch: `corral/run_1/split_1/arm-${armIndex}`,
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mountHook() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const materializeJoinBranches = vi.fn(async () => ({ branches: made }));
  fixture.services = { workspaces: { materializeJoinBranches } };
  let handler: MergeInGit | undefined;
  const Probe = () => {
    handler = useMergeInGit('run_1', 'session_1');
    return null;
  };
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/inbox', component: Probe }),
      createRoute({ getParentRoute: () => root, path: '/sessions/$sessionId', component: Probe }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/inbox'] }),
  });
  const container = document.createElement('div');
  const reactRoot = createRoot(container);
  await act(async () => {
    reactRoot.render(<RouterProvider router={router} />);
    await router.load();
  });
  cleanups.push(async () => act(async () => reactRoot.unmount()));
  const handOff = async (approval: ApprovalView, armIndex?: number) => {
    let branches: unknown;
    await act(async () => {
      branches = await handler?.(approval, armIndex);
    });
    return branches;
  };
  return { materializeJoinBranches, router, handOff };
}

it('makes the Join’s branches once and opens the Git view on the first conflicting branch, deciding nothing', async () => {
  const { materializeJoinBranches, router, handOff } = await mountHook();
  const changed = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, changed);
  const approval = { approvalId: 'approval_join', joinWorktrees: join() } as ApprovalView;
  expect(await handOff(approval)).toEqual(made);
  expect(materializeJoinBranches).toHaveBeenCalledTimes(1);
  expect(materializeJoinBranches).toHaveBeenCalledWith('run_1', 'split_1', undefined);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(router.state.location.pathname).toBe('/sessions/session_1');
  expect(router.state.location.search).toEqual({
    panel: 'git',
    merge: 'corral/run_1/split_1/arm-1',
  });
  await handOff(approval, 2);
  expect(materializeJoinBranches).toHaveBeenLastCalledWith('run_1', 'split_1', [2]);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(router.state.location.search).toEqual({
    panel: 'git',
    merge: 'corral/run_1/split_1/arm-2',
  });
  window.removeEventListener(WORKSPACE_CHANGED, changed);
});

it('falls back to the first branch with changes, and names no branch when none changed', () => {
  const clean = join({ conflictFiles: [], arms: [arm(1, ['b']), arm(0, []), arm(2, ['c'])] });
  expect(branchToMerge(clean, made)).toBe('corral/run_1/split_1/arm-1');
  expect(branchToMerge(join({ conflictFiles: [], arms: [arm(0, [])] }), made)).toBeUndefined();
  expect(branchToMerge(join(), [])).toBeUndefined();
});

async function mountCard(
  value: JoinWorktrees,
  onMergeInGit?: MergeInGit,
  readOnly = false,
  runId?: string,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const resolveApproval = vi.fn(async () => ({ status: 'applied' }) as Receipt);
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: {
        approval_join: {
          approvalId: 'approval_join',
          kind: 'route',
          joinWorktrees: value,
          routes: [{ id: 'apply_and_continue', label: 'route label' }],
          subjectVersionIds: [],
          criteriaVersionId: null,
          status: 'pending',
        },
      },
    }),
    resolveApproval,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const Panel = () => {
    const joinBranches = useJoinBranches(runId);
    return (
      <ApprovalPanel
        session={session}
        onOpenArtifact={() => {}}
        readOnly={readOnly}
        {...(onMergeInGit ? { onMergeInGit } : {})}
        {...(runId ? { joinBranches } : {})}
      />
    );
  };
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <Panel />
      </IntlProvider>,
    ),
  );
  const card = container.querySelector<HTMLElement>('[data-testid="approval-approval_join"]');
  if (!card) throw new Error(`Missing Join card: ${container.innerHTML.slice(0, 400)}`);
  const buttons = () => [...card.querySelectorAll<HTMLButtonElement>('button')];
  const button = (name: string) => buttons().find((node) => node.textContent === name);
  const primaries = () =>
    buttons()
      .filter((node) => node.className.includes('text-background'))
      .map((node) => node.textContent);
  return { card, button, primaries, resolveApproval };
}

it('leads a blocked Join to the Git view first, then to continuing with the current worktree', async () => {
  const onMergeInGit = vi.fn<MergeInGit>(async () => made);
  const view = await mountCard(join(), onMergeInGit);
  expect(view.card.querySelector('[role="status"]')?.textContent).toBe(
    '1 conflicting file: merge in the Git view, then continue with the current worktree.',
  );
  expect(view.primaries()).toEqual(['Merge in the Git view']);
  expect(view.button('Merge in the Git view')?.dataset.approvalAction).toBe('primary');
  await act(async () => view.button('Merge in the Git view')?.click());
  expect(onMergeInGit).toHaveBeenCalledTimes(1);
  expect(view.primaries()).toEqual(['Continue with the current worktree']);
  expect(view.button('Continue with the current worktree')?.dataset.approvalAction).toBe('primary');
  const apply = view.button('Apply to the worktree and continue');
  expect(apply?.dataset.approvalAction).toBe('route');
  expect(apply?.disabled).toBe(true);
  expect(view.resolveApproval).not.toHaveBeenCalled();
});

it('a Join card opened in a fresh page continues as its primary action when its branches already exist', async () => {
  const joinBranches = vi.fn(async () => ({
    branches: [
      ...made.map((item) => ({ ...item, splitActivationId: 'split_1' })),
      { splitActivationId: 'split_2', armIndex: 0, branch: 'corral/run_1/split_2/arm-0' },
    ],
  }));
  fixture.services = { workspaces: { joinBranches } };
  const view = await mountCard(
    join(),
    vi.fn<MergeInGit>(async () => made),
    false,
    'run_1',
  );
  expect(joinBranches).toHaveBeenCalledWith('run_1');
  expect(view.primaries()).toEqual(['Continue with the current worktree']);
  expect(view.card.textContent).toContain('corral/run_1/split_1/arm-1');
  expect(view.card.textContent).not.toContain('split_2');
});

it('leads to the Git view again once the branches made from an open card are deleted', async () => {
  let existing: typeof made = [];
  fixture.services = {
    workspaces: {
      joinBranches: async () => ({
        branches: existing.map((item) => ({ ...item, splitActivationId: 'split_1' })),
      }),
    },
  };
  const onMergeInGit = vi.fn<MergeInGit>(async () => {
    existing = made;
    window.dispatchEvent(new Event(WORKSPACE_CHANGED));
    return made;
  });
  const view = await mountCard(join(), onMergeInGit, false, 'run_1');
  expect(view.primaries()).toEqual(['Merge in the Git view']);
  await act(async () => view.button('Merge in the Git view')?.click());
  expect(view.primaries()).toEqual(['Continue with the current worktree']);
  existing = [];
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  expect(view.primaries()).toEqual(['Merge in the Git view']);
});

it('leads to the Git view again when the run has no branch for this Join', async () => {
  fixture.services = {
    workspaces: {
      joinBranches: async () => ({
        branches: [
          { splitActivationId: 'split_2', armIndex: 0, branch: 'corral/run_1/split_2/arm-0' },
        ],
      }),
    },
  };
  const view = await mountCard(
    join(),
    vi.fn<MergeInGit>(async () => made),
    false,
    'run_1',
  );
  expect(view.primaries()).toEqual(['Merge in the Git view']);
});

it('keeps apply the one primary action while the Join applies cleanly', async () => {
  const view = await mountCard(
    join({ canApply: true, mergeStatus: 'clean', mergedTreeHash: TREE, conflictFiles: [] }),
    vi.fn<MergeInGit>(async () => made),
  );
  expect(view.primaries()).toEqual(['Apply to the worktree and continue']);
});

it('continues as the primary action when there is no Git view to merge in', async () => {
  const view = await mountCard(join());
  expect(view.primaries()).toEqual(['Continue with the current worktree']);
});

it('merges one branch from its own row, and only for a branch with changes', async () => {
  const onMergeInGit = vi.fn<MergeInGit>(async () => made);
  const view = await mountCard(
    join({ arms: [arm(0, ['README.md']), arm(1, [])], conflictFiles: [] }),
    onMergeInGit,
  );
  const rowButton = (index: number) =>
    [...view.card.querySelectorAll<HTMLButtonElement>(`[data-join-arm="${index}"] button`)].find(
      (node) => node.textContent === 'Merge this branch',
    );
  expect(rowButton(1)).toBeUndefined();
  await act(async () => rowButton(0)?.click());
  expect(onMergeInGit).toHaveBeenCalledWith(
    expect.objectContaining({ approvalId: 'approval_join' }),
    0,
  );
  expect(view.resolveApproval).not.toHaveBeenCalled();
});

it('offers no branch merge on a read-only card', async () => {
  const view = await mountCard(
    join(),
    vi.fn<MergeInGit>(async () => made),
    true,
  );
  expect(view.button('Merge this branch')).toBeUndefined();
});
