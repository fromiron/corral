import { LoaderCircle } from '../../icons.ts';
import { cn } from '../../lib/utils.ts';

export function Spinner({ className }: { className?: string }) {
  return (
    <LoaderCircle
      aria-hidden
      data-slot="spinner"
      className={cn('size-3.5 shrink-0 motion-safe:animate-spin', className)}
    />
  );
}
