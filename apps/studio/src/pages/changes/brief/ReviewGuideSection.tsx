import { ApiError } from '@corral/client';
import {
  canonicalJson,
  type ProofBriefView,
  type ReviewGuideFileRequest,
  type ReviewGuideScope,
  type ReviewGuideView,
} from '@corral/contracts';
import {
  Banner,
  BannerDescription,
  BannerTitle,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  focusRingOutside,
  fontWeights,
  LazyAnswerBlocks,
  Meter,
  shortTree,
  useProvenanceLabels,
} from '@corral/react/components';
import { Bot, Maximize2 } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { lazy, type RefObject, Suspense, useId, useRef, useState } from 'react';
import { createTranslator, useFormatter, useLocale, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { reviewSessionSearch } from '../../../workbench/panels/routes.ts';
import { useReading } from '../../../workbench/reading.ts';
import { useInEvidenceRow } from '../EvidenceRow.tsx';
import { reviewGuideMessages } from './review-guide-messages.ts';

const SourceCode = lazy(() =>
  import('../../../workbench/PierreCode.tsx').then((module) => ({ default: module.SourceCode })),
);

const semibold = { fontVariationSettings: fontWeights.semibold };
const pathText = 'min-w-0 font-mono [overflow-wrap:anywhere]';
const pathLink = cn(
  pathText,
  focusRingOutside,
  'block w-fit max-w-full py-1 text-caption underline',
);

export function useGuideTranslations() {
  const locale = useLocale();
  return createTranslator({ locale, messages: reviewGuideMessages[locale === 'ko' ? 'ko' : 'en'] });
}

export function generationFailure(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'COMMAND_NOT_SUPPORTED':
      case 'CAPABILITY_DENIED':
        return 'modelUnavailable';
      case 'REVISION_CONFLICT':
        return 'comparisonMoved';
      case 'TARGET_TERMINAL':
        return 'sessionArchived';
      case 'REQUEST_OUTCOME_UNKNOWN':
        return 'outcomeUnknown';
    }
  }
  return 'generateFailed';
}

function reviewFile(sessionId: string, scope: ReviewGuideScope, file?: string) {
  return {
    to: '/sessions/$sessionId',
    params: { sessionId },
    search: reviewSessionSearch({ scope: scope === 'since_read' ? 'review' : 'session', file }),
  } as const;
}

export function fileLabel(path: string, line?: number, endLine = line) {
  if (line === undefined) return path;
  return `${path}:${line}${endLine === line ? '' : `–${endLine}`}`;
}

