'use client';

import { animate, type MotionValue, type Transition } from 'motion/react';
import { useCallback, useSyncExternalStore } from 'react';

const preference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const instant = { duration: 0 };
const read = () => preference?.matches ?? false;
const subscribe = (notify: () => void) => {
  preference?.addEventListener('change', notify);
  return () => preference?.removeEventListener('change', notify);
};

export function usePositionTransition(transition: Transition) {
  const reduced = useSyncExternalStore(subscribe, read, () => false);
  const move = useCallback(
    (value: MotionValue<number>, target: number) => {
      if (reduced) value.jump(target);
      else animate(value, target, transition);
    },
    [reduced, transition],
  );
  return { move, transition: reduced ? instant : transition };
}
