import { expect, it } from 'vitest';
import { providerFailure } from '../src/ported/dsh/retry.ts';
import {
  CORE_PROTOCOL_VERSION,
  SDK_PROTOCOL_VERSION,
  SdkWorkerFrame,
  WorkerFrame,
} from '../src/protocol.ts';
import { safe, settledFailure } from '../src/worker-tools.ts';

// features/usage-limit-resend.md: the worker classifies a failure before it cuts the text for the
// frame, so a long request ID cannot turn a usage limit into a plain failure.

const limited = JSON.stringify({
  code: 'QUOTA',
  status: 429,
  retryAfterMs: null,
  requestId: 'r'.repeat(200),
  resetAt: '2026-11-25T10:42:00.000Z',
});

it('keeps a usage limit’s class and reset when its text is too long for the frame', () => {
  expect(limited.length).toBeGreaterThan(300);
  // What the host read before: the cut text no longer says it was a usage limit.
  expect(providerFailure(safe(limited)).code).not.toBe('QUOTA');
  const settled = settledFailure(limited);
  expect(settled).toEqual({
    error: safe(limited),
    failure: { code: 'QUOTA', status: 429, resetAt: '2026-11-25T10:42:00.000Z' },
  });
  const frame = { type: 'settled', executionId: 'ex_1', outcome: 'failed', ...settled };
  expect(WorkerFrame.safeParse({ ...frame, protocolVersion: CORE_PROTOCOL_VERSION }).success).toBe(
    true,
  );
  expect(
    SdkWorkerFrame.safeParse({ ...frame, protocolVersion: SDK_PROTOCOL_VERSION }).success,
  ).toBe(true);
});
