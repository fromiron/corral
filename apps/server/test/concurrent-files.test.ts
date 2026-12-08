import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recoverSdkWorkers, sdkProcessChannel } from '@corral/adapter-pi';
import type { MessageBranchRequest } from '@corral/contracts';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { ImageStore } from '../src/images.ts';
import { prepareBranchSession } from '../src/session-branches.ts';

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
    db.prepare(
      "INSERT INTO work_sessions(id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES(?,'default',NULL,'t','',0,1,'x','x','[]')",
    ).run(id);
    await service.createWorktree(id, 'default');
  }
  return { root, db, service, cancel };
}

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
