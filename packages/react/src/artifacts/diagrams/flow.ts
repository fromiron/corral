import type { DiagramDiffBlock } from '@corral/contracts';
import type { NodeChange } from '../charts/labels.ts';

export type Side = 'base' | 'head';
export type FlowView = Side | 'both';
export type SourceAnchor = { path: string; line: number; side: Side };
export type Stage = DiagramDiffBlock['nodes'][number] & { number: number };
type Connection = DiagramDiffBlock['edges'][number] & { change: NodeChange; key: string };
type Row = { key: string; stage: Stage } | { key: string; group: Stage[]; expanded: boolean };
export type Route = Connection & {
  start: number;
  end: number;
  lane: number;
  startY: number;
  endY: number;
  origin: Stage;
  destination: Stage;
};

export function hasComparison(block: DiagramDiffBlock) {
  return Boolean(
    block.view ||
      block.explanation ||
      block.impact ||
      block.nodes.some((node) => node.beforeLabel) ||
      block.edges.some((edge) => edge.change || edge.label || edge.beforeLabel) ||
      block.fileBindings.some((binding) => binding.side),
  );
}

export function present(change: NodeChange, side: FlowView) {
  return side === 'both' || change !== (side === 'base' ? 'added' : 'removed');
}

function connectionChange(
  from: NodeChange,
  to: NodeChange,
  edge: DiagramDiffBlock['edges'][number],
): NodeChange | null {
  const base = present(from, 'base') && present(to, 'base') && edge.change !== 'added';
  const head = present(from, 'head') && present(to, 'head') && edge.change !== 'removed';
  if (!base) return head ? 'added' : null;
  if (!head) return 'removed';
  return edge.change === 'changed' || (edge.beforeLabel && edge.beforeLabel !== edge.label)
    ? 'changed'
    : 'unchanged';
}

export function comparisonGraph(block: DiagramDiffBlock) {
  const stages = new Map<string, Stage>();
  const affected = new Set<string>();
  for (const node of block.nodes) {
    if (stages.has(node.nodeId)) continue;
    const change =
      node.beforeLabel && node.beforeLabel !== node.label && node.change === 'unchanged'
        ? 'changed'
        : node.change;
    stages.set(node.nodeId, { ...node, change, number: stages.size + 1 });
    if (change !== 'unchanged') affected.add(node.nodeId);
  }
  const links = new Map<string, Connection>();
  for (const edge of block.edges) {
    const from = stages.get(edge.from);
    const to = stages.get(edge.to);
    if (!from || !to) continue;
    const change = connectionChange(from.change, to.change, edge);
    if (!change) continue;
    const key = JSON.stringify([edge.from, edge.to, change, edge.label, edge.beforeLabel]);
    links.set(key, { ...edge, change, key });
    if (change !== 'unchanged') {
      affected.add(edge.from);
      affected.add(edge.to);
    }
  }
  const groups: Stage[][] = [];
  for (const stage of stages.values()) {
    const previous = groups.at(-1);
    if (previous?.[0] && !affected.has(stage.nodeId) && !affected.has(previous[0].nodeId)) {
      previous.push(stage);
    } else groups.push([stage]);
  }
  const sources = new Map<string, SourceAnchor[]>();
  for (const { nodeId, path, line, side = 'head' } of block.fileBindings) {
    const stage = stages.get(nodeId);
    if (!stage || !line || !present(stage.change, side)) continue;
    const list = sources.get(nodeId) ?? [];
    if (!list.some((item) => item.side === side && item.path === path && item.line === line))
      list.push({ path, line, side });
    sources.set(nodeId, list);
  }
  return {
    stages,
    groups,
    affected,
    links,
    sources,
    canFocus: affected.size > 0 && groups.some((group) => group.length > 1),
  };
}

export type ComparisonGraph = ReturnType<typeof comparisonGraph>;

export function comparisonRows(
  graph: ComparisonGraph,
  focus: boolean,
  expanded: ReadonlySet<string>,
) {
  const rows: Row[] = [];
  const position = new Map<string, number>();
  for (const group of graph.groups) {
    const first = group[0];
    if (!first) continue;
    if (focus && graph.canFocus && group.length > 1) {
      const key = `fold:${first.nodeId}`;
      const open = expanded.has(key);
      if (!open) for (const stage of group) position.set(stage.nodeId, rows.length);
      rows.push({ key, group, expanded: open });
      if (!open) continue;
    }
    for (const stage of group) {
      position.set(stage.nodeId, rows.length);
      rows.push({ key: `stage:${stage.nodeId}`, stage });
    }
  }

  const routes: Route[] = [];
  for (const edge of graph.links.values()) {
    const start = position.get(edge.from);
    const end = position.get(edge.to);
    const origin = graph.stages.get(edge.from);
    const destination = graph.stages.get(edge.to);
    if (start === undefined || end === undefined || !origin || !destination) continue;
    if (start === end && edge.from !== edge.to) continue;
    routes.push({ ...edge, start, end, origin, destination, lane: 0, startY: 0, endY: 0 });
  }

  const lanes: { low: number; high: number }[][] = [];
  const ports: { route: Route; above: boolean }[][] = rows.map(() => []);
  const paths = routes.filter(({ start, end }) => start !== end);
  paths.sort((a, b) => Math.abs(a.start - a.end) - Math.abs(b.start - b.end));
  for (const route of paths) {
    const { start, end } = route;
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    let lane = lanes.findIndex((spans) =>
      spans.every((other) => other.high <= low || high <= other.low),
    );
    if (lane < 0) {
      lane = lanes.length;
      lanes.push([]);
    }
    lanes[lane]?.push({ low, high });
    route.lane = lane;
    ports[start]?.push({ route, above: end < start });
    ports[end]?.push({ route, above: start < end });
  }
  const heights = ports.map((connections, row) => {
    const height = Math.max(40, 10 * (connections.length + 1));
    connections.sort((a, b) => {
      if (a.above !== b.above) return a.above ? -1 : 1;
      return a.above ? a.route.lane - b.route.lane : b.route.lane - a.route.lane;
    });
    for (const [index, { route }] of connections.entries()) {
      const offset =
        connections.length === 1
          ? height / 2
          : 10 + ((height - 20) * index) / (connections.length - 1);
      if (row === route.start) route.startY = offset;
      else route.endY = offset;
    }
    return height;
  });
  return { rows, routes, heights, laneCount: lanes.length };
}

export type ComparisonRows = ReturnType<typeof comparisonRows>;
