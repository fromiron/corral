import { cn, DisclosureChevron, focusRingInset } from '@corral/react/components';
import type { ComponentProps } from 'react';

export function FoldRow({
  open,
  label,
  count,
  ...rest
}: Omit<ComponentProps<'button'>, 'children' | 'className'> & {
  open: boolean;
  label: string;
  count?: string | number;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      className={cn(
        'flex min-h-11 w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-body transition-colors hover:bg-hover motion-reduce:transition-none',
        focusRingInset,
      )}
      {...rest}
    >
      <span className="min-w-0 flex-1 trim-label">{label}</span>
      {count === undefined ? null : (
        <span className="text-caption text-muted-foreground tabular-nums trim-label">{count}</span>
      )}
      <DisclosureChevron open={open} />
    </button>
  );
}
