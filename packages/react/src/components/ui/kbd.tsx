'use client';

import type { ReactNode } from 'react';
import { shape } from '../../lib/shape.ts';
import { useSizeVariant } from '../../lib/size-context.tsx';
import { cn } from '../../lib/utils.ts';

export function Kbd({
  children,
  className,
  look = 'plain',
  tone = 'default',
}: {
  children: ReactNode;
  className?: string;
  look?: 'plain' | 'cap';
  tone?: 'default' | 'inverse';
}) {
  const compact = useSizeVariant() === 'compact';
  return (
    <kbd
      data-slot="kbd"
      data-tone={tone}
      className={cn(
        'font-sans text-current',
        compact && look === 'cap' ? 'text-micro-compact' : 'text-micro',
        look === 'cap' && [
          'inline-flex shrink-0 items-center justify-center border border-border px-1 text-muted-foreground',
          compact ? 'h-4 min-w-4' : 'h-4.5 min-w-4.5',
          shape.chip,
        ],
        className,
      )}
    >
      {children}
    </kbd>
  );
}
