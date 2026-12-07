import { ApiError } from '@corral/client';
import { canonicalJson, type ReviewGuideView } from '@corral/contracts';
import {
  Banner,
  BannerDescription,
  BannerTitle,
  Button,
  cn,
  focusRing,
  fontWeights,
  Meter,
  Provenance,
  shortTree,
  useProvenanceLabels,
} from '@corral/react/components';
import { Link, useNavigate } from '@tanstack/react-router';
import { lazy, Suspense, useId, useRef, useState } from 'react';
import { createTranslator, useFormatter, useLocale, useTranslations } from 'use-intl';
import { reviewGuideMessages } from './review-guide-messages.ts';

const AnswerBlocks = lazy(() =>
  import('@corral/react/artifacts').then((module) => ({ default: module.AnswerBlocks })),
);

const semibold = { fontVariationSettings: fontWeights.semibold };
const pathText = 'min-w-0 font-mono [overflow-wrap:anywhere]';
const pathLink = cn(pathText, focusRing, 'block w-fit max-w-full py-1 text-caption underline');
type OpenFile = (path: string, line?: number) => Promise<void> | void;

function generationFailure(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'COMMAND_NOT_SUPPORTED':
      case 'CAPABILITY_DENIED':
        return 'modelUnavailable';
      case 'REVISION_CONFLICT':
        return 'comparisonMoved';
      case 'REQUEST_OUTCOME_UNKNOWN':
        return 'outcomeUnknown';
    }
  }
  return 'generateFailed';
}

function reviewFile(sessionId: string, file: string) {
  return { to: '/sessions/$sessionId/review', params: { sessionId }, search: { file } } as const;
}

