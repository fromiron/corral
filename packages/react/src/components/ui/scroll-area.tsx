'use client';

import { ScrollArea as ScrollAreaPrimitive } from '@base-ui/react/scroll-area';
import {
  type ComponentPropsWithoutRef,
  type ComponentRef,
  createContext,
  forwardRef,
  useContext,
} from 'react';
import { useTouchPrimary } from '../../hooks/use-touch-primary.tsx';
import { shape } from '../../lib/shape.ts';
import { cn } from '../../lib/utils.ts';

// Touch-primary devices use native scrolling (momentum, rubber-banding);
// the context lets the exported ScrollBar no-op there.
const ScrollAreaContext = createContext<boolean>(false);

type Orientation = 'vertical' | 'horizontal' | 'both';

interface ScrollAreaProps extends ComponentPropsWithoutRef<'div'> {
  viewportClassName?: string;
  viewportTabIndex?: number;
  /** Which axes get scrollbars. Defaults to `"vertical"`. */
  orientation?: Orientation;
  scrollFade?: boolean;
  scrollFadePadding?: boolean;
  scrollbarGutter?: boolean;
  hideScrollbars?: boolean;
  chainVerticalScroll?: boolean;
}

function viewportClasses({
  scrollFade,
  scrollFadePadding,
  scrollbarGutter,
  hideScrollbars,
  chainVerticalScroll,
}: Pick<
  ScrollAreaProps,
  'scrollFade' | 'scrollFadePadding' | 'scrollbarGutter' | 'hideScrollbars' | 'chainVerticalScroll'
>) {
  return cn(
    'overscroll-contain focus-visible:outline-2 focus-visible:outline-focus-ring',
    chainVerticalScroll && 'overscroll-y-auto',
    scrollFade && 'scroll-fade focus-visible:mask-none',
    scrollFade && (scrollFadePadding ? 'scroll-p-6' : 'scroll-py-2 has-focus-visible:mask-none'),
    scrollbarGutter && 'scrollbar-gutter-stable',
    hideScrollbars && '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
  );
}

function getVirtualizedScrollFadeClassName({ top, bottom }: { top: boolean; bottom: boolean }) {
  if (!top && !bottom) return undefined;
  return cn(
    'virtualized-scroll-fade [--fade-size:1.5rem]',
    top &&
      bottom &&
      '[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size),black_calc(100%-var(--fade-size)),transparent)]',
    top &&
      !bottom &&
      '[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size))]',
    !top &&
      bottom &&
      '[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,black_calc(100%-var(--fade-size)),transparent)]',
  );
}

const ScrollArea = forwardRef<ComponentRef<typeof ScrollAreaPrimitive.Root>, ScrollAreaProps>(
  (
    {
      className,
      children,
      viewportClassName,
      viewportTabIndex,
      orientation = 'vertical',
      scrollFade = false,
      scrollFadePadding = true,
      scrollbarGutter = false,
      hideScrollbars = false,
      chainVerticalScroll = false,
      ...props
    },
    ref,
  ) => {
    const isTouch = useTouchPrimary();
    const viewport = viewportClasses({
      scrollFade,
      scrollFadePadding,
      scrollbarGutter,
      hideScrollbars,
      chainVerticalScroll,
    });
    const root = cn(
      'relative overflow-hidden',
      hideScrollbars && '[&>[data-slot=scroll-area-scrollbar]]:hidden',
      className,
    );

    return (
      <ScrollAreaContext.Provider value={isTouch}>
        {isTouch ? (
          // biome-ignore lint/a11y/useSemanticElements: This groups scroll content, not form controls.
          <div
            ref={ref}
            role="group"
            data-slot="scroll-area"
            aria-roledescription="scroll area"
            className={root}
            {...props}
          >
            <div
              data-slot="scroll-area-viewport"
              className={cn(
                'size-full rounded-[inherit]',
                viewport,
                orientation === 'vertical' && 'overflow-y-auto',
                orientation === 'horizontal' && 'overflow-x-auto',
                orientation === 'both' && 'overflow-auto',
                viewportClassName,
              )}
              tabIndex={viewportTabIndex ?? 0}
            >
              {children}
            </div>
          </div>
        ) : (
          <ScrollAreaPrimitive.Root ref={ref} data-slot="scroll-area" className={root} {...props}>
            <ScrollAreaPrimitive.Viewport
              tabIndex={viewportTabIndex}
              data-slot="scroll-area-viewport"
              className={cn('size-full rounded-[inherit]', viewport, viewportClassName)}
            >
              {/* Content gives Base UI an intrinsic size to measure
                  horizontal overflow against. */}
              <ScrollAreaPrimitive.Content>{children}</ScrollAreaPrimitive.Content>
            </ScrollAreaPrimitive.Viewport>
            {orientation !== 'horizontal' && <ScrollBar orientation="vertical" />}
            {orientation !== 'vertical' && <ScrollBar orientation="horizontal" />}
            {orientation === 'both' && <ScrollAreaPrimitive.Corner />}
          </ScrollAreaPrimitive.Root>
        )}
      </ScrollAreaContext.Provider>
    );
  },
);

ScrollArea.displayName = 'ScrollArea';

const ScrollBar = forwardRef<
  ComponentRef<typeof ScrollAreaPrimitive.Scrollbar>,
  ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Scrollbar>
>(({ className, orientation = 'vertical', ...props }, ref) => {
  const isTouch = useContext(ScrollAreaContext);

  if (isTouch) return null;

  return (
    <ScrollAreaPrimitive.Scrollbar
      ref={ref}
      orientation={orientation}
      data-slot="scroll-area-scrollbar"
      // Base UI keeps the scrollbar mounted while scrollable; visibility is an
      // opacity transition off its hover/scroll data attributes.
      className={cn(
        // A 10px track for hit area; the thumb inside widens on hover.
        'group/scrollbar absolute z-20 flex touch-none select-none',
        // On hide, wait out the 160ms thumb shrink before fading.
        'opacity-0 transition-opacity duration-(--duration-fast) ease-(--ease-out-soft) delay-160',
        'data-[hovering]:duration-(--duration-moderate) data-[scrolling]:duration-(--duration-moderate)',
        'data-[hovering]:opacity-100 data-[scrolling]:opacity-100',
        'data-[hovering]:delay-0 data-[scrolling]:delay-0',
        orientation === 'vertical' && 'top-0 right-0 h-full w-2.5',
        orientation === 'horizontal' && 'bottom-0 left-0 h-2.5 w-full flex-col',
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className={cn(
          // Overlay ramp: 8% rest → 12% hover → 16% active.
          'relative bg-[rgb(var(--overlay)/0.08)] transition-[background-color,width,height] duration-(--duration-moderate) ease-(--ease-out-soft)',
          'group-hover/scrollbar:bg-[rgb(var(--overlay)/0.12)] active:!bg-[rgb(var(--overlay)/0.16)]',
          shape.bg,
          // Nudge the thumb 2px off the edge; the track stays flush so
          // edge-throws still land.
          orientation === 'vertical' &&
            'mx-auto my-1 w-1 -translate-x-0.5 h-[var(--scroll-area-thumb-height)] group-hover/scrollbar:w-1.5',
          orientation === 'horizontal' &&
            'my-auto mx-1 h-1 -translate-y-0.5 w-[var(--scroll-area-thumb-width)] group-hover/scrollbar:h-1.5',
        )}
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
});

ScrollBar.displayName = 'ScrollBar';

export type { ScrollAreaProps };
export { getVirtualizedScrollFadeClassName, ScrollArea, ScrollBar };
