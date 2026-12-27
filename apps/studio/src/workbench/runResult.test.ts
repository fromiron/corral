import { ApiError } from '@corral/client';
import { expect, it } from 'vitest';
import {
  bundleCheck,
  EARLIER,
  planFile,
  resultBundle,
  SELECTED,
  wholeCopyPlan,
} from './runResult.fixture.ts';
import {
  applyCommand,
  applyRefusal,
  checkCoverage,
  hasResult,
  planView,
  receiptView,
  resultSummary,
  revertView,
  shownCriteria,
} from './runResult.ts';

it('sets apart what will not be written and what this run did not change alone', () => {
  const view = planView(
    wholeCopyPlan([
      planFile('own.ts'),
      planFile('clash.ts', 'conflict'),
      planFile('earlier.ts', 'apply', [EARLIER]),
      planFile('both.ts', 'apply', [EARLIER, SELECTED]),
      planFile('outside.ts', 'apply', [{ kind: 'outside_run' }]),
      planFile('nobody.ts', 'apply', []),
      planFile('same.ts', 'skip'),
    ]),
  );
  expect(view.conflicts.map((file) => file.path)).toEqual(['clash.ts']);
  expect(view.foreign.map((file) => file.path)).toEqual([
    'earlier.ts',
    'both.ts',
    'outside.ts',
    'nobody.ts',
  ]);
  expect(view.own.map((file) => file.path)).toEqual(['own.ts']);
  expect(view.same).toBe(1);
  expect(view.applying).toBe(5);
});

it('binds the consent to the plan that was read, under the person’s own operation', () => {
  const plan = wholeCopyPlan([planFile('own.ts')]);
  expect(applyCommand(plan, 'cmd_9')).toEqual({
    operationId: 'cmd_9',
    scope: plan.scope,
    target: plan.target,
    copyTree: plan.copyTree,
    originalsHash: plan.originalsHash,
    planDigest: plan.planDigest,
  });
});

it.each([
  ['copy_changed', 'changed'],
  ['original_changed', 'changed'],
  ['scope_mismatch', 'changed'],
  ['nothing_to_apply', 'changed'],
  ['snapshot_unavailable', 'refused'],
] as const)('a revision conflict for %s is %s', (reason, expected) => {
  expect(applyRefusal(new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason }))).toBe(
    expected,
  );
});

