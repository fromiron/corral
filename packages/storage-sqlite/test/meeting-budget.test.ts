import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingBudgets } from '@corral/core';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import {
  type Db,
  openDatabase,
  SqliteCorralRepository,
  SqliteMeetingBudgetStore,
} from '../src/index.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

async function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'corral-budget-ledger-'));
  cleanup.push(() => rmSync(root, { force: true, recursive: true }));
  const connect = () => {
    const db = openDatabase(join(root, 'corral.db'));
    cleanup.push(() => {
      if (db.open) db.close();
    });
    return db;
  };
  const db = connect();
  const repo = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
    newCorralId: () => 'corral_test',
  });
  const created = await repo.createSession({ projectId: 'default', title: 'Policy' });
  if (!created.ok) throw new Error(created.message);
  return { db, connect, sessionId: created.session.sessionId };
}

const budgets = (db: Db, maxCalls = 3, maxConcurrent = 2) =>
  new MeetingBudgets(new SqliteMeetingBudgetStore(db), { maxCalls, maxConcurrent });

it('keeps long meetings running by default while still limiting concurrent work', async () => {
  const { db, connect, sessionId } = await workspace();
  const a = new MeetingBudgets(new SqliteMeetingBudgetStore(db));
  const owner = { sessionId, roundId: 'long', participantId: 'reader' };
  for (let i = 0; i < 24; i++) {
    expect(a.prepare(owner, String(i))).toBe(true);
    a.finish(String(i));
  }
  const b = new MeetingBudgets(new SqliteMeetingBudgetStore(connect()));
  for (let i = 0; i < 6; i++) expect(b.prepare(owner, String(i))).toBe(true);
  expect(b.prepare(owner, 'extra')).toBe(false);
  expect(a.stops(sessionId).get('long')?.limit).toEqual({ kind: 'concurrent', limit: 6 });
});

it('pins policy and outstanding reservations across connections, duplicates and late completions', async () => {
  const { db, connect, sessionId } = await workspace();
  const a = budgets(db);
  const b = budgets(connect(), 20, 20);
  const owner = { sessionId, roundId: 'message', participantId: 'first' };
  expect(a.prepare(owner, 'call_a')).toBe(true);
  const done = b.note(sessionId, 'message', 'mention')!;
  expect(done).toBeTypeOf('function');
  done();
  done();
  expect(b.note(sessionId, 'message', 'another')).toBeTypeOf('function');
  expect(a.note(sessionId, 'message', 'mention')).toBeNull();
  a.finish('call_a');
  expect(b.stops(sessionId).get('message')?.limit).toEqual({ kind: 'total', limit: 3 });
  expect(b.note(sessionId, 'message', 'mention')).toBeNull();
  expect(b.note(sessionId, 'other_message', 'other_message')).toBeTypeOf('function');
  db.prepare('DELETE FROM work_sessions WHERE id=?').run(sessionId);
  expect(b.stops(sessionId).size).toBe(0);
});

it('does not free an unconfirmed transport or reset a partially spent allowance on reopen', async () => {
  const { db, connect, sessionId } = await workspace();
  const a = budgets(db, 5, 1);
  const origin = { sessionId, roundId: 'message', participantId: 'first' };
  expect(a.prepare(origin, 'a')).toBe(true);
  a.finish('a', false);
  a.finish('a');
  db.close();
  const b = budgets(connect(), 9, 9);
  expect(b.note(sessionId, 'message', 'message')).toBeNull();
  expect(b.stops(sessionId).get('message')?.limit).toEqual({ kind: 'concurrent', limit: 1 });
  expect(b.prepare(origin, 'b')).toBe(false);
});

it('rejects invalid policy caps instead of silently disabling the guard', async () => {
  const { db } = await workspace();
  for (const invalid of [0, -1, 2.5, Number.NaN, Infinity]) {
    expect(() => budgets(db, invalid, 1)).toThrow(RangeError);
    expect(() => budgets(db, 1, invalid)).toThrow(RangeError);
  }
});
