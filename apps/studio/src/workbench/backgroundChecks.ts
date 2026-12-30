import type { ProofBriefAutoCapture, RunResultBundle } from '@corral/contracts';
import { useCallback, useSyncExternalStore } from 'react';

export const CHECK_TURN_MS = 3000;

interface Row {
  listeners: Set<() => void>;
  watchers: Map<() => void, () => Promise<unknown>>;
  polling?: boolean;
  open?: boolean;
  capturing?: boolean;
  checking?: boolean;
  turn: number;
}

const rows = new Map<string, Row>();
let timer: ReturnType<typeof setInterval> | undefined;

function rowFor(key: string) {
  const row: Row = rows.get(key) ?? { listeners: new Set(), watchers: new Map(), turn: 0 };
  rows.set(key, row);
  return row;
}

function release(key: string, row: Row) {
  if (!row.listeners.size && !row.watchers.size) rows.delete(key);
  schedule();
}

function poll(row: Row) {
  const read = row.watchers.values().next().value;
  if (!read || row.listeners.size || row.polling) return;
  row.polling = true;
  void read()
    .catch(() => {})
    .finally(() => {
      row.polling = false;
    });
}

function turn() {
  for (const row of rows.values()) {
    if (!row.open) continue;
    row.turn += 1;
    if (row.listeners.size) {
      for (const listener of [...row.listeners]) listener();
    } else poll(row);
  }
}

function schedule() {
  const open = [...rows.values()].some((row) => row.open);
  if (open && !timer) timer = setInterval(turn, CHECK_TURN_MS);
  else if (!open && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

export const checkTurns = {
  subscribe(key: string, listener: () => void) {
    const row = rowFor(key);
    row.listeners.add(listener);
    return () => {
      row.listeners.delete(listener);
      release(key, row);
    };
  },
  watch(
    key: string,
    listener: () => void,
    read: () => Promise<unknown>,
    { capturing = false, immediate = true }: { capturing?: boolean; immediate?: boolean } = {},
  ) {
    const row = rowFor(key);
    row.watchers.set(listener, read);
    if (immediate && row.watchers.size === 1 && row.open === undefined)
      queueMicrotask(() => poll(row));
    if (capturing) {
      row.capturing = true;
      row.open = true;
      schedule();
    }
    return () => {
      row.watchers.delete(listener);
      release(key, row);
    };
  },
  note(key: string, checking: boolean, capturing = false) {
    const row = rows.get(key);
    if (!row) return;
    const open = checking || capturing;
    const settled = (row.capturing && !capturing) || (row.checking && !checking);
    row.capturing = capturing;
    row.checking = checking;
    if (row.open === open) return settled ? 'settled' : undefined;
    const previous = row.open;
    row.open = open;
    schedule();
    for (const listener of row.watchers.keys()) listener();
    if (settled) return 'settled';
    if (!open && previous === undefined) return 'first';
  },
  open: (key: string) => rows.get(key)?.open,
  read: (key: string) => rows.get(key)?.turn ?? 0,
};

export function capturePending(capture: ProofBriefAutoCapture | undefined) {
  return capture?.status === 'queued' || capture?.status === 'capturing';
}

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
