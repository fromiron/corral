import { closeSync, mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeQuitShortcutHandler,
  openServerLog,
  QUIT_DOUBLE_PRESS_MS,
  QUIT_HOLD_DURATION_MS,
  type QuitHoldKeyInput,
  type QuitMode,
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

// desktop-contract.md: while a run goes, the quit shortcut quits once held 1.2 s or pressed twice;
// with no run going, one press quits. The handler and these cases follow Harbor's QuitHold.
describe('the quit shortcut', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const input = (overrides: Partial<QuitHoldKeyInput> = {}): QuitHoldKeyInput => ({
    type: 'keyDown',
    key: 'q',
    meta: false,
    control: true,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    ...overrides,
  });
  function harness(getMode: () => Promise<QuitMode>) {
    const hints: { state: 'down' | 'up' }[] = [];
    const conceal = vi.fn();
    const quit = vi.fn();
    const handler = makeQuitShortcutHandler({
      platform: 'linux',
      getMode,
      notify: (hint) => hints.push(hint),
      concealWindow: conceal,
      quit,
    });
    const preventDefault = vi.fn();
    const send = async (value: QuitHoldKeyInput) => {
      handler({ preventDefault }, value);
      await Promise.resolve();
      await Promise.resolve();
    };
    const hold = async (ms: number) => {
      for (let held = 0; held < ms; held += 100) {
        vi.advanceTimersByTime(100);
        await send(input({ isAutoRepeat: true }));
      }
    };
    return { hints, conceal, quit, preventDefault, send, hold };
  }

  it('quits at once on one press while no run goes', async () => {
    const h = harness(async () => 'direct');
    await h.send(input());
    expect(h.quit).toHaveBeenCalledTimes(1);
    expect(h.hints).toEqual([]);
  });

  it('keeps the app on one press while a run goes, and says how to quit while it is held', async () => {
    const h = harness(async () => 'hold');
    await h.send(input());
    expect(h.preventDefault).toHaveBeenCalled();
    expect(h.hints).toEqual([{ state: 'down' }]);
    await h.send(input({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_HOLD_DURATION_MS * 2);
    expect(h.quit).not.toHaveBeenCalled();
    expect(h.hints).toEqual([{ state: 'down' }, { state: 'up' }]);
  });

  it('quits once the shortcut is held for 1.2 seconds while a run goes', async () => {
    const h = harness(async () => 'hold');
    await h.send(input());
    await h.hold(QUIT_HOLD_DURATION_MS - 200);
    expect(h.quit).not.toHaveBeenCalled();
    await h.hold(300);
    expect(h.conceal).toHaveBeenCalledTimes(1);
    await h.send(input({ type: 'keyUp' }));
    expect(h.quit).toHaveBeenCalledTimes(1);
  });

  it('quits on a second press within half a second while a run goes', async () => {
    const h = harness(async () => 'hold');
    await h.send(input());
    await h.send(input({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS - 100);
    await h.send(input());
    expect(h.quit).toHaveBeenCalledTimes(1);
  });

  it('does not quit when the key is let go before it is known whether a run goes', async () => {
    let answer: (mode: QuitMode) => void = () => {};
    const h = harness(() => new Promise((resolve) => (answer = resolve)));
    await h.send(input());
    await h.send(input({ type: 'keyUp' }));
    answer('hold');
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(QUIT_HOLD_DURATION_MS * 2);
    expect(h.quit).not.toHaveBeenCalled();
    expect(h.hints).toEqual([]);
  });

  it('leaves other keys and the shortcut with Shift alone', async () => {
    const h = harness(async () => 'direct');
    await h.send(input({ shift: true }));
    await h.send(input({ key: 'w' }));
    expect(h.quit).not.toHaveBeenCalled();
    expect(h.preventDefault).not.toHaveBeenCalled();
  });
});
