import type { BriefExcerpt, BriefLine, BriefPresentation, FileChangeView } from '@corral/client';
import type { ProofBriefAutoCapture, ProofBriefView, RunResultBundle } from '@corral/contracts';
import { isSecretName, type StoredRun } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { readScreenReport } from '../evidence/screens.ts';
import { git } from '../files/git.ts';
import type { RunEvidenceRow } from '../files/run-end-evidence.ts';
import type { ResultBundles } from '../files/run-result-bundle.ts';
import type { ProofComparisonTrees } from './review-guide.ts';
import { briefDiffs, type verifiedDiff } from './review-guide-diff.ts';

type Diff = NonNullable<Awaited<ReturnType<typeof verifiedDiff>>>;
type Comparison = Pick<
  ProofComparisonTrees,
  'directory' | 'headTree' | 'baseTree' | 'changedPaths'
>;

export function briefDiff(
  { directory, baseTree, headTree, changedPaths }: Comparison,
  runGit = git,
  bodies?: ReadonlyMap<string, Buffer>,
) {
  const pending = new Map<string, ReturnType<typeof verifiedDiff>>();
  const collect = () => {
    const paths: string[] = [];
    const result = Promise.resolve(changedPaths).then((changed) => {
      if (batch?.paths === paths) batch = undefined;
      const listed = changed ? paths.filter((path) => changed.has(path)) : paths;
      return briefDiffs(directory, baseTree, headTree, listed, runGit, bodies);
    });
    return { paths, result };
  };
  let batch: { paths: string[]; result: ReturnType<typeof briefDiffs> } | undefined;
  return (path: string) => {
    const previous = pending.get(path);
    if (previous) return previous;
    if (!batch || batch.paths.length >= 4) batch = collect();
    batch.paths.push(path);
    const read = batch.result.then((diffs) => diffs.get(path) ?? null);
    pending.set(path, read);
    return read;
  };
}

export type RunComparison = 'run' | 'combined' | 'unconfirmed' | null;

export function completionComparison(bundle: RunResultBundle, trees: Comparison): RunComparison {
  const { changes, source, reviewComparison } = bundle;
  if (changes.kind !== 'snapshot' || changes.to !== trees.headTree) return null;
  if (bundle.ownerUnconfirmed) return 'unconfirmed';
  if (source === 'worktree') return changes.from === trees.baseTree ? 'run' : 'combined';
  return source === 'pr_review' &&
    reviewComparison?.baseTree === trees.baseTree &&
    reviewComparison.headTree === trees.headTree
    ? 'run'
    : null;
}

export function matchesBriefCopy(record: RunEvidenceRow, trees: ProofComparisonTrees) {
  const target = record.target_json && JSON.parse(record.target_json);
  return Boolean(
    trees.copy &&
      record.end_confirmed &&
      record.end_tree === trees.headTree &&
      target?.sessionId === record.session_id &&
      target.bindingId === trees.copy.bindingId &&
      target.copyGeneration === trees.copy.copyGeneration,
  );
}

export async function comparedRun(
  bundles: Pick<ResultBundles, 'target' | 'interval'>,
  run: StoredRun,
  trees: ProofComparisonTrees,
): Promise<RunComparison> {
  const { baseTree, headTree, reviewComparison } = trees;
  if (!run.sessionId || !trees.copy) return null;
  const record = bundles.target(run.sessionId, run.runId);
  if (!record || !matchesBriefCopy(record, trees)) return null;
  if (record.owner_unconfirmed) return 'unconfirmed';
  if (reviewComparison) {
    const pr = record.comparison_json && JSON.parse(record.comparison_json);
    if (
      record.source !== 'pr_review' ||
      trees.reviewDrift ||
      pr?.baseTree !== baseTree ||
      pr.headTree !== headTree ||
      pr.headSha !== reviewComparison.origin.headSha ||
      pr.baseSha !== reviewComparison.origin.baseSha ||
      pr.mergeBase !== reviewComparison.origin.mergeBase
    )
      return null;
  } else if (record.source !== 'worktree') return null;
  const retained = await bundles.interval(record);
  if (!retained) return null;
  return reviewComparison || retained.from === baseTree ? 'run' : 'combined';
}

