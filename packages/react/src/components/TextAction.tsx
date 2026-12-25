import type { ComponentProps } from 'react';
import { focusRing } from '../lib/focus.ts';
import { labelParts } from '../lib/label-parts.tsx';
import { cn } from '../lib/utils.ts';

export function TextAction({
  size = 'caption',
  className,
  children,
  ...rest
}: ComponentProps<'button'> & { size?: 'caption' | 'inherit' }) {
  return (
    <button
      type="button"
      className={cn(
        'relative inline-flex min-h-[1lh] w-fit min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left text-muted-foreground transition-colors duration-(--duration-fast) after:absolute after:-inset-1 hover:text-foreground',
        size === 'caption' && 'text-caption',
        focusRing,
        className,
      )}
      {...rest}
    >
      {labelParts(children)}
    </button>
  );
}
