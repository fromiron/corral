// @vitest-environment jsdom
import { canonicalJson, emptyProjection, type RunProjection } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ComposerActivity } from '../session/ComposerActivity.tsx';
import { ContextDetail } from './ChatWidgets.tsx';
import { type ChatWidgetModel, ChatWidgetProvider, useChatWidget } from './useChatWidgets.tsx';

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  archived: null as RunProjection | null,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../readRunView.ts', () => ({
  readRunView: async (_transport: unknown, _history: unknown, runId: string) => ({
    runId,
    projection: fixture.archived,
    snapshot: null,
    events: [],
    artifactTexts: {},
  }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href="#run" className={className}>
      {children}
    </a>
  ),
}));

const plan = {
  scope: 'execution',
  executionId: 'exec_plan',
  attemptNo: 1,
  revision: 1,
  criteriaVersionId: 'criteria_plan',
  items: [
    { id: 'read', title: 'Read the layout', status: 'completed' },
    { id: 'write', title: 'Write the change', status: 'in_progress' },
  ],
};

async function hashOf(value: unknown) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalJson(value)),
  );
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function projection(status: RunProjection['status']): Promise<RunProjection> {
  const value = emptyProjection('run_plan');
  value.status = status;
  value.executionOrder = ['exec_plan'];
  value.executions.exec_plan = {
    executionId: 'exec_plan',
    purpose: 'main',
    name: 'assistant',
    taskId: 'task_plan',
    status: status === 'running' ? 'active' : 'succeeded',
    attemptNo: 1,
    modelCallIds: [],
  } as unknown as RunProjection['executions'][string];
  value.workPlans = {
    exec_plan: {
      scope: 'execution',
      executionId: 'exec_plan',
      attemptNo: 1,
      revision: 1,
      criteriaVersionId: 'criteria_plan',
      bodyRef: 'body_plan',
      bodyHash: await hashOf(plan),
    },
  };
  return value;
}

function runStore(state: Record<string, unknown>) {
  return createStore(() => ({
    runId: null as string | null,
    projection: null as RunProjection | null,
    snapshot: null,
    events: [],
    artifactTexts: {},
    streamError: null,
    missingRunId: null,
    open: vi.fn(async () => {}),
    loadArtifact: vi.fn(async () => {}),
    ...state,
  }));
}

const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
});

let seen: ChatWidgetModel | null = null;
/** Lets reads, hashing and their state updates settle until `done` holds, or about a second. */
async function settle(done: () => boolean) {
  for (let tick = 0; tick < 100 && !done(); tick++)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
}
function Probe({ detail }: { detail: boolean }) {
  seen = useChatWidget();
  if (detail && seen) return <ContextDetail model={seen} />;
  return <ComposerActivity sessionId="session_plan" ownActive={null} onResume={vi.fn()} />;
}

async function mount(live: boolean, detail = false) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const paint = (isLive: boolean, sessionId = 'session_plan', runId = 'run_plan') =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ChatWidgetProvider
            sessionId={sessionId}
            presentationRunId={runId}
            live={isLive}
            runIds={[runId]}
          >
            <Probe detail={detail} />
          </ChatWidgetProvider>
        </IntlProvider>,
      ),
    );
  await paint(live);
  return { container, repaint: paint };
}

function services(store: ReturnType<typeof runStore>) {
  return {
    runFor: () => store,
    sessionFor: () => store,
    retainRun: () => () => {},
    transport: { getArtifactText: vi.fn(async () => null) },
    readHistory: vi.fn(),
    workspaces: undefined,
    mode: 'server',
  };
}

it('reads a stale manual compaction from the live receipt as guidance within the context detail', async () => {
  const p = await projection('running');
  p.mode = 'live';
  fixture.services = services(
    runStore({
      runId: p.runId,
      projection: p,
      sendCommand: async () => ({
        error: { code: 'TARGET_TERMINAL', reason: 'stale_attempt', message: 'TARGET_TERMINAL' },
      }),
    }),
  );
  const view = await mount(true, true);
  const request = [...view.container.querySelectorAll('button')].find((item) =>
    item.textContent?.includes(messages.RunStatus.compactRequest),
  );
  expect(request).toBeTruthy();
  await act(async () => request!.click());
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
    'The run changed. Try again.',
  );
});

