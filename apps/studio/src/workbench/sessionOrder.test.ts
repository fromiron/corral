import { describe, expect, it } from 'vitest';
import {
  bySidebarOrder,
  sessionJumpTarget,
  sessionStepTarget,
  sidebarSessionOrder,
} from './sessionOrder.ts';

const session = (sessionId: string, projectId: string, updatedAt: string, pinned = false) => ({
  sessionId,
  projectId,
  updatedAt,
  pinned,
});

const sessions = [
  session('old', 'p1', '2026-11-01T00:00:00Z'),
  session('pinned', 'p1', '2026-10-01T00:00:00Z', true),
  session('new', 'p1', '2026-11-05T00:00:00Z'),
  session('other', 'p2', '2026-11-06T00:00:00Z'),
];

describe('session order shared by the sidebar and Mod+digit', () => {
  it('puts pinned sessions first, then the most recently updated', () => {
    expect([...sessions].sort(bySidebarOrder).map((s) => s.sessionId)).toEqual([
      'pinned',
      'other',
      'new',
      'old',
    ]);
  });

  it('jumps to the Nth session of the current project in that order', () => {
    expect(sessionJumpTarget(sessions, 'p1', 1)?.sessionId).toBe('pinned');
    expect(sessionJumpTarget(sessions, 'p1', 2)?.sessionId).toBe('new');
    expect(sessionJumpTarget(sessions, 'p1', 3)?.sessionId).toBe('old');
  });

  it('never jumps into another project or past the list', () => {
    expect(sessionJumpTarget(sessions, 'p2', 2)).toBeUndefined();
    expect(sessionJumpTarget(sessions, 'p1', 4)).toBeUndefined();
    expect(sessionJumpTarget(sessions, undefined, 1)).toBeUndefined();
  });
});

describe('previous and next conversation follow the sidebar as it shows', () => {
  const projects = [{ projectId: 'p2' }, { projectId: 'p1' }, { projectId: 'p3' }];
  const all = [
    ...sessions,
    { ...session('child', 'p1', '2026-09-01T00:00:00Z'), parentSessionId: 'old' },
    { ...session('settled', 'p1', '2026-11-07T00:00:00Z'), triage: { settled: true } },
    session('third', 'p3', '2026-11-02T00:00:00Z'),
  ];

  it('walks the project groups top to bottom, a sub-session under its parent, settled ones left out', () => {
    expect(sidebarSessionOrder(projects, all, {})).toEqual([
      'pinned',
      'other',
      'new',
      'old',
      'child',
      'third',
    ]);
  });

  it('skips the conversations of a collapsed project', () => {
    expect(sidebarSessionOrder(projects, all, { p1: true })).toEqual(['pinned', 'other', 'third']);
  });

  it('moves a pinned child above projects and restores its family position on unpin', () => {
    const child = { ...session('pin-child', 'p1', '2026-12-01', true), parentSessionId: 'old' };
    const items = [...sessions, child];
    expect(sidebarSessionOrder(projects, items, {})).toEqual([
      'pin-child',
      'pinned',
      'other',
      'new',
      'old',
    ]);
    expect(sessionJumpTarget(items, 'p1', 1)?.sessionId).toBe('pin-child');
    expect(sidebarSessionOrder(projects, items, { ':pinned': true })).toEqual([
      'other',
      'new',
      'old',
    ]);
    expect(sidebarSessionOrder(projects, [...sessions, { ...child, pinned: false }], {})).toEqual([
      'pinned',
      'other',
      'old',
      'pin-child',
      'new',
    ]);
  });

  it('steps one row and goes round at the ends', () => {
    const order = ['a', 'b', 'c'];
    expect(sessionStepTarget(order, 'b', 1)).toBe('c');
    expect(sessionStepTarget(order, 'b', -1)).toBe('a');
    expect(sessionStepTarget(order, 'c', 1)).toBe('a');
    expect(sessionStepTarget(order, 'a', -1)).toBe('c');
  });

  it('from a screen that is no listed conversation, next opens the first and previous the last', () => {
    expect(sessionStepTarget(['a', 'b'], undefined, 1)).toBe('a');
    expect(sessionStepTarget(['a', 'b'], 'hidden', -1)).toBe('b');
  });

  it('has nowhere to go with one conversation or none', () => {
    expect(sessionStepTarget(['a'], 'a', 1)).toBeUndefined();
    expect(sessionStepTarget([], undefined, 1)).toBeUndefined();
  });
});

it('counts the same active rows for number jumps and sidebar steps, excluding even archived pins', () => {
  const items = [
    ...sessions,
    { ...session('archived', 'p1', '2027', true), archivedAt: '2027' },
    { ...session('settled', 'p1', '2027'), triage: { settled: true } },
  ];
  const expected = ['pinned', 'new', 'old'];
  expect([1, 2, 3, 4].map((d) => sessionJumpTarget(items, 'p1', d)?.sessionId)).toEqual([
    ...expected,
    undefined,
  ]);
  expect(sidebarSessionOrder([{ projectId: 'p1' }], items, {})).toEqual(expected);
});
