import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { FakeClock, runRequest, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { openDatabase, SqliteRunStore } from '../src/index.ts';

it('reopens a database with a schedule and occurrence and preserves the completed run, events and receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-schedule-storage-'));
  const path = join(dir, 'workspace.db');
  let db = openDatabase(path);
  try {
    const initial = new SqliteRunStore(db);
    const transport = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
        store: initial,
      }),
    );
    const commandId = 'scheduled_fire';
    const { runId, receipt } = await transport.startRun(runRequest({ commandId }));
    if (!runId) throw new Error('expected a run');
    await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    const snapshot = initial.getRun(runId);
    const events = initial.readEvents(runId, 0);
    db.prepare(
      "INSERT INTO run_schedules(id,revision,definition_json) VALUES('new_schedule',1,'{}')",
    ).run();
    db.prepare(
      "INSERT INTO scheduled_run_occurrences(id,schedule_id,occurrence_key,command_id,definition_json,occurrence_json) VALUES('occ','new_schedule','manual:retry','scheduled_fire','{}','{}')",
    ).run();
    db.close();
    db = openDatabase(path);
    const store = new SqliteRunStore(db);
    expect(store.getRun(runId)).toEqual(snapshot);
    expect(store.readEvents(runId, 0)).toEqual(events);
    expect(store.getCommand('*', commandId)).toMatchObject({ runId, receipt });
    expect(db.prepare('SELECT id FROM run_schedules').all()).toEqual([{ id: 'new_schedule' }]);
    expect(db.prepare('SELECT id FROM scheduled_run_occurrences').all()).toEqual([{ id: 'occ' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
