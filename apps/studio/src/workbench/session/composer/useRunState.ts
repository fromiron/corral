import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { useEffect, useMemo } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { createStore } from 'zustand/vanilla';
import { useServices } from '../../../services.tsx';
import { mainReceiver } from '../../composerIntent.ts';

/**
 * `ready` is false until that projection is read, so a send never guesses the target; `ended`
 * is true once it says the run ended, which the run list may say only later.
 */
export function useMainReceiver(ownActive: RunSummary | null) {
  const { runFor, retainRun } = useServices();
  const runId = ownActive?.runId ?? null;
  const store = runId ? runFor(runId) : null;
  useEffect(() => {
    if (!runId || !store) return;
    const release = retainRun(runId);
    void store.getState().open(runId);
    return release;
  }, [store, runId, retainRun]);
  const view = useStore(
    store ?? EMPTY_STORE,
    useShallow((state) => ({
      runId: state.runId,
      projection: state.initialLoadSeq === undefined ? state.projection : null,
      failed: Boolean(state.streamError || state.missingRunId),
    })),
  );
  const current = Boolean(runId && view.runId === runId && view.projection?.runId === runId);
  const receiver = useMemo(
    () => (current && view.projection ? mainReceiver(view.projection) : null),
    [current, view.projection],
  );
  const ready = !runId || current || (view.runId === runId && view.failed);
  // The run's own record says it ended before the run list does.
  const ended = Boolean(
    current && view.projection && TERMINAL_RUN_STATUSES.has(view.projection.status),
  );
  return { receiver, ready, ended, projection: current ? view.projection : null };
}

// Read while the session has no run going: nothing to follow.
const EMPTY_STORE = createStore(() => ({
  runId: null,
  projection: null,
  streamError: null,
  missingRunId: null,
})) as unknown as RunSessionStore;
