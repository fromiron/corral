import { type Presence, projectionPresence } from '@corral/react';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';

const NONE: ReadonlyMap<string, Presence> = new Map();

export function useLiveRunPresences(runIds: readonly string[]): ReadonlyMap<string, Presence> {
  const { liveRun, watchRuns } = useServices();
  const key = runIds.join(',');
  const last = useRef({ text: '', presences: NONE });
  const subscribe = useCallback(
    (notify: () => void) => {
      let stops: (() => void)[] = [];
      const follow = () => {
        for (const stop of stops) stop();
        stops = (key ? key.split(',') : []).flatMap((runId) => {
          const store = liveRun?.(runId);
          return store ? [store.subscribe(notify)] : [];
        });
      };
      follow();
      const unwatch = watchRuns?.(() => {
        follow();
        notify();
      });
      return () => {
        unwatch?.();
        for (const stop of stops) stop();
      };
    },
    [key, liveRun, watchRuns],
  );
  const snapshot = useCallback(() => {
    const presences = new Map<string, Presence>();
    for (const runId of key ? key.split(',') : []) {
      const state = liveRun?.(runId)?.getState();
      if (state?.projection?.runId === runId)
        presences.set(runId, projectionPresence(state.projection, state.events));
    }
    const text = [...presences]
      .map(([runId, presence]) => [runId, presence.kind, presence.need, presence.detail].join('/'))
      .join('|');
    if (text !== last.current.text) last.current = { text, presences };
    return last.current.presences;
  }, [key, liveRun]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
