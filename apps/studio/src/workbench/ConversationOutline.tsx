import {
  Button,
  cn,
  focusRing,
  Popover,
  PopoverPopup,
  ScrollArea,
  Tooltip,
} from '@corral/react/components';
import { type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../commandRegistry.ts';
import {
  type OutlineExtra,
  type OutlineItem,
  type OutlineKind,
  outlineRow,
  outlineTicks,
  RAIL_FROM,
} from './conversationOutline.ts';
import { focusOrigin } from './focusOrigin.ts';

export const OUTLINE_COMMAND = 'search:outline';
const KINDS = ['question', 'dissent', 'decision', 'handoff'] as const;

function moveInList(event: KeyboardEvent<HTMLElement>) {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-outline-item]')];
  const at = rows.findIndex((row) => row === document.activeElement);
  const to = {
    ArrowDown: Math.min(at + 1, rows.length - 1),
    ArrowUp: Math.max(at - 1, 0),
    Home: 0,
    End: rows.length - 1,
  }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  rows[to]?.focus();
}

export function ConversationOutline({
  items,
  current,
  overflows,
  view,
  onJump,
  rail: marked = true,
  onOpen,
  onElsewhere,
  onRetryHandoffs,
}: Partial<OutlineExtra> & {
  items: readonly OutlineItem[];
  current: string | null;
  overflows: boolean;
  view: RefObject<HTMLElement | null>;
  onJump: (id: string) => void;
}) {
  const t = useTranslations('Outline');
  const cmd = useTranslations('Commands');
  const rail = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState<{ at: string | undefined; beside: boolean } | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [only, setOnly] = useState<OutlineKind | null>(null);
  const show = (at: string | undefined, beside: boolean) => {
    opener.current = beside ? rail.current : focusOrigin();
    setFocused(null);
    setOnly(null);
    setOpen({ at, beside });
    onOpen?.();
  };
  const jump = (item: OutlineItem) => {
    opener.current = null;
    setOpen(null);
    if (outlineRow(item) === null) onElsewhere?.(item.id);
    else onJump(item.id);
  };
  useRegisterCommands('conversation-outline', [
    {
      id: OUTLINE_COMMAND,
      title: t('title'),
      group: cmd('groups.go'),
      keywords: ['목차', '질문', 'outline', 'messages', 'questions'],
      run: () => show(current ?? undefined, false),
    },
  ]);
  const name = (item: OutlineItem | undefined) => item?.text || t('attachment');
  const kindOf = (item: OutlineItem) => item.kind ?? 'question';
  const placed = items.filter((item) => outlineRow(item) !== null);
  const ticks =
    marked && overflows && placed.length >= RAIL_FROM ? outlineTicks(placed.length) : [];
  const currentAt = placed.findIndex((item) => item.id === current);
  const numbers = new Map(
    items.filter((item) => kindOf(item) === 'question').map((item, index) => [item.id, index + 1]),
  );
  const counts = KINDS.map((kind) => ({
    kind,
    count: items.filter((item) => kindOf(item) === kind).length,
  })).filter(({ kind, count }) => count > 0 || (kind === 'handoff' && onRetryHandoffs));
  const kept = only && counts.some(({ kind }) => kind === only) ? only : null;
  const shown = items.filter((item) => !kept || kindOf(item) === kept);
  const first = shown.some((item) => item.id === open?.at) ? open?.at : shown[0]?.id;
  const reachable = shown.some((item) => item.id === focused) ? focused : first;
  const numbered = !kept || kept === 'question';
  const inset = numbered ? 'ps-10' : 'ps-3';
  const row = (item: OutlineItem, said: boolean) => (
    <li key={item.id}>
      <Button
        ref={
          item.id === first
            ? (node) => {
                if (!node || node === start.current) return;
                start.current = node;
                node.scrollIntoView?.({ block: 'center' });
              }
            : undefined
        }
        variant="ghost"
        size="compact"
        data-outline-item={item.id}
        tabIndex={item.id === reachable ? 0 : -1}
        aria-current={item.id === current ? 'location' : undefined}
        className="w-full justify-start gap-2 text-left aria-[current]:bg-active"
        onFocus={() => setFocused(item.id)}
        onClick={() => jump(item)}
      >
        {numbered ? (
          <span className="min-w-5 shrink-0 text-right text-caption text-muted-foreground tabular-nums">
            {numbers.get(item.id)}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-foreground">{name(item)}</span>
        {item.note || (!said && kindOf(item) !== 'question') ? (
          <span className="shrink-0 text-caption text-muted-foreground">
            {item.note ?? t(`kind.${kindOf(item)}`)}
          </span>
        ) : null}
      </Button>
    </li>
  );
  const apart = (place: 'board' | 'handoff'): ReactNode => {
    const handed = place === 'handoff';
    const loose = shown.filter(
      (item) => outlineRow(item) === null && (kindOf(item) === 'handoff') === handed,
    );
    const retry = handed && (!kept || kept === 'handoff') ? onRetryHandoffs : undefined;
    if (!loose.length && !retry) return null;
    const heading = handed ? t('kind.handoff') : t('board');
    return (
      <section key={place} aria-label={heading} className="pt-2">
        {kept === 'handoff' ? null : (
          <h3 className={cn('pe-2 pb-0.5 text-caption text-muted-foreground', inset)}>{heading}</h3>
        )}
        <ol className="m-0 flex list-none flex-col p-0">
          {loose.map((item) => row(item, handed || kept !== null))}
        </ol>
        {retry ? (
          <p role="status" className={cn('flex items-center gap-2 pe-1 text-caption', inset)}>
            <span className="min-w-0 flex-1 text-muted-foreground">{t('handoffsFailed')}</span>
            <Button variant="ghost" size="compact" onClick={retry}>
              {t('retry')}
            </Button>
          </p>
        ) : null}
      </section>
    );
  };
  return (
    <>
      {ticks.length ? (
        <button
          ref={rail}
          type="button"
          aria-label={t('title')}
          aria-haspopup="dialog"
          aria-expanded={open?.beside ?? false}
          data-testid="outline-rail"
          className={cn(
            'absolute top-14 right-[calc(var(--timeline-gutter,0px)+4px)] bottom-(--composer-h) my-auto hidden h-fit w-7 cursor-pointer flex-col rounded-lg py-1 @min-[53rem]/chat-view:flex',
            focusRing,
          )}
          onClick={(event) => {
            const mark = (event.target as Element).closest<HTMLElement>('[data-outline-tick]');
            const tick = mark ? ticks[Number(mark.dataset.outlineTick)] : undefined;
            const item = tick && placed[tick.start];
            const pointed = event.detail > 0 && item;
            const touch = (event.nativeEvent as PointerEvent).pointerType === 'touch';
            if (pointed && !touch && tick.end - tick.start === 1) jump(item);
            else show((pointed ? item.id : current) ?? undefined, true);
          }}
        >
          {ticks.map((tick, index) => {
            const here = currentAt >= tick.start && currentAt < tick.end;
            return (
              <Tooltip
                key={tick.start}
                side="left"
                className="max-w-64"
                {...(open ? { forceOpen: false } : {})}
                content={
                  tick.end - tick.start === 1 || numbers.size < placed.length
                    ? name(placed[tick.start])
                    : t('range', { from: tick.start + 1, to: tick.end })
                }
              >
                <span
                  data-outline-tick={index}
                  data-current={here || undefined}
                  className="group/tick flex h-2.5 items-center justify-end pr-1"
                >
                  <span
                    className={cn(
                      'h-0.5 rounded-full transition-[width,background-color] group-hover/tick:w-5 group-hover/tick:bg-foreground',
                      here ? 'w-5 bg-foreground' : 'w-2.5 bg-muted-foreground/45',
                    )}
                  />
                </span>
              </Tooltip>
            );
          })}
        </button>
      ) : null}
      <Popover open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
        <PopoverPopup
          aria-label={t('title')}
          data-testid="conversation-outline"
          width="md"
          padding="none"
          side={open?.beside ? 'left' : 'bottom'}
          align={open?.beside ? 'center' : 'end'}
          anchor={
            open?.beside
              ? rail
              : {
                  getBoundingClientRect: () => {
                    const area = view.current?.getBoundingClientRect() ?? new DOMRect();
                    return new DOMRect(area.right - 12, area.top, 0, 0);
                  },
                }
          }
          initialFocus={start}
          finalFocus={() => (opener.current?.isConnected ? opener.current : false)}
        >
          {counts.length > 1 ? (
            <fieldset className="flex flex-wrap gap-0.5 border-b border-border/60 p-1">
              <legend className="sr-only">{t('filter')}</legend>
              {[{ kind: null, count: 0 }, ...counts].map(({ kind, count }) => (
                <Button
                  key={kind ?? 'all'}
                  size="compact"
                  variant={kept === kind ? 'secondary' : 'ghost'}
                  data-kind={kind ?? 'all'}
                  aria-pressed={kept === kind}
                  onClick={() => setOnly(kind)}
                >
                  {t(`kind.${kind ?? 'all'}`)}
                  {count ? (
                    <span className="text-muted-foreground tabular-nums">{count}</span>
                  ) : null}
                </Button>
              ))}
            </fieldset>
          ) : null}
          <ScrollArea scrollFade className="min-w-0" viewportClassName="max-h-96 [&>div]:!min-w-0">
            <nav aria-label={t('title')} className="p-1" onKeyDown={moveInList}>
              <ol className="m-0 flex list-none flex-col p-0">
                {shown
                  .filter((item) => outlineRow(item) !== null)
                  .map((item) => row(item, kept !== null))}
              </ol>
              {(['board', 'handoff'] as const).map(apart)}
            </nav>
          </ScrollArea>
        </PopoverPopup>
      </Popover>
    </>
  );
}
