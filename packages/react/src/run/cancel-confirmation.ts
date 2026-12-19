import { TERMINAL_EXECUTION_STATUSES } from '@corral/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RunSessionState } from './session.ts';

const keyOf = (runId: string) => `corral:cancel-confirmation:${runId}`;

function discard(key: string) {
  try {
    globalThis.sessionStorage?.removeItem(key);
  } catch {
    // Storage may be unavailable; the departed view still drops its local confirmation.
  }
}

export function stopAsks(
  state: Pick<RunSessionState, 'runId' | 'snapshot' | 'projection'>,
  runId: string | null,
): boolean {
  if (!runId || state.runId !== runId || !state.snapshot || !state.projection) return true;
  let active = 0;
  for (const task of Object.values(state.projection.executions)) {
    if (!TERMINAL_EXECUTION_STATUSES.has(task.status) && ++active > 1) return true;
  }
  return false;
}

/** A pending confirmation is not a command; retain only its Run identity across reloads. */
export function useCancelConfirmation(runId: string | null, ended = false) {
  const key = runId ? keyOf(runId) : null;
  const previousKey = useRef(key);
  const effectVersion = useRef(0);
  const read = () => {
    try {
      return key && globalThis.sessionStorage?.getItem(key) === 'pending' ? key : null;
    } catch {
      return null;
    }
  };
  const [pending, setPending] = useState(read);
  const setOpen = useCallback(
    (open: boolean) => {
      setPending(open ? key : null);
      try {
        if (key) {
          if (open) globalThis.sessionStorage?.setItem(key, 'pending');
          else globalThis.sessionStorage?.removeItem(key);
        }
      } catch {
        // Storage may be unavailable; confirmation still works in this view.
      }
    },
    [key],
  );
  useEffect(() => {
    const version = ++effectVersion.current;
    if (previousKey.current && previousKey.current !== key) discard(previousKey.current);
    previousKey.current = key;
    try {
      if (ended && key) globalThis.sessionStorage?.removeItem(key);
      setPending(
        !ended && key && globalThis.sessionStorage?.getItem(key) === 'pending' ? key : null,
      );
    } catch {
      setPending(null);
    }
    return () => {
      // StrictMode reconnects effects in the same commit; a page reload never unmounts React.
      queueMicrotask(() => {
        if (key && effectVersion.current === version) discard(key);
      });
    };
  }, [key, ended]);
  return [Boolean(key && pending === key && !ended), setOpen] as const;
}
