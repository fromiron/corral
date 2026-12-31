import {
  ApiError,
  type BriefPresentation,
  type BriefReportView,
  type BriefScenarioView,
  type FileChangeView,
} from '@corral/client';
import type { ProofBriefView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  Button,
  CopyTextButton,
  cn,
  ExternalTurns,
  FileChangeRow,
  fontWeights,
  Provenance,
  shortTree,
  useProvenanceLabels,
} from '@corral/react/components';
import { History } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  AdditionalComparisons,
  BriefComparison,
  briefFocus,
} from '../../../workbench/BriefComparison.tsx';
import type { BriefFileLink } from '../../../workbench/BriefExcerpt.tsx';
import type { BriefAnchor } from '../../../workbench/briefAnchor.ts';
import type { PreparedReader } from '../../../workbench/briefReading.ts';
import { BriefSetup } from '../../../workbench/CheckSetup.tsx';
import {
  CriterionHarnessActions,
  useHarnessActionsShown,
} from '../../../workbench/HarnessActions.tsx';
import { reviewSessionSearch } from '../../../workbench/panels/routes.ts';
import { shownCriteria } from '../../../workbench/runResult.ts';
import { useBinding } from '../../FilesViews.tsx';
import { DecisionPanel } from '../DecisionPanel.tsx';
import { AutoCaptureNotice, SecondaryScreens, UncapturedScreens } from './AutoCapture.tsx';
import { BriefComposition, placedScreens } from './BriefComposition.tsx';
import { noChecks, noCriteria } from './BriefEvidence.tsx';
import { BriefFacts } from './BriefFacts.tsx';
import { ReferenceImages } from './CaptureImages.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';
import { type GuideActions, prComparisonDrift, ReviewGuideSection } from './ReviewGuideSection.tsx';
import {
  noVisual,
  type ProofBriefReading,
  useBriefSelection,
  useProofBrief,
} from './useProofBrief.tsx';
import { VisualCompare } from './VisualCompare.tsx';

const semibold = { fontVariationSettings: fontWeights.semibold };
const FILES_SHOWN = 8;
const measure = (presentation: BriefPresentation | undefined) =>
  presentation?.composition || presentation?.chapters
    ? 'max-w-5xl'
    : 'max-w-(--chat-content-max-width)';

