import {
  Button,
  cn,
  FluidHoverHighlight,
  focusRing,
  fontWeights,
  SectionLabel,
  useFluidHover,
  useRegisterFluidHoverItem,
  useSize,
} from '@corral/react/components';
import { ArrowLeft, X } from '@corral/react/icons';
import {
  Children,
  type ComponentProps,
  createContext,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useRef,
} from 'react';
import { useTranslations } from 'use-intl';

const visible = (element: Element | null) => Boolean(element?.getClientRects().length);

function keepPlace(element: Element) {
  const top = element.getBoundingClientRect().top;
  return () => {
    if (!visible(element)) return;
    for (let scroller = element.parentElement; scroller; scroller = scroller.parentElement)
      scroller.scrollTop += element.getBoundingClientRect().top - top;
  };
}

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
  const settle = useRef<(() => void) | null>(null);
  const close = async (split: Element | null) => {
    const row = [...(split?.querySelectorAll<HTMLElement>('[data-library-item]') ?? [])].find(
      (item) => item.dataset.libraryItem === detail?.id,
    );
    const back = visible(row ?? null) && row ? keepPlace(row) : null;
    if ((await onClose()) === false) return;
    requestAnimationFrame(() => {
      back?.();
      row?.focus({ preventScroll: Boolean(back) });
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
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the open detail from the list too.
    <div
      data-library-split
      className="@container min-w-0"
      onKeyDown={detail ? onKeyDown : undefined}
      onClickCapture={({ target }) => {
        const item = target instanceof Element && target.closest('[data-library-item]');
        settle.current = item ? keepPlace(item) : null;
      }}
    >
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
          <aside
            key={detail.id}
            aria-label={detail.label}
            ref={(panel) => {
              if (panel) {
                settle.current?.();
                settle.current = null;
              }
              const focused = document.activeElement;
              if (panel && !panel.contains(focused) && !visible(focused))
                panel.querySelector<HTMLElement>('[data-library-close]')?.focus();
            }}
            className={cn(
              'flex min-w-0 flex-col gap-4 text-body',
              'transition-[opacity,translate] duration-(--duration-moderate) ease-(--ease-out-soft) starting:translate-x-2 starting:opacity-0 motion-reduce:transition-none',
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
            {wide ? (
              detail.children
            ) : (
              <div className="@container/detail flex min-w-0 flex-col gap-4">{detail.children}</div>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

const HoverItem = createContext<{
  register: ReturnType<typeof useFluidHover>['registerItem'];
  index: number;
} | null>(null);

const GRIDS = {
  one: '',
  tiles: '[grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))]',
  wide: '[grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]',
} as const;

export function LibraryTiles({
  columns = 'tiles',
  children,
  ...props
}: {
  columns?: keyof typeof GRIDS;
  'aria-label'?: string;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(container, { axis: 'xy' });
  const { onMouseEnter, onMouseMove, onMouseLeave } = hover.handlers;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: The pointer only moves the shared hover fill.
    <div
      ref={container}
      onMouseEnter={onMouseEnter}
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      className="relative min-w-0"
    >
      <FluidHoverHighlight hover={hover} className="z-1 rounded-xl" />
      <ul {...props} className={cn('m-0 grid min-w-0 list-none gap-2 p-0', GRIDS[columns])}>
        {Children.toArray(children).map((child, index) => (
          <HoverItem
            key={isValidElement(child) ? child.key : index}
            value={{ register: hover.registerItem, index }}
          >
            {child}
          </HoverItem>
        ))}
      </ul>
    </div>
  );
}

export function LibraryTile({ className, ref, ...props }: ComponentProps<'button'>) {
  const button = useRef<HTMLButtonElement | null>(null);
  const item = useContext(HoverItem);
  const compact = useSize().variant === 'compact';
  useRegisterFluidHoverItem(item?.register, item?.index, button);
  return (
    <li className="min-w-0 rounded-xl bg-card">
      <button
        type="button"
        {...props}
        ref={(element) => {
          button.current = element;
          if (typeof ref === 'function') ref(element);
          else if (ref) ref.current = element;
        }}
        className={cn(
          'relative z-2 flex size-full min-w-0 cursor-pointer items-center rounded-xl border border-border-subtle text-left',
          compact ? 'gap-2.5 p-2.5' : 'gap-3 p-3',
          'transition-colors duration-(--duration-fast) aria-pressed:border-border aria-pressed:bg-active motion-reduce:transition-none',
          focusRing,
          className,
        )}
      />
    </li>
  );
}

export function LibraryGroup({
  title,
  count,
  columns,
  children,
}: {
  title: string;
  count: number;
  columns?: ComponentProps<typeof LibraryTiles>['columns'];
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <SectionLabel count={count}>{title}</SectionLabel>
      <LibraryTiles {...(columns ? { columns } : {})}>{children}</LibraryTiles>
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
  const { type } = useSize();
  return (
    <LibraryTile data-library-item={id} aria-pressed={chosen} {...props}>
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-lg bg-hover text-muted-foreground [&_svg]:size-4.5"
      >
        {tile}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn('min-w-0 truncate text-foreground', type.body)}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {name}
          </span>
          {status}
        </span>
        {note ? (
          <span className={cn('truncate text-muted-foreground', type.caption)}>{note}</span>
        ) : null}
      </span>
    </LibraryTile>
  );
}