function GuideFileDialog({
  sessionId,
  baseTree,
  anchor,
  attempt,
  open,
  onClose,
  returnFocus,
}: {
  sessionId: string;
  baseTree: string;
  anchor: ReviewGuideFileRequest;
  attempt: number;
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const t = useGuideTranslations();
  const flow = useTranslations('BriefFlow');
  const tf = useTranslations('Files');
  const { workspaces } = useServices();
  const readKey = canonicalJson([anchor, attempt]);
  const read = useReading(sessionId, readKey, () =>
    workspaces ? workspaces.reviewGuideFile(sessionId, anchor) : Promise.reject(new Error()),
  );
  const file = read.state === 'ready' ? read.value : null;
  const loading = (
    <p role="status" className="text-caption text-muted-foreground">
      {tf('computing')}
    </p>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent size="xl" finalFocus={returnFocus} className="flex min-w-0 flex-col gap-3 p-4">
        <DialogTitle className={cn(pathText, 'pr-7')}>
          {fileLabel(anchor.path, anchor.line, anchor.endLine)}
        </DialogTitle>
        <DialogDescription>
          {anchor.side === 'base'
            ? flow('pinnedBase', { base: shortTree(baseTree) })
            : t('pinnedHead', { head: shortTree(anchor.headTree) })}
        </DialogDescription>
        {file ? (
          <Suspense fallback={loading}>
            <SourceCode
              key={readKey}
              path={file.path}
              text={file.text}
              revealRange={
                file.line && file.endLine ? { start: file.line, end: file.endLine } : undefined
              }
            />
          </Suspense>
        ) : read.state === 'failed' ? (
          <Banner status="error" role="alert">
            <BannerDescription>
              {anchor.side === 'base' ? flow('baseUnavailable') : t('fileUnavailable')}
            </BannerDescription>
          </Banner>
        ) : (
          loading
        )}
      </DialogContent>
    </Dialog>
  );
}

export interface GuideActions {
  ready: boolean;
  generate(scope: ReviewGuideScope, origin?: HTMLElement | null): Promise<void>;
  focusGenerated?: ((node: HTMLElement | null) => void) | undefined;
  reload(): void;
  markRead?: (() => Promise<void>) | undefined;
  prRefresh?: { fetching: boolean; fetchLatest(): Promise<void> } | undefined;
}

export function prComparisonDrift({
  reviewComparison,
  overallProvenance,
  headTree,
}: ProofBriefView) {
  if (
    !reviewComparison ||
    overallProvenance.kind !== 'stale' ||
    overallProvenance.sourceKind !== 'pr_review'
  )
    return null;
  return reviewComparison.workingTree === headTree ? 'prRemote' : 'prLocal';
}

export function ReviewGuideSection({
  brief,
  actions,
  focusRequest,
  stopsElsewhere = false,
  featured = false,
}: {
  stopsElsewhere?: boolean;
  featured?: boolean;
  brief: ProofBriefView;
  actions?: GuideActions | undefined;
  focusRequest?: ((node: HTMLElement | null) => void) | undefined;
}) {
  const t = useGuideTranslations();
  const tf = useTranslations('Files');
  const labels = useProvenanceLabels();
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const headingId = useId();
  const inRow = useInEvidenceRow();
  const heading = useRef<HTMLHeadingElement>(null);
  const [selected, select] = useState<{ tree: string; request: typeof focusRequest } | null>(null);
  const [busy, setBusy] = useState<'generate' | 'read' | null>(null);
  const [failure, setFailure] = useState<
    ReturnType<typeof generationFailure> | 'markFailed' | 'markConflict' | null
  >(null);
  const context = brief.guideContext;
  const since = context?.sinceRead;
  const delta =
    since && selected?.tree === since.baseTree && selected.request === focusRequest ? since : null;
  if (selected && !delta) select(null);
  const scope = delta ? 'since_read' : 'session';
  const guide = delta ? delta.reviewGuide : brief.reviewGuide;
  const stale = guide?.status === 'stale';
  const prDrift = prComparisonDrift(brief);
  const unavailable =
    (stale && guide.staleReason === 'comparison_unavailable') ||
    (!delta && context?.totalFiles === null);
  const empty = !delta && brief.baseTree === brief.headTree;
  const reveal = (node: HTMLHeadingElement | null) => {
    heading.current = node;
    if (node && featured) actions?.focusGenerated?.(node);
    if (node)
      focusRequest?.(
        inRow ? (node.closest('[data-evidence]')?.querySelector('h4 button') ?? node) : node,
      );
  };
  const perform = async (action: 'generate' | 'read', keyboard: boolean) => {
    if (!actions?.ready || busy) return;
    if (keyboard) heading.current?.focus();
    setBusy(action);
    setFailure(null);
    try {
      if (action === 'generate') await actions.generate(scope, keyboard ? heading.current : null);
      else if (actions.markRead) {
        await actions.markRead();
        select(null);
      }
    } catch (error) {
      setFailure(
        action === 'generate'
          ? generationFailure(error)
          : error instanceof ApiError && error.code === 'REVISION_CONFLICT'
            ? 'markConflict'
            : 'markFailed',
      );
    } finally {
      setBusy(null);
    }
  };
  const reload = actions ? (
    <Button
      size="compact"
      variant="tertiary"
      onClick={() => {
        setFailure(null);
        actions.reload();
      }}
    >
      {t('reload')}
    </Button>
  ) : null;
  const generate =
    actions &&
    !(stale && stopsElsewhere && !delta) &&
    !empty &&
    !prDrift &&
    !unavailable &&
    (!guide || stale || (guide.locale ?? 'en') !== locale) ? (
      <Button
        variant="secondary"
        size="compact"
        disabled={!actions.ready || busy !== null}
        loading={busy === 'generate'}
        onClick={(event) => void perform('generate', event.detail === 0)}
      >
        {t(stale ? 'regenerate' : guide ? 'generateHere' : 'generate')}
      </Button>
    ) : null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="brief-review-guide"
      className={cn('flex min-w-0 flex-col gap-3', !inRow && 'fill-group p-3')}
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3
          id={headingId}
          ref={reveal}
          tabIndex={-1}
          className={cn(inRow ? 'sr-only' : 'm-0 min-w-0 text-subtitle', focusRingOutside)}
          style={semibold}
        >
          {t('title')}
        </h3>
        {!stale ? generate : null}
      </header>
      {since ? (
        <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0">
          <legend className="sr-only">{t('range')}</legend>
          {(
            [
              ['full', context.totalFiles],
              ['sinceRead', since.totalFiles],
            ] as const
          ).map(([name, count]) => {
            const chosen = (name === 'sinceRead') === Boolean(delta);
            return (
              <Button
                key={name}
                variant="ghost"
                size="compact"
                aria-pressed={chosen}
                disabled={busy !== null}
                onClick={() => {
                  select(
                    name === 'sinceRead' ? { tree: since.baseTree, request: focusRequest } : null,
                  );
                  setFailure(null);
                }}
              >
                {t(name)}
                {count !== null ? ` (${count})` : ''}
              </Button>
            );
          })}
        </fieldset>
      ) : null}
      {delta ? <p className="m-0 text-caption text-muted-foreground">{t('onlyGuide')}</p> : null}
      {(empty || (!guide && !actions)) && !prDrift && !unavailable ? (
        <p className="m-0 text-body text-muted-foreground">{t(empty ? 'nothing' : 'notSaved')}</p>
      ) : null}
      {busy === 'generate' ? (
        <span role="status" className="sr-only">
          {t('generating')}
        </span>
      ) : null}
      {failure ? (
        <Banner status="error" role="alert">
          <BannerDescription>{t(failure)}</BannerDescription>
          {failure === 'markConflict' || failure === 'markFailed' || failure === 'comparisonMoved'
            ? reload
            : null}
        </Banner>
      ) : null}
      {prDrift || stale || unavailable ? (
        <Banner status="warning" role="status">
          {stale || prDrift ? <BannerTitle>{labels.stale}</BannerTitle> : null}
          <BannerDescription>
            {prDrift
              ? t(prDrift)
              : unavailable
                ? t('stale.comparison_unavailable')
                : stale
                  ? t(`stale.${guide.staleReason}`)
                  : null}
          </BannerDescription>
          {prDrift === 'prLocal' && actions ? (
            <Button
              variant="tertiary"
              size="compact"
              render={<Link {...reviewFile(brief.sessionId, 'session')} />}
            >
              {t('inspect')}
            </Button>
          ) : prDrift === 'prRemote' && actions?.prRefresh ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={actions.prRefresh.fetching}
              onClick={() => void actions.prRefresh?.fetchLatest()}
            >
              {t('refreshPr')}
            </Button>
          ) : unavailable || prDrift ? (
            reload
          ) : (
            generate
          )}
        </Banner>
      ) : null}
      {guide ? (
        <GuideContent
          key={`${guide.guideId}:${guide.status}`}
          sessionId={brief.sessionId}
          scope={scope}
          guide={guide}
          heading={heading}
          featured={featured && !delta && !stale}
          hasSinceRead={Boolean(since)}
          stops={!stopsElsewhere || Boolean(delta)}
        />
      ) : null}
      {actions?.markRead && !stale && !prDrift ? (
        <Button
          variant="tertiary"
          size="compact"
          className="self-end"
          title={tf('reviewedNote')}
          disabled={!actions.ready || busy !== null}
          loading={busy === 'read'}
          onClick={(event) => void perform('read', event.detail === 0)}
        >
          {tf('markReviewed')}
        </Button>
      ) : null}
      {actions && context?.readTree === brief.headTree ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {t('marked')}
        </p>
      ) : null}
    </section>
  );
}

