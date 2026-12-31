import type { DiagramDiffBlock } from '@corral/contracts';
import { Suspense, use, useCallback, useDeferredValue, useId, useMemo, useState } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { FileCode, Link } from '../../icons.ts';
import { focusRing } from '../../lib/focus.ts';
import { cn } from '../../lib/utils.ts';
import { ChartFrame } from '../charts/ChartFrame.tsx';
import { defaultFlowLabels, type VisualBlockLabels, visualBlockLabels } from '../charts/labels.ts';
import { type DiagramPlan, diagramPlan, type FileTarget } from './definition.ts';
import { FlowComparison } from './FlowComparison.tsx';
import { hasComparison, type SourceAnchor } from './flow.ts';
import { currentDiagramConfig, type DiagramRenderer, renderWithMermaid } from './render.ts';
import { measureTargets, type PreparedSvg, prepareSvg, sameBoxes, type TargetBox } from './svg.ts';
import { useThemeKey } from './theme.ts';

export type OpenFile = (path: string, line?: number) => void;

export interface DiagramDiffProps {
  block: DiagramDiffBlock;
  onOpenFile: OpenFile;
  onOpenSource?: ((anchor: SourceAnchor) => void) | undefined;
  labels?: Partial<VisualBlockLabels>;
  renderDiagram?: DiagramRenderer;
}

type Drawing = { svg: string } | { failed: true };
interface Request {
  key: string;
  drawing: Promise<Drawing>;
}

let drawingNumber = 0;
const request = (render: DiagramRenderer, definition: string, id: string, key: string) => ({
  key,
  drawing: Promise.resolve()
    .then(() => render(definition, currentDiagramConfig(), `${id}-${++drawingNumber}`))
    .then(
      (svg): Drawing => ({ svg }),
      (): Drawing => ({ failed: true }),
    ),
});

function DiagramFailure({ definition, labels }: { definition: string; labels: VisualBlockLabels }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-foreground">{labels.diagramFailed}</p>
      <pre className="overflow-auto rounded-lg bg-muted p-2 font-mono text-caption">
        {definition}
      </pre>
    </div>
  );
}

function DrawnDiagram({
  prepared,
  targets,
  labels,
  onOpenFile,
}: {
  prepared: PreparedSvg;
  targets: readonly FileTarget[];
  labels: VisualBlockLabels;
  onOpenFile: OpenFile;
}) {
  const [boxes, setBoxes] = useState<TargetBox[] | null>(null);
  const attach = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host) return;
      host.replaceChildren(prepared.svg);
      const measure = () => {
        const next = measureTargets(prepared.svg, targets);
        setBoxes((previous) => (sameBoxes(previous, next) ? previous : next));
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(host);
      return () => observer.disconnect();
    },
    [prepared, targets],
  );
  return (
    <div
      className="relative mx-auto"
      style={
        prepared.width
          ? {
              width: `calc(${prepared.width}px * var(--diagram-scale, 1))`,
              maxWidth: 'var(--diagram-fit, 100%)',
            }
          : undefined
      }
    >
      <div ref={attach} className="[&>svg]:block [&>svg]:h-auto [&>svg]:w-full" />
      {boxes?.map((box) => (
        <button
          key={box.nodeId}
          type="button"
          aria-label={labels.openFile(box.path)}
          onClick={() => onOpenFile(box.path, box.line)}
          className={cn('absolute cursor-pointer rounded-lg hover:bg-hover', focusRing)}
          style={{
            left: `${box.left}%`,
            top: `${box.top}%`,
            width: `${box.width}%`,
            height: `${box.height}%`,
          }}
        >
          <Link aria-hidden className="absolute top-1 right-1 size-3 text-muted-foreground" />
        </button>
      ))}
    </div>
  );
}

function DiagramDrawing({
  drawing,
  plan,
  summary,
  labels,
  onOpenFile,
}: {
  drawing: Promise<Drawing>;
  plan: DiagramPlan;
  summary: string;
  labels: VisualBlockLabels;
  onOpenFile: OpenFile;
}) {
  const result = use(drawing);
  const prepared = useMemo(
    () => ('svg' in result ? prepareSvg(result.svg, summary) : null),
    [result, summary],
  );
  if (!prepared) return <DiagramFailure definition={plan.definition} labels={labels} />;
  return (
    <DrawnDiagram
      prepared={prepared}
      targets={plan.targets}
      labels={labels}
      onOpenFile={onOpenFile}
    />
  );
}

