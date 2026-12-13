import type {
  ChecksCompareBlock,
  CodeFinding,
  CorralDefinition,
  CriteriaMatrixBlock,
  ProofProvenance,
  StructuralPair,
  VerificationReport,
} from '@corral/contracts';
import { MeetingHandoffOrigin } from '@corral/contracts';
import { type RunProjection, revisedMeetingCriteria } from '@corral/core';

type Source = Omit<Extract<ProofProvenance, { kind: 'observed' }>, 'kind'>;
type Report = { name: string; report: VerificationReport | null };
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
    .flatMap(({ name, report: r }) =>
      r?.state === 'completed' && r.endedAt && r.verdict !== 'not_evaluated'
        ? [
            {
              name,
              commandId: r.commandId,
              verificationId: r.verificationId,
              verdict: r.verdict,
              source: {
                sourceKind: 'verification_report' as const,
                tree: r.tree,
                sourceId: r.verificationId,
                recordedAt: r.endedAt,
              },
            },
          ]
        : [],
    )
    .sort((a, b) => b.source.recordedAt.localeCompare(a.source.recordedAt));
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
  for (const r of reports) if (!names.has(r.commandId)) names.set(r.commandId, r.name);
  const side = (id: string, tree: string) => {
    const r = reports.find((r) => r.commandId === id && r.source.tree === tree);
    return r
      ? { verdict: r.verdict, provenance: resolveProvenance(r.verificationId, tree, [r.source]) }
      : { verdict: 'not_run' as const, provenance: notRun };
  };
  const rows: ChecksCompareBlock['rows'] = Array.from(names, ([commandId, name]) => {
    const base = side(commandId, baseTree),
      head = side(commandId, headTree);
    const change =
      head.verdict === 'not_run'
        ? 'not_run'
        : base.verdict === 'not_run'
          ? 'only_on_head'
          : head.verdict === 'fail' && base.verdict === 'pass'
            ? 'newly_failing'
            : base.verdict === 'fail' && head.verdict === 'pass'
              ? 'fixed'
              : 'unchanged';
    return { commandId, name, base, head, change };
  });
  const rank = (c: string) => (c === 'newly_failing' ? 0 : c === 'fixed' ? 1 : 2);
  rows.sort((a, b) => rank(a.change) - rank(b.change));
  const latest = reports.find((r) => r.source.tree === headTree) ?? reports[0];
  return {
    kind: 'checks_compare',
    ...(structural ? { structural } : {}),
    rows,
    provenance: latest
      ? resolveProvenance(latest.verificationId, headTree, [latest.source])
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
type Finding = CriteriaMatrixBlock['rows'][number]['reviewFindings'][number] & {
  criterionId: string;
  counter: boolean;
  refs: string[];
};
export function criteriaMatrix(
  lines: string[],
  findings: Finding[],
  latestVerdict: CriteriaMatrixBlock['latestVerdict'],
  headTree: string,
  views: Report[],
  itemMap: MeetingHandoffOrigin['criteriaItemMap'] = [],
): CriteriaMatrixBlock {
  const checks = settled(views).map(({ source, ...r }) => ({
    ...r,
    provenance: resolveProvenance(r.verificationId, headTree, [source]),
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
      const item = { runId: f.runId, executionId: f.executionId, round: f.round, text: f.text };
      if (f.counter) counterFindings.push(item);
      else reviewFindings.push({ ...item, severity: f.severity });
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
  definition: CorralDefinition,
  startVersion: string,
  readNote: (id: string) => string | null,
  candidates?: ReadonlySet<string>,
) {
  let version = startVersion,
    lines = definition.input.criteria;
  let itemMap = projection.meetingHandoff?.criteriaItemMap ?? [];
  for (const p of Object.values(projection.patches)) {
    const changed = p.after.criteria;
    if (
      p.kind === 'criteria' &&
      p.executionIds.length + p.iterationIds.length > 0 &&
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
  const isAdversary = (execution: ReturnType<typeof authorOf>) => {
    const roleId = execution && projection.tasks[execution.taskId]?.roleId;
    const role = definition.roles.find((r) => r.id === roleId);
    return (
      role?.id === 'adversary' ||
      (role?.origin?.kind === 'preset' && role.origin.presetId === 'adversary')
    );
  };
  const roundOf = (id: string | null) => (id ? (projection.iterations[id]?.no ?? null) : null);
  const seenNotes = new Set<string>();
  let verdict: CriteriaMatrixBlock['latestVerdict'] = null;
  for (const r of Object.values(projection.reviews)) {
    if (r.criteriaVersionId !== version || (candidates && !candidates.has(r.targetVersionId)))
      continue;
    const execution = authorOf(r.reviewVersionId);
    const counter = isAdversary(execution);
    if (!counter) verdict = r.verdict;
    if (!execution) continue;
    for (const issue of r.issues) {
      findings.push({
        runId: projection.runId,
        executionId: execution.executionId,
        round: roundOf(execution.iterationId),
        text: issue.reason,
        severity: issue.severity,
        refs: issue.evidenceRefs,
        criterionId: issue.criterionId,
        counter,
      });
      for (const ref of issue.evidenceRefs) {
        const note = projection.artifacts[ref];
        const author = authorOf(ref);
        const key = issue.criterionId + ':' + ref;
        if (
          !note?.submitted ||
          note.contract !== 'notes' ||
          note.criteriaVersionId !== version ||
          !author ||
          !isAdversary(author) ||
          seenNotes.has(key)
        )
          continue;
        const text = readNote(ref);
        if (!text) continue;
        seenNotes.add(key);
        findings.push({
          criterionId: issue.criterionId,
          text,
          runId: projection.runId,
          executionId: author.executionId,
          round: roundOf(author.iterationId),
          severity: issue.severity,
          counter: true,
          refs: [],
        });
      }
    }
  }
  return { version, lines, findings, verdict, itemMap };
}
