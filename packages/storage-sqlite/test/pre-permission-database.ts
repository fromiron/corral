import { createHash } from 'node:crypto';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import {
  FakeClock,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import Database from 'better-sqlite3';
import { expect } from 'vitest';
import { MIGRATIONS } from '../src/database.ts';
import { SqliteCorralRepository, SqliteRunStore } from '../src/index.ts';

export function prePermissionDatabase(path: string) {
  const db = new Database(path);
  for (const step of MIGRATIONS.slice(0, 68)) {
    db.exec(step.sql);
    step.data?.(db);
  }
  db.pragma('user_version = 68');
  return db;
}

export function copyHistoricalComparison(path: string, source: string) {
  const db = prePermissionDatabase(path);
  try {
    db.prepare('ATTACH DATABASE ? AS fixture').run(source);
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      for (const table of [
        'work_sessions',
        'workspace_bindings',
        'session_worktrees',
        'corrals',
        'definition_versions',
        'sub_session_commands',
        'comparison_commands',
        'runs',
        'run_events',
        'commands',
        'artifact_texts',
        'conversation_turns',
        'execution_views',
        'effect_intents',
      ]) {
        const columns = db.pragma(`table_info(${table})`) as { name: string }[];
        const current = new Set(
          (db.pragma(`fixture.table_info(${table})`) as { name: string }[]).map((c) => c.name),
        );
        const names = columns.map((c) => c.name);
        const values = names.map((name) => (current.has(name) ? name : '1'));
        db.exec(
          `INSERT INTO ${table} (${names.join(',')}) SELECT ${values.join(',')} FROM fixture.${table}`,
        );
      }
      db.exec('DROP TRIGGER run_events_no_update; DROP TRIGGER run_events_no_delete');
      for (const { id } of db.prepare<[], { id: string }>('SELECT id FROM runs').all()) {
        const history = db
          .prepare<[string], { event_json: string }>(
            "SELECT event_json FROM run_events WHERE run_id=? AND type!='tool.authorized' ORDER BY seq",
          )
          .all(id);
        db.prepare('DELETE FROM run_events WHERE run_id=?').run(id);
        for (const [i, row] of history.entries()) {
          const event = JSON.parse(row.event_json);
          event.runSeq = i + 1;
          db.prepare('INSERT INTO run_events VALUES(?,?,?,?,?)').run(
            id,
            event.runSeq,
            event.eventId,
            event.type,
            JSON.stringify(event),
          );
        }
        db.prepare(
          "UPDATE runs SET last_seq=?,projection_json=json_set(projection_json,'$.lastSeq',?) WHERE id=?",
        ).run(history.length, history.length, id);
      }
      db.exec(
        db
          .prepare("SELECT sql FROM fixture.sqlite_master WHERE name='run_events_no_delete'")
          .pluck()
          .get() as string,
      );
      db.exec(`UPDATE runs SET snapshot_json=json_remove(snapshot_json,'$.permissionModeSource');
        UPDATE run_events SET event_json=json_remove(event_json,'$.payload.permissionMode','$.payload.permissionModeSource') WHERE type='run.started'`);
      db.exec(
        db
          .prepare("SELECT sql FROM fixture.sqlite_master WHERE name='run_events_no_update'")
          .pluck()
          .get() as string,
      );
    })();
    db.pragma('foreign_keys = ON');
    if ((db.pragma('foreign_key_check') as unknown[]).length)
      throw new Error('invalid pre-0069 comparison fixture');
  } finally {
    db.close();
  }
}

