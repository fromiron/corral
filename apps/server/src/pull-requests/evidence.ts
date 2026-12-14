import {
  hasProofBriefHeading,
  type ProofBriefView,
  type ProofProvenance,
  type PrTesting,
  type PullRequestDraft,
  pullRequestSections,
  type VerificationReport,
  type VisualCapturePair,
} from '@corral/contracts';
import { locatePrBlock, neutralizePrMarkers, shareableVisuals } from '@corral/core';

export interface PullRequestEvidence {
  proof?: ProofBriefView | null;
  decision: {
    goal: string;
    acceptanceCriteria: string[];
    rejectedAlternatives: string[];
  } | null;
}

export interface RecordedChecks {
  registered: { id: string; name: string }[];
  runsNewestFirst: {
    commandId: string;
    name: string;
    tree: string;
    state: VerificationReport['state'] | null;
    verdict: VerificationReport['verdict'] | null;
  }[];
}

export function recordedRuns(
  views: readonly {
    commandId: string;
    name: string;
    tree: string;
    report: Pick<VerificationReport, 'state' | 'verdict'> | null;
  }[],
): RecordedChecks['runsNewestFirst'] {
  return views.map((view) => ({
    commandId: view.commandId,
    name: view.name,
    tree: view.tree,
    state: view.report?.state ?? null,
    verdict: view.report?.verdict ?? null,
  }));
}

const SETTLED = { pass: 'passed', fail: 'failed', inconclusive: 'inconclusive' } as const;
const settledOf = (verdict: string | null) =>
  verdict !== null && verdict in SETTLED ? SETTLED[verdict as keyof typeof SETTLED] : null;

export function recordedTesting(records: RecordedChecks, headTree: string): PrTesting {
  const settled = records.runsNewestFirst.filter(
    (run) => run.state === 'completed' && settledOf(run.verdict) !== null,
  );
  const names = new Map<string, string>();
  for (const check of records.registered) names.set(check.id, check.name);
  for (const run of settled) if (!names.has(run.commandId)) names.set(run.commandId, run.name);
  return {
    tree: headTree,
    checks: [...names].map(([id, label]) => {
      const own = settled.filter((run) => run.commandId === id);
      const here = settledOf(own.find((run) => run.tree === headTree)?.verdict ?? null);
      return here
        ? { label, verdict: here, elsewhere: null }
        : { label, verdict: 'not_run' as const, elsewhere: settledOf(own[0]?.verdict ?? null) };
    }),
  };
}

export function decisionSection(decision: NonNullable<PullRequestEvidence['decision']>): string {
  const list = (title: string, items: string[]) =>
    items.length ? [`${title}:`, items.map((item) => `- ${item}`).join('\n')] : [];
  return [
    '## Decision',
    decision.goal,
    ...list('Acceptance criteria', decision.acceptanceCriteria),
    ...list('Rejected alternatives', decision.rejectedAlternatives),
  ].join('\n\n');
}

const MARKER_LINES =
  /^[ \t]*<!--\s*corral:evidence:(?:start|end)\b[^\n]*?-->[ \t]*\r?(?:\n(?:[ \t]*\r?\n)*|$)/gm;
const recorded = (name: string) =>
  name === 'testing' ||
  name === 'decision' ||
  name === 'proof brief' ||
  name.startsWith('corral evidence');

export function withoutRecordedSections(body: string): string {
  return neutralizePrMarkers(replaceSections(body.replace(MARKER_LINES, ''), recorded, '')).trim();
}

type BlockSpan = { start: number; end: number };

export function withBlock(body: string, at: BlockSpan, block: string | null): string {
  if (block !== null) return body.slice(0, at.start) + block + body.slice(at.end);
  const before = body.slice(0, at.start).replace(/\s+$/, '');
  const after = body.slice(at.end).replace(/^\s+/, '');
  return before && after ? `${before}\n\n${after}` : before + after;
}

function insideBlock(body: string, change: (inner: string) => string): string {
  const at = locatePrBlock(body);
  if (at.kind !== 'one') return body;
  const block = body.slice(at.start, at.end);
  const first = block.indexOf('\n');
  const last = block.lastIndexOf('\n');
  if (first < 0 || last <= first) return body;
  return (
    body.slice(0, at.start) +
    block.slice(0, first + 1) +
    change(block.slice(first + 1, last)) +
    block.slice(last) +
    body.slice(at.end)
  );
}

export function proofInBlock(body: string): boolean {
  let found = false;
  insideBlock(body, (inner) => {
    found = hasProofBriefHeading(inner);
    return inner;
  });
  return found;
}

function replaceSections(body: string, named: (name: string) => boolean, replacement: string) {
  let result = '';
  let cursor = 0;
  let inserted = false;
  for (const heading of pullRequestSections(body)) {
    if (!named(heading.name)) continue;
    result += body.slice(cursor, heading.start);
    if (!inserted && replacement) result += replacement + (heading.end < body.length ? '\n\n' : '');
    inserted = true;
    cursor = heading.end;
  }
  return result + body.slice(cursor);
}
export const replaceProofSection = (body: string, text: string) =>
  insideBlock(body, (inner) => replaceSections(inner, (name) => name === 'proof brief', text));
