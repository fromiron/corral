// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { ConversationGoalHead, GoalControl } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { GoalHead } from './GoalHead.tsx';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}${JSON.stringify(values)}` : `${namespace}.${key}`,
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const judge = { roleId: 'reviewer', modelProfile: 'profile' };
const goal = (more: Partial<ConversationGoalHead> = {}): ConversationGoalHead => ({
  goalId: 'goal_1',
  criteria: ['Every test passes', 'The report names each file'],
  maxContinuations: 5,
  roundNo: 2,
  phase: 'working',
  judge,
  currentRunId: 'run_2',
  latestResultRunId: 'run_1',
  lastJudgement: null,
  stopReason: null,
  ...more,
});

const finished = (
  roundNo: number,
  verdict: 'met' | 'unmet' | 'undetermined' | null,
  summary: string | null,
  stopReason: ConversationGoalHead['stopReason'] = null,
) => ({
  type: 'goal.round_finished' as const,
  recordedAt: '2026-12-09T00:00:00.000Z',
  payload: {
    roundNo,
    runId: `run_${roundNo}`,
    verdict,
    summary,
    judgedBy: verdict ? judge : null,
    usage: {
      work: {} as never,
      judge: { modelCallId: null, inputTokens: null, outputTokens: null },
    },
    stopReason,
    cause: verdict ? null : 'failed',
  },
});

function Head({
  head,
  revision,
  runStatus,
  onChange,
}: {
  head: ConversationGoalHead;
  revision: number;
  runStatus?: RunSummary['status'];
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <GoalHead
      sessionId="session"
      goal={head}
      runStatus={runStatus}
      revision={revision}
      open={open}
      onOpenChange={setOpen}
      onChange={onChange}
    />
  );
}

async function mount(
  head: ConversationGoalHead,
  services: {
    goalHistory?: ReturnType<typeof vi.fn>;
    controlGoal?: ReturnType<typeof vi.fn>;
    getSession?: ReturnType<typeof vi.fn>;
  } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const goalHistory = services.goalHistory ?? vi.fn(async () => ({ head, events: [] }));
  const controlGoal = services.controlGoal ?? vi.fn(async () => ({ receipt: {}, runId: null }));
  fixture.services = {
    goalHistory,
    controlGoal,
    repository: { getSession: services.getSession ?? vi.fn(async () => null) },
  };
  const onChange = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = (next: ConversationGoalHead, revision = 3, runStatus?: RunSummary['status']) =>
    act(async () =>
      root.render(
        <Head head={next} revision={revision} runStatus={runStatus} onChange={onChange} />,
      ),
    );
  await render(head);
  await act(async () => {});
  return { container, goalHistory, controlGoal, onChange, render };
}

const state = (view: HTMLElement) =>
  view.querySelector('[data-testid="goal-head"]')?.getAttribute('data-goal-state');
const stop = (view: HTMLElement) =>
  view.querySelector<HTMLButtonElement>('button[aria-label="Goal.stopLabel"]') as HTMLButtonElement;
const openRecord = (view: HTMLElement) =>
  act(async () => view.querySelector<HTMLButtonElement>('[data-testid="goal-text"]')?.click());
const clear = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-testid="goal-record"] button')].find(
    (button) => button.textContent === 'Goal.clearLabel',
  ) as HTMLButtonElement;

it('says the goal, the round of the limit and its state once, with stop at the end of the line', async () => {
  const view = await mount(goal());
  const text = view.container.textContent ?? '';
  expect(text).toContain('Every test passes');
  expect(text).toContain('Goal.more{"count":1}');
  expect(text).toContain('Goal.roundOf{"round":2,"total":6}');
  expect(text.split('Goal.state.working')).toHaveLength(2);
  expect([...view.container.querySelectorAll('button')].at(-1)).toBe(stop(view.container));
});

it.each([
  ['judging', null, 'judging'],
  ['queued', null, 'queued'],
  ['stopped', 'met', 'met'],
  ['stopped', 'continuation_limit', 'continuation_limit'],
  ['stopped', 'judgement_unavailable', 'judgement_unavailable'],
  ['stopped', 'work_failed', 'work_failed'],
  ['stopped', 'stopped', 'stopped'],
] as const)('a %s goal ended by %s reads as %s', async (phase, stopReason, expected) => {
  const view = await mount(goal({ phase, stopReason, currentRunId: null }));
  expect(state(view.container)).toBe(expected);
  expect(view.container.textContent).toContain(`Goal.state.${expected}`);
  await openRecord(view.container);
  expect(Boolean(stop(view.container))).toBe(phase !== 'stopped');
  expect(Boolean(clear())).toBe(phase === 'stopped');
});

it.each([['awaiting_user'], ['paused'], ['interrupted']] as const)(
  'a working goal whose run is %s says the run’s state, not that it is working',
  async (status) => {
    const view = await mount(goal());
    await view.render(goal(), 3, status);
    expect(view.container.textContent).toContain(`Presence.state.${status}`);
    expect(view.container.textContent).not.toContain('Goal.state.working');
    // A running run, or a goal past working, keeps the goal's own word.
    await view.render(goal(), 3, 'running');
    expect(view.container.textContent).toContain('Goal.state.working');
    await view.render(goal({ phase: 'judging' }), 3, status);
    expect(view.container.textContent).toContain('Goal.state.judging');
  },
);