const lineBudget = 3;
const chosenLineBudget = 8;
const textBudget = 240;
const staticImport = /^\s*(?:import[\s{'*"]|\}\s*from\s*['"])/;

function declarationLine(lines: Map<number, string>, start: number, end: number) {
  let local: number | undefined;
  for (let line = start + 1; line < end; line++) {
    const text = lines.get(line) ?? '';
    if (/^export\s/.test(text)) return line;
    if (!local && /^(?:(?:async )?function|class|const|let)\s/.test(text)) local = line;
  }
  return local ?? start;
}

function incidental({ path, before, after }: BriefExcerpt) {
  if (
    before.length === after.length &&
    before.every((line, index) => line.text.trim() === after[index]?.text.trim())
  )
    return true;
  const comment = /\.(?:py|rb|sh|ya?ml|toml)$/i.test(path)
    ? /^\s*#/
    : /^\s*(?:\/\/|\/\*|\*\s|\*\/|<!--)/;
  return [...before, ...after].every(({ text }) => !text.trim() || comment.test(text));
}

export function excerpt(
  path: string,
  diff: Diff,
  at?: { line: number; side: 'base' | 'head' },
): BriefExcerpt | null {
  const script = /\.[cm]?[jt]sx?$/i.test(path);
  let best: BriefExcerpt | null = null;
  let bestRank = Infinity;
  for (const range of diff.ranges) {
    const { added, removed } = range;
    if (at) {
      const start = range[at.side];
      if (at.line < start || at.line >= start + (at.side === 'base' ? removed : added)) continue;
    }
    const change = added === 1 && removed === 1 ? 0 : added && removed ? 1 : 2;
    if (change >= bestRank) continue;
    const sample = rangeExcerpt(path, diff, range, script, at);
    if (!sample) continue;
    const startsWithImport =
      script &&
      [sample.before, sample.after].some((side) => staticImport.test(side[0]?.text ?? ''));
    const rank = change + (incidental(sample) ? 6 : startsWithImport ? 3 : 0);
    if (rank < bestRank) {
      best = sample;
      bestRank = rank;
      if (rank === 0) break;
    }
  }
  return best;
}

function rangeExcerpt(
  path: string,
  diff: Diff,
  range: Diff['ranges'][number],
  script: boolean,
  at?: { line: number; side: 'base' | 'head' },
): BriefExcerpt | null {
  const budget = at ? chosenLineBudget : lineBudget;
  const offset = at ? at.line - range[at.side] : 0;
  let partial = diff.ranges.length > 1;
  const lead = (index: number) => {
    const old = diff.base.get(range.base + index) ?? '';
    const next = diff.head.get(range.head + index) ?? '';
    if (range.removed !== range.added || Math.max(old.length, next.length) <= textBudget) return 0;
    let same = 0;
    while (same < old.length && old[same] === next[same]) same++;
    const start = same - textBudget / 3;
    return start < textBudget / 3 ? 0 : start - Number(/[\uDC00-\uDFFF]/.test(old[start] ?? ''));
  };
  const lines = (map: Map<number, string>, start: number, count: number) => {
    const result: BriefLine[] = [];
    const end = start + count;
    const first = at
      ? start + Math.max(0, Math.min(offset, count - budget))
      : script && count > lineBudget && staticImport.test(map.get(start) ?? '')
        ? declarationLine(map, start, end)
        : start;
    for (let line = first; line < Math.min(first + budget, end); line++) {
      const source = map.get(line);
      if (source === undefined) return [];
      const text = source.replace(/\r$/, '');
      const skipped = lead(line - start);
      if (text.length > textBudget) partial = true;
      result.push({
        line,
        text:
          text.length > textBudget
            ? (skipped ? '…' : '') +
              text.slice(skipped, skipped + textBudget) +
              (text.length > skipped + textBudget ? '…' : '')
            : text,
      });
    }
    if (count > budget) partial = true;
    return result;
  };
  const before = lines(diff.base, range.base, range.removed);
  const after = lines(diff.head, range.head, range.added);
  if ((range.removed && !before.length) || (range.added && !after.length)) return null;
  if (before.length === after.length && before.every((row, i) => row.text === after[i]?.text))
    return null;
  return { path, before, after, partial };
}

export function priority(file: FileChangeView) {
  const path = file.path;
  const configuration =
    /(?:^|\/)(?:\.github|\.circleci)\/|(?:^|\/)(?:Dockerfile|Makefile|Jenkinsfile)$|(?:^|\.)config\.[^/]+$|\.(?:ya?ml|toml|ini|jsonc?)$/i.test(
      path,
    );
  const secondary = /(?:^|\/)(?:tests?|__tests__|docs)\/|\.(test|spec)\.|\.mdx?$/i.test(path);
  const generated = /(?:^|\/)(?:dist|build|generated)\/|(?:lock|\.min|\.generated)\./i.test(path);
  return (
    (generated ? 8 : secondary ? 4 : configuration ? 2 : 0) + (file.status === 'modified' ? 0 : 1)
  );
}

export async function briefExcerpts(
  db: Db,
  files: readonly FileChangeView[],
  diff: ReturnType<typeof briefDiff>,
  capture?: ProofBriefAutoCapture,
) {
  const unplanned = capture?.uncapturedProposals;
  const unseen = unplanned
    ? readScreenReport(db, unplanned.runId).screens
    : (capture?.missedScreens ?? capture?.offer?.screens ?? []);
  const intended = new Set(unseen.flatMap((screen) => screen.files));
  const other = ({ path }: Pick<BriefExcerpt, 'path'>) => Number(!intended.has(path));
  const selected = files
    .filter((file) => !file.binary && !isSecretName(file.path) && file.status !== 'type_changed')
    .sort((a, b) => other(a) - other(b) || priority(a) - priority(b))
    .slice(0, 4);
  const previews = await Promise.all(
    selected.map(async ({ path }) => {
      const changes = await diff(path);
      return changes && excerpt(path, changes);
    }),
  );
  return previews
    .filter((item) => item !== null)
    .sort((a, b) => Number(incidental(a)) - Number(incidental(b)) || other(a) - other(b))
    .slice(0, 3);
}

export async function briefSources(
  blocks: ProofBriefView['extraBlocks'],
  diff: ReturnType<typeof briefDiff>,
) {
  const sources: BriefPresentation['sources'] = [];
  for (const block of blocks) {
    if (block.kind !== 'diagram_diff' || block.provenance.kind === 'stale') continue;
    for (const { path, line, side = 'head' } of block.fileBindings) {
      if (!line || sources.some((s) => s.path === path && s.side === side && s.line === line))
        continue;
      const text = (await diff(path))?.[side].get(line);
      if (text !== undefined && text.length <= 2048) sources.push({ path, line, side, text });
      if (sources.length === 32) return sources;
    }
  }
  return sources;
}
