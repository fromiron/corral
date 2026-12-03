import { closeSync, mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  openServerLog,
  RunSleepBlocker,
  runRoute,
  SERVER_START_LIMIT_MS,
  slowStartSeconds,
  trayRunState,
} from '../src/lifecycle.ts';
import { recentWorkspaces } from '../src/security.ts';

it('simultaneous runs share a blocker and terminal runs release it', () => {
  const power = { start: vi.fn(() => 17), stop: vi.fn() };
  const blocker = new RunSleepBlocker(power);
  const run = { runId: 'run1', sessionId: 's1', status: 'running' };
  blocker.update([run], true, false);
  blocker.update([run, { ...run, runId: 'run2' }], true, false);
  expect(power.start).toHaveBeenCalledTimes(1);
  blocker.update([{ ...run, status: 'succeeded' }], true, false);
  expect(power.stop).toHaveBeenCalledWith(17);
  blocker.dispose();
  expect(power.stop).toHaveBeenCalledTimes(1);
});

it('waiting policy and disabling awake release ownership', () => {
  const power = { start: vi.fn(() => 18), stop: vi.fn() };
  const blocker = new RunSleepBlocker(power);
  const runs = [{ runId: 'r', sessionId: null, status: 'awaiting_user' }];
  blocker.update(runs, true, false);
  expect(power.start).not.toHaveBeenCalled();
  blocker.update(runs, true, true);
  expect(power.start).toHaveBeenCalledTimes(1);
  blocker.update(runs, false, true);
  expect(power.stop).toHaveBeenCalledWith(18);
});

it('tray navigation fixes both session and run identity', () => {
  expect(runRoute({ runId: 'run_1', sessionId: 'session_2', status: 'paused' })).toBe(
    '/sessions/session_2?panel=run&view=run&run=run_1',
  );
  expect(runRoute({ runId: 'run_1', sessionId: null, status: 'paused' })).toBe('/runs/run_1');
});

it('Windows recent folders are preserved across app restart', () => {
  expect(recentWorkspaces(['C:\\Toys\\one', 'D:\\two', 'relative'], 'D:\\two')).toEqual([
    'D:\\two',
    'C:\\Toys\\one',
  ]);
});

it('the tray says each unfinished run state in the words of the presence table', () => {
  // docs/specs/features/presence.md: the display state of a Run that has not ended.
  const table: [string, string, string][] = [
    ['created', 'Starting', '시작하는 중'],
    ['validating', 'Starting', '시작하는 중'],
    ['running', 'Working', '작업 중'],
    ['pausing', 'Pausing', '일시정지하는 중'],
    ['paused', 'Paused', '일시정지됨'],
    ['awaiting_user', 'Waiting for you', '응답 대기'],
    ['cancelling', 'Stopping', '중지하는 중'],
  ];
  for (const [status, en, ko] of table) {
    expect(trayRunState(status, false)).toBe(en);
    expect(trayRunState(status, true)).toBe(ko);
  }
  // A status the table does not know is not made to look like one it does.
  expect(trayRunState('something_new', false)).toBe('Preparing');
  expect(trayRunState('something_new', true)).toBe('준비 중');
});

it('waits four minutes for the bundled server and calls a start slow after 15 seconds', () => {
  expect(SERVER_START_LIMIT_MS).toBe(4 * 60_000);
  expect(slowStartSeconds(null, 100_000)).toBeNull();
  expect(slowStartSeconds(100_000, 114_999)).toBeNull();
  expect(slowStartSeconds(100_000, 115_000)).toBe(15);
  expect(slowStartSeconds(100_000, 172_400)).toBe(72);
});

it('starts a fresh server log on each start and leaves an open file for the server to write', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'corral-log-')), 'logs');
  const first = openServerLog(dir);
  writeSync(first.fd, 'first start\n');
  closeSync(first.fd);
  const second = openServerLog(dir);
  writeSync(second.fd, 'second start\n');
  closeSync(second.fd);
  expect(second.path).toBe(join(dir, 'server.log'));
  expect(readFileSync(second.path, 'utf8')).toBe('second start\n');
  rmSync(dirname(dir), { recursive: true, force: true });
});