function ChangedFiles({
  files,
  fileLink,
}: {
  files: readonly FileChangeView[];
  fileLink: BriefFileLink;
}) {
  const t = useTranslations('RunResult');
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  const rest = files.length - shown.length;
  return (
    <section
      aria-label={t('group.files')}
      data-testid="brief-files"
      className="flex min-w-0 flex-col items-start gap-1 fill-group p-1"
    >
      <ul className="m-0 flex w-full list-none flex-col gap-0.5 p-0">
        {shown.map((file) => (
          <li key={file.path} className="min-w-0">
            <FileChangeRow
              file={file}
              data-review-file={file.path}
              reserveReviewMark={false}
              render={fileLink(file.path)}
            />
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <Button variant="ghost" onClick={() => setAll(true)}>
          {t('more', { count: rest })}
        </Button>
      ) : null}
    </section>
  );
}

export function useStaleEvidence(
  provenance: ProofBriefView['overallProvenance'] | null,
  remoteMoved: boolean,
) {
  const t = useTranslations('ProofBrief');
  const { staleDetail } = useProvenanceLabels();
  if (provenance?.kind !== 'stale') return null;
  return remoteMoved
    ? t('remoteMoved')
    : t('staleEvidence', {
        detail: staleDetail(shortTree(provenance.recordedTree), shortTree(provenance.currentTree)),
      });
}

export function ProofBrief({
  brief,
  presentation,
  captureInSettings,
  captureProjectId,
  needsPreview,
  captureSetup,
  reports,
  scenarios,
  imageUrl,
  autoRetry,
  onCapture,
  onForget,
  guideActions,
  setupAction,
  renderCriterionEnd,
  criterionActions,
  files,
  workingHead,
  application,
  fileLink,
  anchor,
  refreshFailed = false,
  suggest = false,
  criteriaUnavailable,
  staleSaidBelow = false,
}: {
  staleSaidBelow?: boolean;
  brief: ProofBriefView;
  presentation?: BriefPresentation | undefined;
  captureInSettings?: boolean;
  captureProjectId?: string | undefined;
  needsPreview?: boolean;
  captureSetup?: ReactNode;
  files?: readonly FileChangeView[] | null | undefined;
  workingHead?: string | null | undefined;
  application?: 'applyReady' | 'applied' | null | undefined;
  fileLink?: BriefFileLink | undefined;
  refreshFailed?: boolean;
  suggest?: boolean;
  anchor?: BriefAnchor | null | undefined;
  criteriaUnavailable?: boolean;
  reports?: ReadonlyMap<string, BriefReportView>;
  scenarios?: readonly BriefScenarioView[];
  imageUrl: (captureId: string) => string;
  autoRetry?: ProofBriefReading['autoRetry'];
  onCapture?: (scenarioId: string, profileId?: string) => Promise<unknown>;
  onForget?: ((scenarioId: string, profileId: string) => Promise<unknown>) | undefined;
  guideActions?: GuideActions | undefined;
  setupAction?: ReactNode;
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
  criterionActions?: ((row: CriterionRow) => ReactNode) | undefined;
}) {
  const change = useTranslations('BriefChange');
  const focus = briefFocus(brief, presentation);
  const placed = placedScreens(presentation);
  const guideInSettings = focus.optionalGuide && !!guideActions && !(anchor && 'guide' in anchor);
  const t = useTranslations('ProofBrief');
  const te = useTranslations('ReviewEvidence');
  const verdict = useTranslations('RunVerdict');
  const totalFiles = brief.guideContext?.totalFiles ?? files?.length;
  const checkSource = brief.checksCompare.provenance;
  const checkCommit =
    (checkSource.kind === 'observed' || checkSource.kind === 'stale') &&
    checkSource.sourceKind === 'verification_report'
      ? reports?.get(checkSource.sourceId)?.report?.sourceHead
      : undefined;
  const commits = [
    ['recordedCheck', checkCommit],
    ['recordedGuide', brief.reviewGuide?.comparison.headSha],
    ['recordedPr', brief.reviewComparison?.origin.headSha],
  ] as const;
  const haveCommit = commits.some(([, commit]) => commit);
  const displayCommit = (sha: string) =>
    [workingHead, ...commits.map(([, commit]) => commit)].some(
      (other) => other && other !== sha && shortTree(other) === shortTree(sha),
    )
      ? sha
      : shortTree(sha);
  const criteriaEmpty = noCriteria(brief);
  const visibleCriteria = shownCriteria(brief.criteriaMatrix.rows);
  const checksEmpty = noChecks(brief);
  const visualEmpty = noVisual(brief);
  const quietCapture = captureSetup && captureInSettings;
  const remoteMoved = prComparisonDrift(brief) === 'prRemote';
  const staleEvidence = useStaleEvidence(brief.overallProvenance, remoteMoved);
  const nothing =
    brief.baseTree === brief.headTree &&
    !brief.latestVerdict &&
    !files?.length &&
    !brief.reviewGuide &&
    !brief.guideContext?.sinceRead;
  const visual = !visualEmpty ? (
    <VisualCompare
      preferred={focus.screens.preferred}
      expandable
      block={focus.screens.block}
      imageUrl={imageUrl}
      autoRetry={autoRetry}
      onCapture={onCapture}
      profiles={brief.reviewComparison ? undefined : brief.authProfiles}
      onForget={onForget}
      setupAction={setupAction}
      {...(scenarios ? { scenarios } : {})}
    />
  ) : null;
  const guide =
    !nothing &&
    (brief.reviewGuide ||
      brief.guideContext?.sinceRead?.reviewGuide ||
      (guideActions && (brief.baseTree !== brief.headTree || brief.guideContext?.sinceRead))) ? (
      <ReviewGuideSection
        key={brief.sessionId}
        brief={brief}
        actions={guideActions}
        featured={focus.supporting === 'guide'}
        focusRequest={anchor && 'guide' in anchor ? anchor.reveal : undefined}
      />
    ) : null;
  return (
    <article
      data-testid="proof-brief"
      aria-label={t('tab')}
      className={cn(
        '@container/brief mx-auto flex w-full min-w-0 flex-col gap-6 **:scroll-mt-20 **:@max-[40rem]/brief:scroll-mb-44',
        measure(presentation),
      )}
    >
      <header className="sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-(--chat-floor) py-2">
        <h2
          tabIndex={-1}
          ref={anchor?.criterion === undefined && !anchor?.guide ? anchor?.reveal : undefined}
          data-testid="brief-change-summary"
          className="m-0 text-body"
          style={semibold}
        >
          {nothing
            ? t('noChanges')
            : totalFiles !== undefined
              ? verdict('changed', { count: totalFiles })
              : brief.baseTree === brief.headTree
                ? verdict('changed', { count: 0 })
                : verdict('recorded')}
          {application ? ` · ${verdict(application)}` : null}
        </h2>
        <BriefFacts
          brief={brief}
          compact={!!presentation && !nothing}
          failed={refreshFailed}
          remoteMoved={remoteMoved ? staleEvidence : null}
        />
        {nothing ? null : (
          <span className="inline-flex min-w-0 items-center gap-1 text-caption text-muted-foreground @max-[36rem]/brief:order-1 @max-[36rem]/brief:basis-full">
            <span data-testid="brief-range" className="font-mono">
              {t('range', { base: shortTree(brief.baseTree), head: shortTree(brief.headTree) })}
            </span>
            <CopyTextButton text={`${brief.baseTree} ${brief.headTree}`} code />
          </span>
        )}
        {staleEvidence && !remoteMoved && !staleSaidBelow ? (
          <p
            data-testid="brief-stale-detail"
            className="m-0 basis-full text-caption text-warning @max-[36rem]/brief:order-2 @min-[36rem]/brief:hidden"
          >
            {staleEvidence}
          </p>
        ) : null}
      </header>
      <BriefComparison
        key={JSON.stringify([brief.sessionId, brief.baseTree, brief.headTree])}
        brief={brief}
        focus={focus}
        presentation={presentation}
        previous={refreshFailed}
        files={files}
        fileLink={fileLink}
        visual={visual}
        composed={
          presentation ? (
            <BriefComposition
              sessionId={brief.sessionId}
              presentation={presentation}
              imageUrl={imageUrl}
              fileLink={fileLink}
            />
          ) : null
        }
        captureNotice={
          <AutoCaptureNotice
            brief={brief}
            screens={focus.screens}
            placed={placed}
            projectId={captureProjectId}
          />
        }
        uncaptured={
          <UncapturedScreens
            brief={brief}
            screens={focus.screens}
            placed={placed}
            projectId={captureProjectId}
          />
        }
        guide={guide}
      />
      {visual && focus.primary !== 'visual' ? (
        <SecondaryScreens
          screens={focus.screens}
          folded={focus.primary === 'composition' || focus.screens.secondary}
        >
          {visual}
        </SecondaryScreens>
      ) : null}
      <ReferenceImages images={brief.referenceImages} />
      {needsPreview ? setupAction : quietCapture ? null : captureSetup}
      {focus.remaining.length ? (
        <div data-testid="brief-extra" className="flex min-w-0 flex-col gap-3">
          <AdditionalComparisons
            blocks={focus.remaining}
            version={JSON.stringify([brief.sessionId, brief.baseTree, brief.headTree])}
            presentation={presentation}
            fileLink={fileLink}
          />
        </div>
      ) : null}
      {focus.supporting !== 'guide' && !guideInSettings ? guide : null}
      {!checksEmpty || brief.checksCompare.structural || !criteriaEmpty || criteriaUnavailable ? (
        <details
          data-testid="brief-review-details"
          open={
            !!(
              anchor?.criterion ||
              criteriaUnavailable ||
              brief.checksCompare.structural?.changes === null ||
              brief.latestVerdict === 'revise' ||
              brief.checksCompare.rows.some(
                (row) => row.head.verdict === 'fail' && row.head.provenance.kind !== 'stale',
              )
            )
          }
          className="min-w-0"
        >
          <summary className="cursor-pointer py-2 text-body" style={semibold}>
            {change('reviewDetails')}
          </summary>
          <div className="flex min-w-0 flex-col gap-3 pt-2">
            {(!checksEmpty || brief.checksCompare.structural) && (
              <ChecksCompare
                block={brief.checksCompare}
                baseTree={brief.baseTree}
                headTree={brief.headTree}
                {...(reports ? { reports } : {})}
              />
            )}
            {criteriaUnavailable ? (
              <p role="status" className="m-0 text-caption text-warning">
                {te(visibleCriteria.length ? 'criteriaUnavailable' : 'criteriaUnavailableEmpty')}
              </p>
            ) : null}
            {!criteriaEmpty && (
              <CriteriaMatrix
                block={{ ...brief.criteriaMatrix, rows: visibleCriteria }}
                sessionId={brief.sessionId}
                source={brief.criteriaSource}
                {...(renderCriterionEnd ? { renderCriterionEnd } : {})}
                criterionActions={criterionActions}
                anchor={anchor ?? null}
              />
            )}
          </div>
        </details>
      ) : null}
      {!nothing && (workingHead || haveCommit) ? (
        <details
          data-testid="brief-commits"
          key={JSON.stringify([workingHead, commits])}
          open={Boolean(
            workingHead && commits.some(([, commit]) => commit && commit !== workingHead),
          )}
          className="min-w-0 text-caption text-muted-foreground"
        >
          <summary className="cursor-pointer">{t('gitEvidence')}</summary>
          {workingHead ? <p>{verdict('head', { commit: displayCommit(workingHead) })}</p> : null}
          {commits.map(([key, sha]) =>
            sha ? <p key={key}>{verdict(key, { commit: displayCommit(sha) })}</p> : null,
          )}
          {!haveCommit && <p>{verdict('recordedTreeOnly')}</p>}
        </details>
      ) : null}
      {files?.length && fileLink ? <ChangedFiles files={files} fileLink={fileLink} /> : null}
      {brief.externalTurns?.length ? (
        <div data-testid="brief-external" className="flex min-w-0 flex-col gap-3">
          <Provenance provenance={{ kind: 'unobserved' }} className="self-start" />
          <ExternalTurns turns={brief.externalTurns} />
        </div>
      ) : null}
      {!nothing &&
      (guideInSettings ||
        quietCapture ||
        (suggest && (checksEmpty || criteriaEmpty)) ||
        (visualEmpty && !needsPreview && setupAction)) ? (
        <details className="min-w-0 text-caption text-muted-foreground">
          <summary className="cursor-pointer py-2">{change('setup')}</summary>
          <div className="flex flex-wrap items-center gap-2">
            {suggest && (checksEmpty || criteriaEmpty) ? (
              <BriefSetup
                sessionId={brief.sessionId}
                checks={checksEmpty}
                criteria={criteriaEmpty}
              />
            ) : null}
            {quietCapture ? captureSetup : null}
            {!needsPreview && (visualEmpty || quietCapture) ? setupAction : null}
          </div>
          {guideInSettings ? <div className="mt-3">{guide}</div> : null}
        </details>
      ) : null}
    </article>
  );
}

export function ProofBriefPanel({
  session,
  shown = true,
  copyChanged,
  frame = 'panel',
  prepared,
  readOnly = false,
  prRefresh,
  fileLink,
}: {
  fileLink?: BriefFileLink;
  session: WorkSession;
  shown?: boolean;
  copyChanged?: string | undefined;
  frame?: 'panel' | 'page';
  prepared?: PreparedReader | undefined;
  readOnly?: boolean;
  prRefresh?: GuideActions['prRefresh'];
}) {
  const t = useTranslations('ProofBrief');
  const tf = useTranslations('Files');
  const te = useTranslations('ReviewEvidence');
  const harnessShown = useHarnessActionsShown();
  const desk = frame === 'panel';
  const { binding, failed: folderFailed } = useBinding(
    desk && !readOnly ? session.projectId : null,
  );
  const reading = useProofBrief({
    session,
    shown,
    copyChanged,
    readOnly: readOnly || !desk,
    prepared,
    prRefresh,
  });
  const editable = desk && !readOnly && !!reading.current;
  const { read, again, brief, loaded } = reading;
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const selection = useBriefSelection(
    session.sessionId,
    brief,
    shown && desk && !!reading.current,
    'current',
  );
  if (!brief)
    return read.state === 'failed' &&
      read.error instanceof ApiError &&
      read.error.code === 'TARGET_NOT_FOUND' ? (
      <p className="m-0 p-3 text-caption text-muted-foreground">{t('targetPending')}</p>
    ) : read.state === 'failed' ? (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-2 p-3 text-body text-destructive"
      >
        {t('readFailed', { message: read.message })}
        <Button variant="tertiary" onClick={again}>
          {tf('retry')}
        </Button>
      </div>
    ) : (
      <p className="m-0 px-6 py-10 text-center text-caption text-muted-foreground">
        {t('reading')}
      </p>
    );
  const unchanged = brief.baseTree === brief.headTree;
  return (
    <div className="@container/brief flex min-h-full min-w-0 flex-col overflow-x-clip">
      <div className={cn('flex min-w-0 flex-1 flex-col gap-6', desk && 'px-3 py-4')}>
        {read.state === 'failed' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-body text-destructive"
          >
            {te('previous')}
            <Button variant="tertiary" aria-label={te('retryBrief')} onClick={again}>
              {tf('retry')}
            </Button>
          </div>
        ) : null}
        <ProofBrief
          brief={brief}
          presentation={brief.details?.presentation}
          captureInSettings={reading.captureInSettings}
          captureProjectId={reading.captureProjectId}
          needsPreview={reading.needsPreview}
          captureSetup={reading.captureSetup}
          suggest={editable}
          refreshFailed={read.state === 'failed'}
          staleSaidBelow={editable && !unchanged}
          {...(loaded ? { reports: loaded.reports, scenarios: loaded.scenarios } : {})}
          files={loaded?.files}
          workingHead={loaded?.workingHead}
          application={reading.application}
          fileLink={
            fileLink ??
            ((path) => (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: session.sessionId }}
                search={reviewSessionSearch({ scope: 'session', file: path })}
              />
            ))
          }
          anchor={selection.anchor}
          criteriaUnavailable={selection.unavailable}
          imageUrl={reading.imageUrl}
          autoRetry={reading.autoRetry}
          onCapture={reading.onCapture}
          onForget={reading.onForget}
          guideActions={reading.guideActions}
          criterionActions={
            harnessShown && editable
              ? (row) => <CriterionHarnessActions sessionId={session.sessionId} row={row} />
              : undefined
          }
          setupAction={reading.setupAction}
        />
        {editable ? (
          <div
            className={cn(
              'mx-auto flex w-full min-w-0 flex-col gap-3 empty:hidden',
              measure(brief.details?.presentation),
            )}
          >
            <DecisionPanel
              key={`decision:${session.sessionId}`}
              sessionId={session.sessionId}
              from={brief.baseTree}
              to={brief.headTree}
              expectedCopyGeneration={brief.reviewComparison?.copyGeneration}
              expectedComparison={
                brief.reviewComparison
                  ? {
                      headSha: brief.reviewComparison.origin.headSha,
                      baseRefName: brief.reviewComparison.origin.baseRefName,
                      baseSha: brief.reviewComparison.origin.baseSha,
                      mergeBase: brief.reviewComparison.origin.mergeBase,
                    }
                  : undefined
              }
              onConflict={again}
              changed={`${copyChanged ?? ''}\n${reading.tick}`}
              linked={Boolean(binding)}
              review={Boolean(session.reviewPrOrigin)}
              folderFailed={folderFailed}
              active={loaded?.active ?? true}
              runId={loaded?.latest}
              runNumber={(runId) => (loaded?.order.indexOf(runId) ?? -1) + 1 || undefined}
              primary={brief.overallProvenance.kind !== 'stale'}
              judged={!unchanged}
              barSlot={barSlot}
            />
          </div>
        ) : null}
      </div>
      {readOnly || (editable && !unchanged) ? (
        <DecisionBar
          provenance={brief.overallProvenance}
          remoteMoved={prComparisonDrift(brief) === 'prRemote'}
          state={readOnly ? 'readOnly' : 'open'}
          padded={desk}
          slot={setBarSlot}
          width={measure(brief.details?.presentation)}
        />
      ) : null}
    </div>
  );
}

