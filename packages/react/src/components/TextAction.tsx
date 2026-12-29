import type { ComponentProps } from 'react';
import { focusRingOutside } from '../lib/focus.ts';
import { labelParts } from '../lib/label-parts.tsx';
import { cn } from '../lib/utils.ts';

export function TextAction({
  size = 'caption',
  className,
  children,
  ...rest
}: ComponentProps<'button'> & { size?: 'caption' | 'inherit' | 'inline' }) {
  const inline = size === 'inline';
  return (
    <button
      type="button"
      className={cn(
        'cursor-pointer rounded-sm text-left text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground',
        !inline &&
          'relative inline-flex min-h-[max(1lh,1rem)] w-fit min-w-0 max-w-full items-center gap-1.5 after:absolute after:-inset-1',
        size === 'caption' && 'text-caption',
        focusRingOutside,
        className,
      )}
      {...rest}
    >
      {inline ? children : labelParts(children)}
    </button>
  );
}
