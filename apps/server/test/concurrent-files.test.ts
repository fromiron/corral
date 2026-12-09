import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexReviewer } from '@corral/adapter-acp';
import { recoverSdkWorkers, sdkProcessChannel } from '@corral/adapter-pi';
import {
  type AgentAdapter,
  type MessageBranchRequest,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { type Db, openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import * as acpPeer from '../../../packages/adapter-acp/src/reviewer.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { ImageStore } from '../src/images.ts';
import {
  branchReservationHash,
  prepareBranchSession,
  recoverRequestWorkers,
} from '../src/session-branches.ts';

function addSession(db: Db, id: string) {
  db.prepare(
    "INSERT INTO work_sessions(id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES(?,'default',NULL,'t','',0,1,'x','x','[]')",
  ).run(id);
}

async function setup(setupEnded?: (sessionId: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'corral-concurrent-'));
  const db = openDatabase(':memory:');
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  writeFileSync(join(original, 'a.txt'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  const service = new WorkspaceService({
    db,
    clock: new FakeClock(),
    worktreeRoot: join(root, 'copies'),
    forbidden: [],
    ...(setupEnded ? { setup: { ended: setupEnded } } : {}),
  });
  const cancel = { aborted: false, onCancel: () => () => {} };
  await service.bind('default', original);
  await service.configure('default', { trusted: true });
  for (const id of ['s1', 's2']) {
    addSession(db, id);
    await service.createWorktree(id, 'default');
  }
  return { root, db, service, cancel };
}

function branchHost(
  db: Db,
  files: WorkspaceService,
  namespace: string,
  agents: AgentAdapter = new ScriptedAgentAdapter({ turns: 1 }),
  runtimeRecovery?: ConstructorParameters<typeof Coordinator>[0]['runtimeRecovery'],
) {
  const clock = new FakeClock();
  const store = new SqliteRunStore(db);
  const images = new ImageStore(db, clock);
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(namespace),
    store,
    files,
    agents,
    runtimeRecovery,
    branchReservationHash: branchReservationHash(db),
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' },
      }),
    },
  });
  const finish = (id: string) =>
    waitForProjection(new InProcessTransport(coordinator), id, (p) =>
      TERMINAL_RUN_STATUSES.has(p.status),
    );
  const start = (sessionId: string, commandId: string, definition = linearCorral(['worker'])) => {
    const result = coordinator.startRun({
      schemaVersion: '0.1',
      sessionId,
      commandId,
      definition,
      mode: 'live',
    });
    assert(result.runId, result.receipt.error?.message);
    return result.runId;
  };
  const request = (sourceRunId: string, commandId: string) => {
    const point = { sourceRunId, requestStart: true as const, contextOnly: true };
    return { ...point, commandId, expectedHash: coordinator.branchPreview(point).hash };
  };
  const send = (body: MessageBranchRequest, reserved?: (child: string) => Promise<void>) =>
    coordinator.branchRun(body, async (plan) => {
      const child = await prepareBranchSession(db, clock, files, images, body, plan);
      await reserved?.(child.sessionId);
      return child;
    });
  return { coordinator, store, start, finish, request, send };
}

