import { createPromptStash, type StashEntry, type StashStore } from './promptStash.ts';

export function memoryStashStore(seed: StashEntry[] = []) {
  const at = (namespace: string, sessionId: string, id: string) =>
    `${namespace}\u0000${sessionId}\u0000${id}`;
  const records = new Map<string, StashEntry & { namespace: string }>(
    seed.map((entry) => [at('test', entry.sessionId, entry.id), { ...entry, namespace: 'test' }]),
  );
  const control = { refuse: false, refuseRemove: false };
  const scoped = (namespace: string): StashStore => ({
    all: async () => [...records.values()].filter((entry) => entry.namespace === namespace),
    change: async (sessionId, decide) => {
      if (control.refuse)
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      const decision = decide(
        [...records.values()].filter(
          (entry) => entry.namespace === namespace && entry.sessionId === sessionId,
        ),
      );
      if (control.refuseRemove && decision.remove?.length)
        throw new DOMException('The entry could not be deleted.', 'UnknownError');
      for (const id of decision.remove ?? []) records.delete(at(namespace, sessionId, id));
      for (const entry of decision.put ?? [])
        records.set(at(namespace, sessionId, entry.id), { ...entry, namespace });
      return decision.result;
    },
  });
  return { store: scoped('test'), scoped, records, control };
}

export function memoryPromptStash() {
  const memory = memoryStashStore();
  const stash = createPromptStash({
    namespace: 'test',
    open: async () => memory.store,
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
  });
  return { stash, ...memory };
}
