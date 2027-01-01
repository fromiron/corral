// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  RunCompletionFact,
  RunNotificationMode,
  RunNotificationSettings,
} from '@corral/contracts';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { changePreferences } from './preferences.ts';
import {
  useRunNotifications,
  useSessionSettle,
  useViewingConversation,
} from './useConversationSignals.ts';

it('resumes a cached conversation but avoids repainting a departing conversation on document navigation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const container = document.createElement('div');
  const root = createRoot(container);
  let commits = 0;
  function Conversation() {
    return useViewingConversation() ? 'foreground' : 'background';
  }
  const hide = (persisted: boolean) =>
    act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
  try {
    await act(async () =>
      root.render(
        <Profiler id="conversation" onRender={() => commits++}>
          <Conversation />
        </Profiler>,
      ),
    );
    expect(container.textContent).toBe('foreground');
    await hide(true);
    expect(container.textContent).toBe('background');
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(container.textContent).toBe('foreground');
    const lastVisible = commits;
    await hide(false);
    expect(commits).toBe(lastVisible);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('delivers each new completion once after the initial read and exposes the current mode after a stale settings save', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const facts: RunCompletionFact[] = [],
    received: RunCompletionFact[] = [];
  let settings: RunNotificationSettings = { mode: 'off', revision: 0 };
  const api = {
    runNotificationSettings: async () => settings,
    setRunNotificationMode: async (mode: RunNotificationMode, revision: number) => {
      if (revision !== settings.revision)
        throw new ApiError(409, 'REVISION_CONFLICT', 'stale setting');
      settings = { mode, revision: revision + 1 };
      return settings;
    },
    runCompletions: async (after?: string) => ({
      mode: settings.mode,
      cursor: String(facts.length),
      facts: after === undefined || settings.mode === 'off' ? [] : facts.slice(Number(after)),
    }),
  };
  let model!: ReturnType<typeof useRunNotifications>;
  function Observer() {
    model = useRunNotifications(api, (fact) => received.push(fact));
    return null;
  }
  try {
    facts.push({ sessionId: 'before', runId: 'past', outcome: 'succeeded' });
    await act(async () => root.render(<Observer />));
    expect(received).toEqual([]);
    expect(model.settings).toEqual({ mode: 'off', revision: 0 });
    await act(async () => {
      await model.save('notifications');
    });
    const finish = { sessionId: 'one', runId: 'success', outcome: 'succeeded' } as const;
    const failure = { sessionId: 'two', runId: 'failure', outcome: 'failed' } as const;
    facts.push(finish, failure);
    await act(async () => model.refresh());
    await act(async () => model.refresh());
    expect(received).toEqual([finish, failure]);
    settings = { mode: 'sound', revision: 2 };
    await act(async () => {
      await expect(model.save('off')).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    });
    expect(model.settings).toEqual(settings);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps undo with its conversation across a row remount and drops a stale or already used undo', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  let revision = 1,
    currentId = 'one';
  const api = {
    settleSession: async () => ({ settled: true, undoRevision: ++revision }),
    undoSessionSettle: async (id: string, expected: number) => {
      if (id !== currentId || expected !== revision)
        throw new ApiError(409, 'REVISION_CONFLICT', 'undo unavailable');
      return { revision: ++revision, triage: null };
    },
  };
  let model!: ReturnType<typeof useSessionSettle>;
  function Row({ id, rev }: { id: string; rev: number }) {
    model = useSessionSettle(api, id, rev);
    return null;
  }
  try {
    await act(async () => root.render(<Row id="one" rev={1} />));
    await act(async () => {
      await model.settle();
    });
    expect(model.undoRevision).toBe(2);
    await act(async () => root.render(<Row key="two" id="two" rev={1} />));
    expect(model.undoRevision).toBeNull();
    await act(async () => root.render(<Row key="one" id="one" rev={2} />));
    await act(async () => {
      expect(await model.undo()).toMatchObject({ triage: null, revision: 3 });
    });
    expect(model.undoRevision).toBeNull();
    await act(async () => root.render(<Row id="one" rev={3} />));
    await act(async () => {
      await model.settle();
    });
    currentId = 'different';
    await act(async () => {
      await expect(model.undo()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    });
    expect(model.undoRevision).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps the title undo revision through transport errors until the server accepts it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const api = {
    settleSession: async () => ({ settled: true, undoRevision: 2 }),
    undoSessionSettle: vi.fn(async (_id: string, revision: number) => ({
      revision: revision + 1,
      triage: null,
    })),
  };
  let model!: ReturnType<typeof useSessionSettle>;
  function Title() {
    model = useSessionSettle(api, 'one', 1, true, 'title');
    return null;
  }
  try {
    await act(async () => root.render(<Title />));
    await act(async () => {
      await model.settle();
    });
    for (const error of [
      new DOMException('Aborted', 'AbortError'),
      new TypeError('Failed to fetch'),
      new ApiError(503, 'STORAGE_UNAVAILABLE', 'restarting'),
    ]) {
      api.undoSessionSettle.mockRejectedValueOnce(error);
      await act(async () => {
        await expect(model.undo()).rejects.toBe(error);
      });
      expect(model.undoRevision).toBe(2);
    }
    await act(async () => {
      expect(await model.undo()).toEqual({ revision: 3, triage: null });
    });
    expect(model.undoRevision).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('merges both feeds once per session and run or round, with an independent baseline after re-enabling toasts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const delivered = vi.fn();
  const run = { sessionId: 'one', runId: 'same', outcome: 'succeeded' } as const;
  const other = { ...run, sessionId: 'two' };
  const round = { sessionId: 'one', runId: null, roundId: 'same', outcome: 'failed' } as const;
  const page = {
    mode: 'sound' as const,
    cursor: 'initial',
    facts: [] as RunCompletionFact[],
    inAppFacts: [] as RunCompletionFact[],
  };
  const api = {
    runNotificationSettings: async () => ({ mode: page.mode, revision: 1 }),
    setRunNotificationMode: vi.fn(),
    runCompletions: vi.fn(async (_after?: string, _options?: { inApp?: boolean }) => ({ ...page })),
  };
  let model!: ReturnType<typeof useRunNotifications>;
  function Observer() {
    model = useRunNotifications(api, delivered);
    useRunNotifications(api);
    return null;
  }
  const refresh = () => act(async () => model.refresh());
  try {
    await act(async () => root.render(<Observer />));
    expect(api.runCompletions.mock.calls).toEqual([[undefined, { inApp: true }]]);
    Object.assign(page, {
      cursor: 'same-time',
      facts: [run, other],
      inAppFacts: [run, run, round],
    });
    await refresh();
    await refresh();
    expect(delivered.mock.calls).toEqual([
      [run, { mode: 'sound', inApp: true }],
      [other, { mode: 'sound', inApp: false }],
      [round, { mode: 'off', inApp: true }],
    ]);
    delivered.mockClear();
    changePreferences({ inAppNotifications: false });
    const skipped = { ...run, runId: 'between' };
    Object.assign(page, { cursor: 'next', facts: [skipped], inAppFacts: [skipped] });
    changePreferences({ inAppNotifications: true });
    api.runCompletions.mockRejectedValueOnce(new Error('offline'));
    await refresh();
    await refresh();
    expect(api.runCompletions).toHaveBeenLastCalledWith('same-time', { inApp: true });
    expect(delivered.mock.calls).toEqual([[skipped, { mode: 'sound', inApp: false }]]);
    const fresh = { ...run, runId: 'fresh' };
    Object.assign(page, { mode: 'off', cursor: 'last', facts: [], inAppFacts: [fresh] });
    await refresh();
    expect(delivered).toHaveBeenLastCalledWith(fresh, { mode: 'off', inApp: true });
  } finally {
    changePreferences({ inAppNotifications: true });
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
