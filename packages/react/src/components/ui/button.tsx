'use client';

import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';
import {
  type ButtonHTMLAttributes,
  type ComponentProps,
  cloneElement,
  forwardRef,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { focusRing } from '../../lib/focus.ts';
import type { IconComponent } from '../../lib/icon-context.tsx';
import { labelParts } from '../../lib/label-parts.tsx';
import { omit } from '../../lib/omit.ts';
import { useShape } from '../../lib/shape-context.tsx';
import { useSizeVariant } from '../../lib/size-context.tsx';
import { cn } from '../../lib/utils.ts';

const surfaceVariants = cva(
  [
    // whitespace-nowrap: labels never wrap, so tight rows don't squeeze the button.
    'group relative isolate inline-flex items-center justify-center cursor-pointer select-none whitespace-nowrap',
    'transition-colors duration-80',
    'disabled:opacity-50 disabled:pointer-events-none',
    focusRing,
  ],
  {
    variants: {
      variant: {
        primary: 'text-background',
        secondary: 'text-foreground',
        tertiary: 'text-foreground',
        ghost:
          'text-muted-foreground hover:text-foreground aria-pressed:text-foreground aria-[current=true]:text-foreground aria-[current=page]:text-foreground aria-[current=location]:text-foreground',
      },
      // default = 36px control height, compact = 28px for dense surfaces.
      size: {
        default: 'h-9 px-4 text-[length:var(--fs-body,13px)] leading-[var(--lh-body,20px)] gap-1.5',
        compact:
          'h-7 px-3 text-[length:var(--fs-body-compact,12px)] leading-[var(--lh-body-compact,18px)] gap-1',
        row: 'h-auto min-h-9 min-w-0 justify-start whitespace-normal px-2 py-1.5 text-left text-[length:var(--fs-body,13px)] leading-[var(--lh-body,20px)] gap-2',
        'row-compact':
          'h-auto min-h-7 min-w-0 justify-start whitespace-normal px-2 py-1 text-left text-[length:var(--fs-body-compact,12px)] leading-[var(--lh-body-compact,18px)] gap-2',
        icon: 'h-9 w-9 p-0 [&_svg]:h-4 [&_svg]:w-4',
        'icon-compact': 'h-7 w-7 p-0 [&_svg]:h-3.5 [&_svg]:w-3.5',
      },
      iconLeft: { true: '' },
      iconRight: { true: '' },
    },
    compoundVariants: [
      {
        variant: ['primary', 'secondary', 'tertiary'],
        className: 'forced-colors:border forced-colors:border-[ButtonText]',
      },
      // An icon sits 4px closer to its edge than text does.
      { size: 'compact', iconLeft: true, className: 'pl-2' },
      { size: 'default', iconLeft: true, className: 'pl-3' },
      { size: 'compact', iconRight: true, className: 'pr-2' },
      { size: 'default', iconRight: true, className: 'pr-3' },
    ],
    defaultVariants: {
      variant: 'primary',
      size: 'default',
    },
  },
);

type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'ghost';
type ButtonSize = 'default' | 'compact' | 'row' | 'row-compact' | 'icon' | 'icon-compact';
type ButtonTone = 'destructive' | 'warning';

interface SurfaceProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof surfaceVariants>, 'size'> {
  size?: ButtonSize;
  /** When true, the given single React-element child becomes the rendered element (slot-style). */
  asChild?: boolean;
  /** Base UI's spelling of `asChild`: the element to render as, with the
   *  button's children as its label. */
  render?: ReactElement;
  /** Accepted for Base UI parity and ignored: the button already knows
   *  whether it renders a native button. */
  nativeButton?: boolean;
  loading?: boolean;
  leadingIcon?: IconComponent;
  trailingIcon?: IconComponent;
  /** Force the visual pressed/held state. Useful when the button drives an
   *  external open piece of UI (a popover, dropdown, etc.) so it reads as
   *  engaged while the menu is showing. */
  active?: boolean;
}

/* Press effect: the surface sits 1px inside the button and a same-color
   shadow spread fills it out. Pressing collapses the spread, shrinking it
   exactly 1px per side at any width (a scale would warp wide buttons).
   Outer shadows render only outside the box, so translucent fills never
   double up with their spread. */
const bgVariants: Record<string, string> = {
  primary:
    '[--btn-bg:var(--foreground)] group-hover:[--btn-bg:color-mix(in_oklab,var(--foreground)_90%,var(--background))] group-active:[--btn-bg:color-mix(in_oklab,var(--foreground)_80%,var(--background))] bg-[var(--btn-bg)] shadow-[0_0_0_1px_var(--btn-bg)] group-active:shadow-[0_0_0_0px_var(--btn-bg)]',
  secondary:
    '[--btn-bg:var(--tint)] group-hover:[--btn-bg:var(--tint-hover)] group-active:[--btn-bg:var(--tint)] bg-[var(--btn-bg)] shadow-[0_0_0_1px_var(--btn-bg)] group-active:shadow-[0_0_0_0px_var(--btn-bg)]',
  // The border ring hands off from an outer to an inset shadow when pressed,
  // so it moves inward with the surface.
  tertiary:
    'bg-transparent shadow-[0_0_0_1px_var(--border),inset_0_0_0_0px_var(--border)] group-hover:bg-hover group-active:bg-active group-active:shadow-[0_0_0_0px_var(--border),inset_0_0_0_1px_var(--border)]',
  ghost:
    'bg-transparent shadow-[0_0_0_1px_transparent] group-hover:bg-hover group-hover:shadow-[0_0_0_1px_var(--hover)] group-active:bg-active group-active:shadow-[0_0_0_0px_var(--active)] group-aria-pressed:bg-active group-aria-pressed:shadow-[0_0_0_1px_var(--active)] group-aria-[current=true]:bg-active group-aria-[current=true]:shadow-[0_0_0_1px_var(--active)] group-aria-[current=page]:bg-active group-aria-[current=page]:shadow-[0_0_0_1px_var(--active)] group-aria-[current=location]:bg-active group-aria-[current=location]:shadow-[0_0_0_1px_var(--active)]',
};

/* Forced-active (`active` prop): pressed colors at full size; the
   geometric press-collapse still reacts on top. */
const activeBgVariants: Record<string, string> = {
  primary:
    '[--btn-bg:color-mix(in_oklab,var(--foreground)_80%,var(--background))] bg-[var(--btn-bg)] shadow-[0_0_0_1px_var(--btn-bg)] group-active:shadow-[0_0_0_0px_var(--btn-bg)]',
  secondary:
    '[--btn-bg:var(--tint)] bg-[var(--btn-bg)] shadow-[0_0_0_1px_var(--btn-bg)] group-active:shadow-[0_0_0_0px_var(--btn-bg)]',
  tertiary:
    'bg-active shadow-[0_0_0_1px_var(--border),inset_0_0_0_0px_var(--border)] group-active:shadow-[0_0_0_0px_var(--border),inset_0_0_0_1px_var(--border)]',
  ghost: 'bg-active shadow-[0_0_0_1px_var(--active)] group-active:shadow-[0_0_0_0px_var(--active)]',
};

const ButtonSurface = forwardRef<HTMLButtonElement, SurfaceProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      render,
      loading = false,
      leadingIcon: LeadingIcon,
      trailingIcon: TrailingIcon,
      active = false,
      disabled,
      children,
      style,
      ...rest
    },
    ref,
  ) => {
    const props = omit(rest, ['nativeButton']);

    // asChild / render: the element becomes the root, the button's internals
    // become its children, and its own children the label. Cloned directly
    // rather than via ButtonPrimitive's `render`, which would add button
    // semantics (role="button", Space activation) to e.g. a link.
    type SlotElement = ReactElement<{
      children?: ReactNode;
      className?: string;
      style?: React.CSSProperties;
      ref?: React.Ref<HTMLButtonElement>;
    }>;
    const asChildElement =
      render && isValidElement(render)
        ? children === undefined
          ? (render as SlotElement)
          : cloneElement(render as SlotElement, undefined, children)
        : asChild && isValidElement(children)
          ? (children as SlotElement)
          : null;
    const label = asChildElement ? asChildElement.props.children : children;
    const resolvedSize = size ?? 'default';
    const isIconOnly = resolvedSize === 'icon' || resolvedSize === 'icon-compact';
    const isCompact = resolvedSize.endsWith('compact');
    const isRow = resolvedSize === 'row' || resolvedSize === 'row-compact';
    const iconSize = isCompact ? 14 : 16;
    const spinnerSizeClass = isCompact ? 'h-7 w-7' : 'h-9 w-9';
    const shape = useShape();
    const bgClass = active
      ? activeBgVariants[variant ?? 'primary']
      : bgVariants[variant ?? 'primary'];

    const internals = (
      <>
        <span
          aria-hidden
          className={cn(
            'absolute inset-px rounded-[inherit] transition-[box-shadow,background-color] [transition-duration:160ms,80ms] [transition-timing-function:cubic-bezier(0.23,1,0.32,1),ease] group-active:[transition-duration:80ms,80ms]',
            bgClass,
          )}
        />
        <span
          className={cn(
            'relative inline-flex w-full min-w-0 gap-[inherit] [align-items:inherit] [justify-content:inherit] [flex-direction:inherit] [flex-wrap:inherit]',
            !isRow && '[&>span]:trim-label [&>.truncate]:trim-truncate',
          )}
        >
          {loading ? (
            <>
              <span className="flex items-center justify-center gap-[inherit] opacity-0">
                {LeadingIcon && !isIconOnly && <LeadingIcon size={iconSize} strokeWidth={2} />}
                {isIconOnly ? label : labelParts(label)}
                {TrailingIcon && !isIconOnly && <TrailingIcon size={iconSize} strokeWidth={2} />}
              </span>
              <span className="absolute inset-0 flex items-center justify-center">
                <svg
                  aria-hidden="true"
                  className={spinnerSizeClass}
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <path
                    d="M 12 12 C 14 8.5 19 8.5 19 12 C 19 15.5 14 15.5 12 12 C 10 8.5 5 8.5 5 12 C 5 15.5 10 15.5 12 12 Z"
                    stroke="currentColor"
                    strokeWidth="1.125"
                    strokeLinecap="round"
                    pathLength="100"
                    style={{
                      strokeDasharray: '15 85',
                      animation:
                        'spinner-move 2s linear infinite, spinner-dash 4s ease-in-out infinite',
                    }}
                  />
                </svg>
              </span>
            </>
          ) : isIconOnly ? (
            <span className="contents [&_svg]:stroke-[1.5] [&_svg]:transition-[stroke-width] [&_svg]:duration-80 group-hover:[&_svg]:stroke-[2]">
              {label}
            </span>
          ) : (
            <>
              {LeadingIcon && (
                <LeadingIcon
                  size={iconSize}
                  strokeWidth={1.5}
                  className="transition-[stroke-width] duration-80 group-hover:stroke-[2]"
                />
              )}
              {labelParts(label)}
              {TrailingIcon && (
                <TrailingIcon
                  size={iconSize}
                  strokeWidth={1.5}
                  className="transition-[stroke-width] duration-80 group-hover:stroke-[2]"
                />
              )}
            </>
          )}
        </span>
      </>
    );

    const rootClassName = cn(
      surfaceVariants({
        variant,
        size: resolvedSize,
        iconLeft: !isIconOnly && !!LeadingIcon,
        iconRight: !isIconOnly && !!TrailingIcon,
      }),
      shape.button,
      className,
    );

    if (asChildElement) {
      const childProps = asChildElement.props;
      return cloneElement(
        asChildElement,
        {
          ...props,
          ref,
          className: cn(rootClassName, childProps.className),
          style: { ...style, ...childProps.style },
        },
        internals,
      );
    }

    return (
      <ButtonPrimitive
        ref={ref as React.Ref<HTMLButtonElement>}
        className={rootClassName}
        disabled={disabled || loading}
        style={style}
        {...props}
      >
        {internals}
      </ButtonPrimitive>
    );
  },
);

