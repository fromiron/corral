import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../packages/contracts/src/canonical-json.ts';
import {
  type EvalExpectation,
  EvalSuiteDocument,
} from '../../packages/contracts/src/evaluation.ts';
import { ModelAttempt } from '../../packages/contracts/src/model-requests.ts';
import type { EvalReport } from '../../packages/core/src/evaluation.ts';
import type { StoredRun } from '../../packages/core/src/store/run-store.ts';
import { type Db, openReadOnlyDatabase } from '../../packages/storage-sqlite/src/database.ts';
import { SqliteRunStore } from '../../packages/storage-sqlite/src/run-store.ts';

type Case = EvalReport['results'][number];
type Input = { db: Db; suite: EvalSuiteDocument; report: EvalReport };
type Variant = EvalSuiteDocument['variants'][number];
type Pin = (key: string, value: unknown) => void;

class InvalidEvidence extends Error {}
function requireEvidence(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InvalidEvidence(message);
}
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const sum = (values: (number | null)[]) => {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return Number.isFinite(total) ? Number(total.toPrecision(15)) : null;
};

function readAttempts(db: Db, results: Case[]) {
  const byRun = new Map<string, ModelAttempt[]>();
  const query = db.prepare<[string], { attempt_id: string; record_json: string }>(`
    SELECT attempt_id,record_json FROM model_attempts
    WHERE json_extract(record_json,'$.intent.owner.runId') IN
      (SELECT id FROM runs WHERE request_id IN (SELECT value FROM json_each(?)))
    ORDER BY rowid`);
  for (const row of query.iterate(JSON.stringify(results.map((r) => r.requestId)))) {
    const attempt = ModelAttempt.parse(JSON.parse(row.record_json));
    const runId = attempt.intent.owner.runId;
    requireEvidence(
      runId && attempt.attemptId === row.attempt_id,
      'Invalid model attempt identity.',
    );
    const attempts = byRun.get(runId) ?? [];
    attempts.push(attempt);
    byRun.set(runId, attempts);
  }
  return byRun;
}

function matches(output: string, expected: EvalExpectation) {
  if (expected.kind === 'exact') return output === expected.text;
  if (expected.kind === 'includes') return expected.all.every((part) => output.includes(part));
  try {
    return canonicalJson(JSON.parse(output)) === canonicalJson(expected.value);
  } catch {
    return false;
  }
}

function verifiedAnswer(row: Case, expected: EvalExpectation | undefined) {
  if (!expected || !row.quality) return false;
  const correct =
    row.status === 'succeeded' && typeof row.output === 'string' && matches(row.output, expected);
  requireEvidence(
    row.quality.finalCorrect === correct &&
      row.quality.falsePass === (row.status === 'succeeded' && !correct),
    'Final answer differs from the evaluation expectation or recorded verdict.',
  );
  return correct && row.needsUser === false;
}

type Evidence = { row: Case; verified: boolean; attempts: ModelAttempt[]; complete: boolean };

function aggregate(cases: Evidence[]) {
  const verified = cases.filter((c) => c.verified).length;
  const attempts = cases.flatMap((c) => c.attempts);
  const complete = cases.every((c) => c.complete) && attempts.length > 0;
  const costs = attempts.map(({ usage }) =>
    usage.costStatus === 'reported' || usage.costStatus === 'estimated' ? usage.costUsd : null,
  );
  const tokens = attempts.map(({ usage: u }) =>
    u.source === 'reported' && u.inputTokens !== null && u.outputTokens !== null
      ? u.inputTokens + u.outputTokens
      : null,
  );
  const totalCount = (
    field: 'modelCalls' | 'unknownCalls' | 'executionRestarts' | 'repairRounds',
  ) => sum(cases.map(({ row }) => (count(row[field]) ? row[field] : null)));
  const totals = {
    usd: complete ? sum(costs) : null,
    tokens: complete && cases.every((c) => c.row.unknownCalls === 0) ? sum(tokens) : null,
    wallMs: sum(cases.map(({ row }) => (count(row.wallMs) ? row.wallMs : null))),
  };
  const per = (n: number | null) => (n === null || !verified ? null : n / verified);
  return {
    cases: cases.length,
    verified,
    unscored: cases.filter((c) => !c.row.quality).length,
    falsePasses: cases.filter((c) => c.row.quality?.falsePass).length,
    modelCalls: totalCount('modelCalls'),
    unknownCalls: totalCount('unknownCalls'),
    attempts: attempts.length,
    failedAttempts: attempts.filter((a) => a.status === 'failed').length,
    cancelledAttempts: attempts.filter((a) => a.status === 'cancelled').length,
    retries: attempts.filter((a) => a.intent.purpose === 'retry' || a.intent.retryIndex).length,
    executionRestarts: totalCount('executionRestarts'),
    repairRounds: totalCount('repairRounds'),
    incompleteCases: cases.filter((c) => !c.complete).length,
    missingTokenCounts: tokens.filter((t) => t === null).length,
    unpricedAttempts: costs.filter((c) => c === null).length,
    estimatedCosts: attempts.filter((a) => a.usage.costStatus === 'estimated').length,
    totals,
    perVerified: { usd: per(totals.usd), tokens: per(totals.tokens), wallMs: per(totals.wallMs) },
  };
}

