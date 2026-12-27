// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { WorkSession } from '@corral/core';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionChangesPanel } from './SessionChangesPanel.tsx';

// docs/specs/features/paddock-setup.md 화면: the setup's state under the Changes head while it is
// not a success.

Element.prototype.getAnimations ??= () => [];
const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  binding: null as { setupCommand: string | null } | null,
}));
vi.mock('use-intl', () => {
  const say = (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}(${Object.values(values).join(',')})` : `${namespace}.${key}`;
  return {
    useTranslations: (namespace: string) =>
      Object.assign(say(namespace), {
        rich: (key: string, values: Record<string, unknown>) =>
          say(namespace)(
            key,
            Object.fromEntries(
              Object.entries(values).filter(([, value]) => typeof value !== 'function'),
            ),
          ),
      }),
  };
});
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => () => {},
  useRouterState: ({ select }: { select: (state: { location: { href: string } }) => string }) =>
    select({ location: { href: '/sessions/s1' } }),
}));
vi.mock('./documents/store.ts', () => ({
  documentStore: () => ({ getState: () => ({ documents: {} }) }),
}));
vi.mock('../pages/FilesViews.tsx', () => ({
  WorkingCopyPanel: () => null,
  useBinding: () => ({ binding: fixture.binding }),
}));
vi.mock('./CheckpointPanel.tsx', () => ({ CheckpointPanel: () => null }));
vi.mock('./GitPanel.tsx', () => ({ GitPanel: () => null }));
vi.mock('../pages/changes/ReviewPage.tsx', () => ({
  ReviewContent: ({ evidence }: { evidence?: boolean }) => (evidence ? <p>evidence</p> : null),
  Checks: () => null,
  ProofBriefPanel: () => null,
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  fixture.binding = null;
});

async function render(
  state: 'running' | 'succeeded' | 'failed',
  worktree?: () => Promise<unknown>,
  mode: 'server' | 'browser' = 'server',
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.services = {
    mode,
    workspaces: {
      worktree: vi.fn(async () => ({
        copyGeneration: 1,
        missing: false,
        setup: {
          operationId: 'setup_1',
          state,
          reason: state === 'failed' ? 'command_failed' : null,
          exitCode: state === 'running' ? null : state === 'failed' ? 1 : 0,
          startedAt: 'x',
          endedAt: state === 'running' ? null : 'y',
        },
      })),
      gitStatus: vi.fn(async () => null),
      parentMerge: vi.fn(async () => null),
      pullRequest: vi.fn(async () => ({ kind: 'read_failed' })),
    },
  };
  if (worktree) (fixture.services.workspaces as Record<string, unknown>).worktree = vi.fn(worktree);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <StrictMode>
        <SessionChangesPanel
          session={{ sessionId: 's1', projectId: 'project' } as WorkSession}
          onReviewChange={() => {}}
          onViewChange={() => {}}
        />
      </StrictMode>,
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});
  return container;
}
const statusText = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="status"]')].map((node) => node.textContent);

it('a running setup shows under the Changes head with its stop', async () => {
  const container = await render('running');
  expect(statusText(container)).toContain('Files.setupRunning');
  expect([...container.querySelectorAll('button')].map((node) => node.textContent)).toContain(
    'Files.setupStop',
  );
});

it('a failed setup shows with Run again; a succeeded one shows nothing', async () => {
  expect(statusText(await render('failed'))).toContain('Files.setupFailed');
  const quiet = await render('succeeded');
  expect(statusText(quiet)).not.toContain('Files.setupRunning');
  expect(statusText(quiet)).not.toContain('Files.setupFailed');
});

it('the demo reads and offers only what runs without a server', async () => {
  const container = await render('succeeded', async () => ({ copyGeneration: 1 }), 'browser');
  const workspaces = fixture.services.workspaces as Record<string, ReturnType<typeof vi.fn>>;
  expect(workspaces.gitStatus).not.toHaveBeenCalled();
  expect(workspaces.pullRequest).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain('evidence');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  // On a local server the same panel does show its evidence.
  expect((await render('succeeded')).textContent).toContain('evidence');
});

it('says a read only the local server can make in the screen’s words', async () => {
  const container = await render('succeeded', async () => {
    throw new ApiError(501, 'COMMAND_NOT_SUPPORTED', 'Git inspection requires the local server.', {
      reason: 'server_required',
    });
  });
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Errors.serverRequired');
  expect(alert?.textContent).not.toContain('Git inspection');
});

it('a worktree that cannot be read says why with Try again, and offers no new worktree', async () => {
  let offline = true;
  const container = await render('succeeded', async () => {
    if (offline) throw new Error('offline');
    return null;
  });
  const alert = container.querySelector('[role="alert"]');
  // Said in the screen's own words, never the thrown text.
  expect(alert?.textContent).toContain('Files.copyReadFailed(Errors.other');
  expect(alert?.textContent).not.toContain('offline');
  offline = false;
  const retry = [...container.querySelectorAll('button')].find(
    (node) => node.textContent === 'Files.retry',
  );
  await act(async () => retry?.click());
  for (let i = 0; i < 4; i++) await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

const config = (state: 'untrusted' | 'trusted' | 'absent') => ({
  state,
  diskHash: state === 'absent' ? null : 'f'.repeat(64),
  versionHash: null,
  trustedHash: state === 'trusted' ? 'f'.repeat(64) : null,
  items: [],
  trustedItems: [],
  commands: [],
  notLoaded: [],
  invalid: [],
  diffAgainstTrusted: { added: [], modified: [], removed: [] },
});

async function renderReview(
  state: 'untrusted' | 'trusted' | 'absent',
  { setupCommand = 'pnpm install', review = true } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.binding = { setupCommand };
  let status = config(state);
  const automation = {
    reviewSharedConfig: vi.fn(async () => status),
    trustReviewSharedConfig: vi.fn(async (_sessionId: string, _hash: string) => {
      status = config('trusted');
      return status;
    }),
  };
  const startSetup = vi.fn(async () => ({ operationId: 'setup_1', state: 'running' }));
  fixture.services = {
    mode: 'server',
    workspaceId: 'host',
    automation,
    workspaces: {
      worktree: vi.fn(async () => ({
        copyGeneration: 3,
        bindingId: 'binding',
        missing: false,
        setup: null,
      })),
      gitStatus: vi.fn(async () => null),
      parentMerge: vi.fn(async () => null),
      pullRequest: vi.fn(async () => ({ kind: 'read_failed' })),
      startSetup,
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const session = {
    sessionId: 's1',
    projectId: 'project',
    ...(review ? { reviewPrOrigin: { number: 128 } } : {}),
  } as WorkSession;
  await act(async () =>
    root.render(
      <SessionChangesPanel session={session} onReviewChange={() => {}} onViewChange={() => {}} />,
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => {});
  const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const press = async (label: string) => {
    await act(async () => button(label)?.click());
    await act(async () => vi.dynamicImportSettled());
  };
  return { container, automation, startSetup, button, press };
}

const target = {
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 's1',
  copyGeneration: 3,
};

it('a review session never runs its setup on its own, and runs it once the person asks', async () => {
  const f = await renderReview('trusted');
  expect(f.startSetup).not.toHaveBeenCalled();
  await f.press('Files.setupRun');
  expect(f.startSetup).toHaveBeenCalledTimes(1);
  expect(f.startSetup).toHaveBeenCalledWith('s1', {
    operationId: expect.stringMatching(/^setup_/),
    target,
  });
});

it('an untrusted pinned .corral/ opens its review first, and setup runs only after trust with the hash read', async () => {
  const f = await renderReview('untrusted');
  await f.press('Files.setupRun');
  expect(f.startSetup).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('pnpm install');
  expect(dialog?.textContent).toContain('SharedConfig.dialog.setupHint');
  expect(f.button('SharedConfig.dialog.trust')).toBeUndefined();
  await f.press('SharedConfig.dialog.trustAndRun');
  expect(f.automation.trustReviewSharedConfig).toHaveBeenCalledWith('s1', 'f'.repeat(64));
  expect(f.startSetup).toHaveBeenCalledTimes(1);
});

it('cancelling setup review or failing trust never starts the command', async () => {
  const f = await renderReview('untrusted');
  await f.press('Files.setupRun');
  await f.press('SharedConfig.dialog.cancel');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(f.automation.trustReviewSharedConfig).not.toHaveBeenCalled();
  expect(f.startSetup).not.toHaveBeenCalled();
  await f.press('Files.setupRun');
  f.automation.trustReviewSharedConfig.mockRejectedValueOnce(new Error('Trust failed'));
  await f.press('SharedConfig.dialog.trustAndRun');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Trust failed');
  expect(f.startSetup).not.toHaveBeenCalled();
});

it('keeps setup stopped when the reviewed files change while granting trust', async () => {
  const f = await renderReview('untrusted');
  await f.press('Files.setupRun');
  f.automation.trustReviewSharedConfig.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'Changed'),
  );
  f.automation.reviewSharedConfig.mockResolvedValue({
    ...config('untrusted'),
    diskHash: 'a'.repeat(64),
  });
  await f.press('SharedConfig.dialog.trustAndRun');
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
    'SharedConfig.dialog.moved',
  );
  expect(f.startSetup).not.toHaveBeenCalled();
});

it('the worktree head offers the pinned .corral/ review the original folder offers', async () => {
  const f = await renderReview('untrusted');
  await f.press('SharedConfig.review');
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('SharedConfig.dialog.hint');
  expect(dialog?.textContent).not.toContain('pnpm install');
  expect(f.button('SharedConfig.dialog.trustAndRun')).toBeUndefined();
  await f.press('SharedConfig.dialog.trust');
  expect(f.automation.trustReviewSharedConfig).toHaveBeenCalledWith('s1', 'f'.repeat(64));
  expect(f.startSetup).not.toHaveBeenCalled();
});

it.each([
  ['an ordinary session', { review: false }],
  ['a project without a setup command', { setupCommand: '' }],
])('offers no setup run in %s', async (_, options) => {
  const f = await renderReview('trusted', options);
  expect(f.button('Files.setupRun')).toBeUndefined();
});
