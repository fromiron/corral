import { ResourcePath, type VisualCapturePair } from '@corral/contracts';
import { isSecretName, redactCredentials } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { git } from '../files/git.ts';
import type { RunEvidenceRow } from '../files/run-end-evidence.ts';
import type { WorkspaceService } from '../files/service.ts';
import { matchesBriefCopy } from './presentation.ts';
import type { ProofComparisonTrees } from './review-guide.ts';
import { REVIEW_DIFF_OPTIONS } from './review-guide-diff.ts';
import { proofGitEnvironment } from './tree-file.ts';

type Previous = NonNullable<VisualCapturePair['reusedFrom']>;
type Changes = NonNullable<Previous['changes']>;

function documentation(path: string) {
  return (
    /^README(?:\.[a-z]{2}(?:-[a-z]{2})?)?\.(?:md|rst|txt)$/i.test(path) ||
    /^README$/i.test(path) ||
    (/^docs\/[\p{L}\p{N}_. /-]+\.(?:md|rst)$/iu.test(path) && !path.includes('/.'))
  );
}

async function pathsSinceBase(
  { directory, baseTree }: ProofComparisonTrees,
  tree: string,
  runGit: typeof git,
) {
  const diff = await runGit(
    directory,
    [...REVIEW_DIFF_OPTIONS, '--name-only', '-z', baseTree, tree, '--'],
    { env: proofGitEnvironment, maxBuffer: 1024 * 1024 },
  ).catch(() => null);
  if (!diff || diff.truncated) return null;
  const paths = diff.stdout.toString().split('\0');
  if (paths.pop() !== '' || !paths.length || paths.some((path) => !path || path.includes('\uFFFD')))
    return null;
  return paths;
}

export async function changesSinceCapture(
  { directory, headTree }: ProofComparisonTrees,
  captured: string,
  runGit: typeof git,
): Promise<Changes> {
  const unknown = { kind: 'unknown' } as const;
  const diff = await runGit(
    directory,
    [...REVIEW_DIFF_OPTIONS, '--raw', '--numstat', '-z', captured, headTree, '--'],
    { env: proofGitEnvironment, maxBuffer: 1024 * 1024 },
  ).catch(() => null);
  if (!diff || diff.truncated) return unknown;
  const rows = diff.stdout.toString().split('\0');
  if (rows.pop() !== '' || !rows.length || rows.length % 3) return unknown;
  const count = rows.length / 3;
  let onlyDocumentation = true;
  let example: string | undefined;
  for (let i = 0; i < count; i++) {
    const entry = rows[2 * i];
    const path = rows[2 * i + 1];
    const stat = rows[2 * count + i]?.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/);
    if (!entry?.startsWith(':') || !path || stat?.[3] !== path) return unknown;
    if (
      /^:(000000|100644) 100644 [0-9a-f]+ [0-9a-f]+ [AM]$/.test(entry) &&
      stat[1] !== '-' &&
      stat[2] !== '-' &&
      documentation(path)
    )
      continue;
    onlyDocumentation = false;
    if (
      !example &&
      ResourcePath.safeParse(path).success &&
      !/[\p{Cf}\uFFFD]/u.test(path) &&
      !isSecretName(path) &&
      redactCredentials(path) === path
    )
      example = path;
  }
  if (onlyDocumentation) return { kind: 'documentation' };
  return example ? { kind: 'changed', path: example, count } : unknown;
}

export function visualHistory(
  db: Db,
  files: WorkspaceService,
  sessionId: string,
  trees: ProofComparisonTrees,
  runGit = git,
) {
  const target = db.prepare<[string, string], RunEvidenceRow>(
    "SELECT * FROM result_run_targets WHERE session_id=? AND run_id=? AND source='worktree'",
  );
  const retained = new Map<string, boolean>();
  const changes = new Map<string, Promise<Changes | null>>();
  let current = trees.changedPaths;
  async function compare(captured: string): Promise<Changes | null> {
    current ??= pathsSinceBase(trees, trees.headTree, runGit).then(
      (paths) => paths && new Set(paths),
    );
    const [now, before] = await Promise.all([current, pathsSinceBase(trees, captured, runGit)]);
    if (!now || !before) return { kind: 'unknown' };
    if (!before.some((path) => now.has(path))) return null;
    return changesSinceCapture(trees, captured, runGit);
  }
  return async (
    runId: string,
    runNumber: number,
    captured: string,
  ): Promise<Previous | undefined> => {
    if (!retained.has(runId)) {
      const source = target.get(sessionId, runId);
      retained.set(
        runId,
        Boolean(
          source &&
            !source.owner_unconfirmed &&
            matchesBriefCopy(source, { ...trees, headTree: captured }) &&
            (await files.retainedRunIntervals([source])),
        ),
      );
    }
    if (!retained.get(runId)) return;
    if (!changes.has(captured)) changes.set(captured, compare(captured));
    const later = await changes.get(captured);
    if (!later) return;
    return { runId, runNumber, forTree: trees.headTree, changes: later };
  };
}