export async function seedHistoricalConversation(db: Database.Database) {
  const ids = new SequentialIdFactory();
  const clock = new FakeClock();
  const repository = new SqliteCorralRepository(db, { clock, newCorralId: () => ids.next('run') });
  const store = new SqliteRunStore(db);
  const session = await repository.createSession({ projectId: 'default', title: 'Mixed history' });
  if (!session.ok) throw new Error(session.message);
  const sessionId = session.session.sessionId;
  const imageData =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9Mu1cAAAAASUVORK5CYII=';
  const bytes = Buffer.from(imageData, 'base64'),
    sha256 = createHash('sha256').update(bytes).digest('hex');
  const image = {
    kind: 'image_attachment' as const,
    imageId: `image_${sha256}`,
    name: 'shared.png',
    mime: 'image/png' as const,
    bytes: bytes.length,
    width: 1,
    height: 1,
    sha256: sha256,
  };
  const other = await repository.createSession({
    projectId: 'default',
    title: 'Independent attachment',
  });
  if (!other.ok) throw new Error(other.message);
  let scenario = '';
  const coordinator = new Coordinator({
    clock,
    ids,
    store,
    images: { read: () => ({ ...image, data: imageData }) },
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: { profile, provider: null, modelId: null, auth: 'mock', imageInput: true },
      }),
    },
    files: {
      available: () => true,
      ownedWorktree: () => 'lease_original',
      execute: async (_input, _cancel, grant) => {
        grant?.();
        return { ok: true };
      },
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      script: async (_input, host) => {
        if (scenario === 'attested' || scenario === 'unprovable') {
          const result = await host.invokeTool(
            scenario === 'attested'
              ? { name: 'delete_file', args: { path: 'old.txt' } }
              : { name: 'write_file', args: { path: 'old.txt', text: 'private body' } },
          );
          expect(result.ok).toBe(true);
        }
        return null;
      },
    }),
  });
  const runtime = new InProcessTransport(coordinator);
  const admitted = [];
  for (scenario of ['omitted', 'attested', 'unprovable', 'independent', 'derived']) {
    const definition = linearCorral(['writer']);
    if (scenario === 'attested' || scenario === 'unprovable')
      definition.roles[0]!.allowedWorkTools.push(
        scenario === 'attested' ? 'delete_file' : 'write_file',
      );
    const currentSession = scenario === 'independent' ? other.session.sessionId : sessionId;
    if (scenario === 'independent' || scenario === 'unprovable') definition.input.images = [image];
    const origin = scenario === 'derived' ? store.getRun(admitted[2]!) : null;
    const { runId } = await runtime.startRun({
      schemaVersion: '0.1',
      commandId: scenario,
      definition,
      sessionId: currentSession,
      ...(origin
        ? {
            startFrom: {
              runId: origin.runId,
              artifactVersionId: origin.projection.output!.artifactVersionIds[0]!,
            },
          }
        : {}),
      mode: 'mock',
      ...(scenario === 'omitted' ? {} : { permissionMode: 'accept_checks' }),
    });
    if (!runId) throw new Error('missing run');
    const final = await waitForProjection(runtime, runId, (p) =>
      ['failed', 'succeeded', 'waiting_approval', 'cancelled'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    admitted.push(runId);
    await repository.addSessionEntry(currentSession, {
      intent: 'next',
      text: scenario,
      state: 'started',
      runId,
      commandId: scenario,
    });
  }
  const [omitted, attested, retired, independent, derived] = admitted as [
    string,
    string,
    string,
    string,
    string,
  ];
  const triggers = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE name IN ('run_events_no_update','run_events_no_delete')",
    )
    .pluck()
    .all() as string[];
  db.exec('DROP TRIGGER run_events_no_update; DROP TRIGGER run_events_no_delete;');
  for (const runId of admitted) {
    const original = store.readEvents(runId, 0);
    db.prepare('DELETE FROM run_events WHERE run_id=?').run(runId);
    let seq = 0;
    for (const event of original) {
      let payload: unknown = event.payload;
      if (event.type === 'run.started') {
        const { permissionMode: _mode, permissionModeSource: _source, ...rest } = event.payload;
        payload = rest;
      } else if (event.type === 'tool.authorized') {
        if (!['write_file', 'delete_file'].includes(event.payload.target.tool)) continue;
        payload = {
          executionId: event.payload.executionId,
          toolCallId: event.payload.toolCallId,
          mode: 'accept_checks',
          fingerprint: event.payload.fingerprint,
          targetLease: 'lease_original',
        };
      }
      seq++;
      db.prepare('INSERT INTO run_events VALUES(?,?,?,?,?)').run(
        runId,
        seq,
        event.eventId,
        event.type,
        JSON.stringify({ ...event, payload, runSeq: seq }),
      );
    }
    db.prepare(
      "UPDATE runs SET snapshot_json=json_remove(snapshot_json,'$.permissionModeSource'),last_seq=?,projection_json=json_set(projection_json,'$.lastSeq',?) WHERE id=?",
    ).run(seq, seq, runId);
  }
  for (const trigger of triggers) db.exec(trigger);
  db.prepare(
    "UPDATE runs SET snapshot_json=json_remove(snapshot_json,'$.permissionMode') WHERE id=?",
  ).run(omitted);
  const entry = (await repository.getSession(sessionId))!.entries.find((e) => e.runId === retired)!;
  db.prepare(
    "INSERT INTO file_checkpoints VALUES ('cp_retired',?,?, 'session','{}',NULL,'ready',0,'x')",
  ).run(sessionId, retired);
  db.prepare("INSERT INTO checkpoint_restores VALUES ('restore_retired',?,'h',?)").run(
    sessionId,
    JSON.stringify({ checkpointId: 'cp_retired' }),
  );
  db.prepare("INSERT INTO fork_branches VALUES (?,?,'x')").run(retired, sessionId);
  db.prepare(
    "INSERT INTO workbench_operations VALUES('pr_receipt','h',?,'pr','succeeded','{}','x','x')",
  ).run(JSON.stringify({ runId: retired }));
  db.prepare('INSERT INTO pr_review_observations VALUES (?,?)').run(
    sessionId,
    JSON.stringify({ runId: retired }),
  );
  db.prepare("INSERT INTO run_public_proofs VALUES (1,?,'{}')").run(retired);
  db.prepare('UPDATE work_sessions SET delegation_origin_json=? WHERE id=?').run(
    JSON.stringify({
      sourceRunId: retired,
      sourceExecutionId: 'old',
      sourceTaskId: 'task',
      sourceAttemptNo: 1,
    }),
    sessionId,
  );
  db.prepare("INSERT INTO comparison_commands VALUES('old_no_side',?,'h',NULL)").run(sessionId);
  const ref = await repository.addSessionEntry(sessionId, {
    intent: 'next',
    text: 'queued reference',
    state: 'queued',
    references: [{ kind: 'run', runId: retired }],
  });
  expect(ref.ok).toBe(true);
  const indexId = 'search_retired';
  db.prepare(
    "INSERT INTO session_search_v1(id,session_id,run_id,entry_id,kind,normalized,source_text,source_hash) VALUES(?,?,?,?,'message','old','old','h')",
  ).run(indexId, sessionId, retired, entry.entryId);
  const parent = await repository.createSession({ projectId: 'default', title: 'Parent' });
  const sibling = await repository.createSession({ projectId: 'default', title: 'Sibling' });
  if (!parent.ok || !sibling.ok) throw new Error('missing comparison fixture');
  const parentId = parent.session.sessionId,
    siblingId = sibling.session.sessionId;
  db.prepare("INSERT INTO comparison_commands VALUES('retired_compare',?,'prior_hash',NULL)").run(
    parentId,
  );
  for (const [side, id, command] of [
    [0, sessionId, 'unprovable'],
    [1, siblingId, 'outstanding_side'],
  ] as const) {
    db.prepare(
      'UPDATE work_sessions SET parent_session_id=?,comparison_origin_json=? WHERE id=?',
    ).run(
      parentId,
      JSON.stringify({
        commandId: 'retired_compare',
        side,
        modelProfile: side ? 'model-b' : 'model-a',
        promptHash: '1'.repeat(64),
      }),
      id,
    );
    db.prepare('INSERT INTO sub_session_commands VALUES(?,?,?,?,?)').run(
      command,
      'prior_hash',
      parentId,
      id,
      'x',
    );
  }
  db.prepare(
    "INSERT INTO pull_request_wake_events(session_id,number,at,outcome,reason,head_sha,changes_json,checks_json,entry_id) VALUES(?,1,'x','queued','head_changed',?,'[]','[]',?)",
  ).run(sessionId, '1'.repeat(40), entry.entryId);
  for (const id of [independent, retired]) {
    if (!store.getArtifactText(id, image.imageId)) {
      db.prepare(
        "UPDATE artifact_body_retention SET retained_json=json_insert(retained_json,'$[#]',?) WHERE run_id=?",
      ).run(image.imageId, id);
      store.putArtifactText(id, image.imageId, JSON.stringify({ ...image, data: imageData }));
    }
  }
  return { repository, store, omitted, attested, retired, independent, derived, image, sessionId };
}
