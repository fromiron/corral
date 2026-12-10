// @vitest-environment jsdom
import type { PortCandidate } from '@corral/contracts';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { type PreviewTabs, PreviewTabsContext } from './browser/previewTabs.tsx';
import { type LivePreviews, LivePreviewsContext } from './livePreviews.tsx';
import { ServicePreview } from './ServicePreview.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  tabs: null as PreviewTabs | null,
  previews: null as LivePreviews | null,
  hide: () => {},
  desktop: null as { openPreview: (...args: unknown[]) => Promise<void> } | null,
  workspaces: {
    commands: vi.fn(async () => [] as unknown[]),
    tasks: vi.fn(async () => ({ tasks: [] as unknown[] })),
    startPreview: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
    stopPreview: vi.fn(async () => {}),
  },
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../desktop.tsx', () => ({
  get previewDesktop() {
    return fixture.desktop;
  },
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
  fixture.workspaces.commands.mockResolvedValue([]);
  fixture.desktop = null;
  fixture.tabs = null;
  fixture.previews = null;
  fixture.workspaces.stopPreview.mockClear();
  fixture.workspaces.startPreview.mockReset();
});
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

/** The pane, which `fixture.hide()` takes away as closing the 작업 tab does. */
function Host() {
  const [shown, setShown] = useState(true);
  fixture.hide = () => setShown(false);
  return (
    <LivePreviewsContext.Provider value={fixture.previews}>
      <PreviewTabsContext.Provider value={fixture.tabs}>
        {shown ? <ServicePreview sessionId="session_a" projectId="project_a" /> : null}
      </PreviewTabsContext.Provider>
    </LivePreviewsContext.Provider>
  );
}

