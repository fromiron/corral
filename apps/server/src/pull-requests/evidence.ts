import {
  type CheckQueueEntry,
  type Fact,
  hasProofBriefHeading,
  type ProofBriefView,
  type ProofProvenance,
  PrProofBrief,
  type PrTesting,
  type PullRequestDraft,
  pullRequestSections,
  shownCriteria,
  type VerificationReport,
  type VisualCapturePair,
} from '@corral/contracts';
import {
  locatePrBlock,
  neutralizePrMarkers,
  renderPrProofSection,
  shareableVisuals,
  verificationReason,
} from '@corral/core';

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
    verificationId?: string;
    reason?: VerificationReport['reason'];
    state: VerificationReport['state'] | null;
    verdict: VerificationReport['verdict'] | null;
  }[];
}

export function recordedRuns(
  views: readonly {
    commandId: string;
    name: string;
    tree: string;
    report: VerificationReport | null;
  }[],
): RecordedChecks['runsNewestFirst'] {
  return views.map((view) => ({
    commandId: view.commandId,
    name: view.name,
    tree: view.tree,
    verificationId: view.report?.verificationId,
    reason: view.report ? verificationReason(view.report) : undefined,
    state: view.report?.state ?? null,
    verdict: view.report?.verdict ?? null,
  }));
}

type CheckRun = RecordedChecks['runsNewestFirst'][number];
const QUEUE_VERDICT = { waiting: 'queued', running: 'running', skipped: 'skipped' } as const;
function settledVerdict(run?: CheckRun) {
  if (run?.state === 'error') return 'inconclusive';
  if (run?.state !== 'completed') return null;
  if (run.reason) return 'inconclusive';
  return run.verdict === 'pass' ? 'passed' : run.verdict === 'fail' ? 'failed' : 'inconclusive';
}

export function recordedTesting(
  records: RecordedChecks,
  headTree: string,
  queue: readonly CheckQueueEntry[] = [],
  limit = Infinity,
): PrTesting {
  const names = new Map<string, string>();
  for (const check of records.registered) names.set(check.id, check.name);
  for (const run of records.runsNewestFirst)
    if (!names.has(run.commandId)) names.set(run.commandId, run.name);
  for (const entry of queue)
    if (!names.has(entry.commandId)) names.set(entry.commandId, entry.name);
  return {
    tree: headTree,
    checks: [...names].slice(0, limit).flatMap(([id, name]): PrTesting['checks'] => {
      const label = name.trim().slice(0, 500);
      if (!label) return [];
      const own = records.runsNewestFirst.filter(
        (run) => run.commandId === id && run.state !== 'cancelled',
      );
      const here = own.find((run) => run.tree === headTree && settledVerdict(run));
      const elsewhere = settledVerdict(
        own.find((run) => run.tree !== headTree && settledVerdict(run)),
      );
      const verdict = settledVerdict(here);
      if (verdict)
        return [
          {
            label,
            verdict,
            elsewhere: null,
            ...(verdict === 'inconclusive' && here?.verificationId
              ? { verificationId: here.verificationId }
              : {}),
            ...(here?.reason ? { reason: here.reason } : {}),
          },
        ];
      const queued = queue.findLast((entry) => entry.commandId === id);
      if (queued) return [{ label, verdict: QUEUE_VERDICT[queued.state], elsewhere }];
      const active = own.find((run) => run.tree === headTree);
      if (active && (active.state === null || active.state === 'running'))
        return [{ label, verdict: 'running', elsewhere }];
      if (active?.state === 'queued') return [{ label, verdict: 'queued', elsewhere }];
      return [{ label, verdict: 'not_run', elsewhere }];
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
    !p.previousStateUnavailable &&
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
export function proofCheck(
  row: Proof['checksCompare']['rows'][number],
  baseTree: string,
  headTree: string,
): PrProofBrief['checks'][number] {
  const side = (s: typeof row.head, tree: string) =>
    s.verdict === 'not_run'
      ? ('not_run' as const)
      : s.provenance.kind === 'observed' && s.provenance.tree === tree
        ? s.verdict
        : ('stale' as const);
  const reportId = (s: typeof row.head, tree: string) =>
    s.provenance.kind === 'observed' &&
    s.provenance.tree === tree &&
    s.provenance.sourceKind === 'verification_report'
      ? s.provenance.sourceId
      : undefined;
  const baseVerificationId = reportId(row.base, baseTree);
  const headVerificationId = reportId(row.head, headTree);
  return {
    label: row.name.trim().slice(0, 500),
    base: side(row.base, baseTree),
    head: side(row.head, headTree),
    change: row.change,
    ...(row.comparisonReason ? { comparisonReason: row.comparisonReason } : {}),
    ...(row.base.reason ? { baseReason: row.base.reason } : {}),
    ...(row.head.reason ? { headReason: row.head.reason } : {}),
    ...(baseVerificationId ? { baseVerificationId } : {}),
    ...(headVerificationId ? { headVerificationId } : {}),
  };
}

export const CHECKS_KEPT = 200;

const status = (provenance: ProofProvenance, tree: string) =>
  provenance.kind === 'unavailable'
    ? { kind: provenance.kind, reason: provenance.reason }
    : provenance.kind === 'observed' && provenance.tree !== tree
      ? { kind: 'stale' as const }
      : { kind: provenance.kind };

export function proofBriefFact(view: Proof | null): Fact<PrProofBrief> {
  if (!view) return { state: 'missing', reason: 'not_recorded' };
  const { baseTree, headTree, criteriaMatrix, checksCompare } = view;
  const visualCompare = shareableVisuals(view.visualCompare);
  const count = (key: 'reviewFindings' | 'counterFindings') =>
    criteriaMatrix.rows.reduce((sum, row) => sum + row[key].length, 0);
  const parsed = PrProofBrief.safeParse({
    brief: { baseTree, headTree },
    comparison: { baseTree, headTree },
    criteria: {
      count: shownCriteria(criteriaMatrix.rows).length,
      reviewFindings: count('reviewFindings'),
      counterFindings: count('counterFindings'),
      status: status(criteriaMatrix.provenance, headTree),
    },
    checks: proofRows(checksCompare.rows, baseTree, headTree),
    visual: {
      status: status(visualCompare.provenance, headTree),
      scenarios: (visualCompare.scenarioStatuses ?? []).map((scenario) => ({
        scenarioId: scenario.scenarioId,
        status: status(scenario.provenance, headTree),
      })),
      pairs: visualCompare.pairs.map((pair) => ({
        scenarioId: pair.scenarioId,
        scenarioRevision: pair.scenarioRevision,
        width: pair.viewport.width,
        height: pair.viewport.height,
        theme: pair.theme,
        observed: observedPair(pair, baseTree, headTree),
      })),
    },
    captures: null,
  });
  return parsed.success
    ? { state: 'ready', value: parsed.data }
    : { state: 'missing', reason: 'unavailable' };
}

export function proofRows(
  rows: ProofBriefView['checksCompare']['rows'],
  baseTree: string,
  headTree: string,
) {
  return rows
    .slice(0, CHECKS_KEPT)
    .map((row) => proofCheck(row, baseTree, headTree))
    .filter((row) => row.label);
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
  return renderPrProofSection(proofBriefFact(brief));
}
