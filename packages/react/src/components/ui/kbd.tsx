'use client';

import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export function Kbd({
  children,
  className,
  tone = 'default',
}: {
  children: ReactNode;
  className?: string;
  tone?: 'default' | 'inverse';
}) {
  return (
    <kbd data-tone={tone} className={cn('font-sans text-micro text-current', className)}>
      {children}
    </kbd>
  );
}
