import type { StashEntry, StashStore } from './promptStash.ts';

export function memoryStashStore(seed: StashEntry[] = []) {
  const at = (sessionId: string, id: string) => `${sessionId}\u0000${id}`;
  const records = new Map(seed.map((entry) => [at(entry.sessionId, entry.id), entry]));
  const control = { refuse: false };
  const store: StashStore = {
    all: async () => [...records.values()],
    change: async (sessionId, decide) => {
      if (control.refuse)
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      const decision = decide(
        [...records.values()].filter((entry) => entry.sessionId === sessionId),
      );
      for (const id of decision.remove ?? []) records.delete(at(sessionId, id));
      if (decision.put) records.set(at(sessionId, decision.put.id), decision.put);
      return decision.result;
    },
  };
  return { store, records, control };
}
