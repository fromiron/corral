import type { RuntimeTransport } from '@corral/core';
import { expect, it } from 'vitest';
import {
  advisorRunEvents,
  advisorRunProjection,
} from '../../../packages/react/src/stories/advisorRunFixture.ts';
import { steerReceiver } from './sessionActions.ts';

it('lists the working executions a person may instruct, never an Advisor', async () => {
  const projection = advisorRunProjection(advisorRunEvents());
  expect(projection.executions.advisor_1?.purpose).toBe('advisor');
  const transport = {
    getSnapshot: async () => ({ projection, seq: 0 }),
  } as unknown as RuntimeTransport;
  const targets = await steerReceiver({ transport }, 'run_advisor');
  expect(targets?.id).toBe('impl_1');
});
