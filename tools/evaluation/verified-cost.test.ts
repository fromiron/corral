import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { runSuite } from '../../packages/cli/src/exec.ts';
import type { EvalSuiteDocument } from '../../packages/contracts/src/evaluation.ts';
import { Coordinator } from '../../packages/core/src/coordinator.ts';
import { InProcessTransport } from '../../packages/core/src/transport.ts';
import { openDatabase } from '../../packages/storage-sqlite/src/database.ts';
import { SqliteRunStore } from '../../packages/storage-sqlite/src/run-store.ts';
import {
  FakeClock,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '../../packages/testkit/src/index.ts';
import { syntheticEvaluation, syntheticWorkspace } from './verified-cost.fixture.ts';
import { verifiedCost } from './verified-cost.ts';

function fixture(t: TestContext) {
  const input = syntheticEvaluation();
  t.after(() => input.db.close());
  return input;
}

test('counts spend for failures, retries, repairs and wrong answers, once per attempt', (t) => {
  const input = fixture(t);
  const result = verifiedCost(input);
  assert.equal(result.rows.length, 2);
  const holdout = result.rows.find((row) => row.phase === 'holdout');
  assert.ok(holdout);
  assert.equal(holdout.cases, 4);
  assert.equal(holdout.verified, 2);
  assert.equal(holdout.attempts, 6);
  assert.equal(holdout.failedAttempts, 2);
  assert.equal(holdout.retries, 1);
  assert.equal(holdout.repairRounds, 1);
  assert.deepEqual(holdout.totals, { usd: 0.21, tokens: 2310, wallMs: 14000 });
  assert.deepEqual(holdout.perVerified, { usd: 0.105, tokens: 1155, wallMs: 7000 });
  const calibration = result.rows.find((row) => row.phase === 'calibration');
  assert.ok(calibration);
  assert.equal(calibration.verified, 0);
  assert.equal(calibration.cancelledAttempts, 1);
  assert.deepEqual(calibration.totals, { usd: 0.07, tokens: 770, wallMs: 9000 });
  assert.deepEqual(calibration.perVerified, { usd: null, tokens: null, wallMs: null });
});

test('does not publish partial spend as a complete amount, even when the retry succeeded', (t) => {
  const input = fixture(t);
  input.db.exec(`UPDATE model_attempts SET record_json=json_set(record_json,
      '$.usage.costStatus','subscription','$.usage.costUsd',null) WHERE attempt_id='attempt_1'`);
  assert.deepEqual(verifiedCost(input).rows[0]?.perVerified, {
    usd: null,
    tokens: 1155,
    wallMs: 7000,
  });
  input.db.exec(`UPDATE model_attempts SET record_json=json_set(record_json,
      '$.usage.inputTokens',null) WHERE attempt_id='attempt_6'`);
  assert.deepEqual(verifiedCost(input).rows[0]?.perVerified, {
    usd: null,
    tokens: null,
    wallMs: 7000,
  });
});

test('rejects mismatched commits, resolved models, reasoning effort and runtime limits', (t) => {
  const input = fixture(t);
  for (const sql of [
    "UPDATE session_worktrees SET base_commit='wrong' WHERE session_id='session_retry'",
    "UPDATE model_attempts SET record_json=json_set(record_json,'$.modelId','different') WHERE attempt_id='attempt_1'",
    "UPDATE runs SET projection_json=json_set(projection_json,'$.modelCalls.call_3.reasoning.resolved','low') WHERE id='run_repair_1'",
    "UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.limits.maxSpawns',99) WHERE id='run_wrong_1'",
  ]) {
    input.db.exec(`SAVEPOINT change; ${sql}`);
    assert.throws(() => verifiedCost(input), /commit|model|effort|conditions/i);
    input.db.exec('ROLLBACK TO change; RELEASE change');
  }
});

test('refuses incomplete or duplicated cases instead of changing the denominator', (t) => {
  const input = fixture(t);
  input.report.results.pop();
  assert.throws(() => verifiedCost(input), /case/i);
  const [duplicate] = input.report.results;
  assert.ok(duplicate);
  input.report.results.push(duplicate);
  assert.throws(() => verifiedCost(input), /case/i);
});

test('refuses a changed answer key or a report whose delivered answer no longer matches', (t) => {
  const input = fixture(t);
  const [brief] = input.suite.briefs;
  const [row] = input.report.results;
  assert.ok(brief && row);
  brief.expected = { kind: 'includes', all: ['different'] };
  assert.throws(() => verifiedCost(input), /expectation/);
  brief.expected = { kind: 'json', value: { answer: 42 } };
  row.output = '{"answer":42}';
  assert.equal(verifiedCost(input).rows[0]?.verified, 2);
  row.output = '{"answer":41}';
  assert.throws(() => verifiedCost(input), /expectation/);
});

test('keeps observed attempts but withholds totals when a failed attempt is missing', (t) => {
  const input = fixture(t);
  input.db.exec(`UPDATE model_attempts SET record_json=json_set(record_json,
      '$.intent.owner.runId','outside') WHERE attempt_id='attempt_1'`);
  const [row] = verifiedCost(input).rows;
  assert.ok(row);
  assert.equal(row.incompleteCases, 1);
  assert.equal(row.attempts, 5);
  assert.equal(row.modelCalls, 6);
  assert.deepEqual(row.perVerified, { usd: null, tokens: null, wallMs: 7000 });
});

test('never converts an unscored result or a correct candidate into a verified answer', (t) => {
  const input = fixture(t);
  const [retry, repair] = input.report.results;
  const [brief] = input.suite.briefs;
  assert.ok(retry && repair && brief);
  delete brief.expected;
  retry.quality = null;
  repair.needsUser = true;
  const [row] = verifiedCost(input).rows;
  assert.ok(row);
  assert.equal(row.unscored, 1);
  assert.equal(row.verified, 0);
  assert.deepEqual(row.perVerified, { usd: null, tokens: null, wallMs: null });
});

test('rejects a changed tool set and a mismatched policy even for matching profile names', (t) => {
  const input = fixture(t);
  input.db.exec(`UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.allowedWorkTools[0]','write_file')
      WHERE id='run_repair_1'`);
  assert.throws(() => verifiedCost(input), /conditions/);
  input.db.exec(`UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.allowedWorkTools[0]','read_file')
      WHERE id='run_repair_1'`);
  input.db.exec(`UPDATE model_attempts SET record_json=json_set(record_json,'$.policy',
      json_object('version',2,'provider','synthetic','modelId','wrong','api','test','contextWindow',10000,
        'maxOutputTokens',100,'cacheRetention','short','maxRetries',2,'providerRetries',0))`);
  assert.throws(() => verifiedCost(input), /model/i);
});

test('reads a saved runSuite report without publishing private paths, labels or bodies', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'corral-eval-private-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.corral-state'));
  const db = openDatabase(join(root, '.corral-state', 'corral.db'));
  const suite: EvalSuiteDocument = {
    schemaVersion: '0.1',
    comparison: 'skill_quality',
    repetitions: 2,
    workspace: { projectId: 'default', baseCommit: 'b'.repeat(40) },
    briefs: [
      {
        id: 'private-brief',
        brief: 'private-body',
        expected: { kind: 'exact', text: 'private-output' },
      },
    ],
    variants: (['baseline', 'prompt_only'] as const).map((group) => ({
      id: `private-${group}`,
      group,
      choice: { modelProfile: 'private-profile', reasoning: { mode: 'fixed', level: 'high' } },
    })),
  };
  try {
    const session = syntheticWorkspace(db);
    const transport = new InProcessTransport(
      new Coordinator({
        store: new SqliteRunStore(db),
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 1,
          appendNotes: false,
          reply: () => 'private-output',
        }),
      }),
      { workspace: { mode: 'copy' } },
    );
    let i = 0;
    const report = await runSuite(transport, suite, 'mock', {
      signal: AbortSignal.timeout(5000),
      prepareWorkspace: async ({ baseCommit }) => session(`private-session-${++i}`, baseCommit),
    });
    db.exec(`SAVEPOINT mismatch;
      UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.allowedWorkTools[0]','search')
      WHERE session_id IN ('private-session-3','private-session-4')`);
    assert.throws(() => verifiedCost({ db, suite, report }), /conditions/);
    db.exec('ROLLBACK TO mismatch; RELEASE mismatch');
    writeFileSync(join(root, 'suite.json'), JSON.stringify(suite));
    writeFileSync(join(root, 'report.json'), JSON.stringify(report));
  } finally {
    db.close();
  }
  const run = () =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'verified-cost.ts'), 'suite.json', 'report.json', root],
      { cwd: root, encoding: 'utf8' },
    );
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout) as ReturnType<typeof verifiedCost>;
  assert.equal(report.source, 'synthetic');
  assert.equal(report.modelSha256, null);
  assert.deepEqual(
    report.rows.map((row) => [
      row.group,
      row.cases,
      row.verified,
      row.incompleteCases,
      row.totals.usd,
      row.totals.tokens,
    ]),
    [
      ['baseline', 2, 2, 2, null, null],
      ['prompt_only', 2, 2, 2, null, null],
    ],
  );
  assert.doesNotMatch(result.stdout + result.stderr, /private-/);
  writeFileSync(join(root, 'suite.json'), '{private-secret');
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.doesNotMatch(failed.stderr, /private-/);
});

test('checks the recorded harness and the attempt owner even on an earlier repair round', (t) => {
  const input = fixture(t);
  for (const sql of [
    "UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.harnesses.main.snapshotHash',hex(zeroblob(32))) WHERE id='run_repair_1'",
    "UPDATE model_attempts SET record_json=json_set(record_json,'$.intent.owner.sessionId','other') WHERE attempt_id='attempt_3'",
  ]) {
    input.db.exec(`SAVEPOINT change; ${sql}`);
    assert.throws(() => verifiedCost(input), /conditions|session/i);
    input.db.exec('ROLLBACK TO change; RELEASE change');
  }
});

test('keeps estimated costs explicit and does not charge a missing duration as zero', (t) => {
  const input = fixture(t);
  input.db.exec(`UPDATE model_attempts SET record_json=json_set(record_json,
    '$.usage.costStatus','estimated') WHERE attempt_id='attempt_1'`);
  const [first] = input.report.results;
  assert.ok(first);
  first.wallMs = Number.NaN;
  const [row] = verifiedCost(input).rows;
  assert.ok(row);
  assert.equal(row.estimatedCosts, 1);
  assert.deepEqual(row.perVerified, { usd: 0.105, tokens: 1155, wallMs: null });
});
