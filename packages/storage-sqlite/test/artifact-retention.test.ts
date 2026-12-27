import { Coordinator, emptyProjection } from '@corral/core';
import { FakeClock, runSnapshot, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { openDatabase, SqliteRunStore } from '../src/index.ts';

it('invalidates only recovered event copies and preserves conversation search across restart', () => {
  const db = openDatabase(':memory:');
  try {
    const store = new SqliteRunStore(db);
    const add = db.prepare(
      'INSERT INTO session_search_v1(id,run_id,kind,normalized) VALUES (?,?,?,?)',
    );
    const mark = db.prepare("INSERT INTO session_search_state_v1 VALUES (?,'1')");
    for (const runId of ['run_1', 'run_10', 'run_100']) {
      if (runId !== 'run_100') {
        const projection = emptyProjection(runId);
        projection.status = 'succeeded';
        projection.planBodyRefs = [`plan_${runId}`];
        store.insertRun({ runId, projection, snapshot: runSnapshot({ requestId: runId }) });
        store.putArtifactText(runId, `plan_${runId}`, runId);
        store.putArtifactText(runId, 'discard', 'no longer needed');
        store.retainArtifactBodies(runId, [`plan_${runId}`, 'discard']);
      }
      add.run(`event:${runId}:1`, runId, 'artifact', 'private body');
      add.run(`conversation:${runId}`, runId, 'response', 'ordinary conversation');
      mark.run(`run:${runId}`);
      mark.run(`conversation:${runId}`);
    }
    const coordinator = new Coordinator({
      store,
      ids: new SequentialIdFactory(),
      clock: new FakeClock(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    expect(coordinator.admitting).toBe(true);
    for (const runId of ['run_1', 'run_10']) {
      expect(store.getArtifactText(runId, `plan_${runId}`)).toBe(runId);
      expect(store.getArtifactText(runId, 'discard')).toBeNull();
      expect(store.retainedArtifactBodies(runId)).toEqual([`plan_${runId}`]);
    }
    const conversations = ['conversation:run_1', 'conversation:run_10', 'conversation:run_100'];
    expect(db.prepare('SELECT id FROM session_search_v1 ORDER BY id').pluck().all()).toEqual([
      ...conversations,
      'event:run_100:1',
    ]);
    expect(db.prepare('SELECT id FROM session_search_state_v1 ORDER BY id').pluck().all()).toEqual([
      ...conversations,
      'run:run_100',
    ]);
  } finally {
    db.close();
  }
});

it('releases text and media atomically without resurrection', () => {
  const db = openDatabase(':memory:');
  try {
    const store = new SqliteRunStore(db);
    const runId = 'run_retention';
    store.insertRun({
      runId,
      projection: emptyProjection(runId),
      snapshot: runSnapshot(),
    });
    store.putArtifactText(runId, 'artv_old', 'old');
    store.putArtifactText(runId, 'artv_final', 'final');
    db.prepare('INSERT INTO generated_media VALUES (?,?,?,?,?,?,?)').run(
      runId,
      'artv_old',
      'effect_1',
      '{}',
      '{}',
      Buffer.from([1, 2, 3]),
      '2026-11-06T00:00:00Z',
    );
    const addSearch = db.prepare(
      'INSERT INTO session_search_v1(id,session_id,run_id,entry_id,artifact_id,sequence,kind,normalized) VALUES (?,?,?,?,?,?,?,?)',
    );
    addSearch.run(
      'event:run_retention:1',
      'session_one',
      runId,
      null,
      'artv_old',
      1,
      'artifact',
      'retired private body',
    );
    addSearch.run(
      'conversation:run_retention',
      'session_one',
      runId,
      null,
      null,
      null,
      'response',
      'ordinary primary answer',
    );
    addSearch.run(
      'entry:session_one:entry_one',
      'session_one',
      runId,
      'entry_one',
      null,
      null,
      'entry',
      'ordinary request',
    );
    db.prepare('INSERT INTO session_search_state_v1 VALUES (?,?)').run(`run:${runId}`, '1');
    expect(store.getArtifactText(runId, 'artv_old')).toBe('old');
    expect(() =>
      store.transaction(() => {
        store.retainArtifactBodies(runId, ['artv_final']);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(store.getArtifactBinary(runId, 'artv_old')).toEqual(Buffer.from([1, 2, 3]));
    expect(
      db.prepare("SELECT id FROM session_search_v1 WHERE substr(id,1,6)='event:'").all(),
    ).toHaveLength(1);
    store.retainArtifactBodies(runId, ['artv_final']);
    expect(store.getArtifactText(runId, 'artv_old')).toBeNull();
    expect(
      db.prepare("SELECT id FROM session_search_v1 WHERE substr(id,1,6)='event:'").all(),
    ).toHaveLength(0);
    expect(db.prepare('SELECT id FROM session_search_v1').all()).toHaveLength(2);
    expect(
      db.prepare('SELECT cursor FROM session_search_state_v1 WHERE id=?').get(`run:${runId}`),
    ).toBeUndefined();
    expect(store.getArtifactBinary(runId, 'artv_old')).toBeNull();
    expect(store.getArtifactText(runId, 'artv_final')).toBe('final');
    expect(() => store.putArtifactText(runId, 'artv_old', 'late')).toThrow(/released/);
    expect(() =>
      db
        .prepare('INSERT INTO generated_media VALUES (?,?,?,?,?,?,?)')
        .run(runId, 'artv_old', 'effect_2', '{}', '{}', Buffer.from([4]), '2026-11-06T00:00:00Z'),
    ).toThrow(/released/);
    expect(() => db.prepare("UPDATE artifact_texts SET text_body='changed'").run()).toThrow(
      /immutable/,
    );
  } finally {
    db.close();
  }
});
