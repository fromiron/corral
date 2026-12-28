import type { ProofBriefView, ReviewGuideStop, ReviewGuideView } from '@corral/contracts';
import {
  Button,
  cn,
  DisclosureChevron,
  focusRingInset,
  fontWeights,
  useProvenanceLabels,
} from '@corral/react/components';
import { Bot, ChevronLeft } from '@corral/react/icons';
import { useId, useRef, useState } from 'react';
import {
  fileLabel,
  type GuideActions,
  generationFailure,
  prComparisonDrift,
  useGuideTranslations,
} from './ReviewGuideSection.tsx';

const semibold = { fontVariationSettings: fontWeights.semibold };

export interface GuideComparison {
  from: string | null;
  to: string | null;
  copyGeneration: number | null;
}

export function guideMatches(guide: ReviewGuideView, shown: GuideComparison) {
  const { copyGeneration, baseTree, headTree } = guide.comparison;
  return (
    guide.status === 'current' &&
    (guide.scope ?? 'session') === 'session' &&
    copyGeneration === shown.copyGeneration &&
    baseTree === shown.from &&
    headTree === shown.to
  );
}

export const stopKey = (guide: ReviewGuideView, index: number) => `${guide.guideId}:${index}`;

function StopText({
  stop,
  number,
  active = false,
}: {
  stop: ReviewGuideStop;
  number: number;
  active?: boolean;
}) {
  const cut = stop.filePath.lastIndexOf('/') + 1;
  return (
    <>
      <span className="text-body text-foreground wrap-anywhere">
        {number}. {stop.title}
      </span>
      <span
        title={stop.filePath}
        className={cn(
          'font-mono text-caption wrap-anywhere',
          active ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        <span className="sr-only">{stop.filePath.slice(0, cut)}</span>
        {fileLabel(stop.filePath.slice(cut), stop.startLine, stop.endLine)}
      </span>
    </>
  );
}

export function BackToGuide() {
  const t = useGuideTranslations();
  return (
    <div className="flex px-2 py-1">
      <Button
        variant="tertiary"
        size="compact"
        className="pointer-coarse:min-h-11"
        onClick={() => {
          const nav = document.querySelector('[data-testid="review-guide-nav"]');
          const stop = nav?.querySelector<HTMLElement>('[aria-current="step"]');
          (stop && !stop.closest('[hidden]') ? stop : nav?.querySelector('button'))?.focus();
        }}
      >
        <ChevronLeft aria-hidden className="size-3.5" />
        {t('back')}
      </Button>
    </div>
  );
}

export function ReviewGuideNav({
  brief,
  guide,
  shown,
  wide,
  current,
  actions,
  onStop,
  onUncovered,
}: {
  brief: ProofBriefView;
  guide: ReviewGuideView;
  shown: GuideComparison;
  wide: boolean;
  current: string | null;
  actions: GuideActions | undefined;
  onStop: (stop: ReviewGuideStop, key: string) => void;
  onUncovered: (paths: string[]) => void;
}) {
  const t = useGuideTranslations();
  const labels = useProvenanceLabels();
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [chosen, choose] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof generationFailure> | null>(null);
  const open = chosen ?? wide;
  const stale = guide.status === 'stale';
  const linked = guideMatches(guide, shown);
  const uncovered = guide.coverage.uncoveredFiles;
  const regenerate = async (keyboard: boolean) => {
    if (!actions?.ready || busy) return;
    if (keyboard) toggle.current?.focus();
    setBusy(true);
    setFailure(null);
    try {
      await actions.generate('session');
    } catch (error) {
      setFailure(generationFailure(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-labelledby={`${id}-title`}
      data-testid="review-guide-nav"
      className={cn(
        'flex min-w-0 flex-col border-b border-border',
        wide && 'max-h-[45%] shrink-0 scroll-py-2 overflow-y-auto',
      )}
    >
      <h4 className="m-0">
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-stops`}
          onClick={() => choose(!open)}
          className={cn(
            'flex min-h-9 w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left hover:bg-hover pointer-coarse:min-h-11',
            focusRingInset,
          )}
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
            <span id={`${id}-title`} className="text-body" style={semibold}>
              {t('navigation')}
            </span>
            <span
              data-provenance={guide.provenance.kind}
              className="inline-flex items-center gap-1 text-caption text-muted-foreground"
            >
              <Bot aria-hidden className="size-3.5 shrink-0" />
              {labels.agentSummary}
              <span className="sr-only">{`. ${labels.agentDetail}`}</span>
            </span>
          </span>
          <DisclosureChevron open={open} size={12} className="shrink-0 text-muted-foreground" />
        </button>
      </h4>
      {stale ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-caption">
          <p role="status" className="m-0 min-w-0 text-warning wrap-anywhere">
            {labels.stale} · {t(`stale.${guide.staleReason}`)}
          </p>
          {actions &&
          guide.staleReason !== 'comparison_unavailable' &&
          brief.guideContext?.totalFiles !== null &&
          brief.baseTree !== brief.headTree &&
          !prComparisonDrift(brief) ? (
            <Button
              variant="secondary"
              size="compact"
              disabled={!actions.ready || busy}
              loading={busy}
              className="pointer-coarse:min-h-11"
              onClick={(event) => void regenerate(event.detail === 0)}
            >
              {t('regenerate')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {busy ? (
        <span role="status" className="sr-only">
          {t('generating')}
        </span>
      ) : null}
      {failure ? (
        <p role="alert" className="m-0 px-3 pb-2 text-caption text-destructive wrap-anywhere">
          {t(failure)}
        </p>
      ) : null}
      <div
        id={`${id}-stops`}
        hidden={!open}
        className="flex min-w-0 flex-col gap-1 px-1 pb-2 [&[hidden]]:hidden"
      >
        {!stale && !linked && shown.from && shown.copyGeneration !== null ? (
          <p role="status" className="m-0 px-2 text-caption text-muted-foreground">
            {t('otherRange')}
          </p>
        ) : null}
        {guide.stops.length ? (
          <ol className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0">
            {guide.stops.map((stop, index) => {
              const key = stopKey(guide, index);
              const active = linked && key === current;
              const rationale = (
                <p
                  id={`${id}-${index}`}
                  className={cn(
                    'm-0 text-caption text-muted-foreground wrap-anywhere',
                    linked && 'px-2 pt-1 pb-1.5',
                  )}
                >
                  {stop.rationale}
                </p>
              );
              return (
                <li key={key} className="min-w-0">
                  {linked ? (
                    <button
                      type="button"
                      aria-current={active ? 'step' : undefined}
                      aria-describedby={active ? `${id}-${index}` : undefined}
                      onClick={() => onStop(stop, key)}
                      className={cn(
                        'flex w-full min-w-0 cursor-pointer flex-col items-start justify-center rounded-lg px-2 py-1 text-left hover:bg-hover pointer-coarse:min-h-11',
                        active && 'bg-selected',
                        focusRingInset,
                      )}
                    >
                      <StopText stop={stop} number={index + 1} active={active} />
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-col px-2 py-1">
                      <StopText stop={stop} number={index + 1} />
                      {rationale}
                    </div>
                  )}
                  {active ? rationale : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="m-0 px-2 text-caption text-muted-foreground">{t('noAnchors')}</p>
        )}
        {uncovered.length ? (
          linked ? (
            <Button
              variant="ghost"
              size="row-compact"
              className="max-w-full justify-start px-2 text-left pointer-coarse:min-h-11 text-caption whitespace-normal text-muted-foreground"
              onClick={() => onUncovered(uncovered)}
            >
              {t('notInGuide', { count: uncovered.length })}
            </Button>
          ) : (
            <p className="m-0 px-2 text-caption text-muted-foreground">
              {t('notInGuide', { count: uncovered.length })}
            </p>
          )
        ) : null}
      </div>
    </section>
  );
}
