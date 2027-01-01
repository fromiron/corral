// @vitest-environment jsdom
import type { NeedsYouItem } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import type { ToastMessage } from '@corral/react/components';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { CompletionTarget } from './notifications.ts';
import { changePreferences } from './preferences.ts';
import { watchRunList } from './runList.ts';
import { resultBundle } from './runResult.fixture.ts';
import { heldReview } from './runReview.ts';
import { useCorralSidebar } from './Sidebar.tsx';
import { sessionListState, uncertainSessionTerminal } from './sessionList.ts';
import { useConversationVisit } from './useConversationSignals.ts';

const fixture = vi.hoisted(() => ({
  href: '/projects/default',
  allInbox: vi.fn(),
  inbox: vi.fn(),
  stop: vi.fn(),
  desktop: {
    notify: vi.fn(async (_title: string, _body: string, _target?: unknown) => {}),
    badge: vi.fn(async (_count: number) => {}),
  },
}));
vi.mock('../desktop.tsx', () => ({ desktop: fixture.desktop }));
const otherSession = {
  sessionId: 'other_session',
  projectId: 'other',
  title: 'Terminal only',
  revision: 1,
  entries: [],
  archivedAt: null,
} as unknown as WorkSession;
const services = {
  transport: { listRuns: vi.fn(async (): Promise<RunSummary[]> => []) },
  repository: {
    list: vi.fn(async () => []),
    listProjects: vi.fn(async () => [
      { projectId: 'default', archivedAt: null },
      { projectId: 'other', archivedAt: null },
    ]),
    listSessions: vi.fn(async (projectId: string) => (projectId === 'other' ? [otherSession] : [])),
  },
  workspaces: { inbox: fixture.inbox, allInbox: fixture.allInbox },
  terminals: { stop: fixture.stop },
};
/** A workspace client of its own, so no read is shared with the test before. */
const freshInbox = () => {
  services.workspaces = { inbox: fixture.inbox, allInbox: fixture.allInbox };
};
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.mock('../projects.ts', async (original) => ({
  ...(await original<typeof import('../projects.ts')>()),
  useCurrentProject: () => 'default',
}));
const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { href: fixture.href, pathname: fixture.href.split('?')[0] } }),
}));

