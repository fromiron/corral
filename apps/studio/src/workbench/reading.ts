import { ApiError } from '@corral/client';
import { useState, useSyncExternalStore } from 'react';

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
): Source<T> {
  let snapshot: Read<T> = { state: 'loading', ...kept(previous) };
  let started = false;
  const listeners = new Set<() => void>();
  const settle = (next: Read<T>) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    key,
    subject,
    read: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        Promise.resolve()
          .then(load)
          .then(
            (value) => settle({ state: 'ready', value }),
            (cause: unknown) =>
              settle({
                state: 'failed',
                message: cause instanceof Error ? cause.message : String(cause),
                ...(cause instanceof ApiError ? { error: cause } : {}),
                ...kept(previous),
              }),
          );
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useReading<T>(subject: string, version: string, load: () => Promise<T>): Read<T> {
  const key = `${subject}\n${version}`;
  const [held, setHeld] = useState(() => source(key, subject, load, undefined));
  let current = held;
  if (held.key !== key) {
    const before = held.read();
    current = source(
      key,
      subject,
      load,
      held.subject === subject && 'value' in before ? before.value : undefined,
    );
    setHeld(current);
  }
  return useSyncExternalStore(current.subscribe, current.read, current.read);
}
