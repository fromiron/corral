import { DiagramDiffBlock, ProofBriefView } from '@corral/contracts';
import type { RunStore, StoredRun } from '@corral/core';
import { git } from '../files/git.ts';
import { safeRelative } from '../files/service.ts';
import { readGitBlob } from '../files/user-git.ts';
import { MAX_EXTRA_BLOCKS, proofLabel, resolveExtraBlock } from './extra-block.ts';
import { fencedJson } from './fences.ts';
import type { metricRecords } from './metrics.ts';

async function treeText(directory: string, tree: string, path: string) {
  try {
    const rel = safeRelative(path);
    const listing = await git(directory, ['ls-tree', '-z', tree, '--', `:(literal)${rel}`], {
      maxBuffer: 4096,
    });
    const entry = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(listing.stdout.toString());
    const oid = entry?.[1];
    if (!oid || entry?.[2] !== rel) return null;
    const file = await readGitBlob(directory, oid, {});
    return file.kind === 'text' ? file.text : null;
  } catch {
    return null;
  }
}

function artifactBlock(input: unknown) {
  if (
    input &&
    typeof input === 'object' &&
    'kind' in input &&
    input.kind === 'diagram_diff' &&
    'fileBindings' in input &&
    Array.isArray(input.fileBindings)
  ) {
    input = {
      ...input,
      fileBindings: input.fileBindings
        .slice(0, 64)
        .filter((b) => DiagramDiffBlock.shape.fileBindings.element.safeParse(b).success),
    };
  }
  return ProofBriefView.shape.extraBlocks.element.safeParse(input);
}

function cleanLabels(block: ProofBriefView['extraBlocks'][number]) {
  const title = proofLabel(block.title);
  switch (block.kind) {
    case 'data_chart':
      return {
        ...block,
        title,
        series: block.series.map((s) => ({
          name: proofLabel(s.name),
          points: s.points.map((p) => ({ ...p, label: proofLabel(p.label) })),
        })),
      };
    case 'metric_compare':
      return {
        ...block,
        title,
        metrics: block.metrics.map((m) => ({
          ...m,
          name: proofLabel(m.name),
          unit: proofLabel(m.unit),
        })),
      };
    case 'diagram_diff':
      return {
        ...block,
        title,
        nodes: block.nodes.map((n) => ({ ...n, label: proofLabel(n.label) })),
      };
  }
}

export async function extraBlocks(
  directory: string,
  headTree: string,
  records: ReturnType<typeof metricRecords>,
  store: RunStore,
  run: StoredRun | null,
) {
  const text = new Map<string, string | null>();
  const host = {
    load: async (id: string) => records.get(id) ?? null,
    readText: async (tree: string, path: string) => {
      if (!text.has(path)) {
        if (text.size >= 64) return null;
        text.set(path, await treeText(directory, tree, path));
      }
      return text.get(path) ?? null;
    },
  };
  const blocks: ProofBriefView['extraBlocks'] = [];
  for (const { block } of records.values())
    blocks.push(await resolveExtraBlock(block, headTree, host));
  if (!run || blocks.length >= MAX_EXTRA_BLOCKS) return blocks;
  for (const a of Object.values(run.projection.artifacts)) {
    if (!a.submitted || a.media || a.bodyAvailable === false || a.byteLength > 1048576) continue;
    const body = store.getArtifactText(run.runId, a.artifactVersionId);
    if (!body || Buffer.byteLength(body) > 1048576) continue;
    for (const value of fencedJson(body, ['corral-visual'])) {
      for (const input of Array.isArray(value) ? value : [value]) {
        const parsed = artifactBlock(input);
        if (!parsed.success) continue;
        const resolved = await resolveExtraBlock(parsed.data, headTree, host);
        blocks.push(cleanLabels(resolved));
        if (blocks.length >= MAX_EXTRA_BLOCKS) return blocks;
      }
    }
  }
  return blocks;
}
