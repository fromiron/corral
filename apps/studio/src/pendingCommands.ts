import type { CreateRunRequest, GoalControl } from '@corral/contracts';

interface PendingCommand<Retry> {
  key: string;
  commandId: string;
  request?: CreateRunRequest;
  goalControl?: GoalControl;
  retry?: Retry;
}

/** A composer request retains its exact ID across navigation. */
export function createPendingSessionCommands<Retry = never>() {
  const cache = new Map<string, PendingCommand<Retry>>();
  return {
    get(sessionId: string) {
      return cache.get(sessionId);
    },
    set(sessionId: string, value: PendingCommand<Retry>) {
      cache.set(sessionId, value);
    },
    delete(sessionId: string) {
      return cache.delete(sessionId);
    },
  };
}
