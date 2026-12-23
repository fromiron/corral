import type { NeedsYouItem } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import { inboxEntries, openPlaces, settlePlaces } from './inbox.ts';
import { destinationHref, inboxDestination, notificationDestination } from './notifications.ts';
import { validateReviewSearch, validateSessionSearch } from './panels/routes.ts';

// docs/specs/features/inbox.md: the column's order and the notification targets.

const KINDS: NeedsYouItem['kind'][] = ['decision', 'uncertain_write', 'uncertain_terminal'];

const item = (
  kind: NeedsYouItem['kind'],
  sessionId = 'session_a',
  extra: Partial<NeedsYouItem> = {},
): NeedsYouItem => ({
  projectId: 'alpha',
  kind,
  sessionId,
  sessionTitle: `Title ${sessionId}`,
  runId: kind === 'decision' ? `run_${sessionId}` : null,
  detail: null,
  ...(kind === 'uncertain_terminal' ? { terminalId: `pty_${sessionId}` } : {}),
  ...extra,
});

it('keys repeated items apart and keeps each key to its project, kind, session and run', () => {
  const entries = inboxEntries([
    item('uncertain_write'),
    item('uncertain_write'),
    item('decision'),
  ]);
  expect(new Set(entries.map((entry) => entry.key)).size).toBe(3);
  const [other] = inboxEntries([item('decision', 'session_a', { projectId: 'beta' })]);
  expect(other?.key).not.toBe(entries[2]?.key);
  const [later] = inboxEntries([item('decision', 'session_a', { runId: 'run_later' })]);
  expect(later?.key).not.toBe(entries[2]?.key);
});

const waiting = (sessionId: string, since?: string) =>
  item('decision', sessionId, since ? { since } : {});
const said = (places: ReturnType<typeof settlePlaces>) =>
  places.map((place) => `${place.item.sessionId}${place.gone ? ' gone' : ''}`);

it('puts the longest waiting first, then moves nothing already in the column', () => {
  const first = settlePlaces(
    [],
    inboxEntries([
      waiting('c', '2026-12-23T03:00:00.000Z'),
      waiting('unknown'),
      waiting('a', '2026-12-23T01:00:00.000Z'),
      waiting('b', '2026-12-23T02:00:00.000Z'),
    ]),
  );
  expect(said(first)).toEqual(['a', 'b', 'c', 'unknown']);
  // Its question answered, a waits on since a later request; d has waited longer than anyone.
  const next = settlePlaces(
    first,
    inboxEntries([
      waiting('d', '2026-12-23T00:00:00.000Z'),
      waiting('a', '2026-12-23T09:00:00.000Z'),
      waiting('c', '2026-12-23T03:00:00.000Z'),
      waiting('unknown'),
    ]),
  );
  expect(said(next)).toEqual(['a', 'b gone', 'c', 'unknown', 'd']);
  // b's run waits again: it comes as a new item instead of its folded line.
  const again = settlePlaces(
    next,
    inboxEntries([waiting('b', '2026-12-23T10:00:00.000Z'), waiting('a')]),
  );
  expect(said(again)).toEqual(['a', 'c gone', 'unknown gone', 'd gone', 'b']);
});

it('opens the first three runs that wait and the one the person unfolded', () => {
  const entries = inboxEntries([
    item('uncertain_write', 'w'),
    ...['a', 'b', 'c', 'd', 'e'].map((id) => waiting(id)),
  ]);
  const places = settlePlaces([], entries);
  const opened = (unfolded: string | null, from = places) => {
    const open = openPlaces(from, unfolded);
    return from.filter((place) => open.has(place.key)).map((place) => place.item.sessionId);
  };
  expect(opened(null)).toEqual(['a', 'b', 'c']);
  expect(opened(entries[5]?.key ?? null)).toEqual(['a', 'b', 'c', 'e']);
  const answered = settlePlaces(places, entries.slice(2));
  expect(opened(null, answered)).toEqual(['b', 'c', 'd']);
});

it('opens the same exact targets as a desktop notification for every kind', async () => {
  for (const kind of KINDS) {
    const target = item(kind);
    const source = {
      getSession: vi.fn(async () => ({ projectId: 'alpha', archivedAt: null })),
      inbox: vi.fn(async () => [target]),
    };
    const destination = inboxDestination(target);
    expect(destination, kind).not.toBeNull();
    if (destination)
      expect(await notificationDestination(target, source), kind).toBe(
        destinationHref(destination),
      );
  }
  const hrefOf = (target: NeedsYouItem) => {
    const destination = inboxDestination(target);
    return destination ? destinationHref(destination) : null;
  };
  expect(hrefOf(item('decision'))).toBe(
    '/sessions/session_a?panel=run&view=run&run=run_session_a&respond=true',
  );
  expect(hrefOf(item('decision', 'session_a', { detail: 'paused' }))).toBe(
    '/sessions/session_a?panel=run&view=run&run=run_session_a',
  );
  expect(hrefOf(item('uncertain_write', 'session_a', { detail: '2' }))).toBe(
    '/sessions/session_a/review',
  );
  expect(hrefOf(item('uncertain_terminal'))).toBe(
    '/sessions/session_a?panel=terminal&terminal=pty_session_a',
  );
  // A terminal item tied to a run is not a terminal's own control screen.
  expect(hrefOf(item('uncertain_terminal', 'session_a', { runId: 'run_x' }))).toBeNull();
});

it('adds no returnTo while the session screens it opens do not read one', () => {
  // When the session or review route starts validating `returnTo`, inbox links must carry
  // `returnTo=/inbox` (docs/specs/features/inbox.md) and this expectation changes with them.
  expect(validateSessionSearch({ returnTo: '/inbox' })).toEqual({});
  expect(validateReviewSearch({ returnTo: '/inbox' })).toEqual({});
  for (const kind of KINDS)
    expect(inboxDestination(item(kind))?.search ?? {}, kind).not.toHaveProperty('returnTo');
});
