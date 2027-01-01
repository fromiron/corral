import type { EvalSuiteDocument } from '../../packages/contracts/src/evaluation.ts';
import type { ModelAttempt } from '../../packages/contracts/src/model-requests.ts';
import type { EvalReport } from '../../packages/core/src/evaluation.ts';
import { emptyProjection } from '../../packages/core/src/projection.ts';
import { type Db, openDatabase } from '../../packages/storage-sqlite/src/database.ts';
import { SqliteModelAttemptStore } from '../../packages/storage-sqlite/src/model-attempt-store.ts';
import { agentConfig, runSnapshot } from '../../packages/testkit/src/fixtures.ts';

export function syntheticWorkspace(db: Db) {
  db.exec(`INSERT INTO workspace_bindings
    (id,project_id,root_path,is_git,verify_json,created_at,updated_at)
    VALUES ('fixture','default','fixture',1,'[]','','')`);
  return (sessionId: string, baseCommit: string) => {
    db.prepare(`INSERT INTO work_sessions
      (id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json)
      VALUES (?,'default','','',0,1,'','','[]')`).run(sessionId);
    db.prepare(`INSERT INTO session_worktrees
      (session_id,binding_id,worktree_path,base_commit,base_tree,created_at)
      VALUES (?,'fixture','fixture',?,'','')`).run(sessionId, baseCommit);
    return { sessionId, baseCommit };
  };
}

export function syntheticEvaluation() {
  const db = openDatabase(':memory:');
  const store = new SqliteModelAttemptStore(db);
  const prepareSession = syntheticWorkspace(db);
  const baseCommit = 'a'.repeat(40);
  const choice = { modelProfile: 'example', reasoning: { mode: 'fixed', level: 'high' } } as const;
  const cases = [
    { id: 'retry', status: 'succeeded', wallMs: 3000, rounds: [[1, 2]] },
    { id: 'repair', status: 'succeeded', wallMs: 5000, rounds: [[3], [4]] },
    { id: 'wrong', status: 'succeeded', wallMs: 2000, rounds: [[5]] },
    { id: 'failed', status: 'failed', wallMs: 4000, rounds: [[6]] },
    { id: 'cancelled', status: 'cancelled', wallMs: 9000, rounds: [[7]] },
  ];
  const suite: EvalSuiteDocument = {
    schemaVersion: '0.1',
    workspace: { projectId: 'default', baseCommit },
    variants: [{ id: 'example', choice }],
    briefs: cases.map(({ id }) => ({
      id,
      brief: `Synthetic case ${id}`,
      expected: { kind: 'exact', text: 'ok' },
      phase: id === 'cancelled' ? 'calibration' : 'holdout',
    })),
  };
  const report: EvalReport = { mode: 'mock', repetitions: 1, results: [], summary: [] };
  const model = {
    profile: choice.modelProfile,
    provider: 'synthetic',
    modelId: 'fixture-v1',
    auth: 'mock',
  } as const;
  const time = '2026-01-01T00:00:00Z';
  for (const [index, { id, status, wallMs, rounds }] of cases.entries()) {
    const brief = suite.briefs[index];
    if (!brief) throw new Error('Missing fixture case.');
    const sessionId = `session_${id}`;
    const requestId = `request_${id}`;
    prepareSession(sessionId, baseCommit);
    const specHash = String(index + 1).repeat(64);
    for (const [round, calls] of rounds.entries()) {
      const runId = `run_${id}_${round + 1}`;
      const snapshot = runSnapshot({
        requestId,
        round: round + 1,
        specHash,
        main: agentConfig({ ...choice, allowedWorkTools: ['read_file'] }),
        models: { example: model },
        mode: report.mode,
        input: { brief: brief.brief, criteria: ['Return ok'] },
      });
      const modelCalls = Object.fromEntries(
        calls.map((n, retryIndex) => {
          const modelCallId = `call_${n}`;
          const attempt: ModelAttempt = {
            version: 2,
            attemptId: `attempt_${n}`,
            provider: model.provider,
            modelId: model.modelId,
            intent: {
              requestId: runId,
              retryIndex,
              revision: 0,
              purpose: retryIndex ? 'retry' : 'turn',
              owner: { id: runId, kind: 'execution', runId, modelCallId, sessionId },
            },
            status: n === 1 || n === 6 ? 'failed' : n === 7 ? 'cancelled' : 'completed',
            startedAt: time,
            endedAt: time,
            firstEventAt: null,
            failure: null,
            payloadHash: null,
            payloadBytes: null,
            usage: {
              version: 2,
              inputTokens: n * 100,
              outputTokens: n * 10,
              cacheReadTokens: n * 20,
              cacheWriteTokens: 0,
              reasoningTokens: n * 5,
              source: 'reported',
              costStatus: 'reported',
              costUsd: n / 100,
            },
          };
          store.put(attempt);
          return [
            modelCallId,
            {
              modelCallId,
              profile: model.profile,
              reasoning: {
                requested: choice.reasoning,
                resolved: choice.reasoning.level,
                source: 'fixed',
                preparationId: `prep_${n}`,
              },
            },
          ];
        }),
      );
      db.prepare(`INSERT INTO runs
        (id,request_id,round,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
        VALUES (?,?,?,?,?,?,1,?,?,'default',?)`).run(
        runId,
        requestId,
        round + 1,
        specHash,
        JSON.stringify(snapshot),
        status,
        JSON.stringify({ ...emptyProjection(runId), status, limits: snapshot.limits, modelCalls }),
        time,
        sessionId,
      );
    }
    const correct = id === 'retry' || id === 'repair';
    report.results.push({
      variant: 'example',
      brief: id,
      phase: brief.phase ?? 'holdout',
      repetition: 1,
      workspace: { sessionId, baseCommit },
      runId: `run_${id}_${rounds.length}`,
      requestId,
      specHash,
      status,
      needsUser: false,
      wallMs,
      quality: {
        finalCorrect: correct,
        falsePass: id === 'wrong',
        candidateCorrect: id !== 'wrong',
        unnecessaryRejection: null,
      },
      output: status === 'succeeded' ? (correct ? 'ok' : 'wrong') : null,
      reason: null,
      candidateOutput: id === 'wrong' ? 'wrong' : 'ok',
      inputTokens: rounds.flat().reduce((total, n) => total + n * 100, 0),
      outputTokens: rounds.flat().reduce((total, n) => total + n * 10, 0),
      executions: rounds.length,
      humanRequests: 0,
      toolsExecuted: [],
      toolStarts: {},
      toolDispatches: {},
      serverMissingFallbacks: 0,
      skillEvidence: {
        bound: [],
        read: [],
        delivered: null,
        payloads: null,
        payloadBytes: null,
        procedureAdherence: null,
      },
      activation: null,
      metricsComplete: true,
      unknownCalls: 0,
      modelCalls: rounds.flat().length,
      modelRetries: id === 'retry' ? 1 : 0,
      executionRestarts: 0,
      repairRounds: rounds.length - 1,
      harnessHashes: [],
    });
  }
  return { suite, report, db };
}
