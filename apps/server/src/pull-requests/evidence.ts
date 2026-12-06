import type {
  ProofBriefView,
  ProofProvenance,
  PullRequestDraft,
  VerificationReport,
  VisualCapturePair,
} from '@corral/contracts';

export interface PullRequestEvidence {
  proof?: ProofBriefView | null;
  registered: { id: string; name: string }[];
  runsNewestFirst: {
    commandId: string;
    name: string;
    tree: string;
    state: VerificationReport['state'] | null;
    verdict: VerificationReport['verdict'] | null;
  }[];
  decision: {
    goal: string;
    acceptanceCriteria: string[];
    rejectedAlternatives: string[];
  } | null;
}

export function recordedRuns(
  views: readonly {
    commandId: string;
    name: string;
    tree: string;
    report: Pick<VerificationReport, 'state' | 'verdict'> | null;
  }[],
): PullRequestEvidence['runsNewestFirst'] {
  return views.map((view) => ({
    commandId: view.commandId,
    name: view.name,
    tree: view.tree,
    state: view.report?.state ?? null,
    verdict: view.report?.verdict ?? null,
  }));
}

const WORDS: Record<string, string> = {
  pass: 'passed',
  fail: 'failed',
  inconclusive: 'inconclusive',
};

export function testingSection(evidence: PullRequestEvidence | null, headTree: string): string {
  const settled = (evidence?.runsNewestFirst ?? []).filter(
    (run) => run.state === 'completed' && run.verdict !== null && run.verdict in WORDS,
  );
  const names = new Map<string, string>();
  for (const check of evidence?.registered ?? []) names.set(check.id, check.name);
  for (const run of settled) if (!names.has(run.commandId)) names.set(run.commandId, run.name);
  const lines = [...names].map(([id, name]) => {
    const own = settled.filter((run) => run.commandId === id);
    const here = own.find((run) => run.tree === headTree);
    if (here) return `- ${name}: ${WORDS[here.verdict ?? '']}`;
    const last = own[0];
    return last
      ? `- ${name}: not run on this commit (${WORDS[last.verdict ?? '']} on different contents)`
      : `- ${name}: not run`;
  });
  return lines.length
    ? `## Testing\n\nRecorded by Corral for the contents of this commit:\n\n${lines.join('\n')}`
    : '## Testing\n\nNot run';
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

export function withoutRecordedSections(body: string): string {
  return replaceSections(body, ['testing', 'decision', 'proof brief'], '').trim();
}

function sections(body: string) {
  const headings: { start: number; end: number; name: string }[] = [];
  let fence = '';
  let offset = 0;
  for (const line of body.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) fence = '';
      continue;
    }
    if (mark?.[1] && !(mark[1][0] === '`' && mark[2]?.includes('`'))) {
      fence = mark[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,2})[ \t]+(.*)$/.exec(line.trimEnd());
    if (!heading) continue;
    const prev = headings.at(-1);
    if (prev) prev.end = start;
    headings.push({
      start,
      end: body.length,
      name:
        heading[1] === '##'
          ? (heading[2] ?? '')
              .replace(/[ \t]+#+$/, '')
              .trim()
              .toLowerCase()
          : '',
    });
  }
  return headings;
}
function replaceSections(body: string, names: string[], replacement: string) {
  let result = '';
  let cursor = 0;
  let inserted = false;
  for (const heading of sections(body)) {
    if (!names.includes(heading.name)) continue;
    result += body.slice(cursor, heading.start);
    if (!inserted && replacement) result += replacement + (heading.end < body.length ? '\n\n' : '');
    inserted = true;
    cursor = heading.end;
  }
  return result + body.slice(cursor);
}
export const hasProofSection = (body: string) =>
  sections(body).some((h) => h.name === 'proof brief');
export const replaceProofSection = (body: string, text: string) =>
  replaceSections(body, ['proof brief'], text);
export const unverifiedTesting = (body: string) =>
  replaceSections(body, ['testing'], '## Testing\n\nPR head could not be verified.');

export function observedPair(p: VisualCapturePair, baseTree: string | null, headTree: string) {
  return (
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
export function proofSection(brief: Proof, baseTree: string | null, headTree: string) {
  const lines = ['## Proof Brief', ''];
  if (brief.baseTree !== baseTree || brief.headTree !== headTree)
    return [...lines, 'Stale — Proof Brief trees do not match the verified PR comparison.'].join(
      '\n',
    );
  lines.push(`Base ${baseTree} · Head ${headTree}`, '');
  const { criteriaMatrix, checksCompare, visualCompare } = brief;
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
