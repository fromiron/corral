import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * How long a button that just took another's place stays unpressable (features/composer-flow.md
 * "지금 필요한 것"): Stop right after a send, the next request right after another. A
 * second press on the same place is not taken as a press on what came there.
 */
export const SETTLE_MS = 600;

/** The wait, for a host or a test that holds its own clock. */
export const SettleContext = createContext(SETTLE_MS);

/**
 * A new action or target waits. What is there when the page opens needs no wait.
 */
export function useSettledAppearance(shown: boolean | string): boolean {
  const ms = useContext(SettleContext);
  const [state, setState] = useState({ shown, held: false });
  const changed = shown !== state.shown;
  if (changed) setState({ shown, held: Boolean(shown) });
  const held = state.held;
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => {
      setState((current) => (current.shown === shown ? { shown, held: false } : current));
    }, ms);
    return () => clearTimeout(timer);
  }, [shown, held, ms]);
  return !shown || (!changed && !held);
}

type Hold = { round: number; counting: boolean };

/**
 * Whether the shown request holds its press (features/composer-flow.md "지금 필요한 것"): for the
 * settle wait after another request comes where one stood. The first ever shown is taken at once.
 *
 * The wait counts from the frame that paints what came, never from before it, however late the
 * frame, and starts again when the request leaves and comes back.
 */
export function useRequestHold(requestKey: string | null): boolean {
  const ms = useContext(SettleContext);
  const [hold, setHold] = useState<Hold | null>(null);
  const current = useRef(hold);
  const shown = useRef<string | null>(null);
  const last = useRef<string | null>(null);
  const frame = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Attached and detached: on mount, and again whenever the effects are cleaned up and run again
  // (StrictMode's second mount, a hidden tree shown again). Detached, nothing waits for a frame or
  // a clock; attached again, a wait that was counting counts anew from the next painted frame.
  useLayoutEffect(() => {
    setHold((current) => (current?.counting ? { ...current, counting: false } : current));
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    current.current = hold;
    if (requestKey !== shown.current && requestKey !== null) {
      if (hold || (last.current !== null && last.current !== requestKey))
        setHold({ round: (hold?.round ?? 0) + 1, counting: false });
      last.current = requestKey;
    }
    shown.current = requestKey;
    if (frame.current !== null || !hold || hold.counting) return;
    // One frame waited for at a time, never cancelled by a render: it reads what it paints.
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const painted = current.current;
      if (!painted || painted.counting) return;
      setHold({ ...painted, counting: true });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        setHold((now) => (now?.round === painted.round ? null : now));
      }, ms);
    });
  });
  return hold !== null;
}
