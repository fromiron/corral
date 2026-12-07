import { canonicalJson, ProofBriefView } from '@corral/contracts';
import { redactCredentialsAndPaths } from '@corral/core';
import { resolveProvenance } from './assemble.ts';
import { textLineCount } from './tree-file.ts';

export const MAX_EXTRA_BLOCKS = 12;
export function proofLabel(text: string, options?: { preserveLines?: boolean }) {
  return redactCredentialsAndPaths(text, [], {
    ...options,
    additionalPathPattern: /(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|~\/)[^\s<>"'|]*/gi,
  });
}

type Extra = ProofBriefView['extraBlocks'][number];
type Observed = Extract<Extra['provenance'], { kind: 'observed' }>;
export async function resolveExtraBlock(
  proposed: Extra,
  headTree: string,
  host: {
    load: (sourceId: string) => Promise<{ block: Extra; source: Observed } | null>;
    readText: (tree: string, path: string) => Promise<string | null>;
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
  const resolved = verified
    ? resolveProvenance(record.source.sourceId, headTree, [record.source])
    : { kind: 'agent_summary' as const };
  if (proposed.kind !== 'diagram_diff') return { ...proposed, provenance: resolved };
  const fileBindings = [];
  for (const binding of proposed.fileBindings) {
    if (!proposed.nodes.some((node) => node.nodeId === binding.nodeId)) continue;
    const text = await host.readText(headTree, binding.path);
    if (text !== null && (binding.line === undefined || binding.line <= textLineCount(text)))
      fileBindings.push(binding);
  }
  return { ...proposed, fileBindings, provenance: resolved };
}
