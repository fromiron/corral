import { cn, focusRing } from '@corral/react/components';
import type { ComponentProps } from 'react';

export function TextAction({ className, ...rest }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'w-fit rounded-sm text-caption text-muted-foreground hover:text-foreground',
        focusRing,
        className,
      )}
      {...rest}
    />
  );
}
