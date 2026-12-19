import type { CreateRunRequest, GoalControl } from '@corral/contracts';

interface PendingCommand {
  key: string;
  commandId: string;
  request?: CreateRunRequest;
  goalControl?: GoalControl;
}

/** A composer request retains its exact ID across navigation. */
export function createPendingSessionCommands() {
  const cache = new Map<string, PendingCommand>();
  return {
    get(sessionId: string) {
      return cache.get(sessionId);
    },
    set(sessionId: string, value: PendingCommand) {
      cache.set(sessionId, value);
    },
    delete(sessionId: string) {
      return cache.delete(sessionId);
    },
  };
}
