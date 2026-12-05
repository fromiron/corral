import type { DiagramDiffBlock } from '@corral/contracts';
import type { NodeChange } from '../charts/labels.ts';
import { DIAGRAM_MAX_HEIGHT } from '../charts/series.ts';

export interface FileTarget {
  nodeId: string;
  mermaidId: string;
  path: string;
  line?: number;
}

export interface DiagramPlan {
  definition: string;
  height: number;
  targets: FileTarget[];
  files: { path: string; line?: number }[];
  changes: Record<NodeChange, number>;
}

const MARKS: Record<NodeChange, string> = {
  added: '+ ',
  removed: '− ',
  changed: '~ ',
  unchanged: '',
};
const RANK_HEIGHT = 92;
const MIN_HEIGHT = 120;

export const escapeLabel = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[#"<>`&]/g, (char) => `#${char.charCodeAt(0)};`);

function ranks(ids: readonly string[], edges: readonly [string, string][]) {
  const depth = new Map(ids.map((id) => [id, 1]));
  for (let pass = 0; pass < ids.length; pass++) {
    let moved = false;
    for (const [from, to] of edges) {
      const next = (depth.get(from) ?? 1) + 1;
      if (next > (depth.get(to) ?? 1)) {
        depth.set(to, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return Math.max(1, ...depth.values());
}

export function diagramPlan(block: DiagramDiffBlock): DiagramPlan {
  const ids = new Map<string, string>();
  const changes: Record<NodeChange, number> = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  const lines = ['flowchart TD'];
  for (const node of block.nodes) {
    if (ids.has(node.nodeId)) continue;
    const id = `n${ids.size}`;
    ids.set(node.nodeId, id);
    changes[node.change] += 1;
    const label = escapeLabel(`${MARKS[node.change]}${node.label}`) || escapeLabel(node.nodeId);
    lines.push(`  ${id}["${label}"]:::${node.change}`);
  }
  const edges: [string, string][] = [];
  const seen = new Set<string>();
  for (const edge of block.edges) {
    const from = ids.get(edge.from);
    const to = ids.get(edge.to);
    if (!from || !to || seen.has(`${from}>${to}`)) continue;
    seen.add(`${from}>${to}`);
    edges.push([from, to]);
    lines.push(`  ${from} --> ${to}`);
  }
  const targets: FileTarget[] = [];
  const files: DiagramPlan['files'] = [];
  const listed = new Set<string>();
  for (const binding of block.fileBindings) {
    const mermaidId = ids.get(binding.nodeId);
    if (!mermaidId) continue;
    const file = binding.line ? { path: binding.path, line: binding.line } : { path: binding.path };
    if (!targets.some((target) => target.nodeId === binding.nodeId))
      targets.push({ nodeId: binding.nodeId, mermaidId, ...file });
    const key = `${file.path}:${file.line ?? ''}`;
    if (!listed.has(key)) {
      listed.add(key);
      files.push(file);
    }
  }
  const height = Math.min(
    DIAGRAM_MAX_HEIGHT,
    Math.max(MIN_HEIGHT, ranks([...ids.values()], edges) * RANK_HEIGHT),
  );
  return { definition: lines.join('\n'), height, targets, files, changes };
}
