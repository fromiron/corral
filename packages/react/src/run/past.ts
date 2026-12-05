import { useMemo } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { RunDisplaySnapshot } from './display.tsx';
import {
  eventsThrough,
  historicalStreams,
  type RunHistory,
  reconstructRunHistory,
} from './history.ts';
import type { RunSessionStore, StreamText } from './session.ts';

export interface RunPast {
  history: RunHistory;
  snapshot: RunDisplaySnapshot;
}

const NO_STREAMS: Record<string, StreamText> = {};

export function useRunPast(session: RunSessionStore, atSeq: number | undefined): RunPast | null {
  const runId = useStore(session, (s) => s.runId);
  const through = useStore(session, (s) =>
    atSeq === undefined ? 0 : eventsThrough(s.events, atSeq),
  );
  const history = useMemo(
    () =>
      atSeq === undefined || !runId
        ? null
        : reconstructRunHistory(runId, session.getState().events.slice(0, through), atSeq),
    [session, runId, atSeq, through],
  );
  const streams = useStore(
    session,
    useShallow((s) => (history ? historicalStreams(history.projection, s.streams) : NO_STREAMS)),
  );
  return useMemo(
    () =>
      history
        ? {
            history,
            snapshot: { projection: history.projection, events: history.events, streams },
          }
        : null,
    [history, streams],
  );
}
