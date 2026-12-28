import type { RunEvent, RunResultBundle } from '@corral/contracts';
import { applyEvent, emptyProjection } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import { createTranslator } from 'use-intl';
import { describe, expect, it } from 'vitest';
import ko from '../src/messages/ko.json' with { type: 'json' };
import {
  attemptChecks,
  attemptOrder,
  attemptRepeats,
  attemptUsage,
  checkLinesOf,
  compareRuns,
  foundAttempts,
  runCheckLines,
  snapshotDifferences,
  tokensLabel,
} from '../src/run/compare.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

// Roadmap 16: two runs side by side, on the figures the eval report uses.

const calls = (tokens: number[]) =>
  Object.fromEntries(
    tokens.map((outputTokens, index) => [
      `call_${index}`,
      { modelCallId: `call_${index}`, executionId: 'e', finished: true, usage: { outputTokens } },
    ]),
  ) as never;

const run = (overrides: Parameters<typeof projectionWith>[0]) =>
  projectionWith({
    status: 'succeeded',
    mode: 'live',
    startedAt: '2026-10-16T00:00:00.000Z',
    endedAt: '2026-10-16T00:00:30.000Z',
    ...overrides,
  });

describe('compareRuns', () => {
  it('lines up status, time, calls, tokens, rounds and models, and marks what differs', () => {
    const a = run({
      runId: 'run_a',
      modelCalls: calls([200, 200, 200, 200, 200, 200]),
      modelProfiles: {
        'model-a': { profile: 'model-a', provider: 'openai', modelId: 'gpt-a', auth: 'api_key' },
      },
      round: 3,
    });
    const b = run({
      runId: 'run_b',
      round: 1,
      endedAt: '2026-10-16T00:01:15.000Z',
      modelCalls: calls([100, 100, 100, 100, 200, 200]),
      modelProfiles: {
        'model-a': { profile: 'model-a', provider: 'openai', modelId: 'gpt-b', auth: 'api_key' },
      },
    });
    const rows = Object.fromEntries(compareRuns(a, b).map((r) => [r.key, r]));
    expect(rows.elapsed).toMatchObject({ a: 30_000, b: 75_000, differs: true });
    expect(rows.modelCalls).toMatchObject({ a: 6, b: 6, differs: false });
    expect(rows.outputTokens).toMatchObject({ a: 1_200, b: 800, differs: true });
    expect(rows.revisions).toMatchObject({ a: 2, b: 0, differs: true });
    expect(rows.models).toMatchObject({
      a: 'model-a: openai/gpt-a',
      b: 'model-a: openai/gpt-b',
      differs: true,
    });
  });

  it('counts only the decisions a person made, not approvals the runtime closed', () => {
    let seq = 0;
    const envelope = (actor: 'user' | 'runtime') => ({
      schemaVersion: '0.1',
      eventId: `evt_${++seq}`,
      runId: 'run_a',
      runSeq: seq,
      recordedAt: '2026-10-16T00:00:00.000Z',
      causedByEventIds: [],
      actor: { kind: actor, id: actor === 'user' ? 'local_user' : 'coordinator' },
    });
    const asked = (approvalId: string) =>
      ({
        ...envelope('runtime'),
        type: 'approval.requested',
        payload: {
          approvalId,
          kind: 'user_action',
          subjectVersionIds: ['v1'],
          criteriaVersionId: null,
        },
      }) as RunEvent;
    const closed = (
      approvalId: string,
      actor: 'user' | 'runtime',
      decision: 'approve' | 'reject',
      reason?: string,
    ) =>
      ({
        ...envelope(actor),
        type: 'approval.resolved',
        payload: {
          approvalId,
          decision,
          actor: actor === 'user' ? 'local_user' : 'coordinator',
          subjectVersionIds: ['v1'],
          ...(reason ? { reason } : {}),
        },
      }) as RunEvent;
    const replay = (events: RunEvent[]) => {
      const projection = events
        .map((event, index) => ({ ...event, runSeq: index + 1 }))
        .reduce(applyEvent, emptyProjection('run_a'));
      return { ...run({ runId: 'run_a' }), approvals: projection.approvals };
    };
    // A cancelled run whose two approvals the runtime closed: the person decided nothing.
    const cancelled = replay([
      asked('a1'),
      asked('a2'),
      closed('a1', 'runtime', 'reject', 'cancelled'),
      closed('a2', 'runtime', 'reject', 'cancelled'),
    ]);
    // One call allowed for the run: the two waiting like it pass with it, still one decision.
    const allowed = replay([
      asked('a1'),
      asked('a2'),
      asked('a3'),
      closed('a1', 'user', 'approve'),
      closed('a2', 'runtime', 'approve', 'allowed_for_run'),
      closed('a3', 'runtime', 'approve', 'allowed_for_run'),
    ]);
    const row = compareRuns(cancelled, allowed).find((r) => r.key === 'approvals');
    expect(row).toMatchObject({ a: 0, b: 1 });
    expect(Object.values(allowed.approvals).map((a) => a.resolvedBy)).toEqual([
      'person',
      'runtime',
      'runtime',
    ]);
  });

  it('an unfinished run has no elapsed time rather than a made-up one', () => {
    const a = run({ runId: 'run_a', status: 'running', endedAt: null });
    const b = run({ runId: 'run_b' });
    const elapsed = compareRuns(a, b).find((r) => r.key === 'elapsed');
    expect(elapsed).toMatchObject({ a: null, b: 30_000 });
  });
});

