import type { FileChangeView, VerificationResultView } from '@corral/client';
import {
  type MeetingHandoffReceipt,
  type ProofBriefView,
  TERMINAL_RUN_STATUSES,
  type VisualScenarioConfig,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  AnswerHostContext,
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
import { lazy, type ReactElement, type ReactNode, Suspense, useContext, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import { type BriefAnchor, useBriefAnchor } from '../../../workbench/briefAnchor.ts';
import {
  CriterionHarnessActions,
  useHarnessActionsShown,
} from '../../../workbench/HarnessActions.tsx';
import { useSettingsNavigation } from '../../../workbench/navigation.ts';
import { reviewSessionSearch } from '../../../workbench/panels/routes.ts';
import { useReading } from '../../../workbench/reading.ts';
import { useBinding } from '../../FilesViews.tsx';
import { DecisionPanel } from '../DecisionPanel.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';
import { ReviewGuideSection } from './ReviewGuideSection.tsx';
import { VisualCompare } from './VisualCompare.tsx';

const semibold = { fontVariationSettings: fontWeights.semibold };
const FILES_SHOWN = 8;

function ChangedFiles({
  files,
  fileLink,
}: {
  files: readonly FileChangeView[];
  fileLink: (path: string) => ReactElement;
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
            <FileChangeRow file={file} data-review-file={file.path} render={fileLink(file.path)} />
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

function onlyRemoteMoved(brief: ProofBriefView) {
  return brief.reviewComparison?.workingTree === brief.headTree;
}

function useStaleEvidence(provenance: ProofBriefView['overallProvenance'], remoteMoved: boolean) {
  const t = useTranslations('ProofBrief');
  const { staleDetail } = useProvenanceLabels();
  if (provenance.kind !== 'stale') return null;
  return remoteMoved
    ? t('remoteMoved')
    : t('staleEvidence', {
        detail: staleDetail(shortTree(provenance.recordedTree), shortTree(provenance.currentTree)),
      });
}

const AnswerBlocks = lazy(() =>
  import('@corral/react/artifacts').then((module) => ({ default: module.AnswerBlocks })),
);

export function ProofBrief({
  brief,
  reports,
  meetings,
  scenarios,
  imageUrl,
  onCapture,
  onGenerateReviewGuide,
  setupAction,
  renderCriterionEnd,
  criterionActions,
  files,
  fileLink,
  anchor,
}: {
  brief: ProofBriefView;
  files?: readonly FileChangeView[] | undefined;
  fileLink?: ((path: string) => ReactElement) | undefined;
  anchor?: BriefAnchor | null | undefined;
  reports?: ReadonlyMap<string, VerificationResultView>;
  meetings?: readonly MeetingHandoffReceipt[];
  scenarios?: readonly VisualScenarioConfig[];
  imageUrl: (captureId: string) => string;
  onCapture?: (scenarioId: string) => Promise<unknown>;
  onGenerateReviewGuide?: (() => Promise<void>) | undefined;
  setupAction?: ReactNode;
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
  criterionActions?: ((row: CriterionRow) => ReactNode) | undefined;
}) {
  const { openFile } = useContext(AnswerHostContext);
  const t = useTranslations('ProofBrief');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const remoteMoved = onlyRemoteMoved(brief);
  const staleEvidence = useStaleEvidence(brief.overallProvenance, remoteMoved);
  const labels = useProvenanceLabels();
  return (
    <div
      data-testid="proof-brief"
      className="@container/brief mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-6 **:scroll-mt-20 **:@max-[40rem]/brief:scroll-mb-44"
    >
      <header className="sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-background py-2">
        <p data-testid="brief-verdict" className="m-0 text-body" style={semibold}>
          {brief.latestVerdict
            ? tc('last', { verdict: tv(brief.latestVerdict) })
            : tc('notReviewed')}
        </p>
        <span className="inline-flex min-w-0 items-center gap-1 text-caption text-muted-foreground @max-[36rem]/brief:order-1 @max-[36rem]/brief:basis-full">
          <span data-testid="brief-range" className="font-mono">
            {t('range', { base: shortTree(brief.baseTree), head: shortTree(brief.headTree) })}
          </span>
          <CopyTextButton text={`${brief.baseTree} ${brief.headTree}`} code />
        </span>
        <Provenance
          provenance={brief.overallProvenance}
          className="ms-auto"
          labels={
            remoteMoved && staleEvidence ? { ...labels, staleDetail: () => staleEvidence } : labels
          }
        />
        {staleEvidence && !remoteMoved ? (
          <p
            aria-hidden
            data-testid="brief-stale-detail"
            className="m-0 basis-full text-caption text-warning @max-[36rem]/brief:order-2 @min-[36rem]/brief:hidden"
          >
            {staleEvidence}
          </p>
        ) : null}
      </header>
      <CriteriaMatrix
        block={brief.criteriaMatrix}
        sessionId={brief.sessionId}
        {...(meetings ? { meetings } : {})}
        {...(renderCriterionEnd ? { renderCriterionEnd } : {})}
        criterionActions={criterionActions}
        anchor={anchor ?? null}
      />
      <ChecksCompare
        block={brief.checksCompare}
        baseTree={brief.baseTree}
        headTree={brief.headTree}
        {...(reports ? { reports } : {})}
      />
      <VisualCompare
        block={brief.visualCompare}
        imageUrl={imageUrl}
        onCapture={onCapture}
        setupAction={setupAction}
        {...(scenarios ? { scenarios } : {})}
      />
      {files?.length && fileLink ? <ChangedFiles files={files} fileLink={fileLink} /> : null}
      {brief.extraBlocks.length ? (
        <div data-testid="brief-extra" className="flex min-w-0 flex-col gap-2">
          <Suspense fallback={null}>
            {brief.extraBlocks.map((block, index) => (
              <section
                // biome-ignore lint/suspicious/noArrayIndexKey: a brief's extra blocks never reorder within one read.
                key={`${block.kind}:${index}`}
                aria-label={t('region', { name: block.title })}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a block wider than the brief scrolls inside itself and must be reachable by keyboard
                tabIndex={0}
                className="min-w-0 overflow-x-auto"
              >
                <AnswerBlocks blocks={[block]} openFile={openFile} />
              </section>
            ))}
          </Suspense>
        </div>
      ) : null}
      {brief.reviewGuide || onGenerateReviewGuide ? (
        <ReviewGuideSection
          key={brief.sessionId}
          sessionId={brief.sessionId}
          guide={brief.reviewGuide}
          onGenerate={onGenerateReviewGuide}
        />
      ) : null}
      {brief.externalTurns?.length ? (
        <div data-testid="brief-external" className="flex min-w-0 flex-col gap-3">
          <Provenance provenance={{ kind: 'unobserved' }} className="self-start" />
          <ExternalTurns turns={brief.externalTurns} />
        </div>
      ) : null}
    </div>
  );
}

interface Loaded {
  brief: ProofBriefView;
  reports: ReadonlyMap<string, VerificationResultView>;
  meetings: MeetingHandoffReceipt[];
  scenarios: VisualScenarioConfig[];
  files: FileChangeView[];
  active: boolean;
  order: string[];
  latest: string | undefined;
}

async function loadBrief(services: StudioServices, session: WorkSession): Promise<Loaded> {
  const { workspaces, harnesses, meetingHandoffs, transport } = services;
  const { sessionId, projectId } = session;
  if (!workspaces) throw new Error('No workspace service');
  const [brief, changes, reports, tools, runs] = await Promise.all([
    workspaces.proofBrief(sessionId),
    (async () => workspaces.changes(sessionId, { kind: 'session' }))().catch(() => null),
    workspaces.verifications(sessionId).catch(() => []),
    harnesses ? harnesses.projectTools(projectId).catch(() => null) : null,
    transport.listRuns().catch(() => []),
  ]);
  const mine = runs
    .filter((run) => run.sessionId === sessionId)
    .toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  const linked = brief.criteriaMatrix.rows.some((row) => row.meetingItemId);
  const meetings =
    linked && meetingHandoffs
      ? (await meetingHandoffs.list(sessionId).catch(() => ({ handoffs: [] }))).handoffs.filter(
          (receipt) => receipt.targetSessionId === sessionId,
        )
      : [];
  return {
    brief,
    reports: new Map(reports.map((report) => [report.verificationId, report])),
    meetings,
    scenarios: tools?.visualScenarios ?? [],
    files: changes && !changes.unavailable ? changes.files : [],
    active: mine.some((run) => !TERMINAL_RUN_STATUSES.has(run.status)),
    order: mine.map((run) => run.runId),
    latest: mine.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId,
  };
}

export function ProofBriefPanel({
  session,
  shown = true,
  copyChanged,
  frame = 'panel',
  readOnly = false,
}: {
  session: WorkSession;
  shown?: boolean;
  copyChanged?: string | undefined;
  frame?: 'panel' | 'page';
  readOnly?: boolean;
}) {
  const t = useTranslations('ProofBrief');
  const tf = useTranslations('Files');
  const tk = useTranslations('Checks');
  const services = useServices();
  const navigation = useSettingsNavigation();
  const harnessShown = useHarnessActionsShown();
  const { binding, failed: folderFailed } = useBinding(session.projectId);
  const [tick, setTick] = useState(0);
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    if (shown) setTick((value) => value + 1);
    setSeen(shown);
  }
  const read = useReading(session.sessionId, `${copyChanged ?? ''}\n${tick}`, () =>
    loadBrief(services, session),
  );
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const anchor = useBriefAnchor(session.sessionId);
  const loaded = 'value' in read ? read.value : undefined;
  const workspaces = services.workspaces;
  const again = () => setTick((value) => value + 1);
  if (!loaded)
    return read.state === 'failed' ? (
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
  const { brief } = loaded;
  const desk = frame === 'panel';
  const unchanged = brief.baseTree === brief.headTree;
  return (
    <div className="@container/brief flex min-h-full min-w-0 flex-col overflow-x-clip">
      <div className={cn('flex min-w-0 flex-1 flex-col gap-6', desk && 'px-3 py-4')}>
        {read.state === 'failed' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-body text-destructive"
          >
            {t('readFailed', { message: read.message })}
            <Button variant="tertiary" onClick={again}>
              {tf('retry')}
            </Button>
          </div>
        ) : null}
        <ProofBrief
          brief={brief}
          reports={loaded.reports}
          meetings={loaded.meetings}
          scenarios={loaded.scenarios}
          files={loaded.files}
          fileLink={(path) => (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: session.sessionId }}
              search={reviewSessionSearch({ scope: 'session', file: path })}
            />
          )}
          anchor={shown ? anchor : null}
          imageUrl={(captureId) =>
            workspaces?.proofCaptureImageUrl(session.sessionId, captureId) ?? ''
          }
          onCapture={
            desk
              ? async (scenarioId) => {
                  await workspaces?.captureProofBrief(session.sessionId, scenarioId);
                  again();
                }
              : undefined
          }
          onGenerateReviewGuide={
            desk &&
            !readOnly &&
            !session.archivedAt &&
            !unchanged &&
            workspaces &&
            services.mode === 'server'
              ? async () => {
                  try {
                    await workspaces.generateReviewGuide(session.sessionId);
                  } finally {
                    again();
                  }
                }
              : undefined
          }
          criterionActions={
            harnessShown && !readOnly
              ? (row) => <CriterionHarnessActions sessionId={session.sessionId} row={row} />
              : undefined
          }
          setupAction={
            desk && services.mode === 'server' ? (
              <Button
                variant="secondary"
                render={<Link {...navigation.link('workspace', session.projectId)} />}
              >
                {tk('openProjectTools')}
              </Button>
            ) : undefined
          }
        />
        {readOnly ? null : (
          <div
            className={cn(
              'mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-3 empty:hidden',
              !desk && 'hidden',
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
              changed={`${copyChanged ?? ''}\n${tick}`}
              linked={Boolean(binding)}
              review={Boolean(session.reviewPrOrigin)}
              folderFailed={folderFailed}
              active={loaded.active}
              runId={loaded.latest}
              runNumber={(runId) => loaded.order.indexOf(runId) + 1 || undefined}
              primary={brief.overallProvenance.kind !== 'stale'}
              judged={!unchanged}
              barSlot={barSlot}
            />
          </div>
        )}
      </div>
      <DecisionBar
        provenance={brief.overallProvenance}
        remoteMoved={onlyRemoteMoved(brief)}
        state={readOnly ? 'readOnly' : unchanged ? 'noChanges' : 'open'}
        padded={desk}
        slot={setBarSlot}
      />
    </div>
  );
}

function DecisionBar({
  provenance,
  remoteMoved,
  state,
  padded,
  slot,
}: {
  provenance: ProofBriefView['overallProvenance'];
  remoteMoved: boolean;
  state: 'open' | 'readOnly' | 'noChanges';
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
        className={cn(
          'mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-2 py-2',
          padded && 'px-3',
        )}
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
          <p className="m-0 text-caption text-muted-foreground">
            {t(state === 'readOnly' ? 'readOnly' : 'noChanges')}
          </p>
        )}
      </div>
    </div>
  );
}
