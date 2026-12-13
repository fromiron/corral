import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { link, open, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, ToolOutcome } from '@corral/contracts';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isolatedChecksAvailable } from '../src/files/check-isolation.ts';
import * as git from '../src/files/git.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import { startCorralServer } from '../src/index.ts';
import { crew } from './fixtures/branch-crew.ts';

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

type MutationIo = ConstructorParameters<typeof WorkspaceService>[0]['io'];

async function setup(shares: boolean, io?: MutationIo) {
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
    "INSERT INTO work_sessions(id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default',NULL,'t','',0,1,'x','x','[]')",
  ).run();
  const clock = new FakeClock();
  const make = () =>
    new WorkspaceService({
      db,
      clock,
      worktreeRoot: join(root, 'copies'),
      forbidden: [],
      io,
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
      (id,corral_id,definition_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
      VALUES(?,'c','h',?,'running',0,'{}','x','default','s1')`)
      .run(id, JSON.stringify(permissionMode ? { permissionMode } : {}));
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
          const gate = gates.get(input.nodeId)!;
          gate.started.open();
          await gate.finish.wait();
          return null;
        },
      }),
    });
    const transport = new InProcessTransport(coordinator);
    const ids: string[] = [];
    const start = async (node: string, write = false) => {
      const gate = { started: new Gate(), finish: new Gate() };
      gates.set(node, gate);
      const definition = linearCorral([node]);
      definition.roles[0]!.allowedWorkTools.push(write ? 'write_file' : 'read_file');
      const { runId, receipt } = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'start_' + node,
        sessionId: 's1',
        definition,
        mode: 'mock',
      });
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

async function split(width: number, io?: MutationIo) {
  const s = await setup(true, io);
  s.run('crew');
  s.service.acquireRun('crew', 's1', true);
  await s.service.prepareRun('crew');
  const labels = Array.from({ length: width }, (_, i) => 'Writer ' + i);
  await s.service.createBranchWorktrees('crew', 'split1', labels);
  const call = (
    armIndex: number,
    executionId: string,
    name: 'write_file' | 'read_file',
    path: string,
    text?: string,
  ) =>
    s.service.execute(
      {
        runId: 'crew',
        executionId,
        toolCallId: executionId + name,
        name,
        workspaceRef: {
          kind: 'run_arm_paddock',
          runId: 'crew',
          splitActivationId: 'split1',
          armIndex,
        },
        args: { path, ...(text === undefined ? {} : { text }) },
      },
      live(),
    );
  return { s, call, seal: () => s.service.sealBranchWorktrees('crew', 'split1', null, 0) };
}

it('keeps consecutive steps in one arm and fences native commands', async () => {
  const { s, call, seal } = await split(2);
  await call(0, 'a1', 'write_file', 'proposal', 'draft');
  expect(await call(0, 'a2', 'read_file', 'proposal')).toMatchObject({ text: 'draft' });
  await expect(call(1, 'b', 'read_file', 'proposal')).rejects.toThrow();
  s.service.isolatedChecksAvailable = () => false;
  await expect(
    s.service.planCommand(
      {
        runId: 'crew',
        executionId: 'a2',
        effectId: 'cmd',
        attemptNo: 1,
        workspaceRef: {
          kind: 'run_arm_paddock',
          runId: 'crew',
          splitActivationId: 'split1',
          armIndex: 0,
        },
        request: { command: 'pwd' },
      },
      live(),
    ),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  const gate = await seal();
  expect(gate.mergeStatus).toBe('clean');
  await s.service.finishBranchJoin('crew', gate, 'continue_without_apply', 'skip', () => {});
  expect(
    execFileSync('git', ['show', gate.arms[0]!.ref + ':proposal'], {
      cwd: s.path,
      encoding: 'utf8',
    }),
  ).toBe('draft');
  expect(existsSync(join(s.path, 'proposal'))).toBe(false);
});

it.each([2, 3])('reports the exact conflict in a %i-arm fold', async (width) => {
  const { s, call, seal } = await split(width);
  for (let i = 0; i < width; i++) {
    const path = width === 3 && i === 1 ? 'other' : 'a.txt';
    if (path === 'a.txt') await call(i, 'writer' + i, 'read_file', path);
    await call(i, 'writer' + i, 'write_file', path, 'arm ' + i + '\n');
  }
  const gate = await seal();
  expect(gate).toMatchObject({
    mergeStatus: 'conflict',
    conflictFiles: ['a.txt'],
    mergedTreeHash: null,
  });
  await expect(
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'apply', () => {}),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it('preserves a human edit and the retained arm after a clean preflight', async () => {
  const { s, call, seal } = await split(2);
  await call(0, 'writer', 'read_file', 'a.txt');
  await call(0, 'writer', 'write_file', 'a.txt', 'proposed\n');
  const gate = await seal();
  expect(gate.mergeStatus).toBe('clean');
  writeFileSync(join(s.path, 'a.txt'), 'human\n');
  await expect(
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'apply', () => {}),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(readFileSync(join(s.path, 'a.txt'), 'utf8')).toBe('human\n');
  expect(
    execFileSync('git', ['show', gate.arms[0]!.ref + ':a.txt'], { cwd: s.path, encoding: 'utf8' }),
  ).toBe('proposed\n');
});

it('retains unconfirmed arm ownership and its worktree across host restart', async () => {
  const { s } = await split(2);
  s.service.releaseRun('crew', false);
  await s.restart();
  const rows = s.db
    .prepare('SELECT path,state FROM run_branch_worktrees WHERE run_id=?')
    .all('crew') as { path: string; state: string }[];
  expect(rows).toHaveLength(2);
  for (const arm of rows) {
    expect(arm.state).toBe('uncertain');
    expect(existsSync(arm.path)).toBe(true);
  }
});

async function crewRun(
  s: Awaited<ReturnType<typeof setup>>,
  agents: AgentAdapter,
  definition = crew(),
  decisions?: import('@corral/core').DecisionPolicy,
) {
  const c = new Coordinator({
    clock: s.clock,
    timers: s.clock,
    ids: new SequentialIdFactory(),
    agents,
    decisions,
    store: new SqliteRunStore(s.db),
    files: s.service,
  });
  const transport = new InProcessTransport(c);
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'start_crew',
    sessionId: 's1',
    definition,
    mode: 'mock',
  });
  if (!runId) throw new Error(JSON.stringify(receipt));
  return { runId, transport, coordinator: c };
}

it('keeps the copy reserved after the step that launched a service has finished', async () => {
  const gate = new Gate();
  const s = await setup(false);
  let serviceId: string | undefined;
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input) => {
      if (input.nodeId === 'a1') await gate.wait();
      if (input.nodeId === 'start') {
        const command = {
          runId: input.runId,
          executionId: input.executionId,
          attemptNo: input.attemptNo,
          effectId: 'service',
          request: { command: 'node server.cjs', mode: 'service' as const, timeoutMs: 30000 },
        };
        const plan = await s.service.planCommand(command, live());
        const report = await s.service.runCommand(command, plan, plan.fingerprint, live());
        expect(report.state).toBe('running');
        serviceId = report.operationId;
      }
      return null;
    },
  });
  const run = await crewRun(s, agents);
  await waitForProjection(run.transport, run.runId, (p) =>
    Object.values(p.executions).some((e) => e.nodeId === 'a1' && e.status === 'active'),
  );
  if (!serviceId) throw new Error('the step did not start its service');
  expect(s.service.commandReport('s1', serviceId).state).toBe('running');
  await expect(
    s.service.startTask('s1', {
      operationId: 'beside_service',
      target: s.target,
      script: 'serve',
    }),
  ).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE', owner: { kind: 'run', id: run.runId } });
  gate.open();
  const final = await waitForProjection(
    run.transport,
    run.runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(final.statusReason).toBe('join_apply_unconfirmed');
  expect(final.nodeExecutions.after ?? []).toEqual([]);
  await s.service.stopCommand('s1', serviceId);
  expect(
    await s.service.startTask('s1', {
      operationId: 'after_service',
      target: s.target,
      script: 'serve',
    }),
  ).toMatchObject({ state: 'running' });
});

it.each(['clean', 'conflict'] as const)(
  'a %s isolated Join advances only on the applied session tree and keeps the original checkpoint',
  async (mergeStatus) => {
    const s = await setup(true);
    let downstream: ToolOutcome | undefined;
    const before = await git.gitText(s.path, ['rev-parse', 'HEAD']);
    const adapter = new ScriptedAgentAdapter({
      turns: 1,
      script: async (input, host) => {
        if (input.nodeId === 'a1' || (mergeStatus === 'conflict' && input.nodeId === 'b')) {
          const wrote = await host.invokeTool({
            name: 'write_file',
            args: { path: 'arm-draft', text: input.nodeId },
          });
          if (!wrote.ok) throw new Error(wrote.error.message);
        }
        if (input.nodeId === 'after')
          downstream = await host.invokeTool({ name: 'read_file', args: { path: 'arm-draft' } });
        return null;
      },
    });
    const { runId, transport } = await crewRun(s, adapter);
    const final = await waitForProjection(
      transport,
      runId,
      (p) => p.status === 'awaiting_user' || p.status === 'succeeded' || p.status === 'failed',
    );
    expect(final.status).toBe(mergeStatus === 'clean' ? 'succeeded' : 'failed');
    const events = new SqliteRunStore(s.db).readEvents(runId, 0);
    const defaults = events.filter((e) => String(e.type) === 'workflow.default_selected');
    expect(defaults).toHaveLength(1);
    expect(defaults[0]).toMatchObject({
      payload: {
        site: 'isolated_join',
        mergeStatus,
        action: mergeStatus === 'clean' ? 'apply_and_continue' : 'stop_branch',
      },
    });
    expect(events.filter((e) => e.type === 'approval.requested')).toHaveLength(0);
    expect(existsSync(join(s.path, 'arm-draft'))).toBe(mergeStatus === 'clean');
    expect(await git.gitText(s.path, ['rev-parse', 'HEAD'])).toBe(before);
    const joined = events.find((e) => e.type === 'workflow.joined');
    const payload = defaults[0]?.payload;
    const split =
      (payload && 'splitActivationId' in payload ? payload.splitActivationId : null) ??
      joined?.payload.splitActivationId;
    if (mergeStatus === 'clean')
      expect(downstream).toMatchObject({ ok: true, result: { text: 'a1' } });
    else expect(downstream).toBeUndefined();
    if (!split) throw new Error('Missing sealed branches');
    const recovered = await s.service.materializeBranches(runId, split, [0, 1]);
    expect(recovered.branches).toHaveLength(2);
    const [left, right] = recovered.branches;
    if (!left || !right) throw new Error('Missing comparison branch');
    expect(await git.gitText(s.path, ['show', left.branch + ':arm-draft'])).toBe('a1');
    if (mergeStatus === 'conflict')
      expect(await git.gitText(s.path, ['show', right.branch + ':arm-draft'])).toBe('b');
    if (mergeStatus === 'clean') {
      const id = payload && 'beforeCheckpointId' in payload ? payload.beforeCheckpointId : null;
      const cp = s.service.checkpoints('s1').find((c) => c.checkpointId === id);
      if (!cp?.manifestHash) throw new Error('missing pre-application checkpoint');
      const restored = await s.service.restoreCheckpoint('s1', {
        operationId: 'restore_join_before',
        checkpointId: cp.checkpointId,
        manifestHash: cp.manifestHash,
        expectedTree: await s.service.currentTree('s1'),
      });
      expect(restored.state).toBe('applied');
    }
    expect(existsSync(join(s.path, 'arm-draft'))).toBe(false);
  },
);

it('redelivers the same sealed operation without overwriting an edit or taking a second checkpoint', async () => {
  const { s, seal, call } = await split(2);
  await call(0, 'left', 'write_file', 'proposal', 'arm zero');
  await expect(call(1, 'right', 'read_file', 'proposal')).rejects.toThrow();
  const gate = await seal();
  const apply = () =>
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'apply_once', () => {});
  const first = await apply();
  expect(first).toMatchObject({ state: 'applied', beforeCheckpointId: expect.any(String) });
  expect(readFileSync(join(s.path, 'proposal'), 'utf8')).toBe('arm zero');
  writeFileSync(join(s.path, 'proposal'), 'person after application');
  expect(await seal()).toEqual(gate);
  expect(await apply()).toEqual(first);
  expect(
    s.service.checkpointRestores('s1').filter((r) => r.operationId === 'apply_once'),
  ).toHaveLength(1);
  expect(readFileSync(join(s.path, 'proposal'), 'utf8')).toBe('person after application');
  await expect(
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'different', () => {}),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it('stops downstream work on a partial application and retains the concurrent edit, checkpoint and sealed ref', async () => {
  let target = '';
  const s = await setup(true, {
    rename: async (from, to) => {
      if (from === target) writeFileSync(target, 'person during apply');
      return rename(from, to);
    },
  });
  target = join(s.path, 'a.txt');
  const downstream: string[] = [];
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input, host) => {
      if (input.nodeId === 'a1') {
        await host.invokeTool({ name: 'read_file', args: { path: 'a.txt' } });
        await host.invokeTool({ name: 'write_file', args: { path: 'a.txt', text: 'crew edit' } });
      }
      if (input.nodeId === 'after') downstream.push(input.executionId);
      return null;
    },
  });
  const { runId, transport } = await crewRun(s, agents);
  const final = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'failed' || p.status === 'succeeded',
  );
  expect(final.statusReason).toBe('join_apply_unconfirmed');
  expect(downstream).toEqual([]);
  const decision = Object.values(final.workflowDefaults ?? {}).find(
    (d) => d.site === 'isolated_join',
  );
  if (!decision || decision.site !== 'isolated_join' || !decision.splitActivationId)
    throw new Error('Missing Join decision');
  expect(decision).toMatchObject({
    mergeStatus: 'clean',
    applyState: 'partial',
    beforeCheckpointId: expect.any(String),
  });
  expect(s.service.branchApplyReceipt(runId, decision.operationId)).toMatchObject({
    state: 'partial',
    beforeCheckpointId: decision.beforeCheckpointId,
  });
  expect(readFileSync(target, 'utf8')).toBe('person during apply');
  const recovered = await s.service.materializeBranches(runId, decision.splitActivationId, [0]);
  expect(await git.gitText(s.path, ['show', recovered.branches[0]!.branch + ':a.txt'])).toBe(
    'crew edit',
  );
});

it('retains the isolated arm when a nested any loser cannot confirm exit', async () => {
  const s = await setup(true);
  const slowStarted = new Gate();
  const cancelled = new Gate();
  const scripted = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input) => {
      if (input.nodeId === 'fast') await slowStarted.wait();
      return null;
    },
  });
  const agents: AgentAdapter = {
    start: async (input, host) => {
      if (input.nodeId !== 'slow') return scripted.start(input, host);
      slowStarted.open();
      return {
        cancel: async () => {
          cancelled.open();
        },
        waitForSettlement: async () => {
          await cancelled.wait();
          return {
            outcome: 'failed',
            terminationMode: 'unconfirmed',
            error: 'termination unconfirmed',
          };
        },
      };
    },
  };
  const { runId, transport } = await crewRun(s, agents, crew(true));
  const end = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'failed' || p.status === 'succeeded',
  );
  expect(end.status).toBe('failed');
  const refs = end.nodeExecutions.slow!.map((id) => end.executions[id]!.workspaceRef);
  expect(refs).toMatchObject([{ kind: 'run_arm_paddock', armIndex: 0 }]);
  await s.restart();
  const arm = s.db
    .prepare('SELECT path,state FROM run_branch_worktrees WHERE run_id=? AND arm_index=0')
    .get(runId) as { path: string; state: string };
  expect(arm.state).toBe('uncertain');
  expect(existsSync(arm.path)).toBe(true);
  expect(Object.values(end.approvals).some((a) => a.joinWorktrees)).toBe(false);
  expect(s.service.confirmWorkerRecovery([], runId)).toBe(0);
  expect(s.service.confirmWorkerRecovery([], runId, true)).toBe(1);
  await vi.waitFor(() => expect(existsSync(arm.path)).toBe(false));
  expect(
    execFileSync('git', ['for-each-ref', '--format=%(refname)', `refs/corral/run/${runId}/arm`], {
      cwd: s.path,
      encoding: 'utf8',
    }),
  ).toContain('/arm/split_1/0');
});

it('runs the trusted setup once in each newly created arm using a common dirty split', async () => {
  const s = await setup(true);
  await s.service.configure('default', {
    setupRevision: 0,
    setupCommand: "printf 'ready\\n' >> setup.txt",
  });
  writeFileSync(join(s.path, '.gitignore'), 'ignored\n');
  writeFileSync(join(s.path, 'untracked'), 'seed');
  writeFileSync(join(s.path, 'ignored'), 'private');
  writeFileSync(join(s.path, 'a.txt'), 'dirty tracked');
  s.run('crew');
  s.service.acquireRun('crew', 's1', true);
  await s.service.createBranchWorktrees('crew', 'split1', ['A', 'B']);
  const arms = s.db
    .prepare('SELECT path,split_commit FROM run_branch_worktrees ORDER BY arm_index')
    .all() as { path: string; split_commit: string }[];
  expect(new Set(arms.map((a) => a.split_commit)).size).toBe(1);
  for (const arm of arms) {
    expect(readFileSync(join(arm.path, 'setup.txt'), 'utf8')).toBe('ready\n');
    expect(readFileSync(join(arm.path, 'untracked'), 'utf8')).toBe('seed');
    expect(readFileSync(join(arm.path, 'a.txt'), 'utf8')).toBe('dirty tracked');
    expect(existsSync(join(arm.path, 'ignored'))).toBe(false);
  }
  expect(existsSync(join(s.path, 'setup.txt'))).toBe(false);
});

it('records the checkpoint result and preserves an edit during apply', async () => {
  const { s, call, seal } = await split(2);
  await call(0, 'author', 'read_file', 'a.txt');
  await call(0, 'author', 'write_file', 'a.txt', 'crew\n');
  const gate = await seal();
  await expect(
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'race', () => {
      if (s.db.prepare('SELECT 1 FROM checkpoint_restores WHERE id=?').get('race'))
        writeFileSync(join(s.path, 'a.txt'), 'human during apply\n');
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const restore = s.service.checkpointRestores('s1').find((r) => r.operationId === 'race');
  if (!restore) throw new Error('missing apply receipt');
  expect(restore.state).toBe('partial');
  expect(
    s.service
      .checkpoints('s1')
      .some((c) => c.checkpointId === restore.beforeCheckpointId && c.state === 'ready'),
  ).toBe(true);
  expect(readFileSync(join(s.path, 'a.txt'), 'utf8')).toBe('human during apply\n');
  expect(
    execFileSync('git', ['show', gate.arms[0]!.ref + ':a.txt'], { cwd: s.path, encoding: 'utf8' }),
  ).toBe('crew\n');
});

it('an isolated any Join records arm one as the winner and retains both final refs', async () => {
  const s = await setup(true);
  const definition = crew();
  const gather = definition.nodes.find((n) => n.type === 'join');
  if (!gather || gather.type !== 'join') throw new Error('Join missing');
  gather.policy = 'any';
  const started = new Gate();
  const stop = new Gate();
  const scripted = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input) => {
      if (input.nodeId === 'b') await started.wait();
      return null;
    },
  });
  const agents: AgentAdapter = {
    start: async (input, host) => {
      if (input.nodeId !== 'a1') return scripted.start(input, host);
      const draft = await host.invokeTool({
        name: 'write_file',
        args: { path: 'losing-draft', text: 'recoverable draft' },
      });
      if (!draft.ok) throw new Error(draft.error.message);
      started.open();
      return {
        cancel: async () => stop.open(),
        waitForSettlement: async () => {
          await stop.wait();
          return { outcome: 'cancelled' };
        },
      };
    },
  };
  const { runId, transport } = await crewRun(s, agents, definition);
  const view = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(view.status).toBe('succeeded');
  const selection = Object.values(view.workflowDefaults ?? {}).find(
    (d) => d.site === 'isolated_join',
  );
  if (selection?.site !== 'isolated_join') throw new Error('missing Join');
  expect(selection).toMatchObject({ winningArmIndex: 1, action: 'apply_and_continue' });
  expect(selection.recoverableArms.map((a) => a.armIndex)).toEqual([0, 1]);
  expect(existsSync(join(s.path, 'losing-draft'))).toBe(false);
  const recovered = await s.service.materializeBranches(runId, selection.splitActivationId, [0]);
  expect(await git.gitText(s.path, ['show', recovered.branches[0]!.branch + ':losing-draft'])).toBe(
    'recoverable draft',
  );
  const splitId = selection.splitActivationId;
  const joined = new SqliteRunStore(s.db)
    .readEvents(runId, 0)
    .find((e) => e.type === 'workflow.joined');
  expect(joined?.payload).toMatchObject({
    splitActivationId: splitId,
    winningArmIndex: 1,
    cancelledNodeIds: ['a1'],
  });
  expect(
    execFileSync(
      'git',
      ['for-each-ref', '--format=%(refname)', `refs/corral/run/${runId}/arm/${splitId}`],
      { cwd: s.path, encoding: 'utf8' },
    )
      .trim()
      .split('\n'),
  ).toHaveLength(2);
});

it('does not retry an isolated step after a write and keeps the edit in the failed arm', async () => {
  const s = await setup(true);
  const d = crew();
  const a1 = d.nodes.find((n) => n.id === 'a1');
  if (a1?.type !== 'agent' || a1.invocation === 'observer') throw new Error('writer missing');
  a1.retry = { maxAttempts: 1 };
  const content = 'saved before interruption';
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input, host) => {
      if (input.nodeId !== 'a1' || input.attemptNo !== 1) return null;
      const write = await host.invokeTool({
        name: 'write_file',
        args: { path: 'carry', text: content },
      });
      if (!write.ok) throw new Error(write.error.message);
      return { outcome: 'failed', error: 'failed after saving' };
    },
  });
  const { runId, transport } = await crewRun(s, agents, d);
  const view = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(view.status).toBe('failed');
  expect(view.nodeExecutions.a1).toHaveLength(1);
  const [writer] = view.nodeExecutions.a1 ?? [];
  const execution = writer ? view.executions[writer] : undefined;
  expect(execution?.error).toBe('failed after saving');
  const arm = execution?.workspaceRef;
  if (arm?.kind !== 'run_arm_paddock') throw new Error('writer arm missing');
  expect(existsSync(join(s.path, 'carry'))).toBe(false);
  await vi.waitFor(
    async () => {
      const record = s.db
        .prepare(
          'SELECT path,commit_hash FROM run_branch_worktrees WHERE run_id=? AND split_id=? AND arm_index=?',
        )
        .get(runId, arm.splitActivationId, arm.armIndex) as
        | { path: string; commit_hash: string | null }
        | undefined;
      if (!record) throw new Error('failed arm was not preserved');
      expect(
        record.commit_hash
          ? await git.gitText(s.path, ['show', `${record.commit_hash}:carry`])
          : readFileSync(join(record.path, 'carry'), 'utf8'),
      ).toBe(content);
    },
    { timeout: 5_000 },
  );
});

it('reuses the arm across an effect-free retry, delegated executions and two Loop rounds', async () => {
  const s = await setup(true);
  const d = crew();
  for (const node of d.nodes) if (node.id === 'a1' || node.id === 'a2') node.parentId = 'loop';
  const a1 = d.nodes.find((n) => n.id === 'a1');
  if (a1?.type !== 'agent' || a1.invocation === 'observer') throw new Error('writer missing');
  a1.retry = { maxAttempts: 1 };
  d.roles
    .find((r) => r.id === a1.roleId)!
    .allowedCollaborationTools.push('spawn_subagents', 'await_tasks', 'read_artifact');
  d.nodes.push(
    { type: 'loop', id: 'loop', label: 'Write', maxIterations: 2 },
    {
      type: 'decision',
      mode: 'approval',
      id: 'roundEnd',
      label: 'Round end',
      parentId: 'loop',
      rule: 'human_approval',
      inputBindings: [{ kind: 'task_output', name: 'draft', sourceNodeId: 'a2' }],
    },
    {
      id: 'helper',
      label: 'Helper',
      type: 'agent',
      invocation: 'callable',
      roleId: 'b_role',
      outputName: 'draft',
      inputBindings: [{ kind: 'run_input', name: 'brief' }],
    },
  );
  d.capabilityLinks.push({
    id: 'delegate',
    kind: 'delegate',
    sourceNodeId: 'a1',
    targetNodeId: 'helper',
  });
  for (const e of d.controlEdges) {
    if (e.target === 'a1') {
      e.target = 'loop';
      e.targetPort = 'enter';
    }
    if (e.source === 'a2') e.target = 'roundEnd';
  }
  d.controlEdges.push(
    { id: 'body', source: 'loop', sourcePort: 'body', target: 'a1', targetPort: 'in' },
    {
      id: 'repeat',
      source: 'roundEnd',
      sourcePort: 'approve',
      target: 'loop',
      targetPort: 'repeat',
    },
    { id: 'exit', source: 'roundEnd', sourcePort: 'reject', target: 'loop', targetPort: 'exit' },
    { id: 'next', source: 'loop', sourcePort: 'next', target: 'gather', targetPort: 'in' },
  );
  const seen: { node: string; text: unknown }[] = [];
  const content = 'written on retry';
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    script: async (input, host) => {
      if (input.nodeId === 'a1' && input.round === 1) {
        if (input.attemptNo === 1) return { outcome: 'failed', error: 'retry requested' };
        const write = await host.invokeTool({
          name: 'write_file',
          args: { path: 'carry', text: content },
        });
        if (!write.ok) throw new Error(write.error.message);
      }
      if (input.nodeId === 'helper' || input.nodeId === 'a1' || input.nodeId === 'a2') {
        const read = await host.invokeTool({ name: 'read_file', args: { path: 'carry' } });
        seen.push({ node: input.nodeId, text: read.ok ? read.result.text : null });
      }
      return null;
    },
  });
  const { runId, transport } = await crewRun(s, agents, d, {
    decide: async ({ iteration }) => (iteration?.no === 1 ? 'approve' : 'reject'),
  });
  const view = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(view.status).toBe('succeeded');
  expect(view.loopIterations.loop).toHaveLength(2);
  expect(view.nodeExecutions.a1).toHaveLength(3);
  expect(seen.filter((x) => x.node === 'helper')).toHaveLength(2);
  expect(seen.every((x) => x.text === content)).toBe(true);
  const attempts = view.nodeExecutions.a1 ?? [];
  const [first] = attempts;
  const arm = first ? view.executions[first]?.workspaceRef : undefined;
  expect(arm?.kind).toBe('run_arm_paddock');
  for (const id of [...attempts, ...view.nodeExecutions.a2!, ...view.nodeExecutions.helper!])
    expect(view.executions[id]?.workspaceRef).toEqual(arm);
  expect(Object.values(view.workflowDefaults ?? {})).toMatchObject([
    { site: 'isolated_join', applyState: 'applied' },
  ]);
});

it('continues the independent branch while a clean isolated Join applies', async () => {
  const s = await setup(true);
  const d = crew();
  const first = d.nodes.find((n) => n.id === 'start');
  if (first?.type !== 'agent') throw new Error('entry missing');
  d.nodes.push(
    { ...first, id: 'outer', label: 'Outer' },
    { ...first, id: 'neighbor', label: 'Neighbor' },
    { type: 'join', id: 'end', label: 'End', policy: 'all' },
  );
  d.entryNodeId = 'outer';
  d.controlEdges.find((e) => e.source === 'gather')!.target = 'end';
  for (const [source, target] of [
    ['outer', 'start'],
    ['outer', 'neighbor'],
    ['neighbor', 'end'],
    ['end', 'after'],
  ] as const)
    d.controlEdges.push({
      id: source + target,
      source,
      target,
      sourcePort: 'out',
      targetPort: 'in',
    });
  const release = new Gate();
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    beforeReply: async (_turn, input) => {
      if (input.nodeId === 'neighbor') await release.wait();
    },
  });
  const { runId, transport } = await crewRun(s, agents, d);
  const outcome = await waitForProjection(
    transport,
    runId,
    (p) =>
      Object.values(p.workflowDefaults ?? {}).some((d) => d.site === 'isolated_join') ||
      p.status === 'failed',
  );
  release.open();
  const final = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'failed' || p.status === 'succeeded',
  );
  expect(Object.values(outcome.workflowDefaults ?? {})).toMatchObject([
    { site: 'isolated_join', reasonCode: 'join_apply_unconfirmed' },
  ]);
  expect(final.status).toBe('failed');
  expect(final.nodeExecutions.after ?? []).toEqual([]);
});

it.each(['delete', 'replace'])(
  'preserves a save at displacement during Join %s',
  async (change) => {
    let target = '';
    const { s, seal } = await split(2, {
      rename: async (from, to) => {
        if (from === target) writeFileSync(target, 'editor save');
        return rename(from, to);
      },
    });
    target = join(s.path, 'a.txt');
    const { path } = s.db
      .prepare('SELECT path FROM run_branch_worktrees WHERE arm_index=0')
      .get() as { path: string };
    if (change === 'delete') rmSync(join(path, 'a.txt'));
    else writeFileSync(join(path, 'a.txt'), 'replacement');
    const gate = await seal();
    await expect(
      s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'race', () => {}),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(readFileSync(target, 'utf8')).toBe('editor save');
    expect(s.service.checkpointRestores('s1')[0]).toMatchObject({
      operationId: 'race',
      state: 'partial',
    });
  },
);

it.each([2, 3])(
  'restores a save through the first displaced handle during verification pass %i of the second file',
  async (pass) => {
    const { s, seal } = await split(2);
    const arm = s.db
      .prepare('SELECT path FROM run_branch_worktrees WHERE arm_index=0')
      .pluck()
      .get() as string;
    writeFileSync(join(arm, 'a.txt'), 'from arm');
    rmSync(join(arm, 'server.cjs'));
    const gate = await seal();
    const editor = await open(join(s.path, 'a.txt'), 'r+');
    const gitText = git.gitText;
    let checks = 0;
    const read = vi.spyOn(git, 'gitText').mockImplementation(async (root, args, env) => {
      if (
        args[0] === 'hash-object' &&
        args.at(-1)?.endsWith('/before/server.cjs') &&
        ++checks === pass
      )
        await editor.write('editor save', 0, 'utf8');
      return gitText(root, args, env);
    });
    try {
      await expect(
        s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'late-save', () => {}),
      ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect(checks).toBeGreaterThanOrEqual(pass);
      expect(readFileSync(join(s.path, 'a.txt'), 'utf8')).toBe('editor save');
      expect(s.service.checkpointRestores('s1')[0]?.state).toBe('partial');
    } finally {
      read.mockRestore();
      await editor.close();
    }
  },
);

it('preserves a file created at the install path and records a partial Join', async () => {
  let target = '';
  const { s, call, seal } = await split(2, {
    link: async (from, to) => {
      if (to === target) writeFileSync(target, 'saved during install', { flag: 'wx' });
      return link(from, to);
    },
  });
  target = join(s.path, 'new.txt');
  await call(0, 'author', 'write_file', 'new.txt', 'from arm');
  const gate = await seal();
  await expect(
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'install', () => {}),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(readFileSync(target, 'utf8')).toBe('saved during install');
  expect(s.service.checkpointRestores('s1')[0]?.state).toBe('partial');
});

it.skipIf(!isolatedChecksAvailable())(
  'runs foreground commands and ACP terminals in the isolated arm',
  async () => {
    const { s } = await split(2);
    const arms = s.db.prepare('SELECT path FROM run_branch_worktrees ORDER BY arm_index').all() as {
      path: string;
    }[];
    mkdirSync(join(arms[0]!.path, 'sub'));
    const store = join(s.root, 'store-file');
    writeFileSync(store, 'from setup');
    await link(store, join(arms[0]!.path, 'sub/result'));
    const workspaceRef = {
      kind: 'run_arm_paddock',
      runId: 'crew',
      splitActivationId: 'split1',
      armIndex: 0,
    } as const;
    const input = {
      runId: 'crew',
      executionId: 'a',
      effectId: 'command',
      attemptNo: 1,
      workspaceRef,
      request: {
        command: `test "$PWD" = /workspace/sub && test ! -e "${s.path}" && test "$(stat -c %h result)" = 1 && printf confined > result`,
        cwd: 'sub',
      },
    };
    const plan = await s.service.planCommand(input, live());
    expect(plan.workspaceRef).toEqual(workspaceRef);
    expect(await s.service.runCommand(input, plan, plan.fingerprint, live())).toMatchObject({
      state: 'completed',
      exitCode: 0,
      cleanupConfirmed: true,
    });
    expect(readFileSync(join(arms[0]!.path, 'sub/result'), 'utf8')).toBe('confined');
    expect(readFileSync(store, 'utf8')).toBe('from setup');
    for (const path of [s.path, arms[1]!.path])
      expect(existsSync(join(path, 'sub/result'))).toBe(false);
    const terminal = await s.service.startExternalTerminal(
      {
        ...input,
        effectId: 'terminal',
        request: {
          command: '/usr/bin/printenv',
          args: ['CORRAL_ACP_FIXTURE'],
          cwd: 'sub',
          env: { CORRAL_ACP_FIXTURE: 'terminal-armed-fixture' },
        },
      },
      live(),
      () => {},
    );
    await expect(terminal.waitForExit()).resolves.toEqual({ exitCode: 0, signal: null });
    expect(terminal.output()).toMatchObject({ output: '[redacted]\n' });
  },
);

it('pauses at the end of in-flight arm setup and dispatches the arms after Resume', async () => {
  const s = await setup(true);
  const ready = join(s.root, 'setup-started');
  const release = join(s.root, 'setup-release');
  await s.service.configure('default', {
    setupRevision: 0,
    setupCommand: `touch '${ready}'; while [ ! -f '${release}' ]; do sleep 0.05; done; echo ok > ready.txt`,
  });
  const { runId, transport, coordinator } = await crewRun(
    s,
    new ScriptedAgentAdapter({ turns: 1 }),
  );
  await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 10000 });
  const control = (type: 'pause' | 'resume') =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: type,
      runId,
      type,
      payload: { scope: 'run' },
    });
  try {
    control('pause');
    expect(coordinator.getSnapshot(runId).projection.status).toBe('pausing');
  } finally {
    writeFileSync(release, '');
  }
  const paused = await waitForProjection(transport, runId, (p) =>
    ['failed', 'paused'].includes(p.status),
  );
  expect(paused.status).toBe('paused');
  expect(Object.values(paused.executions).map((e) => e.nodeId)).not.toContain('a1');
  const rows = s.db.prepare('SELECT state,path FROM run_branch_worktrees').all() as {
    state: string;
    path: string;
  }[];
  expect(rows.map((r) => r.state)).toEqual(['active', 'active']);
  for (const arm of rows) expect(readFileSync(join(arm.path, 'ready.txt'), 'utf8')).toBe('ok\n');
  control('resume');
  const final = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(final.status).toBe('succeeded');
  const selection = Object.values(final.workflowDefaults ?? {}).find(
    (d) => d.site === 'isolated_join',
  );
  expect(selection?.recoverableArms).toHaveLength(2);
});

it.each([
  { held: false, joined: true },
  { held: true, joined: true },
  { held: false, joined: false },
  { held: true, joined: false },
])(
  'recovers sealed arms at startup with owner held=$held and Join recorded=$joined',
  async ({ held, joined }) => {
    const s = await setup(true);
    const workspace = join(s.root, 'restart');
    mkdirSync(join(workspace, '.corral'), { recursive: true });
    const file = join(workspace, '.corral/corral.db');
    const prepare = s.db.prepare.bind(s.db);
    const snapshot = vi.spyOn(s.db, 'prepare').mockImplementation((sql) => {
      if (!joined && sql.startsWith('INSERT INTO run_branch_joins'))
        writeFileSync(file, s.db.serialize());
      return prepare(sql);
    });
    const sealed = new Gate(),
      release = new Gate();
    const original = s.service.finishBranchJoin.bind(s.service);
    vi.spyOn(s.service, 'finishBranchJoin').mockImplementation(async (...args) => {
      sealed.open();
      await release.wait();
      return original(...args);
    });
    const { runId, transport } = await crewRun(s, new ScriptedAgentAdapter({ turns: 1 }));
    await sealed.wait();
    snapshot.mockRestore();
    if (joined) await s.db.backup(file);
    const interrupted = openDatabase(file);
    expect(interrupted.prepare('SELECT count(*) FROM run_branch_joins').pluck().get()).toBe(
      Number(joined),
    );
    const [arm, sibling] = interrupted
      .prepare("SELECT path FROM run_branch_worktrees WHERE state='sealed' ORDER BY arm_index")
      .all() as [{ path: string }, { path: string }];
    if (held)
      interrupted
        .prepare(
          "INSERT INTO workspace_access(owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state) VALUES('user','setup','s1',?,1,1,'active')",
        )
        .run(arm.path);
    interrupted.close();
    const server = await startCorralServer({
      workspace,
      worktreeRoot: join(s.root, 'copies'),
      port: 0,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const db = openDatabase(file);
    try {
      expect(
        db
          .prepare("SELECT state FROM workspace_access WHERE owner_kind='run' AND owner_id=?")
          .get(runId),
      ).toEqual({ state: held ? 'uncertain' : 'released' });
      expect(existsSync(arm.path)).toBe(held);
      expect(existsSync(sibling.path)).toBe(false);
      expect(
        db.prepare('SELECT state FROM run_branch_worktrees WHERE path=?').get(arm.path),
      ).toEqual({ state: held ? 'uncertain' : 'removed' });
    } finally {
      db.close();
      await server.close();
      await transport.sendCommand({
        schemaVersion: '0.1',
        type: 'cancel',
        commandId: 'stop_original',
        runId,
        payload: { scope: { kind: 'run' }, reason: 'end fixture' },
      });
      release.open();
      await waitForProjection(
        transport,
        runId,
        (p) => p.status === 'cancelled' || p.status === 'failed',
      );
    }
  },
);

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

it('does not promote a restored checkpoint to a confirmed Join after a crash between the two receipts', async () => {
  const { s, call, seal } = await split(2);
  await call(0, 'left', 'write_file', 'proposal', 'from arm');
  const gate = await seal();
  const apply = () =>
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'restore_only', () => {});
  const first = await apply();
  expect(first?.state).toBe('applied');
  s.db
    .prepare("UPDATE run_branch_joins SET outcome='applying' WHERE operation_id='restore_only'")
    .run();
  writeFileSync(join(s.path, 'proposal'), 'later human edit');
  await s.restart();
  expect(s.service.branchApplyReceipt('crew', 'restore_only')).toMatchObject({
    state: 'uncertain',
    beforeCheckpointId: first!.beforeCheckpointId,
  });
  await expect(apply()).rejects.toMatchObject({ result: { state: 'uncertain' } });
  expect(readFileSync(join(s.path, 'proposal'), 'utf8')).toBe('later human edit');
  expect(await s.service.verifiedBranchArms('crew', 'split1')).toHaveLength(2);
  const moved = gate.arms[0]!;
  await git.git(s.path, ['update-ref', moved.ref, 'HEAD']);
  expect((await s.service.verifiedBranchArms('crew', 'split1')).map((a) => a.armIndex)).toEqual([
    1,
  ]);
});
it('keeps an earlier installed file and restores the displaced original when a later link fails', async () => {
  let failAt = '';
  const { s, call, seal } = await split(2, {
    link: async (from, to) => {
      if (String(to) === failAt && String(from).includes('after'))
        throw Object.assign(Error('installation failed'), { code: 'EIO' });
      return link(from, to);
    },
  });
  const initial = readFileSync(join(s.path, 'server.cjs'), 'utf8');
  for (const path of ['a.txt', 'server.cjs']) {
    await call(0, 'author', 'read_file', path);
    await call(0, 'author', 'write_file', path, 'proposed\n');
  }
  const gate = await seal();
  failAt = join(s.path, 'server.cjs');
  const apply = () =>
    s.service.finishBranchJoin('crew', gate, 'apply_and_continue', 'two_files', () => {});
  await expect(apply()).rejects.toMatchObject({
    result: { state: 'partial', beforeCheckpointId: expect.any(String) },
  });
  expect(readFileSync(join(s.path, 'a.txt'), 'utf8')).toBe('proposed\n');
  expect(readFileSync(failAt, 'utf8')).toBe(initial);
  await s.restart();
  expect(s.service.branchApplyReceipt('crew', 'two_files')?.state).toBe('partial');
  await expect(apply()).rejects.toMatchObject({ result: { state: 'partial' } });
  expect(readFileSync(failAt, 'utf8')).toBe(initial);
});
