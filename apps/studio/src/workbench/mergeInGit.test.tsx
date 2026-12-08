// @vitest-environment jsdom
import type { ApprovalView } from '@corral/core';
import type { MergeInGit } from '@corral/react/components';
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
import { expect, it, vi } from 'vitest';
import { useMergeInGit } from './mergeInGit.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

it('makes the Join’s branches once and opens the session’s Git view, deciding nothing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const materializeJoinBranches = vi.fn(async () => ({
    branches: [{ armIndex: 0, branch: 'corral/run_1/split_1/arm-0' }],
  }));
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
  const approval = {
    approvalId: 'approval_join',
    joinWorktrees: { splitActivationId: 'split_1' },
  } as ApprovalView;
  let branches: unknown;
  await act(async () => {
    branches = await handler?.(approval);
  });
  expect(materializeJoinBranches).toHaveBeenCalledTimes(1);
  expect(materializeJoinBranches).toHaveBeenCalledWith('run_1', 'split_1');
  expect(branches).toEqual([{ armIndex: 0, branch: 'corral/run_1/split_1/arm-0' }]);
  expect(router.state.location.pathname).toBe('/sessions/session_1');
  expect(router.state.location.search).toEqual({ panel: 'git' });
  await act(async () => reactRoot.unmount());
  vi.unstubAllGlobals();
});
