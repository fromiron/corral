import { canonicalJson, type DiagramDiffBlock, ProofBriefView } from '@corral/contracts';
import { isSecretName, redactCredentialsAndPaths } from '@corral/core';
import { resolveProvenance } from './assemble.ts';

export const MAX_EXTRA_BLOCKS = 12;
export function proofLabel(text: string, options?: { preserveLines?: boolean }) {
  return redactCredentialsAndPaths(text, [], {
    ...options,
    additionalPathPattern: /(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|~\/)[^\s<>"'|]*/gi,
  });
}

type Extra = ProofBriefView['extraBlocks'][number];
type Observed = Extract<Extra['provenance'], { kind: 'observed' }>;
type ChangedRows = { base: ReadonlyMap<number, string>; head: ReadonlyMap<number, string> };
export type ReadChanges = (path: string) => Promise<ChangedRows | null>;

export function cachedChanges(read: ReadChanges): ReadChanges {
  const cache = new Map<string, Promise<ChangedRows | null>>();
  return async (path) => {
    const existing = cache.get(path);
    if (existing) return existing;
    if (cache.size >= 64) return null;
    const result = read(path);
    cache.set(path, result);
    return result;
  };
}

export async function verifiedBindings(
  { nodes, fileBindings }: Pick<DiagramDiffBlock, 'nodes' | 'fileBindings'>,
  diff: ReadChanges,
) {
  const changes = new Map<string, DiagramDiffBlock['nodes'][number]['change'] | null>();
  for (const { nodeId, change } of nodes) changes.set(nodeId, changes.has(nodeId) ? null : change);
  const verified = new Map<string, DiagramDiffBlock['fileBindings'][number]>();
  for (const binding of fileBindings) {
    const { nodeId, path, line, side = 'head' } = binding;
    const change = changes.get(nodeId);
    if (!change || !line || isSecretName(path)) continue;
    if (change === (side === 'head' ? 'removed' : 'added')) continue;
    const key = canonicalJson([nodeId, path, line, side]);
    if (!verified.has(key) && (await diff(path))?.[side].has(line)) verified.set(key, binding);
  }
  return [...verified.values()];
}

export function cleanDiagram<T extends DiagramDiffBlock>(block: T, labelLimit?: number): T {
  const shortLabel = (text: string) => proofLabel(text).slice(0, 120);
  return {
    ...block,
    title: proofLabel(block.title).slice(0, labelLimit),
    ...(block.explanation ? { explanation: proofLabel(block.explanation).slice(0, 800) } : {}),
    ...(block.impact ? { impact: proofLabel(block.impact).slice(0, 400) } : {}),
    nodes: block.nodes.map((node) => ({
      ...node,
      label: proofLabel(node.label).slice(0, labelLimit),
      ...(node.beforeLabel ? { beforeLabel: shortLabel(node.beforeLabel) } : {}),
    })),
    edges: block.edges.map((edge) => ({
      ...edge,
      ...(edge.label ? { label: shortLabel(edge.label) } : {}),
      ...(edge.beforeLabel ? { beforeLabel: shortLabel(edge.beforeLabel) } : {}),
    })),
  };
}

export async function resolveExtraBlock(
  proposed: Extra,
  headTree: string,
  host: {
    load: (sourceId: string) => Promise<{ block: Extra; source: Observed } | null>;
    diff: ReadChanges;
  },
): Promise<Extra> {
  proposed = ProofBriefView.shape.extraBlocks.element.parse(proposed);
  const { provenance, ...content } = proposed;
  const id =
    provenance.kind === 'observed' || provenance.kind === 'stale' ? provenance.sourceId : null;
  const record = id ? await host.load(id) : null;
  const { provenance: _recorded, ...recordContent } = record?.block ?? {};
  const verified =
    record?.source.sourceId === id &&
    record &&
    canonicalJson(content) === canonicalJson(recordContent);
  if (proposed.kind === 'diagram_diff' && provenance.kind === 'stale' && !verified) {
    return {
      ...proposed,
      provenance: { kind: 'unavailable', reason: 'source_drift' },
      fileBindings: [],
    };
  }
  const resolved = verified
    ? resolveProvenance(record.source.sourceId, headTree, [record.source])
    : { kind: 'agent_summary' as const };
  if (proposed.kind !== 'diagram_diff') return { ...proposed, provenance: resolved };
  const fileBindings = resolved.kind === 'stale' ? [] : await verifiedBindings(proposed, host.diff);
  return { ...proposed, fileBindings, provenance: resolved };
}
