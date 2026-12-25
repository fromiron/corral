import type { ComponentProps } from 'react';
import { focusRing } from '../lib/focus.ts';
import { cn } from '../lib/utils.ts';
import { DisclosureChevron } from './agent/agent-primitives.tsx';

export function FoldToggle({
  open,
  className,
  ...rest
}: Omit<ComponentProps<'button'>, 'children'> & { open: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground after:absolute after:inset-0 after:rounded-[inherit] hover:text-foreground',
        focusRing,
        className,
      )}
      {...rest}
    >
      <DisclosureChevron open={!open} size={13} className="text-current" />
    </button>
  );
}
