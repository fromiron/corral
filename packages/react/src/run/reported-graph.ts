import type { RunAgentGraph } from './agent-graph.ts';
import type { AgentGraphPosition as Point } from './agent-graph-layout.ts';
import { type AgentGraphRoute, GENERATION, TILE, taskBranch } from './agent-graph-routes.ts';

const { column, row } = GENERATION;

export function reportedPositions(graph: RunAgentGraph) {
  const placed = new Map<string, Point>();
  const children = new Map<string, string[]>();
  const branch = graph.relations.filter(
    (edge) => edge.kind === 'spawn' || edge.kind === 'delegate',
  );
  for (const { source, target } of branch) {
    const group = children.get(source) ?? [];
    group.push(target);
    children.set(source, group);
  }
  const roots = graph.nodes.filter((node) => node.lead).map((node) => node.id);
  const advisor = graph.nodes.find((node) => node.sessionAdvisor);
  if (advisor && roots[0]) children.set(roots[0], [...(children.get(roots[0]) ?? []), advisor.id]);
  const order = new Set(roots);
  for (const id of order) {
    for (const child of children.get(id) ?? []) order.add(child);
  }
  const widths = new Map<string, number>();
  const breadth = (id: string) => widths.get(id) ?? column;
  const span = (ids: string[]) => ids.reduce((width, id) => width + breadth(id), 0);
  for (const id of [...order].reverse()) {
    const group = children.get(id);
    if (group) widths.set(id, span(group));
  }
  function arrange(group: string[], center: Point) {
    let start = center.x - span(group) / 2;
    for (const id of group) {
      const width = breadth(id);
      placed.set(id, { x: start + width / 2, y: center.y });
      start += width;
    }
  }
  arrange(roots, { x: 0, y: 0 });
  for (const [id, at] of placed) {
    const group = children.get(id);
    if (group) arrange(group, { x: at.x, y: at.y + row });
  }
  return placed;
}

function rounded(points: Point[]) {
  let path = '';
  for (const [i, p] of points.entries()) {
    const a = points[i - 1];
    const b = points[i + 1];
    if (!a || !b) {
      path += `${a ? 'L' : 'M'}${p.x} ${p.y}`;
      continue;
    }
    const r = Math.min(
      26,
      Math.hypot(a.x - p.x, a.y - p.y) / 2,
      Math.hypot(b.x - p.x, b.y - p.y) / 2,
    );
    const inset = (q: Point) =>
      `${p.x + Math.sign(q.x - p.x) * r} ${p.y + Math.sign(q.y - p.y) * r}`;
    path += `L${inset(a)}Q${p.x} ${p.y} ${inset(b)}`;
  }
  return path;
}

function route(points: Point[], label: Point, angle: number): AgentGraphRoute {
  return { points, d: rounded(points), label, angle };
}

type Passage = { id: string; from: Point; to: Point };

function across({ from, to }: Omit<Passage, 'id'>, lane: number) {
  const dx = Math.sign(to.x - from.x);
  const angle = dx > 0 ? 0 : 180;
  const middle = (to.x + from.x) / 2;
  if (from.y === to.y && Math.abs(to.x - from.x) <= column) {
    const y = from.y + lane * 36;
    const start = { x: from.x + dx * TILE.halfWidth, y };
    const end = { x: to.x - dx * TILE.halfWidth, y };
    return route([start, end], { x: middle, y }, angle);
  }
  const y = Math.min(from.y, to.y) + row / 2 + lane * 32;
  const port = 84 + lane * 30;
  const start = { x: from.x + dx * port, y: from.y + Math.sign(y - from.y) * TILE.halfHeight };
  const end = { x: to.x - dx * port, y: to.y + Math.sign(y - to.y) * TILE.halfHeight };
  const x = from.x + dx * (TILE.halfWidth + 16);
  return route([start, { x: start.x, y }, { x: end.x, y }, end], { x, y }, angle);
}

