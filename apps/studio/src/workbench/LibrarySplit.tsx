import { Button, cn, focusRing, fontWeights } from '@corral/react/components';
import { ArrowLeft, X } from '@corral/react/icons';
import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { useTranslations } from 'use-intl';

const visible = (element: Element | null) => Boolean(element?.getClientRects().length);

export function LibrarySplit({
  list,
  detail,
  onClose,
  wide = false,
}: {
  list: ReactNode;
  detail?:
    | {
        id: string;
        label: string;
        title?: ReactNode;
        actions?: ReactNode;
        children: ReactNode;
      }
    | undefined;
  /** False keeps the item open, as when a draft is not to be left. */
  onClose: () => unknown;
  wide?: boolean;
}) {
  const t = useTranslations('Library');
  const close = async (split: Element | null) => {
    const item = detail?.id;
    if ((await onClose()) === false) return;
    requestAnimationFrame(() => {
      for (const row of split?.querySelectorAll<HTMLElement>('[data-library-item]') ?? [])
        if (row.dataset.libraryItem === item) row.focus();
    });
  };
  const splitOf = (element: Element) => element.closest('[data-library-split]');
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    void close(splitOf(event.currentTarget));
  };
  return (
    <div data-library-split className="@container min-w-0">
      <div className="flex min-w-0 items-start gap-6">
        <div
          className={cn(
            'min-w-0',
            detail && '@max-3xl:hidden',
            detail && wide ? 'w-64 shrink-0' : 'flex-1',
          )}
        >
          {list}
        </div>
        {detail ? (
          // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the panel from anywhere in it.
          <aside
            key={detail.id}
            aria-label={detail.label}
            onKeyDown={onKeyDown}
            ref={(panel) => {
              const focused = document.activeElement;
              if (panel && !panel.contains(focused) && !visible(focused))
                panel.querySelector<HTMLElement>('[data-library-close]')?.focus();
            }}
            className={cn(
              'flex min-w-0 flex-col gap-4 text-body',
              wide
                ? 'flex-1'
                : '@max-3xl:flex-1 @3xl:sticky @3xl:top-0 @3xl:max-h-[calc(100dvh-7.5rem)] @3xl:w-88 @3xl:shrink-0 @3xl:overflow-y-auto @3xl:rounded-xl @3xl:border @3xl:border-border @3xl:bg-card @3xl:p-4',
            )}
          >
            <div className="flex min-h-7 items-center gap-1">
              <Button
                data-library-close
                variant="ghost"
                size="icon-compact"
                aria-label={t('closeDetail')}
                className={cn('-ml-1.5', !wide && '@3xl:order-last @3xl:-mr-1.5 @3xl:ml-0')}
                onClick={(event) => void close(splitOf(event.currentTarget))}
              >
                <ArrowLeft aria-hidden className={cn(!wide && '@3xl:hidden')} />
                {wide ? null : <X aria-hidden className="@max-3xl:hidden" />}
              </Button>
              {detail.title ?? (
                <h2
                  className="min-w-0 flex-1 text-subtitle text-foreground [overflow-wrap:anywhere]"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {detail.label}
                </h2>
              )}
              {detail.actions}
            </div>
            {detail.children}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

export function LibraryGroup({
  title,
  count,
  aside,
  columns = true,
  children,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  columns?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <h2
          className="text-body text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </h2>
        {count === undefined ? null : (
          <span className="text-caption text-muted-foreground tabular-nums">{count}</span>
        )}
        {aside ? <div className="ml-auto flex items-center gap-2">{aside}</div> : null}
      </div>
      <ul
        className={cn(
          'm-0 grid min-w-0 list-none gap-2 p-0',
          columns && '[grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))]',
        )}
      >
        {children}
      </ul>
    </section>
  );
}

export function LibraryItem({
  id,
  tile,
  name,
  note,
  status,
  chosen,
  ...props
}: Omit<ComponentProps<'button'>, 'name' | 'children'> & {
  id: string;
  tile: ReactNode;
  name: string;
  note?: ReactNode;
  status?: ReactNode;
  chosen: boolean;
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        data-library-item={id}
        aria-pressed={chosen}
        {...props}
        className={cn(
          'flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border/60 p-3 text-left',
          'transition-colors hover:bg-hover aria-pressed:border-border aria-pressed:bg-active motion-reduce:transition-none',
          focusRing,
        )}
      >
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-subtle text-muted-foreground [&_svg]:size-4.5"
        >
          {tile}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className="min-w-0 truncate text-body text-foreground"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {name}
            </span>
            {status}
          </span>
          {note ? (
            <span className="truncate text-caption text-muted-foreground">{note}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}
