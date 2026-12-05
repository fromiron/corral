import type { VerificationResultView } from '@corral/client';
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
  Card,
  CardAction,
  CardDescription,
  CardGroup,
  CardHeader,
  CardMedia,
  CardTitle,
  CopyTextButton,
  cn,
  ExternalTurns,
  Skeleton,
} from '@corral/react/components';
import { ListChecks } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense, useContext, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import { useSettingsNavigation } from '../../../workbench/navigation.ts';
import { useBinding } from '../../FilesViews.tsx';
import { DecisionPanel } from '../DecisionPanel.tsx';
import { ChecksCompare } from './ChecksCompare.tsx';
import { CriteriaMatrix, type CriterionRow } from './CriteriaMatrix.tsx';
import { ProvenanceBadge, shortSha } from './ProvenanceBadge.tsx';
import { useReading } from './reading.ts';
import { VisualCompare } from './VisualCompare.tsx';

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
  setupAction,
  renderCriterionEnd,
}: {
  brief: ProofBriefView;
  reports?: ReadonlyMap<string, VerificationResultView>;
  meetings?: readonly MeetingHandoffReceipt[];
  scenarios?: readonly VisualScenarioConfig[];
  imageUrl: (captureId: string) => string;
  onCapture?: (scenarioId: string) => Promise<unknown>;
  setupAction?: ReactNode;
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
}) {
  const { openFile } = useContext(AnswerHostContext);
  const t = useTranslations('ProofBrief');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  return (
    <div
      data-testid="proof-brief"
      className="mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-6"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
          <span data-testid="brief-range" className="font-mono">
            {t('range', { base: shortSha(brief.baseTree), head: shortSha(brief.headTree) })}
          </span>
          <CopyTextButton text={`${brief.baseTree} ${brief.headTree}`} code />
        </span>
        <p data-testid="brief-verdict" className="m-0 text-body">
          {brief.latestVerdict
            ? tc('last', { verdict: tv(brief.latestVerdict) })
            : tc('notReviewed')}
        </p>
        <ProvenanceBadge provenance={brief.overallProvenance} className="ml-auto" />
      </header>
      <CriteriaMatrix
        block={brief.criteriaMatrix}
        sessionId={brief.sessionId}
        {...(meetings ? { meetings } : {})}
        {...(renderCriterionEnd ? { renderCriterionEnd } : {})}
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
      {brief.extraBlocks.length ? (
        <div data-testid="brief-extra" className="min-w-0">
          <Suspense fallback={null}>
            <AnswerBlocks blocks={brief.extraBlocks} openFile={openFile} />
          </Suspense>
        </div>
      ) : null}
      {brief.externalTurns?.length ? (
        <div data-testid="brief-external" className="flex min-w-0 flex-col gap-3">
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
  active: boolean;
}

async function loadBrief(services: StudioServices, session: WorkSession): Promise<Loaded> {
  const { workspaces, harnesses, meetingHandoffs, transport } = services;
  const { sessionId, projectId } = session;
  if (!workspaces) throw new Error('No workspace service');
  const [brief, reports, tools, runs] = await Promise.all([
    workspaces.proofBrief(sessionId),
    workspaces.verifications(sessionId).catch(() => []),
    harnesses ? harnesses.projectTools(projectId).catch(() => null) : null,
    transport.listRuns().catch(() => []),
  ]);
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
    active: runs.some(
      (run) => run.sessionId === sessionId && !TERMINAL_RUN_STATUSES.has(run.status),
    ),
  };
}

export function ProofBriefPanel({
  session,
  shown = true,
  copyChanged,
}: {
  session: WorkSession;
  shown?: boolean;
  copyChanged?: string | undefined;
}) {
  const t = useTranslations('ProofBrief');
  const tf = useTranslations('Files');
  const tk = useTranslations('Checks');
  const services = useServices();
  const navigation = useSettingsNavigation();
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
  return (
    <div className="@container/brief flex min-h-full min-w-0 flex-col">
      <div className="flex min-w-0 flex-1 flex-col gap-6 px-3 py-4">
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
          imageUrl={(captureId) =>
            workspaces?.proofCaptureImageUrl(session.sessionId, captureId) ?? ''
          }
          onCapture={async (scenarioId) => {
            await workspaces?.captureProofBrief(session.sessionId, scenarioId);
            again();
          }}
          setupAction={
            services.mode === 'server' ? (
              <Button
                variant="secondary"
                render={<Link {...navigation.link('workspace', session.projectId)} />}
              >
                {tk('openProjectTools')}
              </Button>
            ) : undefined
          }
        />
        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-col gap-3 empty:hidden">
          <DecisionPanel
            key={`decision:${session.sessionId}`}
            sessionId={session.sessionId}
            from={brief.baseTree}
            to={brief.headTree}
            changed={tick}
            linked={Boolean(binding)}
            folderFailed={folderFailed}
            active={loaded.active}
            judged={brief.baseTree !== brief.headTree}
            barSlot={barSlot}
          />
        </div>
      </div>
      <div
        data-testid="brief-decision"
        className={cn(
          'hidden shrink-0 border-t border-border bg-background px-3 py-2 has-[button]:block',
          'sticky bottom-0 @min-[40rem]/brief:static',
        )}
      >
        <div
          ref={setBarSlot}
          className="mx-auto flex w-full max-w-(--chat-content-max-width) min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        />
      </div>
    </div>
  );
}

export function ProofBriefHero({
  sessionId,
  settled,
  onOpen,
}: {
  sessionId: string;
  settled: string;
  onOpen: () => void;
}) {
  const t = useTranslations('ProofBrief.hero');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const { workspaces } = useServices();
  const read = useReading(sessionId, settled, () =>
    workspaces ? workspaces.proofBrief(sessionId) : Promise.reject(new Error('No workspace')),
  );
  const brief = 'value' in read ? read.value : undefined;
  if (read.state === 'failed' && !brief) return null;
  const failing = brief?.checksCompare.rows.filter((row) => row.change === 'newly_failing').length;
  const verdict = brief
    ? brief.latestVerdict
      ? tc('last', { verdict: tv(brief.latestVerdict) })
      : tc('notReviewed')
    : null;
  return (
    <CardGroup orientation="inline" data-testid="brief-hero" aria-busy={!brief}>
      <Card>
        <CardMedia icon={ListChecks} />
        <CardHeader className="pr-4">
          <CardTitle data-testid="brief-hero-line" className="truncate">
            {verdict ?? <Skeleton className="h-3 w-40 max-w-full" />}
          </CardTitle>
          {failing ? (
            <CardDescription data-testid="brief-hero-failing" className="text-destructive">
              {t('newlyFailing', { count: failing })}
            </CardDescription>
          ) : null}
          <CardAction>
            <Button variant="secondary" onClick={onOpen}>
              {t('open')}
            </Button>
          </CardAction>
        </CardHeader>
      </Card>
    </CardGroup>
  );
}
