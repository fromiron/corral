import { historyStops, type RunHistory, type RunSessionStore } from '@corral/react';
import { Button, formatClock } from '@corral/react/components';
import { ChevronLeft, ChevronRight, History, Pause, Play } from '@corral/react/icons';
import { type Ref, useEffect, useEffectEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

const REPLAY_STEP_MS = 500;

export function RunTimePoint({
  session,
  atSeq,
  history,
  active,
  playRef,
  onMove,
  onLive,
}: {
  session: RunSessionStore;
  atSeq: number;
  history: RunHistory;
  active: boolean;
  playRef: Ref<HTMLButtonElement>;
  onMove: (seq: number) => void;
  onLive: () => void;
}) {
  const t = useTranslations('RunMonitor');
  const total = useStore(session, (s) => s.projection?.lastSeq ?? 0);
  const stops = useStore(
    session,
    useShallow((s) => historyStops(s.events, atSeq)),
  );
  const [cursor, setCursor] = useState(atSeq);
  const [playback, setPlayback] = useState<{ expectedSeq: number; endSeq: number } | null>(null);
  const moved = cursor !== atSeq;
  if (moved) setCursor(atSeq);
  const canPlay = active && history.status === 'ready' && atSeq < total;
  if (
    playback &&
    (!canPlay || atSeq >= playback.endSeq || (moved && atSeq !== playback.expectedSeq))
  )
    setPlayback(null);
  const nextFrame =
    canPlay && playback?.expectedSeq === atSeq && playback.endSeq > atSeq
      ? Math.min(stops.next ?? playback.endSeq, playback.endSeq)
      : null;
  const playNext = useEffectEvent(() => {
    if (nextFrame === null || !playback) return;
    setPlayback({ expectedSeq: nextFrame, endSeq: playback.endSeq });
    onMove(nextFrame);
  });
  useEffect(() => {
    if (nextFrame === null) return;
    const timer = setTimeout(playNext, REPLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [nextFrame]);
  const move = (seq: number | null) => {
    setPlayback(null);
    if (seq !== null) onMove(seq);
  };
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
      <span className="text-muted-foreground">{t('timePoint.readOnly')}</span>
      {history.status === 'ready' && total === 0 ? (
        <span className="text-muted-foreground">{t('timePoint.noEvents')}</span>
      ) : null}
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
          onClick={() => move(stops.previous)}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-compact"
          ref={canPlay ? playRef : undefined}
          aria-label={t(playback ? 'timePoint.pause' : 'timePoint.play')}
          title={t(playback ? 'timePoint.pause' : 'timePoint.play')}
          disabled={!playback && !canPlay}
          onClick={() => setPlayback(playback ? null : { expectedSeq: atSeq, endSeq: total })}
        >
          {playback ? <Pause /> : <Play />}
        </Button>
        <Button
          variant="ghost"
          size="icon-compact"
          aria-label={t('timePoint.next')}
          title={t('timePoint.next')}
          disabled={stops.next === null}
          onClick={() => move(stops.next)}
        >
          <ChevronRight />
        </Button>
        <Button
          variant="secondary"
          size="compact"
          ref={!canPlay ? playRef : undefined}
          onClick={() => {
            setPlayback(null);
            onLive();
          }}
        >
          {t('timePoint.live')}
        </Button>
      </span>
    </section>
  );
}