it('reuses conversations while navigating and updates on new runs and focus', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  freshInbox();
  fixture.allInbox.mockResolvedValue([]);
  const list = services.repository.listSessions;
  const container = document.createElement('div');
  const root = createRoot(container);
  function View() {
    const sidebar = useCorralSidebar();
    return <p>{sidebar.error ?? sidebar.sessions.map((session) => session.title).join(',')}</p>;
  }
  const visit = async (href: string) => {
    fixture.href = href;
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
  };
  try {
    await visit('/sessions/other_session?panel=changes&review=true&file=first.ts');
    expect(container.textContent).toBe('Terminal only');
    list.mockClear();
    await visit('/sessions/other_session?panel=changes&review=true&file=second.ts');
    await visit('/sessions/next');
    const runList = watchRunList(services.transport, async () => {});
    try {
      await act(async () => runList.listOwn());
      expect(list).not.toHaveBeenCalled();
    } finally {
      runList.dispose();
    }
    list
      .mockImplementationOnce(async () => [])
      .mockImplementationOnce(async () => [{ ...otherSession, title: 'New run' }]);
    const runs: RunSummary[] = [
      {
        runId: 'run',
        status: 'running',
        requestId: 'run',
        round: 1,
        sessionId: otherSession.sessionId,
        projectId: otherSession.projectId,
        startedAt: '2026-12-12T00:00:00.000Z',
      },
    ];
    services.transport.listRuns.mockResolvedValueOnce(runs).mockResolvedValueOnce(runs);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(container.textContent).toBe('New run');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(container.textContent).toBe('Terminal only');
  } finally {
    await act(async () => root.unmount());
    fixture.href = '/projects/default';
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('updates visits without reloading all projects and keeps fresh run state if the sidebar read fails', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  freshInbox();
  fixture.allInbox.mockResolvedValue([]);
  const openedAt = '2026-12-12T00:00:00.000Z';
  let state = {
    openedAt: null as string | null,
    seenRunId: null as string | null,
    latestRunId: 'last',
    unread: true,
  };
  let offline = false;
  let revision = 1;
  const api = {
    ...services.workspaces,
    async sessionSidebar() {
      if (offline) throw new Error('Unavailable');
      return [
        { sessionId: otherSession.sessionId, revision, readState: state, checksFailed: true },
      ];
    },
    async markSessionOpened() {
      state = { ...state, openedAt, seenRunId: 'last', unread: false };
      return state;
    },
  };
  services.workspaces = api;
  const originalList = services.repository.listSessions.getMockImplementation();
  services.repository.listSessions.mockImplementation(async (id) =>
    id === 'other' ? [{ ...otherSession, readState: state }] : [],
  );
  const container = document.createElement('div');
  const root = createRoot(container);
  function View() {
    const sidebar = useCorralSidebar();
    const visit = useConversationVisit(api, otherSession.sessionId);
    const read = sidebar.sessions[0]?.readState;
    return (
      <button
        type="button"
        data-failed-run={sidebar.failedChecks?.get(otherSession.sessionId)}
        onClick={() => visit('last')}
      >
        {read?.unread ? 'Unread' : read?.openedAt}
      </button>
    );
  }
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    expect(container.textContent).toBe('Unread');
    expect(container.querySelector('button')?.dataset.failedRun).toBe('last');
    services.repository.listSessions.mockClear();
    await act(async () => container.querySelector('button')?.click());
    expect(container.textContent).toBe(openedAt);
    expect(services.repository.listSessions).not.toHaveBeenCalled();
    revision++;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(container.querySelector('button')?.dataset.failedRun).toBeUndefined();
    offline = true;
    state = { ...state, latestRunId: 'next', unread: true };
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(container.textContent).toBe('Unread');
    expect(container.querySelector('button')?.dataset.failedRun).toBeUndefined();
  } finally {
    vi.useRealTimers();
    await act(async () => root.unmount());
    if (originalList) services.repository.listSessions.mockImplementation(originalList);
    freshInbox();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('marks another project’s terminal-only session from the one read across projects', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  freshInbox();
  const terminal: NeedsYouItem = {
    projectId: 'other',
    kind: 'uncertain_terminal',
    sessionId: 'other_session',
    sessionTitle: 'Terminal only',
    terminalId: 'other_terminal',
    runId: null,
    detail: null,
  };
  fixture.allInbox.mockResolvedValue([terminal]);
  fixture.inbox.mockClear();
  function View() {
    const model = useCorralSidebar();
    const other = model.sessions.find((session) => session.sessionId === 'other_session');
    return (
      <p>
        {other
          ? `${sessionListState(other, model.runs, model.terminalAttention)}:${uncertainSessionTerminal(other.sessionId, model.terminalAttention) ?? ''}`
          : 'loading'}
      </p>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    expect(container.textContent).toBe('attention:other_terminal');
    expect(fixture.allInbox).toHaveBeenCalledWith();
    expect(fixture.inbox).not.toHaveBeenCalled();
    fixture.allInbox.mockResolvedValue([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(container.textContent).toBe('empty:');
    expect(fixture.stop).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

// desktop-contract.md 알림: the app's first inbox read notifies nothing already waiting; a target
// seen for the first time later does, once. The badge counts every project's items.
it('notifies no item that was waiting at the first read, and a new one once', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  changePreferences({ notify: true });
  freshInbox();
  const item = (runId: string): NeedsYouItem => ({
    projectId: 'other',
    kind: 'decision',
    sessionId: 'other_session',
    sessionTitle: 'Terminal only',
    runId,
    detail: null,
  });
  fixture.allInbox.mockResolvedValue([item('run_waiting')]);
  fixture.desktop.notify.mockClear();
  fixture.desktop.badge.mockClear();
  function View() {
    useCorralSidebar();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    expect(fixture.allInbox).toHaveBeenCalled();
    expect(fixture.desktop.badge).toHaveBeenLastCalledWith(1);
    expect(fixture.desktop.notify).not.toHaveBeenCalled();
    fixture.allInbox.mockResolvedValue([item('run_waiting'), item('run_new')]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fixture.desktop.badge).toHaveBeenLastCalledWith(2);
    expect(fixture.desktop.notify).toHaveBeenCalledTimes(1);
    expect(fixture.desktop.notify.mock.calls[0]?.[1]).toBe('2 items need you.');
    expect(fixture.desktop.notify.mock.calls[0]?.[2]).toMatchObject({ runId: 'run_new' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fixture.desktop.notify).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it('presents new completion facts once from the mounted sidebar and opens their conversation outside the inbox', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const fact = {
    sessionId: otherSession.sessionId,
    runId: 'run_finished',
    outcome: 'failed',
  } as const;
  let cursor = 'before';
  const runCompletions = vi.fn(async (after?: string) => ({
    mode: 'notifications',
    cursor,
    facts: after === 'before' && cursor === 'done' ? [fact] : [],
  }));
  const settings = {
    runNotificationSettings: async () => ({ mode: 'notifications', revision: 1 }),
    runCompletions,
  };
  const listener =
    vi.fn<(target: { kind: 'completion'; sessionId: string; runId: string }) => void>();
  const bridge = {
    onNotification: (callback: typeof listener) => {
      listener.mockImplementation(callback);
      return () => listener.mockReset();
    },
  };
  freshInbox();
  Object.assign(services.workspaces, settings);
  Object.assign(services.repository, { getSession: async () => otherSession });
  Object.assign(fixture.desktop, bridge);
  fixture.allInbox.mockResolvedValue([]);
  fixture.inbox.mockResolvedValue([]);
  fixture.desktop.notify.mockClear();
  navigate.mockClear();
  function View() {
    useCorralSidebar();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    expect(fixture.desktop.notify).not.toHaveBeenCalled();
    cursor = 'done';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const target = { kind: 'completion' as const, sessionId: fact.sessionId, runId: fact.runId };
    expect(fixture.desktop.notify.mock.calls).toEqual([['Run failed', otherSession.title, target]]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(fixture.desktop.notify).toHaveBeenCalledTimes(1);
    const inboxCount = fixture.inbox.mock.calls.length;
    await act(async () => listener(target));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/sessions/other_session' }),
    );
    expect(fixture.inbox.mock.calls.length).toBe(inboxCount);
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(services.repository, 'getSession');
    for (const key of Object.keys(settings)) Reflect.deleteProperty(services.workspaces, key);
    Reflect.deleteProperty(fixture.desktop, 'onNotification');
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it('opens only the most recently activated completion and keeps its evidence out of history and IPC', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  changePreferences({ inAppNotifications: true });
  const { sessionId, projectId } = otherSession;
  const target = {
    kind: 'completion',
    sessionId,
    runId: 'finished',
    destination: 'brief',
  } as const;
  const bundle = (runId: string) =>
    resultBundle({
      runId,
      sessionId,
      target: { sessionId, projectId, hostId: 'host', bindingId: 'binding', copyGeneration: 1 },
    });
  const slow = Promise.withResolvers<ReturnType<typeof bundle>>();
  const runResultBundle = vi.fn(async (_session: string, id: string) =>
    id === 'slow' ? slow.promise : bundle(id),
  );
  let cursor = 'before';
  const listener = vi.fn<(target: CompletionTarget) => void>();
  freshInbox();
  Object.assign(services.workspaces, {
    runResultBundle,
    runNotificationSettings: async () => ({ mode: 'notifications', revision: 1 }),
    runCompletions: async (after?: string) => {
      const facts =
        after && after !== cursor
          ? [{ sessionId, runId: cursor, outcome: 'succeeded', destination: 'brief' }]
          : [];
      return { mode: 'notifications', cursor, facts, inAppFacts: facts };
    },
  });
  Object.assign(services.repository, { getSession: async () => otherSession });
  Object.assign(fixture.desktop, {
    onNotification: (callback: typeof listener) => {
      listener.mockImplementation(callback);
      return () => listener.mockReset();
    },
  });
  fixture.allInbox.mockResolvedValue([]);
  fixture.desktop.notify.mockClear();
  navigate.mockClear();
  const messages: ToastMessage[] = [];
  function View() {
    useCorralSidebar((message) => messages.push(message));
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    cursor = 'finished';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(fixture.desktop.notify.mock.calls).toEqual([
      ['Run finished', otherSession.title, target],
    ]);
    focus.mockReturnValue(true);
    cursor = 'other';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(messages).toMatchObject([{ actionLabel: 'View Brief' }]);
    expect(runResultBundle).not.toHaveBeenCalled();
    await act(async () => listener({ ...target, runId: 'slow' }));
    await act(async () => listener(target));
    expect(navigate).toHaveBeenCalledTimes(1);
    const first = navigate.mock.lastCall?.[0];
    expect(first).toEqual({
      href: '/sessions/other_session?panel=changes&review=true&scope=run&runId=finished',
      state: { corralEntry: 'outside', corralReviewOpening: expect.any(String) },
    });
    expect(heldReview(first.state, sessionId)).toMatchObject({ runId: 'finished', evidence: true });
    const [other] = messages;
    if (!other) throw new Error('Missing in-app completion');
    await act(async () => other.onAction());
    const second = navigate.mock.lastCall?.[0];
    expect(second).toEqual({
      href: '/sessions/other_session?panel=changes&review=true&scope=run&runId=other',
      state: { corralReviewOpening: expect.any(String) },
    });
    expect(second.state.corralReviewOpening).not.toBe(first.state.corralReviewOpening);
    await act(async () => slow.resolve(bundle('slow')));
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(heldReview(second.state, sessionId)).toMatchObject({ runId: 'other', evidence: true });
    expect(heldReview(first.state, sessionId)).toBeUndefined();
    runResultBundle.mockRejectedValueOnce(new Error('gone'));
    await act(async () => listener(target));
    expect(navigate).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    freshInbox();
    Reflect.deleteProperty(services.repository, 'getSession');
    Reflect.deleteProperty(fixture.desktop, 'onNotification');
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it('baselines every successful global inbox read and filters all additions before limiting foreground alerts', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  freshInbox();
  changePreferences({ notify: true, inAppNotifications: true });
  const item = (runId: string): NeedsYouItem => ({
    projectId: 'other',
    kind: 'decision',
    sessionId: otherSession.sessionId,
    sessionTitle: 'Private prompt',
    runId,
    detail: 'Private error or response',
  });
  fixture.href = '/sessions/current/review';
  fixture.allInbox.mockResolvedValue([item('initial')]);
  fixture.desktop.notify.mockClear();
  navigate.mockClear();
  const getSession = vi.fn(async (): Promise<WorkSession | null> => otherSession);
  Object.assign(services.repository, { getSession });
  const messages: ToastMessage[] = [];
  function View() {
    useCorralSidebar((toast) => messages.push(toast));
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const poll = async (items: NeedsYouItem[]) => {
    fixture.allInbox.mockResolvedValue(items);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
  };
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <View />
        </IntlProvider>,
      ),
    );
    expect(messages).toEqual([]);
    const current = { ...item('current'), sessionId: 'current' };
    await poll([current, item('second')]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'attention',
      title: 'Needs you',
      description: 'Terminal only',
    });
    expect(JSON.stringify(messages)).not.toContain('Private');
    fixture.allInbox.mockRejectedValueOnce(new Error('temporary'));
    await poll([]);
    await poll([current, item('second')]);
    expect(messages).toHaveLength(1);
    await poll([current, item('replacement')]);
    expect(messages).toHaveLength(2);
    fixture.inbox.mockResolvedValue([item('replacement')]);
    await messages[1]!.onAction();
    expect(navigate.mock.calls).toEqual([
      [{ href: '/sessions/other_session?panel=run&view=run&run=replacement&respond=true' }],
    ]);
    navigate.mockClear();
    fixture.href = '/inbox';
    await poll([item('inbox')]);
    fixture.href = '/issues';
    await poll([item('inbox')]);
    document.body.append(dialog);
    await poll([item('modal')]);
    dialog.remove();
    await poll([item('modal')]);
    changePreferences({ inAppNotifications: false });
    await poll([item('disabled')]);
    const late = Promise.withResolvers<NeedsYouItem[]>();
    fixture.allInbox.mockReturnValueOnce(late.promise);
    await poll([]);
    changePreferences({ inAppNotifications: true });
    await act(async () => late.resolve([item('disabled')]));
    await poll([item('between')]);
    await poll([item('between')]);
    expect(messages).toHaveLength(2);
    expect(fixture.desktop.notify).not.toHaveBeenCalled();
    visibility.mockReturnValue('hidden');
    await poll([item('hidden')]);
    visibility.mockReturnValue('visible');
    focus.mockReturnValue(false);
    await poll([item('blurred')]);
    focus.mockReturnValue(true);
    await poll([item('blurred')]);
    expect(fixture.desktop.notify).toHaveBeenCalledTimes(2);
    expect(messages).toHaveLength(2);
    fixture.href = '/library/skills';
    const terminal = {
      ...item(''),
      kind: 'uncertain_terminal' as const,
      runId: null,
      terminalId: 'first',
    };
    await poll([terminal, terminal]);
    expect(messages).toHaveLength(3);
    fixture.inbox.mockResolvedValue([{ ...terminal, terminalId: 'other' }]);
    await messages[2]!.onAction();
    getSession
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...otherSession, archivedAt: 'now' });
    await messages[1]!.onAction();
    await messages[1]!.onAction();
    expect(navigate).not.toHaveBeenCalled();
    await poll(['a', 'b', 'c', 'd', 'e'].map(item));
    expect(messages).toHaveLength(6);
  } finally {
    dialog.remove();
    await act(async () => root.unmount());
    Reflect.deleteProperty(services.repository, 'getSession');
    fixture.href = '/projects/default';
    changePreferences({ notify: false, inAppNotifications: true });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
