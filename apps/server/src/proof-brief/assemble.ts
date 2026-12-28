import type {
  ChecksCompareBlock,
  CodeFinding,
  CriteriaMatrixBlock,
  ProofProvenance,
  RunInput,
  StructuralPair,
  VerificationReport,
  WorkRequest,
} from '@corral/contracts';
import { MeetingHandoffOrigin } from '@corral/contracts';
import {
  comparableVerifications,
  type RunProjection,
  reviewForRun,
  revisedMeetingCriteria,
  verificationReason,
} from '@corral/core';

type Source = Omit<Extract<ProofProvenance, { kind: 'observed' }>, 'kind'>;
type Report = { name: string; report: VerificationReport | null; commandKey?: string };
export const notRun = { kind: 'unavailable', reason: 'not_run' } as const;
export function resolveProvenance(
  id: string,
  tree: string,
  sources: readonly Source[],
): ProofProvenance {
  const record = sources.find((s) => s.sourceId === id);
  if (!record) return { kind: 'agent_summary' };
  const { tree: recordedTree, ...source } = record;
  return tree === recordedTree
    ? { ...source, kind: 'observed', tree }
    : { ...source, kind: 'stale', recordedTree, currentTree: tree };
}
function settled(views: Report[]) {
  return views
    .flatMap((view) => {
      const { report } = view;
      if (!report?.endedAt || (report.state !== 'completed' && report.state !== 'error')) return [];
      const reason = verificationReason(report);
      const verdict =
        report.state === 'completed' &&
        !reason &&
        (report.verdict === 'pass' || report.verdict === 'fail')
          ? report.verdict
          : ('inconclusive' as const);
      return [
        {
          ...view,
          report,
          check: {
            name: view.name,
            commandId: report.commandId,
            verificationId: report.verificationId,
            verdict,
            ...(reason ? { reason } : {}),
          },
          source: {
            sourceKind: 'verification_report' as const,
            tree: report.tree,
            sourceId: report.verificationId,
            recordedAt: report.endedAt,
          },
        },
      ];
    })
    .sort((a, b) =>
      (b.report.startedAt ?? b.source.recordedAt).localeCompare(
        a.report.startedAt ?? a.source.recordedAt,
      ),
    );
}
function compareFindings(pair: StructuralPair) {
  const { base, head } = pair;
  if ([base, head].some((scan) => scan.verdict === 'inconclusive' || scan.errors > 0)) return null;
  const remaining = [...base.findings];
  const added: CodeFinding[] = [],
    existing: CodeFinding[] = [];
  for (const finding of head.findings) {
    const index = remaining.findIndex(
      (old) =>
        old.fingerprint === finding.fingerprint &&
        old.ruleId === finding.ruleId &&
        old.file === finding.file,
    );
    if (index < 0) added.push(finding);
    else {
      remaining.splice(index, 1);
      existing.push(finding);
    }
  }
  return { added, existing, resolved: remaining };
}
export function checksCompare(
  baseTree: string,
  headTree: string,
  registered: { id: string; name: string }[],
  views: Report[],
  pair?: StructuralPair,
): ChecksCompareBlock {
  const structural =
    pair?.baseTree === baseTree && pair.headTree === headTree
      ? { ...pair, changes: compareFindings(pair) }
      : undefined;
  const reports = settled(views);
  const names = new Map(registered.map((c) => [c.id, c.name]));
  for (const { check } of reports)
    if (!names.has(check.commandId)) names.set(check.commandId, check.name);
  const side = (entry: (typeof reports)[number] | undefined) => {
    if (!entry) return { verdict: 'not_run' as const, provenance: notRun };
    const { check, source } = entry;
    return {
      verdict: check.verdict,
      ...(check.reason ? { reason: check.reason } : {}),
      provenance: resolveProvenance(check.verificationId, source.tree, [source]),
    };
  };
  const rows: ChecksCompareBlock['rows'] = Array.from(names, ([commandId, name]) => {
    const latest = (tree: string) =>
      reports.find((entry) => entry.check.commandId === commandId && entry.source.tree === tree);
    const before = latest(baseTree),
      after = latest(headTree);
    const base = side(before),
      head = side(after);
    const row = { commandId, name, base, head };
    if (!after) return { ...row, change: 'not_run' };
    if (head.verdict === 'inconclusive' || base.verdict === 'inconclusive')
      return { ...row, change: 'comparison_unavailable' };
    if (!before) return { ...row, change: 'only_on_head' };
    if (!comparableVerifications(before, after))
      return {
        ...row,
        change: 'comparison_unavailable',
        comparisonReason: 'configuration_changed',
      };
    if (head.verdict === base.verdict) return { ...row, change: 'unchanged' };
    return { ...row, change: head.verdict === 'fail' ? 'newly_failing' : 'fixed' };
  });
  const rank = (c: string) => (c === 'newly_failing' ? 0 : c === 'fixed' ? 1 : 2);
  rows.sort((a, b) => rank(a.change) - rank(b.change));
  const latest = reports.find((r) => r.source.tree === headTree) ?? reports[0];
  return {
    kind: 'checks_compare',
    ...(structural ? { structural } : {}),
    rows,
    provenance: latest
      ? resolveProvenance(latest.check.verificationId, headTree, [latest.source])
      : structural
        ? {
            kind: 'observed',
            sourceKind: 'structural_scan',
            sourceId: structural.sourceId,
            recordedAt: structural.recordedAt,
            tree: headTree,
          }
        : notRun,
  };
}
type Row = CriteriaMatrixBlock['rows'][number];
type Finding = { criterionId: string; refs: string[] } & (
  | ({ counter: false } & Row['reviewFindings'][number])
  | ({ counter: true } & Row['counterFindings'][number])
);
export function criteriaMatrix(
  lines: string[],
  findings: Finding[],
  latestVerdict: CriteriaMatrixBlock['latestVerdict'],
  headTree: string,
  views: Report[],
  itemMap: MeetingHandoffOrigin['criteriaItemMap'] = [],
  defaultCriteria = false,
): CriteriaMatrixBlock {
  const checks = settled(views).map(({ source, check }) => ({
    ...check,
    provenance: resolveProvenance(check.verificationId, headTree, [source]),
  }));
  const linked = new Set<string>();
  const numbered = lines.every((line) => !line.includes('\n'));
  const rows = lines.map((text, i) => {
    const found = findings.filter((f) => numbered && f.criterionId === 'c' + (i + 1));
    const ids = new Set(found.flatMap((f) => f.refs));
    const linkedChecks = checks.filter((c) => ids.has(c.verificationId));
    for (const c of linkedChecks) linked.add(c.verificationId);
    const reviewFindings = [],
      counterFindings = [];
    for (const f of found) {
      const item = { runId: f.runId, round: f.round, text: f.text };
      if (f.counter) counterFindings.push({ ...item, executionId: f.executionId });
      else
        reviewFindings.push({
          ...item,
          attemptId: f.attemptId,
          artifactVersionId: f.artifactVersionId,
          severity: f.severity,
        });
    }
    const source = itemMap.find((m) => m.position === i + 1);
    return {
      ...(source
        ? {
            meetingItemId: source.itemId,
            ...(source.dissentCardIds ? { meetingDissentCardIds: source.dissentCardIds } : {}),
          }
        : {}),
      index: i + 1,
      text,
      ...(defaultCriteria ? { isDefault: true as const } : {}),
      reviewFindings,
      counterFindings,
      linkedChecks,
    };
  });
  return {
    kind: 'criteria_matrix',
    rows,
    latestVerdict,
    unlinkedChecks: checks.filter((c) => !linked.has(c.verificationId)),
    provenance:
      latestVerdict || findings.length
        ? { kind: 'agent_summary' }
        : (checks.find((c) => c.provenance.kind === 'observed')?.provenance ??
          checks[0]?.provenance ??
          notRun),
  };
}

