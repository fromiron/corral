import type { ProcessRow } from '@corral/react';
import { expect, it } from 'vitest';
import { liveSteps } from './LiveSteps.tsx';

// docs/specs/features/composer-flow.md: under what a working run has written stand its last
// finished step and the ones in progress, and nothing another place already says.

type ToolStatus = Extract<ProcessRow, { kind: 'tool' }>['status'];
const tool = (id: string, status: ToolStatus, name = 'read_file'): ProcessRow =>
  ({
    kind: 'tool',
    id,
    name,
    status,
    active: status === 'requested' || status === 'allowed',
    target: null,
    sources: [],
  }) as unknown as ProcessRow;
const model = (id: string, active = false): ProcessRow =>
  ({ kind: 'model', id, active, sources: [] }) as unknown as ProcessRow;
const shown = (rows: ProcessRow[], writing?: string) =>
  liveSteps(rows, writing).steps.map((row) => row.id);

it('keeps the last finished step and up to three in progress', () => {
  expect(
    shown([
      tool('a', 'finished'),
      tool('b', 'finished'),
      tool('c', 'allowed'),
      tool('d', 'allowed'),
      tool('e', 'allowed'),
      tool('f', 'allowed'),
    ]),
  ).toEqual(['b', 'd', 'e', 'f']);
});

it('counts a failed step as the last one, so a failure is seen as it happens', () => {
  expect(shown([tool('a', 'finished'), tool('b', 'failed')])).toEqual(['b']);
});

it('leaves out a call that waits for the person and steps shown elsewhere', () => {
  const waiting = { ...tool('call', 'requested'), active: false } as ProcessRow;
  expect(shown([waiting])).toEqual([]);
  expect(
    shown([
      tool('plan', 'finished', 'update_plan'),
      tool('question', 'allowed', 'ask_user'),
      tool('tools', 'finished', 'load_tools'),
    ]),
  ).toEqual([]);
});

it('starts again after the words now being written', () => {
  const rows = [tool('a', 'finished'), model('answer'), tool('b', 'allowed')];
  expect(shown(rows, 'answer')).toEqual(['b']);
  expect(shown(rows)).toEqual(['a', 'b']);
});

it('says whether the model is at work apart from the steps', () => {
  expect(liveSteps([tool('a', 'finished'), model('next', true)], undefined).thinking).toBe(true);
  expect(liveSteps([tool('a', 'allowed')], undefined).thinking).toBe(false);
});
