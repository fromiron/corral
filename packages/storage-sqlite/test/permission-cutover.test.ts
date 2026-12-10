import { RunEvent } from '@corral/contracts';
import { exportRunArchive, openRunArchive } from '@corral/core';
import { expect, it } from 'vitest';
import { migrate } from '../src/index.ts';
import { prePermissionDatabase, seedHistoricalConversation } from './pre-permission-database.ts';

it('upgrades runs with fully attested grants and retires unprovable grants and their dependents from the same conversation', async () => {
  const db = prePermissionDatabase(':memory:');
  try {
    const {
      repository,
      store,
      omitted,
      attested,
      retired,
      independent,
      derived,
      image,
      sessionId,
    } = await seedHistoricalConversation(db);
    expect(db.pragma('user_version', { simple: true })).toBe(68);
    for (const id of [retired, independent]) {
      expect(store.getRun(id)?.snapshot.definition.input.images).toContainEqual(image);
      expect(
        store
          .readEvents(id, 0)
          .some(
            (e) =>
              e.type === 'model.request_prepared' &&
              JSON.stringify(e.payload).includes(image.imageId),
          ),
      ).toBe(true);
    }
    expect(store.readEvents(derived, 0)[0]?.payload).toMatchObject({
      startedFrom: { runId: retired },
    });
    migrate(db);
    expect(store.getRun(derived)).toBeNull();
    expect(
      openRunArchive(exportRunArchive(store, independent, { privateTranscript: true })).visibility,
    ).toBe('private');
    expect(
      store
        .listRuns()
        .map((run) => run.runId)
        .sort(),
    ).toEqual([omitted, attested, independent].sort());
    const opened = await repository.getSession(sessionId);
    expect(opened?.entries.map((e) => e.text)).toEqual(['omitted', 'attested']);
    expect(opened?.delegationOrigin).toBeNull();
    expect(opened?.comparisonOrigin).toBeNull();
    expect(
      db.prepare("SELECT 1 FROM comparison_commands WHERE command_id='retired_compare'").get(),
    ).toBeUndefined();
    for (const runId of [omitted, attested]) {
      const all = store.readEvents(runId, 0).map((event) => RunEvent.parse(event));
      const expected =
        runId === omitted
          ? { permissionMode: 'legacy', permissionModeSource: 'builtin' }
          : { permissionMode: 'accept_checks', permissionModeSource: 'request' };
      expect(store.getRun(runId)?.snapshot).toMatchObject(expected);
      expect(all[0]?.payload).toMatchObject(expected);
      expect(
        openRunArchive(exportRunArchive(store, runId, { privateTranscript: true })).visibility,
      ).toBe('private');
      expect(openRunArchive(exportRunArchive(store, runId)).visibility).toBe('public');
      if (runId === attested)
        expect(
          all.filter((event) => event.type === 'tool.authorized').map((e) => e.payload),
        ).toEqual([
          expect.objectContaining({
            attemptNo: 1,
            target: {
              kind: 'worktree',
              id: 'lease_original',
              tool: 'delete_file',
              argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/),
            },
            basis: {
              kind: 'mode',
              mode: 'accept_checks',
              source: 'request',
              policyVersion: 'role-allowlist@1',
            },
          }),
        ]);
    }
    for (const table of [
      'commands',
      'artifact_texts',
      'conversation_turns',
      'run_events',
      'execution_views',
      'effect_intents',
    ])
      expect(db.prepare(`SELECT count(*) FROM ${table} WHERE run_id=?`).pluck().get(retired)).toBe(
        0,
      );
    for (const table of [
      'run_public_proofs',
      'file_checkpoints',
      'checkpoint_restores',
      'workbench_operations',
      'pr_review_observations',
      'fork_branches',
      'sub_session_commands',
      'pull_request_wake_events',
      'session_search_v1',
    ])
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
    expect(
      JSON.parse(
        db
          .prepare("SELECT permission_json FROM comparison_commands WHERE command_id='old_no_side'")
          .pluck()
          .get() as string,
      ),
    ).toEqual({ mode: 'ask', source: 'builtin' });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(() => db.prepare('UPDATE run_events SET event_json=event_json').run()).toThrow(
      /immutable/,
    );
  } finally {
    db.close();
  }
});
