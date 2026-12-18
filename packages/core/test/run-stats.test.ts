import type { PlaybookSnapshot, WorkRequest } from '@corral/contracts';
import { FakeClock, runSnapshot, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { Coordinator } from '../src/coordinator.ts';
import { builtinPlaybooks } from '../src/playbooks.ts';
import { emptyProjection } from '../src/projection.ts';
import { runStats } from '../src/run-stats.ts';
import { InMemoryRunStore, type StoredRun } from '../src/store/run-store.ts';
import { InProcessTransport } from '../src/transport.ts';

const book = builtinPlaybooks()[0]!;
const ref = { scope: book.scope, id: book.id, hash: book.hash };
const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`;

function sample(
  id: number,
  counts: (number | null)[][] = [[1]],
  playbook: PlaybookSnapshot = book,
  mode: 'mock' | 'live' = 'live',
) {
  const requestId = `request_${id}`;
  const runs: StoredRun[] = counts.map((tokens, index) => {
    const runId = `run_${id}_${index + 1}`;
    const startedAt = day(id).replace('T00', `T0${index}`);
    const snapshot = runSnapshot({ requestId, round: index + 1, startedAt, playbook, mode });
    const projection = emptyProjection(runId);
    projection.startedAt = startedAt;
    projection.endedAt = startedAt.replace('00.000Z', '59.000Z');
    projection.status = 'succeeded';
    for (const [call, outputTokens] of tokens.entries()) {
      const modelCallId = `call_${call}`;
      projection.modelCalls[modelCallId] = {
        modelCallId,
        executionId: 'exec',
        contextSnapshotId: 'context',
        profile: 'local',
        configRevision: 0,
        directiveIds: [],
        inputArtifactVersionIds: [],
        finished: true,
        usage:
          outputTokens === null
            ? null
            : { inputTokens: 10, outputTokens, cachedInputTokens: null, reasoningTokens: null },
        rawUsage: null,
        certainty: outputTokens === null ? 'unknown' : 'reported',
      };
    }
    return { runId, snapshot, projection };
  });
  const request: WorkRequest = {
    requestId,
    revision: 1,
    commandId: `command_${id}`,
    input: runs[0]!.snapshot.input,
    options: { choice: { modelProfile: 'local' }, mode, playbook: { kind: 'saved', ref } },
    playbook,
    round: runs.length,
    runIds: runs.map((run) => run.runId),
    currentRunId: runs.at(-1)!.runId,
    phase: 'completed',
    paused: false,
    maxContinuations: runs.length - 1,
    remainingContinuations: 0,
  };
  return { request, runs };
}

function statsOf(...samples: ReturnType<typeof sample>[]) {
  const byId = new Map(samples.flatMap((x) => x.runs).map((run) => [run.runId, run]));
  return runStats(
    ref,
    samples.map((x) => x.request),
    (id) => byId.get(id) ?? null,
  );
}

describe('saved playbook usage', () => {
  it('counts only the latest 20 closed live requests for the same scope, id and hash', () => {
    const counted = Array.from({ length: 22 }, (_, i) => sample(i + 1));
    const pending = sample(26);
    pending.request.phase = 'awaiting_approval';
    const stats = statsOf(
      ...counted.filter((_, i) => i % 2 === 0),
      ...counted.filter((_, i) => i % 2 === 1),
      sample(23, [[9]], book, 'mock'),
      sample(24, [[9]], { ...book, hash: 'b'.repeat(64) }),
      sample(25, [[9]], { ...book, id: 'other' }),
      pending,
      sample(27, [[9]], { ...book, scope: 'project' }),
    );
    expect(stats.runs.map((r) => r.requestId)).toEqual(
      Array.from({ length: 20 }, (_, i) => `request_${22 - i}`),
    );
    expect(stats.runs[0]).toEqual({
      requestId: 'request_22',
      runId: 'run_22_1',
      rounds: 1,
      status: 'completed',
      startedAt: day(22),
      endedAt: day(22).replace('00.000Z', '59.000Z'),
      outputTokens: 1,
      partial: false,
    });
    expect(stats).toMatchObject({ ref, totalOutputTokens: 20, partial: false });
  });

  it('counts each request once, summing every round and showing the final result', () => {
    const item = sample(4, [[9, 1], [20, 5], [7]]);
    item.request.phase = 'needs_revision';
    const stats = statsOf(item, item);
    expect(stats.runs).toEqual([
      {
        requestId: 'request_4',
        runId: 'run_4_3',
        rounds: 3,
        status: 'needs_revision',
        startedAt: day(4),
        endedAt: item.runs.at(-1)!.projection.endedAt,
        outputTokens: 42,
        partial: false,
      },
    ]);
    expect(stats.totalOutputTokens).toBe(42);
  });

  it('excludes a missing, mismatched, simulated, or unfinished round instead of attributing partial work to this version', () => {
    const broken = Array.from({ length: 6 }, (_, i) => sample(i + 1, [[1], [2], [3]]));
    broken[0]!.runs.splice(1, 1);
    broken[1]!.runs[1]!.snapshot.requestId = 'other';
    broken[2]!.runs[1]!.snapshot.mode = 'mock';
    broken[3]!.runs[1]!.snapshot.playbook = { ...book, hash: '9'.repeat(64) };
    broken[4]!.runs[1]!.projection.status = 'running';
    broken[5]!.request.currentRunId = broken[5]!.runs[0]!.runId;
    expect(statsOf(...broken)).toEqual({ ref, runs: [], totalOutputTokens: null, partial: false });
  });

  it('keeps missing token counts distinct from a reported zero, including partially measured retries', () => {
    const unknown = sample(1, [[null]]);
    expect(statsOf(unknown)).toMatchObject({
      runs: [{ outputTokens: null, partial: true }],
      totalOutputTokens: null,
      partial: true,
    });
    expect(statsOf(sample(2, [[0]]))).toMatchObject({
      runs: [{ outputTokens: 0, partial: false }],
      totalOutputTokens: 0,
      partial: false,
    });
    expect(statsOf(sample(3, [[null, 10], [20]]))).toMatchObject({
      runs: [{ outputTokens: 30, partial: true }],
      totalOutputTokens: 30,
      partial: true,
    });
  });

  it('reports no usage for a draft or a selection with no matching live requests', () => {
    expect(statsOf(sample(1, [[4]], book, 'mock'))).toEqual({
      ref,
      runs: [],
      totalOutputTokens: null,
      partial: false,
    });
    const draft = { ...book, scope: 'draft' as const };
    const item = sample(2, [[5]], draft);
    expect(runStats(draft, [item.request], () => item.runs[0]!)).toEqual({
      ref: { ...ref, scope: 'draft' },
      runs: [],
      totalOutputTokens: null,
      partial: false,
    });
  });

  it('isolates project sources even for the same ID and bytes, and reports only final checks but every review and goal usage', () => {
    const identity = { ...ref, scope: 'project' as const, source: 'a'.repeat(64) };
    const version = {
      ...book,
      ...identity,
      content: { ...book.content, checkIds: ['test'], independentReview: true, userApproval: true },
    };
    const own = sample(5, [[10], [20]], version);
    const other = sample(6, [[999]], { ...version, source: 'b'.repeat(64) });
    const { request } = own;
    request.checks = [
      { runId: request.runIds[0]!, commandId: 'test', verdict: 'fail' },
      { runId: request.currentRunId, commandId: 'test', verdict: 'pass' },
    ];
    request.reviews = [
      {
        attemptId: 'review_a',
        target: { runId: request.currentRunId, artifactVersionId: 'artifact' },
        criteriaVersionId: 'criteria',
        modelProfile: 'local',
        status: 'submitted',
        outputTokens: 6,
        submission: {
          attemptId: 'review_a',
          artifactVersionId: 'artifact',
          criteriaVersionId: 'criteria',
          verdict: 'pass',
          summary: 'It passes.',
          evidenceRefs: ['artifact'],
          findings: [],
        },
      },
    ];
    request.approval = { attemptId: 'approval', decision: 'adopt' };
    request.judgements = [
      {
        runId: request.currentRunId,
        modelCallId: 'judge',
        verdict: 'met',
        inputTokens: 10,
        outputTokens: 4,
      },
    ];
    const records = [...own.runs, ...other.runs];
    const read = () =>
      runStats(
        identity,
        [request, other.request, request],
        (id) => records.find((run) => run.runId === id) ?? null,
      );
    const stats = read();
    expect(stats.ref).toEqual(identity);
    expect(stats.runs).toHaveLength(1);
    expect(stats.runs[0]).toMatchObject({
      rounds: 2,
      checks: { total: 1, passed: 1 },
      review: 'pass',
      approval: 'adopt',
      goal: 'met',
      outputTokens: 40,
      partial: false,
    });
    expect(stats.totalOutputTokens).toBe(40);
    request.judgements = [
      {
        runId: request.currentRunId,
        modelCallId: null,
        verdict: 'undetermined',
        inputTokens: null,
        outputTokens: null,
      },
    ];
    expect(read().runs[0]).toMatchObject({
      outputTokens: 36,
      partial: false,
      goal: 'undetermined',
    });
    request.judgements = [
      {
        runId: request.currentRunId,
        modelCallId: 'judge',
        verdict: 'met',
        inputTokens: 10,
        outputTokens: 4,
      },
    ];
    request.reviews[0]!.outputTokens = null;
    request.checks.pop();
    expect(read().runs[0]).toMatchObject({
      checks: { total: 1, passed: 0 },
      outputTokens: 34,
      partial: true,
    });
  });

  it('uses stored request boundaries in the in-process transport and coordinator', async () => {
    const store = new InMemoryRunStore();
    for (const item of [sample(1, [[2], [3]]), sample(2, [[9]], book, 'mock')]) {
      for (const run of item.runs) store.insertRun(run);
      store.putWorkRequest(item.request);
    }
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const transport = new InProcessTransport(coordinator);
    expect(await transport.getRunStats(ref)).toMatchObject({
      runs: [{ requestId: 'request_1', runId: 'run_1_2', rounds: 2 }],
      totalOutputTokens: 5,
    });
    expect((await transport.getRunStats({ ...ref, hash: 'd'.repeat(64) })).runs).toEqual([]);
  });
});
