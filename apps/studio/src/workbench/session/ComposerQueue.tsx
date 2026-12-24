import { type QueuedMeetingMessage, textAttachmentKey } from '@corral/contracts';
import type { SessionEntry } from '@corral/core';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  FileThumbnail,
  focusRing,
  SizeScope,
  Switch,
  Tooltip,
} from '@corral/react/components';
import { ArrowDown, CornerDownRight, Pencil, X } from '@corral/react/icons';
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';

export interface SessionQueue {
  queued: SessionEntry[];
  autoStart: boolean;
  autoStartShown?: boolean;
  onAutoStartChange: (value: boolean) => void;
  running: boolean;
  promotion?: {
    available: (entry: SessionEntry) => boolean;
    send: (entry: SessionEntry) => Promise<void>;
    busy: boolean;
    description?: string | undefined;
  };
  busy: boolean;
  onStart: ((entry: SessionEntry) => void) | undefined;
  onEdit: (entry: SessionEntry) => void;
  onRemove: (entry: SessionEntry) => void;
}

export interface MeetingQueue {
  message: QueuedMeetingMessage;
  recipients: string;
  onSend: (() => void) | undefined;
  onEdit: () => void;
  onRemove: () => void;
}

type Message = Pick<SessionEntry, 'text' | 'attachments' | 'images'>;
interface Row {
  id: string;
  message: Message;
  detail: ReactNode;
  send: {
    label: string;
    description?: string | undefined;
    run: () => void;
  } | null;
  busy?: boolean | undefined;
  edit: { kind: 'moveToDraft' | 'inPlace'; run: () => void };
  remove: () => void;
}

export function ComposerQueue({
  queue,
  open: openProp,
  onOpenChange,
}: {
  queue: SessionQueue | MeetingQueue | undefined;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const setOpen = onOpenChange ?? setOwn;
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const t = useTranslations('Sessions');
  const status = useTranslations('Status');
  const meeting = useTranslations('Meetings');
  const detail = (entry: SessionEntry) => {
    if (entry.steering?.status === 'not_delivered') return status('not_delivered');
    if (entry.steering?.status === 'delivery_unknown') return t('queueDeliveryUnknown');
    return entry.resend ? <ResendTime at={entry.resend.notBefore} /> : null;
  };
  if (!queue) return null;
  const rows: Row[] =
    'message' in queue
      ? [
          {
            id: queue.message.commandId,
            message: queue.message,
            detail: queue.recipients,
            send: queue.onSend ? { label: meeting('sendQueued'), run: queue.onSend } : null,
            edit: { kind: 'inPlace', run: queue.onEdit },
            remove: queue.onRemove,
          },
        ]
      : queue.queued.map((entry) => {
          const { promotion, onStart } = queue;
          const send = queue.running
            ? promotion?.available(entry)
              ? {
                  label: t('queueSendNow'),
                  description: promotion.description,
                  run: () => void promotion.send(entry),
                }
              : null
            : onStart
              ? { label: t('startNow'), run: () => onStart(entry) }
              : null;
          return {
            id: entry.entryId,
            message: entry,
            detail: detail(entry),
            send,
            busy: queue.busy || promotion?.busy,
            edit: { kind: 'moveToDraft', run: () => queue.onEdit(entry) },
            remove: () => queue.onRemove(entry),
          };
        });
  const first = rows[0];
  if (!first) return null;
  const regular = 'queued' in queue ? queue : null;
  const auto = regular && regular.autoStartShown !== false ? regular : null;
  const manual = regular?.running && !auto?.autoStart;
  const single = rows.length === 1;
  const open = openProp ?? own;
  const count = t('pendingMessages', { count: rows.length });
  const preview = first.message.text.replace(/\s+/g, ' ').trim();
  return (
    <section
      aria-label={t('queueHeading')}
      data-testid="composer-queue"
      data-queue-id={single ? first.id : undefined}
      className="flex min-w-0 flex-col-reverse"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== 'Escape' || !open) return;
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        setOpen(false);
        toggle.current?.focus();
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof HTMLTextAreaElement) setOpen(false);
      }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the toggle is the keyboard's way; a press on what lies above it opens the list too. */}
      <div
        className="relative flex h-9 min-w-0 cursor-pointer items-center gap-2 px-3 text-ui"
        onClick={(event) => {
          if (event.target instanceof Element && !event.target.closest('button')) setOpen(!open);
        }}
      >
        <CornerDownRight aria-hidden size={14} className="shrink-0 text-muted-foreground" />
        <span className={single ? 'sr-only' : 'shrink-0 whitespace-nowrap'}>{count}</span>
        {first.detail ? (
          <span className="shrink-0 text-caption text-muted-foreground">{first.detail}</span>
        ) : null}
        {manual ? (
          <span className="min-w-0 truncate text-caption text-muted-foreground @max-sm/composer-surface:sr-only">
            {t('startAfterRun')}
          </span>
        ) : null}
        {single ? <QueueFiles entry={first.message} /> : null}
        <span
          data-slot="queue-preview"
          className={`min-w-0 flex-1 truncate ${single ? '' : 'text-muted-foreground'}`}
        >
          {single ? preview : t('nextMessage', { text: preview })}
        </span>
        {single ? <QueueActions row={first} /> : null}
        <button
          ref={toggle}
          type="button"
          data-slot="queue-summary"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={count}
          onClick={() => setOpen(!open)}
          className={cn(
            'grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground after:absolute after:inset-0 after:rounded-[inherit] hover:text-foreground',
            focusRing,
          )}
        >
          <DisclosureChevron open={!open} size={13} className="text-current" />
        </button>
      </div>
      <Collapse id={panelId} open={open} hideWhenClosed>
        <div className="max-h-[min(24rem,45dvh)] min-w-0 overflow-y-auto overscroll-contain px-3 pt-2 text-body">
          {auto ? (
            <div className="py-1">
              <Switch
                label={t('autoStart')}
                title={t('autoStartHint')}
                checked={auto.autoStart}
                onToggle={() => auto.onAutoStartChange(!auto.autoStart)}
              />
            </div>
          ) : null}
          {manual ? (
            <div className="py-1 text-caption text-muted-foreground">{t('startAfterRun')}</div>
          ) : null}
          {rows.map((row) => (
            <div
              key={row.id}
              data-queue-id={single ? undefined : row.id}
              className="flex min-w-0 items-start gap-2 border-t border-border py-1"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
                <span className="whitespace-pre-wrap wrap-anywhere">{row.message.text}</span>
                <QueueFiles entry={row.message} />
                {row.detail ? (
                  <span className="text-caption text-muted-foreground">{row.detail}</span>
                ) : null}
              </div>
              {single ? null : <QueueActions row={row} />}
            </div>
          ))}
        </div>
      </Collapse>
    </section>
  );
}

