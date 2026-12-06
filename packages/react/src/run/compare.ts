import type { CorralDefinition, ReasoningPolicy, VerificationReport } from '@corral/contracts';
import { type RunProjection, usageTotals } from '@corral/core';

// Roadmap 16: two runs side by side on the figures `corral eval` reports. Unknown stays unknown:
// an unfinished run has no elapsed time.

export type CompareKey =
  | 'status'
  | 'mode'
  | 'models'
  | 'elapsed'
  | 'modelCalls'
  | 'outputTokens'
  | 'executions'
  | 'reviewRounds'
  | 'approvals';

export interface CompareRow {
  key: CompareKey;
  a: string | number | null;
  b: string | number | null;
  differs: boolean;
}

function figures(p: RunProjection): Record<CompareKey, string | number | null> {
  const usage = usageTotals(p);
  const elapsed =
    p.startedAt && p.endedAt ? Math.max(0, Date.parse(p.endedAt) - Date.parse(p.startedAt)) : null;
  return {
    status: p.status,
    mode: p.mode,
    models:
      Object.values(p.modelProfiles ?? {})
        .map((m) =>
          m.provider && m.modelId ? `${m.profile}: ${m.provider}/${m.modelId}` : `${m.profile}: —`,
        )
        .sort()
        .join(', ') || null,
    elapsed,
    modelCalls: usage.requests,
    outputTokens: usage.outputTokens,
    executions: p.executionOrder.length,
    reviewRounds: Object.keys(p.iterations).length,
    // Decisions the person made: the runtime's closings and allow-for-run passes are not theirs.
    approvals: Object.values(p.approvals).filter((a) => a.resolvedBy === 'person').length,
  };
}

export function compareRuns(a: RunProjection, b: RunProjection): CompareRow[] {
  const fa = figures(a);
  const fb = figures(b);
  return (Object.keys(fa) as CompareKey[]).map((key) => ({
    key,
    a: fa[key],
    b: fb[key],
    differs: fa[key] !== fb[key],
  }));
}

export type CheckVerdict = 'pass' | 'fail' | 'inconclusive' | 'none';
export interface RunCheckLine {
  id: string;
  name: string;
  verdict: CheckVerdict;
}

export function runCheckLines(
  registered: readonly { id: string; name: string }[],
  recordsNewestFirst: readonly {
    commandId: string;
    name: string;
    tree: string;
    report?: Pick<VerificationReport, 'state' | 'verdict'> | null;
  }[],
  endTree: string,
): RunCheckLine[] {
  const here = recordsNewestFirst.filter(
    (record) =>
      record.tree === endTree &&
      record.report?.state === 'completed' &&
      record.report.verdict !== 'not_evaluated',
  );
  const names = new Map(registered.map((check) => [check.id, check.name]));
  for (const record of here)
    if (!names.has(record.commandId)) names.set(record.commandId, record.name);
  return [...names].map(([id, name]) => ({
    id,
    name,
    verdict:
      (here.find((record) => record.commandId === id)?.report?.verdict as
        | Exclude<CheckVerdict, 'none'>
        | undefined) ?? 'none',
  }));
}

export interface DefinitionDifference {
  roleId: string;
  role: string;
  instructions?: { before: string; after: string };
  model?: { before: string; after: string };
  reasoning?: { before: ReasoningPolicy | null; after: ReasoningPolicy | null };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const withoutNamed = (definition: CorralDefinition) => ({
  ...definition,
  sourceTeam: null,
  roles: definition.roles.map((role) => ({
    ...role,
    prompt: '',
    modelProfile: '',
    reasoning: null,
  })),
});

export function definitionDifferences(
  before: CorralDefinition,
  after: CorralDefinition,
): { roles: DefinitionDifference[]; other: boolean } {
  const roles = before.roles.flatMap((was) => {
    const now = after.roles.find((role) => role.id === was.id);
    if (!now) return [];
    const difference: DefinitionDifference = { roleId: was.id, role: now.name };
    if (was.prompt !== now.prompt)
      difference.instructions = { before: was.prompt, after: now.prompt };
    if (was.modelProfile !== now.modelProfile)
      difference.model = { before: was.modelProfile, after: now.modelProfile };
    if (!same(was.reasoning, now.reasoning))
      difference.reasoning = { before: was.reasoning ?? null, after: now.reasoning ?? null };
    return difference.instructions || difference.model || difference.reasoning ? [difference] : [];
  });
  return { roles, other: !same(withoutNamed(before), withoutNamed(after)) };
}

export interface ForkShape {
  at: string;
  carried: string[];
  after: string[];
  filesFromThen: boolean;
}

export function forkShape(fork: RunProjection, definition: CorralDefinition): ForkShape | null {
  const from = fork.forkedFrom;
  if (!from) return null;
  const step = (nodeId: string) => {
    const node = definition.nodes.find((item) => item.id === nodeId);
    return (
      !!node &&
      !node.parentId &&
      (node.type === 'agent'
        ? node.invocation === 'scheduled'
        : node.type === 'loop' || node.type === 'team')
    );
  };
  const ran = fork.executionOrder.map((id) => fork.executions[id]?.nodeId ?? '');
  return {
    at: from.nodeId,
    carried: from.carried.map((item) => item.nodeId),
    after: [...new Set(ran)].filter((nodeId) => nodeId !== from.nodeId && step(nodeId)),
    filesFromThen: !!from.files,
  };
}