it('never requests a historical plan body in the composer', async () => {
  fixture.archived = await projection('succeeded');
  // The session's store holds another run, so this ended run is read from its archive.
  fixture.services = services(runStore({ runId: 'run_other' }));
  const view = await mount(false);
  await settle(() => seen?.readState === 'ready');
  expect(seen?.readState).toBe('ready');
  expect(seen?.plan.status.state).toBe('hidden');
  expect(view.container.querySelector('[data-testid="activity-plan"]')).toBeNull();
  expect(view.container.textContent).not.toContain(messages.Widgets.planError);
  expect(
    (fixture.services.transport as { getArtifactText: unknown }).getArtifactText,
  ).not.toHaveBeenCalled();
});

it('shows the active step and drops the whole plan once the work ends', async () => {
  const running = await projection('running');
  const store = runStore({
    runId: 'run_plan',
    projection: running,
    artifactTexts: { body_plan: JSON.stringify(plan) },
  });
  fixture.services = services(store);
  const view = await mount(true);
  await settle(() => seen?.plan.status.state === 'ready');
  expect(seen?.plan.status.state).toBe('ready');
  expect(view.container.querySelector('[data-testid="activity-step"]')?.textContent).toBe(
    'Write the change',
  );
  fixture.archived = await projection('succeeded');
  await act(async () => store.setState({ runId: 'run_next', projection: null }));
  await view.repaint(false);
  const planCount = () => view.container.querySelector('[data-testid="activity-plan"]');
  await settle(() => seen?.readState === 'ready');
  expect(seen?.readState).toBe('ready');
  expect(planCount()).toBeNull();
  expect(view.container.textContent).not.toContain('Write the change');
  expect(view.container.textContent).not.toContain(messages.Widgets.planError);
});

it('never claims an old step is current while the latest plan loads', async () => {
  const running = await projection('running');
  // Bodies are read slowly: each read waits until its text is in the store.
  const store = runStore({
    runId: 'run_plan',
    projection: running,
    artifactTexts: {},
    loadArtifact: vi.fn(() => new Promise(() => {})),
  });
  fixture.services = services(store);
  await mount(true);
  // Nothing read yet: the first load says so.
  await settle(() => seen?.plan.status.state === 'loading');
  expect(seen?.plan.status.state).toBe('loading');
  await act(async () => store.setState({ artifactTexts: { body_plan: JSON.stringify(plan) } }));
  await settle(() => seen?.plan.status.state === 'ready');
  const revision = () => {
    const status = seen?.plan.status;
    return status && 'plan' in status ? status.plan.revision : null;
  };
  expect(revision()).toBe(1);
  // The next revision of the same plan, its body not read yet.
  const next = {
    ...plan,
    revision: 2,
    items: [
      { id: 'read', title: 'Read the layout', status: 'completed' },
      { id: 'write', title: 'Write the change', status: 'completed' },
    ],
  };
  const revised = structuredClone(running);
  revised.workPlans = {
    exec_plan: {
      ...(running.workPlans?.exec_plan as NonNullable<RunProjection['workPlans']>[string]),
      revision: 2,
      bodyRef: 'body_plan_2',
      bodyHash: await hashOf(next),
    },
  };
  await act(async () => store.setState({ projection: revised }));
  expect(seen?.plan.status.state).toBe('loading');
  expect(revision()).toBeNull();
  await act(async () =>
    store.setState({
      artifactTexts: { body_plan: JSON.stringify(plan), body_plan_2: JSON.stringify(next) },
    }),
  );
  await settle(() => revision() === 2);
  expect(revision()).toBe(2);
});