export const unverifiedTesting = (body: string) =>
  insideBlock(body, (inner) =>
    replaceSections(
      inner,
      (name) => name === 'testing',
      '## Testing\n\nPR head could not be verified.',
    ),
  );

export function observedPair(p: VisualCapturePair, baseTree: string | null, headTree: string) {
  return (
    !p.private &&
    p.baseTree === baseTree &&
    p.headTree === headTree &&
    p.base.provenance.kind === 'observed' &&
    p.base.provenance.tree === baseTree &&
    p.head.provenance.kind === 'observed' &&
    p.head.provenance.tree === headTree &&
    p.provenance.kind === 'observed' &&
    p.provenance.tree === headTree
  );
}

export function renderImageTable(
  pairs: NonNullable<PullRequestDraft['proofImages']>['eligiblePairs'],
  urls: { base: string; head: string }[],
  base: string,
  head: string,
) {
  const lines = [`| Base (${base.slice(0, 8)}) | Head (${head.slice(0, 8)}) |`, '| --- | --- |'];
  for (const [index, pair] of pairs.entries()) {
    const links = urls[index]!;
    const cell = (url: string) => `[![${pair.scenarioId}](${url}?raw=true)](${url})`;
    lines.push(`| ${cell(links.base)} | ${cell(links.head)} |`);
    if (pair.pixelDiffRatio !== null)
      lines.push(`| Pixel difference: ${Number((pair.pixelDiffRatio * 100).toFixed(3))}% | |`);
  }
  return lines.join('\n');
}

type Proof = Pick<
  ProofBriefView,
  'baseTree' | 'headTree' | 'criteriaMatrix' | 'checksCompare' | 'visualCompare'
>;
const labels = {
  newly_failing: 'Newly failing',
  fixed: 'Fixed',
  unchanged: 'Unchanged',
  only_on_head: 'Only on head',
  not_run: 'Not run',
};
function evidenceStatus(provenance: ProofProvenance, tree: string) {
  switch (provenance.kind) {
    case 'observed':
      return provenance.tree === tree ? 'Observed · ' + tree.slice(0, 8) : 'Stale';
    case 'stale':
      return 'Stale';
    case 'agent_summary':
      return 'Agent summary';
    case 'unavailable':
      return 'Comparison unavailable: ' + provenance.reason;
  }
}
export function proofSection(
  brief: Proof,
  { base, baseTree, headTree }: { base: string; baseTree: string | null; headTree: string },
) {
  const lines = ['## Proof Brief', ''];
  const short = (tree: string | null) => tree?.slice(0, 8) || 'unverified';
  if (brief.baseTree !== baseTree || brief.headTree !== headTree)
    return [
      ...lines,
      `Stale — the Session Brief compares ${short(brief.baseTree)} → ${short(brief.headTree)}; this PR compares ${base} ${short(baseTree)} → ${short(headTree)}.`,
    ].join('\n');
  lines.push(`Base ${baseTree} · Head ${headTree}`, '');
  const { criteriaMatrix, checksCompare } = brief;
  const visualCompare = shareableVisuals(brief.visualCompare);
  const count = (key: 'reviewFindings' | 'counterFindings') =>
    criteriaMatrix.rows.reduce((sum, row) => sum + row[key].length, 0);
  lines.push(
    `Criteria: ${criteriaMatrix.rows.length}, review findings: ${count('reviewFindings')}, counter-findings: ${count('counterFindings')} (${evidenceStatus(criteriaMatrix.provenance, headTree)})`,
    '',
  );
  if (checksCompare.rows.length)
    lines.push('| Check | Base | Head | Change |', '| --- | --- | --- | --- |');
  for (const row of checksCompare.rows) {
    const side = (s: typeof row.head, tree: string) =>
      s.verdict === 'not_run'
        ? 'Not run'
        : s.provenance.kind === 'observed' && s.provenance.tree === tree
          ? s.verdict
          : 'Stale';
    const base = side(row.base, baseTree),
      head = side(row.head, headTree);
    const name = row.name.replace(/[\r\n]/g, ' ').replaceAll('|', '\\|');
    lines.push(
      `| ${name} | ${base} | ${head} | ${base === 'Stale' || head === 'Stale' ? 'Stale' : labels[row.change]} |`,
    );
  }
  if (!checksCompare.rows.length) lines.push('Checks: Not run');
  lines.push('');
  if (!visualCompare.pairs.length) lines.push(evidenceStatus(visualCompare.provenance, headTree));
  for (const status of visualCompare.scenarioStatuses ?? []) {
    if (status.provenance.kind === 'unavailable')
      lines.push(status.scenarioId + ' — ' + evidenceStatus(status.provenance, headTree));
  }
  for (const p of visualCompare.pairs) {
    const matches = observedPair(p, baseTree, headTree);
    lines.push(
      matches
        ? `Visual comparison: ${p.scenarioId} r${p.scenarioRevision} (${p.viewport.width}×${p.viewport.height}, ${p.theme}), Observed · ${baseTree.slice(0, 8)} → ${headTree.slice(0, 8)}`
        : 'Visual comparison: Stale',
    );
  }
  return lines.join('\n');
}
