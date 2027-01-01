import { DiagramDiffBlock, ProofBriefView } from '@corral/contracts';
import { editSummary, type RunProjection, type RunStore, type StoredRun } from '@corral/core';
import type { git } from '../files/git.ts';
import {
  cachedChanges,
  cleanDiagram,
  MAX_EXTRA_BLOCKS,
  proofLabel,
  resolveExtraBlock,
} from './extra-block.ts';
import { fencedJson } from './fences.ts';
import type { metricRecords } from './metrics.ts';
import { verifiedDiff } from './review-guide-diff.ts';

function finalArtifactIds({ output, status, tasks, executions, artifacts }: RunProjection) {
  if (output) return output.artifactVersionIds;
  if (status !== 'succeeded') return [];
  const assigned = Object.values(tasks);
  if (assigned.length) {
    const [main, other] = assigned.filter((task) => task.purpose === 'main');
    return !other && main?.status === 'completed' ? main.submittedArtifactVersionIds : [];
  }
  if (Object.keys(executions).length) return [];
  const [only, other] = Object.values(artifacts).filter((a) => a.submitted && !a.media);
  return only && !other ? [only.artifactVersionId] : [];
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
      return cleanDiagram(block);
  }
}

function answerExplanation(body: string) {
  if (body.length > 16384) return null;
  const summary = editSummary(body, 'brief');
  if (!summary || /<[!/?a-z]|https?:\/\//i.test(summary) || proofLabel(summary) !== summary)
    return null;
  return summary.replace(/\*\*([^*]+)\*\*|`([^`]+)`/gu, '$1$2');
}

export async function visualArtifacts(
  directory: string,
  baseTree: string,
  headTree: string,
  records: ReturnType<typeof metricRecords>,
  store: RunStore,
  run: StoredRun | null,
  runGit?: typeof git,
  diff?: (path: string) => ReturnType<typeof verifiedDiff>,
) {
  const host = {
    load: async (id: string) => records.get(id) ?? null,
    diff: cachedChanges(
      diff ?? ((path) => verifiedDiff(directory, baseTree, headTree, path, runGit)),
    ),
  };
  const blocks: ProofBriefView['extraBlocks'] = [];
  for (const { block } of records.values())
    blocks.push(await resolveExtraBlock(block, headTree, host));
  let explanation: string | null = null;
  if (!run || blocks.length >= MAX_EXTRA_BLOCKS) return { blocks, explanation };
  const ids = new Set(finalArtifactIds(run.projection));
  for (const id of ids) {
    const a = run.projection.artifacts[id];
    if (!a?.submitted || a.media || a.bodyAvailable === false || a.byteLength > 1048576) continue;
    const body = store.getArtifactText(run.runId, id);
    if (!body || Buffer.byteLength(body) > 1048576) continue;
    if (
      ids.size === 1 &&
      baseTree !== headTree &&
      run.projection.status === 'succeeded' &&
      run.snapshot.input.taskScope !== 'review_only'
    )
      explanation = answerExplanation(body);
    for (const value of fencedJson(body, ['corral-visual'])) {
      for (const input of Array.isArray(value) ? value : [value]) {
        const parsed = artifactBlock(input);
        if (!parsed.success) continue;
        const resolved = await resolveExtraBlock(parsed.data, headTree, host);
        if (resolved.provenance.kind === 'unavailable') continue;
        blocks.push(cleanLabels(resolved));
        if (blocks.length >= MAX_EXTRA_BLOCKS) return { blocks, explanation };
      }
    }
  }
  return { blocks, explanation };
}
