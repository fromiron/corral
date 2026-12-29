'use client';

import { AnimatePresence, motion, type Transition } from 'motion/react';
import type { ItemRect } from '../../hooks/use-fluid-hover.ts';
import { useReducedMotion } from '../../hooks/use-reduced-motion.ts';
import { shape } from '../../lib/shape.ts';
import { spring } from '../../lib/springs.ts';
import { cn } from '../../lib/utils.ts';
import { resolveHighlightTransition, toTarget } from './fluid-hover-highlight.tsx';

export function FluidFocusRing({
  rect,
  transition,
}: {
  rect: ItemRect | null | undefined;
  transition?: Transition | false;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence>
      {rect && (
        <motion.div
          aria-hidden="true"
          data-slot="fluid-focus-ring"
          className={cn('pointer-events-none absolute top-0 left-0 z-20 focus-ring', shape.bg)}
          initial={false}
          animate={{ opacity: 1, ...toTarget(rect) }}
          exit={{ opacity: 0, transition: spring.fast.exit }}
          transition={resolveHighlightTransition(transition, reduceMotion)}
        />
      )}
    </AnimatePresence>
  );
}
