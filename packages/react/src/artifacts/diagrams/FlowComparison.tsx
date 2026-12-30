import type { DiagramDiffBlock } from '@corral/contracts';
import { useCallback, useMemo, useState } from 'react';
import { Button } from '../../components/ui/button.tsx';
import {
  ArrowRight,
  Boxes,
  ChevronDown,
  ChevronRight,
  FileCode,
  Route as FlowIcon,
  ListFilter,
  Minus,
  Plus,
  Repeat2,
} from '../../icons.ts';
import { fontWeights } from '../../lib/font-weight.ts';
import { cn } from '../../lib/utils.ts';
import type { FlowLabels, NodeChange } from '../charts/labels.ts';
import {
  type ComparisonGraph,
  type ComparisonRows,
  comparisonGraph,
  comparisonRows,
  type FlowView,
  present,
  type Route,
  type SourceAnchor,
  type Stage,
} from './flow.ts';

const sides = ['base', 'head'] as const;
const weight = { fontVariationSettings: fontWeights.semibold };
const tone: Record<NodeChange, string> = {
  added: 'text-success',
  removed: 'text-destructive',
  changed: 'text-info',
  unchanged: 'text-muted-foreground',
};
const mark = { added: '+', removed: '−', changed: '~', unchanged: '' };
const stageColor: Record<NodeChange, string> = {
  added: 'border-success/80 bg-success/5',
  removed: 'border-destructive/80 border-dashed bg-destructive/5',
  changed: 'border-info/80 bg-info/5',
  unchanged: 'border-muted-foreground/80 bg-card',
};

type OpenSource = (anchor: SourceAnchor) => void;
type CanCompareSources = (before: SourceAnchor, after: SourceAnchor) => boolean;

function versionName(view: FlowView, labels: FlowLabels) {
  if (view === 'both') return `${labels.before} → ${labels.after}`;
  return view === 'base' ? labels.before : labels.after;
}

function Change({
  change,
  labels,
  compact = false,
}: {
  change: NodeChange;
  labels: FlowLabels;
  compact?: boolean;
}) {
  return (
    <span className={cn('inline-flex max-w-full items-center gap-0.5 text-caption', tone[change])}>
      <span aria-hidden style={weight}>
        {mark[change]}
      </span>
      <span className={compact || change === 'unchanged' ? 'sr-only' : undefined}>
        {labels[change]}
      </span>
    </span>
  );
}

function Line({ route, laneGap }: { route: Route; laneGap: number }) {
  const { start, end, lane, change, startY, endY } = route;
  if (start === end) return null;
  const forward = start < end;
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute right-0 rounded-l-lg border-y-2 border-l-2 border-current',
        tone[change],
        change === 'removed' && 'border-dashed',
        change === 'changed' && 'forced-colors:border-dotted',
        change === 'added' &&
          'forced-colors:border-double forced-colors:border-y-[3px] forced-colors:border-l-[3px]',
      )}
      style={{
        gridRow: `${Math.min(start, end) + 1} / ${Math.max(start, end) + 1}`,
        gridColumn: '1 / 2',
        width: 12 + lane * laneGap,
        top: (forward ? startY : endY) - 1,
        bottom: `calc(-0.5rem - ${(forward ? endY : startY) + 1}px)`,
      }}
    >
      <span
        className={cn(
          'absolute right-px size-[8px] rotate-45 border-t-2 border-r-2 border-current',
          forward ? '-bottom-[5px]' : '-top-[5px]',
        )}
      />
    </span>
  );
}

function stageLabel(stage: Stage, side: FlowView, labels: FlowLabels) {
  if (side === 'base' && stage.change === 'changed') return stage.beforeLabel ?? labels.unspecified;
  return stage.label || stage.nodeId;
}

function routeVersion(change: NodeChange, side: FlowView) {
  return change === 'added' ? 'head' : change === 'removed' ? 'base' : side;
}

