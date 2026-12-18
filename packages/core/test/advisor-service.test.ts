import { describe, expect, it } from 'vitest';
import {
  type AdvisorAction,
  type AdvisorSchedule,
  advisorSchedule,
  advisorsSettled,
  onAdvisorStopped,
  onExecutionEnded,
  onFlowEnded,
  onModelFinished,
  onReviewEnded,
} from '../src/advisor/service.ts';

// The advisor's review schedule (docs/specs/features/advisor.md, 계약), as a table of steps.

type Input =
  | ['call', string]
  | ['uncounted', string]
  | ['ended', string]
  | ['reviewed']
  | ['stopped']
  | ['flow'];

function play(start: AdvisorSchedule, inputs: Input[]) {
  let state = start;
  const actions: AdvisorAction[][] = [];
  for (const input of inputs) {
    const step =
      input[0] === 'call'
        ? onModelFinished(state, { executionId: input[1], counts: true })
        : input[0] === 'uncounted'
          ? onModelFinished(state, { executionId: input[1], counts: false })
          : input[0] === 'ended'
            ? onExecutionEnded(state, { executionId: input[1] })
            : input[0] === 'reviewed'
              ? onReviewEnded(state)
              : input[0] === 'stopped'
                ? onAdvisorStopped(state)
                : onFlowEnded(state);
    state = step.state;
    actions.push(step.actions);
  }
  return { state, actions };
}

const one = (interval = 3) => advisorSchedule(true, interval);
const review = (executionId: string): AdvisorAction => ({
  kind: 'review',
  executionId,
});
const finish: AdvisorAction = { kind: 'finish' };

describe('advisor review schedule', () => {
  it.each<[string, Input[], AdvisorAction[][]]>([
    [
      'a review starts when the interval is reached, not before',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
      ],
      [[], [], [review('e1')]],
    ],
    [
      'calls that are not answers are not counted',
      [
        ['call', 'e1'],
        ['uncounted', 'e1'],
        ['uncounted', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
      ],
      [[], [], [], [], [review('e1')]],
    ],
    [
      'six calls during a review become one next review',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['reviewed'],
        ['reviewed'],
      ],
      [[], [], [review('e1')], [], [], [], [], [], [], [review('e1')], []],
    ],
    [
      'two watched executions are reviewed one after the other, in order',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e2'],
        ['call', 'e1'],
        ['call', 'e2'],
        ['call', 'e2'],
        ['reviewed'],
        ['reviewed'],
      ],
      [[], [], [], [review('e1')], [], [], [review('e2')], []],
    ],
    [
      'counts are kept per execution: a retry starts from zero',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e2'],
        ['call', 'e2'],
        ['call', 'e1'],
      ],
      [[], [], [], [], [review('e1')]],
    ],
    [
      'an ended execution gets one last review',
      [['call', 'e1'], ['ended', 'e1'], ['reviewed']],
      [[], [review('e1')], []],
    ],
    [
      'an execution that ends while its review is queued keeps that one review',
      [
        ['call', 'e2'],
        ['call', 'e2'],
        ['call', 'e2'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['ended', 'e1'],
        ['reviewed'],
        ['reviewed'],
      ],
      [[], [], [review('e2')], [], [], [], [], [review('e1')], []],
    ],
    [
      'an execution that ends during its own review is read once more',
      [['call', 'e1'], ['call', 'e1'], ['call', 'e1'], ['ended', 'e1'], ['reviewed']],
      [[], [], [review('e1')], [], [review('e1')]],
    ],
    [
      'the count starts again once a review is scheduled',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['reviewed'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
      ],
      [[], [], [review('e1')], [], [], [], [review('e1')]],
    ],
    [
      'queued reviews start in the order they were scheduled',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['ended', 'e2'],
        ['ended', 'e3'],
        ['reviewed'],
        ['reviewed'],
        ['reviewed'],
      ],
      [[], [], [review('e1')], [], [], [review('e2')], [review('e3')], []],
    ],
    ['the flow ending finishes an idle advisor', [['flow']], [[finish]]],
    [
      'the flow ending waits for the queue and the running review',
      [
        ['call', 'e1'],
        ['ended', 'e1'],
        ['call', 'e2'],
        ['ended', 'e2'],
        ['flow'],
        ['reviewed'],
        ['reviewed'],
      ],
      [[], [review('e1')], [], [], [], [review('e2')], [finish]],
    ],
    [
      'a stopped advisor never reviews again and does not hold the end',
      [
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['stopped'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['call', 'e1'],
        ['ended', 'e1'],
        ['reviewed'],
        ['flow'],
      ],
      [[], [], [review('e1')], [], [], [], [], [], [], []],
    ],
  ])('%s', (_name, inputs, expected) => {
    expect(play(one(), inputs).actions).toEqual(expected);
  });

  it('the interval is the advisor’s own', () => {
    expect(play(one(1), [['call', 'e1'], ['reviewed'], ['call', 'e1']]).actions).toEqual([
      [review('e1')],
      [],
      [review('e1')],
    ]);
  });

  it('holds the run open during one final review and ignores late calls and repeated settlement', () => {
    const scheduled = onModelFinished(one(1), { executionId: 'active', counts: true });
    const ending = onFlowEnded(scheduled.state);
    expect(advisorsSettled(ending.state)).toBe(false);
    const result = onReviewEnded(ending.state);
    expect(result.actions).toEqual([finish]);
    expect(advisorsSettled(result.state)).toBe(true);
    expect(
      play(result.state, [['call', 'active'], ['ended', 'active'], ['reviewed'], ['flow']]).actions,
    ).toEqual([[], [], [], []]);
  });

  it('a disabled advisor never starts a review or holds the run open', () => {
    const result = play(advisorSchedule(false, 1), [['call', 'main'], ['ended', 'main'], ['flow']]);
    expect(result.actions).toEqual([[], [], []]);
    expect(advisorsSettled(result.state)).toBe(true);
  });
});
