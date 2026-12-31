import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { canonicalJson, type RunSummary, type SessionEntry } from '@corral/core';
import { useRouter } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useServices } from '../services.tsx';
import { lastRunStates, type RunListMark, runStates, watchRunList } from './runList.ts';

/** Discover remote requests even while this tab has no active run. */
export function useSessionRuns(
  sessionId: string,
  selectedRunId: string | undefined,
  revision: number,
  entries: readonly SessionEntry[],
  goalRevision = 0,
) {
  const { transport, repository } = useServices();
  const router = useRouter();
  const [all, setAll] = useState<RunSummary[] | null>(null);
  const [lost, setLost] = useState(false);
  // The selection the last answered listing was asked for: a run requested after it may be too
  // new to be listed yet.
  const [listedFor, setListedFor] = useState<string | null>(null);
  const listed = useRef<string | null>(null);
  const watchedFor = useRef<string | null>(null);
  // Where this entry joined the run list: kept while it subscribes again for its own changes.
  const joinedAt = useRef<RunListMark | undefined>(undefined);
  // Session reads, numbered as they are asked for: `read` is the number of the latest one that
  // came back and whose session the page shows. A meta line waits for a read asked for after it
  // saw an instruction expire.
  const readsAsked = useRef(0);
  const [answered, setAnswered] = useState<{ asking: number; state: string | null }>({
    asking: 0,
    state: null,
  });
  const shown = useRef(0);
  const readsStarted = useCallback(() => readsAsked.current, []);
  const request = `${sessionId}:${selectedRunId ?? ''}`;
  // A conversation left and entered again (or a listing that failed between) starts unlisted:
  // the answer kept from before is not one asked for this entry.
  const [entry, setEntry] = useState(request);
  if (entry !== request) {
    setEntry(request);
    setListedFor(null);
  }
  const refreshRead = useRef(() => {});
  const refresh = useCallback(() => refreshRead.current(), []);
  const persistedState = useMemo(
    () => canonicalJson([revision, entries, goalRevision]),
    [revision, entries, goalRevision],
  );
  if (answered.state === null || answered.state === persistedState)
    shown.current = Math.max(shown.current, answered.asking);
  useEffect(() => {
    void selectedRunId;
    const asked = request;
    // Entered again: nothing listed so far is this entry's.
    if (watchedFor.current !== asked) {
      listed.current = null;
      joinedAt.current = undefined;
    }
    watchedFor.current = asked;
    let knownState = persistedState;
    const watcher = watchRunList(
      transport,
      async (result, current, _force, repeated) => {
        try {
          if ('error' in result) throw result.error;
          const { runs } = result;
          readsAsked.current += 1;
          const asking = readsAsked.current;
          const session = await repository.getSession(sessionId);
          if (!current()) return;
          const nextState = session
            ? canonicalJson([session.revision, session.entries, session.goalRevision ?? 0])
            : null;
          setAnswered((latest) => (asking > latest.asking ? { asking, state: nextState } : latest));
          if (nextState && nextState !== knownState) {
            await router.invalidate();
            if (current()) knownState = nextState;
          }
          // Publish run transitions after their request records are revalidated.
          if (!current()) return;
          setAll(runs);
          // An answer to a listing asked before this request is shown, but it is not its answer:
          // a request not listed yet asks for one at once rather than waiting for the clock.
          if (!repeated) {
            listed.current = asked;
            setListedFor(asked);
          } else if (listed.current !== asked) watcher.listOwn();
          setLost(false);
        } catch {
          if (current()) setLost(true);
        }
      },
      joinedAt.current,
    );
    joinedAt.current = watcher.mark;
    refreshRead.current = watcher.refresh;
    return watcher.dispose;
  }, [transport, repository, router, sessionId, selectedRunId, persistedState, request]);
  const runs = useMemo(
    () =>
      (all ?? [])
        .filter((run) => run.sessionId === sessionId)
        .reverse()
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    [all, sessionId],
  );
  const runVersion = useMemo(
    () => (all ? runStates(runs) : lastRunStates(transport, sessionId)),
    [all, runs, sessionId, transport],
  );
  const active = runs.findLast((run) => !TERMINAL_RUN_STATUSES.has(run.status)) ?? null;
  const read = shown.current;
  const sessionReads = useMemo(() => ({ read, started: readsStarted }), [read, readsStarted]);
  return {
    runs,
    runVersion,
    active,
    refresh,
    lost,
    listed: entry === request && listedFor === request,
    sessionReads,
  };
}
