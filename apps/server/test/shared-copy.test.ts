import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  agentConfig,
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

// A local host shares the Paddock (workbench.md 공유 개발 모드): agent writing runs, tasks,
// terminals, documents, Git work and checks run side by side, the compare-and-swap protections
// kept. A server without sharing keeps the single writer, and its refusal names the holder
// (api-contract.md 오류, `owner`).
vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
const live = () => ({ aborted: false, onCancel: (_fn: () => void) => () => {} });
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

async function setup(shares: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'corral-shared-copy-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=f@example.test', ...args], {
      cwd: original,
    });
  writeFileSync(join(original, 'a.txt'), 'one\n');
  writeFileSync(
    join(original, 'package.json'),
    JSON.stringify({ scripts: { serve: 'node server.cjs' } }),
  );
  writeFileSync(
    join(original, 'server.cjs'),
    "const fs=require('fs'); const s=require('http').createServer((q,r)=>r.end(fs.readFileSync('a.txt')));s.listen(0,'127.0.0.1',()=>console.log('READY '+s.address().port));\n",
  );
  git('add', '.');
  git('commit', '-qm', 'base');
  git('branch', 'topic');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default','t','',0,1,'x','x','[]')",
  ).run();
  const clock = new FakeClock();
  const make = () =>
    new WorkspaceService({
      db,
      clock,
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
      hostId: 'host',
      allowSharedDevelopment: shares,
    });
  let service = make();
  cleanups.push(async () => {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.bind('default', original);
  await service.configure('default', {
    ...checkVersion(await service.view('default')),
    verifyCommands: [
      {
        id: 'check',
        name: 'Check',
        timeoutMs: 30000,
        argv: ['git', 'show', 'HEAD:a.txt'],
      },
    ],
  });
  const copy = await service.createWorktree('s1', 'default');
  const target = {
    hostId: 'host',
    projectId: 'default',
    bindingId: copy.bindingId,
    sessionId: 's1',
    copyGeneration: copy.copyGeneration,
  };
  const path = join(root, 'copies', copy.bindingId, 's1');
  /** An agent run of this session, as the coordinator records it before admitting it. */
  const run = (id: string, permissionMode?: string) =>
    db
      .prepare(`INSERT INTO runs
      (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
      VALUES (?, ?, 'h',?,'running',0,'{}','x','default','s1')`)
      .run(id, 'request_' + id, JSON.stringify(permissionMode ? { permissionMode } : {}));
  const save = (operationId: string, base = 'one\n', text = 'two\n', at = target) => ({
    operationId,
    kind: 'save' as const,
    target: at,
    path: 'a.txt',
    baseHash: hash(base),
    text,
    editVersion: 1,
  });
  const task = async (operationId: string) => {
    await service.startTask('s1', { operationId, target, script: 'serve' });
    await vi.waitFor(
      () => expect(service.taskOutput('s1', operationId, 0)?.text).toMatch(/READY \d+/),
      { timeout: 15_000 },
    );
  };
  return {
    get service() {
      return service;
    },
    restart: async () => {
      await service.dispose();
      service = make();
    },
    root,
    db,
    clock,
    target,
    path,
    run,
    save,
    task,
  };
}

describe('a local host shares the Paddock', () => {
  it('admits a writing agent run while a task runs, and the run commands beside it', async () => {
    const s = await setup(true);
    await s.task('dev');
    s.run('writer');
    expect(() => s.service.acquireRun('writer', 's1', true)).not.toThrow();
    await s.service.prepareRun('writer');
    const input = {
      runId: 'writer',
      executionId: 'exec',
      attemptNo: 1,
      effectId: 'effect',
      request: { command: "printf 'edited\\n' > a.txt" },
    };
    const plan = await s.service.planCommand(input, live());
    expect(await s.service.runCommand(input, plan, plan.fingerprint, live())).toMatchObject({
      state: 'completed',
      exitCode: 0,
    });
  });

  it('admits a task while an agent writes', async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await expect(
      s.service.startTask('s1', { operationId: 'dev', target: s.target, script: 'serve' }),
    ).resolves.toMatchObject({ state: 'running' });
  });

  it.skipIf(process.platform !== 'linux')('admits a terminal while an agent writes', async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await expect(
      s.service.terminals.create('s1', {
        operationId: 'terminal',
        target: s.target,
        shellId: 'bash',
        cols: 80,
        rows: 24,
      }),
    ).resolves.toMatchObject({ terminalId: 'terminal' });
  });

  it('admits a branch switch while an agent writes', async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    const status = await s.service.gitStatus({ kind: 'session', id: 's1' });
    await expect(
      s.service.changeGit('s1', {
        kind: 'switch',
        operationId: 'switch',
        target: s.target,
        expect: { head: status.head.oid, indexHash: status.indexHash },
        branch: 'topic',
      }),
    ).resolves.toMatchObject({ state: 'succeeded' });
  });

  it("admits a person's save beside a writing agent run, and still refuses another copy generation", async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    expect(await s.service.changeDocument('s1', s.save('save'))).toMatchObject({
      state: 'succeeded',
    });
    await expect(
      s.service.changeDocument(
        's1',
        s.save('stale', 'two\n', 'three\n', {
          ...s.target,
          copyGeneration: s.target.copyGeneration + 1,
        }),
      ),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  });

  /** A run as the coordinator admits it: its copy access, then its result target and start. */
  const admit = async (s: Awaited<ReturnType<typeof setup>>, runId: string) => {
    s.run(runId);
    s.service.acquireRun(runId, 's1', true);
    s.service.recordRunTarget(runId, 's1');
    await s.service.prepareRun(runId);
  };
  const authors = async (s: Awaited<ReturnType<typeof setup>>, runId: string) =>
    Object.fromEntries(
      (await s.service.changes('s1', { kind: 'run', runId }, () => false)).files.map((f) => [
        f.path,
        f.provenance,
      ]),
    );

  it('a run whose end is unconfirmed holds nothing: the next run writes, a save lands, the overlap is unknown, and restore waits for recovery', async () => {
    const s = await setup(true);
    s.run('confirmed');
    s.service.acquireRun('confirmed', 's1', true);
    s.service.releaseRun('confirmed', true);
    expect(await s.service.changeDocument('s1', s.save('after_confirmed'))).toMatchObject({
      state: 'succeeded',
    });
    s.run('unconfirmed');
    s.service.acquireRun('unconfirmed', 's1', true);
    s.service.releaseRun('unconfirmed', false);
    expect(
      await s.service.changeDocument('s1', s.save('while_unconfirmed', 'two\n', 'three\n')),
    ).toMatchObject({ state: 'succeeded' });
    await admit(s, 'next');
    writeFileSync(join(s.path, 'b.txt'), 'written beside the unconfirmed run\n');
    expect(await authors(s, 'next')).toEqual({ 'b.txt': 'unknown' });
    s.service.releaseRun('next', true);
    expect(s.service.unsafeWorktreeOwner('s1')).toMatchObject({
      kind: 'run',
      id: 'unconfirmed',
      state: 'uncertain',
    });
    s.service.confirmWorkerRecovery();
    expect(s.service.hasUnsafeWorktreeOwner('s1')).toBe(false);
    await admit(s, 'after_recovery');
    writeFileSync(join(s.path, 'c.txt'), 'after recovery\n');
    expect(await authors(s, 'after_recovery')).toEqual({ 'c.txt': 'external_observed' });
  });

  it('after a restart an unconfirmed task holds neither a save nor the next run, and is settled on its own once its process is gone', async () => {
    const s = await setup(true);
    const ops = new WorkbenchOperations(s.db, s.clock);
    const task = { script: 'serve', command: 'node server.cjs', packageManager: 'npm' };
    ops.admit(
      { operationId: 'dev', target: s.target, kind: 'task', requestHash: 'dev' },
      s.path,
      task,
    );
    await s.restart();
    expect(await s.service.changeDocument('s1', s.save('after_restart'))).toMatchObject({
      state: 'succeeded',
    });
    await admit(s, 'beside');
    writeFileSync(join(s.path, 'b.txt'), 'beside the task\n');
    expect(await authors(s, 'beside')).toEqual({ 'b.txt': 'unknown' });
    s.service.releaseRun('beside', true);
    ops.updatePending('dev', { ...task, pid: 2_147_000_000 });
    await admit(s, 'after_gone');
    expect(ops.get('dev')?.state).toBe('cancelled');
    writeFileSync(join(s.path, 'c.txt'), 'after the task is gone\n');
    expect(await authors(s, 'after_gone')).toEqual({ 'c.txt': 'external_observed' });
  });

  it("runs a person's check while an owner's end is unconfirmed", async () => {
    const s = await setup(true);
    s.run('unconfirmed');
    s.service.acquireRun('unconfirmed', 's1', true);
    s.service.releaseRun('unconfirmed', false);
    const id = await s.service.verify('s1', 'default', 'check');
    expect(await s.service.waitVerification(id)).toMatchObject({ exitCode: 0 });
  });

  it('runs an approved command when a person saved between its plan and its launch', async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await s.service.prepareRun('writer');
    const input = {
      runId: 'writer',
      executionId: 'exec',
      attemptNo: 1,
      effectId: 'effect',
      request: { command: "printf 'command\\n' >> b.txt" },
    };
    const plan = await s.service.planCommand(input, live());
    // The person's save lands in the live copy between the plan and the launch.
    writeFileSync(join(s.path, 'a.txt'), 'saved by the person\n');
    expect(await s.service.runCommand(input, plan, plan.fingerprint, live())).toMatchObject({
      state: 'completed',
      exitCode: 0,
    });
  });

  it("runs a person's check while an agent writes, on the copy as it was when the check started", async () => {
    const s = await setup(true);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await s.service.prepareRun('writer');
    writeFileSync(join(s.path, 'a.txt'), 'agent\n');
    const id = await s.service.verify('s1', 'default', 'check');
    writeFileSync(join(s.path, 'a.txt'), 'after the check started\n');
    const report = await s.service.waitVerification(id);
    expect(report).toMatchObject({ exitCode: 0 });
    expect(JSON.stringify(report.output)).toContain('agent');
    expect(JSON.stringify(report.output)).not.toContain('after the check started');
  });

  it('a read-only run started while an agent writes reads its own snapshot of the copy at its start', async () => {
    const s = await setup(true);
    const gates = new Map<string, { started: Gate; finish: Gate }>();
    const coordinator = new Coordinator({
      clock: s.clock,
      timers: s.clock,
      ids: new SequentialIdFactory(),
      store: new SqliteRunStore(s.db),
      files: s.service,
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        appendNotes: false,
        script: async (input) => {
          const gate = gates.get(input.agent.name)!;
          gate.started.open();
          await gate.finish.wait();
          return null;
        },
      }),
    });
    const transport = new InProcessTransport(coordinator);
    const ids: string[] = [];
    const start = async (name: string, write = false) => {
      const gate = { started: new Gate(), finish: new Gate() };
      gates.set(name, gate);
      const taskScope = write ? 'work' : 'review_only';
      const { runId, receipt } = await transport.startRun(
        runRequest({
          commandId: 'start_' + name,
          sessionId: 's1',
          input: { brief: name, criteria: ['Check the working copy'], taskScope },
          options: { mode: 'mock', choice: { modelProfile: 'model-a' }, taskScope },
          main: agentConfig({ name, allowedWorkTools: [write ? 'write_file' : 'read_file'] }),
        }),
      );
      if (!runId) throw new Error(receipt.error?.code);
      ids.push(runId);
      await gate.started.wait();
      return runId;
    };
    try {
      await start('writer', true);
      const reader = await start('reader_before');
      expect(await s.service.changeDocument('s1', s.save('between_readers'))).toMatchObject({
        state: 'succeeded',
      });
      const later = await start('reader_after');
      expect((await s.service.readPreviewSnapshot(reader, 'a.txt'))?.toString()).toBe('one\n');
      expect((await s.service.readPreviewSnapshot(later, 'a.txt'))?.toString()).toBe('two\n');
      gates.get('reader_before')!.finish.open();
      await waitForProjection(transport, reader, (p) => p.status === 'succeeded');
      const observed = await s.service.runEndEvidence.readRunEndEvidence({
        sessionId: 's1',
        runId: reader,
      });
      expect(observed.baseTree).toMatch(/^[a-f0-9]{40,64}$/);
      expect(observed.endTree).toBe(observed.baseTree);
    } finally {
      for (const gate of gates.values()) gate.finish.open();
      await Promise.all(
        ids.map((id) =>
          waitForProjection(transport, id, (p) =>
            ['succeeded', 'failed', 'cancelled'].includes(p.status),
          ),
        ),
      );
    }
  });

  it('restore is unsafe only while an agent writes, not while a task runs', async () => {
    const s = await setup(true);
    await s.task('dev');
    expect(s.service.hasUnsafeWorktreeOwner('s1')).toBe(false);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    expect(s.service.hasUnsafeWorktreeOwner('s1')).toBe(true);
    s.service.releaseRun('writer', true);
    expect(s.service.hasUnsafeWorktreeOwner('s1')).toBe(false);
  });
});

