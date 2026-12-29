'use client';

import type { ReactNode } from 'react';
import { fontWeights } from '../../lib/font-weight.ts';
import { shape } from '../../lib/shape.ts';
import { cn } from '../../lib/utils.ts';

/** 20px letter tile for the workspace switcher, rounded per the shape system. */
export function WorkspaceTile({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex size-5 shrink-0 items-center justify-center bg-foreground text-micro-compact text-background',
        shape.chip,
        className,
      )}
      style={{ fontVariationSettings: fontWeights.semibold }}
    >
      {children}
    </span>
  );
}