export function ReviewGuideSection({
  sessionId,
  guide,
  onGenerate,
  openFile,
}: {
  sessionId: string;
  guide: ReviewGuideView | null | undefined;
  onGenerate: (() => Promise<void>) | undefined;
  openFile: OpenFile | undefined;
}) {
  const locale = useLocale();
  const t = createTranslator({
    locale,
    messages: reviewGuideMessages[locale === 'ko' ? 'ko' : 'en'],
  });
  const briefLabels = useTranslations('ProofBrief');
  const labels = useProvenanceLabels();
  const visualLabels = useTranslations('VisualBlocks');
  const format = useFormatter();
  const navigate = useNavigate();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof generationFailure> | null>(null);
  const [fileFailure, setFileFailure] = useState<string | null>(null);
  const stale = guide?.status === 'stale';
  const generate = async () => {
    if (!onGenerate || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await onGenerate();
      heading.current?.focus();
    } catch (error) {
      setFailure(generationFailure(error));
    } finally {
      setBusy(false);
    }
  };
  const open = openFile ?? ((path: string) => navigate(reviewFile(sessionId, path)));
  const openStop = async (path: string, line: number) => {
    setFileFailure(null);
    try {
      await open(path, line);
    } catch {
      setFileFailure(path);
    }
  };
  const coverage = guide?.coverage;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="brief-review-guide"
      className="flex min-w-0 flex-col gap-3 fill-group p-3"
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className={cn('m-0 min-w-0 text-subtitle', focusRing)}
          style={semibold}
        >
          {t('title')}
        </h3>
        {onGenerate && (!guide || stale) ? (
          <Button variant="secondary" size="compact" loading={busy} onClick={() => void generate()}>
            {t(busy ? 'generating' : stale ? 'regenerate' : 'generate')}
          </Button>
        ) : null}
      </header>
      {busy ? (
        <span role="status" className="sr-only">
          {t('generating')}
        </span>
      ) : null}
      {failure ? (
        <Banner status="error" role="alert">
          <BannerDescription>{t(failure)}</BannerDescription>
        </Banner>
      ) : null}
      {stale ? (
        <Banner status="warning" role="status">
          <BannerTitle>{labels.stale}</BannerTitle>
          <BannerDescription>{t(`stale.${guide.staleReason}`)}</BannerDescription>
        </Banner>
      ) : null}
      {guide ? (
        <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-dashed border-muted-foreground/60 p-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <Provenance provenance={guide.provenance} />
            <time
              dateTime={guide.provenance.recordedAt}
              className="text-caption text-muted-foreground"
            >
              {format.dateTime(new Date(guide.provenance.recordedAt), {
                dateStyle: 'medium',
                timeStyle: 'short',
              })}
            </time>
            {stale ? (
              <span className="font-mono text-caption text-muted-foreground">
                {briefLabels('range', {
                  base: shortTree(guide.comparison.baseTree),
                  head: shortTree(guide.comparison.headTree),
                })}
              </span>
            ) : null}
          </div>
          {guide.diagram ? (
            <div className="min-w-0 overflow-x-auto [&_[data-provenance]]:hidden">
              <Suspense fallback={null}>
                <AnswerBlocks blocks={[guide.diagram]} openFile={stale ? undefined : open} />
              </Suspense>
            </div>
          ) : null}
          {guide.stops.length ? (
            <ol className="m-0 flex min-w-0 list-decimal flex-col gap-3 ps-5">
              {guide.stops.map((stop) => {
                const { filePath, startLine, endLine, linkedCriteriaIds } = stop;
                const anchor = `${filePath}:${startLine}${endLine === startLine ? '' : `–${endLine}`}`;
                return (
                  <li key={canonicalJson(stop)} className="min-w-0 [overflow-wrap:anywhere]">
                    <h4 className="m-0 text-body" style={semibold}>
                      {stop.title}
                    </h4>
                    <p className="m-0 text-body text-muted-foreground">{stop.rationale}</p>
                    {stale ? (
                      <span className={cn(pathText, 'text-caption text-muted-foreground')}>
                        {anchor}
                      </span>
                    ) : openFile ? (
                      <Button
                        variant="ghost"
                        size="compact"
                        className={cn(
                          pathText,
                          '-mx-2 h-auto max-w-full justify-start whitespace-normal px-2 py-1 text-left',
                        )}
                        onClick={() => void openStop(filePath, startLine)}
                      >
                        {anchor}
                      </Button>
                    ) : (
                      <Link {...reviewFile(sessionId, filePath)} className={pathLink}>
                        {anchor}
                      </Link>
                    )}
                    {linkedCriteriaIds?.length ? (
                      <p className="m-0 text-caption text-muted-foreground">
                        {t('criteria', { ids: linkedCriteriaIds.join(', ') })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : !guide.diagram ? (
            <p className="m-0 text-caption text-muted-foreground">{t('noAnchors')}</p>
          ) : null}
          {fileFailure && !stale ? (
            <p role="alert" className="m-0 text-caption text-destructive [overflow-wrap:anywhere]">
              {visualLabels('openFailed', { path: fileFailure })}
            </p>
          ) : null}
        </div>
      ) : null}
      {coverage ? (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <p className="m-0 text-body" style={semibold}>
              {t('coverage', { covered: coverage.coveredFiles, total: coverage.totalFiles })}
            </p>
            <span className="text-caption text-muted-foreground">{t('coverageSource')}</span>
          </div>
          <Meter value={coverage.coveredFiles / Math.max(coverage.totalFiles, 1)} />
          {coverage.uncoveredFiles.length ? (
            <details className="min-w-0">
              <summary className="text-caption">{t('uncovered')}</summary>
              <ul className="m-0 flex min-w-0 flex-col gap-1 ps-4">
                {coverage.uncoveredFiles.map((path) => (
                  <li key={path} className="min-w-0">
                    {stale ? (
                      <span className={cn(pathText, 'text-caption text-muted-foreground')}>
                        {path}
                      </span>
                    ) : (
                      <Link {...reviewFile(sessionId, path)} className={pathLink}>
                        {path}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
