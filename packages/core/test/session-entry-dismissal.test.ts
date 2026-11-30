import { expect, it } from 'vitest';
import { planSessionEntryUpdate, type SessionEntry, type WorkSession } from '../src/index.ts';

// api-contract.md, PATCH /sessions/:id/entries/:entryId: a dismissed queued request keeps who
// dismissed it and why; a request corrected to the run it started does not.

const queued: SessionEntry = {
  entryId: 'e1',
  intent: 'queue',
  text: 'Summarize the report',
  createdAt: '2026-11-30T00:00:00.000Z',
  state: 'queued',
  runId: null,
  executionId: null,
  detail: null,
};
const session = (entry: SessionEntry) => ({ sessionId: 's1', entries: [entry] }) as WorkSession;
const NOW = '2026-11-30T01:00:00.000Z';

it('keeps who dismissed a queued request and why', () => {
  const result = planSessionEntryUpdate(
    session(queued),
    's1',
    'e1',
    {
      state: 'dismissed',
      dismissal: { by: 'person', reason: 'removed' },
    },
    NOW,
  );
  expect(result.ok && result.session.entries[0]?.dismissal).toEqual({
    by: 'person',
    reason: 'removed',
  });
});

it('refuses a dismissal whose reason belongs to the other side, or on a state that is not dismissed', () => {
  for (const change of [
    {
      state: 'dismissed' as const,
      dismissal: { by: 'person' as const, reason: 'newer_push' as const },
    },
    {
      state: 'started' as const,
      runId: 'run_1',
      dismissal: { by: 'person' as const, reason: 'removed' as const },
    },
  ])
    expect(planSessionEntryUpdate(session(queued), 's1', 'e1', change, NOW)).toMatchObject({
      ok: false,
      error: 'invalid',
    });
});

it('drops the dismissal when the request is corrected to the run it started', () => {
  const removed: SessionEntry = {
    ...queued,
    state: 'dismissed',
    dismissal: { by: 'person', reason: 'removed' },
  };
  const result = planSessionEntryUpdate(
    session(removed),
    's1',
    'e1',
    {
      state: 'started',
      runId: 'run_1',
    },
    NOW,
  );
  expect(result.ok && result.session.entries[0]).toMatchObject({
    state: 'started',
    runId: 'run_1',
  });
  expect(result.ok && result.session.entries[0]?.dismissal).toBeUndefined();
});