function DiagramFiles({
  files,
  labels,
  onOpenFile,
}: {
  files: DiagramPlan['files'];
  labels: VisualBlockLabels;
  onOpenFile: OpenFile;
}) {
  const headingId = useId();
  return (
    <div className="flex flex-col gap-1">
      <p id={headingId} className="text-caption text-muted-foreground">
        {labels.filesInDiagram}
      </p>
      <ul aria-labelledby={headingId} className="flex flex-wrap gap-1">
        {files.map((file) => (
          <li key={`${file.path}:${file.line ?? ''}`} className="min-w-0 max-w-full">
            <Button
              variant="ghost"
              size="row-compact"
              className="max-w-full [overflow-wrap:anywhere]"
              leadingIcon={FileCode}
              onClick={() => onOpenFile(file.path, file.line)}
            >
              <span className="font-mono">
                {file.line ? `${file.path}:${file.line}` : file.path}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DiagramBody({
  block,
  plan,
  labels,
  onOpenFile,
  renderDiagram,
}: {
  block: DiagramDiffBlock;
  plan: DiagramPlan;
  labels: VisualBlockLabels;
  onOpenFile: OpenFile;
  renderDiagram: DiagramRenderer;
}) {
  const themeKey = useThemeKey();
  const id = `diagram-${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  const key = `${themeKey}\n${plan.definition}`;
  const [current, setCurrent] = useState<Request>(() =>
    request(renderDiagram, plan.definition, id, key),
  );
  let shown = current;
  if (current.key !== key) {
    shown = request(renderDiagram, plan.definition, id, key);
    setCurrent(shown);
  }
  const drawing = useDeferredValue(shown.drawing);
  return (
    <>
      <div
        data-testid="diagram-viewport"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the diagram scrolls and must be reachable by keyboard
        tabIndex={0}
        className="overflow-auto rounded-lg bg-card p-2"
        style={{
          height: plan.height,
          minHeight: `calc(${plan.height}px * var(--diagram-scale, 1))`,
        }}
      >
        <Suspense fallback={null}>
          <DiagramDrawing
            drawing={drawing}
            plan={plan}
            summary={labels.diagramSummary(block.title, plan.changes)}
            labels={labels}
            onOpenFile={onOpenFile}
          />
        </Suspense>
      </div>
      {plan.files.length ? (
        <DiagramFiles files={plan.files} labels={labels} onOpenFile={onOpenFile} />
      ) : null}
    </>
  );
}

export function DiagramDiff({
  block,
  onOpenFile,
  onOpenSource,
  labels: partial,
  renderDiagram = renderWithMermaid,
}: DiagramDiffProps) {
  const labels = visualBlockLabels(partial);
  const flow = labels.flow ?? defaultFlowLabels;
  const source = block.provenance.kind === 'stale' ? undefined : onOpenSource;
  const pinned = Boolean(onOpenSource);
  const plan = useMemo(() => {
    if (hasComparison(block)) return null;
    const fileBindings =
      block.provenance.kind === 'stale'
        ? []
        : pinned
          ? block.fileBindings.filter((binding) => binding.line)
          : block.fileBindings;
    return diagramPlan({ ...block, fileBindings });
  }, [block, pinned]);
  const empty = block.nodes.length === 0;
  return (
    <ChartFrame
      title={block.title}
      wrapTitle
      provenance={block.provenance}
      labels={labels}
      empty={empty}
    >
      {empty || block.provenance.kind === 'unavailable' ? null : plan ? (
        <>
          <DiagramBody
            block={block}
            plan={plan}
            labels={labels}
            onOpenFile={
              source
                ? (path, line) => {
                    if (line) source({ path, line, side: 'head' });
                  }
                : onOpenFile
            }
            renderDiagram={renderDiagram}
          />
          {!plan.files.length ? (
            <p className="m-0 text-caption text-muted-foreground">{flow.unlinked}</p>
          ) : null}
        </>
      ) : (
        <FlowComparison block={block} labels={flow} open={source} />
      )}
    </ChartFrame>
  );
}
