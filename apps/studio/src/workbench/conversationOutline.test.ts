import type { SessionEntry } from '@corral/core';
import { expect, it } from 'vitest';
import { outlineCurrent, outlineItems, outlineTicks } from './conversationOutline.ts';

it.each([0, 1, 5, 23, 24, 25, 100, 1000])(
  'ticks cover %i messages once each, in order',
  (count) => {
    const ticks = outlineTicks(count);
    expect(ticks).toHaveLength(Math.min(count, 24));
    expect(
      ticks.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => start + i)),
    ).toEqual(Array.from({ length: count }, (_, index) => index));
    expect(ticks.every(({ start, end }) => end > start)).toBe(true);
  },
);

const entry = (entryId: string, text: string, more: Partial<SessionEntry> = {}) =>
  ({ entryId, text, state: 'started', intent: 'next', ...more }) as SessionEntry;

it('lists each message the conversation shows once, by its first written line', () => {
  const items = outlineItems({
    turns: [{ runId: 'run-0', request: 'Asked before the branch' }],
    entries: [
      entry('a', '\n\n  Fix the login   retry\nwith backoff'),
      entry('waiting', 'Queued', { state: 'queued' }),
      entry('gone', 'Removed', { state: 'dismissed' }),
      entry('steer', 'Also the tests', { intent: 'steer' }),
      entry('carried', 'Also the tests'),
      entry('files', '  '),
    ],
    runOnly: new Set(['carried']),
  });
  expect(items).toEqual([
    { id: 'branch:run-0', text: 'Asked before the branch' },
    { id: 'a', text: 'Fix the login retry' },
    { id: 'steer', text: 'Also the tests' },
    { id: 'files', text: '' },
  ]);
});

it('the message being read is the one at or before the row at the top', () => {
  const items = [
    { id: 'a', text: 'A' },
    { id: 'b', text: 'B' },
  ];
  const rows = ['imported', 'a', 'run-1', 'b', 'run-2'];
  const at = (row: string | null) => outlineCurrent(items, rows, row);
  expect([
    at('imported'),
    at('a'),
    at('run-1'),
    at('b'),
    at('run-2'),
    at('gone'),
    at(null),
  ]).toEqual([null, 'a', 'a', 'b', 'b', null, null]);
});
