'use client';

// Page chrome extracted from the kit's sample screens: path bar, page stack,
// section label and empty state. Visual values come from the kit (type roles,
// shape, surfaces). Section labels stay sentence case.

import type { ReactNode, Ref } from 'react';
import { fontWeights } from '../../lib/font-weight.ts';
import { shape } from '../../lib/shape.ts';
import { useSize } from '../../lib/size-context.tsx';
import { cn } from '../../lib/utils.ts';

export interface PathBarLabels {
  /** Accessible name of the breadcrumb navigation. */
  breadcrumb: string;
}

const defaultPathBarLabels: PathBarLabels = { breadcrumb: 'Breadcrumb' };

export function PathBar({
  crumbs,
  children,
  labels,
}: {
  crumbs: { label: string; onClick?: () => void }[];
  children?: ReactNode;
  /** Localized accessible names; the source English is the default. */
  labels?: Partial<PathBarLabels>;
}) {
  const size = useSize();
  const { breadcrumb } = { ...defaultPathBarLabels, ...labels };
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
      <nav
        aria-label={breadcrumb}
        className={cn(size.type.body, 'flex min-w-0 flex-1 items-center gap-2')}
      >
        {crumbs.map((crumb, index) => (
          <span key={crumb.label} className="flex min-w-0 items-center gap-2">
            {index > 0 && (
              <span aria-hidden className="text-muted-foreground">
                /
              </span>
            )}
            {crumb.onClick ? (
              <button
                type="button"
                className="truncate text-muted-foreground hover:text-foreground"
                onClick={crumb.onClick}
              >
                {crumb.label}
              </button>
            ) : (
              <span
                className="truncate text-foreground"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {crumb.label}
              </span>
            )}
          </span>
        ))}
      </nav>
      {children}
    </header>
  );
}

/**
 * A list page: its toolbar row, then the content at the wide or narrow measure. The path bar is
 * where a screen is named, so the title is the page's heading for the document outline only.
 */
export function Page({
  title,
  titleRef,
  toolbar,
  children,
  width = 'wide',
}: {
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  toolbar?: ReactNode;
  children: ReactNode;
  width?: 'wide' | 'narrow';
}) {
  return (
    <div className="h-full min-h-0 overflow-y-auto scroll-py-2">
      <div
        className={cn(
          'grid gap-6 px-[min(1.5rem,7.5%)] py-6',
          width === 'narrow' ? 'mx-auto w-full max-w-[720px]' : 'mx-auto w-full max-w-5xl',
        )}
      >
        <h1
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          data-slot="page-title"
          className="sr-only"
        >
          {title}
        </h1>
        {toolbar}
        {children}
      </div>
    </div>
  );
}

export function SectionLabel({ children, count }: { children: ReactNode; count?: number }) {
  const size = useSize();
  return (
    <h2
      className={cn(size.type.caption, 'm-0 flex items-center gap-2 text-muted-foreground')}
      style={{ fontVariationSettings: fontWeights.semibold }}
    >
      {children}
      {count !== undefined && <span className="tabular-nums">{count}</span>}
    </h2>
  );
}

/**
 * An empty list or view: its title says what belongs there; a line under it and one next step
 * at its foot are optional. `titleAction` is drawn right after the title, on its line, outside
 * it (a term's info icon), so the title still reads as itself.
 */
export function EmptyState({
  className,
  title,
  titleAction,
  text,
  action,
}: {
  title: ReactNode;
  className?: string;
  titleAction?: ReactNode;
  text?: string | undefined;
  action?: ReactNode;
}) {
  const size = useSize();
  return (
    <div
      data-slot="empty-state"
      className={cn(
        shape.container,
        'grid justify-items-center gap-1 border border-dashed border-border px-6 py-10 text-center',
        className,
      )}
    >
      {titleAction ? (
        // Aligned to its start with the title's line height, so an action centred on one line
        // stays on the title's first line when the title wraps.
        <span className={cn(size.type.body, 'inline-flex items-start gap-1')}>
          <b
            className={cn(size.type.body, 'text-foreground')}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {title}
          </b>
          {titleAction}
        </span>
      ) : (
        <b
          className={cn(size.type.body, 'text-foreground')}
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </b>
      )}
      {text ? (
        <p className={cn(size.type.caption, 'm-0 max-w-sm text-muted-foreground')}>{text}</p>
      ) : null}
      {action}
    </div>
  );
}