function routeDescription(
  { origin, destination, change }: Route,
  side: FlowView,
  labels: FlowLabels,
) {
  const path = (version: FlowView) =>
    `${stageLabel(origin, version, labels)} → ${stageLabel(destination, version, labels)}`;
  const version = routeVersion(change, side);
  if (version !== 'both') return path(version);
  const before = path('base');
  const after = path('head');
  return before === after ? after : `${labels.before} · ${before}, ${labels.after} · ${after}`;
}

function ComparedText({
  before,
  after,
  labels,
}: {
  before: string | undefined;
  after: string;
  labels: FlowLabels;
}) {
  if (before === after) return <span>{after}</span>;
  return (
    <>
      <span className="sr-only">{labels.before} · </span>
      {before ? (
        <del className="text-muted-foreground">{before}</del>
      ) : (
        <span className="text-muted-foreground">{labels.unspecified}</span>
      )}{' '}
      <span className="sr-only">{labels.after} · </span>
      <ins className="no-underline">{after}</ins>
    </>
  );
}

function stageText(stage: Stage, side: FlowView, labels: FlowLabels) {
  const label = stageLabel(stage, side, labels);
  return side === 'both' && stage.change === 'changed' ? (
    <ComparedText before={stage.beforeLabel} after={label} labels={labels} />
  ) : (
    label
  );
}

function linearStep(route: Route, routes: Route[], side: FlowView, stages: Stage[]) {
  const { change, origin, destination, label, beforeLabel } = route;
  if (label || beforeLabel || change === 'changed' || destination.number <= origin.number)
    return false;
  const version = routeVersion(change, side);
  if (routes.some((other) => other !== route && present(other.change, version))) return false;
  const skipped = stages.slice(origin.number, destination.number - 1);
  return skipped.every((stage) => !present(stage.change, version));
}

