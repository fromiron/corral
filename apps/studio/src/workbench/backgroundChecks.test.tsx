// @vitest-environment jsdom
import type { CheckQueueEntry } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import { CHECK_TURN_MS, checksOpen, checkTurns } from './backgroundChecks.ts';
import { useBriefReading } from './briefReading.ts';
import type { Read } from './reading.ts';
import { bundleCheck, resultBundle } from './runResult.fixture.ts';
import { useReviewSettlement, useRunResultBundle } from './runResultData.ts';

const services = vi.hoisted(() => ({
  workspaces: { runResultBundle: vi.fn(), proofBrief: vi.fn() },
}));
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(() => unmount());
  vi.useRealTimers();
  services.workspaces.runResultBundle.mockReset();
  services.workspaces.proofBrief.mockReset();
});

const queued = (state: CheckQueueEntry['state']): CheckQueueEntry => ({
  commandId: 'command_unit',
  name: 'unit',
  state,
  reason: state === 'waiting' ? 'run_live' : null,
  attempts: 0,
});

it('turns only the row whose automatic checks are open, every three seconds, until they end', () => {
  vi.useFakeTimers();
  const waiting = vi.fn();
  const settled = vi.fn();
  const leave = [checkTurns.subscribe('a', waiting), checkTurns.subscribe('b', settled)];
  expect(vi.getTimerCount()).toBe(0);
  checkTurns.note('a', true);
  checkTurns.note('b', false);
  vi.advanceTimersByTime(CHECK_TURN_MS);
  expect([checkTurns.read('a'), checkTurns.read('b')]).toEqual([1, 0]);
  expect([waiting.mock.calls.length, settled.mock.calls.length]).toEqual([1, 0]);
  vi.advanceTimersByTime(CHECK_TURN_MS);
  expect(checkTurns.read('a')).toBe(2);
  checkTurns.note('a', false);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(CHECK_TURN_MS * 3);
  expect(waiting).toHaveBeenCalledTimes(2);
  for (const stop of leave) stop();
});

it('stops turning when the waiting row leaves the screen, and a late answer for it starts nothing', () => {
  vi.useFakeTimers();
  const stop = checkTurns.subscribe('gone', () => {});
  checkTurns.note('gone', true);
  expect(vi.getTimerCount()).toBe(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
  checkTurns.note('gone', true);
  expect(vi.getTimerCount()).toBe(0);
});

it('counts a waiting or running automatic check as open and a skipped one as closed', () => {
  expect(checksOpen(resultBundle({ checkQueue: [queued('skipped'), queued('waiting')] }))).toBe(
    true,
  );
  expect(checksOpen(resultBundle({ checkQueue: [queued('running')] }))).toBe(true);
  expect(checksOpen(resultBundle({ checkQueue: [queued('skipped')] }))).toBe(false);
  expect(checksOpen(null)).toBe(false);
});

it('a result whose automatic check waits is read again until its verdict is in, and no more after', async () => {
  vi.useFakeTimers();
  const waiting = resultBundle({ checkQueue: [queued('waiting')] });
  const checked = resultBundle({ checks: [bundleCheck('unit', 'pass', { match: 'end_tree' })] });
  services.workspaces.runResultBundle.mockResolvedValueOnce(waiting).mockResolvedValue(checked);
  const seen: { current: Read<unknown> | null } = { current: null };
  function Probe() {
    seen.current = useRunResultBundle('session', 'run_2');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  roots.push(() => root.unmount());
  act(() => root.render(<Probe />));
  await act(async () => {});
  expect(seen.current).toEqual({ state: 'ready', value: waiting });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
  });
  expect(seen.current).toEqual({ state: 'ready', value: checked });
  expect(services.workspaces.runResultBundle).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(CHECK_TURN_MS * 3);
  });
  expect(services.workspaces.runResultBundle).toHaveBeenCalledTimes(2);
});

