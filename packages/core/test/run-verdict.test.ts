import { expect, it } from 'vitest';
import { emptyProjection } from '../src/projection.ts';
import { runChecks, runVerdict, summarizeChecks } from '../src/run-verdict.ts';

const attempt = (requestId: string, retryIndex: number, status: 'completed' | 'failed') => ({
  intent: { requestId, retryIndex, owner: { id: 'exec' } },
  status,
  usage: {
    inputTokens: status === 'failed' ? null : 20,
    outputTokens: status === 'failed' ? null : 10,
  },
});

it('counts a recovered request only in its own attempt chain and retains missing reported usage', () => {
  const p = { ...emptyProjection('run'), mode: 'live' as const, status: 'succeeded' as const };
  const first = attempt('request-a', 0, 'failed');
  const evidence = {
    checks: { kind: 'evaluated' as const, passed: 1, evaluatedTotal: 1, unconfiguredSiblings: 0 },
    changedFilesCount: 1,
    evidenceAuthority: 'host_verified' as const,
  };
  expect(
    runVerdict(p, { ...evidence, attempts: [first, attempt('request-b', 1, 'completed')] }),
  ).toMatchObject({ retriedBeforeSuccess: false, usageCompleteness: 'partial_unreported' });
  expect(
    runVerdict(p, { ...evidence, attempts: [attempt('request-a', 1, 'completed'), first] }),
  ).toMatchObject({
    retriedBeforeSuccess: true,
    usageCompleteness: 'partial_unreported',
    changedFilesCount: 1,
    nextAction: 'review_changes',
  });
});

it('does not clear a failed tool when another tool finishes or the run succeeds', () => {
  const p = { ...emptyProjection('run'), status: 'succeeded' as const, mode: 'mock' as const };
  const call = {
    executionId: 'exec',
    name: 'read_file',
    status: 'requested' as const,
    reason: null,
  };
  p.toolCalls = {
    first: { ...call, toolCallId: 'first', phase: 'failed' },
    later: { ...call, toolCallId: 'later', phase: 'finished' },
  };
  expect(runVerdict(p, { checks: { kind: 'unconfigured' }, changedFilesCount: 2 })).toMatchObject({
    runStatus: 'succeeded',
    unresolvedToolFailures: 1,
    changedFilesCount: 2,
    usageCompleteness: 'simulated',
    evidenceAuthority: 'simulated',
    nextAction: 'inspect_failure',
  });
});

it('counts a partial check set once per command, separately from waiting and baseline failures', () => {
  const lint = {
    commandId: 'lint',
    name: 'Lint',
    state: 'completed',
    verdict: 'pass',
    matchesFinalTree: true,
  } as const;
  const unit = {
    commandId: 'unit',
    name: 'Unit',
    state: 'skipped',
    reason: 'start_failed',
    attempts: 1,
  } as const;
  const checks = [
    lint,
    { ...lint, commandId: 'old', verdict: 'fail', advisory: 'already_failing' },
  ] as const;
  const queue = [unit, unit];
  expect(runChecks(checks, queue, true)).toEqual({
    kind: 'evaluated',
    passed: 1,
    evaluatedTotal: 1,
    unconfiguredSiblings: 0,
    unconfirmed: 1,
  });
  expect(
    runChecks(
      checks,
      [...queue, { ...unit, commandId: 'e2e', state: 'waiting', reason: 'slots_held' }],
      true,
    ),
  ).toEqual({ kind: 'running', completed: 1, total: 2, unconfirmed: 1 });
  expect(runChecks([{ ...lint, verdict: 'inconclusive' }], queue, true)).toEqual({
    kind: 'not_run',
    unconfirmed: 2,
  });
  expect(runChecks([], [unit], false)).toEqual({ kind: 'not_run', unconfirmed: 1 });
  expect(runChecks([], [], false)).toEqual({ kind: 'unconfigured' });
});

it.each(['timed_out', 'setup_failed', 'setup_changed_tree'] as const)(
  'retains %s and the report of an unverified advisory retry',
  (reason) => {
    const check = {
      commandId: 'unit',
      name: 'Unit',
      state: 'completed',
      verdict: 'fail',
      matchesFinalTree: true,
    } as const;
    const retry = {
      ...check,
      state: 'error',
      verdict: 'inconclusive',
      reason,
      verificationId: 'retry',
      advisory: 'unavailable',
    } as const;
    expect(summarizeChecks([check, retry], [])).toMatchObject({
      passed: [],
      failed: [],
      advised: [],
      unconfirmed: [{ verificationId: 'retry', reason }],
    });
  },
);

it('a successful run_command does not satisfy a registered check or clear an earlier failed tool', () => {
  const projection = emptyProjection('run');
  projection.status = 'succeeded';
  const call = {
    executionId: 'exec',
    name: 'run_command',
    status: 'requested' as const,
    reason: null,
  };
  projection.toolCalls = {
    first: { ...call, toolCallId: 'first', phase: 'failed' },
    retry: { ...call, toolCallId: 'retry', phase: 'finished' },
  };
  expect(runVerdict(projection, { checks: runChecks([], [], true) })).toMatchObject({
    checks: { kind: 'not_run' },
    unresolvedToolFailures: 1,
    nextAction: 'inspect_failure',
  });
});
