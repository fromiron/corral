import type { RunSummary, WorkSession } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { loadRunIdentities, runIdentity, runIdentityText } from './runIdentity.ts';

const first: RunSummary = {
  runId: 'run_first',
  sessionId: 'session',
  requestId: 'request_1',
  round: 1,
  projectId: 'project',
  status: 'succeeded',
  startedAt: '2026-10-30T01:00:00Z',
};
const second = { ...first, runId: 'run_second', startedAt: '2026-10-30T02:00:00Z' };
const session = {
  sessionId: 'session',
  title: 'Release notes',
  entries: [
    { runId: first.runId, intent: 'next', text: 'Original request' },
    { runId: first.runId, intent: 'steer', text: 'Later instruction' },
    { runId: second.runId, intent: 'next', text: 'Original request' },
  ],
} as WorkSession;

it('distinguishes identical requests by chronological session run number and never replaces them with later instructions', async () => {
  const getSnapshot = vi.fn();
  const identities = await loadRunIdentities(
    [second, first],
    [second, first],
    [session],
    getSnapshot,
  );
  expect(identities[first.runId]).toEqual({
    name: 'Original request',
    sessionName: 'Release notes',
    number: 1,
  });
  expect(identities[second.runId]?.number).toBe(2);
  expect(getSnapshot).not.toHaveBeenCalled();
});

it('uses only the pinned run snapshot for an unlinked run and remains truthful if it cannot be read', async () => {
  const run = { ...first, sessionId: null };
  const snapshot = runSnapshot({
    input: { brief: 'Original request', criteria: ['Use prior evidence.'] },
  });
  expect(runIdentity(run, [run], [], snapshot).name).toBe('Original request');
  const identities = await loadRunIdentities([run], [run], [], async () => {
    throw new Error('gone');
  });
  const identity = identities[run.runId];
  if (!identity) throw new Error('Run identity missing');
  expect(runIdentityText(identity, 'Run', (number) => `Run #${number}`)).toBe('Run');
});

it('keeps private request text out of ordinary command palette labels and searchable titles', async () => {
  const getSnapshot = vi.fn();
  const identities = await loadRunIdentities([first], [first], [session], getSnapshot, false);
  expect(identities[first.runId]?.name).toBe('Release notes');
  expect(JSON.stringify(identities)).not.toContain('Original request');
  expect(getSnapshot).not.toHaveBeenCalled();
});
