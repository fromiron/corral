import type { CorralDefinition, RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { criteriaBoard, criteriaVersions, criterionRef } from '../src/run/criteria.ts';

// docs/specs/features/criteria-links.md: a review issue names a criterion only as its record does.

let seq = 0;
const ev = (type: string, payload: Record<string, unknown>) =>
  ({ type, runSeq: ++seq, eventId: `evt_${seq}`, payload }) as unknown as RunEvent;

const definition = (criteria: string[], review = true) =>
  ({
    roles: [
      { id: 'writer', outputContract: 'draft' },
      ...(review ? [{ id: 'checker', outputContract: 'review' }] : []),
    ],
    nodes: [
      { id: 'write', type: 'agent', roleId: 'writer' },
      ...(review ? [{ id: 'check', type: 'agent', roleId: 'checker' }] : []),
    ],
    input: { brief: 'Do it', criteria },
  }) as unknown as CorralDefinition;

const patched = ev('patch.committed', {
  patchId: 'patch_1',
  kind: 'criteria',
  scope: { nodeId: null },
  before: { criteriaVersionId: 'crit_1' },
  after: { criteriaVersionId: 'crit_2', criteria: ['A2', 'B2', 'C2'] },
  controlRevision: 1,
});

const review = (
  id: string,
  criteriaVersionId: string,
  verdict: string,
  issues: [criterionId: string, reason: string][],
  round?: number,
) => ({
  reviewVersionId: id,
  targetVersionId: 'artv_draft',
  criteriaVersionId,
  verdict,
  stale: false,
  newCriteriaVersionId: null,
  issues: issues.map(([criterionId, reason]) => ({
    criterionId,
    reason,
    severity: 'required',
    evidenceRefs: [],
  })),
  round,
});

function projection(reviews: ReturnType<typeof review>[], current: string | null = 'crit_1') {
  return {
    currentCriteriaVersionId: current,
    patches:
      current === 'crit_2'
        ? { patch_1: { ...patched.payload, executionIds: [], iterationIds: ['iter_2'] } }
        : {},
    reviews: Object.fromEntries(reviews.map((r) => [r.reviewVersionId, r])),
    artifacts: Object.fromEntries(
      reviews.map((r) => [r.reviewVersionId, { authorExecutionId: `exec_${r.reviewVersionId}` }]),
    ),
    executions: Object.fromEntries(
      reviews.map((r) => [
        `exec_${r.reviewVersionId}`,
        { iterationId: r.round ? `iter_${r.round}` : null },
      ]),
    ),
    iterations: { iter_1: { no: 1 }, iter_2: { no: 2 } },
  } as unknown as RunProjection;
}

describe('criteriaVersions', () => {
  it('reads the versions from the projection, which a conversation holds without the run’s events', () => {
    const versions = criteriaVersions(projection([], 'crit_2'), definition(['A', 'B']));
    expect([...versions.keys()]).toEqual(['crit_1', 'crit_2']);
    expect(versions.get('crit_1')?.lines).toEqual(['A', 'B']);
    expect(versions.get('crit_2')?.lines).toEqual(['A2', 'B2', 'C2']);
    expect([...criteriaVersions(projection([]), definition(['A'])).keys()]).toEqual(['crit_1']);
  });
});

it('leaves the starting version unknown when a criteria patch does not say what it replaced', () => {
  const lost = {
    ...projection([], 'crit_2'),
    patches: {
      patch_1: { ...patched.payload, before: {}, executionIds: [], iterationIds: ['iter_2'] },
    },
  } as unknown as RunProjection;
  const versions = criteriaVersions(lost, definition(['A', 'B']));
  expect([...versions.keys()]).toEqual(['crit_2']);
  expect(criteriaBoard(lost, definition(['A', 'B']), null)?.changed).toBe(true);
});

describe('criterionRef', () => {
  const versions = criteriaVersions(projection([], 'crit_2'), definition(['A', 'B']));

  it('resolves a numbered id against the version the review read, not the current one', () => {
    expect(criterionRef(versions, 'crit_1', 'c2')).toEqual({ kind: 'line', no: 2, text: 'B' });
    expect(criterionRef(versions, 'crit_2', 'c3')).toEqual({ kind: 'line', no: 3, text: 'C2' });
  });

  it('links nothing the record does not name', () => {
    expect(criterionRef(versions, 'crit_1', 'c3')).toEqual({ kind: 'none', id: 'c3' });
    expect(criterionRef(versions, 'crit_1', 'c0')).toEqual({ kind: 'none', id: 'c0' });
    expect(criterionRef(versions, 'crit_1', 'criterion_1')).toEqual({
      kind: 'none',
      id: 'criterion_1',
    });
    expect(criterionRef(versions, 'crit_9', 'c1')).toEqual({ kind: 'none', id: 'c1' });
    expect(criterionRef(versions, 'crit_1', 'general')).toEqual({ kind: 'general' });
    expect(criterionRef(versions, 'crit_1', 'review_format')).toEqual({ kind: 'unread' });
  });

  it('links no number when a criterion holds a line break, since the reviewer counted lines', () => {
    const broken = criteriaVersions(projection([]), definition(['A\nmore', 'B']));
    expect(criterionRef(broken, 'crit_1', 'c2')).toEqual({ kind: 'none', id: 'c2' });
  });
});

describe('criteriaBoard', () => {
  it('puts each issue under the line it names, the latest review first, and the verdict once', () => {
    const board = criteriaBoard(
      projection([
        review(
          'rev_1',
          'crit_1',
          'revise',
          [
            ['c2', 'No source.'],
            ['general', 'Too long.'],
          ],
          1,
        ),
        review(
          'rev_2',
          'crit_1',
          'revise',
          [
            ['c2', 'Still no source.'],
            ['c7', 'Odd.'],
          ],
          2,
        ),
      ]),
      definition(['A', 'B']),
      null,
    );
    expect(
      board?.lines.map((line) => [line.no, line.text, line.issues.map((i) => i.reason)]),
    ).toEqual([
      [1, 'A', []],
      [2, 'B', ['Still no source.', 'No source.']],
    ]);
    expect(board?.lines[1]?.issues.map((i) => [i.reviewVersionId, i.round, i.latest])).toEqual([
      ['rev_2', 2, true],
      ['rev_1', 1, false],
    ]);
    expect(board?.outside.map((i) => i.reason)).toEqual(['Odd.', 'Too long.']);
    expect(board?.last).toEqual({ reviewVersionId: 'rev_2', verdict: 'revise', round: 2 });
    expect(board?.judged).toBe(true);
    expect(board?.earlier).toBe(0);
  });

  it('puts an advice under the line it named and nowhere when it named none', () => {
    const advice = (
      adviceId: string,
      criterion?: [string, string],
      note: string | null = null,
    ) => ({
      adviceId,
      observerExecutionId: 'exec_outrider',
      targetExecutionId: 'exec_writer',
      severity: 'concern',
      delivery: note ? 'preserve' : 'next_request',
      directiveId: note ? null : `dir_${adviceId}`,
      note,
      ...(criterion
        ? { criterion: { criterionId: criterion[0], criteriaVersionId: criterion[1] } }
        : {}),
      acceptedSeq: Number(adviceId.at(-1)),
    });
    const board = criteriaBoard(
      {
        ...projection([], 'crit_2'),
        advice: {
          adv_1: advice('adv_1', ['c2', 'crit_2']),
          adv_2: advice('adv_2'),
          adv_3: advice('adv_3', ['c9', 'crit_2'], 'Kept after the end.'),
          adv_4: advice('adv_4', ['c1', 'crit_1']),
          adv_5: advice('adv_5', ['c1', 'crit_2']),
        },
        directives: {
          dir_adv_1: { text: 'No source for B2.', status: 'delivered' },
          dir_adv_2: { text: 'Shorter.', status: 'delivered' },
          dir_adv_4: { text: 'About the old first line.', status: 'delivered' },
          dir_adv_5: { text: 'Refused.', status: 'rejected' },
        },
      } as unknown as RunProjection,
      definition(['A', 'B']),
      null,
    );
    expect(board?.lines.map((line) => line.advice.map((item) => item.text))).toEqual([
      [],
      ['No source for B2.'],
      [],
    ]);
    expect(board?.lines[1]?.advice[0]).toMatchObject({
      adviceId: 'adv_1',
      severity: 'concern',
      observerExecutionId: 'exec_outrider',
      targetExecutionId: 'exec_writer',
    });
    expect(board?.outsideAdvice.map((item) => item.text)).toEqual(['Kept after the end.']);
  });

  it('says nobody judges the criteria in a team without a review step', () => {
    const board = criteriaBoard(projection([]), definition(['A'], false), null);
    expect(board?.judged).toBe(false);
    expect(board?.last).toBeNull();
    expect(board?.lines).toEqual([{ no: 1, text: 'A', issues: [], advice: [] }]);
  });

  it('shows the criteria in force and only counts reviews of an earlier version', () => {
    const board = criteriaBoard(
      projection([review('rev_1', 'crit_1', 'revise', [['c1', 'Old.']], 1)], 'crit_2'),
      definition(['A', 'B']),
      null,
    );
    expect(board?.lines.map((line) => line.text)).toEqual(['A2', 'B2', 'C2']);
    expect(board?.lines.flatMap((line) => line.issues)).toEqual([]);
    expect(board?.earlier).toBe(1);
    expect(board?.changed).toBe(true);
    expect(board?.last).toBeNull();
  });

  it('stays on the version the round runs under until changed criteria take effect', () => {
    const waiting = {
      ...projection([review('rev_1', 'crit_1', 'revise', [['c1', 'Old.']], 1)], 'crit_2'),
      patches: { patch_1: { ...patched.payload, executionIds: [], iterationIds: [] } },
    } as unknown as RunProjection;
    const board = criteriaBoard(waiting, definition(['A', 'B']), null);
    expect(board?.lines.map((line) => line.text)).toEqual(['A', 'B']);
    expect(board?.lines[0]?.issues.map((issue) => issue.reason)).toEqual(['Old.']);
    expect(board?.pending).toBe(true);
    expect(board?.changed).toBe(false);
    expect(board?.earlier).toBe(0);
  });

  it('names the decision only when the run started with the very lines the handoff passed', () => {
    const handoff = {
      sourceSessionId: 'session_meeting',
      sourceTitle: 'Checkout meeting',
      sourceDeleted: false,
      criteria: ['A', 'B'],
    };
    const same = criteriaBoard(projection([]), definition(['A', 'B']), handoff);
    expect(same?.decision).toEqual({
      sourceSessionId: 'session_meeting',
      title: 'Checkout meeting',
      deleted: false,
    });
    const other = criteriaBoard(projection([]), definition(['A', 'B ']), handoff);
    expect(other?.decision).toBeNull();
    const none = criteriaBoard(projection([]), definition(['A', 'B']), {
      ...handoff,
      criteria: undefined,
    });
    expect(none?.decision).toBeNull();
  });

  it('has no board without criteria on record', () => {
    expect(criteriaBoard(projection([], null), definition(['A']), null)).toBeNull();
  });
});
