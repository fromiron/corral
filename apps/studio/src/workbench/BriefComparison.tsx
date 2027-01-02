import { type BriefPresentation, type FileChangeView, hasBriefEvidence } from '@corral/client';
import type { ProofBriefView } from '@corral/contracts';
import {
  AnswerHostContext,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  fontWeights,
  LazyAnswerBlocks,
  widthBreakpoints,
} from '@corral/react/components';
import { Bot, CircleAlert, FileDiff, GitMerge, History } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, Suspense, useContext, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { BriefExcerpt, type BriefFileLink } from './BriefExcerpt.tsx';
import { capturePending } from './backgroundChecks.ts';
import { reviewSessionSearch } from './panels/routes.ts';
import { reviewOpeningState } from './runReview.ts';
import { SingleScreens } from './SingleScreens.tsx';
import { visualFocus } from './visualPairs.ts';

const comparisonWidth = widthBreakpoints(30, 40);
const semibold = { fontVariationSettings: fontWeights.semibold };
type Block = ProofBriefView['extraBlocks'][number];
type Source = BriefPresentation['sources'][number];
type Anchor = Pick<Source, 'path' | 'line' | 'side'>;

export function briefFocus(brief: ProofBriefView, presentation?: BriefPresentation) {
  const { reviewGuide, reviewComparison, sessionId, baseTree, headTree, extraBlocks } = brief;
  const guide =
    reviewGuide?.status === 'current' &&
    reviewGuide.comparison.sessionId === sessionId &&
    reviewGuide.comparison.baseTree === baseTree &&
    reviewGuide.comparison.headTree === headTree &&
    (!brief.guideContext ||
      brief.guideContext.copyGeneration === reviewGuide.comparison.copyGeneration) &&
    (!reviewComparison || reviewComparison.workingTree === headTree)
      ? reviewGuide
      : null;
  const screens = visualFocus(brief);
  const captured = screens.featured && !capturePending(brief.autoCapture);
  const flow = extraBlocks.find(
    (b) =>
      b.kind === 'diagram_diff' &&
      b.view &&
      b.nodes.length &&
      b.provenance.kind === 'agent_summary' &&
      b.fileBindings.length > 0,
  );
  const measurement = extraBlocks.find(
    (b) =>
      b.kind === 'metric_compare' &&
      b.metrics.some((m) => m.base !== null && m.head !== null) &&
      b.provenance.kind === 'observed' &&
      b.provenance.tree === headTree,
  );
  const diagram = flow?.kind === 'diagram_diff' ? flow : null;
  const comparison = guide?.diagram
    ? 'guide'
    : diagram || measurement
      ? 'extra'
      : presentation?.excerpts.length
        ? 'text'
        : null;
  const composition = presentation?.composition;
  const composed = !!(composition || presentation?.chapters);
  const primary = composed
    ? 'composition'
    : captured
      ? 'visual'
      : screens.singles.length
        ? 'screen'
        : comparison;
  const illustrated = composition
    ? composition.sections.some(({ cells }) => cells.some(({ part }) => hasBriefEvidence(part)))
    : presentation?.chapters?.some(({ part }) => part && hasBriefEvidence(part));
  const showVisual = captured && !illustrated;
  const supporting = illustrated
    ? null
    : showVisual && brief.autoCapture?.status !== 'completed'
      ? 'visual'
      : comparison;
  const block = supporting === 'extra' ? (diagram ?? measurement) : undefined;
  const paired =
    supporting === 'visual' &&
    !guide &&
    !brief.guideContext?.sinceRead &&
    diagram?.explanation &&
    !presentation?.provisional
      ? diagram
      : null;
  const description = supporting === 'extra' ? diagram : paired;
  const answer =
    presentation?.run?.matches &&
    presentation.run.status === 'succeeded' &&
    !presentation.provisional &&
    !presentation.combined &&
    !presentation.ownerUnconfirmed &&
    baseTree !== headTree
      ? presentation.explanation
      : undefined;
  const heading = composition
    ? composition.title
    : description
      ? (description.explanation ?? description.title)
      : !brief.guideContext?.sinceRead
        ? (guide?.summary ?? answer)
        : undefined;
  const run = presentation?.run;
  const judgment =
    run?.matches && !presentation?.provisional && run.runId === brief.autoCapture?.runId
      ? brief.autoCapture.noVisibleChange
      : undefined;
  const remaining = extraBlocks
    .filter((item) => item !== block)
    .map((item) =>
      item === paired ? { ...item, explanation: undefined, impact: undefined } : item,
    );
  const context = brief.guideContext;
  const optionalGuide =
    !!presentation &&
    !reviewGuide &&
    !reviewComparison &&
    !context?.sinceRead &&
    context?.totalFiles !== null &&
    (brief.overallProvenance.kind !== 'stale' ||
      brief.overallProvenance.sourceKind === 'verification_report') &&
    baseTree !== headTree &&
    (composed || !!heading || context?.totalFiles === 1);
  return {
    screens,
    showVisual,
    supporting,
    primary,
    block,
    heading,
    impact: description?.impact,
    judgment,
    remaining,
    optionalGuide,
  };
}

