import {
  Button,
  cn,
  focusRing,
  Popover,
  PopoverPopup,
  ScrollArea,
  Tooltip,
} from '@corral/react/components';
import { type KeyboardEvent, type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../commandRegistry.ts';
import { type OutlineItem, outlineTicks, RAIL_FROM } from './conversationOutline.ts';
import { focusOrigin } from './focusOrigin.ts';

export const OUTLINE_COMMAND = 'search:outline';

function moveInList(event: KeyboardEvent<HTMLElement>) {
  const rows = [...event.currentTarget.querySelectorAll('button')];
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
}: {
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
  const show = (at: string | undefined, beside: boolean) => {
    opener.current = beside ? rail.current : focusOrigin();
    setFocused(null);
    setOpen({ at, beside });
  };
  const jump = (id: string) => {
    opener.current = null;
    setOpen(null);
    onJump(id);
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
  const ticks = overflows && items.length >= RAIL_FROM ? outlineTicks(items.length) : [];
  const currentAt = items.findIndex((item) => item.id === current);
  const first = open?.at ?? items[0]?.id;
  const reachable = items.some((item) => item.id === focused) ? focused : first;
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
            const item = tick && items[tick.start];
            const pointed = event.detail > 0 && item;
            const touch = (event.nativeEvent as PointerEvent).pointerType === 'touch';
            if (pointed && !touch && tick.end - tick.start === 1) jump(item.id);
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
                  tick.end - tick.start === 1
                    ? name(items[tick.start])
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
          <ScrollArea scrollFade className="min-w-0" viewportClassName="max-h-96 [&>div]:!min-w-0">
            <ol className="m-0 flex list-none flex-col p-1" onKeyDown={moveInList}>
              {items.map((item, index) => (
                <li key={item.id}>
                  <Button
                    ref={
                      item.id === first
                        ? (row) => {
                            if (!row || row === start.current) return;
                            start.current = row;
                            row.scrollIntoView?.({ block: 'center' });
                          }
                        : undefined
                    }
                    variant="ghost"
                    size="compact"
                    tabIndex={item.id === reachable ? 0 : -1}
                    aria-current={item.id === current ? 'location' : undefined}
                    className="w-full justify-start gap-2 text-left aria-[current]:bg-active"
                    onFocus={() => setFocused(item.id)}
                    onClick={() => jump(item.id)}
                  >
                    <span className="min-w-5 shrink-0 text-right text-caption text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <span className="truncate text-foreground">{name(item)}</span>
                  </Button>
                </li>
              ))}
            </ol>
          </ScrollArea>
        </PopoverPopup>
      </Popover>
    </>
  );
}
