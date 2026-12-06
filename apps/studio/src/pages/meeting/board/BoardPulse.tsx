import type { MeetingView } from '@corral/contracts';
import { chipClass, fontWeights } from '@corral/react/components';
import { PanelRight } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { boardPulse, LANES, type LaneId } from './boardModel.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

export function BoardPulse({
  view,
  seen,
  onOpen,
}: {
  view: MeetingView;
  seen: number;
  onOpen(target: { lane: LaneId | null; card: string | null }): void;
}) {
  const t = useTranslations('MeetingBoard');
  const pulse = boardPulse(view, seen);
  if (pulse.empty) return null;
  return (
    <ul
      data-board-pulse
      aria-label={t('title')}
      className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 pb-3"
    >
      <li aria-hidden="true" className="flex ps-1 text-muted-foreground">
        <PanelRight className="size-4" />
      </li>
      {LANES.filter((lane) => pulse.counts[lane] > 0).map((lane) => (
        <li key={lane} className="flex min-w-0">
          <button
            type="button"
            data-pulse-lane={lane}
            className={chipClass}
            onClick={() => onOpen({ lane, card: pulse.fresh[lane] })}
          >
            {pulse.fresh[lane] ? (
              <span data-pulse-fresh className="flex size-1.5 shrink-0">
                <span className="size-1.5 rounded-full bg-emphasis pulse-soft" />
                <span className="sr-only">{t('fresh')}</span>
              </span>
            ) : null}
            <span className="truncate">{t(`lanes.${lane}`)}</span>
            <span className="text-foreground tabular-nums" style={semibold}>
              {pulse.counts[lane]}
            </span>
          </button>
        </li>
      ))}
      {pulse.gate.kind === 'waiting' ? null : (
        <li className="flex min-w-0">
          <button
            type="button"
            data-pulse-gate={pulse.gate.kind}
            className={chipClass}
            onClick={() => onOpen({ lane: null, card: null })}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${pulse.gate.kind === 'decision' ? 'bg-success' : 'bg-warning'}`}
            />
            <span className="truncate">
              {pulse.gate.kind === 'decision'
                ? t('pulse.decision', { number: pulse.gate.number })
                : t('pulse.candidate')}
            </span>
          </button>
        </li>
      )}
      {pulse.reading ? (
        <li role="status" className="shimmer-text px-2.5 text-caption">
          {t('liveNotes.reading')}
        </li>
      ) : null}
    </ul>
  );
}