it('leaves nothing to press where stop stood once the goal ends', async () => {
  const view = await mount(goal());
  await view.render(goal({ phase: 'stopped', stopReason: 'met', currentRunId: null }), 4);
  expect(
    [...view.container.querySelectorAll('button')].map((button) => button.dataset.testid),
  ).toEqual(['goal-text']);
});

it('stops a going goal with its identity and the revision read, and waits for the answer', async () => {
  let answer: () => void = () => {};
  const controlGoal = vi.fn(
    () =>
      new Promise<{ receipt: object; runId: null }>((resolve) => {
        answer = () => resolve({ receipt: {}, runId: null });
      }),
  );
  const view = await mount(goal(), { controlGoal });
  await act(async () => stop(view.container).click());
  expect(controlGoal).toHaveBeenCalledTimes(1);
  const [sessionId, command] = controlGoal.mock.calls[0] as unknown as [string, GoalControl];
  expect(sessionId).toBe('session');
  expect(command).toMatchObject({ type: 'stop_goal', goalId: 'goal_1', expectedGoalRevision: 3 });
  expect(stop(view.container).disabled).toBe(true);
  await act(async () => stop(view.container).click());
  expect(controlGoal).toHaveBeenCalledTimes(1);
  await act(async () => answer());
  expect(stop(view.container).disabled).toBe(false);
  expect(view.onChange).toHaveBeenCalled();
});

it('keeps the keyboard in the line when the stop it pressed takes the button away', async () => {
  const view = await mount(goal());
  stop(view.container).focus();
  await act(async () => stop(view.container).click());
  await view.render(goal({ phase: 'stopped', stopReason: 'stopped', currentRunId: null }), 4);
  expect(document.activeElement?.getAttribute('data-testid')).toBe('goal-text');
});

it('clears a finished goal from its record, and a lost answer sends the same command again', async () => {
  const controlGoal = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce({ receipt: {}, runId: null });
  const view = await mount(goal({ phase: 'stopped', stopReason: 'met', currentRunId: null }), {
    controlGoal,
  });
  await openRecord(view.container);
  await act(async () => clear().click());
  expect(document.querySelector('[data-testid="goal-record"] [role="alert"]')?.textContent).toBe(
    'Goal.refused',
  );
  await act(async () => clear().click());
  const [first, second] = controlGoal.mock.calls.map((call) => call[1] as GoalControl);
  expect(first).toMatchObject({ type: 'clear_goal', goalId: 'goal_1', expectedGoalRevision: 3 });
  expect(second?.commandId).toBe(first?.commandId);
  await vi.waitFor(() => expect(document.querySelector('[data-testid="goal-record"]')).toBeNull(), {
    timeout: 10_000,
  });
});

it('sends a stop the goal refused for its revision once more with the revision it reads', async () => {
  const controlGoal = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'stale'))
    .mockResolvedValueOnce({ receipt: {}, runId: null });
  const getSession = vi.fn(async () => ({
    goalRevision: 5,
    goal: goal({ phase: 'judging', currentRunId: null }),
  }));
  const view = await mount(goal(), { controlGoal, getSession });
  await act(async () => stop(view.container).click());
  const [first, second] = controlGoal.mock.calls.map((call) => call[1] as GoalControl);
  expect(second).toMatchObject({ type: 'stop_goal', goalId: 'goal_1', expectedGoalRevision: 5 });
  expect(second?.commandId).not.toBe(first?.commandId);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

it('does not stop again a goal that ended while the stop was refused', async () => {
  const controlGoal = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'stale'));
  const getSession = vi.fn(async () => ({
    goalRevision: 5,
    goal: goal({ phase: 'stopped', stopReason: 'met', currentRunId: null }),
  }));
  const view = await mount(goal(), { controlGoal, getSession });
  await act(async () => stop(view.container).click());
  expect(controlGoal).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
  expect(view.onChange).toHaveBeenCalled();
});

it('says a command the goal refused for another reason', async () => {
  const controlGoal = vi.fn().mockRejectedValue(new ApiError(404, 'TARGET_NOT_FOUND', 'gone'));
  const view = await mount(goal(), { controlGoal });
  await act(async () => stop(view.container).click());
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('Goal.refused');
});

it('opens every criterion and each finished round with its judgement', async () => {
  const head = goal({ phase: 'stopped', stopReason: 'judgement_unavailable', roundNo: 3 });
  const view = await mount(head, {
    goalHistory: vi.fn(async () => ({
      head,
      events: [
        { type: 'goal.set', recordedAt: '', payload: { roundNo: 1, runId: 'run_1' } },
        finished(1, 'unmet', 'Two tests still fail'),
        finished(2, 'undetermined', 'The report was not found'),
        finished(3, null, null, 'judgement_unavailable'),
      ],
    })),
  });
  await openRecord(view.container);
  const record = document.querySelector('[data-testid="goal-record"]');
  const lists = [...(record?.querySelectorAll('ol') ?? [])];
  expect([...(lists[0]?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
    'Every test passes',
    'The report names each file',
  ]);
  expect([...(lists[1]?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
    'Goal.round{"round":1}Goal.verdict.unmetTwo tests still fail',
    'Goal.round{"round":2}Goal.verdict.undeterminedThe report was not found',
    'Goal.round{"round":3}Goal.state.judgement_unavailable',
  ]);
});