const record = (
  commandId: string,
  tree: string,
  verdict: 'pass' | 'fail' | 'inconclusive' | 'not_evaluated',
  state: 'completed' | 'cancelled' | 'error' = 'completed',
) => ({ commandId, name: `old ${commandId}`, tree, report: { state, verdict } });

it('keeps the same skipped, advised and rechecked commands in the side-by-side evidence', () => {
  const changes = { kind: 'snapshot' as const, from: 'a', to: 'b', files: [] };
  const old = {
    commandId: 'lint',
    name: 'Lint',
    advisory: 'already_failing',
    state: 'completed',
    tree: 'b',
    verdict: 'fail',
    matchesFinalTree: true,
  } as RunResultBundle['checks'][number];
  const unit = {
    commandId: 'test',
    name: 'Unit',
    state: 'skipped',
    reason: 'start_failed',
    attempts: 0,
  } as const;
  const data = { changes, checks: [old], checkQueue: [unit] };
  expect(checkLinesOf([], data)).toEqual([
    { id: 'lint', name: 'Lint', verdict: 'fail', advisory: 'already_failing' },
    {
      id: 'test',
      name: 'Unit',
      verdict: 'inconclusive',
      unconfirmed: { commandId: 'test', name: 'Unit', reason: 'start_failed' },
    },
  ]);
  const pass = {
    ...old,
    commandId: 'test',
    name: 'Unit',
    advisory: undefined,
    verdict: 'pass' as const,
  };
  expect(checkLinesOf([{ id: 'test', name: 'New name' }], { ...data, checks: [pass] })).toEqual([
    { id: 'test', name: 'Unit', verdict: 'pass' },
  ]);
});

it('gives a run only the verdicts recorded on the contents it ended with', () => {
  const end = 'a'.repeat(40);
  const later = 'b'.repeat(40);
  expect(
    runCheckLines(
      [
        { id: 'lint', name: 'lint' },
        { id: 'unit', name: 'unit tests' },
        { id: 'e2e', name: 'e2e' },
        { id: 'build', name: 'build' },
      ],
      [
        record('lint', later, 'pass'),
        record('unit', end, 'fail'),
        record('unit', end, 'pass'),
        record('build', end, 'not_evaluated', 'cancelled'),
        record('removed', end, 'inconclusive'),
        { commandId: 'e2e', name: 'e2e', tree: end, report: null },
      ],
      end,
    ),
  ).toEqual([
    { id: 'lint', name: 'lint', verdict: 'none' },
    { id: 'unit', name: 'unit tests', verdict: 'fail' },
    { id: 'e2e', name: 'e2e', verdict: 'none' },
    { id: 'build', name: 'build', verdict: 'none' },
    {
      id: 'removed',
      name: 'old removed',
      verdict: 'inconclusive',
      unconfirmed: { commandId: 'removed', name: 'old removed', reason: 'inconclusive' },
    },
  ]);
});

