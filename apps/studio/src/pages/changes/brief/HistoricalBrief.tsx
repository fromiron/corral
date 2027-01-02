import { hasVisualChanges } from '@corral/core';
import { Button } from '@corral/react/components';
import { useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import {
  AdditionalComparisons,
  BriefComparison,
  briefFocus,
} from '../../../workbench/BriefComparison.tsx';
import type { BriefFileLink } from '../../../workbench/BriefExcerpt.tsx';
import { capturePending } from '../../../workbench/backgroundChecks.ts';
import { useReading } from '../../../workbench/reading.ts';
import { useReviewSettlement } from '../../../workbench/runResultData.ts';
import type { ReviewOpening } from '../../../workbench/runReview.ts';
import { useSessionReviewVersion } from '../../../workbench/workspaceEvents.ts';
import { AutoCaptureNotice, SecondaryScreens, UncapturedScreens } from './AutoCapture.tsx';
import { BriefComposition, placedScreens } from './BriefComposition.tsx';
import { ReferenceImages } from './CaptureImages.tsx';
import { PreviewSettings } from './useProofBrief.tsx';
import { VisualCompare } from './VisualCompare.tsx';

type Recorded = Extract<ReviewOpening, { runId: string }>;

export function useHistoricalBrief(past: Recorded | null) {
  const { workspaces, workspaceId, mode } = useServices();
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const [attempt, retry] = useState(0);
  const briefVersion = useSessionReviewVersion(workspaces, past?.sessionId ?? null, 'brief');
  const read = useReading(
    JSON.stringify([mode, workspaceId, past?.sessionId, past?.runId, past?.from, past?.to, locale]),
    `${attempt}:${briefVersion}`,
    async () => {
      if (!past) return null;
      const { sessionId, runId, from, to } = past;
      const brief = await workspaces?.proofBrief?.(sessionId, locale, {
        readOnly: true,
        includeDetails: true,
        runId,
      });
      const recorded = brief?.details?.presentation?.run;
      return brief?.sessionId === sessionId &&
        brief.baseTree === from &&
        brief.headTree === to &&
        recorded?.runId === runId &&
        (recorded.matches || brief.details?.presentation?.ownerUnconfirmed)
        ? brief
        : null;
    },
  );
  const capturing = capturePending(read.value?.autoCapture);
  useReviewSettlement(past?.sessionId ?? '', capturing ? past?.runId : undefined, capturing);
  return { read, retry: () => retry(attempt + 1) };
}

export function HistoricalBrief({
  history: { read, retry },
  fileLink,
  previewProjectId,
}: {
  history: ReturnType<typeof useHistoricalBrief>;
  fileLink: BriefFileLink;
  previewProjectId?: string | undefined;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('BriefChange');
  const tb = useTranslations('ProofBrief');
  const capture = useTranslations('BriefCapture');
  const tf = useTranslations('Files');
  const brief = read.value;
  if (!brief)
    return (
      <div
        data-evidence="history"
        role="status"
        className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-caption text-muted-foreground"
      >
        {read.state === 'loading' ? tb('reading') : t('noRun')}
        {read.state !== 'loading' ? (
          <Button variant="tertiary" onClick={retry}>
            {tf('retry')}
          </Button>
        ) : null}
      </div>
    );
  const presentation = brief.details?.presentation;
  const { sessionId, autoCapture: auto } = brief;
  const runId = presentation?.run?.runId;
  const captureProjectId =
    read.state === 'ready' &&
    !brief.reviewComparison &&
    presentation?.run?.matches &&
    !presentation.provisional &&
    !presentation.ownerUnconfirmed &&
    auto &&
    auto.runId === runId &&
    (auto.offer
      ? auto.offer.runId === runId &&
        auto.offer.sessionId === sessionId &&
        workspaces?.decideProjectAutoCapture
      : auto.canRetry && workspaces?.retryProofAutoCapture)
      ? previewProjectId
      : undefined;
  const captureActive =
    capturePending(auto) ||
    (captureProjectId && (auto?.offer || auto?.status === 'failed' || auto?.needsRoutePrompt));
  const focus = briefFocus(brief, presentation);
  const imageUrl = (id: string) => workspaces?.proofCaptureImageUrl(sessionId, id) ?? '';
  const placed = placedScreens(presentation);
  const visual = focus.screens.block.pairs.length ? (
    <VisualCompare
      preferred={focus.screens.preferred}
      expandable
      block={focus.screens.block}
      scenarios={brief.details?.scenarios ?? []}
      imageUrl={imageUrl}
    />
  ) : null;
  return (
    <div data-evidence="history" className="flex min-w-0 flex-col gap-3 px-3 py-2">
      <BriefComparison
        key={runId}
        brief={brief}
        presentation={presentation}
        focus={focus}
        visual={visual}
        composed={
          presentation ? (
            <BriefComposition
              sessionId={sessionId}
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
            explained={!!focus.primary || !!focus.heading}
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
        files={brief.details?.files}
        fileLink={fileLink}
      />
      {visual && !focus.showVisual ? (
        <SecondaryScreens
          screens={focus.screens}
          folded={focus.primary === 'composition' || focus.screens.secondary}
        >
          {visual}
        </SecondaryScreens>
      ) : null}
      <ReferenceImages images={focus.screens.references} />
      {previewProjectId &&
      !visual &&
      !focus.screens.singles.length &&
      !captureActive &&
      !auto?.omitted &&
      hasVisualChanges(brief.details?.files ?? presentation?.excerpts ?? []) ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground wrap-anywhere">
          <span>{capture('wholeOnly')}</span>
          <PreviewSettings projectId={previewProjectId} />
        </div>
      ) : null}
      <AdditionalComparisons
        blocks={focus.remaining}
        version={JSON.stringify([brief.sessionId, brief.baseTree, brief.headTree])}
        presentation={presentation}
        fileLink={fileLink}
      />
    </div>
  );
}