function checkRound(
  run: StoredRun,
  variant: Variant,
  row: Case,
  attempts: ModelAttempt[],
  pin: Pin,
) {
  const { snapshot, projection, sessionId } = run;
  const { main, models, limits, permissionMode } = snapshot;
  const { choice } = variant;
  const model = models[choice.modelProfile];
  requireEvidence(
    model &&
      !main.externalAgentId &&
      model.profile === choice.modelProfile &&
      main.modelProfile === choice.modelProfile &&
      choice.reasoning?.mode === 'fixed' &&
      canonicalJson(main.reasoning ?? null) === canonicalJson(choice.reasoning) &&
      (snapshot.mode === 'mock' || (model.provider && model.modelId && model.auth !== 'mock')),
    'Model or effort differs from suite.',
  );
  const harnesses = [
    ...new Set(Object.values(snapshot.harnesses ?? {}).map((h) => h.snapshotHash)),
  ].sort();
  requireEvidence(
    (!variant.harness || canonicalJson(main.harness ?? null) === canonicalJson(variant.harness)) &&
      (!row.metricsComplete ||
        canonicalJson(harnesses) === canonicalJson([...row.harnessHashes].sort())),
    'Harness conditions differ from suite or report.',
  );
  if (model.provider && model.modelId) pin('model', [model.provider, model.modelId]);
  const { allowedWorkTools, allowedCollaborationTools } = main;
  requireEvidence(
    allowedWorkTools.includes('read_batch') ===
      (variant.group === 'read_batch' || variant.group === 'both') &&
      allowedWorkTools.includes('code_graph') ===
        (variant.group === 'code_graph' || variant.group === 'both'),
    'Tool access differs from the requested conditions.',
  );
  pin('runtime', [
    model,
    limits,
    projection.limits ?? null,
    permissionMode,
    allowedWorkTools.filter((tool) => tool !== 'read_batch' && tool !== 'code_graph'),
    allowedCollaborationTools,
    snapshot.projectInstructionsRevision ?? null,
  ]);
  pin(`variant:${variant.id}`, [main, harnesses, snapshot.checks ?? null]);
  const calls = projection.modelCalls;
  const covered = new Set<string>();
  for (const call of Object.values(calls)) {
    requireEvidence(
      call.profile === choice.modelProfile &&
        call.reasoning?.source === 'fixed' &&
        call.reasoning.resolved === choice.reasoning.level &&
        canonicalJson(call.reasoning.requested) === canonicalJson(choice.reasoning),
      'Model or effort changed during the case.',
    );
    if (call.reasoningWire) pin('wire', call.reasoningWire);
  }
  for (const { provider, modelId, policy, intent, usage } of attempts) {
    requireEvidence(
      !intent.owner.sessionId || intent.owner.sessionId === sessionId,
      'Model attempt belongs to a different session.',
    );
    requireEvidence(
      provider === model.provider &&
        modelId === model.modelId &&
        (!policy ||
          (policy.provider === provider &&
            policy.modelId === modelId &&
            (!policy.profileId || policy.profileId === choice.modelProfile))),
      'Model attempt or request policy differs from pinned model.',
    );
    if (policy) pin('policy', policy);
    if (usage.pricing) pin('pricing', usage.pricing);
    const callId = intent.owner.modelCallId;
    if (callId && Object.hasOwn(calls, callId)) covered.add(callId);
  }
  return (
    covered.size === Object.keys(calls).length &&
    attempts.every((a) => a.status !== 'started' && a.status !== 'unknown')
  );
}

