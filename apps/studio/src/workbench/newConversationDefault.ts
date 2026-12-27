import { ApiError, type ModelsApi } from '@corral/client';
import type { ModelChoice } from '@corral/contracts';
import { useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';

type Default = { choice: ModelChoice | null; revision: string };
type Held = { state: 'loading' | 'ready' | 'failed'; value: Default | null };

function createShelf(models: ModelsApi | undefined) {
  let held: Held = { state: models ? 'loading' : 'ready', value: null };
  let latest = 0;
  const listeners = new Set<() => void>();
  const publish = (next: Held) => {
    held = next;
    for (const listener of listeners) listener();
  };
  const show = (value: Default) => publish({ state: 'ready', value });
  const reload = async () => {
    if (!models) return;
    const mine = ++latest;
    try {
      const value = await models.newConversationModel();
      if (mine === latest) show(value);
    } catch {
      if (mine === latest && !held.value) publish({ state: 'failed', value: null });
    }
  };
  const again = () => void reload();
  return {
    read: () => held,
    reload,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        window.addEventListener('focus', again);
        again();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.removeEventListener('focus', again);
      };
    },
    async save(choice: ModelChoice) {
      if (!models || !held.value) throw new Error('unread');
      const before = held.value;
      const put = async (revision: string) => {
        const saved = await models.setNewConversationModel(choice, revision);
        latest++;
        show(saved);
      };
      try {
        await put(before.revision);
      } catch (cause) {
        if (!(cause instanceof ApiError) || cause.code !== 'REVISION_CONFLICT') throw cause;
        const fresh = await models.newConversationModel();
        latest++;
        show(fresh);
        if (JSON.stringify(fresh.choice) !== JSON.stringify(before.choice)) throw cause;
        await put(fresh.revision);
      }
    },
  };
}

const shelves = new WeakMap<ModelsApi, ReturnType<typeof createShelf>>();
const noShelf = createShelf(undefined);

function shelfOf(models: ModelsApi | null | undefined) {
  if (!models) return noShelf;
  const known = shelves.get(models) ?? createShelf(models);
  shelves.set(models, known);
  return known;
}

export function useNewConversationDefault() {
  const { models } = useServices();
  const shelf = shelfOf(models);
  const held = useSyncExternalStore(shelf.subscribe, shelf.read, shelf.read);
  return {
    state: held.state,
    choice: held.value?.choice ?? null,
    save: shelf.save,
    reload: shelf.reload,
  };
}
