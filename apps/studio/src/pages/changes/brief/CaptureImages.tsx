import type { ProofReferenceImage, VisualCapturePair } from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Provenance,
  rowClass,
  Slider,
  shortTree,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  tabStripList,
} from '@corral/react/components';
import { Maximize2, Minus, Plus } from '@corral/react/icons';
import { type ReactNode, type RefObject, useCallback, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import {
  screenSequence,
  useCaptureRunText,
  useCaptureText,
} from '../../../workbench/autoCaptureMessages.ts';
import { classifyVisualPair } from '../../../workbench/visualPairs.ts';
import { captureWidth } from './BriefBlock.tsx';

const PERCENT = Array.from({ length: 101 }, (_, n) => n);
const MODES = ['detail', 'side', 'curtain', 'before', 'after', 'diff'] as const;
const SIDES = ['base', 'head'] as const;

type Shot = VisualCapturePair['head'];
type Crop = NonNullable<VisualCapturePair['changedRegions']>[number];

function around({ x, y, width, height }: Crop, shot: Shot): Crop {
  const span = (
    start: number,
    length: number,
    least: number,
    padding: number,
    full: number,
    anchor = 0.5,
  ) => {
    const size = Math.min(full, Math.max(least, length + padding * 2));
    const offset = start - Math.round((size - length) * anchor);
    return [Math.max(0, Math.min(full - size, offset)), size] as const;
  };
  const [left, wide] = span(x, width, 360, 120, shot.width);
  const [top, tall] = span(y, height, 120, 36, shot.height, 2 / 3);
  return { x: left, y: top, width: wide, height: tall };
}

function changedDetail({ changedRegions, head }: VisualCapturePair) {
  const crops: Crop[] = [];
  for (const region of changedRegions ?? []) {
    let crop = around(region, head);
    for (let i = crops.length - 1; i >= 0; i--) {
      const other = crops[i];
      if (
        !other ||
        other.x > crop.x + crop.width ||
        crop.x > other.x + other.width ||
        other.y > crop.y + crop.height ||
        crop.y > other.y + other.height
      )
        continue;
      crops.splice(i, 1);
      const x = Math.min(crop.x, other.x);
      const y = Math.min(crop.y, other.y);
      crop = {
        x,
        y,
        width: Math.max(crop.x + crop.width, other.x + other.width) - x,
        height: Math.max(crop.y + crop.height, other.y + other.height) - y,
      };
    }
    crops.push(crop);
  }
  return crops.every(
    ({ width, height }) => width <= head.width * 0.6 && height <= head.height * 0.7,
  )
    ? crops
    : [];
}

export function ReferenceImages({
  images,
  className,
}: {
  images: ProofReferenceImage[] | undefined;
  className?: string;
}) {
  const t = useCaptureText();
  if (!images?.length) return null;
  return (
    <details className={cn('min-w-0 text-caption text-muted-foreground', className)}>
      <summary className="cursor-pointer py-2 wrap-anywhere">{t('references')}</summary>
      <div className="grid min-w-0 gap-3">
        {images.map(({ evidenceId, runId, recordedAt, url, route }, index) => (
          <figure
            key={`${runId}:${evidenceId}:${recordedAt}`}
            className="m-0 flex min-w-0 flex-col gap-1"
          >
            {route ? <figcaption className="font-mono wrap-anywhere">{route}</figcaption> : null}
            <img
              loading="lazy"
              src={url}
              alt={t('referenceAlt', { number: index + 1 })}
              className="max-h-[70dvh] max-w-full self-start rounded-lg border border-border object-contain"
            />
          </figure>
        ))}
      </div>
    </details>
  );
}

function ImageFrame({
  shot,
  zoom,
  center,
  component,
  label,
  children,
  curtain = false,
  fit = 70,
  hug = false,
}: {
  shot: Shot;
  zoom: number;
  center: RefObject<{ x: number; y: number }> | null;
  component: boolean;
  label: string;
  children: ReactNode;
  curtain?: boolean;
  fit?: number;
  hug?: boolean;
}) {
  const scale = zoom / 100;
  const restored = useRef<{ left: number; top: number } | null>(null);
  const position = useCallback(
    (frame: HTMLElement | null) => {
      if (!frame || !center) return;
      if (zoom === 100) {
        center.current = { x: 0.5, y: 0.5 };
        return;
      }
      const restore = () => {
        frame.scrollLeft = frame.scrollWidth * center.current.x - frame.clientWidth / 2;
        frame.scrollTop = frame.scrollHeight * center.current.y - frame.clientHeight / 2;
        restored.current = { left: frame.scrollLeft, top: frame.scrollTop };
        if (curtain) {
          frame.style.setProperty('--pan-x', `${frame.scrollLeft}px`);
          frame.style.setProperty('--frame-width', `${frame.clientWidth}px`);
        }
      };
      restore();
      const observer = new ResizeObserver(restore);
      observer.observe(frame);
      return () => observer.disconnect();
    },
    [center, curtain, zoom],
  );
  const width = `min(${zoom}%, ${shot.width * scale}px, ${(fit * scale * shot.width) / shot.height}dvh)`;
  const frame = (
    <section
      ref={position}
      onScroll={({ currentTarget: frame }) => {
        if (!center || zoom === 100) return;
        const { scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight } =
          frame;
        if (restored.current?.left === scrollLeft && restored.current.top === scrollTop) return;
        restored.current = null;
        if (scrollWidth > clientWidth)
          center.current.x = (scrollLeft + clientWidth / 2) / scrollWidth;
        if (scrollHeight > clientHeight)
          center.current.y = (scrollTop + clientHeight / 2) / scrollHeight;
        if (curtain) frame.style.setProperty('--pan-x', `${scrollLeft}px`);
      }}
      aria-label={label}
      data-testid={curtain ? 'curtain' : undefined}
      tabIndex={zoom > 100 ? 0 : undefined}
      className={cn(
        'box-content max-h-[70dvh] min-w-0 overflow-auto bg-muted',
        !component && 'rounded-lg border border-border',
        hug && 'box-border',
      )}
      style={hug ? { width } : undefined}
    >
      <div
        className="relative isolate mx-auto overflow-hidden transition-none *:transition-none"
        style={{
          width: hug ? '100%' : width,
          aspectRatio: `${shot.width} / ${shot.height}`,
        }}
      >
        {children}
      </div>
    </section>
  );
  return component ? (
    <div className="min-w-0 rounded-lg border border-border bg-muted p-1">{frame}</div>
  ) : (
    frame
  );
}

export type PlacedScreen = {
  view: 'change' | 'compare' | 'before' | 'after';
  maxDvh: number;
  dense?: boolean;
};
const PLACED_MODE = { change: undefined, compare: 'side', before: 'before', after: 'after' };

export function CaptureImages({
  pair,
  description,
  controls,
  onCollapse,
  imageUrl,
  expandable = false,
  placed,
}: {
  pair: VisualCapturePair;
  description: string;
  controls: ReactNode;
  onCollapse?: (() => void) | undefined;
  imageUrl: (captureId: string) => string;
  expandable?: boolean;
  placed?: PlacedScreen | undefined;
}) {
  const t = useTranslations('ProofBrief.visual');
  const capture = useTranslations('BriefCapture');
  const auto = useCaptureText();
  const captureRun = useCaptureRunText();
  const run = captureRun(pair);
  const moving = classifyVisualPair(pair) === 'uncertain';
  const format = useFormatter();
  const { previousStateUnavailable } = pair;
  const aligned =
    !previousStateUnavailable &&
    pair.head.width === pair.base.width &&
    pair.head.height === pair.base.height;
  const crops = aligned && !moving ? changedDetail(pair) : [];
  const modes = MODES.filter((mode) =>
    mode === 'detail' ? crops.length : aligned || (mode !== 'curtain' && mode !== 'diff'),
  );
  const opening = (placed && PLACED_MODE[placed.view]) ?? modes[0] ?? 'side';
  const [mode, setMode] = useState<string>(opening);
  const [zoom, setZoom] = useState(100);
  const [split, setSplit] = useState(50);
  const [open, setOpen] = useState(false);
  const imageTrigger = useRef<HTMLButtonElement | null>(null);
  const center = useRef({ x: 0.5, y: 0.5 });
  const [broken, setBroken] = useState(false);
  const id = `${pair.base.captureId}:${pair.head.captureId}`;
  const [shown, setShown] = useState(id);
  if (shown !== id) {
    setShown(id);
    setMode(opening);
    setZoom(100);
    setSplit(50);
    setBroken(false);
  }
  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) return;
    if (placed) {
      setMode(opening);
      setZoom(100);
    }
    onCollapse?.();
  };
  if (broken) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-destructive">
        {capture('imageFailed')}
        <Button variant="secondary" onClick={() => setBroken(false)}>
          {capture('retryImages')}
        </Button>
      </div>
    );
  }
  const inFull =
    placed && (placed.view === 'compare' || (placed.view === 'change' && !crops.length));
  const theme = t(`themes.${pair.theme}`);
  const frameProps = (expanded: boolean) => ({
    zoom,
    component: Boolean(pair.componentState),
    center: expanded === open ? center : null,
  });
  const divider =
    zoom === 100
      ? `${split}%`
      : `calc(var(--pan-x, 0px) + min(${split}%, var(--frame-width, 100%) * ${split / 100}))`;
  const clipped = zoom === 100 ? `${100 - split}%` : `calc(100% - ${divider})`;
  const tree = (side: (typeof SIDES)[number]) =>
    shortTree(side === 'base' ? pair.baseTree : pair.headTree);
  const sideLabel = (side: (typeof SIDES)[number]) =>
    side === 'base' && previousStateUnavailable ? `${t(side)} · ${auto('reached')}` : t(side);
  const image = (side: (typeof SIDES)[number], overlay?: 'curtain' | 'diff') => {
    const shot = pair[side];
    return (
      <img
        key={shot.captureId}
        src={imageUrl(shot.captureId)}
        alt={t('alt', {
          side: sideLabel(side),
          sha: tree(side),
          width: shot.width,
          height: shot.height,
          theme,
        })}
        data-split={overlay === 'curtain' ? split : undefined}
        style={overlay === 'curtain' ? { clipPath: `inset(0 ${clipped} 0 0)` } : undefined}
        className={cn(
          'absolute inset-0 size-full object-contain',
          overlay === 'diff' && 'mix-blend-difference',
        )}
        onError={() => {
          toggle(false);
          setBroken(true);
        }}
      />
    );
  };
  const label = (side: (typeof SIDES)[number], expanded: boolean) => (
    <span>
      {sideLabel(side)}
      {placed && !expanded ? null : (
        <>
          {' '}
          · <span className="font-mono">{tree(side)}</span>
        </>
      )}
    </span>
  );
  const fitted = (content: ReactNode, name: string, expanded: boolean) =>
    expandable && !expanded && (placed || zoom === 100) ? (
      <button
        type="button"
        className={cn(rowClass, 'absolute inset-0 isolate cursor-zoom-in *:-z-10')}
        aria-label={capture('expand') + ' · ' + name}
        aria-haspopup="dialog"
        onClick={(event) => {
          imageTrigger.current = event.currentTarget;
          setOpen(true);
        }}
      >
        {content}
      </button>
    ) : (
      content
    );
  const figure = (side: (typeof SIDES)[number], expanded: boolean) => {
    const inline = placed && !expanded;
    const thumbnail =
      side === 'base' && previousStateUnavailable && (inline ? inFull : mode === 'side');
    return (
      <figure
        key={side}
        className={cn(
          'm-0 flex min-w-0 flex-col gap-1',
          thumbnail && 'group-not-data-min-36/capture:w-2/3',
        )}
      >
        <figcaption className="text-caption text-muted-foreground wrap-anywhere">
          {label(side, expanded)}
        </figcaption>
        <ImageFrame
          shot={pair[side]}
          {...frameProps(expanded)}
          {...(inline ? { zoom: 100, center: null, hug: true } : {})}
          label={sideLabel(side)}
          fit={Math.min(inline ? placed.maxDvh : 70, thumbnail ? 40 : 70)}
        >
          {fitted(image(side), sideLabel(side), expanded)}
        </ImageFrame>
      </figure>
    );
  };
  const cropped = (side: (typeof SIDES)[number], crop: Crop, expanded: boolean) => {
    const { width, height } = pair[side];
    return (
      <figure key={side} className="m-0 flex min-w-0 flex-col gap-1">
        <figcaption className="text-caption text-muted-foreground wrap-anywhere">
          {label(side, expanded)}
        </figcaption>
        <div
          className="relative isolate max-w-full overflow-hidden rounded-lg border border-border bg-muted"
          style={{
            width: `min(${crop.width * 1.5}px, ${((placed && !expanded ? placed.maxDvh : 60) * crop.width) / crop.height}dvh)`,
            aspectRatio: `${crop.width} / ${crop.height}`,
          }}
        >
          {fitted(
            <span
              className="absolute"
              style={{
                width: `${(width / crop.width) * 100}%`,
                height: `${(height / crop.height) * 100}%`,
                left: `${(-crop.x / crop.width) * 100}%`,
                top: `${(-crop.y / crop.height) * 100}%`,
              }}
            >
              {image(side)}
            </span>,
            sideLabel(side),
            expanded,
          )}
        </div>
      </figure>
    );
  };
  const changed = aligned ? pair.pixelDiffRatio : undefined;
  const size = (shot: Pick<Shot, 'width' | 'height'>) =>
    `${format.number(shot.width)}×${format.number(shot.height)}`;
  const modeLabel = (value: (typeof MODES)[number]) => {
    if (value === 'before' || value === 'after') return capture(value);
    if (value === 'detail') return auto('changedArea');
    if (value !== 'side') return t(`modes.${value}`);
    return (
      <>
        <span className="group-data-min-36/capture:hidden">{t('modes.both')}</span>
        <span className="group-not-data-min-36/capture:hidden">{t('modes.side')}</span>
      </>
    );
  };
  const notes = (
    <>
      {run ? <p className="m-0 text-caption text-muted-foreground wrap-anywhere">{run}</p> : null}
      {moving ? <p className="m-0 text-caption text-warning">{auto('uncertain')}</p> : null}
      {previousStateUnavailable ? (
        <p className="m-0 text-body">{auto('previousUnavailable')}</p>
      ) : pair.readyOnlyAfter ? (
        <p className="m-0 text-caption wrap-anywhere">{auto('readyOnlyAfter')}</p>
      ) : null}
      {pair.blockedWriteRequests ? (
        <p className="m-0 text-caption text-warning">
          {auto('blockedWrites', { count: pair.blockedWriteRequests })}
        </p>
      ) : null}
      {pair.blockedExternalRequests && pair.blockedExternalRequests > 0 ? (
        <p className="m-0 text-caption text-warning">
          {auto('blocked', { count: pair.blockedExternalRequests })}
        </p>
      ) : null}
    </>
  );
  const dialog = (trigger: boolean) => (
    <Dialog open={open} onOpenChange={toggle}>
      {trigger ? (
        <DialogTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            aria-label={capture('expand')}
            title={capture('expand')}
            onClick={() => {
              imageTrigger.current = null;
            }}
          >
            <Maximize2 aria-hidden />
          </Button>
        </DialogTrigger>
      ) : null}
      <DialogContent
        size="xl"
        position="top"
        finalFocus={() => {
          const origin = imageTrigger.current;
          return origin?.isConnected && !origin.closest('[hidden]') ? origin : true;
        }}
        className="group/capture top-4 flex min-w-0 origin-top flex-col gap-3 overflow-y-auto max-sm:w-[calc(100%-0.5rem)] max-sm:px-2 max-sm:py-4"
      >
        {captureWidth}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pr-8">
          <DialogTitle>{t('title')}</DialogTitle>
          <Provenance provenance={pair.provenance} />
        </div>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        {controls}
        {render(true)}
      </DialogContent>
    </Dialog>
  );
  const render = (expanded: boolean): ReactNode => (
    <Tabs value={mode} onValueChange={setMode} className="flex min-w-0 flex-col gap-2">
      {pair.screen || pair.route ? (
        <p className="m-0 text-caption whitespace-pre-wrap wrap-anywhere">
          {previousStateUnavailable ? `${t('head')} · ` : null}
          {pair.screen ? screenSequence(auto, pair.screen) : pair.route}
        </p>
      ) : null}
      {notes}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <TabsList
          aria-label={t('views')}
          className={cn(
            tabStripList,
            'motion-reduce:transition-none motion-reduce:[&>[role=tab]]:transition-none',
            aligned && 'group-not-data-min-17/capture:px-0.5',
          )}
        >
          {modes.map((value) => (
            <TabItem
              key={value}
              value={value}
              label={modeLabel(value)}
              className={
                aligned
                  ? 'px-1 group-data-min-17/capture:px-1.5 group-data-min-21/capture:px-2 group-data-min-30/capture:px-3'
                  : 'group-not-data-min-30/capture:px-2'
              }
            />
          ))}
        </TabsList>
        <fieldset aria-label={capture('zoom')} className="ml-auto flex min-w-0 items-center gap-1">
          {mode === 'detail' ? null : (
            <>
              <Button
                size="icon"
                variant="ghost"
                aria-label={capture('zoomOut')}
                title={capture('zoomOut')}
                disabled={zoom === 100}
                onClick={() => setZoom(zoom - 50)}
              >
                <Minus aria-hidden />
              </Button>
              <Button
                variant="ghost"
                title={capture('fit')}
                aria-label={`${zoom}% · ${capture('fit')}`}
                className="tabular-nums"
                disabled={zoom === 100}
                onClick={() => setZoom(100)}
              >
                <span aria-live="polite">{zoom}%</span>
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={capture('zoomIn')}
                title={capture('zoomIn')}
                disabled={zoom === 400}
                onClick={() => setZoom(zoom + 50)}
              >
                <Plus aria-hidden />
              </Button>
            </>
          )}
          {expandable && !expanded ? dialog(true) : null}
        </fieldset>
      </div>
      {crops.length ? (
        <TabPanel value="detail" hidden={mode !== 'detail'}>
          <div className="flex min-w-0 flex-col gap-3">
            {crops.map((crop) => (
              <div
                key={`${crop.x}:${crop.y}`}
                data-testid="changed-detail"
                className={cn(
                  'grid min-w-0 gap-3',
                  crop.width < crop.height * 1.6 && 'group-data-min-36/capture:grid-cols-2',
                )}
              >
                {SIDES.map((side) => cropped(side, crop, expanded))}
              </div>
            ))}
            <div className="flex min-w-0 items-center gap-3">
              <div
                aria-hidden
                className="relative w-28 shrink-0 overflow-hidden rounded-lg border border-border"
              >
                <img src={imageUrl(pair.head.captureId)} alt="" className="block w-full" />
                {crops.map((crop) => (
                  <span
                    key={`${crop.x}:${crop.y}`}
                    className="absolute border-2 border-foreground outline outline-background"
                    style={{
                      left: `${(crop.x / pair.head.width) * 100}%`,
                      top: `${(crop.y / pair.head.height) * 100}%`,
                      width: `${(crop.width / pair.head.width) * 100}%`,
                      height: `${(crop.height / pair.head.height) * 100}%`,
                    }}
                  />
                ))}
              </div>
              <p className="m-0 text-caption text-muted-foreground">{auto('restIdentical')}</p>
            </div>
          </div>
        </TabPanel>
      ) : null}
      {aligned ? (
        <TabPanel value="curtain" hidden={mode !== 'curtain'}>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap justify-between gap-2 text-caption text-muted-foreground">
              {label('base', expanded)}
              {label('head', expanded)}
            </div>
            <ImageFrame
              shot={pair.head}
              {...frameProps(expanded)}
              label={t('modes.curtain')}
              curtain
            >
              {image('head')}
              {image('base', 'curtain')}
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-px bg-foreground outline outline-background forced-colors:forced-color-adjust-none forced-colors:bg-[CanvasText] forced-colors:outline-[Canvas]"
                style={{ left: divider }}
              />
            </ImageFrame>
            <div className="flex min-h-11 items-center">
              <Slider
                steps={PERCENT}
                showValue={false}
                value={split}
                onChange={(value) => setSplit(value as number)}
                label={t('split')}
                formatValue={(n) => t('beforeShare', { n })}
                thumbBorderColor="var(--muted-foreground)"
                className="mb-0"
              />
            </div>
          </div>
        </TabPanel>
      ) : null}
      <TabPanel value="side" hidden={mode !== 'side'}>
        <div
          key={id}
          data-testid="side-by-side"
          className={cn(
            'grid min-w-0 gap-3',
            previousStateUnavailable
              ? 'group-data-min-36/capture:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]'
              : 'group-data-min-36/capture:grid-cols-2',
            pair.componentState &&
              expandable &&
              !expanded &&
              zoom === 100 &&
              'grid-cols-2 group-not-data-min-36/capture:gap-2',
          )}
        >
          {(previousStateUnavailable ? (['head', 'base'] as const) : SIDES).map((side) =>
            figure(side, expanded),
          )}
        </div>
      </TabPanel>
      <TabPanel value="before" hidden={mode !== 'before'}>
        {figure('base', expanded)}
      </TabPanel>
      <TabPanel value="after" hidden={mode !== 'after'}>
        {figure('head', expanded)}
      </TabPanel>
      {aligned ? (
        <TabPanel value="diff" hidden={mode !== 'diff'}>
          <div className="flex min-w-0 flex-col gap-2">
            <ImageFrame shot={pair.head} {...frameProps(expanded)} label={t('modes.diff')}>
              {fitted(
                <>
                  {image('base')}
                  {image('head', 'diff')}
                </>,
                t('modes.diff'),
                expanded,
              )}
            </ImageFrame>
            <p className="m-0 text-caption text-muted-foreground">{capture('legend')}</p>
            {moving ? null : (
              <p data-testid="pixel-share" className="m-0 text-body">
                {changed === undefined
                  ? capture('noPixelCount')
                  : changed === 0
                    ? t('noneChanged')
                    : t('changed', {
                        share: format.number(changed, {
                          style: 'percent',
                          maximumSignificantDigits: 2,
                        }),
                      })}
              </p>
            )}
          </div>
        </TabPanel>
      ) : previousStateUnavailable ? null : (
        <p data-testid="pixel-share" className="m-0 text-caption text-muted-foreground">
          {size(pair.base)} → {size(pair.head)} · {t('sizesDiffer')}
        </p>
      )}
    </Tabs>
  );
  if (!placed) return render(false);
  const tall = pair.head.height > pair.head.width;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {inFull ? (
        <div
          data-testid="placed-screens"
          style={
            tall
              ? {
                  maxWidth: `calc(${(2 * placed.maxDvh * pair.head.width) / pair.head.height}dvh + 0.75rem)`,
                }
              : undefined
          }
          className={cn(
            'grid min-w-0 gap-3',
            tall
              ? 'grid-cols-2'
              : placed.dense
                ? 'group-data-min-30/capture:grid-cols-2'
                : placed.view === 'compare'
                  ? 'group-data-min-36/capture:grid-cols-2'
                  : 'group-data-min-52/capture:grid-cols-2',
          )}
        >
          {(previousStateUnavailable ? (['head', 'base'] as const) : SIDES).map((side) =>
            figure(side, false),
          )}
        </div>
      ) : placed.view === 'change' ? (
        crops.map((crop) => (
          <div
            key={`${crop.x}:${crop.y}`}
            data-testid="changed-detail"
            className={cn(
              'grid min-w-0 gap-3',
              crop.width < crop.height * 1.6 && 'group-data-min-26/capture:grid-cols-2',
            )}
          >
            {SIDES.map((side) => cropped(side, crop, false))}
          </div>
        ))
      ) : (
        figure(placed.view === 'before' ? 'base' : 'head', false)
      )}
      {notes}
      {expandable ? dialog(false) : null}
    </div>
  );
}