describe('a server without sharing keeps the single writer', () => {
  it.skipIf(process.platform !== 'linux')('refuses a terminal while an agent writes', async () => {
    const s = await setup(false);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await expect(
      s.service.terminals.create('s1', {
        operationId: 'terminal',
        target: s.target,
        shellId: 'bash',
        cols: 80,
        rows: 24,
      }),
    ).rejects.toMatchObject({
      code: 'RUN_ALREADY_ACTIVE',
      owner: { kind: 'run', id: 'writer', sessionId: 's1', state: 'active' },
    });
  });

  it('refuses a writing agent run while a task holds the copy, naming the task', async () => {
    const s = await setup(false);
    await s.task('dev');
    s.run('writer');
    let refusal: unknown;
    try {
      s.service.acquireRun('writer', 's1', true);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: 'RUN_ALREADY_ACTIVE',
      owner: { kind: 'task', id: 'dev', sessionId: 's1', state: 'active' },
    });
  });

  it("refuses a task and a person's save while an agent writes, naming the run", async () => {
    const s = await setup(false);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    const owner = { kind: 'run', id: 'writer', sessionId: 's1', state: 'active' };
    await expect(
      s.service.startTask('s1', { operationId: 'dev', target: s.target, script: 'serve' }),
    ).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE', owner });
    await expect(s.service.changeDocument('s1', s.save('save'))).rejects.toMatchObject({
      code: 'RUN_ALREADY_ACTIVE',
      owner,
    });
  });

  it('still refuses a command whose copy changed between its plan and its launch', async () => {
    const s = await setup(false);
    s.run('writer');
    s.service.acquireRun('writer', 's1', true);
    await s.service.prepareRun('writer');
    const input = {
      runId: 'writer',
      executionId: 'exec',
      attemptNo: 1,
      effectId: 'effect',
      request: { command: "printf 'command\\n' >> b.txt" },
    };
    const plan = await s.service.planCommand(input, live());
    writeFileSync(join(s.path, 'a.txt'), 'external\n');
    await expect(s.service.runCommand(input, plan, plan.fingerprint, live())).rejects.toMatchObject(
      { code: 'REVISION_CONFLICT' },
    );
  });
});

