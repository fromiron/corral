import type {
  CheckQueueReason,
  ComparisonExternalAgent,
  RunResultBundle,
  RunUsage,
  VerificationReport,
} from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import {
  type RunProjection,
  summarizeChecks,
  type UnconfirmedCheck,
  usageTotals,
} from '@corral/core';
import { estimateRunCost, type ModelPrices } from './cost.ts';

export function comparisonSlots<T extends { projection: RunProjection }>(
  runs: readonly T[],
  picked: readonly string[],
): T[] {
  const [a, b] = runs;
  if (runs.length === 2 && a && b) {
    const { branchedFrom } = a.projection;
    const origin = branchedFrom?.artifactVersionId === null ? branchedFrom.runId : undefined;
    return origin === b.projection.runId ? [b, a] : [a, b];
  }
  return picked.flatMap((id) => runs.find((run) => run.projection.runId === id) ?? []);
}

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
  | 'revisions'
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
    revisions: Math.max(0, p.round - 1),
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

export type CheckVerdict = 'pass' | 'fail' | 'inconclusive' | 'none' | 'waiting';
export interface RunCheckLine {
  id: string;
  name: string;
  verdict: CheckVerdict;
  unconfirmed?: UnconfirmedCheck;
  advisory?: 'already_failing' | 'baseline_unavailable';
}

export function runCheckLines(
  registered: readonly { id: string; name: string }[],
  recordsNewestFirst: readonly {
    commandId: string;
    name: string;
    tree: string;
    report?: Pick<VerificationReport, 'state' | 'verdict' | 'reason'> | null;
  }[],
  endTree: string,
): RunCheckLine[] {
  const here = recordsNewestFirst.filter(
    (record) =>
      record.tree === endTree &&
      (record.report?.state === 'error' ||
        (record.report?.state === 'completed' && record.report.verdict !== 'not_evaluated')),
  );
  const names = new Map(registered.map((check) => [check.id, check.name]));
  for (const record of here)
    if (!names.has(record.commandId)) names.set(record.commandId, record.name);
  return [...names].map(([id, name]) => {
    const report = here.find((record) => record.commandId === id)?.report;
    if (!report) return { id, name, verdict: 'none' };
    const { state, verdict, reason } = report;
    if (!reason && state === 'completed' && (verdict === 'pass' || verdict === 'fail'))
      return { id, name, verdict };
    return {
      id,
      name,
      verdict: 'inconclusive',
      unconfirmed: {
        commandId: id,
        name,
        reason: reason ?? (state === 'error' ? 'error' : 'inconclusive'),
      },
    };
  });
}

function settings(snapshot: RunSnapshot) {
  const { main } = snapshot;
  return {
    prompt: main.prompt,
    criteria: snapshot.input.criteria,
    checks: snapshot.checks?.checkIds ?? [],
    independentReview: Boolean(snapshot.reviewer),
    model: main.modelProfile,
    reasoning: main.reasoning ?? null,
    other: {
      skills: main.skills,
      harness: main.harness,
      tools: main.allowedWorkTools,
      mcp: main.mcpTools,
      collaboration: main.allowedCollaborationTools,
      limits: snapshot.limits,
      advisor: snapshot.advisor,
      reviewer: snapshot.reviewer,
      externalAgent: main.externalAgentId,
      externalConfig: main.externalAgentConfig,
    },
  };
}

type Settings = ReturnType<typeof settings>;
type Difference = {
  [K in keyof Settings]: { field: K; before: Settings[K]; after: Settings[K] };
}[keyof Settings];

export function snapshotDifferences(before: RunSnapshot, after: RunSnapshot): Difference[] {
  const a = settings(before);
  const b = settings(after);
  return (Object.keys(a) as (keyof Settings)[])
    .filter((field) => JSON.stringify(a[field]) !== JSON.stringify(b[field]))
    .map((field) => ({ field, before: a[field], after: b[field] }) as Difference);
}

export interface AttemptStanding {
  status: string | null;
  ownerUnconfirmed?: boolean | undefined;
}

const UNSETTLED = new Set(['failed', 'cancelled', 'interrupted']);

export const needsAttention = (attempt: AttemptStanding) =>
  attempt.status === null || UNSETTLED.has(attempt.status) || !!attempt.ownerUnconfirmed;

export function attemptOrder<T extends AttemptStanding>(attempts: readonly T[]): T[] {
  return [...attempts.filter(needsAttention), ...attempts.filter((item) => !needsAttention(item))];
}