function GuideContent({
  guide,
  sessionId,
  scope,
  heading,
  stops,
  featured,
  hasSinceRead,
}: {
  stops: boolean;
  featured: boolean;
  hasSinceRead: boolean;
  guide: ReviewGuideView;
  sessionId: string;
  scope: ReviewGuideScope;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const t = useGuideTranslations();
  const briefLabels = useTranslations('ProofBrief');
  const flow = useTranslations('BriefFlow');
  const labels = useProvenanceLabels();
  const format = useFormatter();
  const returnFocus = useRef<HTMLElement | null>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [file, setFile] = useState<{
    open: boolean;
    anchor: ReviewGuideFileRequest;
    attempt: number;
  } | null>(null);
  const stale = guide?.status === 'stale';
  const open = (path: string, line: number, endLine = line, side?: 'base' | 'head') => {
    if (guide?.status !== 'current') return;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : heading.current;
    setFile((previous) => ({
      open: true,
      attempt: (previous?.attempt ?? 0) + 1,
      anchor: {
        guideId: guide.guideId,
        headTree: guide.comparison.headTree,
        path,
        line,
        endLine,
        ...(side ? { side } : {}),
      },
    }));
  };
  const { coverage, diagram } = guide;
  const fileDialog = file ? (
    <GuideFileDialog
      sessionId={sessionId}
      baseTree={guide.comparison.baseTree}
      anchor={file.anchor}
      attempt={file.attempt}
      open={file.open}
      onClose={() => setFile({ ...file, open: false })}
      returnFocus={returnFocus}
    />
  ) : null;
  const inlineDiagram =
    diagram?.view && guide.summary
      ? {
          ...diagram,
          explanation: diagram.explanation === guide.summary ? undefined : diagram.explanation,
          impact: diagram.impact === guide.summary ? undefined : diagram.impact,
        }
      : diagram;
  const drawing = (version: ReviewGuideView['diagram']) =>
    version ? (
      <div className="min-w-0 overflow-x-auto [&_[data-provenance]]:hidden">
        <Suspense fallback={null}>
          <LazyAnswerBlocks
            blocks={[version]}
            openSource={stale ? undefined : ({ path, line, side }) => open(path, line, line, side)}
          />
        </Suspense>
      </div>
    ) : null;
  const hint =
    !stale && diagram?.fileBindings.length
      ? diagram.view
        ? flow('diagramHint')
        : t('diagramHint')
      : null;
  const details = (['highlights', 'reviewPoints'] as const).map((key) =>
    guide[key]?.length ? (
      <div key={key}>
        <h4 className="m-0 text-body" style={semibold}>
          {t(key)}
        </h4>
        <ul className="mt-1 mb-0 list-disc space-y-1 ps-5 text-body">
          {[...new Set(guide[key])].map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    ) : null,
  );
  return (
    <>
      <div className="flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere] rounded-xl border border-dashed border-muted-foreground/80 p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span
            data-provenance={guide.provenance.kind}
            className="inline-flex items-center gap-1.5 text-caption text-foreground"
          >
            <Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            {labels.agentSummary}
            <span className="sr-only">{`. ${labels.agentDetail}`}</span>
          </span>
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

        {(!featured || hasSinceRead) && guide.summary ? (
          <div>
            <h4 className="m-0 text-body" style={semibold}>
              {t('summary')}
            </h4>
            <p className="mt-1 mb-0 whitespace-pre-wrap text-body">{guide.summary}</p>
          </div>
        ) : null}
        {featured ? null : details}
        {diagram ? (
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h4 className="m-0 text-body" style={semibold}>
                {t('diagram')}
              </h4>
              <Button
                variant="ghost"
                size="compact"
                ref={expandButton}
                aria-haspopup="dialog"
                onClick={() => {
                  setFile(null);
                  setExpanded(true);
                }}
              >
                <Maximize2 aria-hidden />
                {t('expand')}
              </Button>
            </div>
            {hint ? <p className="m-0 text-caption text-muted-foreground">{hint}</p> : null}
            {drawing(inlineDiagram)}
            <Dialog
              open={expanded}
              onOpenChange={(next) => {
                setFile(null);
                setExpanded(next);
              }}
            >
              <DialogContent
                size="xl"
                finalFocus={expandButton}
                className="flex min-w-0 flex-col gap-3 p-4"
              >
                <DialogTitle className="pr-7">{t('diagram')}</DialogTitle>
                <DialogDescription>{hint ?? diagram.title}</DialogDescription>
                <div className="min-h-0 overflow-auto [--diagram-scale:1.5] [--diagram-fit:none]">
                  {drawing(diagram)}
                </div>
                {expanded ? fileDialog : null}
              </DialogContent>
            </Dialog>
          </div>
        ) : null}
        {featured ? details : null}
        {!stops ? null : guide.stops.length ? (
          <div className="flex min-w-0 flex-col gap-2">
            <h4 className="m-0 text-body" style={semibold}>
              {t('walkthrough')}
            </h4>
            <ol className="m-0 flex min-w-0 list-decimal flex-col gap-3 ps-5">
              {guide.stops.map((stop) => {
                const { filePath, startLine, endLine, linkedCriteriaIds } = stop;
                const anchor = fileLabel(filePath, startLine, endLine);
                return (
                  <li key={canonicalJson(stop)} className="min-w-0 [overflow-wrap:anywhere]">
                    <h5 className="m-0 text-body" style={semibold}>
                      {stop.title}
                    </h5>
                    <p className="m-0 text-body text-muted-foreground">{stop.rationale}</p>
                    {stale ? (
                      <span className={cn(pathText, 'text-caption text-muted-foreground')}>
                        {anchor}
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="row-compact"
                        className={cn(pathText, '-mx-2 max-w-full underline')}
                        onClick={() => open(filePath, startLine, endLine)}
                      >
                        {anchor}
                      </Button>
                    )}
                    {!stale && linkedCriteriaIds?.length ? (
                      <p className="m-0 text-caption text-muted-foreground">
                        {t('criteria', { ids: linkedCriteriaIds.join(', ') })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </div>
        ) : !guide.diagram ? (
          <p className="m-0 text-caption text-muted-foreground">{t('noAnchors')}</p>
        ) : null}
      </div>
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
                    <Link {...reviewFile(sessionId, scope, path)} className={pathLink}>
                      {path}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      {!expanded ? fileDialog : null}
    </>
  );
}
