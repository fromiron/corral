import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { Coordinator, InProcessTransport, waitForProjection } from '../src/index.ts';
import { investigationRequest } from './request-fixtures.ts';

it('the product simulated agent answers investigators and resumes their wait', async () => {
  const clock = new FakeClock();
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({ collaborate: true, turns: 1 }),
  });
  const transport = new InProcessTransport(coordinator);
  const started = await transport.startRun(investigationRequest());
  if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
  const final = await waitForProjection(transport, started.runId, (state) =>
    ['succeeded', 'failed', 'cancelled'].includes(state.status),
  );
  expect(final.status).toBe('succeeded');
  expect(Object.values(final.executions)).toHaveLength(3);
  expect(Object.values(final.questions)).toHaveLength(2);
  expect(Object.values(final.questions).every((question) => question.status === 'answered')).toBe(
    true,
  );
  const children = Object.values(final.tasks).filter((task) => task.purpose === 'inspect');
  expect(children).toHaveLength(2);
  expect(children.every((task) => task.status === 'completed')).toBe(true);
});
