import { ApiError } from '@corral/client';
import { useState, useSyncExternalStore } from 'react';
import { watchRefresh } from './refresh.ts';

export type Read<T> =
  | { state: 'loading'; value?: T }
  | { state: 'ready'; value: T }
  | { state: 'failed'; message: string; error?: ApiError; value?: T };

interface Source<T> {
  read: () => Read<T>;
  subscribe: (listener: () => void) => () => void;
}

const kept = <T>(value: T | undefined) => (value === undefined ? {} : { value });

export function observeReading<T>(
  load: () => Promise<T>,
  previous?: T,
  pollWhile?: (value: T) => boolean,
  refreshEvents: string[] = [],
): Source<T> {
  let snapshot: Read<T> = { state: 'loading', ...kept(previous) };
  let started = false;
  let watcher: ReturnType<typeof watchRefresh> | undefined;
  const listeners = new Set<() => void>();
  const settle = (next: Read<T>) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const read = async (active: () => boolean, force: boolean) => {
    if (!force && snapshot.state === 'ready' && pollWhile && !pollWhile(snapshot.value)) return;
    try {
      const value = await load();
      if (active()) settle({ state: 'ready', value });
    } catch (cause) {
      if (active())
        settle({
          state: 'failed',
          message: cause instanceof Error ? cause.message : String(cause),
          ...(cause instanceof ApiError ? { error: cause } : {}),
          ...kept(snapshot.value),
        });
    }
  };
  return {
    read: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (pollWhile) {
        watcher ??= watchRefresh(read, 5_000, refreshEvents);
      } else if (!started) {
        started = true;
        void read(() => true, true);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          watcher?.dispose();
          watcher = undefined;
        }
      };
    },
  };
}

export function useReading<T>(
  subject: string,
  version: string,
  load: () => Promise<T>,
  pollWhile?: (value: T) => boolean,
  initial?: T,
): Read<T> {
  const key = `${subject}\n${version}`;
  const select = (previous?: T) => ({ key, subject, ...observeReading(load, previous, pollWhile) });
  const [held, setHeld] = useState(() => select(initial));
  let current = held;
  if (held.key !== key) {
    const before = held.read();
    current = select(held.subject === subject ? before.value : undefined);
    setHeld(current);
  }
  return useSyncExternalStore(current.subscribe, current.read, current.read);
}