it('takes a lost or stored-but-unanswered apply as unconfirmed, and a denial as refused', () => {
  expect(applyRefusal(new TypeError('fetch failed'))).toBe('unconfirmed');
  expect(applyRefusal(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'))).toBe('unconfirmed');
  expect(applyRefusal(new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'again'))).toBe('unconfirmed');
  expect(applyRefusal(new ApiError(403, 'CAPABILITY_DENIED', 'held'))).toBe('refused');
  expect(applyRefusal(new ApiError(409, 'RUN_ALREADY_ACTIVE', 'busy'))).toBe('refused');
});

it('counts a run’s checks on its end content only, a failure first', () => {
  const summary = resultSummary(
    resultBundle({
      checks: [
        bundleCheck('lint', 'pass'),
        bundleCheck('unit', 'fail'),
        bundleCheck('types', 'fail', { matchesFinalTree: false }),
      ],
    }),
  );
  expect(summary.checks).toEqual({ tone: 'fail', count: 1 });
  expect(summary.files).toEqual({ count: 2, additions: 42, deletions: 7, counted: true });
});

it('does not assign an earlier advisory to a different launch of the same command', () => {
  const checks = [
    bundleCheck('lint', 'fail', { advisory: 'already_failing' }),
    bundleCheck('lint', 'fail', { verificationId: 'changed', fingerprint: 'c'.repeat(64) }),
  ];
  const bundle = resultBundle({ checks });
  expect(checkCoverage(bundle)).toMatchObject({ fail: 1, advised: [] });
  expect(resultSummary(bundle).checks).toEqual({ tone: 'fail', count: 1 });
});

it('says a run with a copy was not checked, and says nothing of checks without one', () => {
  expect(resultSummary(resultBundle()).checks).toBe('none');
  expect(
    resultSummary(
      resultBundle({
        checks: [bundleCheck('lint', 'pass', { matchesFinalTree: false })],
      }),
    ).checks,
  ).toBe('none');
  const bare = resultBundle({
    source: 'none',
    changes: { kind: 'unavailable', reason: 'no_workspace' },
  });
  expect(resultSummary(bare).checks).toBeNull();
  expect(hasResult(bare)).toBe(false);
  const row = {
    index: 1,
    text: 'Do what the request asks.',
    linkedChecks: [],
    reviewFindings: [],
    counterFindings: [],
  };
  expect(hasResult({ ...bare, criteria: { ...bare.criteria, rows: [row] } })).toBe(false);
  const own = { ...row, isDefault: true as const };
  const finding = { runId: 'run_1', executionId: 'exec_1', round: 1, text: 'Not done' };
  expect(shownCriteria([own, { ...row, index: 2 }])).toMatchObject([{ index: 2 }]);
  expect(shownCriteria([{ ...own, counterFindings: [finding as never] }])).toHaveLength(1);

  expect(
    hasResult(resultBundle({ changes: { kind: 'unavailable', reason: 'copy_replaced' } })),
  ).toBe(true);
});

it('reads automatic checks still waiting or running on the end content before a pass, and a skipped one as unconfirmed', () => {
  const queued = (
    state: 'waiting' | 'running' | 'skipped',
    reason: 'run_live' | 'slots_held' | 'direct_mode' | null = null,
  ) => ({ commandId: 'command_unit', name: 'unit', state, reason, attempts: 0 });
  const checks = (more: Parameters<typeof resultBundle>[0]) =>
    resultSummary(resultBundle(more)).checks;
  expect(checks({ checkQueue: [queued('waiting', 'run_live'), queued('waiting')] })).toEqual({
    tone: 'waiting',
    count: 1,
  });
  expect(checks({ checkQueue: [queued('waiting', 'slots_held'), queued('running')] })).toEqual({
    tone: 'running',
    count: 1,
  });
  expect(
    checks({ checks: [bundleCheck('lint', 'pass')], checkQueue: [queued('waiting', 'run_live')] }),
  ).toEqual({ tone: 'waiting', count: 1 });
  expect(
    checks({ checks: [bundleCheck('lint', 'fail')], checkQueue: [queued('waiting', 'run_live')] }),
  ).toEqual({ tone: 'fail', count: 1 });
  expect(checks({ checkQueue: [queued('skipped', 'direct_mode')] })).toEqual({
    tone: 'open',
    count: 1,
  });
});

it('keeps what was written apart from what was not, and from what is not known', () => {
  const view = receiptView({
    files: [
      { path: 'a', action: 'write', outcome: 'applied', reason: null },
      { path: 'b', action: 'write', outcome: 'conflict', reason: 'original_changed' },
      { path: 'c', action: 'write', outcome: 'unattempted', reason: 'interrupted' },
      { path: 'd', action: 'write', outcome: 'uncertain', reason: 'interrupted' },
      { path: 'e', action: 'write', outcome: 'skipped', reason: null },
    ],
  });
  expect(view.applied).toBe(1);
  expect(view.missed.map((file) => file.path)).toEqual(['b', 'c']);
  expect(view.uncertain.map((file) => file.path)).toEqual(['d']);
  const undone = revertView({
    files: [
      { path: 'a', outcome: 'reverted', reason: null },
      { path: 'b', outcome: 'conflict', reason: 'original_changed' },
      { path: 'e', outcome: 'skipped', reason: null },
    ],
  });
  expect(undone.reverted).toBe(1);
  expect(undone.kept.map((file) => file.path)).toEqual(['b']);
});