export function AdditionalComparisons({
  blocks,
  presentation,
  fileLink,
  version,
}: {
  blocks: readonly Block[];
  presentation?: BriefPresentation | undefined;
  fileLink?: BriefFileLink | undefined;
  version: string;
}) {
  const t = useTranslations('BriefChange');
  return blocks.map((block, index) => {
    const key = JSON.stringify([version, block.kind, index]);
    const flow =
      block.kind === 'diagram_diff' && block.view && block.provenance.kind === 'agent_summary';
    const content = (
      <BriefVisual
        key={key}
        block={block}
        presentation={presentation}
        fileLink={fileLink}
        featured={!!presentation && !!flow}
      />
    );
    return presentation ? (
      <details key={key}>
        <summary className="cursor-pointer py-2 text-body wrap-anywhere">
          {block.title}
          {flow ? (
            <span className="ms-2 text-caption text-muted-foreground">{t('agent')}</span>
          ) : null}
        </summary>
        {content}
      </details>
    ) : (
      content
    );
  });
}

export function BriefVisual({
  block,
  presentation,
  fileLink,
  featured = false,
}: {
  block: Block;
  presentation?: BriefPresentation | undefined;
  fileLink?: BriefFileLink | undefined;
  featured?: boolean;
}) {
  const t = useTranslations('BriefChange');
  const tb = useTranslations('ProofBrief');
  const { openFile } = useContext(AnswerHostContext);
  const [current, setCurrent] = useState<Anchor | null>(null);
  const button = useRef<HTMLElement | null>(null);
  const find = (anchor: Anchor) =>
    presentation?.sources.find(
      (item) => item.path === anchor.path && item.line === anchor.line && item.side === anchor.side,
    );
  const source = current && find(current);
  const excerptFor = (source: Source | undefined) =>
    source &&
    presentation?.excerpts.find(
      (item) =>
        item.path === source.path &&
        item[source.side === 'head' ? 'after' : 'before'].some(
          (line) => line.line === source.line && line.text === source.text,
        ),
    );
  const excerpt = excerptFor(source || undefined);
  const canCompareSources = (before: Anchor, after: Anchor) => {
    const pair = excerptFor(find(before));
    return !!pair && pair === excerptFor(find(after));
  };
  const flow = block.kind === 'diagram_diff' && !!block.view;
  const pinned =
    block.kind === 'diagram_diff' && presentation
      ? {
          ...block,
          fileBindings: block.fileBindings.filter(
            ({ path, line, side }) => line && find({ path, line, side: side ?? 'head' }),
          ),
        }
      : block;
  const openSource = (anchor: Anchor) => {
    if (!find(anchor)) return;
    button.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCurrent(anchor);
  };
  return (
    <section
      aria-label={tb('region', { name: block.title })}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide comparison scrolls inside its own keyboard region
      tabIndex={flow ? undefined : 0}
      className={flow ? 'min-w-0' : 'min-w-0 overflow-x-auto'}
    >
      <Suspense
        fallback={
          <p aria-live="polite" className="m-0 text-caption text-muted-foreground">
            {tb('reading')}
          </p>
        }
      >
        <LazyAnswerBlocks
          blocks={[pinned]}
          featured={featured}
          canCompareSources={presentation ? canCompareSources : undefined}
          openSource={presentation ? openSource : undefined}
          openFile={presentation ? undefined : openFile}
        />
      </Suspense>
      {source ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setCurrent(null);
          }}
        >
          <DialogContent
            size="lg"
            finalFocus={button}
            className="flex min-w-0 flex-col gap-3 overflow-y-auto p-4"
          >
            <DialogTitle className="pr-7 font-mono wrap-anywhere">
              {source.path}:{source.line}
            </DialogTitle>
            <DialogDescription>
              {excerpt
                ? t('sourcePair')
                : t('source', { side: t(source.side === 'base' ? 'before' : 'after') })}
            </DialogDescription>
            {excerpt ? (
              <BriefExcerpt excerpt={excerpt} inDialog />
            ) : (
              <pre
                dir="auto"
                className="m-0 max-h-[50dvh] overflow-auto rounded-lg bg-muted p-3 text-body whitespace-pre-wrap wrap-anywhere"
              >
                {source.text || t('blank')}
              </pre>
            )}
            {fileLink ? (
              <Button
                variant="secondary"
                className="self-end"
                render={fileLink(source.path, source)}
                onClick={() => setCurrent(null)}
              >
                {t('code')}
              </Button>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

export function BriefComparison({
  brief,
  focus,
  presentation,
  files,
  visual,
  composed,
  captureNotice,
  uncaptured,
  guide,
  fileLink,
  previous = false,
}: {
  brief: ProofBriefView;
  focus: ReturnType<typeof briefFocus>;
  presentation?: BriefPresentation | undefined;
  files?: readonly FileChangeView[] | null | undefined;
  visual?: ReactNode;
  composed?: ReactNode;
  captureNotice?: ReactNode;
  uncaptured?: ReactNode;
  guide?: ReactNode;
  fileLink?: BriefFileLink | undefined;
  previous?: boolean;
}) {
  const t = useTranslations('BriefChange');
  const [all, setAll] = useState(false);
  const { primary, supporting, heading, impact, judgment, block } = focus;
  const run = presentation?.run;
  const incomplete = run?.matches && ['cancelled', 'failed', 'interrupted'].includes(run.status);
  const combined = presentation?.combined && !presentation.provisional && !incomplete;
  const examples = presentation?.excerpts ?? [];
  const first = examples[0];
  const extra =
    supporting === 'text'
      ? examples.slice(1)
      : fileLink || primary === 'composition'
        ? []
        : examples;
  const told = new Set(presentation?.chapters?.map(({ runId }) => runId));
  const otherEdits = presentation?.recentEdits?.filter(({ runId }) => !told.has(runId));
  const count = files?.length ?? brief.guideContext?.totalFiles;
  const shown = all ? examples.length : 1;
  const sampled = supporting === 'text' && count && count > shown;
  const file =
    supporting === 'text' && first ? files?.find((item) => item.path === first.path) : files?.[0];
  const hasChanges = brief.baseTree !== brief.headTree;
  if (
    !primary &&
    !heading &&
    !judgment &&
    !incomplete &&
    !presentation?.provisional &&
    !(presentation && hasChanges)
  ) {
    if (!hasChanges && brief.autoCapture?.status === 'completed') return null;
    return (
      <>
        {captureNotice}
        {uncaptured}
      </>
    );
  }
  const kind =
    heading || primary === 'composition' || block?.kind === 'diagram_diff'
      ? 'agent'
      : !primary
        ? 'git'
        : null;
  const Icon = kind === 'agent' ? Bot : FileDiff;
  return (
    <section
      aria-label={t('heading')}
      data-testid="brief-comparison"
      data-primary={primary ?? 'files'}
      className="group/comparison relative flex min-w-0 flex-col gap-3 [&_[data-slot=banner]]:[container:none]"
    >
      {comparisonWidth}
      {previous || incomplete || presentation?.provisional ? (
        <p className="m-0 flex items-start gap-1.5 text-caption text-warning">
          {previous ? (
            <History aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          )}
          {previous
            ? t('ago')
            : incomplete
              ? t('incomplete')
              : presentation?.ownerUnconfirmed
                ? t('unconfirmed')
                : t('progress')}
        </p>
      ) : null}
      {kind ||
      combined ||
      (run?.matches && !presentation?.provisional) ||
      heading ||
      judgment ||
      (!primary && file) ? (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
            {combined ? (
              <span className="inline-flex items-center gap-1">
                <GitMerge aria-hidden className="size-3.5" />
                {t('combined')}
              </span>
            ) : null}
            {combined && !previous && otherEdits?.length ? (
              <details data-testid="brief-runs" className="min-w-0 open:basis-full">
                <summary className="cursor-pointer py-1 text-foreground">
                  {t('recentEdits')}
                </summary>
                <div className="flex flex-wrap gap-1">
                  {otherEdits.map(({ runId, number }) => (
                    <Button
                      key={runId}
                      data-brief-run={runId}
                      variant="secondary"
                      render={
                        <Link
                          to="/sessions/$sessionId"
                          params={{ sessionId: brief.sessionId }}
                          search={reviewSessionSearch({ scope: 'run', runId })}
                          state={reviewOpeningState(runId)}
                        />
                      }
                    >
                      {t('recordedEdit', { number })}
                    </Button>
                  ))}
                </div>
              </details>
            ) : null}
            {kind ? (
              <span className="inline-flex items-center gap-1">
                <Icon aria-hidden className="size-3.5" />
                {t(kind)}
              </span>
            ) : null}
            {run?.matches && !presentation?.provisional ? (
              <Button
                variant="ghost"
                className="ms-auto"
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId: brief.sessionId }}
                    search={{ panel: 'run', run: run.runId, trace: true }}
                  />
                }
              >
                <History aria-hidden />
                {t('run')}
              </Button>
            ) : null}
          </div>
          {heading ? (
            <h2
              className="m-0 text-subtitle wrap-anywhere motion-reduce:transition-none group-data-min-30/comparison:text-title"
              style={semibold}
            >
              {heading}
            </h2>
          ) : !primary && file ? (
            <p className="m-0 text-body wrap-anywhere" style={semibold}>
              {t(file.status)} · <bdi>{file.path}</bdi>
              {files && files.length > 1 ? ' ' + t('plusFiles', { count: files.length - 1 }) : null}
            </p>
          ) : null}
          {judgment ? (
            <p className="m-0 text-body wrap-anywhere">
              {kind === 'agent' ? null : (
                <>
                  <Bot
                    aria-hidden
                    className="me-1 inline size-3.5 align-[-0.125em] text-muted-foreground"
                  />
                  <span className="text-muted-foreground">{t('agent')} · </span>
                </>
              )}
              {t('noVisibleChange')} {judgment}
            </p>
          ) : null}
          {impact && impact !== heading ? (
            <dl className="m-0 mt-2 flex min-w-0 flex-col gap-1">
              <dt className="text-caption text-muted-foreground" style={semibold}>
                {t('impacts')}
              </dt>
              <dd className="m-0 text-body wrap-anywhere">{impact}</dd>
            </dl>
          ) : null}
        </div>
      ) : null}
      {primary === 'composition' ? composed : null}
      {focus.screens.singles.length ? <SingleScreens images={focus.screens.singles} /> : null}
      {focus.showVisual ? (
        <>
          {visual}
          {captureNotice}
        </>
      ) : null}
      {supporting === 'guide' ? (
        guide
      ) : block ? (
        <BriefVisual
          featured
          fileLink={fileLink}
          block={
            block.kind === 'diagram_diff'
              ? {
                  ...block,
                  explanation: heading === block.explanation ? undefined : block.explanation,
                  impact: undefined,
                }
              : block
          }
          presentation={presentation}
        />
      ) : supporting === 'text' && first ? (
        <BriefExcerpt excerpt={first} fileLink={fileLink} />
      ) : hasChanges && !heading && !primary ? (
        <p className="m-0 text-caption text-muted-foreground">{t('unavailable')}</p>
      ) : null}
      {focus.showVisual ? null : captureNotice}
      {extra.length || sampled ? (
        <div className="flex flex-col items-start gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
            {extra.length ? (
              <Button variant="tertiary" aria-expanded={all} onClick={() => setAll(!all)}>
                {t(supporting === 'text' ? 'additional' : 'excerpts', { count: extra.length })}
              </Button>
            ) : null}
            {sampled ? <span>{t('sample', { shown, count })}</span> : null}
          </div>
          {all ? (
            <div className="grid w-full min-w-0 gap-3">
              {extra.map((item) => (
                <BriefExcerpt key={item.path} excerpt={item} fileLink={fileLink} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {uncaptured}
    </section>
  );
}