it('keeps the reason of a later check without a verdict instead of an earlier pass', () => {
  const tree = 'a'.repeat(40);
  const late = record('unit', tree, 'inconclusive', 'error');
  const line = (report: (typeof late)['report'] & { reason?: 'timed_out' }) =>
    runCheckLines([], [{ ...late, report }, record('unit', tree, 'pass')], tree)[0];
  expect(line({ ...late.report, reason: 'timed_out' })).toMatchObject({
    verdict: 'inconclusive',
    unconfirmed: { reason: 'timed_out' },
  });
  expect(line(late.report)?.unconfirmed?.reason).toBe('error');
});

it('compares checks and model settings independent of per-run IDs', () => {
  const before = runSnapshot();
  const after: import('@corral/core').RunSnapshot = structuredClone(before);
  after.requestId = 'other_request';
  after.input.brief = 'Review a different request.';
  after.criteriaVersionId = 'new_criteria';
  after.startedAt = '2026-10-16T00:00:30.000Z';
  expect(snapshotDifferences(before, after)).toEqual([]);
  after.checks = {
    projectId: 'project',
    revision: 2,
    hash: 'a'.repeat(64),
    checkIds: ['lint'],
    mcpServerIds: [],
    lspServerIds: [],
  };
  after.main.modelProfile = 'model-b';
  after.main.reasoning = { mode: 'provider_default' };
  expect(snapshotDifferences(before, after)).toEqual([
    { field: 'checks', before: [], after: ['lint'] },
    { field: 'model', before: 'model-a', after: 'model-b' },
    { field: 'reasoning', before: null, after: { mode: 'provider_default' } },
  ]);
  after.main.allowedWorkTools = ['write_file'];
  expect(snapshotDifferences(before, after).at(-1)?.field).toBe('other');
});