function ResendTime({ at }: { at: string }) {
  const t = useTranslations('Sessions');
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const date = new Date(at);
  const day = (value: Date) => format.dateTime(value, { dateStyle: 'short' });
  const time = format.dateTime(
    date,
    day(date) === day(now) ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' },
  );
  return t('resendAt', { time });
}

function QueueActions({ row }: { row: Row }) {
  const t = useTranslations('Sessions');
  const {
    send,
    edit,
    remove,
    busy,
    message: { text },
  } = row;
  const move = edit.kind === 'moveToDraft';
  return (
    <SizeScope size="compact">
      <div className="relative z-10 flex shrink-0 items-center text-muted-foreground">
        {send ? (
          <Tooltip escapeThrough content={send.description ?? send.label}>
            <Button
              type="button"
              variant="ghost"
              className="text-foreground"
              aria-description={send.description}
              disabled={busy}
              onClick={send.run}
            >
              {send.label}
            </Button>
          </Tooltip>
        ) : null}
        <Tooltip escapeThrough content={t(move ? 'moveQueued' : 'editQueued')}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t(move ? 'moveQueuedMessage' : 'editQueuedMessage', { text })}
            disabled={busy}
            onClick={edit.run}
          >
            {move ? <ArrowDown /> : <Pencil />}
          </Button>
        </Tooltip>
        <Tooltip escapeThrough content={t('remove')}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('removeQueuedMessage', { text })}
            disabled={busy}
            onClick={remove}
          >
            <X />
          </Button>
        </Tooltip>
      </div>
    </SizeScope>
  );
}

function QueueFiles({ entry }: { entry: Message }) {
  const count = (entry.attachments?.length ?? 0) + (entry.images?.length ?? 0);
  const files = useMemo(
    () =>
      [
        ...(entry.attachments ?? []).map((item) => ({
          id: textAttachmentKey(item),
          name: item.name,
        })),
        ...(entry.images ?? []).map((item) => ({ id: item.imageId, name: item.name })),
      ]
        .slice(0, 3)
        .map(({ id, name }) => ({ id, file: new File([], name) })),
    [entry.attachments, entry.images],
  );
  const t = useTranslations('Sessions');
  if (!files.length) return null;
  return (
    <div className="relative z-10 flex items-center gap-1">
      {files.map(({ id, file }) => (
        <Tooltip key={id} content={file.name} escapeThrough>
          <span>
            <FileThumbnail file={file} size={24} />
          </span>
        </Tooltip>
      ))}
      {count > files.length ? (
        <span className="text-caption text-muted-foreground">
          {t('queueAttachments', { count })}
        </span>
      ) : null}
    </div>
  );
}
