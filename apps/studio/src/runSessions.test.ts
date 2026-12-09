import type { RuntimeTransport } from '@corral/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRunSessions } from './runSessions.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('keeps following a run its view released when the next page takes it up a moment later, and stops when none does', () => {
  const sessions = createRunSessions({} as RuntimeTransport);
  const store = sessions.runFor('run_moved');
  const dispose = vi.fn();
  store.setState({ dispose });

  const leave = sessions.retainRun('run_moved');
  leave();
  expect(sessions.liveRun('run_moved')).toBeNull();
  vi.advanceTimersByTime(300);
  const leaveNext = sessions.retainRun('run_moved');
  vi.advanceTimersByTime(5_000);
  expect(dispose).not.toHaveBeenCalled();
  expect(sessions.liveRun('run_moved')).toBe(store);

  leaveNext();
  expect(dispose).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(dispose).toHaveBeenCalledTimes(1);
});