describe('the attempts table', () => {
  it('says how many requests reported no output tokens beside the total it knows', () => {
    const projection = run({
      runId: 'run_tokens',
      modelCalls: {
        known: {
          modelCallId: 'known',
          executionId: 'e',
          finished: true,
          usage: { outputTokens: 8120 },
        },
        silent: { modelCallId: 'silent', executionId: 'e', finished: true, usage: null },
      } as never,
    });
    const t = createTranslator({ locale: 'ko', messages: ko, namespace: 'Attempts' });
    const say = {
      number: (value: number) => new Intl.NumberFormat('ko').format(value),
      atLeast: (values: { total: number; unknown: number }) => t('tokensAtLeast', values),
    };
    expect(tokensLabel(attemptUsage(projection), say)).toBe('≥ 8,120 · 1개 모름');
    expect(tokensLabel({ requests: 1, outputTokens: 8120, unknown: 0 }, say)).toBe('8,120');
  });

  it('puts attempts that did not start, did not succeed or have no confirmed end first, and a search keeps them', () => {
    const rows = [
      { id: 'ok', status: 'succeeded', text: 'alpha' },
      { id: 'refused', status: null, text: 'beta' },
      { id: 'other', status: 'succeeded', text: 'gamma' },
      { id: 'failed', status: 'failed', text: 'delta' },
      { id: 'unconfirmed', status: 'succeeded', ownerUnconfirmed: true, text: 'epsilon' },
      { id: 'running', status: 'running', text: 'zeta' },
    ];
    const ordered = attemptOrder(rows);
    expect(ordered.map((row) => row.id)).toEqual([
      'refused',
      'failed',
      'unconfirmed',
      'ok',
      'other',
      'running',
    ]);
    expect(foundAttempts(ordered, 'GAMMA').map((row) => row.id)).toEqual([
      'refused',
      'failed',
      'unconfirmed',
      'other',
    ]);
  });

  it('numbers the runs of a model chosen more than once and leaves a model run once unnumbered', () => {
    expect(attemptRepeats(['model-a', 'model-b', 'model-a', null])).toEqual([
      { index: 1, total: 2 },
      null,
      { index: 2, total: 2 },
      null,
    ]);
  });

  it.each(['start_failed', 'command_not_found', 'untrusted_content'] as const)(
    'keeps a skipped check without a command name beside the evaluated ones (%s)',
    (reason) => {
      const lint = {
        commandId: 'lint',
        name: 'Lint',
        state: 'completed',
        verdict: 'pass',
        matchesFinalTree: true,
      } as const;
      const skipped = {
        commandId: 'test',
        name: 'Test',
        state: 'skipped',
        attempts: 1,
        reason,
      } as const;
      const source = {
        changes: { kind: 'snapshot' },
        checks: [lint, { ...lint, commandId: 'test', matchesFinalTree: false }],
        checkQueue: [skipped],
      } as const;
      expect(attemptChecks(source, false)).toMatchObject({
        kind: 'counts',
        passed: 1,
        total: 1,
        failed: [],
        unconfirmed: [{ commandId: 'test', reason }],
      });
      expect(
        attemptChecks(
          { ...source, checks: [...source.checks, { ...lint, commandId: 'test' }] },
          false,
        ),
      ).toEqual({ kind: 'counts', passed: 2, total: 2, failed: [] });
    },
  );

  it('counts only the verdicts on the tree the run ended with, and waits while a check of it is queued', () => {
    const check = (name: string, verdict: 'pass' | 'fail', matchesFinalTree: boolean) =>
      ({
        commandId: name,
        name,
        state: 'completed',
        verdict,
        matchesFinalTree,
      }) as RunResultBundle['checks'][number];
    const changes = { kind: 'snapshot', from: 'a', to: 'b', files: [] } as const;
    const ended = {
      changes,
      checkQueue: [],
      checks: [
        check('unit', 'fail', true),
        check('lint', 'pass', true),
        check('unit', 'pass', true),
        check('lint', 'fail', true),
        check('lint', 'pass', false),
        {
          ...check('lint', 'pass', true),
          state: 'cancelled' as const,
          verdict: 'not_evaluated' as const,
        },
        check('e2e', 'pass', false),
      ],
    };
    expect(attemptChecks({ ...ended, checks: ended.checks.slice(0, 5) }, false)).toEqual({
      kind: 'counts',
      passed: 1,
      failed: ['lint'],
      total: 2,
    });
    const unconfirmed = [{ commandId: 'lint', name: 'lint', reason: 'cancelled' }];
    expect(attemptChecks(ended, false)).toEqual({
      kind: 'counts',
      passed: 1,
      failed: [],
      total: 1,
      unconfirmed,
    });
    expect(
      attemptChecks(
        {
          ...ended,
          checkQueue: [
            { commandId: 'e2e', name: 'e2e', state: 'waiting', reason: 'run_live', attempts: 0 },
          ],
        },
        false,
      ),
    ).toEqual({ kind: 'waiting', unconfirmed });
    expect(attemptChecks(null, true)).toEqual({ kind: 'waiting' });
    expect(
      attemptChecks(
        {
          changes,
          checks: [],
          checkQueue: [
            {
              commandId: 'unit',
              name: 'unit',
              state: 'skipped',
              reason: 'direct_mode',
              attempts: 0,
            },
          ],
        },
        false,
      ),
    ).toEqual({
      kind: 'skipped',
      reason: 'direct_mode',
      unconfirmed: [{ commandId: 'unit', name: 'unit', reason: 'direct_mode' }],
    });
    expect(
      attemptChecks(
        {
          changes: { kind: 'unavailable', reason: 'snapshot_missing' },
          checks: [],
          checkQueue: [],
        },
        false,
      ),
    ).toEqual({ kind: 'no_record' });
  });
});
