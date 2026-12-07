import { emptyProjection } from '@corral/core';
import { openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { expect, it } from 'vitest';
import { SessionTriage } from '../src/session-triage.ts';

async function fixture() {
  const db = openDatabase(':memory:');
  const clock = new FakeClock();
  const repo = new SqliteCorralRepository(db, { clock, newCorralId: () => 'corral' });
  const created = await repo.createSession({ projectId: 'default', title: 'Triage fixture' });
  if (!created.ok) throw new Error(created.message);
  const session = created.session;
  const insert = db.prepare(`INSERT INTO run_events (run_id, seq, event_id, type, event_json)
    VALUES ('run', ?, ?, ?, ?)`);
  const event = (seq: number, type: string, recordedAt = clock.nowIso()) => {
    insert.run(seq, `event_${seq}`, type, JSON.stringify({ type, runSeq: seq, recordedAt }));
    db.prepare("UPDATE runs SET last_seq=? WHERE id='run'").run(seq);
  };
  db.prepare(`INSERT INTO runs
    (id,corral_id,definition_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id)
    VALUES ('run','corral','hash','{}','running',0,?,?,?)`).run(
    JSON.stringify(emptyProjection('run')),
    clock.nowIso(),
    session.sessionId,
  );
  return { db, clock, repo, session, event, triage: new SessionTriage(db, clock) };
}

it('keeps a settled conversation settled through replay and resurfaces a newer question without stopping its run', async () => {
  const { db, clock, repo, session, event, triage } = await fixture();
  const id = session.sessionId;
  try {
    const old = clock.nowIso();
    event(1, 'run.started');
    clock.advance(1000);
    expect(triage.set(id, true, session.revision)).toMatchObject({ ok: true });
    expect(triage.read(id)).toMatchObject({ settled: true, reason: 'manual' });
    expect(db.prepare("SELECT status FROM runs WHERE id='run'").get()).toEqual({
      status: 'running',
    });

    event(2, 'user_input.requested', old);
    event(3, 'approval.requested');
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: true });

    clock.advance(1000);
    event(4, 'user_input.requested');
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({
      settled: false,
      reason: 'manual',
      resurfaced: { reason: 'question' },
    });
    expect((await repo.getSession(id))?.archivedAt).toBeNull();
  } finally {
    db.close();
  }
});

it('settles from recorded approval once and resurfaces for new Needs you evidence', async () => {
  const { db, clock, session, triage } = await fixture();
  const id = session.sessionId;
  try {
    db.prepare("UPDATE runs SET status='succeeded' WHERE id='run'").run();
    db.prepare(`INSERT INTO review_decisions
      (id,session_id,from_tree,to_tree,decision,note,created_at)
      VALUES ('approval',?,'from','to','approved','',?)`).run(id, clock.nowIso());
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: true, reason: 'proof_approved' });
    clock.advance(1000);
    db.prepare(`INSERT INTO file_operations
      (id,session_id,run_id,execution_id,tool_call_id,kind,path,state,created_at,updated_at)
      VALUES ('write',?,'run','exec','call','write','file','uncertain',?,?)`).run(
      id,
      clock.nowIso(),
      clock.nowIso(),
    );
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({
      settled: false,
      reason: 'proof_approved',
      resurfaced: { reason: 'uncertain_write' },
    });
    db.prepare("UPDATE file_operations SET state='applied' WHERE id='write'").run();
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: false });
  } finally {
    db.close();
  }
});
