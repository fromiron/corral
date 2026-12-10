import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import {
  FakeClock,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { MIGRATIONS, openDatabase, SqliteRunStore } from '../src/index.ts';

it('reopens a database with old schedule rows and preserves the completed run, events and receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-schedule-migration-'));
  const path = join(dir, 'workspace.db');
  let db = new Database(path);
  try {
    const before = MIGRATIONS.findIndex(({ name }) => name === '0054_fork_branches') + 1;
    expect(before).toBeGreaterThan(0);
    for (const migration of MIGRATIONS.slice(0, before)) {
      db.exec(migration.sql);
      migration.data?.(db);
    }
    db.pragma(`user_version = ${before}`);
    const legacy = new SqliteRunStore(db);
    const transport = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: legacy,
      }),
    );
    const commandId = 'scheduled_fire';
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    if (!runId) throw new Error('expected a run');
    await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    db.prepare("INSERT INTO schedules VALUES ('daily',1,?)").run(
      JSON.stringify({ id: 'daily', title: 'Daily' }),
    );
    db.prepare("INSERT INTO scheduled_occurrences VALUES ('fire','daily',1,'once','{}',?)").run(
      JSON.stringify({ runId, commandId }),
    );
    const snapshot = legacy.getRun(runId);
    const events = legacy.readEvents(runId, 0);
    db.close();
    db = openDatabase(path);
    const store = new SqliteRunStore(db);
    expect(store.getRun(runId)).toEqual(snapshot);
    expect(store.readEvents(runId, 0)).toEqual(events);
    expect(store.getCommand('*', commandId)).toMatchObject({ runId, receipt });
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('schedules','scheduled_occurrences')",
        )
        .all(),
    ).toEqual([]);
    const step = MIGRATIONS.findIndex((m) => m.name === '0075_scheduled_runs');
    expect(step).toBeGreaterThan(before);
    expect(db.prepare('SELECT * FROM run_schedules').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM scheduled_run_occurrences').all()).toEqual([]);
    db.prepare(
      "INSERT INTO run_schedules(id,revision,definition_json) VALUES('new_schedule',1,'{}')",
    ).run();
    db.prepare(
      "INSERT INTO scheduled_run_occurrences(id,schedule_id,occurrence_key,command_id,definition_json,occurrence_json) VALUES('occ','new_schedule','manual:retry','schedule_run_example','{}','{}')",
    ).run();
    db.pragma(`user_version=${step}`);
    db.close();
    db = openDatabase(path);
    expect(db.prepare('SELECT id FROM run_schedules').all()).toEqual([{ id: 'new_schedule' }]);
    expect(db.prepare('SELECT id FROM scheduled_run_occurrences').all()).toEqual([{ id: 'occ' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
