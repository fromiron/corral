import type { DataChartBlock, DiagramDiffBlock, MetricCompareBlock } from '@corral/contracts';
import { DiagramDiff, type OpenFile } from '../diagrams/DiagramDiff.tsx';
import type { SourceAnchor } from '../diagrams/flow.ts';
import type { DiagramRenderer } from '../diagrams/render.ts';
import { DataChart } from './DataChart.tsx';
import { type VisualBlockLabels, visualBlockLabels } from './labels.ts';
import { MetricCompare } from './MetricCompare.tsx';
import { SHOWN_BLOCKS } from './series.ts';

export type VisualBlock = DataChartBlock | MetricCompareBlock | DiagramDiffBlock;

export interface VisualBlocksProps {
  blocks: readonly VisualBlock[];
  onOpenFile: OpenFile;
  onOpenSource?: ((anchor: SourceAnchor) => void) | undefined;
  labels?: Partial<VisualBlockLabels>;
  renderDiagram?: DiagramRenderer;
}

function Block({
  block,
  onOpenFile,
  onOpenSource,
  labels,
  renderDiagram,
}: Omit<VisualBlocksProps, 'blocks' | 'labels'> & {
  block: VisualBlock;
  labels: VisualBlockLabels;
}) {
  if (block.kind === 'data_chart') return <DataChart block={block} labels={labels} />;
  if (block.kind === 'metric_compare') return <MetricCompare block={block} labels={labels} />;
  return (
    <DiagramDiff
      block={block}
      labels={labels}
      onOpenFile={onOpenFile}
      onOpenSource={onOpenSource}
      {...(renderDiagram ? { renderDiagram } : {})}
    />
  );
}

export function VisualBlocks({ blocks, labels: partial, ...rest }: VisualBlocksProps) {
  const labels = visualBlockLabels(partial);
  const drawn = blocks.map((block, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: an answer's blocks never reorder.
    <Block key={`${block.kind}-${index}`} block={block} labels={labels} {...rest} />
  ));
  const folded = drawn.slice(SHOWN_BLOCKS);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {drawn.slice(0, SHOWN_BLOCKS)}
      {folded.length ? (
        <details>
          <summary className="text-caption text-muted-foreground">
            {labels.showMore(folded.length)}
          </summary>
          <div className="mt-3 flex min-w-0 flex-col gap-3">{folded}</div>
        </details>
      ) : null}
    </div>
  );
}
