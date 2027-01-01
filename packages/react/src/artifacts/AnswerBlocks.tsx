import { lazy, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useProvenanceLabels } from '../components/Provenance.tsx';
import type { UnavailableReason, VisualBlockLabels } from './charts/labels.ts';
import type { VisualBlock } from './charts/VisualBlocks.tsx';
import { DiagramDiff, type OpenFile } from './diagrams/DiagramDiff.tsx';
import { FlowComparison } from './diagrams/FlowComparison.tsx';
import type { SourceAnchor } from './diagrams/flow.ts';

const VisualBlocks = lazy(() =>
  import('./charts/VisualBlocks.tsx').then(({ VisualBlocks }) => ({ default: VisualBlocks })),
);

const REASONS: readonly UnavailableReason[] = [
  'scenario_not_configured',
  'browser_unavailable',
  'build_failed',
  'readiness_failed',
  'auth_failed',
  'auth_unavailable',
  'fixture_mismatch',
  'cleanup_unconfirmed',
  'source_drift',
  'not_run',
];
const CHANGES = ['added', 'changed', 'removed', 'unchanged'] as const;

export function useVisualBlockLabels(): VisualBlockLabels {
  const t = useTranslations('VisualBlocks');
  const flow = useTranslations('BriefFlow');
  const provenance = useProvenanceLabels();
  return useMemo(
    () => ({
      ...provenance,
      unavailable: t('unavailable'),
      unavailableReasons: Object.fromEntries(
        REASONS.map((reason) => [reason, t(`unavailableReasons.${reason}`)]),
      ) as Record<UnavailableReason, string>,
      viewAsTable: t('viewAsTable'),
      viewAsChart: t('viewAsChart'),
      noValues: t('noValues'),
      item: t('item'),
      moreSeries: (count) => t('moreSeries', { count }),
      chartSummary: (title, series, items) => t('chartSummary', { title, series, items }),
      metric: t('metric'),
      base: t('base'),
      head: t('head'),
      change: t('change'),
      notMeasured: t('notMeasured'),
      notCompared: t('notCompared'),
      noChange: t('noChange'),
      metricSummary: (title, metrics) => t('metricSummary', { title, metrics }),
      showMore: (count) => t('showMore', { count }),
      filesInDiagram: t('filesInDiagram'),
      openFile: (path) => t('openFile', { path }),
      diagramFailed: t('diagramFailed'),
      flow: {
        flow: flow('flow'),
        architecture: flow('architecture'),
        before: flow('before'),
        compare: flow('compare'),
        after: flow('after'),
        added: flow('added'),
        removed: flow('removed'),
        changed: flow('changed'),
        unchanged: flow('unchanged'),
        impact: flow('impact'),
        unspecified: flow('unspecified'),
        emptySide: flow('emptySide'),
        beforeOnly: flow('beforeOnly'),
        afterOnly: flow('afterOnly'),
        focus: flow('focus'),
        fold: (count) => flow('fold', { count }),
        zoomIn: flow('zoomIn'),
        zoomOut: flow('zoomOut'),
        resetZoom: flow('resetZoom'),
        unlinked: flow('unlinked'),
        checkInBrief: flow('checkInBrief'),
      },
      diagramSummary: (title, changes) => {
        const parts = CHANGES.filter((change) => changes[change] > 0).map((change) =>
          t(`changes.${change}`, { count: changes[change] }),
        );
        return parts.length ? t('diagramSummary', { title, changes: parts.join(', ') }) : title;
      },
    }),
    [t, flow, provenance],
  );
}

export function AnswerBlocks({
  blocks,
  openFile,
  openSource,
  canCompareSources,
  featured = false,
}: {
  blocks: readonly VisualBlock[];
  featured?: boolean;
  openFile?: ((path: string, line?: number) => Promise<void> | void) | undefined;
  openSource?: ((anchor: SourceAnchor) => Promise<void> | void) | undefined;
  canCompareSources?: ((before: SourceAnchor, after: SourceAnchor) => boolean) | undefined;
}) {
  const t = useTranslations('VisualBlocks');
  const labels = useVisualBlockLabels();
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      openFile || openSource
        ? blocks
        : blocks.map((block) =>
            block.kind === 'diagram_diff' ? { ...block, fileBindings: [] } : block,
          ),
    [blocks, openFile, openSource],
  );
  const only = shown.length === 1 ? shown[0] : null;
  const open =
    openSource &&
    ((anchor: SourceAnchor) => {
      setFailed(null);
      void Promise.resolve()
        .then(() => openSource(anchor))
        .catch(() => setFailed(anchor.path));
    });
  const onOpenFile: OpenFile = (path, line) => {
    setFailed(null);
    void Promise.resolve()
      .then(() => openFile?.(path, line))
      .catch(() => setFailed(path));
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {only?.kind === 'diagram_diff' ? (
        featured && only.view && only.provenance.kind === 'agent_summary' && labels.flow ? (
          <FlowComparison
            block={only}
            labels={labels.flow}
            open={open}
            canCompareSources={canCompareSources}
          />
        ) : (
          <DiagramDiff block={only} labels={labels} onOpenSource={open} onOpenFile={onOpenFile} />
        )
      ) : (
        <VisualBlocks blocks={shown} labels={labels} onOpenSource={open} onOpenFile={onOpenFile} />
      )}
      {failed ? (
        <p role="alert" className="text-caption text-destructive">
          {t('openFailed', { path: failed })}
        </p>
      ) : null}
    </div>
  );
}
