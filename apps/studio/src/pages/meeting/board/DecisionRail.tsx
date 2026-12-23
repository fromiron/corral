import { Button, chipClass, cn, focusRing, fontWeights, Tooltip } from '@corral/react/components';
import {
  ArrowUpRight,
  CircleDashed,
  List,
  PanelRightClose,
  Pin,
  Presentation,
} from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { type AnchorItem, conclusionOf, type DecisionTrail } from './boardModel.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const SHOWN_ANCHORS = 4;
const SHOWN_CONCLUSIONS = 2;

export interface DecisionJump {
  roundId: string | null;
  pointId: string;
  cardId: string;
}

const dot = (state: AnchorItem['state']) =>
  state === 'open' ? (
    <CircleDashed aria-hidden="true" className="mt-1 size-3 shrink-0 text-muted-foreground" />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        'mt-1.5 ms-0.5 me-0.5 size-2 shrink-0 rounded-full',
        state === 'decided' ? 'bg-success' : 'bg-warning',
      )}
    />
  );

const freshDot = (label: string) => (
  <span data-strip-fresh className="flex size-1.5 shrink-0">
    <span className="size-1.5 rounded-full bg-emphasis pulse-soft" />
    <span className="sr-only">{label}</span>
  </span>
);

export function AnchorWidget({
  trail,
  fresh,
  onJump,
  onOpenBoard,
  onOutline,
  onCollapse,
}: {
  trail: DecisionTrail;
  fresh: boolean;
  onJump(jump: DecisionJump): void;
  onOpenBoard(): void;
  onOutline(): void;
  onCollapse(): void;
}) {
  const t = useTranslations('MeetingBoard');
  const to = useTranslations('Outline');
  return (
    <aside
      data-anchor-widget
      aria-label={t('anchors.title')}
      className="meeting-rail min-h-0 w-60 shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain py-3 pe-3 text-body"
    >
      <div className="flex min-w-0 items-center gap-2 ps-2">
        <h2 className="min-w-0 flex-1 truncate text-caption text-muted-foreground" style={semibold}>
          {t('anchors.title')}
        </h2>
        {trail.reading ? (
          <span role="status" className="shimmer-text shrink-0 text-caption">
            {t('liveNotes.reading')}
          </span>
        ) : null}
        <Tooltip content={to('title')}>
          <Button
            variant="ghost"
            size="icon"
            data-anchor-outline
            aria-label={to('title')}
            onClick={onOutline}
          >
            <List />
          </Button>
        </Tooltip>
        <Tooltip content={t('anchors.collapse')}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('anchors.collapse')}
            onClick={onCollapse}
          >
            <PanelRightClose />
          </Button>
        </Tooltip>
      </div>
      <ol className="flex min-w-0 flex-col">
        {trail.anchors.slice(0, SHOWN_ANCHORS).map((item) => (
          <li key={item.id} className="flex min-w-0">
            <button
              type="button"
              data-anchor={item.id}
              data-anchor-state={item.state}
              className={cn(
                'flex w-full min-w-0 items-start gap-2 rounded-lg p-2 text-start transition-colors duration-(--duration-fast) hover:bg-hover',
                focusRing,
              )}
              onClick={() =>
                onJump({ roundId: item.roundId, pointId: item.id, cardId: item.cardId })
              }
            >
              {dot(item.state)}
              <span className="grid min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-1.5 text-caption text-muted-foreground">
                  <span className="min-w-0 truncate">{item.label}</span>
                  {item.state === 'review' ? (
                    <span data-anchor-review className="shrink-0 text-warning">
                      {t('anchors.review')}
                    </span>
                  ) : item.state === 'contesting' && item.note ? (
                    <span data-anchor-contesting className="shrink-0 text-warning">
                      {t(`kinds.${item.note}`)}
                    </span>
                  ) : null}
                </span>
                {item.value ? (
                  <span className="truncate" style={semibold}>
                    {item.value}
                  </span>
                ) : item.state === 'open' ? (
                  <span className="truncate text-muted-foreground">{t('anchors.choosing')}</span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ol>
      <button
        type="button"
        data-anchor-board
        className={cn(
          'flex min-w-0 items-start gap-1.5 rounded-lg p-2 text-start text-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-hover hover:text-foreground',
          focusRing,
        )}
        onClick={onOpenBoard}
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span data-anchor-all>
            {trail.anchors.length > SHOWN_ANCHORS
              ? t('anchors.more', { count: trail.anchors.length })
              : t('anchors.all')}
          </span>
          <span className="tabular-nums">
            {t('anchors.counts', { decided: trail.decided, open: trail.open })}
          </span>
        </span>
        {fresh ? <span className="mt-1.5">{freshDot(t('fresh'))}</span> : null}
        <ArrowUpRight aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      </button>
    </aside>
  );
}

export function DecisionStrip({
  trail,
  fresh,
  onJump,
  onOpenBoard,
  onExpand,
}: {
  trail: DecisionTrail;
  fresh: boolean;
  onJump(jump: DecisionJump): void;
  onOpenBoard(): void;
  onExpand?: (() => void) | undefined;
}) {
  const t = useTranslations('MeetingBoard');
  if (trail.empty) return null;
  const concluded = trail.points.filter((point) => point.settled).slice(-SHOWN_CONCLUSIONS);
  const firstOpen = trail.points.find((point) => !point.settled);
  return (
    <nav data-decision-strip aria-label={t('strip.label')} className="meeting-strip pb-3">
      <div className="flex min-h-8 min-w-0 items-center gap-1">
        {trail.decided ? (
          <span className="shrink-0 pe-1 text-caption text-muted-foreground tabular-nums">
            {t('strip.decided', { count: trail.decided })}
          </span>
        ) : null}
        {concluded.map((point) => (
          <button
            key={point.id}
            type="button"
            data-strip-decision={point.id}
            className={cn(chipClass, 'shrink')}
            onClick={() =>
              onJump({
                roundId: point.roundId,
                pointId: point.id,
                cardId: point.cards[0]?.cardId ?? '',
              })
            }
          >
            <span className="truncate text-foreground">
              {conclusionOf(point) ?? t('decide.none')}
            </span>
          </button>
        ))}
        {trail.open ? (
          <button
            type="button"
            data-strip-open
            className={cn(chipClass, 'shrink-0')}
            onClick={() =>
              firstOpen
                ? onJump({
                    roundId: firstOpen.roundId,
                    pointId: firstOpen.id,
                    cardId: firstOpen.cards[0]?.cardId ?? '',
                  })
                : onOpenBoard()
            }
          >
            <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="tabular-nums">{t('strip.open', { count: trail.open })}</span>
          </button>
        ) : null}
        {trail.reading ? (
          <span role="status" className="shimmer-text shrink-0 px-2.5 text-caption">
            {t('liveNotes.reading')}
          </span>
        ) : null}
        <span className="ms-auto flex shrink-0 items-center">
          <button
            type="button"
            data-strip-board
            className={cn(chipClass, 'shrink-0')}
            onClick={onOpenBoard}
          >
            {fresh ? (
              freshDot(t('fresh'))
            ) : (
              <Presentation aria-hidden="true" className="size-3.5 shrink-0" />
            )}
            {t('title')}
            <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
          </button>
          {onExpand ? (
            <span className="meeting-rail-expand">
              <Tooltip content={t('anchors.expand')}>
                <button
                  type="button"
                  data-strip-anchors
                  aria-label={t('anchors.expand')}
                  className={cn(chipClass, 'shrink-0')}
                  onClick={onExpand}
                >
                  <Pin aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="tabular-nums">
                    {t('anchors.title')} {trail.anchors.length}
                  </span>
                </button>
              </Tooltip>
            </span>
          ) : null}
        </span>
      </div>
    </nav>
  );
}
