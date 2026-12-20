import { type RunEvent, RunEvent as RunEventSchema } from '@corral/contracts';
import { runSnapshot } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { applyEvent, emptyProjection, type RunProjection } from '../projection.ts';
import type { RunStore, StoredRun } from '../store/run-store.ts';

/**
 * Behaviour every RunStore must share. The in-memory store and the SQLite store run
 * the same cases, so the coordinator's commit path means the same thing in both.
 */
/**
 * `recordsProject`: the store records the project a run started in (SQLite). Others
 * report null.
 */
export function describeRunStoreContract(
  name: string,
  makeStore: () => RunStore,
  options: { recordsProject?: boolean } = {},
) {
  function newRun(runId = 'run_store_1'): StoredRun {
    return {
      runId,
      snapshot: runSnapshot({ requestId: 'req_' + runId }),
      projection: emptyProjection(runId),
    };
  }

  function stateEvent(runId: string, runSeq: number, to: 'validating' | 'running'): RunEvent {
    return RunEventSchema.parse({
      schemaVersion: '0.1',
      eventId: `evt_${runId}_${runSeq}`,
      runId,
      runSeq,
      recordedAt: '2026-10-15T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'coordinator' },
      causedByEventIds: [],
      type: 'run.state_changed',
      payload: { from: runSeq === 1 ? 'created' : 'validating', to, reasonCode: 'test' },
    });
  }

  const project = (runId: string, events: RunEvent[]): RunProjection =>
    events.reduce(applyEvent, emptyProjection(runId));

  describe(`RunStore contract: ${name}`, () => {
    it('keeps only the primary conversation turn and returns independent reader values', () => {
      const store = makeStore();
      const run = newRun();
      store.insertRun(run);
      const turn = {
        runId: run.runId,
        request: 'request',
        answer: 'answer',
        status: 'succeeded' as const,
        artifactVersionId: 'artv_final',
      };
      store.putConversationTurn(run.runId, turn);
      const read = store.getConversationTurn(run.runId);
      if (!read) throw new Error('missing conversation turn');
      read.answer = null;
      expect(store.getConversationTurn(run.runId)?.answer).toBe('answer');
      store.putConversationTurn(run.runId, { ...turn, answer: 'changed' });
      expect(store.getConversationTurn(run.runId)?.answer).toBe('answer');
    });

    it('releases body ownership atomically and never resurrects released IDs', () => {
      const store = makeStore();
      const run = newRun();
      store.insertRun(run);
      store.putArtifactText(run.runId, 'artv_old', 'old');
      store.putArtifactText(run.runId, 'artv_final', 'final');
      expect(() =>
        store.transaction(() => {
          store.retainArtifactBodies(run.runId, ['artv_final']);
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
      expect(store.getArtifactText(run.runId, 'artv_old')).toBe('old');
      store.retainArtifactBodies(run.runId, ['artv_final']);
      expect(store.getArtifactText(run.runId, 'artv_old')).toBeNull();
      expect(store.getArtifactText(run.runId, 'artv_final')).toBe('final');
      expect(() => store.putArtifactText(run.runId, 'artv_old', 'late')).toThrow();
      store.retainArtifactBodies(run.runId, []);
      store.retainArtifactBodies(run.runId, ['artv_final']);
      expect(() => store.putArtifactText(run.runId, 'artv_final', 'late')).toThrow();
    });

    it('lists tool-result and context bodies with their UTF-8 sizes and remembers what settlement kept', () => {
      const store = makeStore();
      const run = newRun();
      const other = newRun('run_store_2');
      store.insertRun(run);
      store.insertRun(other);
      store.putArtifactText(run.runId, 'result_call_1', 'é');
      store.putArtifactText(run.runId, 'ctx_abc', '{"a":1}');
      store.putArtifactText(run.runId, 'runtime_cp_1', 'state');
      store.putArtifactText(run.runId, 'manifest_cp_1', 'm');
      store.putArtifactText(run.runId, 'response_call_1', 'answer');
      store.putArtifactText(run.runId, 'resultant', 'not a tool result');
      store.putArtifactText(other.runId, 'result_call_2', 'other run');
      const listed = (runId: string) =>
        [...store.listTierBBodies(runId)].sort((a, b) => a.id.localeCompare(b.id));
      expect(listed(run.runId)).toEqual([
        { id: 'ctx_abc', bytes: 7 },
        { id: 'manifest_cp_1', bytes: 1 },
        { id: 'result_call_1', bytes: 2 },
        { id: 'runtime_cp_1', bytes: 5 },
      ]);
      expect(store.retainedArtifactBodies(run.runId)).toBeNull();
      store.retainArtifactBodies(run.runId, ['response_call_1', 'ctx_abc']);
      expect([...(store.retainedArtifactBodies(run.runId) ?? [])].sort()).toEqual([
        'ctx_abc',
        'response_call_1',
      ]);
      expect(listed(run.runId)).toEqual([{ id: 'ctx_abc', bytes: 7 }]);
      expect(listed(other.runId)).toEqual([{ id: 'result_call_2', bytes: 9 }]);
    });

    it('keeps nothing from a transaction that throws', () => {
      const store = makeStore();
      const run = newRun();
      const first = [stateEvent(run.runId, 1, 'validating')];
      store.transaction(() => {
        store.insertRun(run);
        store.appendEvents(run.runId, first);
        store.saveProjection(run.runId, project(run.runId, first));
      });

      expect(() =>
        store.transaction(() => {
          const next = [stateEvent(run.runId, 2, 'running')];
          store.appendEvents(run.runId, next);
          store.putArtifactText(run.runId, 'artv_1', 'body');
          store.putCommand({
            scope: run.runId,
            commandId: 'cmd_1',
            payloadHash: 'h',
            receipt: {
              commandId: 'cmd_1',
              runId: run.runId,
              status: 'applied',
              acceptedSeq: 2,
              target: `run:${run.runId}`,
              requestedBoundary: 'immediate',
              relatedEventIds: [],
            },
            runId: run.runId,
            directiveId: null,
          });
          throw new Error('projection update failed');
        }),
      ).toThrow('projection update failed');

      expect(store.readEvents(run.runId, 0).map((e) => e.runSeq)).toEqual([1]);
      expect(store.getArtifactText(run.runId, 'artv_1')).toBeNull();
      expect(store.getCommand(run.runId, 'cmd_1')).toBeNull();
      expect(store.getRun(run.runId)?.projection.status).toBe('validating');
    });

    it('rolls back a run that was inserted in the failed transaction', () => {
      const store = makeStore();
      expect(() =>
        store.transaction(() => {
          store.insertRun(newRun('run_gone'));
          throw new Error('stop');
        }),
      ).toThrow('stop');
      expect(store.getRun('run_gone')).toBeNull();
      expect(store.listRuns()).toEqual([]);
    });

    it('refuses an event that is not the next sequence number', () => {
      const store = makeStore();
      const run = newRun();
      store.transaction(() => store.insertRun(run));
      expect(() =>
        store.transaction(() =>
          store.appendEvents(run.runId, [stateEvent(run.runId, 2, 'running')]),
        ),
      ).toThrow();
      store.transaction(() =>
        store.appendEvents(run.runId, [stateEvent(run.runId, 1, 'validating')]),
      );
      expect(() =>
        store.transaction(() =>
          store.appendEvents(run.runId, [stateEvent(run.runId, 1, 'validating')]),
        ),
      ).toThrow();
      expect(store.readEvents(run.runId, 0)).toHaveLength(1);
    });

    it('records a command id once per scope and lists the newest run first', () => {
      const store = makeStore();
      const older = newRun('run_store_1');
      const newer = newRun('run_store_2');
      newer.snapshot = { ...newer.snapshot, startedAt: '2026-10-15T00:00:01.000Z' };
      const command = {
        scope: older.runId,
        commandId: 'cmd_1',
        payloadHash: 'h',
        originalRequestHash: 'original_request',
        receipt: {
          commandId: 'cmd_1',
          runId: older.runId,
          status: 'applied' as const,
          acceptedSeq: null,
          target: `run:${older.runId}`,
          requestedBoundary: 'immediate' as const,
          relatedEventIds: [],
        },
        runId: older.runId,
        directiveId: null,
      };
      store.transaction(() => {
        store.insertRun(older);
        store.insertRun(newer);
        store.putCommand(command);
      });
      expect(() => store.transaction(() => store.putCommand(command))).toThrow();
      expect(store.getCommand(older.runId, command.commandId)?.originalRequestHash).toBe(
        command.originalRequestHash,
      );
      expect(store.listRuns().map((r) => r.runId)).toEqual([newer.runId, older.runId]);
    });

    it('scopes summaries without losing tied start order, side questions or current status', () => {
      const store = makeStore();
      const first = { ...newRun('first'), sessionId: 'alpha' };
      const side = { ...newRun('side'), sessionId: 'alpha' };
      side.snapshot = { ...side.snapshot, aside: true };
      store.transaction(() => {
        store.insertRun(first);
        store.insertRun({ ...newRun('other'), sessionId: 'beta' });
        store.insertRun(side);
        store.insertRun(newRun('standalone'));
      });
      const all = store.listRuns();
      expect(store.listRuns({ sessionId: 'alpha' })).toEqual([all[1], all[3]]);
      expect(store.listRuns({ runId: 'side' })).toEqual([expect.objectContaining({ aside: true })]);
      expect(store.listRuns({ runId: 'missing' })).toEqual([]);
      expect(store.listRuns({ sessionId: 'missing' })).toEqual([]);
      store.saveProjection(first.runId, { ...first.projection, status: 'running' });
      expect(store.listRuns({ runId: 'first' })[0]?.status).toBe('running');
    });

    it('keeps artifact bodies immutable', () => {
      const store = makeStore();
      const run = newRun();
      store.transaction(() => {
        store.insertRun(run);
        store.putArtifactText(run.runId, 'artv_1', 'first');
      });
      expect(() =>
        store.transaction(() => store.putArtifactText(run.runId, 'artv_1', 'second')),
      ).toThrow();
      expect(store.getArtifactText(run.runId, 'artv_1')).toBe('first');
    });

    it('reads events in pages after a cursor, and keeps command scopes apart', () => {
      const store = makeStore();
      const run = newRun();
      const events = [stateEvent(run.runId, 1, 'validating'), stateEvent(run.runId, 2, 'running')];
      store.transaction(() => {
        store.insertRun(run);
        store.appendEvents(run.runId, events);
        store.saveProjection(run.runId, project(run.runId, events));
        store.putCommand({
          scope: '*',
          commandId: 'cmd_same',
          payloadHash: 'start',
          receipt: {
            commandId: 'cmd_same',
            runId: run.runId,
            status: 'applied',
            acceptedSeq: 1,
            target: `run:${run.runId}`,
            requestedBoundary: 'immediate',
            relatedEventIds: [],
          },
          runId: run.runId,
          directiveId: null,
        });
      });
      expect(store.readEvents(run.runId, 1).map((e) => e.runSeq)).toEqual([2]);
      expect(store.readEvents(run.runId, 0, 1).map((e) => e.runSeq)).toEqual([1]);
      expect(store.readEvents(run.runId, 2)).toEqual([]);
      expect(store.readEvents(run.runId, 0)).toEqual(events);
      expect(store.getCommand('*', 'cmd_same')?.payloadHash).toBe('start');
      expect(store.getCommand(run.runId, 'cmd_same')).toBeNull();
      expect(store.listRuns()).toEqual([
        {
          runId: run.runId,
          status: 'running',
          requestId: run.snapshot.requestId,
          round: 1,
          startedAt: '2026-10-15T00:00:00.000Z',
          projectId: options.recordsProject ? 'default' : null,
          sessionId: null,
        },
      ]);
      expect(store.getRun(run.runId)?.snapshot).toEqual(run.snapshot);
    });
  });
}
