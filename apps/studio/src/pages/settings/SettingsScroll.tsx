import { cn, ScrollArea } from '@corral/react/components';
import type { ReactNode } from 'react';

/**
 * A settings section's scrolling body. It scrolls down, never sideways: as in the kit's sidebar,
 * the content keeps the frame's width (not Base UI's fit-content), so a long row wraps and a tab
 * strip scrolls inside it instead of pushing the page past the dialog's edge.
 */
export function SettingsScroll({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <ScrollArea
      orientation="both"
      className={cn('size-full min-h-0 rounded-none -my-1', className)}
      viewportClassName="scroll-py-2 py-1 [&>div]:!block [&>div]:!min-w-0"
    >
      {children}
    </ScrollArea>
  );
}