it('keeps the first rerun receipt while its child is reserved and admits an independent command', async () => {
  const { db, root, service } = await setup();
  const release = new Gate();
  try {
    const h = branchHost(db, service, 'host');
    const a = h.start('s1', 'source_a');
    const b = h.start('s2', 'source_b');
    await Promise.all([h.finish(a), h.finish(b)]);
    const body = h.request(a, 'again');
    const reserved = new Gate();
    let child = '';
    const first = h.send(body, async (id) => {
      child = id;
      reserved.open();
      await release.wait();
    });
    await reserved.wait();
    try {
      expect(await h.send(h.request(b, 'again'))).toMatchObject({
        runId: null,
        receipt: { error: { code: 'IDEMPOTENCY_CONFLICT' } },
      });
      const ordinary = h.coordinator.startRun({
        schemaVersion: '0.1',
        sessionId: 's2',
        commandId: 'again',
        definition: linearCorral(['worker']),
        mode: 'mock',
      });
      expect(ordinary.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(h.coordinator.cancelAutoStart('again', 's2').receipt.error?.code).toBe(
        'IDEMPOTENCY_CONFLICT',
      );
      expect(h.store.getCommand('*', 'again')).toBeNull();
      const independent = await h.send(h.request(b, 'independent'));
      assert(independent.runId, independent.receipt.error?.message);
      expect((await h.finish(independent.runId)).status).toBe('succeeded');
      const duplicate = h.send(body);
      release.open();
      const result = await first;
      assert(result.runId, result.receipt.error?.message);
      expect(await h.finish(result.runId)).toMatchObject({
        status: 'succeeded',
        branchedFrom: { runId: a },
      });
      expect(await duplicate).toEqual(result);
      expect(await h.send(body)).toEqual(result);
      expect(h.store.getRun(result.runId)?.sessionId).toBe(child);
      expect(h.store.listRuns().filter((r) => r.sessionId === child)).toHaveLength(1);
    } finally {
      release.open();
      await first;
    }
  } finally {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('resumes the original child after setup waits and after reopening the database despite conflicting retries', async () => {
  const { db, root, service } = await setup();
  try {
    const h = branchHost(db, service, 'first');
    const a = h.start('s1', 'source_a');
    const b = h.start('s2', 'source_b');
    await Promise.all([h.finish(a), h.finish(b)]);
    const body = h.request(a, 'reserved_again');
    const wrong = { ...h.request(b, body.commandId), expectedHash: '0'.repeat(64) };
    const waiting = vi.spyOn(service, 'setupHolder').mockImplementation((sessionId) => ({
      kind: 'operation',
      operationKind: 'setup',
      id: 'setup',
      sessionId,
      state: 'active',
    }));
    const first = await h.send(body);
    expect(first.receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
    const child = first.receipt.error?.owner?.sessionId;
    assert(child);
    expect(await h.send(body)).toEqual(first);
    expect((await h.send(wrong)).receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(h.store.getCommand('*', body.commandId)).toBeNull();
    waiting.mockRestore();
    const file = join(root, 'reopened.db');
    await db.backup(file);
    const reopened = openDatabase(file);
    const files = new WorkspaceService({
      db: reopened,
      clock: new FakeClock(),
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
    });
    try {
      const restarted = branchHost(reopened, files, 'restarted');
      expect((await restarted.send(wrong)).receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
      const checkpoint = await restarted.coordinator.resumeRuntime({
        commandId: body.commandId,
        sourceRunId: a,
        checkpointId: 'unrelated',
        manifestHash: '0'.repeat(64),
        expectedSourceSeq: 1,
      });
      expect(checkpoint.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
      expect(restarted.store.getCommand('*', body.commandId)).toBeNull();
      const result = await restarted.send(body);
      assert(result.runId, result.receipt.error?.message);
      expect((await restarted.finish(result.runId)).branchedFrom?.runId).toBe(a);
      expect(restarted.store.getRun(result.runId)?.sessionId).toBe(child);
      expect(await restarted.send(body)).toEqual(result);
      expect(restarted.store.listRuns().filter((r) => r.sessionId === child)).toHaveLength(1);
      expect(
        reopened.prepare('SELECT id FROM work_sessions WHERE parent_session_id IS NOT NULL').all(),
      ).toHaveLength(1);
    } finally {
      await files.dispose();
      reopened.close();
    }
  } finally {
    vi.restoreAllMocks();
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('requires the original ACP reviewer to settle after its binding is removed from a Run with a Pi continuation', async () => {
  const { db, root, service } = await setup();
  const reviewing = new Gate();
  const exit = new Gate();
  const peer = vi.spyOn(acpPeer, 'runReview').mockImplementationOnce(async () => {
    reviewing.open();
    return {
      result: exit.wait().then(() => {
        throw new Error('reviewer exited');
      }),
      terminationMode: 'normal',
      cancel: async () => exit.open(),
    };
  });
  const pi = new ScriptedAgentAdapter({ turns: 1 });
  const team = linearCorral(['writer', 'reviewer']);
  const reviewerRole = team.roles.find((role) => role.id === 'reviewer_role');
  assert(reviewerRole);
  reviewerRole.outputContract = 'review';
  const reviewer = codexReviewer({
    roleId: reviewerRole.id,
    command: 'fixture',
    snapshot: async () => [],
  });
  const original = branchHost(db, service, 'original', {
    start: (input, host) => (input.role.id === reviewerRole.id ? reviewer : pi).start(input, host),
  });
  const sourceId = original.start('s1', 'review', team);
  try {
    await reviewing.wait();
    const source = original.store.getRun(sourceId);
    assert(source);
    expect(source.snapshot.continuationTarget).toMatchObject({ kind: 'pi', nodeId: 'writer' });
    const execution = Object.values(source.projection.executions).find(
      (e) => e.nodeId === 'reviewer',
    );
    assert(execution);
    expect(source.projection.usage[execution.executionId]).toMatchObject({
      kind: 'external_acp',
      attemptNo: execution.attemptNo,
      totalTokens: null,
    });
    const pending = join(root, 'before-exit.db');
    const settled = join(root, 'after-exit.db');
    await db.backup(pending);
    exit.open();
    await original.finish(sourceId);
    expect(original.store.readEvents(sourceId, 0)).toContainEqual(
      expect.objectContaining({
        type: 'execution.settled',
        payload: expect.objectContaining({
          executionId: execution.executionId,
          terminationMode: 'normal',
        }),
      }),
    );
    await db.backup(settled);
    const point = { sourceRunId: sourceId, requestStart: true as const, contextOnly: true };
    const body = {
      ...point,
      commandId: 'rerun',
      expectedHash: original.coordinator.branchPreview(point).hash,
    };
    for (const file of [pending, settled]) {
      const reopened = openDatabase(file);
      const files = new WorkspaceService({
        db: reopened,
        clock: new FakeClock(),
        worktreeRoot: join(root, 'copies'),
        forbidden: [],
      });
      try {
        const recovered = await recoverRequestWorkers(reopened, join(root, 'sdk-workers'));
        await files.recoverSealedBranches([]);
        files.confirmWorkerRecovery([]);
        const after = branchHost(reopened, files, 'restarted', pi, {
          confirm: () => {
            throw new Error('unexpected worker sweep');
          },
          requestSourceState: (run, ids) => recovered(run, ids, () => []),
        });
        const result = await after.send(body);
        const child = result.runId ? await after.finish(result.runId) : null;
        if (file === pending) {
          const error = {
            code: 'RUN_ALREADY_ACTIVE',
            owner: { kind: 'run', id: sourceId, sessionId: 's1', state: 'uncertain' },
          };
          expect(result).toMatchObject({ runId: null, receipt: { error } });
          expect(() => after.coordinator.branchPreview(point)).toThrowError(
            expect.objectContaining(error),
          );
        } else {
          expect(child?.branchedFrom?.runId).toBe(sourceId);
        }
      } finally {
        await files.dispose();
        reopened.close();
      }
    }
  } finally {
    exit.open();
    await original.finish(sourceId);
    peer.mockRestore();
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'linux')(
  'admits a recovered source only after its worker and ownership are confirmed, retaining unknown effects and current workers',
  async () => {
    const { db, root, service } = await setup();
    const leases = join(root, 'leases');
    const oldGate = new Gate();
    const newGate = new Gate();
    const startedA = new Gate();
    const startedB = new Gate();
    const currentStarted = new Gate();
    const workerEntry = join(
      import.meta.dirname,
      '../../../packages/adapter-pi/test/fixtures/orphan-worker.ts',
    );
    const priorWorker = sdkProcessChannel(workerEntry, { leaseDirectory: leases });
    const ready = new Promise<void>((resolve) => priorWorker.onFrame(() => resolve()));
    const exited = new Promise<void>((resolve) => priorWorker.onExit(() => resolve()));
    const before = branchHost(db, service, 'old', {
      async start(input, host) {
        const permit = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(permit.modelCallId);
        if (input.sessionId === 's2') startedB.open();
        else {
          await host.observe({
            kind: 'model_completed',
            modelCallId: permit.modelCallId,
            text: 'Done',
            usage: { inputTokens: 1, outputTokens: 1 },
          });
          startedA.open();
        }
        return {
          cancel: async () => {},
          waitForSettlement: async () => {
            await oldGate.wait();
            return { outcome: 'failed' };
          },
        };
      },
    });
    const a = before.start('s1', 'before_a');
    const b = before.start('s2', 'before_b');
    try {
      await Promise.all([ready, startedA.wait(), startedB.wait()]);
      const file = join(root, 'restart.db');
      await db.backup(file);
      const reopened = openDatabase(file);
      const recoveredWorkers = await recoverRequestWorkers(reopened, leases);
      await exited;
      expect(readdirSync(leases)).toEqual([]);
      const files = new WorkspaceService({
        db: reopened,
        clock: new FakeClock(),
        worktreeRoot: join(root, 'copies'),
        forbidden: [],
      });
      let current: string | undefined;
      const confirm = vi.fn(() => recoverSdkWorkers(leases));
      const protectedRuns = new Set([a]);
      await files.recoverSealedBranches([...protectedRuns]);
      files.confirmWorkerRecovery([...protectedRuns]);
      const recovery = {
        confirm,
        requestSourceState: (
          source: Parameters<typeof recoveredWorkers>[0],
          unconfirmed: readonly string[],
        ) => recoveredWorkers(source, unconfirmed, () => [...protectedRuns]),
      };
      const after = branchHost(
        reopened,
        files,
        'new',
        new ScriptedAgentAdapter({
          turns: 1,
          script: async (input) =>
            input.sessionId === 'bare'
              ? { outcome: 'failed', terminationMode: 'unconfirmed' }
              : null,
          beforeReply: async (_turn, input) => {
            if (input.sessionId !== 's2') return;
            const worker = sdkProcessChannel(workerEntry, { leaseDirectory: leases });
            const stopped = new Promise<void>((resolve) => worker.onExit(() => resolve()));
            worker.onFrame(() => currentStarted.open());
            try {
              await newGate.wait();
            } finally {
              worker.kill();
              await stopped;
            }
          },
        }),
        recovery,
      );
      try {
        expect(after.store.getRun(a)?.projection.status).toBe('interrupted');
        expect(after.store.getRun(b)?.projection.status).toBe('interrupted');
        current = after.start('s2', 'current');
        await currentStarted.wait();
        const lease = readdirSync(leases).find((name) => name.endsWith('.json'));
        assert(lease);
        const leaseFile = join(leases, lease);
        const currentLease = readFileSync(leaseFile, 'utf8');
        const uncertain = async (sourceRunId: string, sessionId: string) => {
          const point = { sourceRunId, requestStart: true as const, contextOnly: true };
          const error = {
            code: 'RUN_ALREADY_ACTIVE',
            owner: { kind: 'run', id: sourceRunId, sessionId, state: 'uncertain' },
          };
          expect(() => after.coordinator.branchPreview(point)).toThrowError(
            expect.objectContaining(error),
          );
          expect(
            await after.send({
              ...point,
              commandId: 'again_' + sessionId,
              expectedHash: '0'.repeat(64),
            }),
          ).toMatchObject({ runId: null, receipt: { error } });
        };
        await uncertain(a, 's1');
        await uncertain(b, 's2');
        expect(Object.values(after.store.getRun(b)!.projection.effects)).toContainEqual(
          expect.objectContaining({ kind: 'model_request', outcome: 'unknown' }),
        );
        protectedRuns.delete(a);
        await uncertain(a, 's1');
        expect(files.confirmWorkerRecovery([], a)).toBe(1);
        const sourceEvents = after.store.readEvents(a, 0);
        expect(Object.values(after.store.getRun(a)!.projection.effects)).toContainEqual(
          expect.objectContaining({ kind: 'model_request', outcome: 'succeeded' }),
        );
        const again = await after.send(after.request(a, 'again_s1'));
        assert(again.runId, again.receipt.error?.message);
        expect((await after.finish(again.runId)).branchedFrom?.runId).toBe(a);
        expect(after.store.readEvents(a, 0)).toEqual(sourceEvents);
        await uncertain(b, 's2');
        addSession(reopened, 'bare');
        const fresh = after.start('bare', 'later_unconfirmed');
        await after.finish(fresh);
        await uncertain(fresh, 'bare');
        expect(confirm).not.toHaveBeenCalled();
        expect(readFileSync(leaseFile, 'utf8')).toBe(currentLease);
        expect(() => process.kill(JSON.parse(currentLease).pid, 0)).not.toThrow();
      } finally {
        newGate.open();
        if (current) await after.finish(current);
        await files.dispose();
        reopened.close();
      }
    } finally {
      oldGate.open();
      priorWorker.kill();
      await exited;
      await Promise.all([before.finish(a), before.finish(b)]);
      await service.dispose();
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== 'linux')(
  'reruns a settled live request without sweeping an unrelated worker lease or changing the source files',
  async () => {
    const setupDone = new Gate();
    const { root, db, service } = await setup(() => setupDone.open());
    const clock = new FakeClock();
    const images = new ImageStore(db, clock);
    const leases = join(root, 'workers');
    const ready = new Gate();
    const hold = new Gate();
    const confirm = vi.fn(() => recoverSdkWorkers(leases));
    const c = new Coordinator({
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      store: new SqliteRunStore(db),
      files: service,
      runtimeRecovery: { confirm },
      models: {
        resolve: (profile) => ({
          ok: true,
          snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' },
        }),
      },
      agents: new ScriptedAgentAdapter({
        turns: 1,
        beforeReply: async (_turn, input) => {
          if (input.sessionId !== 's2') return;
          const worker = sdkProcessChannel(
            join(
              import.meta.dirname,
              '../../../packages/adapter-pi/test/fixtures/orphan-worker.ts',
            ),
            { leaseDirectory: leases },
          );
          const exited = new Promise<void>((resolve) => worker.onExit(() => resolve()));
          worker.onFrame(() => ready.open());
          try {
            await hold.wait();
          } finally {
            worker.kill();
            await exited;
          }
        },
      }),
    });
    const transport = new InProcessTransport(c);
    const finish = (id: string) =>
      waitForProjection(transport, id, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      );
    const start = (sessionId: string) =>
      c.startRun({
        schemaVersion: '0.1',
        commandId: sessionId,
        sessionId,
        definition: linearCorral(['worker']),
        mode: 'live',
      });
    const send = (request: MessageBranchRequest) =>
      c.branchRun(request, (plan) =>
        prepareBranchSession(db, clock, service, images, request, plan),
      );
    let other: string | null = null;
    try {
      const source = start('s1').runId;
      assert(source);
      expect((await finish(source)).status).toBe('succeeded');
      const baseline = await service.currentTree('s1');
      assert(baseline);
      await service.recordRunStart(source, 's1', baseline);
      const copy = service.copyOf('s1')?.worktree;
      assert(copy);
      const sourceFile = join(copy, 'a.txt');
      writeFileSync(sourceFile, 'after\n');
      other = start('s2').runId;
      assert(other);
      await ready.wait();
      const leaseName = readdirSync(leases).find((name) => name.endsWith('.json'));
      assert(leaseName);
      const lease = join(leases, leaseName);
      const originalLease = readFileSync(lease, 'utf8');
      const request = (contextOnly: boolean, commandId: string) => {
        const point = { sourceRunId: source, requestStart: true as const, contextOnly };
        const preview = c.branchPreview(point);
        expect(preview.kind).toBe(contextOnly ? 'context_only' : 'checkpoint');
        return { ...point, commandId, expectedHash: preview.hash };
      };
      const then = request(false, 'again_then');
      const fifo = join(root, 'finish-setup');
      execFileSync('mkfifo', [fifo]);
      await service.configure('default', {
        setupCommand: `read ready < '${fifo.replaceAll("'", "'\\''")}'`,
        setupRevision: 0,
      });
      const waiting = await send(then);
      expect(waiting.receipt.error).toMatchObject({
        code: 'RUN_ALREADY_ACTIVE',
        owner: { operationKind: 'setup' },
      });
      const child = waiting.receipt.error?.owner?.sessionId;
      assert(child);
      await writeFile(fifo, 'ready\n');
      await setupDone.wait();
      await service.configure('default', { setupCommand: null, setupRevision: 1 });
      const result = await send(then);
      expect(result.receipt.error).toBeUndefined();
      assert(result.runId);
      expect((await finish(result.runId)).branchedFrom?.kind).toBe('checkpoint');
      expect(await send(then)).toEqual(result);
      expect(c.listRuns().filter((run) => run.sessionId === child)).toHaveLength(1);
      expect(
        db.prepare('SELECT id FROM work_sessions WHERE parent_session_id=?').all('s1'),
      ).toHaveLength(1);
      const childCopy = service.copyOf(child);
      assert(childCopy);
      expect(readFileSync(join(childCopy.worktree, 'a.txt'), 'utf8')).toBe('before\n');
      const now = await send(request(true, 'again_now'));
      expect(now.receipt.error).toBeUndefined();
      assert(now.runId);
      expect((await finish(now.runId)).branchedFrom?.kind).toBe('context_only');
      const current = service.sessionOfRun(now.runId);
      const currentCopy = current && service.copyOf(current);
      assert(currentCopy);
      expect(readFileSync(join(currentCopy.worktree, 'a.txt'), 'utf8')).toBe('after\n');
      const checkpoint = service.runStartFiles(source);
      assert(checkpoint);
      const ref = `refs/corral/s1/checkpoints/${createHash('sha256').update(checkpoint.checkpointId).digest('hex')}`;
      const empty = execFileSync('git', ['hash-object', '-w', '-t', 'tree', '--stdin'], {
        cwd: copy,
        input: '',
        encoding: 'utf8',
      }).trim();
      for (const [commandId, update] of [
        ['moved', [ref, empty]],
        ['removed', ['-d', ref]],
      ] as const) {
        const stale = request(false, commandId);
        execFileSync('git', ['update-ref', ...update], { cwd: copy });
        expect(await send(stale)).toMatchObject({
          runId: null,
          receipt: { error: { code: 'REVISION_CONFLICT' } },
        });
      }
      expect(
        db.prepare('SELECT id FROM work_sessions WHERE parent_session_id=?').all('s1'),
      ).toHaveLength(2);
      expect(readFileSync(sourceFile, 'utf8')).toBe('after\n');
      expect(confirm).not.toHaveBeenCalled();
      expect(c.getSnapshot(other).projection.status).toBe('running');
      expect(readFileSync(lease, 'utf8')).toBe(originalLease);
      expect(() => process.kill(JSON.parse(originalLease).pid, 0)).not.toThrow();
    } finally {
      hold.open();
      if (other) await finish(other);
      await service.dispose();
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('parallel reader pins writer input; same tree rejects second writer; other tree proceeds', async () => {
  const { root, db, service, cancel } = await setup();
  try {
    for (const [id, sessionId] of [
      ['writer', 's1'],
      ['reader', 's1'],
      ['other', 's2'],
    ]) {
      db.prepare(
        "INSERT INTO runs(id,corral_id,definition_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id) VALUES(?,'c','h','{}','running',0,'{}','x','default',?)",
      ).run(id, sessionId);
    }
    expect(service.hasPendingProcesses()).toBe(false);
    const firstRead = service.currentTree('s1');
    const queuedRead = service.currentTree('s1');
    expect(service.hasPendingProcesses()).toBe(true);
    await firstRead;
    expect(service.hasPendingProcesses()).toBe(true);
    await queuedRead;
    expect(service.hasPendingProcesses()).toBe(false);
    service.acquireRun('writer', 's1', true);
    const preparation = service.prepareRun('writer');
    expect(service.hasPendingProcesses()).toBe(true);
    await preparation;
    expect(service.hasPendingProcesses()).toBe(false);
    const copy = service.copyOf('s1');
    if (!copy) throw new Error('working copy missing');
    writeFileSync(join(copy.worktree, 'a.txt'), 'intermediate writer bytes\n');
    service.acquireRun('reader', 's1', false);
    service.acquireRun('other', 's2', true);
    await service.prepareRun('reader');
    expect(() => service.acquireRun('conflict', 's1', true)).toThrow(/writer/);
    const input = {
      name: 'read_file' as const,
      runId: 'reader',
      executionId: 'e',
      toolCallId: 't',
      args: { path: 'a.txt' },
    };
    expect(await service.execute(input, cancel)).toMatchObject({ text: 'before\n' });
    expect(await service.execute({ ...input, name: 'read' }, cancel)).toMatchObject({
      text: 'before\n',
    });
    // A snapshot reader lists its pinned input tree's root for a folder that names the root.
    for (const path of ['.', './', ''])
      expect(
        await service.execute({ ...input, name: 'list_files', args: { path } }, cancel),
      ).toEqual({ files: [{ path: 'a.txt', bytes: 7 }], truncated: false });
    await expect(
      service.execute({ ...input, name: 'list_files', args: { path: '..' } }, cancel),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(service.execute({ ...input, args: { path: '.' } }, cancel)).rejects.toMatchObject({
      code: 'SCHEMA_INVALID',
      message: 'the path names no file',
    });
    expect((await service.readPreviewSnapshot('reader', 'a.txt'))?.toString()).toBe('before\n');
    expect(await service.readPreviewSnapshot('writer', 'a.txt')).toBeNull();
    const readerFiles = await service.reviewSnapshot('reader', ['a.txt']);
    const writerFiles = await service.reviewSnapshot('writer', ['a.txt']);
    expect(readerFiles.map((f) => f.data.toString())).toEqual(['before\n']);
    expect(writerFiles.map((f) => f.data.toString())).toEqual(['intermediate writer bytes\n']);
    await expect(service.reviewSnapshot('reader', ['../a.txt'])).rejects.toThrow();
    expect(await service.currentTreeForRun('reader')).toBe(await service.startBaseline('writer'));
    const ending = service.snapshotRun('reader', 's1', 'end');
    expect(service.hasPendingProcesses()).toBe(true);
    expect(await ending).toBe(await service.startBaseline('reader'));
    expect(service.hasPendingProcesses()).toBe(false);
    await expect(
      service.execute(
        { ...input, name: 'write_file', args: { path: 'a.txt', text: 'bad' } },
        cancel,
      ),
    ).rejects.toThrow(/promoted/);
    service.releaseRun('writer', false);
    expect(service.hasUnsafeWorktreeOwner('s1')).toBe(true);
    await expect(service.execute({ ...input, runId: 'writer' }, cancel)).rejects.toThrow(
      /no longer active/,
    );
    expect(() => service.acquireRun('later', 's1', true)).toThrow();
    service.releaseRun('other', true);
    expect(() => service.acquireRun('next', 's2', true)).not.toThrow();
    // No external worker or command exists in this fixture; explicit recovery may release it.
    service.confirmWorkerRecovery();
    expect(service.hasUnsafeWorktreeOwner('s1')).toBe(false);
    expect(() => service.acquireRun('recovered', 's1', true)).not.toThrow();
  } finally {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('Run readers use a human writer input tree and worker recovery retains human ownership', async () => {
  const { root, db, service, cancel } = await setup();
  try {
    const access = new WorkspaceAccessStore(db);
    const owner = { kind: 'user', id: 'human_save' } as const;
    const copy = service.copyOf('s1');
    const view = service.worktreeView('s1');
    const before = await service.currentTree('s1');
    if (!copy || !view || !before) throw new Error('working copy baseline missing');
    access.acquire(owner, 's1', copy.worktree, true, view.copyGeneration);
    access.pin(owner, before);
    expect(service.hasUnsafeWorktreeOwner('s1')).toBe(true);
    expect(() => service.acquireRun('writer_conflict', 's1', true)).toThrow(/writer/);
    writeFileSync(join(copy.worktree, 'a.txt'), 'human write in progress\n');
    db.prepare(
      "INSERT INTO runs(id,corral_id,definition_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id) VALUES('human_reader','c','h','{}','running',0,'{}','x','default','s1')",
    ).run();
    service.acquireRun('human_reader', 's1', false);
    await service.prepareRun('human_reader');
    expect(
      await service.execute(
        {
          name: 'read_file',
          runId: 'human_reader',
          executionId: 'e',
          toolCallId: 't',
          args: { path: 'a.txt' },
        },
        cancel,
      ),
    ).toMatchObject({ text: 'before\n' });
    service.releaseRun('human_reader', false);
    access.release(owner, false);
    service.confirmWorkerRecovery();
    expect(access.get({ kind: 'run', id: 'human_reader' })?.state).toBe('released');
    expect(access.get(owner)?.state).toBe('uncertain');
    expect(() => service.acquireRun('blocked_after_recovery', 's1', true)).toThrow(/writer/);
    await expect(service.removeWorktree('s1')).rejects.toThrow(/owner|access/);
  } finally {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
