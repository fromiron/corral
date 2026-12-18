import { BUILTIN_PLAYBOOKS, type RunEvent, type RunResultBundle } from '@corral/contracts';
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
    { id: 'removed', name: 'old removed', verdict: 'inconclusive' },
  ]);
});

it('compares pinned playbook instructions and completion conditions while ignoring per-run IDs', () => {
  const content = BUILTIN_PLAYBOOKS[0];
  if (!content) throw new Error('expected a builtin playbook');
  const before = runSnapshot({
    playbook: { scope: 'builtin' as const, id: content.id, hash: 'a'.repeat(64), content },
  });
  const after = structuredClone(before);
  after.requestId = 'other_request';
  after.input.brief = 'Review a different request.';
  after.criteriaVersionId = 'new_criteria';
  after.startedAt = '2026-10-16T00:00:30.000Z';
  expect(snapshotDifferences(before, after)).toEqual([]);
  after.playbook.hash = 'b'.repeat(64);
  after.playbook.content.instructions = 'Write it under docs/.';
  after.playbook.content.checkIds.push('lint');
  after.main.modelProfile = 'model-b';
  after.main.reasoning = { mode: 'provider_default' };
  expect(snapshotDifferences(before, after)).toEqual([
    { field: 'playbook', before: before.playbook, after: after.playbook },
    { field: 'instructions', before: content.instructions, after: 'Write it under docs/.' },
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
    expect(attemptChecks(ended, false)).toEqual({
      kind: 'counts',
      passed: 1,
      failed: ['lint'],
      total: 2,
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
    ).toEqual({ kind: 'waiting' });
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
    ).toEqual({ kind: 'skipped', reason: 'direct_mode' });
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