export function reviewInputs(
  projection: RunProjection,
  input: RunInput,
  startVersion: string,
  readNote: (id: string) => string | null,
  work?: WorkRequest | null,
) {
  let version = startVersion,
    lines = input.criteria;
  let itemMap = projection.meetingHandoff?.criteriaItemMap ?? [];
  for (const p of Object.values(projection.patches)) {
    const changed = p.after.criteria;
    if (
      p.kind === 'criteria' &&
      typeof p.after.criteriaVersionId === 'string' &&
      Array.isArray(changed) &&
      changed.every((s): s is string => typeof s === 'string')
    ) {
      version = p.after.criteriaVersionId;
      const recorded = MeetingHandoffOrigin.shape.criteriaItemMap.safeParse(
        p.after.criteriaItemMap,
      );
      itemMap =
        recorded.success && recorded.data
          ? recorded.data
          : (revisedMeetingCriteria(itemMap, lines, changed) ?? []);
      lines = changed;
    }
  }
  const findings: Finding[] = [];
  const authorOf = (id: string) => {
    const author = projection.artifacts[id]?.authorExecutionId;
    return author ? projection.executions[author] : undefined;
  };
  const seenNotes = new Set<string>();
  const review = reviewForRun(projection, work);
  const verdict = review?.verdict ?? null;
  if (review) {
    for (const issue of review.findings) {
      const criterionId = 'c' + issue.criterion;
      findings.push({
        runId: projection.runId,
        attemptId: review.attemptId,
        artifactVersionId: review.artifactVersionId,
        round: projection.round,
        text: issue.issue,
        severity: review.verdict === 'revise' ? 'required' : 'advisory',
        refs: issue.evidenceRefs,
        criterionId,
        counter: false,
      });
      for (const ref of issue.evidenceRefs) {
        const note = projection.artifacts[ref];
        const author = authorOf(ref);
        const key = criterionId + ':' + ref;
        if (
          !note?.submitted ||
          !['text', 'notes'].includes(note.contract) ||
          note.criteriaVersionId !== version ||
          !author ||
          author.purpose !== 'inspect' ||
          seenNotes.has(key)
        )
          continue;
        const text = readNote(ref);
        if (!text) continue;
        seenNotes.add(key);
        findings.push({
          criterionId,
          text,
          runId: projection.runId,
          executionId: author.executionId,
          round: projection.round,
          counter: true,
          refs: [],
        });
      }
    }
  }
  return {
    version,
    lines,
    findings,
    verdict,
    itemMap,
    review,
    defaultCriteria: input.defaultCriteria === true && version === startVersion,
  };
}