it('five terminals on a shared host leave one person hold beside the writing Run', async () => {
  const s = await setup(true);
  const shells = [];
  for (const id of ['first', 'second', 'third', 'fourth', 'fifth']) {
    const shell = await s.service.terminals.create('s1', {
      target: s.target,
      operationId: id,
      shellId: 'bash',
      cols: 80,
      rows: 24,
    });
    await vi.waitFor(() => expect(s.service.terminals.get('s1', id).state).toBe('running'), {
      timeout: 20000,
    });
    shells.push(shell);
  }
  s.run('writer');
  s.service.acquireRun('writer', 's1', true);
  const owners = async () => (await s.service.removalPlan('s1')).owners;
  expect(await owners()).toEqual([
    expect.objectContaining({ id: 'writer', kind: 'run' }),
    expect.objectContaining({ id: 'first', operation: 'terminal' }),
  ]);
  for (const shell of shells.slice().reverse()) {
    await s.service.terminals.stop('s1', shell.terminalId, {
      target: s.target,
      generation: shell.generation,
    });
    expect((await owners()).filter((o) => o.operation === 'terminal')).toHaveLength(
      shell.terminalId === 'first' ? 0 : 1,
    );
  }
  expect(await owners()).toEqual([expect.objectContaining({ id: 'writer', kind: 'run' })]);
  s.service.releaseRun('writer', true);
}, 90000);

it('a service started by an active run holds the copy until the run releases it', async () => {
  const s = await setup(false);
  s.run('writer');
  s.service.acquireRun('writer', 's1', true);
  await s.service.prepareRun('writer');
  const input = {
    runId: 'writer',
    executionId: 'exec',
    attemptNo: 1,
    effectId: 'service',
    request: { command: 'node server.cjs', mode: 'service' as const, timeoutMs: 30000 },
  };
  const plan = await s.service.planCommand(input, live());
  const report = await s.service.runCommand(input, plan, plan.fingerprint, live());
  expect(report.state).toBe('running');
  await expect(
    s.service.startTask('s1', {
      operationId: 'beside_service',
      target: s.target,
      script: 'serve',
    }),
  ).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE', owner: { kind: 'run', id: 'writer' } });
  await s.service.stopRunServices('writer');
  s.service.releaseRun('writer', true);
  await s.task('after_service');
});
