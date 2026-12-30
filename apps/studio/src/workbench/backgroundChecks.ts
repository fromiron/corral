import type { RunResultBundle } from '@corral/contracts';
import { useCallback, useSyncExternalStore } from 'react';

export const CHECK_TURN_MS = 3000;

interface Row {
  listeners: Set<() => void>;
  open?: boolean;
  turn: number;
}

const rows = new Map<string, Row>();
let timer: ReturnType<typeof setInterval> | undefined;

const watched = (row: Row) => row.open && row.listeners.size > 0;

function turn() {
  for (const row of rows.values()) {
    if (!watched(row)) continue;
    row.turn += 1;
    for (const listener of [...row.listeners]) listener();
  }
}

function schedule() {
  const open = [...rows.values()].some(watched);
  if (open && !timer) timer = setInterval(turn, CHECK_TURN_MS);
  else if (!open && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

export const checkTurns = {
  subscribe(key: string, listener: () => void) {
    const row: Row = rows.get(key) ?? { listeners: new Set(), turn: 0 };
    rows.set(key, row);
    row.listeners.add(listener);
    return () => {
      row.listeners.delete(listener);
      if (!row.listeners.size) rows.delete(key);
      schedule();
    };
  },
  note(key: string, open: boolean) {
    const row = rows.get(key);
    if (!row || row.open === open) return;
    const previous = row.open;
    row.open = open;
    schedule();
    if (!open) return previous ? 'settled' : 'first';
  },
  read: (key: string) => rows.get(key)?.turn ?? 0,
};

export function checksOpen(
  bundle: (Pick<RunResultBundle, 'checkQueue'> & Partial<Pick<RunResultBundle, 'criteria'>>) | null,
) {
  return (
    bundle?.criteria?.reviewPending === true ||
    !!bundle?.checkQueue.some((entry) => entry.state !== 'skipped')
  );
}

export function useCheckTurn(key: string) {
  const subscribe = useCallback(
    (listener: () => void) => checkTurns.subscribe(key, listener),
    [key],
  );
  const read = () => checkTurns.read(key);
  return useSyncExternalStore(subscribe, read, read);
}
