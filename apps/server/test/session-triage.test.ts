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

async function appliedReview(input: 'manual' | 'prior' | 'single' = 'single') {
  const f = await fixture();
  const { db, clock, triage, session } = f;
  const id = session.sessionId;
  db.prepare("UPDATE runs SET status='succeeded' WHERE id='run'").run();
  const approve = db.prepare(`INSERT INTO review_decisions
    (id,session_id,from_tree,to_tree,decision,note,created_at)
    VALUES (?,?,'from','to','approved','',?)`);
  if (input === 'prior') approve.run('prior', id, clock.nowIso());
  clock.advance(1000);
  const at = clock.nowIso();
  approve.run('apply', id, at);
  db.prepare(`INSERT INTO integrations
    (id,session_id,decision_id,from_tree,to_tree,state,created_at,updated_at)
    VALUES ('integration',?,'apply','from','to','applied',?,?)`).run(id, at, at);
  db.prepare(`INSERT INTO run_integrations
    (id,session_id,run_id,request_hash,plan_json,state)
    VALUES ('integration',?,'run','hash','{}','applied')`).run(id);
  if (input === 'manual') triage.set(id, true, session.revision);
  await triage.refresh(id);
  expect(triage.read(id)).toMatchObject({
    settled: true,
    reason: input === 'manual' ? 'manual' : 'proof_approved',
  });
  const revert = (state = 'reverted', outcome = 'reverted') => {
    clock.advance(1000);
    db.prepare("UPDATE run_integrations SET revert_json=? WHERE id='integration'").run(
      JSON.stringify({ state, files: [{ path: 'notes.txt', outcome }] }),
    );
  };
  return { ...f, id, revert };
}

it.each(['reverted', 'partial', 'uncertain'])(
  'reopens an auto-settled conversation once after a %s revert restores a file, including after restart',
  async (state) => {
    const { db, clock, id, revert, repo } = await appliedReview();
    try {
      revert(state);
      const restarted = new SessionTriage(db, clock);
      const [row] = await restarted.list('default');
      expect(row?.triage).toMatchObject({
        settled: false,
        reason: 'proof_approved',
        resurfaced: { reason: 'proof_withdrawn', at: clock.nowIso() },
      });
      await restarted.refresh(id);
      expect((await repo.getSession(id))?.revision).toBe(row?.revision);
      clock.advance(1000);
      db.prepare(`INSERT INTO review_decisions (id,session_id,from_tree,to_tree,decision,note,created_at)
        VALUES ('new',?,'from','to','approved','',?)`).run(id, clock.nowIso());
      await restarted.refresh(id);
      expect(restarted.read(id)).toMatchObject({ settled: true, reason: 'proof_approved' });
    } finally {
      db.close();
    }
  },
);

it.each(['manual', 'prior', 'single'] as const)(
  'keeps settlement when a manual choice, earlier approval or no restored file still supports it: %s',
  async (input) => {
    const { db, id, triage, revert } = await appliedReview(input);
    try {
      const previous = triage.read(id);
      if (input === 'single') revert('partial', 'conflict');
      else revert();
      await triage.refresh(id);
      expect(triage.read(id)).toEqual(previous);
    } finally {
      db.close();
    }
  },
);

it.each(['current', 'stale', 'blocked', 'newer_stale', 'newer_blocked'] as const)(
  'preserves only a rechecked merge when the approval is withdrawn (%s)',
  async (state) => {
    const { db, id, clock, revert } = await appliedReview();
    try {
      const head = 'a'.repeat(40);
      const now = clock.nowIso();
      db.prepare(`INSERT INTO workspace_bindings
        (id,project_id,root_path,is_git,verify_json,created_at,updated_at)
        VALUES ('binding','default','fixture',1,'[]',?,?)`).run(now, now);
      db.prepare(`INSERT INTO session_worktrees
        (session_id,binding_id,worktree_path,base_commit,base_tree,created_at)
        VALUES (?,'binding','copy','commit','tree',?)`).run(id, now);
      const triage = new SessionTriage(db, clock, async (target, observed) => {
        expect(target).toBe(id);
        expect(observed).toMatchObject({ head, copyGeneration: 1 });
        if (state === 'newer_stale' || state === 'newer_blocked') {
          if (observed.reason === 'parent_merged') return 'current';
          return state === 'newer_stale' ? 'stale' : 'blocked';
        }
        return state;
      });
      triage.observe(id, 'parent_merged', `parent:${head}`, now, 1);
      if (state === 'newer_stale' || state === 'newer_blocked') {
        clock.advance(1000);
        triage.observe(id, 'pr_merged', `pr:${head}`, clock.nowIso(), 1);
      }
      revert();
      await triage.refresh(id);
      expect(triage.read(id)).toMatchObject(
        state === 'current' || state === 'newer_stale' || state === 'newer_blocked'
          ? { settled: true, reason: 'parent_merged' }
          : { settled: false, resurfaced: { reason: 'proof_withdrawn' } },
      );
    } finally {
      db.close();
    }
  },
);

it('does not mistake a later, still-valid review approval for a new request after reverting the apply', async () => {
  const { db, clock, id, triage, revert } = await appliedReview();
  try {
    clock.advance(1000);
    db.prepare(`INSERT INTO review_decisions (id,session_id,from_tree,to_tree,decision,note,created_at)
      VALUES ('later',?,'from','to','approved','',?)`).run(id, clock.nowIso());
    revert();
    await triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: true, reason: 'proof_approved' });
  } finally {
    db.close();
  }
});

it('prioritizes new work over approval withdrawal', async () => {
  const { db, id, event, triage, revert } = await appliedReview();
  try {
    revert();
    event(1, 'approval.requested');
    await triage.refresh(id);
    expect(triage.read(id)).toMatchObject({ settled: false, resurfaced: { reason: 'approval' } });
  } finally {
    db.close();
  }
});
