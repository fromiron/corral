// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  RunCompletionFact,
  RunNotificationMode,
  RunNotificationSettings,
} from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useRunNotifications, useSessionSettle } from './useConversationSignals.ts';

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