function DecisionBar({
  provenance,
  remoteMoved,
  state,
  padded,
  slot,
  width,
}: {
  width: string;
  provenance: ProofBriefView['overallProvenance'];
  remoteMoved: boolean;
  state: 'open' | 'readOnly';
  padded: boolean;
  slot: (node: HTMLElement | null) => void;
}) {
  const t = useTranslations('ProofBrief');
  const staleEvidence = useStaleEvidence(provenance, remoteMoved);
  return (
    <div
      data-testid="brief-decision"
      data-state={state}
      className={cn(
        'z-10 shrink-0 border-t border-border bg-background pb-[env(safe-area-inset-bottom)]',
        'sticky bottom-0 @min-[40rem]/brief:static',
        state === 'open' && 'hidden has-[button]:block',
      )}
    >
      <div
        className={cn('mx-auto flex w-full min-w-0 flex-col gap-2 py-2', width, padded && 'px-3')}
      >
        {state === 'open' ? (
          <>
            {staleEvidence ? (
              <p
                data-testid="brief-stale-warning"
                className="m-0 flex min-w-0 items-start gap-1 text-caption text-warning"
              >
                <History aria-hidden className="mt-0.5 size-3 shrink-0" />
                <span className="min-w-0">{staleEvidence}</span>
              </p>
            ) : null}
            <div
              ref={slot}
              className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
            />
          </>
        ) : (
          <p className="m-0 text-caption text-muted-foreground">{t('readOnly')}</p>
        )}
      </div>
    </div>
  );
}
