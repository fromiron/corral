import type { RunEvent } from '@corral/contracts';
import { expect, it } from 'vitest';
import {
  emptyProjection,
  pendingInteractions,
  type RunProjection,
  requestWaits,
} from '../src/index.ts';

const at = (minute: number) => `2026-12-23T01:${String(minute).padStart(2, '0')}:00.000Z`;
const event = (type: string, minute: number, payload: object) =>
  ({ type, recordedAt: at(minute), payload }) as unknown as RunEvent;
const asked = (requestId: string, minute: number, type = 'user_input.requested') =>
  event(type, minute, { requestId, executionId: 'exec_1', attemptNo: 1 });
const approvalAsked = (approvalId: string, minute: number) =>
  event('approval.requested', minute, { approvalId });
const run = (approvals: object[] = [], status = 'awaiting_user') =>
  ({
    ...emptyProjection('run_1'),
    status,
    executions: { exec_1: { status: 'waiting_approval', attemptNo: 1 } },
    approvals: Object.fromEntries(
      (approvals as { approvalId: string }[]).map((a) => [
        a.approvalId,
        { status: 'pending', kind: 'user_action', ...a },
      ]),
    ),
  }) as unknown as RunProjection;

it('names each kind of response once, in the order the waiting began', () => {
  const events = [
    asked('q_1', 1),
    approvalAsked('a_1', 2),
    asked('ext_1', 3, 'extension.ui_requested'),
    approvalAsked('secret_1', 4),
    approvalAsked('limit_1', 5),
  ];
  const projection = run([
    { approvalId: 'limit_1', limit: { kind: 'no_progress', used: 6, max: 6 } },
    { approvalId: 'secret_1', tool: { purpose: 'secret' }, secretRequest: {} },
    { approvalId: 'a_1', tool: { purpose: 'check' } },
  ]);
  expect(requestWaits(events, projection)).toEqual({
    waits: ['question', 'approval', 'secret', 'continue'],
    since: at(1),
  });
});

it('keeps approvals without a waiting execution and shows only current questions when one waits', () => {
  const projection = run([{ approvalId: 'review' }]);
  const question = asked('q_1', 1);
  const history = () => [question, asked('q_2', 2), asked('q_2', 3, 'user_input.answered')];
  const approval = { kind: 'approval', approval: projection.approvals.review };
  expect(pendingInteractions(history, { ...projection, executions: {} })).toEqual([approval]);
  expect(pendingInteractions(history, projection)).toEqual([
    approval,
    { kind: 'question', event: question },
  ]);
  expect(pendingInteractions(history, { ...projection, status: 'cancelling' })).toEqual([]);
});

it('drops an answered request and counts from the oldest one still open', () => {
  const events = [
    asked('q_1', 1),
    approvalAsked('a_old', 2),
    approvalAsked('a_1', 6),
    asked('q_1', 7, 'user_input.answered'),
  ];
  const projection = run([
    { approvalId: 'a_old', status: 'approved' },
    { approvalId: 'a_1', tool: { purpose: 'check' } },
  ]);
  expect(requestWaits(events, projection)).toEqual({ waits: ['approval'], since: at(6) });
});

it('says nothing when no request is open or the run has ended', () => {
  expect(requestWaits([], run())).toBeNull();
  expect(requestWaits([asked('q_1', 1)], run([], 'cancelled'))).toBeNull();
});

it('points at the call that waited longest, by its body and fingerprint alone', () => {
  const tool = (name: string, purpose = 'tool') => ({
    purpose,
    bodyRef: `body_${name}`,
    fingerprint: name,
  });
  const events = [approvalAsked('check', 1), approvalAsked('late', 3), approvalAsked('early', 2)];
  const projection = run([
    { approvalId: 'late', tool: tool('late') },
    { approvalId: 'check', tool: tool('check', 'check') },
    { approvalId: 'early', tool: tool('early') },
  ]);
  expect(requestWaits(events, projection)).toEqual({
    waits: ['approval'],
    since: at(1),
    call: { bodyRef: 'body_early', fingerprint: 'early' },
  });
});
