import { expect, it } from 'vitest';
import { emptyProjection } from '../src/projection.ts';
import { runVerdict } from '../src/run-verdict.ts';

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
