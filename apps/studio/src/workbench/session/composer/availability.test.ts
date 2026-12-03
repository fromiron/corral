import { STEER_TEXT_MAX } from '@corral/contracts';
import { REQUEST_TEXT_MAX } from '@corral/core';
import { expect, it } from 'vitest';
import { requestTextCount } from './availability.ts';

it('counts the text only near its limit, which a join or an interrupt keeps lower', () => {
  expect(REQUEST_TEXT_MAX).toBe(20_000);
  expect(STEER_TEXT_MAX).toBe(12_000);
  expect(requestTextCount('next', 'x'.repeat(17_999))).toBeNull();
  expect(requestTextCount('next', 'x'.repeat(18_001))).toEqual({
    length: 18_001,
    max: 20_000,
    over: 0,
  });
  expect(requestTextCount('queue', 'x'.repeat(20_001))).toEqual({
    length: 20_001,
    max: 20_000,
    over: 1,
  });
  expect(requestTextCount('steer', 'x'.repeat(12_001))).toEqual({
    length: 12_001,
    max: 12_000,
    over: 1,
  });
});
