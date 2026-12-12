import type { RunRecovery } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import { expect, it, vi } from 'vitest';
import { continuationFrom } from './ComparedContinuation.tsx';

const continued = (sourceRunId: string, successorRunId: string) =>
  ({
    status: 'continued',
    sourceRunId,
    successorRunId,
    trigger: 'server_restart',
    mode: 'fresh',
  }) as const;
function projection(
  id: string,
  status: RunProjection['status'],
  value: Partial<RunProjection> = {},
) {
  return { ...emptyProjection(id), status, ...value };
}
function transport(projections: Record<string, RunProjection>) {
  return { getSnapshot: vi.fn(async (id: string) => ({ seq: 1, projection: projections[id]! })) };
}
it('reads only linked successors in order, not the newest session run or its fork', async () => {
  const t = transport({
    two: projection('two', 'interrupted', {
      recoveryOf: { sourceRunId: 'one', mode: 'fresh' },
      recovery: continued('two', 'three'),
    }),
    three: projection('three', 'succeeded', { recoveryOf: { sourceRunId: 'two', mode: 'fresh' } }),
    fork: projection('fork', 'succeeded'),
    newest: projection('newest', 'succeeded'),
  });
  await expect(
    continuationFrom(
      'one',
      projection('one', 'interrupted', { recovery: continued('one', 'two') }),
      t,
      null,
    ),
  ).resolves.toEqual({
    steps: [
      { id: 'two', status: 'interrupted' },
      { id: 'three', status: 'succeeded' },
    ],
    pending: false,
    incomplete: false,
  });
  expect(t.getSnapshot.mock.calls.flat()).toEqual(['two', 'three']);
});
it('only refreshes pending recovery and a still-running confirmed successor', async () => {
  const t = transport({
    next: projection('next', 'running', { recoveryOf: { sourceRunId: 'one', mode: 'fresh' } }),
  });
  for (const [decision, steps, pending] of [
    [null, [], false],
    [{ sourceRunId: 'one', trigger: 'server_restart', status: 'pending' }, [], true],
    [
      { sourceRunId: 'one', trigger: 'server_restart', status: 'refused', reason: 'disabled' },
      [],
      false,
    ],
    [continued('one', 'next'), [{ id: 'next', status: 'running' }], true],
  ] as const) {
    const api = { read: vi.fn(async () => ({ recovery: decision as RunRecovery | null })) };
    await expect(
      continuationFrom('one', projection('one', 'interrupted'), t, api),
    ).resolves.toEqual({ steps, pending, incomplete: false });
  }
  expect(t.getSnapshot.mock.calls.flat()).toEqual(['next']);
});
it('never links an uncorroborated target or a self-reference, and does not read their evidence', async () => {
  for (const id of ['other', 'source']) {
    const t = transport({
      other: projection('other', 'succeeded', {
        recoveryOf: { sourceRunId: 'different', mode: 'fresh' },
      }),
    });
    await expect(
      continuationFrom(
        'source',
        projection('source', 'interrupted', { recovery: continued('source', id) }),
        t,
        null,
      ),
    ).resolves.toEqual({ steps: [], pending: false, incomplete: true });
    expect(t.getSnapshot.mock.calls.flat()).toEqual(id === 'other' ? ['other'] : []);
  }
});