ButtonSurface.displayName = 'ButtonSurface';

function toneClass(tone: ButtonTone | undefined, variant: ButtonVariant) {
  if (tone === 'destructive')
    return variant === 'primary'
      ? '[--foreground:var(--destructive)] [--background:var(--destructive-contrast)]'
      : 'text-destructive-foreground hover:text-destructive-foreground';
  if (tone === 'warning')
    return variant === 'primary'
      ? '[--foreground:var(--warning)] [--background:var(--warning-contrast)]'
      : 'text-warning-foreground hover:text-warning-foreground';
  return undefined;
}

function resolveSize(size: ButtonSize | undefined, scope: 'default' | 'compact'): ButtonSize {
  if (size === undefined) return scope;
  if (size === 'icon' || size === 'row') return scope === 'compact' ? `${size}-compact` : size;
  return size;
}

interface ButtonProps extends useRender.ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  tone?: ButtonTone;
  loading?: boolean;
  leadingIcon?: IconComponent;
  trailingIcon?: IconComponent;
  active?: boolean;
  /** The single child element is rendered as the button, with the button's look. */
  asChild?: boolean;
  /** Accepted for Base UI parity and ignored. */
  nativeButton?: boolean;
}

function Button({
  className,
  variant = 'primary',
  size,
  tone,
  render,
  asChild = false,
  loading = false,
  leadingIcon,
  trailingIcon,
  active,
  nativeButton: _nativeButton,
  children,
  ...props
}: ButtonProps) {
  const resolved = resolveSize(size, useSizeVariant() === 'compact' ? 'compact' : 'default');
  const slot = asChild && isValidElement(children) ? children : undefined;
  const defaultProps = {
    className: cn(
      // Callers pass icons and multi-part labels as children instead of icon slots. Keep the
      // native control as the hit target.
      '[&>span]:pointer-events-none [&_svg]:shrink-0 [&_svg]:pointer-events-none',
      resolved.endsWith('compact')
        ? "[&_svg:not([class*='size-'])]:size-3.5"
        : "[&_svg:not([class*='size-'])]:size-4",
      toneClass(tone, variant),
      className,
    ),
    'data-slot': 'button',
    'data-size': resolved,
    type: render || slot ? undefined : ('button' as const),
  };
  const element = useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      defaultProps,
      slot ? props : { ...props, children },
      loading ? { disabled: true, 'aria-busy': true } : {},
    ),
    render: render ?? (slot as ReactElement | undefined),
  }) as ReactElement<ComponentProps<'button'>>;
  return (
    <ButtonSurface
      variant={variant}
      size={resolved}
      render={element}
      ref={element.props.ref}
      loading={loading}
      leadingIcon={leadingIcon}
      trailingIcon={trailingIcon}
      active={active}
    />
  );
}

function buttonVariants({
  variant = 'primary',
  size = 'default',
  tone,
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  tone?: ButtonTone;
  className?: string;
} = {}) {
  return cn(surfaceVariants({ variant, size }), toneClass(tone, variant), className);
}

export type { ButtonProps, ButtonSize, ButtonTone, ButtonVariant };
export { Button, buttonVariants };
