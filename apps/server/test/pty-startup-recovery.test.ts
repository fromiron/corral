import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxBootId, linuxProcessIdentity } from '@corral/adapter-pi/processes';
import type { TerminalCreate, TerminalIdentity } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate } from '@corral/testkit';
import { expect, it } from 'vitest';
import { ReviewService } from '../src/files/review.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { PtyRuntime } from '../src/processes/pty.ts';
import {
  cleanupPtyLaunch,
  PtyIdentityError,
  type PtyLaunchEvidence,
  waitForPtySession,
} from '../src/processes/pty-session.ts';

it.skipIf(process.platform !== 'linux')(
  'a real spawned PTY with interrupted identity capture recovers from persisted proof after an app restart',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'corral-pty-startup-'));
    const db = openDatabase(':memory:');
    const operations = new WorkbenchOperations(db, new FakeClock());
    const access = new WorkspaceAccessStore(db);
    const request: TerminalCreate = {
      operationId: 'terminal_startup_recovery',
      target: {
        hostId: 'fixture-host',
        projectId: 'default',
        bindingId: 'binding',
        sessionId: 'session',
        copyGeneration: 1,
      },
      shellId: 'bash',
      cols: 80,
      rows: 24,
    };
    let allowCleanup = false;
    const options = {
      operations,
      target: () => ({ target: request.target, path: directory, writable: true }),
      prepare: async () => directory,
      shells: async () => [{ id: 'bash' as const, label: 'Bash', executable: '/bin/bash' }],
    };
    const original = new PtyRuntime({
      ...options,
      capture: () => {
        throw new PtyIdentityError('identity_unavailable');
      },
      cleanupLaunch: async (evidence) => allowCleanup && cleanupPtyLaunch(evidence),
    });
    let restarted: PtyRuntime | undefined;
    let generation = '';
    try {
      const created = await original.create('session', request);
      generation = created.generation;
      const uncertain = new Gate();
      const subscription = original.subscribe(
        'session',
        created.terminalId,
        { generation, afterSeq: 0 },
        (event) => {
          if (event.type === 'status' && event.terminal.state === 'uncertain') uncertain.open();
        },
      );
      await uncertain.wait();
      subscription.close();
      const stored = operations.get(created.terminalId)?.result as { launch: PtyLaunchEvidence };
      expect(stored.launch.bootId).toBe(linuxBootId());
      expect(stored.launch.pid).toBeGreaterThan(0);
      expect(stored.launch.owner).toBe(generation);
      const live = await waitForPtySession(stored.launch);
      expect(live.sessionId).toBe(live.pid);
      expect(access.ownersAt(directory)).toHaveLength(1);
      operations.recover();
      restarted = new PtyRuntime(options);
      const stopped = await restarted.stop('session', created.terminalId, {
        target: request.target,
        generation,
      });
      expect(stopped.state).toBe('exited');
      expect(access.ownersAt(directory)).toHaveLength(0);
      expect(operations.get(created.terminalId)).toMatchObject({
        state: 'cancelled',
        result: { startupDiagnostic: { phase: 'startup', code: 'identity_unavailable' } },
      });
      const current = linuxProcessIdentity(live.pid);
      expect(
        !current || current.startTicks !== live.startTicks || ['Z', 'X'].includes(current.state),
      ).toBe(true);
    } finally {
      allowCleanup = true;
      if (generation) {
        const identity = { target: request.target, generation };
        await original.stop('session', request.operationId, identity);
        await restarted?.stop('session', request.operationId, identity);
      }
      await original.close();
      await restarted?.close();
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);

it.skipIf(process.platform !== 'linux')(
  'multiple live terminals from a stopped host are independently identified and reconciled after reopening its database',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'corral-two-pty-restart-'));
    const path = join(root, 'workspace.db');
    const original = join(root, 'original');
    execFileSync('git', ['init', '-q', original]);
    writeFileSync(join(original, 'readme'), 'ready\n');
    execFileSync('git', ['-C', original, 'add', '.']);
    execFileSync('git', [
      '-C',
      original,
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=t@example.test',
      'commit',
      '-qm',
      'start',
    ]);
    const seed = openDatabase(path);
    seed
      .prepare(
        "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('terminal_session','default','Terminals','',0,1,'2026-01-01','2026-01-01','[]')",
      )
      .run();
    seed.close();
    const child = fork(new URL('./fixtures/multi-terminal-host.ts', import.meta.url), [root], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = once(child, 'exit');
    let files: WorkspaceService | undefined;
    let db: ReturnType<typeof openDatabase> | undefined;
    try {
      const [data] = (await Promise.race([
        once(child, 'message'),
        exited.then(() => {
          throw new Error('Terminal host ended before reporting its shells');
        }),
      ])) as [{ error?: string; views?: ({ terminalId: string } & TerminalIdentity)[] }];
      if (data.error) {
        await exited;
        throw new Error(data.error);
      }
      const views = data.views!;
      expect(views.map((v) => v.terminalId)).toEqual(['term_one', 'term_two']);
      child.kill('SIGKILL');
      await exited;
      db = openDatabase(path);
      const clock = new FakeClock();
      files = new WorkspaceService({
        db,
        clock,
        hostId: 'host',
        worktreeRoot: join(root, 'copies'),
        forbidden: [],
      });
      const inbox = new ReviewService({ db, files, clock });
      const pending = () => inbox.terminalAttention().map((t) => t.terminalId);
      expect(pending()).toEqual(['term_one', 'term_two']);
      const session = 'terminal_session';
      const initial = (await files.terminals.list(session)).terminals;
      expect(initial.map((t) => [t.terminalId, t.state, t.generation])).toEqual(
        views.map((v) => [v.terminalId, 'uncertain', v.generation]),
      );
      for (const [index, v] of views.entries()) {
        const remaining = views.slice(index);
        expect((await files.removalPlan(session)).owners).toEqual([
          expect.objectContaining({
            operation: 'terminal',
            id: remaining[0]!.terminalId,
            state: 'uncertain',
          }),
        ]);
        const stopped = await files.terminals.stop(session, v.terminalId, {
          target: v.target,
          generation: v.generation,
        });
        expect(stopped.state).toBe('exited');
        expect(pending()).toEqual(remaining.slice(1).map((t) => t.terminalId));
      }
      expect((await files.removalPlan(session)).owners).toEqual([]);
    } finally {
      if (child.connected) child.send('close', () => {});
      await exited;
      await files?.dispose();
      db?.close();
      rmSync(root, { force: true, recursive: true });
    }
  },
  90000,
);
