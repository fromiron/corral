import { ApiError } from '@corral/client';
import { useState, useSyncExternalStore } from 'react';
import { watchRefresh } from './refresh.ts';

export type Read<T> =
  | { state: 'loading'; value?: T }
  | { state: 'ready'; value: T }
  | { state: 'failed'; message: string; error?: ApiError; value?: T };

interface Source<T> {
  key: string;
  subject: string;
  read: () => Read<T>;
  subscribe: (listener: () => void) => () => void;
}

const kept = <T>(value: T | undefined) => (value === undefined ? {} : { value });

function source<T>(
  key: string,
  subject: string,
  load: () => Promise<T>,
  previous: T | undefined,
  pollWhile?: (value: T) => boolean,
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
    key,
    subject,
    read: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (pollWhile) {
        watcher ??= watchRefresh(read, 5_000);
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
): Read<T> {
  const key = `${subject}\n${version}`;
  const [held, setHeld] = useState(() => source(key, subject, load, undefined, pollWhile));
  let current = held;
  if (held.key !== key) {
    const before = held.read();
    current = source(
      key,
      subject,
      load,
      held.subject === subject && 'value' in before ? before.value : undefined,
      pollWhile,
    );
    setHeld(current);
  }
  return useSyncExternalStore(current.subscribe, current.read, current.read);
}