export function verifiedCost({ db, suite: input, report }: Input) {
  const parsed = EvalSuiteDocument.safeParse(input);
  requireEvidence(
    parsed.success && parsed.data.workspace,
    'A suite pinned to a full base commit is required.',
  );
  const suite = parsed.data;
  const { baseCommit, projectId } = parsed.data.workspace;
  const choice = suite.variants[0]?.choice;
  requireEvidence(
    choice &&
      !choice.externalAgent &&
      choice.reasoning?.mode === 'fixed' &&
      suite.variants.every((v) => canonicalJson(v.choice) === canonicalJson(choice)),
    'Pin one managed model profile and fixed effort.',
  );
  const repetitions = suite.repetitions ?? 1;
  requireEvidence(
    (report.mode === 'live' || report.mode === 'mock') &&
      report.comparison === suite.comparison &&
      report.repetitions === repetitions &&
      report.results.length === suite.briefs.length * suite.variants.length * repetitions,
    'Incomplete or mismatched evaluation cases.',
  );
  const sessions = new Set<string>();
  const cases = new Set<string>();
  const byRun = readAttempts(db, report.results);
  const store = new SqliteRunStore(db);
  const rounds = db.prepare<[string], { id: string; project_id: string; base_commit: string }>(`
    SELECT r.id,r.project_id,w.base_commit FROM runs r
    JOIN session_worktrees w ON w.session_id=r.session_id
    WHERE r.request_id=? ORDER BY r.round`);
  const pinned = new Map<string, string>();
  const pin: Pin = (key, value) => {
    const hash = digest(value);
    requireEvidence(
      !pinned.has(key) || pinned.get(key) === hash,
      'Model or evaluation conditions changed.',
    );
    pinned.set(key, hash);
  };
  const evidence = report.results.map((row) => {
    const variant = suite.variants.find((v) => v.id === row.variant);
    const brief = suite.briefs.find((b) => b.id === row.brief);
    const key = canonicalJson([row.variant, row.brief, row.repetition]);
    requireEvidence(row.workspace?.baseCommit === baseCommit, 'Case commit differs from suite.');
    const { sessionId } = row.workspace;
    requireEvidence(
      variant &&
        brief &&
        row.group === variant.group &&
        row.phase === (brief.phase ?? 'holdout') &&
        count(row.repetition) &&
        row.repetition >= 1 &&
        row.repetition <= repetitions &&
        row.requestId &&
        sessionId &&
        !sessions.has(sessionId) &&
        !cases.has(key),
      'Duplicate or mismatched evaluation case.',
    );
    sessions.add(sessionId);
    cases.add(key);
    const recorded = rounds.all(row.requestId);
    requireEvidence(
      recorded.length === row.repairRounds + 1 && recorded.at(-1)?.id === row.runId,
      'Case does not match recorded rounds.',
    );
    const attempts: ModelAttempt[] = [];
    let complete = row.metricsComplete === true;
    for (const [i, record] of recorded.entries()) {
      const run = store.getRun(record.id);
      requireEvidence(
        run &&
          record.base_commit === baseCommit &&
          record.project_id === projectId &&
          run.sessionId === sessionId &&
          run.snapshot.round === i + 1 &&
          run.snapshot.requestId === row.requestId,
        'Mismatched workspace, round or commit.',
      );
      const { snapshot, projection } = run;
      requireEvidence(
        snapshot.mode === report.mode &&
          (i > 0 || (snapshot.authoredRequest ?? snapshot.input.brief) === brief.brief),
        'Case input or mode differs from suite.',
      );
      if (run.runId === row.runId)
        requireEvidence(
          snapshot.specHash === row.specHash &&
            (row.status !== 'succeeded' || projection.status === 'succeeded'),
          'Case does not match the final run.',
        );
      const observed = byRun.get(run.runId) ?? [];
      if (!checkRound(run, variant, row, observed, pin)) complete = false;
      attempts.push(...observed);
    }
    complete &&= count(row.modelCalls) && attempts.length >= row.modelCalls;
    return { row, verified: verifiedAnswer(row, brief.expected), attempts, complete };
  });
  const phases = [...new Set(suite.briefs.map((brief) => brief.phase ?? 'holdout'))];
  const rows = suite.variants.flatMap((variant, index) =>
    phases.map((phase) => ({
      variant: index + 1,
      group: variant.group ?? null,
      phase,
      conditionsSha256: pinned.get(`variant:${variant.id}`),
      ...aggregate(evidence.filter(({ row }) => row.variant === variant.id && row.phase === phase)),
    })),
  );
  return {
    schemaVersion: '0.1',
    source: report.mode === 'mock' ? 'synthetic' : 'recorded',
    baseCommit,
    suiteSha256: digest(suite),
    modelSha256: pinned.get('model') ?? null,
    effort: choice.reasoning.level,
    runtimeSha256: digest(
      ['runtime', 'wire', 'policy', 'pricing'].map((key) => pinned.get(key) ?? null),
    ),
    comparison: suite.comparison ?? null,
    repetitions,
    rows,
  };
}

async function load(args: string[]): Promise<Input> {
  if (args.length === 1 && args[0] === '--fixture') {
    const { syntheticEvaluation } = await import('./verified-cost.fixture.ts');
    return syntheticEvaluation();
  }
  const [suiteFile, reportFile, workspace] = args;
  requireEvidence(
    args.length === 3 && suiteFile && reportFile && workspace,
    'Usage: node tools/evaluation/verified-cost.ts --fixture | <suite.json> <report.json> <workspace>',
  );
  const suite = JSON.parse(readFileSync(suiteFile, 'utf8'));
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  return {
    suite,
    report,
    db: openReadOnlyDatabase(join(workspace, '.corral-state', 'corral.db')),
  };
}

if (import.meta.main) {
  try {
    const input = await load(process.argv.slice(2));
    try {
      input.db.exec('BEGIN');
      console.log(JSON.stringify(verifiedCost(input), null, 2));
    } finally {
      input.db.close();
    }
  } catch (error) {
    console.error(
      error instanceof InvalidEvidence
        ? error.message
        : 'Cannot read or validate evaluation evidence.',
    );
    process.exitCode = 1;
  }
}