export function foundAttempts<T extends AttemptStanding & { text: string }>(
  attempts: readonly T[],
  query: string,
): T[] {
  const wanted = query.trim().toLowerCase();
  return wanted
    ? attempts.filter((item) => needsAttention(item) || item.text.toLowerCase().includes(wanted))
    : [...attempts];
}

export interface AttemptRepeat {
  index: number;
  total: number;
}

export function attemptRepeats(models: readonly (string | null)[]): (AttemptRepeat | null)[] {
  const totals = new Map<string, number>();
  for (const model of models) if (model) totals.set(model, (totals.get(model) ?? 0) + 1);
  const seen = new Map<string, number>();
  return models.map((model) => {
    const total = model ? (totals.get(model) ?? 0) : 0;
    if (!model || total < 2) return null;
    const index = (seen.get(model) ?? 0) + 1;
    seen.set(model, index);
    return { index, total };
  });
}

export function attemptUsage(projection: RunProjection): RunUsage {
  const { requests, outputTokens, unknown } = usageTotals(projection);
  return { requests, outputTokens, unknown };
}

export function externalAttemptUsage(projection: RunProjection): RunUsage | null {
  return Object.values(projection.usage).some(
    (record) => record.kind === 'external_acp' && record.outputTokens !== null,
  )
    ? attemptUsage(projection)
    : null;
}

type ExternalCompareModel = Pick<ComparisonExternalAgent, 'agentId' | 'modelId'> &
  Partial<Pick<ComparisonExternalAgent, 'name' | 'preset'>>;

export function externalAttemptModel(models: readonly ExternalCompareModel[]) {
  const names = models.map(({ name, modelId, preset }) => {
    const driver =
      preset === 'codex-acp'
        ? 'Codex ACP'
        : preset === 'claude-code-acp'
          ? 'Claude Code ACP'
          : 'ACP';
    return [...new Set([modelId, name, driver])].filter(Boolean).join(' · ');
  });
  const choices = models.map(({ agentId, modelId }) => JSON.stringify([agentId, modelId]));
  return {
    name: [...new Set(names)].join(', '),
    key: JSON.stringify(['acp', ...new Set(choices.sort())]),
  };
}

export function tokensLabel(
  usage: RunUsage,
  say: {
    number: (value: number) => string;
    atLeast: (values: { total: number; unknown: number }) => string;
  },
): string {
  return usage.unknown > 0
    ? say.atLeast({ total: usage.outputTokens, unknown: usage.unknown })
    : say.number(usage.outputTokens);
}

export type AttemptCheck = {
  unconfirmed?: UnconfirmedCheck[];
  advised?: { name: string; advisory: 'already_failing' | 'baseline_unavailable' }[];
} & (
  | { kind: 'counts'; passed: number; failed: string[]; total: number }
  | { kind: 'waiting' }
  | { kind: 'not_checked' }
  | { kind: 'no_record' }
  | { kind: 'skipped'; reason: CheckQueueReason | null }
);

type CheckSource = {
  changes: Pick<RunResultBundle['changes'], 'kind'> & { reason?: string };
  checks: readonly Pick<
    RunResultBundle['checks'][number],
    | 'commandId'
    | 'name'
    | 'state'
    | 'verdict'
    | 'reason'
    | 'matchesFinalTree'
    | 'matchesQueue'
    | 'advisory'
  >[];
  checkQueue: readonly RunResultBundle['checkQueue'][number][];
};

export function attemptChecks(bundle: CheckSource | null, live: boolean): AttemptCheck {
  if (!bundle) return { kind: live ? 'waiting' : 'no_record' };
  const { passed, failed, advised, pending, unconfirmed } = summarizeChecks(
    bundle.checks,
    bundle.checkQueue,
  );
  const notes = {
    ...(advised.length ? { advised } : {}),
    ...(unconfirmed.length ? { unconfirmed } : {}),
  };
  if (pending.length) return { kind: 'waiting', ...notes };
  const total = passed.length + failed.length;
  if (total)
    return {
      kind: 'counts',
      passed: passed.length,
      failed: failed.map((check) => check.name),
      total,
      ...notes,
    };
  const skipped = bundle.checkQueue.find((entry) => entry.state === 'skipped');
  if (skipped) return { kind: 'skipped', reason: skipped.reason, ...notes };
  return {
    ...notes,
    kind:
      bundle.changes.kind === 'unavailable' && bundle.changes.reason !== 'no_workspace'
        ? 'no_record'
        : 'not_checked',
  };
}

