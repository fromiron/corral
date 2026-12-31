import type { BriefReportView, BriefScenarioView, FileChangeView } from '@corral/client';
import {
  type ProofBriefView,
  type ReviewGuideView,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
  type VisualCapturePair,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { Button } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import { capturePending } from '../../../workbench/backgroundChecks.ts';
import { briefAnchor, useBriefAnchor } from '../../../workbench/briefAnchor.ts';
import {
  needsPreviewService,
  type PreparedReader,
  useBriefReading,
} from '../../../workbench/briefReading.ts';
import { useSettingsNavigation } from '../../../workbench/navigation.ts';
import { useReading } from '../../../workbench/reading.ts';
import { shownCriteria } from '../../../workbench/runResult.ts';
import { useReviewSettlement } from '../../../workbench/runResultData.ts';
import { briefVisualBlock, currentVisualPair } from '../../../workbench/visualPairs.ts';
import { readSessionReviewAgain, readWorkspaceAgain } from '../../../workbench/workspaceEvents.ts';
import { CaptureSetup } from './CaptureSetup.tsx';
import type { GuideActions } from './ReviewGuideSection.tsx';

export function recordedCriteria(saved: RunResultBundle['criteria']) {
  return {
    latestVerdict: saved.latestVerdict,
    criteriaSource: saved.source,
    criteriaMatrix: {
      kind: 'criteria_matrix' as const,
      rows: saved.rows,
      unlinkedChecks: [],
      latestVerdict: saved.latestVerdict,
      provenance: saved.provenance ?? { kind: 'unavailable' as const, reason: 'not_run' as const },
    },
  };
}

export function useBriefSelection(
  sessionId: string,
  brief: ProofBriefView | null,
  active: boolean,
  scope: 'answer' | 'current' = 'answer',
) {
  const t = useTranslations('ReviewEvidence');
  const { workspaces } = useServices();
  const held = useBriefAnchor(sessionId);
  const current =
    held?.criterion !== undefined &&
    brief?.criteriaRef?.runId === held.runId &&
    brief.criteriaRef.versionId === held.versionId;
  const anchor =
    active && (scope === 'answer' || current || held?.criterion === undefined) ? held : null;
  const requested = anchor?.criterion !== undefined ? anchor : null;
  const past = requested?.versionId && !current ? requested : null;
  const read = useReading(JSON.stringify([sessionId, past?.at]), '', async () => {
    if (!past) return null;
    const run = await workspaces?.runResultBundle?.(sessionId, past.runId, { scope: 'run' });
    if (
      !run ||
      run.sessionId !== sessionId ||
      run.runId !== past.runId ||
      run.criteria.versionId !== past.versionId
    )
      return null;
    return run.criteria;
  });
  const saved = past && read.state === 'ready' ? read.value : null;
  const matrix = saved ?? (current ? brief?.criteriaMatrix : null);
  const matched =
    requested &&
    matrix &&
    shownCriteria(matrix.rows).some((row) => row.index === requested.criterion);
  const earlier =
    saved && matched && brief && past && saved.versionId
      ? {
          ...brief,
          criteriaRef: { runId: past.runId, versionId: saved.versionId },
          ...recordedCriteria(saved),
        }
      : null;
  return {
    brief: earlier ?? brief,
    anchor: requested && !matched ? null : anchor,
    opened: past && read.state === 'loading' ? undefined : requested?.at,
    historical: earlier
      ? requested?.number
        ? t('criteriaAtRun', { number: requested.number })
        : t('criteriaAtThisRun')
      : undefined,
    unavailable: Boolean(requested && !matched && !(past && read.state === 'loading')),
  };
}

interface Loaded {
  reports: ReadonlyMap<string, BriefReportView>;
  scenarios: BriefScenarioView[];
  files: FileChangeView[] | null;
  workingHead: string | null;
  active: boolean;
  order: string[];
  latest: string | undefined;
}

export function noVisual(brief: ProofBriefView) {
  const visualCompare = briefVisualBlock(brief);
  return (
    !visualCompare.pairs.length &&
    (brief.visualCompare.pairs.length > 0 ||
      (visualCompare.provenance.kind === 'unavailable' &&
        visualCompare.provenance.reason === 'scenario_not_configured'))
  );
}

async function loadBriefDetails(
  services: StudioServices,
  session: WorkSession,
  brief: ProofBriefView,
  inline: boolean,
): Promise<Loaded> {
  const { workspaces, harnesses, transport } = services;
  const { sessionId, projectId } = session;
  if (!workspaces) throw new Error('No workspace service');
  const { rows, provenance } = brief.checksCompare;
  const hasReports =
    rows.length > 0 ||
    ((provenance.kind === 'observed' || provenance.kind === 'stale') &&
      provenance.sourceKind === 'verification_report');
  const [changes, reports, tools, runs, git] = await Promise.all([
    inline
      ? null
      : (async () => workspaces.changes(sessionId, { kind: 'session' }))().catch(() => null),
    hasReports ? workspaces.verifications(sessionId).catch(() => []) : [],
    harnesses && !noVisual(brief) ? harnesses.projectTools(projectId).catch(() => null) : null,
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

export function PreviewSettings({
  projectId,
  explain = false,
}: {
  projectId: string;
  explain?: boolean;
}) {
  const t = useTranslations('BriefCapture');
  const tk = useTranslations('Checks');
  const navigation = useSettingsNavigation();
  const link = (
    <Button
      variant="ghost"
      size="compact"
      className="text-foreground"
      render={<Link {...navigation.link('project', projectId, 'row:preview-services')} />}
    >
      {tk('openProjectTools')}
    </Button>
  );
  return explain ? (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground wrap-anywhere">
      <span>{t('needsPreview')}</span>
      {link}
    </div>
  ) : (
    link
  );
}

export function useProofBrief({
  session,
  shown = true,
  copyChanged,
  readOnly = false,
  enabled = true,
  inline = false,
  prepared,
  prRefresh,
}: {
  session: WorkSession;
  shown?: boolean;
  copyChanged?: string | undefined;
  readOnly?: boolean;
  enabled?: boolean;
  inline?: boolean;
  prepared?: PreparedReader | undefined;
  prRefresh?: GuideActions['prRefresh'];
}) {
  const services = useServices();
  const [attempt, setAttempt] = useState(0);
  const [captureOrigin, setCaptureOrigin] = useState<{ key: string; inSettings: boolean }>();
  const [generatedGuide, setGeneratedGuide] = useState<{
    workspaces: StudioServices['workspaces'];
    tick: number;
    copyChanged: string | undefined;
    guide: ReviewGuideView;
    focus: GuideActions['focusGenerated'];
  } | null>(null);
  const [seen, setSeen] = useState(shown);
  if (seen !== shown) {
    if (shown) setAttempt((value) => value + 1);
    if (!shown) setCaptureOrigin(undefined);
    setSeen(shown);
  }
  const workspaces = services.workspaces;
  const { read, version, locale, review } = useBriefReading(
    session.sessionId,
    copyChanged,
    enabled,
    attempt,
    { withDetails: true, prepared },
  );
  const tick = attempt + review;
  const brief = read.value ?? null;
  const run = brief?.details?.presentation?.run;
  const capturing = shown && capturePending(brief?.autoCapture);
  const reviewRun = brief?.criteriaRef?.runId ?? session.readState?.latestRunId ?? run?.runId;
  useReviewSettlement(
    session.sessionId,
    readOnly && shown && brief && (!run || TERMINAL_RUN_STATUSES.has(run.status))
      ? reviewRun
      : undefined,
  );
  useReviewSettlement(
    session.sessionId,
    capturing ? (brief?.autoCapture?.runId ?? reviewRun) : undefined,
    capturing,
  );
  const current = read.state === 'ready' ? read.value : null;
  const basis = JSON.stringify([
    session.sessionId,
    current?.baseTree,
    current?.headTree,
    current?.reviewComparison?.copyGeneration,
  ]);
  const details = useReading(basis, `${version}:${inline}:${readOnly}`, async () => {
    if (readOnly || !current) return null;
    if (!current.details) return loadBriefDetails(services, session, current, inline);
    if (inline) return null;
    const runs = await services.transport.listRuns().catch(() => null);
    const mine = (runs ?? [])
      .filter((run) => run.sessionId === session.sessionId)
      .toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
    return {
      active: !runs || mine.some((run) => !TERMINAL_RUN_STATUSES.has(run.status)),
      latest: mine.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId,
      order: mine.map((run) => run.runId),
    };
  });
  const loaded: Loaded | null | undefined =
    brief && (readOnly || brief.details)
      ? {
          files: brief.details?.files ?? null,
          workingHead: brief.details?.workingHead ?? null,
          scenarios: brief.details?.scenarios ?? [],
          reports: new Map(brief.details?.reports.map((report) => [report.verificationId, report])),
          active: brief.details?.presentation?.provisional || (details.value?.active ?? !inline),
          latest: details.value?.latest,
          order: details.value?.order ?? [],
        }
      : details.value && 'reports' in details.value
        ? details.value
        : null;
  const eligible = Boolean(
    current &&
      loaded &&
      !readOnly &&
      !inline &&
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
  const again = () => setAttempt((value) => value + 1);
  const receipt =
    read.state === 'loading' &&
    generatedGuide?.tick === tick &&
    generatedGuide.workspaces === workspaces &&
    generatedGuide.copyChanged === copyChanged
      ? generatedGuide.guide
      : null;
  const context = brief?.guideContext;
  const since = context?.sinceRead;
  const copyGeneration = context?.copyGeneration ?? brief?.reviewComparison?.copyGeneration;
  let displayedBrief = brief;
  if (
    brief &&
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
  const guideActions: GuideActions | undefined =
    brief &&
    read.state !== 'failed' &&
    !readOnly &&
    !session.archivedAt &&
    workspaces &&
    services.mode === 'server'
      ? {
          reload: again,
          prRefresh,
          ready: read.state === 'ready',
          focusGenerated:
            generatedGuide && generatedGuide.guide.guideId === displayedBrief?.reviewGuide?.guideId
              ? generatedGuide.focus
              : undefined,
          generate: async (scope, origin) => {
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
              const focus =
                origin && document.activeElement === origin && scope === 'session'
                  ? briefAnchor(tick + 1, 'guide').reveal
                  : undefined;
              setGeneratedGuide({ workspaces, tick: tick + 1, copyChanged, guide, focus });
            } catch (error) {
              again();
              throw error;
            }
            if (scope === 'session') readSessionReviewAgain(workspaces, session.sessionId);
            else again();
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
            (brief.baseTree !== brief.headTree || since)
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
  const canConfigure = !readOnly && !session.archivedAt && services.mode === 'server';
  const actionable = current && canConfigure;
  const captureProjectId =
    actionable && !current.reviewComparison && !session.reviewPrOrigin
      ? session.projectId
      : undefined;
  const auto = current?.autoCapture;
  const captureKey = JSON.stringify([
    services.workspaceId,
    session.sessionId,
    brief?.baseTree,
    brief?.headTree,
  ]);
  const keepCaptureMounted = captureOrigin?.key === captureKey;
  const hasCaptures = !!brief && briefVisualBlock(brief).pairs.length > 0;
  const captureInSettings = keepCaptureMounted
    ? captureOrigin.inSettings
    : !!brief?.details?.presentation &&
      (!brief.details.captureCandidateAvailable || !!loaded?.scenarios.length || hasCaptures);
  const settings = actionable ? <PreviewSettings projectId={session.projectId} /> : undefined;
  const needsPreview = canConfigure && read.state !== 'failed' && needsPreviewService(brief);
  return {
    read,
    again,
    tick,
    current,
    brief: displayedBrief,
    loaded,
    application: application.state === 'ready' ? application.value : null,
    guideActions,
    imageUrl: (captureId: string) =>
      workspaces?.proofCaptureImageUrl(session.sessionId, captureId) ?? '',
    autoRetry:
      current &&
      captureProjectId &&
      workspaces?.retryProofAutoCapture &&
      auto?.status === 'completed' &&
      !auto.offer &&
      auto.canRetry &&
      auto.candidateId &&
      auto.runId
        ? {
            matches: (pair: VisualCapturePair) =>
              pair.screen
                ? !pair.reusedFrom &&
                  !!auto.routeSource &&
                  pair.routeSource === auto.routeSource &&
                  currentVisualPair(pair, current.baseTree, current.headTree)
                : pair.scenarioId === `auto_${auto.candidateId}`,
            retry: async () => {
              try {
                await workspaces.retryProofAutoCapture?.(session.sessionId, {
                  operationId: `capture_${crypto.randomUUID()}`,
                  runId: auto.runId,
                });
              } finally {
                readSessionReviewAgain(workspaces, session.sessionId, 'brief');
              }
            },
          }
        : undefined,
    onCapture:
      actionable && brief
        ? async (scenarioId: string, profileId?: string) => {
            if (profileId && (brief.reviewComparison || session.reviewPrOrigin)) return;
            const result = profileId
              ? await workspaces?.captureProofBrief(session.sessionId, scenarioId, undefined, {
                  profileId,
                  baseTree: brief.baseTree,
                  headTree: brief.headTree,
                })
              : await workspaces?.captureProofBrief(session.sessionId, scenarioId);
            again();
            return result;
          }
        : undefined,
    onForget:
      actionable && workspaces && !brief?.reviewComparison && !session.reviewPrOrigin
        ? async (scenarioId: string, profileId: string) => {
            await workspaces.forgetProofSignIn(session.sessionId, scenarioId, profileId);
            again();
          }
        : undefined,
    setupAction: needsPreview ? (
      <PreviewSettings projectId={session.projectId} explain />
    ) : (
      settings
    ),
    needsPreview,
    captureInSettings,
    captureProjectId,
    keepCapture: keepCaptureMounted,
    captureSetup:
      canConfigure && brief && brief.baseTree !== brief.headTree ? (
        <CaptureSetup
          sessionId={session.sessionId}
          hasCaptures={hasCaptures}
          onDiscover={() => setCaptureOrigin({ key: captureKey, inSettings: captureInSettings })}
          baseTree={brief.baseTree}
          headTree={brief.headTree}
          reload={again}
          enabled={Boolean(actionable)}
          settingsAction={settings}
        />
      ) : null,
  };
}

export type ProofBriefReading = ReturnType<typeof useProofBrief>;