async function render(url: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const session = createRoute({
    getParentRoute: () => root,
    path: '/sessions/$sessionId',
    component: Host,
  });
  const router = createRouter({
    routeTree: root.addChildren([session]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const reactRoot = createRoot(container);
  disposals.push(async () => {
    await act(async () => reactRoot.unmount());
    container.remove();
  });
  await act(async () => {
    reactRoot.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  await flush();
  return { container, router };
}
async function flush() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

// Where the desktop's browser tab is (features/browser-tab.md 여는 곳, 닫기와 떠나기).
const SERVICE = {
  leaseId: 'lease_svc',
  sessionId: 'session_a',
  runId: 'run_dev',
  operationId: 'cmd_1',
  kind: 'service',
  url: 'http://127.0.0.2:4100/lease_svc/',
  origin: 'http://127.0.0.2:4100',
  path: '/',
  state: 'ready',
  createdAt: '2026-11-18T00:00:00Z',
};
async function startService(container: HTMLElement) {
  const start = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === messages.Preview.openInteractive,
  );
  if (!start) throw new Error('no Open interactive preview');
  await act(async () => start.click());
  await flush();
}
function withCommand() {
  fixture.workspaces.commands.mockResolvedValue([
    { id: 'cmd_1', state: 'running', command: 'pnpm dev', shellId: 'sh', cwd: '.' },
  ]);
  fixture.workspaces.startPreview.mockResolvedValue({ ...SERVICE });
  fixture.services = { mode: 'server', workspaceId: 'local', workspaces: fixture.workspaces };
}

it('브라우저 탭이 있으면 시작한 서비스 미리보기를 미리보기 탭으로 열고(작업 탭이 시작한 것으로), 따로 뜨는 창과 요소 캡처는 없으며, 이 칸이 사라져도 멈추지 않는다', async () => {
  withCommand();
  const open = vi.fn(() => true);
  fixture.tabs = { open };
  fixture.desktop = { openPreview: vi.fn(async () => {}) };
  const { container } = await render('/sessions/session_a?panel=preview');
  await startService(container);

  expect(open.mock.calls).toEqual([['lease_svc', { started: true }]]);
  expect(fixture.desktop.openPreview).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain(messages.PreviewFeedback.capture);

  await act(async () => fixture.hide());
  await flush();
  expect(container.textContent).not.toContain(messages.Preview.service);
  expect(fixture.workspaces.stopPreview).not.toHaveBeenCalled();
});

it('미리보기 탭이 열리지 않았다(false) → 시작한 lease를 멈춘다', async () => {
  withCommand();
  fixture.tabs = { open: vi.fn(() => false) };
  const { container } = await render('/sessions/session_a?panel=preview');
  await startService(container);

  expect(fixture.workspaces.stopPreview).toHaveBeenCalledWith('session_a', 'lease_svc');
});

it('브라우저 탭이 없는 데스크톱에서는 따로 뜨는 창으로 열고, 이 칸이 사라지면 지금처럼 멈춘다 (반례)', async () => {
  withCommand();
  fixture.desktop = { openPreview: vi.fn(async () => {}) };
  const { container } = await render('/sessions/session_a?panel=preview');
  await startService(container);
  expect(fixture.desktop.openPreview).toHaveBeenCalledWith('session_a', 'lease_svc');

  await act(async () => fixture.hide());
  await flush();
  expect(fixture.workspaces.stopPreview).toHaveBeenCalledWith('session_a', 'lease_svc');
});

// workbench.md: a failed read shows its cause and a way to try again, never an empty list.
it('tells a failed service list apart from no service, and reads it again on Try again', async () => {
  fixture.workspaces.commands.mockRejectedValue(new Error('offline'));
  fixture.services = { mode: 'server', workspaceId: 'local', workspaces: fixture.workspaces };
  const { container } = await render('/sessions/session_a?panel=files');
  expect(container.textContent).not.toContain('No service is running');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('offline');
  fixture.workspaces.commands.mockResolvedValue([]);
  const again = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Try again',
  );
  if (!again) throw new Error('Missing Try again');
  await act(async () => again.click());
  await flush();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain('No service is running');
});

// workbench.md 서비스 포트 후보: the rows under the port input start the preview at once.
const DEV: PortCandidate = {
  id: 'candidate_dev',
  ownerKind: 'command',
  ownerId: 'cmd_1',
  ownerLabel: 'Run #1',
  port: 5173,
  copyGeneration: 3,
  observedAt: '2026-12-08T00:00:00.000Z',
};
const TERMINAL: PortCandidate = {
  id: 'candidate_terminal',
  ownerKind: 'terminal',
  ownerId: 'terminal_1',
  ownerLabel: 'Terminal 1',
  port: 3000,
  copyGeneration: 3,
  observedAt: '2026-12-08T00:00:00.000Z',
};
function withCandidates(candidates: PortCandidate[]) {
  fixture.previews = {
    sessionId: 'session_a',
    state: 'ready',
    leases: [],
    candidates,
    runIds: [],
    open: () => {},
    retry: () => {},
  };
}
const candidateRow = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

it('a port row under the port input fills the port and opens the preview from that candidate', async () => {
  withCommand();
  withCandidates([DEV, TERMINAL]);
  const open = vi.fn(() => true);
  fixture.tabs = { open };
  const { container } = await render('/sessions/session_a?panel=preview');
  const list = container.querySelector(`ul[aria-label="${messages.Preview.candidates}"]`);
  expect(list?.querySelectorAll('button')).toHaveLength(2);
  expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('5173');
  await act(async () => candidateRow(container, 'localhost:3000 · Terminal 1')?.click());
  await flush();
  expect(fixture.workspaces.startPreview).toHaveBeenCalledWith('session_a', {
    candidateId: 'candidate_terminal',
    ownerKind: 'terminal',
    copyGeneration: 3,
  });
  expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('3000');
  expect(open.mock.calls).toEqual([['lease_svc', { started: true }]]);
});

it('starts the port input at the one detected port and keeps what the person types over it', async () => {
  withCommand();
  withCandidates([TERMINAL]);
  fixture.tabs = { open: vi.fn(() => true) };
  const { container } = await render('/sessions/session_a?panel=preview');
  const input = container.querySelector<HTMLInputElement>('input[type="number"]');
  expect(input?.value).toBe('3000');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '4321');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
  expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('4321');
});

it('with only a terminal’s port and no running command, shows the section and its rows, not “no service”', async () => {
  fixture.services = { mode: 'server', workspaceId: 'local', workspaces: fixture.workspaces };
  withCandidates([TERMINAL]);
  fixture.tabs = { open: vi.fn(() => true) };
  const { container } = await render('/sessions/session_a?panel=preview');
  expect(container.textContent).not.toContain(messages.Preview.noService);
  expect(container.textContent).toContain(messages.Preview.service);
  expect(candidateRow(container, 'localhost:3000 · Terminal 1')).not.toBeNull();
});

it('shows no port rows where the pane says previews open in the desktop app', async () => {
  withCommand();
  withCandidates([DEV, TERMINAL]);
  const { container } = await render('/sessions/session_a?panel=preview');
  expect(container.textContent).toContain(messages.Preview.desktopOnly);
  expect(container.textContent).not.toContain('localhost:');
});
