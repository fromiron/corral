import { type QueuedMeetingMessage, textAttachmentKey } from '@corral/contracts';
import type { SessionEntry } from '@corral/core';
import {
  ActivityBar,
  type ActivityBarProps,
  Button,
  FileThumbnail,
  SizeScope,
  Switch,
  Tooltip,
} from '@corral/react/components';
import { ArrowDown, ArrowUp, ListEnd, Pencil, X } from '@corral/react/icons';
import { type ReactNode, useMemo } from 'react';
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
  ...activity
}: Omit<ActivityBarProps, 'queue'> & { queue?: SessionQueue | MeetingQueue | undefined }) {
  const t = useTranslations('Sessions');
  const status = useTranslations('Status');
  const meeting = useTranslations('Meetings');
  const detail = (entry: SessionEntry) => {
    if (entry.steering?.status === 'not_delivered') return status('not_delivered');
    if (entry.steering?.status === 'delivery_unknown') return t('queueDeliveryUnknown');
    return entry.resend ? <ResendTime at={entry.resend.notBefore} /> : null;
  };
  const rows: Row[] = !queue
    ? []
    : 'message' in queue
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
  if (
    !first &&
    !activity.line &&
    !activity.keepLine &&
    !activity.announcements &&
    !activity.leading &&
    !activity.end
  )
    return null;
  const regular = queue && 'queued' in queue ? queue : null;
  const auto = regular && regular.autoStartShown !== false ? regular : null;
  const manual = regular?.running && !auto?.autoStart;
  const needsResponse = Boolean(
    activity.response ||
      activity.line?.approval ||
      activity.line?.shimmer ||
      activity.line?.glyph === 'waiting',
  );
  const urgent = needsResponse || activity.line?.warning;
  const inline = !!first && rows.length === 1 && !needsResponse;
  const count = t('pendingMessages', { count: rows.length });
  const preview = first?.message.text.replace(/\s+/g, ' ').trim() ?? '';
  const summary = first ? (
    <>
      <span
        className={
          urgent
            ? 'sr-only'
            : 'shrink-0 whitespace-nowrap text-foreground @max-sm/composer-surface:sr-only'
        }
      >
        {count}
      </span>
      <span
        aria-hidden
        className={`inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground ${urgent ? '' : '@sm/composer-surface:hidden'}`}
      >
        <ListEnd className="size-3.5" />
        {rows.length}
      </span>
      {!urgent ? (
        <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
          {first.detail ? (
            <span className="truncate text-caption text-muted-foreground">{first.detail}</span>
          ) : null}
          {manual ? (
            <span className="truncate text-caption text-muted-foreground">
              {t('startAfterRun')}
            </span>
          ) : null}
          {inline ? <QueueFiles entry={first.message} /> : null}
          <span className="min-w-0 truncate">
            {rows.length > 1 ? t('nextMessage', { text: preview }) : preview}
          </span>
        </span>
      ) : null}
    </>
  ) : null;
  const details = (
    <div className="min-w-0 text-body">
      {activity.line?.warning && activity.line.text ? (
        <p className="wrap-anywhere py-1 text-warning">{activity.line.text}</p>
      ) : null}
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
          data-queue-id={rows.length > 1 ? row.id : undefined}
          className="flex min-w-0 items-start gap-2 border-t border-border py-1"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
            <span className="whitespace-pre-wrap wrap-anywhere">{row.message.text}</span>
            <QueueFiles entry={row.message} />
            {row.detail ? (
              <span className="text-caption text-muted-foreground">{row.detail}</span>
            ) : null}
          </div>
          {!inline ? <QueueActions row={row} /> : null}
        </div>
      ))}
    </div>
  );
  return (
    <section
      aria-label={first ? t('queueHeading') : undefined}
      data-queue-id={rows.length === 1 ? first?.id : undefined}
      className="min-w-0"
    >
      <ActivityBar
        {...activity}
        queue={
          first
            ? {
                label: count,
                summary,
                actions: inline ? <QueueActions row={first} /> : null,
                details,
              }
            : undefined
        }
      />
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
      <div className="flex shrink-0 items-center text-muted-foreground">
        {send ? (
          <Tooltip escapeThrough content={send.description ?? send.label}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={send.label}
              aria-description={send.description}
              disabled={busy}
              onClick={send.run}
            >
              <ArrowUp />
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
    <div className="flex items-center gap-1">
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
