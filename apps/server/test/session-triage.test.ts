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

it('resurfaces a queued request refused after settle in the same clock tick, once per transition', async () => {
  const { db, repo, session, triage } = await fixture();
  const id = session.sessionId;
  try {
    const queued = await repo.addSessionEntry(id, {
      state: 'queued',
      intent: 'queue',
      text: 'Next request',
    });
    if (!queued.ok) throw new Error(queued.message);
    const entry = queued.session.entries[0];
    if (!entry) throw new Error('missing queued entry');
    expect(triage.set(id, true, queued.session.revision)).toMatchObject({ ok: true });
    const refuse = () =>
      repo.updateSessionEntry(id, entry.entryId, {
        state: 'refused',
        detail: 'No model connection',
      });
    expect(await refuse()).toMatchObject({ ok: true });
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: false, resurfaced: { reason: 'failure' } });
    const active = await repo.getSession(id);
    expect(triage.set(id, true, active?.revision ?? -1)).toMatchObject({ ok: true });
    expect(await refuse()).toMatchObject({ ok: true });
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: true });
  } finally {
    db.close();
  }
});

it('records an explicit manual Settle with its own reason even after Proof Brief approval', async () => {
  const { db, clock, repo, session, triage } = await fixture();
  const id = session.sessionId;
  try {
    db.prepare("UPDATE runs SET status='succeeded' WHERE id='run'").run();
    db.prepare(`INSERT INTO review_decisions
      (id,session_id,from_tree,to_tree,decision,note,created_at)
      VALUES ('approval',?,'from','to','approved','',?)`).run(id, clock.nowIso());
    expect(triage.set(id, true, session.revision)).toMatchObject({
      ok: true,
      triage: { reason: 'manual' },
    });
    const settled = await repo.getSession(id);
    expect(triage.set(id, false, settled?.revision ?? -1)).toMatchObject({ ok: true });
    triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: false, reason: 'manual' });
  } finally {
    db.close();
  }
});

it('restores the evidence watermark so an approval that was new before settle remains new after undo', async () => {
  const { db, clock, session, repo, triage } = await fixture();
  const id = session.sessionId;
  try {
    db.prepare("UPDATE runs SET status='succeeded' WHERE id='run'").run();
    const approve =
      db.prepare(`INSERT INTO review_decisions (id,session_id,from_tree,to_tree,decision,note,created_at)
      VALUES(?,?,'from','to','approved','',?)`);
    approve.run('first', id, clock.nowIso());
    triage.set(id, true, session.revision);
    triage.set(id, false, (await repo.getSession(id))!.revision);
    clock.advance(1000);
    approve.run('second', id, clock.nowIso());
    const before = (await repo.getSession(id))!;
    const settled = triage.set(id, true, before.revision);
    if (!settled.ok || !('undoRevision' in settled)) throw new Error('Missing settle receipt');
    expect(triage.undo(id, settled.undoRevision!)).toMatchObject({
      ok: true,
      triage: before.triage,
    });
    await triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: true, reason: 'proof_approved' });
  } finally {
    db.close();
  }
});
