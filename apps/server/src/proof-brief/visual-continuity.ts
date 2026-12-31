import { git } from '../files/git.ts';
import type { RunEvidenceRow } from '../files/run-end-evidence.ts';
import type { WorkspaceService } from '../files/service.ts';
import { matchesBriefCopy } from './presentation.ts';
import type { ProofComparisonTrees } from './review-guide.ts';
import { REVIEW_DIFF_OPTIONS } from './review-guide-diff.ts';
import { proofGitEnvironment } from './tree-file.ts';
import type { VisualSnapshots } from './visual-snapshots.ts';

function documentation(path: string) {
  return (
    /^README(?:\.[a-z]{2}(?:-[a-z]{2})?)?\.(?:md|rst|txt)$/i.test(path) ||
    /^README$/i.test(path) ||
    (/^docs\/[\p{L}\p{N}_. /-]+\.(?:md|rst)$/iu.test(path) && !path.includes('/.'))
  );
}

async function onlyDocumentation(
  { directory, headTree }: ProofComparisonTrees,
  captured: string,
  runGit: typeof git,
) {
  const diff = await runGit(
    directory,
    [...REVIEW_DIFF_OPTIONS, '--raw', '--numstat', '-z', captured, headTree, '--'],
    { env: proofGitEnvironment, maxBuffer: 1024 * 1024 },
  ).catch(() => null);
  if (!diff || diff.truncated) return false;
  const rows = diff.stdout.toString().split('\0');
  if (rows.pop() !== '') return false;
  let offset = 0;
  while (rows[offset]?.startsWith(':')) {
    const entry = rows[offset++];
    const path = rows[offset++];
    if (
      !entry ||
      !/^:(000000|100644) 100644 [0-9a-f]+ [0-9a-f]+ [AM]$/.test(entry) ||
      !path ||
      !documentation(path)
    )
      return false;
  }
  const counts = rows.slice(offset);
  return (
    counts.length > 0 &&
    counts.length === offset / 2 &&
    counts.every((line) => /^\d+\t\d+\t/.test(line))
  );
}

export async function previousVisualComparisons(
  snapshots: VisualSnapshots,
  files: WorkspaceService,
  sessionId: string,
  trees: ProofComparisonTrees,
  runGit = git,
) {
  const { copy, baseTree, headTree } = trees;
  if (!copy || trees.reviewComparison || baseTree === headTree) return [];
  const { bindingId, copyGeneration } = copy;
  const source = snapshots.db
    .prepare<
      [string, string, number, string],
      RunEvidenceRow & { runNumber: number; captured: string }
    >(
      `WITH numbered AS (
         SELECT id,session_id,status,row_number() OVER (ORDER BY started_at,rowid) AS runNumber
         FROM runs WHERE session_id=? AND json_extract(snapshot_json,'$.aside') IS NOT 1
       )
       SELECT t.*,r.runNumber,a.run_end_tree AS captured FROM numbered r
       JOIN proof_auto_runs a ON a.run_id=r.id AND a.session_id=r.session_id
       JOIN result_run_targets t ON t.run_id=r.id AND t.session_id=r.session_id
       WHERE r.status='succeeded' AND t.source='worktree'
         AND a.binding_id=? AND a.copy_generation=? AND a.session_base_tree=?
         AND EXISTS(SELECT 1 FROM proof_visual_run_variants v WHERE v.run_id=r.id)
       ORDER BY r.runNumber DESC LIMIT 1`,
    )
    .get(sessionId, bindingId, copyGeneration, baseTree);
  if (
    !source ||
    source.owner_unconfirmed ||
    source.captured === headTree ||
    source.captured === baseTree ||
    !matchesBriefCopy(source, { ...trees, headTree: source.captured }) ||
    !(await files.retainedRunIntervals([source])) ||
    !(await onlyDocumentation(trees, source.captured, runGit))
  )
    return [];
  const { run_id: runId, runNumber } = source;
  const pairs = await snapshots.automaticComparisons({
    sessionId,
    bindingId,
    copyGeneration,
    baseTree,
    headTree: source.captured,
    runId,
  });
  const baseline = snapshots.db.prepare(
    'SELECT 1 FROM proof_visual_snapshots WHERE id=? AND is_baseline=1',
  );
  return pairs
    .filter((pair) => baseline.get(pair.base.captureId))
    .map((pair) => ({ ...pair, reusedFrom: { runId, runNumber, forTree: headTree } }));
}