function vertical({ from, to }: Passage, x: number, offset: number) {
  const dy = Math.sign(to.y - from.y);
  const start = {
    x: from.x + Math.sign(x - from.x) * TILE.halfWidth,
    y: from.y + dy * 40 + offset * 8,
  };
  const end = { x: to.x + Math.sign(x - to.x) * TILE.halfWidth, y: to.y - dy * 22 + offset * 6 };
  const y = (from.y + to.y) / 2 + offset * 36;
  return route([start, { x, y: start.y }, { x, y: end.y }, end], { x, y }, dy * 90);
}

function outsideLane({ from, to }: Passage, pad: number, positions: ReadonlyMap<string, Point>) {
  const left = Math.min(from.x, to.x) - pad;
  const right = Math.max(from.x, to.x) + pad;
  const preferLeft = from.x + to.x < 0;
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y, to.y);
  for (const x of preferLeft ? [left, right] : [right, left]) {
    let open = true;
    for (const at of positions.values()) {
      if (at === from || at === to || at.y < top || at.y > bottom) continue;
      const port = at.y === from.y ? from.x : at.y === to.y ? to.x : x;
      if (
        at.x + TILE.halfWidth + 24 >= Math.min(port, x) &&
        at.x - TILE.halfWidth - 24 <= Math.max(port, x)
      ) {
        open = false;
        break;
      }
    }
    if (open) return x;
  }
  return null;
}

function aroundTree(
  { from, to }: Passage,
  pad: number,
  offset: number,
  positions: ReadonlyMap<string, Point>,
) {
  if (Math.abs(from.y - to.y) === row) return across({ from, to }, offset);
  const dy = Math.sign(to.y - from.y);
  const side = from.x + to.x < 0 ? -1 : 1;
  const x = side * (Math.max(...[...positions.values()].map((p) => p.x * side)) + pad);
  const start = { x: from.x + side * 84, y: from.y + dy * TILE.halfHeight };
  const end = { x: to.x + side * 84, y: to.y - dy * TILE.halfHeight };
  const a = from.y + (dy * row) / 2 + offset * 32;
  const b = to.y - (dy * row) / 2 + offset * 32;
  return route(
    [start, { x: start.x, y: a }, { x, y: a }, { x, y: b }, { x: end.x, y: b }, end],
    { x, y: (a + b) / 2 },
    dy * 90,
  );
}

export function reportedRoutes(graph: RunAgentGraph, placed: ReadonlyMap<string, Point>) {
  const paths = new Map<string, AgentGraphRoute>();
  const messages: Passage[] = [];
  for (const { id, kind, source, target } of graph.relations) {
    if (kind !== 'spawn' && kind !== 'message') continue;
    const from = placed.get(source);
    const to = placed.get(target);
    if (!from || !to) continue;
    if (kind === 'spawn') paths.set(id, taskBranch(from, to, false, false));
    else messages.push({ id, from, to });
  }
  const gaps = Map.groupBy(messages, ({ from, to }) => {
    if (from.y === to.y || (Math.abs(from.x - to.x) > column && Math.abs(from.y - to.y) === row))
      return `across:${Math.min(from.y, to.y)}:${from.x + to.x}`;
    if (Math.abs(from.y - to.y) === row && Math.abs(from.x - to.x) === column)
      return `between:${from.x + to.x}:${Math.min(from.y, to.y)}`;
    const outside = Math.abs(from.x) > Math.abs(to.x) ? from : to;
    return `outside:${outside.x}`;
  });
  for (const [passage, group] of gaps) {
    group.sort((a, b) => a.from.x - b.from.x || a.to.x - b.to.x);
    for (const [i, link] of group.entries()) {
      const { id, from, to } = link;
      const offset = i - (group.length - 1) / 2;
      if (passage.startsWith('across:')) {
        paths.set(id, across(link, offset));
        continue;
      }
      const pad = TILE.halfWidth + 64 + i * 50;
      const x = passage.startsWith('between:')
        ? (from.x + to.x) / 2 + offset * 40
        : outsideLane(link, pad, placed);
      paths.set(id, x === null ? aroundTree(link, pad, offset, placed) : vertical(link, x, offset));
    }
  }
  return paths;
}
