import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { type RunSessionState, runDelegations } from '@corral/react';

type Followed = Pick<RunSessionState, 'runId' | 'projection' | 'initialLoadSeq' | 'open'>;

export function watchFirstDelegation(input: {
  runId: string;
  store: { getState(): Followed; subscribe(listener: () => void): () => void };
  retain: (runId: string) => () => void;
  onDelegated: () => void;
}): () => void {
  let done = false;
  let unsubscribe: (() => void) | null = null;
  const release = input.retain(input.runId);
  const stop = () => {
    if (done) return;
    done = true;
    unsubscribe?.();
    release();
  };
  const look = () => {
    if (done) return;
    const { runId, projection, initialLoadSeq } = input.store.getState();
    if (runId !== input.runId || !projection || initialLoadSeq !== undefined) return;
    if (TERMINAL_RUN_STATUSES.has(projection.status)) return stop();
    if (runDelegations(projection).length === 0) return;
    stop();
    input.onDelegated();
  };
  unsubscribe = input.store.subscribe(look);
  void input.store.getState().open(input.runId);
  look();
  return stop;
}
