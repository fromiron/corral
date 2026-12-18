import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, SqliteRunStore } from '../src/index.ts';

const dirs: string[] = [];
function path() {
  const dir = mkdtempSync(join(tmpdir(), 'corral-command-identity-'));
  dirs.push(dir);
  return join(dir, 'workspace.db');
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('durable command identity', () => {
  it('preserves successful and refused request fingerprints across a backend restart', async () => {
    const file = path();
    const open = () => {
      const db = openDatabase(file);
      const coordinator = new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        store: new SqliteRunStore(db),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
      });
      return { db, transport: new InProcessTransport(coordinator), coordinator };
    };
    const request = {
      schemaVersion: '0.1' as const,
      commandId: 'cmd_success',
      brief: 'A short request',
      mode: 'mock' as const,
      choice: { modelProfile: 'model-a' },
    };
    const refused = {
      ...request,
      commandId: 'cmd_refused',
      references: [{ kind: 'run' as const, runId: 'run_missing' }],
    };
    const first = open();
    const success = await first.transport.startRun(request);
    await waitForProjection(first.transport, success.runId ?? '', (p) => p.status === 'succeeded');
    const failure = await first.transport.startRun(refused);
    expect(failure.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    const { modelCalls, usage } = first.coordinator.getSnapshot(success.runId ?? '').projection;
    expect(Object.values(modelCalls)).toHaveLength(1);
    first.db.close();

    const restarted = open();
    expect(await restarted.transport.startRun(request)).toEqual(success);
    expect(await restarted.transport.startRun(refused)).toEqual(failure);
    for (const original of [request, refused]) {
      const changed = await restarted.transport.startRun({
        ...original,
        brief: 'A different request',
      });
      expect(changed.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(changed.runId).toBeNull();
    }
    expect(restarted.coordinator.getSnapshot(success.runId ?? '').projection.usage).toEqual(usage);
    expect(restarted.coordinator.getSnapshot(success.runId ?? '').projection.modelCalls).toEqual(
      modelCalls,
    );
    expect(restarted.coordinator.listRuns()).toHaveLength(1);
    restarted.db.close();
  });
});
