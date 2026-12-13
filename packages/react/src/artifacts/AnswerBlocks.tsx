import { useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useProvenanceLabels } from '../components/Provenance.tsx';
import type { UnavailableReason, VisualBlockLabels } from './charts/labels.ts';
import { type VisualBlock, VisualBlocks } from './charts/VisualBlocks.tsx';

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
      diagramSummary: (title, changes) => {
        const parts = CHANGES.filter((change) => changes[change] > 0).map((change) =>
          t(`changes.${change}`, { count: changes[change] }),
        );
        return parts.length ? t('diagramSummary', { title, changes: parts.join(', ') }) : title;
      },
    }),
    [t, provenance],
  );
}

export function AnswerBlocks({
  blocks,
  openFile,
}: {
  blocks: readonly VisualBlock[];
  openFile?: ((path: string, line?: number) => Promise<void> | void) | undefined;
}) {
  const t = useTranslations('VisualBlocks');
  const labels = useVisualBlockLabels();
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      openFile
        ? blocks
        : blocks.map((block) =>
            block.kind === 'diagram_diff' ? { ...block, fileBindings: [] } : block,
          ),
    [blocks, openFile],
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <VisualBlocks
        blocks={shown}
        labels={labels}
        onOpenFile={(path, line) => {
          setFailed(null);
          void Promise.resolve()
            .then(() => openFile?.(path, line))
            .catch(() => setFailed(path));
        }}
      />
      {failed ? (
        <p role="alert" className="text-caption text-destructive">
          {t('openFailed', { path: failed })}
        </p>
      ) : null}
    </div>
  );
}