function Destinations({
  routes,
  side,
  stages,
  labels,
}: {
  routes: Route[];
  side: FlowView;
  stages: Stage[];
  labels: FlowLabels;
}) {
  if (!routes.length) return null;
  const grouped = Map.groupBy(routes, (route) =>
    linearStep(route, routes, side, stages) ? 'spoken' : 'visible',
  );
  const spoken = grouped.get('spoken')?.map((route) => (
    <span key={route.key} className="sr-only">
      {`${labels[route.change]} · ${routeDescription(route, side, labels)}`}
    </span>
  ));
  const visible = grouped.get('visible');
  if (!visible) return spoken;
  const list = (
    <ul className="m-0 flex min-w-0 list-none flex-wrap gap-x-3 gap-y-1 px-2 pb-2 text-caption">
      {visible.map((route) => {
        const { change, label, beforeLabel, destination, key, start, end } = route;
        const base = beforeLabel ?? (change === 'changed' && label ? labels.unspecified : label);
        const condition =
          side === 'both' && change === 'changed' && base ? (
            label ? (
              <ComparedText before={beforeLabel} after={label} labels={labels} />
            ) : (
              `${labels.before} · ${base}`
            )
          ) : side === 'base' || change === 'removed' ? (
            base
          ) : (
            label
          );
        const description = routeDescription(route, side, labels);
        const Icon = start === end ? Repeat2 : ArrowRight;
        return (
          <li key={key} className={cn('flex min-w-0 flex-wrap items-center gap-1', tone[change])}>
            <Change change={change} labels={labels} compact={!!condition} />
            {condition ? <span className="min-w-0">{condition}</span> : null}
            <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
              <Icon aria-hidden className="size-3.5" />
              {destination.number}
              <span className="sr-only">{` · ${description}`}</span>
            </span>
            {condition ? null : (
              <span aria-hidden className="min-w-0">
                {stageText(destination, routeVersion(change, side), labels)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      {spoken}
      {list}
    </>
  );
}

function StageLinks({
  sources,
  labels,
  open,
  canCompareSources,
  inline,
}: {
  sources: SourceAnchor[];
  labels: FlowLabels;
  open: OpenSource;
  canCompareSources: CanCompareSources | undefined;
  inline: boolean;
}) {
  const locations = Map.groupBy(sources, ({ path, line }) => `${path}:${line}`);
  return Array.from(locations, ([location, entries]) => {
    const before = entries.find((anchor) => anchor.side === 'base');
    const after = entries.find((anchor) => anchor.side === 'head');
    const source = after ?? before;
    if (!source) return null;
    const compare = inline && before && after && canCompareSources?.(before, after);
    if (inline && before && after && !compare) {
      return (
        <div key={location} className="flex min-w-0 flex-wrap items-center gap-1 px-1 py-1">
          <span className="min-w-0 font-mono text-caption">{location}</span>
          <div className="flex min-w-0 flex-wrap gap-1">
            {[before, after].map((anchor) => (
              <Button
                key={anchor.side}
                size="row-compact"
                variant="tertiary"
                className="min-h-8 justify-center px-1"
                aria-label={`${versionName(anchor.side, labels)} · ${location}`}
                onClick={() => open(anchor)}
              >
                {versionName(anchor.side, labels)}
              </Button>
            ))}
          </div>
        </div>
      );
    }
    const action = compare ? labels.compare : versionName(source.side, labels);
    return (
      <Button
        key={`${source.side}:${location}`}
        size="row-compact"
        variant="ghost"
        className="min-h-8 max-w-full flex-1 gap-1 px-1 text-foreground"
        aria-label={`${action} · ${location}`}
        onClick={() => open(source)}
      >
        {inline ? null : <FileCode aria-hidden className="size-3.5 shrink-0" />}
        <span className="min-w-0 text-caption [overflow-wrap:anywhere]">
          {inline ? <span className="text-muted-foreground">{action} · </span> : null}
          <span className="font-mono underline">{location}</span>
        </span>
      </Button>
    );
  });
}

function FlowSide({
  side,
  paired,
  layout,
  graph,
  toggle,
  labels,
  open,
  canCompareSources,
}: {
  side: FlowView;
  paired: boolean;
  layout: ComparisonRows;
  graph: ComparisonGraph;
  toggle: (key: string) => void;
  labels: FlowLabels;
  open: OpenSource | undefined;
  canCompareSources: CanCompareSources | undefined;
}) {
  const { rows, routes, laneCount } = layout;
  const shown = routes.filter((route) => present(route.change, side));
  const outgoing = Map.groupBy(shown, (route) => route.start);
  const stages = Array.from(graph.stages.values());
  const laneGap = Math.min(8, 32 / Math.max(1, laneCount - 1)) * (paired ? 1 : 0.5);
  const width = laneCount ? 16 + laneGap * (laneCount - 1) : 0;
  const empty = !rows.some((row) => 'group' in row || present(row.stage.change, side));
  return (
    // biome-ignore lint/a11y/useSemanticElements: each group names one side of the diagram.
    <div
      role="group"
      aria-label={versionName(side, labels)}
      className="relative grid min-w-0 grid-rows-subgrid"
      style={{
        gridColumn: paired && side === 'head' ? 2 : 1,
        gridRow: `1 / span ${rows.length}`,
        gridTemplateColumns: `${width}px minmax(0, 1fr)`,
      }}
    >
      {shown.map((route) => (
        <Line key={route.key} route={route} laneGap={laneGap} />
      ))}
      {empty ? (
        <p className="col-span-2 m-0 p-2 text-caption text-muted-foreground">{labels.emptySide}</p>
      ) : (
        rows.map((row, index) => {
          const style = { gridRow: index + 1, gridColumn: 2, minHeight: layout.heights[index] };
          if ('group' in row) {
            const Icon = row.expanded ? ChevronDown : ChevronRight;
            const first = row.group[0]?.number;
            const last = row.group.at(-1)?.number;
            return (
              <Button
                key={row.key}
                style={style}
                variant="ghost"
                size="row"
                className="min-h-10"
                aria-expanded={row.expanded}
                onClick={() => toggle(row.key)}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="min-w-0 text-caption">
                  <span className="font-mono tabular-nums">
                    {first === last ? first : `${first}–${last}`}
                  </span>
                  {' · '}
                  {labels.fold(row.group.length)}
                </span>
              </Button>
            );
          }
          const { stage } = row;
          if (!present(stage.change, side))
            return (
              <div
                key={row.key}
                style={style}
                className="flex items-center gap-2 text-caption text-muted-foreground"
              >
                <span className={paired ? 'sr-only' : undefined}>
                  {stage.number} · {side === 'base' ? labels.afterOnly : labels.beforeOnly}
                </span>
                <span className="h-px flex-1 border-t border-dashed border-border" />
              </div>
            );
          const inline = side === 'both';
          const sources = graph.sources
            .get(stage.nodeId)
            ?.filter((source) => inline || source.side === side);
          return (
            <div
              key={row.key}
              style={style}
              data-change={stage.change}
              className={cn(
                'flex min-w-0 flex-col rounded-lg border [overflow-wrap:anywhere]',
                stageColor[stage.change],
              )}
            >
              <div className="flex min-h-10 min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 px-1.5 py-2">
                <span className={cn('font-mono text-caption tabular-nums', tone[stage.change])}>
                  {stage.number}
                </span>
                <span className="min-w-0 flex-1 basis-[min(5rem,75%)] text-body" style={weight}>
                  {stageText(stage, side, labels)}
                </span>
                <Change change={stage.change} labels={labels} />
              </div>
              <Destinations
                routes={outgoing.get(index) ?? []}
                side={side}
                stages={stages}
                labels={labels}
              />
              {open && sources?.length ? (
                <div className="mt-auto flex flex-col border-t border-border-subtle">
                  <StageLinks
                    sources={sources}
                    open={open}
                    labels={labels}
                    canCompareSources={canCompareSources}
                    inline={inline}
                  />
                </div>
              ) : null}
            </div>
          );
        })
      )}
    </div>
  );
}

export function FlowComparison({
  block,
  labels,
  open,
  canCompareSources,
}: {
  block: DiagramDiffBlock;
  labels: FlowLabels;
  open: OpenSource | undefined;
  canCompareSources?: CanCompareSources | undefined;
}) {
  const graph = useMemo(() => comparisonGraph(block), [block]);
  const [focus, setFocus] = useState(
    () => graph.canFocus && graph.groups.some((group) => group.length >= 3),
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const versions = sides.filter((part) => block.nodes.some((node) => present(node.change, part)));
  const [selected, setSelected] = useState<FlowView>('both');
  const side = selected === 'both' && versions.length === 1 ? (versions[0] ?? 'both') : selected;
  const [zoom, setZoom] = useState(100);
  const [width, setWidth] = useState<'small' | 'compact' | 'paired'>('compact');
  const narrow = width !== 'paired';
  const [scrollable, setScrollable] = useState(false);
  const viewport = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const measure = () => {
        const rem =
          Number.parseFloat(getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16;
        const available = element.clientWidth / rem;
        setWidth(
          !available || available >= 32 * Math.max(1, zoom / 100)
            ? 'paired'
            : available < 10
              ? 'small'
              : 'compact',
        );
        setScrollable(
          element.scrollHeight > element.clientHeight + 1 ||
            element.scrollWidth > element.clientWidth + 1,
        );
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      if (element.firstElementChild) observer.observe(element.firstElementChild);
      return () => observer.disconnect();
    },
    [zoom],
  );
  const showZoom = zoom !== 100 || scrollable || graph.stages.size > 3 || graph.links.size > 2;
  const layout = useMemo(() => comparisonRows(graph, focus, expanded), [graph, focus, expanded]);
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const Kind = block.view === 'architecture' ? Boxes : FlowIcon;
  const choices: readonly FlowView[] = versions.length === 2 ? ['base', 'both', 'head'] : sides;
  const views: readonly FlowView[] = narrow ? [side] : sides;
  return (
    <div className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      {block.explanation ? (
        <p className="m-0 whitespace-pre-wrap text-body">{block.explanation}</p>
      ) : null}
      {block.impact ? (
        <p className="m-0 text-body">
          <span style={weight}>{labels.impact}</span> <span>{block.impact}</span>
        </p>
      ) : null}
      {narrow || graph.canFocus || showZoom ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {narrow ? (
            <div
              className={cn(
                'flex max-w-full flex-auto gap-1 rounded-lg bg-muted p-0.5',
                width === 'small' && 'flex-col',
              )}
            >
              {choices.map((part) => (
                <Button
                  key={part}
                  size="row-compact"
                  variant={part === side ? 'primary' : 'ghost'}
                  className="flex-auto justify-center px-1 text-center forced-colors:text-[ButtonText]"
                  aria-pressed={part === side}
                  onClick={() => setSelected(part)}
                >
                  {part === 'both' ? labels.compare : versionName(part, labels)}
                </Button>
              ))}
            </div>
          ) : (
            <span className="mr-auto inline-flex items-center gap-1.5 text-caption text-muted-foreground">
              <Kind aria-hidden className="size-4" />
              {labels[block.view ?? 'flow']}
            </span>
          )}
          {graph.canFocus ? (
            <Button
              variant="ghost"
              size={narrow ? 'icon-compact' : 'row-compact'}
              aria-label={labels.focus}
              title={labels.focus}
              aria-pressed={focus}
              className="aria-pressed:forced-colors:border"
              onClick={() => {
                setFocus(!focus);
                setExpanded(new Set());
              }}
            >
              <ListFilter aria-hidden className="size-3.5" />
              {narrow ? null : labels.focus}
            </Button>
          ) : null}
          {showZoom ? (
            <div className="flex max-w-full items-center">
              <Button
                size="icon-compact"
                variant="ghost"
                className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                aria-label={labels.zoomOut}
                title={labels.zoomOut}
                aria-disabled={zoom === 80}
                onClick={() => setZoom(Math.max(80, zoom - 20))}
              >
                <Minus aria-hidden />
              </Button>
              <Button
                size="compact"
                variant="ghost"
                className="w-12 px-1 tabular-nums"
                aria-label={`${zoom}% · ${labels.resetZoom}`}
                title={labels.resetZoom}
                onClick={() => setZoom(100)}
              >
                <span aria-live="polite">{zoom}%</span>
              </Button>
              <Button
                size="icon-compact"
                variant="ghost"
                className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                aria-label={labels.zoomIn}
                title={labels.zoomIn}
                aria-disabled={zoom === 200}
                onClick={() => setZoom(Math.min(200, zoom + 20))}
              >
                <Plus aria-hidden />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <section
        ref={viewport}
        aria-label={`${labels[block.view ?? 'flow']} · ${block.title}`}
        tabIndex={scrollable ? 0 : undefined}
        className={cn(
          'min-w-0 rounded-lg bg-background',
          (!narrow || layout.rows.length > 4) && 'max-h-[min(65dvh,36rem)] overflow-auto',
          !narrow && 'scroll-pt-10',
        )}
      >
        <div style={{ zoom: zoom / 100 }}>
          {!narrow ? (
            <div
              className="sticky top-0 z-10 grid grid-cols-2 gap-3 border-b border-border bg-background p-2 text-caption"
              style={weight}
            >
              {sides.map((part) => (
                <span key={part}>{versionName(part, labels)}</span>
              ))}
            </div>
          ) : null}
          <div
            className={cn('grid gap-x-3 gap-y-2', narrow ? 'grid-cols-1 py-1' : 'grid-cols-2 p-2')}
            style={{ gridTemplateRows: `repeat(${layout.rows.length}, auto)` }}
          >
            {views.map((part) => (
              <FlowSide
                key={part}
                side={part}
                graph={graph}
                layout={layout}
                paired={!narrow}
                labels={labels}
                toggle={toggle}
                open={open}
                canCompareSources={canCompareSources}
              />
            ))}
          </div>
        </div>
      </section>
      {open && graph.sources.size ? null : (
        <p className="m-0 text-caption text-muted-foreground">
          {graph.sources.size && block.provenance.kind === 'agent_summary'
            ? labels.checkInBrief
            : labels.unlinked}
        </p>
      )}
    </div>
  );
}
