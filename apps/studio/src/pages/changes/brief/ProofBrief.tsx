import { ApiError, type FileChangeView, type VerificationResultView } from '@corral/client';
import {
  type ProofBriefView,
  type ReviewGuideView,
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
import { useLocale, useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import { type BriefAnchor, useBriefAnchor } from '../../../workbench/briefAnchor.ts';
import {
  CriterionHarnessActions,
  useHarnessActionsShown,
} from '../../../workbench/HarnessActions.tsx';
import { useSettingsNavigation } from '../../../workbench/navigation.ts';
import { reviewSessionSearch } from '../../../workbench/panels/routes.ts';
import { useReading } from '../../../workbench/reading.ts';
import { readWorkspaceAgain, useWorkspaceVersion } from '../../../workbench/workspaceEvents.ts';
import { useBinding } from '../../FilesViews.tsx';
import { DecisionPanel } from '../DecisionPanel.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';
import { type GuideActions, prComparisonDrift, ReviewGuideSection } from './ReviewGuideSection.tsx';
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
  scenarios,
  imageUrl,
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
  staleSaidBelow = false,
}: {
  staleSaidBelow?: boolean;
  brief: ProofBriefView;
  files?: readonly FileChangeView[] | null | undefined;
  workingHead?: string | null | undefined;
  application?: 'applyReady' | 'applied' | null | undefined;
  fileLink?: ((path: string) => ReactElement) | undefined;
  anchor?: BriefAnchor | null | undefined;
  reports?: ReadonlyMap<string, VerificationResultView>;
  scenarios?: readonly VisualScenarioConfig[];
  imageUrl: (captureId: string) => string;
  onCapture?: (scenarioId: string, profileId?: string) => Promise<unknown>;
  onForget?: ((scenarioId: string, profileId: string) => Promise<unknown>) | undefined;
  guideActions?: GuideActions | undefined;
  setupAction?: ReactNode;
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
  criterionActions?: ((row: CriterionRow) => ReactNode) | undefined;
}) {
  const { openFile } = useContext(AnswerHostContext);
  const t = useTranslations('ProofBrief');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const verdict = useTranslations('RunVerdict');
  const results = useTranslations('RunResult');
  const totalFiles = brief.guideContext?.totalFiles ?? files?.length;
  const failing = brief.checksCompare.rows.filter(
    ({ head }) =>
      head.verdict === 'fail' &&
      head.provenance.kind === 'observed' &&
      head.provenance.tree === brief.headTree,
  ).length;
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
  const criteriaEmpty =
    !brief.criteriaMatrix.rows.length &&
    !brief.criteriaMatrix.latestVerdict &&
    !brief.criteriaMatrix.unlinkedChecks.length &&
    brief.criteriaMatrix.provenance.kind === 'unavailable' &&
    brief.criteriaMatrix.provenance.reason === 'not_run';
  const checksEmpty =
    !brief.checksCompare.rows.length &&
    brief.checksCompare.provenance.kind === 'unavailable' &&
    brief.checksCompare.provenance.reason === 'not_run';
  const visualEmpty =
    !brief.visualCompare.pairs.length &&
    brief.visualCompare.provenance.kind === 'unavailable' &&
    brief.visualCompare.provenance.reason === 'scenario_not_configured';
  const absent = [
    criteriaEmpty && verdict('criteria'),
    checksEmpty && verdict('checks'),
    visualEmpty && verdict('visual'),
  ].filter(Boolean);
  const remoteMoved = prComparisonDrift(brief) === 'prRemote';
  const staleEvidence = useStaleEvidence(brief.overallProvenance, remoteMoved);
  const labels = useProvenanceLabels();
  const nothing =
    brief.baseTree === brief.headTree &&
    !brief.latestVerdict &&
    !files?.length &&
    !brief.reviewGuide &&
    !brief.guideContext?.sinceRead;
  return (
    <div
      data-testid="proof-brief"
      className="@container/brief mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-6 **:scroll-mt-20 **:@max-[40rem]/brief:scroll-mb-44"
    >
      <header className="sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-background py-2">
        <p data-testid="brief-change-summary" className="m-0 text-body" style={semibold}>
          {nothing
            ? t('noChanges')
            : totalFiles !== undefined
              ? verdict('changed', { count: totalFiles })
              : brief.baseTree === brief.headTree
                ? verdict('changed', { count: 0 })
                : verdict('recorded')}
          {application ? ` · ${verdict(application)}` : null}
          {failing ? (
            <span className="text-destructive">
              {' '}
              · {results('checks.fail', { count: failing })}
            </span>
          ) : null}
        </p>
        {nothing ? null : (
          <>
            <p data-testid="brief-verdict" className="m-0 text-caption">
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
                remoteMoved && staleEvidence
                  ? { ...labels, staleDetail: () => staleEvidence }
                  : labels
              }
            />
          </>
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
      {!nothing &&
      (brief.reviewGuide ||
        brief.guideContext?.sinceRead?.reviewGuide ||
        (guideActions && (brief.baseTree !== brief.headTree || brief.guideContext?.sinceRead))) ? (
        <ReviewGuideSection
          key={brief.sessionId}
          brief={brief}
          actions={guideActions}
          focusRequest={anchor && 'guide' in anchor ? anchor.at : undefined}
        />
      ) : null}
      {!nothing && (workingHead || haveCommit) ? (
        <details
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
      {!nothing && absent.length ? (
        <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          {verdict('unconfiguredGroups', { groups: absent.join(' · ') })}
          {visualEmpty ? setupAction : null}
        </div>
      ) : null}
      {!criteriaEmpty && (
        <CriteriaMatrix
          block={brief.criteriaMatrix}
          sessionId={brief.sessionId}
          source={brief.criteriaSource}
          {...(renderCriterionEnd ? { renderCriterionEnd } : {})}
          criterionActions={criterionActions}
          anchor={anchor ?? null}
        />
      )}
      {!checksEmpty && (
        <ChecksCompare
          block={brief.checksCompare}
          baseTree={brief.baseTree}
          headTree={brief.headTree}
          {...(reports ? { reports } : {})}
        />
      )}
      {!visualEmpty && (
        <VisualCompare
          block={brief.visualCompare}
          imageUrl={imageUrl}
          onCapture={onCapture}
          profiles={brief.authProfiles}
          onForget={onForget}
          setupAction={setupAction}
          {...(scenarios ? { scenarios } : {})}
        />
      )}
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
  reports: ReadonlyMap<string, VerificationResultView>;
  scenarios: VisualScenarioConfig[];
  files: FileChangeView[] | null;
  workingHead: string | null;
  active: boolean;
  order: string[];
  latest: string | undefined;
}

async function loadBriefDetails(
  services: StudioServices,
  session: WorkSession,
  brief: ProofBriefView,
): Promise<Loaded> {
  const { workspaces, harnesses, transport } = services;
  const { sessionId, projectId } = session;
  if (!workspaces) throw new Error('No workspace service');
  const [changes, reports, tools, runs, git] = await Promise.all([
    (async () => workspaces.changes(sessionId, { kind: 'session' }))().catch(() => null),
    workspaces.verifications(sessionId).catch(() => []),
    harnesses ? harnesses.projectTools(projectId).catch(() => null) : null,
    transport.listRuns().catch(() => null),
    workspaces.gitStatus?.({ kind: 'session', id: sessionId }).catch(() => null),
  ]);
  const mine = (runs ?? [])
    .filter((run) => run.sessionId === sessionId)
    .toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  const active = !runs || mine.some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
  return {
    reports: new Map(reports.map((report) => [report.verificationId, report])),
    scenarios: tools?.visualScenarios ?? [],
    files:
      changes &&
      !changes.unavailable &&
      changes.from === brief.baseTree &&
      changes.to === brief.headTree
        ? changes.files
        : null,
    active,
    workingHead: git?.head.oid ?? null,
    order: mine.map((run) => run.runId),
    latest: mine.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId,
  };
}

async function currentApplication(
  workspaces: NonNullable<StudioServices['workspaces']>,
  brief: ProofBriefView,
): Promise<'applyReady' | 'applied' | null> {
  const { sessionId, headTree } = brief;
  const plan = await workspaces.wholeCopyPlan?.(sessionId);
  if (
    !plan ||
    plan.copyTree !== headTree ||
    !plan.files.length ||
    plan.files.some((file) => file.outcome === 'conflict')
  )
    return null;
  if (plan.files.some((file) => file.outcome === 'apply')) return 'applyReady';
  const latest = (await workspaces.integrations?.(sessionId))?.[0];
  if (latest?.state !== 'applied') return null;
  const [receipt, revert] = await Promise.all([
    workspaces.runIntegration?.(sessionId, latest.integrationId),
    workspaces.runIntegrationRevert?.(sessionId, latest.integrationId),
  ]);
  return receipt?.state === 'applied' &&
    revert === null &&
    receipt.approval.copyTree === plan.copyTree &&
    receipt.approval.sourceIdentity === plan.sourceIdentity &&
    receipt.approval.original.identity === plan.original.identity &&
    receipt.files.every((file) => plan.files.some((current) => current.path === file.path))
    ? 'applied'
    : null;
}

export function ProofBriefPanel({
  session,
  shown = true,
  copyChanged,
  frame = 'panel',
  readOnly = false,
  prRefresh,
  fileLink,
}: {
  fileLink?: (path: string) => ReactElement;
  session: WorkSession;
  shown?: boolean;
  copyChanged?: string | undefined;
  frame?: 'panel' | 'page';
  readOnly?: boolean;
  prRefresh?: GuideActions['prRefresh'];
}) {
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const t = useTranslations('ProofBrief');
  const tf = useTranslations('Files');
  const tk = useTranslations('Checks');
  const services = useServices();
  const navigation = useSettingsNavigation();
  const harnessShown = useHarnessActionsShown();
  const { binding, failed: folderFailed } = useBinding(session.projectId);
  const [tick, setTick] = useState(0);
  const [generatedGuide, setGeneratedGuide] = useState<{
    tick: number;
    copyChanged: string | undefined;
    guide: ReviewGuideView;
  } | null>(null);
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    if (shown) setTick((value) => value + 1);
    setSeen(shown);
  }
  const workspaces = services.workspaces;
  const workspace = useWorkspaceVersion();
  const version = `${locale}\n${copyChanged ?? ''}\n${workspace}\n${tick}`;
  const read = useReading(session.sessionId, version, async () => {
    if (!workspaces) throw new Error('No workspace service');
    return workspaces.proofBrief(session.sessionId, locale);
  });
  const brief = read.value;
  const current = read.state === 'ready' ? read.value : null;
  const basis = JSON.stringify([
    session.sessionId,
    current?.baseTree,
    current?.headTree,
    current?.reviewComparison?.copyGeneration,
  ]);
  const details = useReading(basis, version, () =>
    current ? loadBriefDetails(services, session, current) : Promise.resolve(null),
  );
  const loaded = details.value;
  const eligible = Boolean(
    current &&
      loaded &&
      !readOnly &&
      !session.archivedAt &&
      !loaded.active &&
      !current.reviewComparison &&
      current.headTree !== current.baseTree,
  );
  const application = useReading(basis, `${version}:${eligible}`, () =>
    eligible && workspaces && current
      ? currentApplication(workspaces, current)
      : Promise.resolve(null),
  );
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const anchor = useBriefAnchor(session.sessionId);
  const again = () => setTick((value) => value + 1);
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
  const receipt =
    read.state === 'loading' &&
    generatedGuide?.tick === tick &&
    generatedGuide.copyChanged === copyChanged
      ? generatedGuide.guide
      : null;
  const context = brief.guideContext;
  const since = context?.sinceRead;
  const copyGeneration = context?.copyGeneration ?? brief.reviewComparison?.copyGeneration;
  let displayedBrief = brief;
  if (
    receipt &&
    receipt.comparison.sessionId === session.sessionId &&
    (!receipt.locale || receipt.locale === locale) &&
    receipt.comparison.headTree === brief.headTree &&
    (copyGeneration === undefined || receipt.comparison.copyGeneration === copyGeneration)
  ) {
    if (receipt.scope === 'since_read') {
      if (context && since && receipt.comparison.baseTree === since.baseTree) {
        displayedBrief = {
          ...brief,
          guideContext: { ...context, sinceRead: { ...since, reviewGuide: receipt } },
        };
      }
    } else if (receipt.comparison.baseTree === brief.baseTree) {
      displayedBrief = { ...brief, reviewGuide: receipt };
    }
  }
  const desk = frame === 'panel';
  const unchanged = brief.baseTree === brief.headTree;
  const guideActions: GuideActions | undefined =
    desk && !readOnly && !session.archivedAt && workspaces && services.mode === 'server'
      ? {
          reload: again,
          prRefresh,
          ready: read.state === 'ready',
          generate: async (scope) => {
            const baseTree = scope === 'since_read' ? since?.baseTree : brief.baseTree;
            if (!baseTree) return;
            try {
              const guide = await workspaces.generateReviewGuide(session.sessionId, {
                scope,
                locale,
                ...(copyGeneration
                  ? { expected: { baseTree, headTree: brief.headTree, copyGeneration } }
                  : {}),
              });
              setGeneratedGuide({ tick: tick + 1, copyChanged, guide });
            } finally {
              again();
            }
          },
          markRead:
            context &&
            context.totalFiles !== null &&
            !brief.reviewComparison &&
            !session.reviewPrOrigin &&
            loaded &&
            !loaded.active &&
            brief.overallProvenance.kind !== 'stale' &&
            context.readTree !== brief.headTree &&
            (!unchanged || since)
              ? async () => {
                  await workspaces.markReviewed(session.sessionId, {
                    baseTree: brief.baseTree,
                    headTree: brief.headTree,
                    copyGeneration: context.copyGeneration,
                    readTree: context.readTree,
                  });
                  readWorkspaceAgain();
                }
              : undefined,
        }
      : undefined;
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
          brief={displayedBrief}
          staleSaidBelow={!readOnly && !unchanged}
          {...(loaded ? { reports: loaded.reports, scenarios: loaded.scenarios } : {})}
          files={loaded?.files}
          workingHead={loaded?.workingHead}
          application={application.state === 'ready' ? application.value : null}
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
          anchor={shown && desk && current ? anchor : null}
          imageUrl={(captureId) =>
            workspaces?.proofCaptureImageUrl(session.sessionId, captureId) ?? ''
          }
          onCapture={
            desk
              ? async (scenarioId, profileId) => {
                  const result = profileId
                    ? await workspaces?.captureProofBrief(
                        session.sessionId,
                        scenarioId,
                        undefined,
                        {
                          profileId,
                          baseTree: displayedBrief.baseTree,
                          headTree: displayedBrief.headTree,
                        },
                      )
                    : await workspaces?.captureProofBrief(session.sessionId, scenarioId);
                  again();
                  return result;
                }
              : undefined
          }
          onForget={
            desk && workspaces
              ? async (scenarioId, profileId) => {
                  await workspaces.forgetProofSignIn(session.sessionId, scenarioId, profileId);
                  again();
                }
              : undefined
          }
          guideActions={guideActions}
          criterionActions={
            harnessShown && !readOnly
              ? (row) => <CriterionHarnessActions sessionId={session.sessionId} row={row} />
              : undefined
          }
          setupAction={
            desk && services.mode === 'server' ? (
              <Button
                variant="ghost"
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
              active={loaded?.active ?? true}
              runId={loaded?.latest}
              runNumber={(runId) => (loaded?.order.indexOf(runId) ?? -1) + 1 || undefined}
              primary={brief.overallProvenance.kind !== 'stale'}
              judged={!unchanged}
              barSlot={barSlot}
            />
          </div>
        )}
      </div>
      {unchanged && !readOnly ? null : (
        <DecisionBar
          provenance={brief.overallProvenance}
          remoteMoved={prComparisonDrift(brief) === 'prRemote'}
          state={readOnly ? 'readOnly' : 'open'}
          padded={desk}
          slot={setBarSlot}
        />
      )}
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
          <p className="m-0 text-caption text-muted-foreground">{t('readOnly')}</p>
        )}
      </div>
    </div>
  );
}