export type AttemptClaims =
  | {
      kind: 'counts';
      backed: number;
      unbacked: number;
      contradicted: number;
      notCheckable: number;
      cites: string[];
    }
  | { kind: 'empty' | 'missing' | 'unavailable' | 'not_offered' };

export function attemptClaims(
  bundle: Pick<RunResultBundle, 'claimReport' | 'claims'>,
): AttemptClaims {
  if (bundle.claimReport !== 'present') return { kind: bundle.claimReport };
  if (!bundle.claims.length) return { kind: 'empty' };
  const count = (status: RunResultBundle['claims'][number]['status']) =>
    bundle.claims.filter((claim) => claim.status === status).length;
  return {
    kind: 'counts',
    backed: count('backed'),
    unbacked: count('unbacked'),
    contradicted: count('contradicted'),
    notCheckable: count('not_checkable'),
    cites: [
      ...new Set(
        bundle.claims.flatMap((claim) =>
          claim.cites.flatMap((cite) => (cite.evidenceName ? [cite.evidenceName] : [])),
        ),
      ),
    ],
  };
}

export interface AttemptFiles {
  count: number;
  additions: number | null;
  deletions: number | null;
}

export function attemptFiles(changes: RunResultBundle['changes']): AttemptFiles | null {
  if (changes.kind === 'unavailable') return null;
  return {
    count: changes.files.length,
    additions: changes.files.reduce((sum, item) => sum + (item.additions ?? 0), 0),
    deletions: changes.files.reduce((sum, item) => sum + (item.deletions ?? 0), 0),
  };
}

export type AttemptCostBasis = 'reported' | 'estimated' | 'subscription' | 'simulated' | 'unknown';

export interface AttemptCost {
  basis: AttemptCostBasis;
  usd: number | null;
}

export function attemptCost(projection: RunProjection, prices?: ModelPrices): AttemptCost {
  const reported = Object.values(projection.usage).flatMap((record) =>
    'costMicros' in record && typeof record.costMicros === 'number' ? [record.costMicros] : [],
  );
  const reportedUsd = reported.reduce((sum, micros) => sum + micros, 0) / 1_000_000;
  const estimate = prices ? estimateRunCost(projection, prices) : null;
  if (estimate && estimate.pricedCalls > 0)
    return { basis: 'estimated', usd: estimate.usd + reportedUsd };
  if (reported.length) return { basis: 'reported', usd: reportedUsd };
  if (estimate && estimate.subscriptionCalls > 0) return { basis: 'subscription', usd: null };
  if (estimate?.simulated && estimate.unknownCalls === 0) return { basis: 'simulated', usd: null };
  return { basis: 'unknown', usd: null };
}

export function checkLinesOf(
  registered: readonly { id: string; name: string }[],
  bundle: Pick<RunResultBundle, 'changes' | 'checks' | 'checkQueue'>,
): RunCheckLine[] | null {
  if (bundle.changes.kind !== 'snapshot') return null;
  const { passed, failed, advised, pending, unconfirmed } = summarizeChecks(
    bundle.checks,
    bundle.checkQueue,
  );
  const lines = new Map<string, RunCheckLine>(
    registered.map(({ id, name }) => [id, { id, name, verdict: 'none' }]),
  );
  for (const check of [...passed, ...failed, ...advised]) {
    const id = check.commandId;
    const name = check.name || lines.get(id)?.name || id;
    const { advisory } = check;
    lines.set(id, {
      id,
      name,
      verdict: check.verdict === 'pass' ? 'pass' : 'fail',
      ...(advisory && advisory !== 'unavailable' ? { advisory } : {}),
    });
  }
  for (const id of pending) {
    const name =
      bundle.checkQueue.findLast((entry) => entry.commandId === id && entry.state !== 'skipped')
        ?.name ||
      bundle.checks.findLast(
        (check) => check.commandId === id && check.matchesFinalTree && check.matchesQueue !== false,
      )?.name ||
      lines.get(id)?.name ||
      id;
    lines.set(id, { id, name, verdict: 'waiting' });
  }
  for (const check of unconfirmed) {
    const id = check.commandId;
    lines.set(id, { id, name: check.name, verdict: 'inconclusive', unconfirmed: check });
  }
  return [...lines.values()];
}
