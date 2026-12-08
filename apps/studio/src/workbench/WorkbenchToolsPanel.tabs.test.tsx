// @vitest-environment jsdom
import type { WorkspacePreview } from '@corral/client';
import type { PortCandidate } from '@corral/contracts';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { LivePreviewsContext } from './livePreviews.tsx';
import { WorkbenchToolsPanel } from './WorkbenchToolsPanel.tsx';

Element.prototype.getAnimations ??= () => [];

const running = {
  operationId: 'task_dev',
  script: 'dev',
  command: 'vite',
  packageManager: 'pnpm' as const,
  state: 'running' as const,
  createdAt: '2026-11-10T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
};
const fixture = vi.hoisted(() => ({
  workspaces: {
    tasks: vi.fn(),
    taskOutput: vi.fn(),
    startTask: vi.fn(),
    stopTask: vi.fn(),
    commands: vi.fn(async () => []),
    worktree: vi.fn(async () => null),
    startPreview: vi.fn(),
    stopPreview: vi.fn(),
  },
}));
vi.mock('../services.tsx', () => {
  // One services object, as the app's context provides.
  const services = { mode: 'server', workspaceId: 'local', workspaces: fixture.workspaces };
  return { useServices: () => services };
});
vi.mock('@tanstack/react-router', () => ({
  Link: () => null,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { href: '/sessions/session' } }),
}));

const disposals: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  for (const mock of Object.values(fixture.workspaces)) mock.mockClear();
  fixture.workspaces.tasks.mockImplementation(async () => ({
    candidates: { packageManager: 'pnpm', scripts: [{ name: 'dev', command: 'vite' }] },
    tasks: [running],
  }));
  fixture.workspaces.taskOutput.mockImplementation(async () => ({
    text: 'ready on 5173\n',
    nextOffset: 14,
    bytes: 14,
    truncated: false,
  }));
});
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});
async function mount(
  props: Partial<ComponentProps<typeof WorkbenchToolsPanel>> = {},
  leases: WorkspacePreview[] = [],
  candidates: PortCandidate[] = [],
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <LivePreviewsContext.Provider
          value={{
            sessionId: 'session',
            state: 'ready',
            leases,
            candidates,
            runIds: ['run_one'],
            open: () => {},
            retry: () => {},
          }}
        >
          <WorkbenchToolsPanel sessionId="session" projectId="project" {...props} />
        </LivePreviewsContext.Provider>
      </IntlProvider>,
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return container;
}
// A kit tab also holds an aria-hidden copy of its label that sizes it.
const named = (item: Element | null | undefined) => {
  const copy = item?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll('[aria-hidden="true"]') ?? []) hidden.remove();
  return copy?.textContent?.trim();
};
const tab = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => named(item) === name);
const selected = (container: HTMLElement) =>
  named(container.querySelector('[role="tab"][aria-selected="true"]'));

it('splits the pane into Tasks and Preview tabs, starting on Tasks without a running preview', async () => {
  const container = await mount();
  expect(tab(container, messages.DevTasks.title)).toBeDefined();
  expect(tab(container, messages.Preview.tab)).toBeDefined();
  expect(selected(container)).toBe(messages.DevTasks.title);
});

it('switching tabs keeps a running task’s view and starts nothing again', async () => {
  const container = await mount();
  const tasks = container.querySelector('[data-testid="workbench-tasks"]');
  expect(tasks?.querySelector('[role="log"]')?.textContent).toContain('ready on 5173');
  const reads = fixture.workspaces.tasks.mock.calls.length;
  await act(async () => tab(container, messages.Preview.tab)?.click());
  expect(selected(container)).toBe(messages.Preview.tab);
  await act(async () => tab(container, messages.DevTasks.title)?.click());
  expect(selected(container)).toBe(messages.DevTasks.title);
  // The same mounted list: no remount, so no fresh read, no start and no second output stream.
  expect(container.querySelector('[data-testid="workbench-tasks"]')).toBe(tasks);
  expect(tasks?.querySelector('[role="log"]')?.textContent).toContain('ready on 5173');
  expect(fixture.workspaces.tasks.mock.calls.length).toBe(reads);
  expect(fixture.workspaces.startTask).not.toHaveBeenCalled();
  expect(fixture.workspaces.stopTask).not.toHaveBeenCalled();
  expect(fixture.workspaces.startPreview).not.toHaveBeenCalled();
});

it('stays on Tasks when only port candidates are there as the pane opens', async () => {
  const container = await mount(
    {},
    [],
    [
      {
        id: 'candidate_dev',
        ownerKind: 'task',
        ownerId: 'task_dev',
        ownerLabel: 'dev',
        port: 5173,
        copyGeneration: 1,
        observedAt: '2026-12-08T00:00:00.000Z',
      },
    ],
  );
  expect(selected(container)).toBe(messages.DevTasks.title);
  expect(fixture.workspaces.startPreview).not.toHaveBeenCalled();
});

it('starts on Preview when a preview is already running as the pane opens', async () => {
  const container = await mount({}, [runningPreview]);
  expect(selected(container)).toBe(messages.Preview.tab);
  // The tasks stay mounted behind the Preview tab.
  expect(container.querySelector('[data-testid="workbench-tasks"]')).not.toBeNull();
});

const runningPreview: WorkspacePreview = {
  leaseId: 'lease_one',
  sessionId: 'session',
  runId: 'run_one',
  kind: 'static',
  url: 'http://127.0.0.2:4100/index.html',
  origin: 'http://127.0.0.2:4100',
  path: 'index.html',
  state: 'ready',
  createdAt: '2026-11-10T00:00:00.000Z',
};

it('in the panel’s 작업 tab, shows the inner tab it is given and tells which one the person picks', async () => {
  const onViewChange = vi.fn();
  const container = await mount({ view: 'preview', onViewChange });
  expect(selected(container)).toBe(messages.Preview.tab);
  await act(async () => tab(container, messages.DevTasks.title)?.click());
  expect(onViewChange).toHaveBeenCalledWith('tasks');
  // The tab is the caller's: until it says so, 미리보기 stays in front.
  expect(selected(container)).toBe(messages.Preview.tab);
});

it('in the panel’s 작업 tab nobody has picked, tells that a running preview put 미리보기 in front', async () => {
  const onViewChange = vi.fn();
  await mount({ view: null, onViewChange }, [runningPreview]);
  expect(onViewChange).toHaveBeenCalledWith('preview');
});

it('in the panel’s 작업 tab the person picked, a running preview changes nothing (counterexample)', async () => {
  const onViewChange = vi.fn();
  const container = await mount({ view: 'tasks', onViewChange }, [runningPreview]);
  expect(onViewChange).not.toHaveBeenCalled();
  expect(selected(container)).toBe(messages.DevTasks.title);
});
