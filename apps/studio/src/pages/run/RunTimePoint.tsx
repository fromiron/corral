import { historyStops, type RunHistory, type RunSessionStore } from '@corral/react';
import { Button, formatClock } from '@corral/react/components';
import { ChevronLeft, ChevronRight, History } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

export function RunTimePoint({
  session,
  atSeq,
  history,
  onMove,
  onLive,
}: {
  session: RunSessionStore;
  atSeq: number;
  history: RunHistory;
  onMove: (seq: number) => void;
  onLive: () => void;
}) {
  const t = useTranslations('RunMonitor');
  const total = useStore(session, (s) => s.projection?.lastSeq ?? 0);
  const stops = useStore(
    session,
    useShallow((s) => historyStops(s.events, atSeq)),
  );
  const first = history.events[0]?.recordedAt;
  const last = history.events.at(-1)?.recordedAt;
  const elapsed = first && last ? formatClock(Date.parse(last) - Date.parse(first)) : null;
  return (
    <section
      aria-label={t('timePoint.label')}
      data-testid="run-time-point"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted px-4 py-1.5 text-caption"
    >
      <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
        <History aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span data-testid="run-time-point-at">{t('timePoint.at', { seq: atSeq, total })}</span>
        {elapsed ? <span className="text-muted-foreground">· {elapsed}</span> : null}
      </span>
      {history.status === 'loading' ? (
        <span role="status" className="text-muted-foreground">
          {t('timePoint.loading', { seq: history.projection.lastSeq })}
        </span>
      ) : null}
      {history.status === 'gap' ? (
        <span role="alert">{t('timePoint.gap', { seq: history.projection.lastSeq })}</span>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon-compact"
          aria-label={t('timePoint.previous')}
          title={t('timePoint.previous')}
          disabled={stops.previous === null}
          onClick={() => stops.previous !== null && onMove(stops.previous)}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-compact"
          aria-label={t('timePoint.next')}
          title={t('timePoint.next')}
          disabled={stops.next === null}
          onClick={() => stops.next !== null && onMove(stops.next)}
        >
          <ChevronRight />
        </Button>
        <Button variant="secondary" size="compact" onClick={onLive}>
          {t('timePoint.live')}
        </Button>
      </span>
    </section>
  );
}