it('says another plan is loading rather than show the one before in its place', async () => {
  const running = await projection('running');
  const store = runStore({
    runId: 'run_plan',
    projection: running,
    artifactTexts: { body_plan: JSON.stringify(plan) },
    loadArtifact: vi.fn(() => new Promise(() => {})),
  });
  fixture.services = services(store);
  await mount(true);
  await settle(() => seen?.plan.status.state === 'ready');
  expect(seen?.plan.status.state).toBe('ready');
  // The role's next attempt writes its own plan, its body not read yet.
  const retried = structuredClone(running);
  (retried.executions.exec_plan as { attemptNo: number }).attemptNo = 2;
  retried.workPlans = {
    exec_plan: {
      ...(running.workPlans?.exec_plan as NonNullable<RunProjection['workPlans']>[string]),
      attemptNo: 2,
      bodyRef: 'body_plan_attempt_2',
      bodyHash: await hashOf({ ...plan, attemptNo: 2 }),
    },
  };
  await act(async () => store.setState({ projection: retried }));
  await settle(() => seen?.plan.status.state === 'loading');
  expect(seen?.plan.status.state).toBe('loading');
});

it('counts a direct conversation’s changed files, and shows none where nothing was kept to compare', async () => {
  const { ApiError } = await import('@corral/client');
  fixture.archived = await projection('succeeded');
  const worktree = vi.fn(async () => null);
  const changes = vi.fn(async () => ({
    from: 'a',
    to: 'b',
    unavailable: null,
    files: [{ path: 'src/direct.ts', additions: 2, deletions: 1 }],
  }));
  fixture.services = {
    ...services(runStore({})),
    workspaces: { worktree, changes },
  };
  await mount(false);
  await settle(() => seen?.changeFiles === 1);
  expect(changes).toHaveBeenCalledWith('session_plan', { kind: 'run', runId: 'run_plan' });
  expect(changes).toHaveBeenCalledTimes(1);
  expect(worktree).not.toHaveBeenCalled();
  expect(seen).toMatchObject({
    live: false,
    changeFiles: 1,
    changesLabel: 'fixed',
    changeAdditions: 2,
    changeDeletions: 1,
  });
  expect(seen?.chips).toContain('changes');

  const noWorkspace = vi.fn(async () => ({
    from: null,
    to: null,
    unavailable: 'no_workspace',
    files: [],
  }));
  fixture.services = { ...services(runStore({})), workspaces: { worktree, changes: noWorkspace } };
  await mount(false);
  await settle(() => noWorkspace.mock.calls.length > 0 && seen?.changesLabel === null);
  expect(seen?.chips).not.toContain('changes');

  const absent = vi.fn(async () =>
    Promise.reject(new ApiError(404, 'TARGET_NOT_FOUND', 'No worktree')),
  );
  fixture.services = { ...services(runStore({})), workspaces: { worktree, changes: absent } };
  await mount(false);
  await settle(() => absent.mock.calls.length > 0 && seen?.changesLabel === null);
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(seen?.changesLabel).toBeNull();
  expect(seen?.chips).not.toContain('changes');
});

it('drops the previous files on a run switch and ignores late reads after a session switch', async () => {
  const response = (path: string) => ({
    files: [{ path, status: 'added', additions: 2, deletions: 0 }],
    unavailable: null,
  });
  const late = Promise.withResolvers<ReturnType<typeof response>>();
  const changes = async (sessionId: string, { runId }: { runId: string }) =>
    sessionId === 'session_next'
      ? response('current.md')
      : runId === 'run_next'
        ? late.promise
        : response('old.md');
  fixture.archived = null;
  fixture.services = { ...services(runStore({})), workspaces: { changes } };
  const view = await mount(false);
  expect(seen?.changeRows).toMatchObject([{ path: 'old.md' }]);
  await view.repaint(false, 'session_plan', 'run_next');
  expect(seen?.changeRows).toEqual([]);
  await view.repaint(false, 'session_next', 'run_new');
  await act(async () => late.resolve(response('late.md')));
  expect(seen?.changeRows).toMatchObject([{ path: 'current.md' }]);
});
