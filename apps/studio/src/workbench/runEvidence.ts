import { type RunEvidence, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { useCallback, useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';

export type RunEvidenceRead =
  { state: 'loading' } | { state: 'ready'; evidence: RunEvidence } | { state: 'failed' };

const AGAIN_AFTER_MS = 1000;
const LOADING: RunEvidenceRead = { state: 'loading' };

interface Follower {
  read: RunEvidenceRead;
  listeners: Set<() => void>;
  stop: () => void;
}

const followers = new Map<string, Follower>();

const toolSteps = (projection: RunProjection) =>
  Object.values(projection.toolCalls).reduce(
    (steps, call) =>
      steps +
      (call.status === 'blocked' || call.phase === 'finished' || call.phase === 'failed'
        ? 2
        : call.phase === 'running'
          ? 1
          : 0),
    0,
  );

function start(
  runId: string,
  session: RunSessionStore,
  read: (runId: string) => Promise<RunEvidence>,
): Follower {
  const follower: Follower = { read: LOADING, listeners: new Set(), stop: () => undefined };
  let finished = -1;
  let ended = false;
  let lastRead = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let again = false;
  let stopped = false;
  const publish = (next: RunEvidenceRead) => {
    follower.read = next;
    for (const listener of follower.listeners) listener();
  };
  const load = () => {
    timer = null;
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    lastRead = Date.now();
    Promise.resolve()
      .then(() => read(runId))
      .then(
        (evidence) => {
          if (!stopped && evidence.runId === runId) publish({ state: 'ready', evidence });
        },
        () => {
          if (!stopped && follower.read.state !== 'ready') publish({ state: 'failed' });
        },
      )
      .finally(() => {
        reading = false;
        if (again) {
          again = false;
          schedule();
        }
      });
  };
  const schedule = () => {
    if (timer !== null || stopped) return;
    timer = setTimeout(load, Math.max(0, lastRead + AGAIN_AFTER_MS - Date.now()));
  };
  let unsubscribe: () => void = () => undefined;
  const look = () => {
    const projection = session.getState().projection;
    if (!projection || projection.runId !== runId || ended) return;
    const count = toolSteps(projection);
    const end = TERMINAL_RUN_STATUSES.has(projection.status);
    if (count === finished && !end) return;
    finished = count;
    if (end) {
      ended = true;
      unsubscribe();
    }
    schedule();
  };
  unsubscribe = session.subscribe(look);
  look();
  follower.stop = () => {
    stopped = true;
    unsubscribe();
    if (timer !== null) clearTimeout(timer);
  };
  return follower;
}

export function useRunEvidence(
  session: RunSessionStore,
  runId: string | null,
): RunEvidenceRead | null {
  const { workspaces } = useServices();
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!runId || !workspaces) return () => undefined;
      let follower = followers.get(runId);
      if (!follower) {
        follower = start(runId, session, (id) => workspaces.runEvidence(id));
        followers.set(runId, follower);
      }
      const own = follower;
      own.listeners.add(notify);
      return () => {
        own.listeners.delete(notify);
        if (own.listeners.size || followers.get(runId) !== own) return;
        own.stop();
        followers.delete(runId);
      };
    },
    [runId, session, workspaces],
  );
  const snapshot = useCallback(
    () => (runId && workspaces ? (followers.get(runId)?.read ?? null) : null),
    [runId, workspaces],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
