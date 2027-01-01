'use client';

import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type HTMLAttributes } from 'react';
import { shape } from '../../lib/shape.ts';
import { useSizeVariant } from '../../lib/size-context.tsx';
import { cn } from '../../lib/utils.ts';

// Badge variants: `solid` (a light tint behind foreground text) and `dot`
// (neutral outline; only the dot is colored). The tint is mixed against the
// page background at render time, so one hue works in both themes.

// The hue only tints the fill or colors the dot; the text stays on the foreground color.
const badgeColors = {
  gray: 'var(--muted-foreground)',
  red: 'var(--hue-red)',
  amber: 'var(--hue-amber)',
  green: 'var(--hue-green)',
  blue: 'var(--hue-blue)',
  purple: 'var(--hue-purple)',
} as const;

type BadgeColor = keyof typeof badgeColors;

const badgeVariants = cva('inline-flex items-center whitespace-nowrap', {
  variants: {
    variant: {
      solid: '',
      dot: 'border border-border text-foreground',
    },
    // 24px / 20px compact. Fixed height so the trimmed label can't shrink it.
    size: {
      default: 'h-6 px-2.5 text-caption gap-1.5',
      compact: 'h-5 px-2 text-caption-compact gap-1',
    },
  },
  defaultVariants: {
    variant: 'solid',
    size: 'default',
  },
});

type BadgeSize = 'default' | 'compact';

interface BadgeProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, 'color'>,
    Omit<VariantProps<typeof badgeVariants>, 'size'> {
  color?: BadgeColor;
  /** Omitted, the badge follows the surrounding SizeProvider. */
  size?: BadgeSize;
}

const Badge = forwardRef<HTMLSpanElement, BadgeProps>(
  (
    { className, variant = 'solid', size: sizeProp, color = 'gray', children, style, ...props },
    ref,
  ) => {
    const contextSize = useSizeVariant();
    const size: BadgeSize = sizeProp ? sizeProp : contextSize === 'compact' ? 'compact' : 'default';
    const colorValue = badgeColors[color];
    const isSolid = variant === 'solid';
    const dotSize = size === 'compact' ? 6 : 7;

    // 15% of the hue mixed into the background. Gray uses `--accent` to
    // match the other neutral fills.
    const colorStyle = isSolid
      ? color === 'gray'
        ? { backgroundColor: 'var(--accent)', color: 'var(--foreground)' }
        : {
            color: 'var(--foreground)',
            backgroundColor: `color-mix(in srgb, ${colorValue} 15%, var(--background))`,
          }
      : {};

    return (
      <span
        ref={ref}
        data-slot="badge"
        className={cn(badgeVariants({ variant, size }), shape.item, className)}
        style={{ ...colorStyle, ...style }}
        {...props}
      >
        {!isSolid && (
          <span
            className="shrink-0 rounded-full forced-colors:forced-color-adjust-none forced-colors:bg-[CanvasText]!"
            style={{
              width: dotSize,
              height: dotSize,
              backgroundColor: colorValue,
            }}
          />
        )}
        {/* text-box needs a block container, so the label gets its own span. */}
        <span className="trim-label [&>svg]:me-1 [&>svg]:inline-block [&>svg]:align-[-0.125em]">
          {children}
        </span>
      </span>
    );
  },
);

Badge.displayName = 'Badge';

export type { BadgeColor, BadgeProps, BadgeSize };
export { Badge, badgeColors, badgeVariants };