it('shares the answer poll with a reader, which takes over after the answer closes', async () => {
  vi.useFakeTimers();
  const { runResultBundle, proofBrief } = services.workspaces;
  runResultBundle.mockResolvedValue(resultBundle({ checkQueue: [queued('running')] }));
  proofBrief.mockResolvedValue({ sessionId: 'session', headTree: 'b'.repeat(40) });
  function Reader() {
    useBriefReading('session', undefined, true, 0, { withDetails: true });
    useReviewSettlement('session', 'run_2');
    return null;
  }
  function Answer() {
    useRunResultBundle('session', 'run_2');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  roots.push(() => root.unmount());
  const render = (answer: boolean) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <Reader />
          {answer && <Answer />}
        </IntlProvider>,
      ),
    );
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
    });
  await render(true);
  expect(runResultBundle).toHaveBeenCalledExactlyOnceWith('session', 'run_2');
  await tick();
  expect(runResultBundle).toHaveBeenCalledTimes(2);
  await render(false);
  expect(proofBrief).toHaveBeenCalledTimes(1);
  runResultBundle.mockResolvedValue(resultBundle({ checkQueue: [queued('skipped')] }));
  await tick();
  expect(proofBrief).toHaveBeenCalledTimes(2);
  await tick();
  expect(runResultBundle).toHaveBeenCalledTimes(3);
});

it.each(['before', 'after'])(
  'updates only the open Brief whose checks settle %s the answer is read',
  async (timing) => {
    vi.useFakeTimers();
    const sessionReview = { guide: false, check: null, integration: null, pullRequest: null };
    const running = resultBundle({ sessionReview, checkQueue: [queued('running')] });
    const settled = resultBundle({ sessionReview, checks: [bundleCheck('unit', 'pass')] });
    const { runResultBundle, proofBrief } = services.workspaces;
    runResultBundle.mockResolvedValue(running);
    proofBrief.mockResolvedValue({
      sessionId: 'session',
      headTree: 'b'.repeat(40),
      overallProvenance: { kind: 'stale' },
    });
    function Panel({ id }: { id: string }) {
      const { read } = useBriefReading(id, undefined, true, 0, { withDetails: true });
      return <p>{read.value?.overallProvenance.kind}</p>;
    }
    function Answer() {
      useRunResultBundle('session', 'run_2');
      return null;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    roots.push(() => root.unmount());
    const render = (withAnswers: boolean) =>
      act(async () =>
        root.render(
          <IntlProvider locale="en">
            {withAnswers && <Answer />}
            {withAnswers && <Answer />}
            <Panel id="session" />
            <Panel id="other" />
          </IntlProvider>,
        ),
      );
    await render(timing === 'after');
    expect(container.textContent).toBe('stalestale');
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
      });
    await tick();
    expect(proofBrief).toHaveBeenCalledTimes(2);
    runResultBundle.mockResolvedValue(settled);
    proofBrief.mockResolvedValue({ overallProvenance: { kind: 'observed' } });
    if (timing === 'before') await render(true);
    else await tick();
    expect(container.textContent).toBe('observedstale');
    await tick();
    expect(proofBrief).toHaveBeenCalledTimes(3);
    expect(runResultBundle).toHaveBeenCalledTimes(timing === 'before' ? 2 : 6);
  },
);

it('refreshes checks that settle while a capture is running, then refreshes the photos', async () => {
  vi.useFakeTimers();
  const { runResultBundle, proofBrief } = services.workspaces;
  const autoCapture = { state: 'approved', status: 'capturing', revision: 2 } as const;
  runResultBundle
    .mockResolvedValueOnce(resultBundle({ autoCapture, checkQueue: [queued('running')] }))
    .mockResolvedValueOnce(resultBundle({ autoCapture }))
    .mockResolvedValue(resultBundle({ autoCapture: { ...autoCapture, status: 'completed' } }));
  proofBrief.mockResolvedValue({ sessionId: 'session' });
  function Reader() {
    useBriefReading('session', undefined, true, 0, { withDetails: true });
    useReviewSettlement('session', 'run_2', true);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  roots.push(() => root.unmount());
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <Reader />
      </IntlProvider>,
    ),
  );
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_TURN_MS);
    });
  await tick();
  expect(proofBrief).toHaveBeenCalledTimes(2);
  await tick();
  expect(proofBrief).toHaveBeenCalledTimes(3);
  await tick();
  expect(runResultBundle).toHaveBeenCalledTimes(3);
});
