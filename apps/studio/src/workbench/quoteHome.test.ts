import { createTextAttachment } from '@corral/core';
import { expect, it } from 'vitest';
import { quoteHome } from './quoteHome.ts';

const quote = createTextAttachment('quote.txt', 'text/plain', 'quick brown', {
  kind: 'reply',
  runId: 'run_a',
  modelCallId: 'call_a',
  start: 4,
  end: 15,
  prefix: '',
  suffix: '',
});
const services = (runs: unknown[], session: unknown) =>
  ({
    transport: { listRuns: async () => runs },
    repository: { getSession: async () => session },
  }) as unknown as Parameters<typeof quoteHome>[0];
const session = { sessionId: 's1' };

it('finds the conversation of the reply', async () => {
  const runs = [
    { runId: 'run_b', sessionId: 's2' },
    { runId: 'run_a', sessionId: 's1' },
  ];
  expect(await quoteHome(services(runs, session), quote)).toBe('s1');
});

it('has nowhere to go once the run or its conversation is gone', async () => {
  expect(await quoteHome(services([], session), quote)).toBeNull();
  expect(await quoteHome(services([{ runId: 'run_a', sessionId: 's1' }], null), quote)).toBeNull();
});
