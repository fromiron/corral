import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalJson } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { CommandCapacityError, CommandRuntime } from '../src/processes/runtime.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});
const live = () => ({ aborted: false, onCancel: (_fn: () => void) => () => {} });
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'corral-command-broker-'));
  const original = join(directory, 'repo');
  execFileSync('git', ['init', '-q', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  await writeFile(join(original, 'a.txt'), 'original\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_1', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    "INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id) VALUES ('run_1','c','h','{}','running',0,'{}','x','default','session_1')",
  ).run();
  const options = {
    db,
    clock: new FakeClock(),
    worktreeRoot: join(directory, 'worktrees'),
    forbidden: [],
  };
  const service = new WorkspaceService(options);
  cleanup.push(async () => {
    await service.dispose();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  await service.bind('default', original);
  await service.createWorktree('session_1', 'default');
  service.acquireRun('run_1', 'session_1', true);
  await service.prepareRun('run_1');
  const worktree = service.copyOf('session_1')?.worktree;
  if (!worktree) throw new Error('Working copy was not created');
  const input = {
    runId: 'run_1',
    executionId: 'exec_1',
    attemptNo: 1,
    effectId: 'effect_1',
    request: {
      command:
        process.platform === 'win32'
          ? "'changed' | Add-Content -LiteralPath 'a.txt'"
          : "printf 'changed\\n' >> a.txt",
    },
  };
  return { service, input, original, options, db, worktree };
}

describe('primary working copy command broker', () => {
  it('distinguishes the exact result observed during a command from a later outside edit without claiming authorship', async () => {
    const { service, input, worktree } = await setup();
    const owner = { runId: input.runId, executionId: input.executionId };
    await service.execute(
      { ...owner, toolCallId: 'read', name: 'read_file', args: { path: 'a.txt' } },
      live(),
    );
    await service.execute(
      {
        ...owner,
        toolCallId: 'write',
        name: 'write_file',
        args: { path: 'a.txt', text: 'agent\n' },
      },
      live(),
    );
    const plan = await service.planCommand(input, live());
    expect((await service.runCommand(input, plan, plan.fingerprint, live())).exitCode).toBe(0);
    expect(service.commandEdited(plan.operationId)).toBe(true);
    const look = { ...input, effectId: 'effect_look', request: { command: 'git status' } };
    const looked = await service.planCommand(look, live());
    await service.runCommand(look, looked, looked.fingerprint, live());
    expect(service.commandEdited(looked.operationId)).toBe(false);
    const read = async () =>
      (await service.changes('session_1', { kind: 'session' }, () => false)).files.find(
        (f) => f.path === 'a.txt',
      );
    expect(await read()).toMatchObject({ provenance: 'mixed', commandWindow: true });
    expect(
      (await service.changes('session_1', { kind: 'run', runId: input.runId }, () => false))
        .files[0],
    ).toMatchObject({ provenance: 'mixed', commandWindow: true });
    await writeFile(join(worktree, 'a.txt'), 'later\n');
    expect(await read()).toMatchObject({ provenance: 'mixed' });
    expect(await read()).not.toHaveProperty('commandWindow');
    const later = { ...input, effectId: 'effect_later' };
    const next = await service.planCommand(later, live());
    await service.runCommand(later, next, next.fingerprint, live());
    expect(await read()).not.toHaveProperty('commandWindow');
  });

  it('records an ACP terminal with literal argv and keeps its environment private', async () => {
    const { service, input, db, worktree } = await setup();
    const literal = 'literal ; $(not-a-command)';
    const secret = 'fixture-private-value';
    const { request: _, ...owner } = input;
    const authorize = vi.fn();
    const terminal = await service.startExternalTerminal(
      {
        ...owner,
        request: {
          command: process.execPath,
          args: [
            '-e',
            "require('node:fs').writeFileSync('a.txt', process.argv[1]); console.log(process.env.FIXTURE_VALUE); console.log('terminal-ready');",
            literal,
          ],
          cwd: '.',
          env: { FIXTURE_VALUE: secret },
        },
      },
      live(),
      authorize,
    );
    await expect(terminal.waitForExit()).resolves.toEqual({ exitCode: 0, signal: null });
    expect(await readFile(join(worktree, 'a.txt'), 'utf8')).toBe(literal);
    expect(terminal.output()).toMatchObject({ output: '[redacted]\nterminal-ready\n' });
    expect(authorize).toHaveBeenCalledTimes(1);
    const records = service.listCommands('session_1');
    expect(records).toMatchObject([{ state: 'completed', mode: 'foreground', command: null }]);
    const stored = db.prepare('SELECT plan_json, report_json FROM command_operations').all();
    expect(JSON.stringify(stored)).not.toContain(secret);
  });

  it('reads complete output while an ACP terminal runs and waits for durable cancellation', async () => {
    const { service, input } = await setup();
    const { request: _, ...owner } = input;
    const terminal = await service.startExternalTerminal(
      {
        ...owner,
        request: {
          command: process.execPath,
          args: ['-e', "console.log('terminal-ready'); setInterval(() => {}, 1000)"],
          cwd: '.',
          env: {},
        },
      },
      live(),
      () => {},
    );
    await expect.poll(terminal.output).toEqual({ output: 'terminal-ready\n', truncated: false });
    await terminal.kill();
    await expect(terminal.waitForExit()).resolves.toMatchObject({ exitCode: null });
    expect(service.listCommands('session_1')).toMatchObject([{ state: 'cancelled' }]);
    expect(terminal.output()).toMatchObject({ exitStatus: { exitCode: null } });
  });

  it('refuses an admitted launch at the command capacity limit without returning an exit report to the agent', async () => {
    const s = await setup();
    const plan = await s.service.planCommand(s.input, live());
    const full = vi.spyOn(CommandRuntime.prototype, 'startService').mockImplementationOnce(() => {
      throw new CommandCapacityError(1);
    });
    try {
      await expect(
        s.service.runCommand(s.input, plan, plan.fingerprint, live(), undefined, () => {}),
      ).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
      expect(s.service.commandReport('session_1', plan.operationId)).toMatchObject({
        state: 'failed',
        exitCode: null,
      });
    } finally {
      full.mockRestore();
    }
  });
  it('returns an owned service lease, permits the same run to edit, and confirms cleanup on run stop', async () => {
    const s = await setup();
    const input = {
      ...s.input,
      request: {
        mode: 'service' as const,
        command:
          process.platform === 'win32'
            ? "Write-Output 'http://localhost:5173/'; Start-Sleep -Seconds 60"
            : 'echo http://localhost:5173/; sleep 60',
        timeoutMs: 20000,
      },
    };
    const plan = await s.service.planCommand(input, live());
    const report = await s.service.runCommand(input, plan, plan.fingerprint, live());
    expect(report).toMatchObject({ state: 'running', cleanupConfirmed: false });
    await s.service.execute(
      {
        name: 'read_file',
        args: { path: 'a.txt' },
        runId: 'run_1',
        executionId: 'exec_1',
        toolCallId: 'read',
      },
      live(),
    );
    await s.service.execute(
      {
        name: 'write_file',
        args: { path: 'a.txt', text: 'edited while service runs\n' },
        runId: 'run_1',
        executionId: 'exec_1',
        toolCallId: 'write',
      },
      live(),
    );
    expect(s.service.commandReport('session_1', plan.operationId).state).toBe('running');
    await expect
      .poll(() => s.service.previewCandidates.list('session_1'))
      .toMatchObject([
        { ownerKind: 'command', ownerId: plan.operationId, port: 5173, ownerLabel: 'Run #1' },
      ]);
    await s.service.stopRunServices('run_1');
    expect(s.service.previewCandidates.list('session_1')).toEqual([]);
    expect(s.service.commandReport('session_1', plan.operationId)).toMatchObject({
      state: 'cancelled',
      cleanupConfirmed: true,
    });
    await s.service.stopRunServices('run_1');
    const next = { ...input, effectId: 'effect_race' };
    const nextPlan = await s.service.planCommand(next, live());
    const launch = s.service.runCommand(next, nextPlan, nextPlan.fingerprint, live());
    const stopped = s.service.stopRunServices('run_1');
    await expect(launch).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
    await stopped;
    expect(s.service.listCommands('session_1')).toHaveLength(1);
  }, 30000);
  it('pins approval then records the real changed tree, persists the report, and deduplicates before and after restart', async () => {
    const s = await setup();
    const plan = await s.service.planCommand(s.input, live());
    await expect(s.service.runCommand(s.input, plan, null, live())).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
    });
    const pending = s.service.runCommand(s.input, plan, plan.fingerprint, live());
    const duplicate = s.service.runCommand(s.input, plan, plan.fingerprint, live());
    await expect(
      s.service.runCommand(
        { ...s.input, request: { command: 'different' } },
        plan,
        plan.fingerprint,
        live(),
      ),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const report = await pending;
    expect(await duplicate).toEqual(report);
    expect(report).toMatchObject({ state: 'completed', exitCode: 0, cleanupConfirmed: true });
    expect(await readFile(join(s.worktree, 'a.txt'), 'utf8')).toMatch(/original\r?\nchanged\r?\n$/);
    expect(await readFile(join(s.original, 'a.txt'), 'utf8')).toBe('original\n');
    expect(s.service.listCommands('session_1')[0]).toMatchObject({
      id: plan.operationId,
      state: 'completed',
      before_tree: plan.tree,
    });
    expect(s.service.listCommands('session_1')[0]?.after_tree).not.toBe(plan.tree);
    expect((await s.service.changes('session_1', { kind: 'session' }, () => true)).files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'a.txt', provenance: 'external_observed' }),
      ]),
    );
    const restarted = new WorkspaceService(s.options);
    expect(await restarted.runCommand(s.input, plan, plan.fingerprint, live())).toEqual(report);
    await restarted.dispose();
  }, 30000);

  it('refuses stale approvals, reader promotion, and cancellation before launch', async () => {
    const s = await setup();
    const plan = await s.service.planCommand(s.input, live());
    await writeFile(join(s.worktree, 'a.txt'), 'external change\n');
    await expect(
      s.service.runCommand(s.input, plan, plan.fingerprint, live()),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const fresh = await s.service.planCommand(s.input, live());
    await expect(
      s.service.runCommand(s.input, fresh, fresh.fingerprint, { ...live(), aborted: true }),
    ).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
    expect(s.service.listCommands('session_1')).toEqual([]);
  }, 20000);

  it('a launch fingerprint names the launch without its call or the working tree, while each call keeps its own exact plan check', async () => {
    const s = await setup();
    const first = await s.service.planCommand(s.input, live());
    // The run edits a file, then makes the same call again.
    await writeFile(join(s.worktree, 'a.txt'), 'edited by the run\n');
    const second = { ...s.input, effectId: 'effect_2' };
    const again = await s.service.planCommand(second, live());
    expect(again.operationId).not.toBe(first.operationId);
    expect(again.tree).not.toBe(first.tree);
    expect(again.fingerprint).not.toBe(first.fingerprint);
    expect(again.launchFingerprint).toBe(first.launchFingerprint);
    // Exactly the launch: executable and its content, argv, shell, cwd, environment, timeout,
    // mode, the working-copy identity, the source command and the call's final arguments.
    const hash = (value: unknown) =>
      createHash('sha256').update(canonicalJson(value)).digest('hex');
    const executableHash = createHash('sha256')
      .update(await readFile(again.executable))
      .digest('hex');
    expect(again.launchFingerprint).toBe(
      hash({
        hostId: again.hostId,
        sessionId: again.sessionId,
        workspaceBindingId: again.workspaceBindingId,
        worktreeId: again.worktreeId,
        rootIdentity: again.rootIdentity,
        shellId: again.shellId,
        command: again.command,
        executable: again.executable,
        executableHash,
        argv: again.argv,
        cwd: again.cwd,
        environmentHash: again.environmentHash,
        timeoutMs: again.timeoutMs,
        mode: again.mode,
        request: second.request,
      }),
    );
    await mkdir(join(s.worktree, 'src'));
    for (const request of [
      { ...s.input.request, command: `${s.input.request.command} ` },
      { ...s.input.request, cwd: 'src' },
      { ...s.input.request, timeoutMs: 30000 },
      { ...s.input.request, mode: 'service' as const },
    ])
      expect(
        (await s.service.planCommand({ ...second, request }, live())).launchFingerprint,
      ).not.toBe(first.launchFingerprint);
    // The broker still launches a call only on its own exact plan and fingerprint.
    await expect(
      s.service.runCommand(second, again, first.fingerprint, live()),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(
      s.service.runCommand(second, first, first.fingerprint, live()),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(s.service.listCommands('session_1')).toEqual([]);
    expect(await s.service.runCommand(second, again, again.fingerprint, live())).toMatchObject({
      state: 'completed',
      exitCode: 0,
    });
  }, 20000);

  it('stops a real running command via session-scoped operation and keeps interrupted effects uncertain without replay', async () => {
    const s = await setup();
    const request = {
      command: process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60',
    };
    const input = { ...s.input, request };
    const plan = await s.service.planCommand(input, live());
    const pending = s.service.runCommand(input, plan, plan.fingerprint, live());
    while (!s.service.listCommands('session_1').length) await delay(30);
    await expect(s.service.stopCommand('other-session', plan.operationId)).rejects.toMatchObject({
      code: 'TARGET_NOT_FOUND',
    });
    const result = await s.service.stopCommand('session_1', plan.operationId);
    expect(result).toMatchObject({ state: 'cancelled', cleanupConfirmed: true });
    expect(await pending).toEqual(result);
    s.db
      .prepare("UPDATE command_operations SET state='running',report_json=NULL WHERE id=?")
      .run(plan.operationId);
    const restarted = new WorkspaceService(s.options);
    const interrupted = await restarted.runCommand(input, plan, plan.fingerprint, live());
    expect(interrupted).toMatchObject({ state: 'uncertain', cleanupConfirmed: false });
    expect(restarted.listCommands('session_1')).toHaveLength(1);
    await restarted.dispose();
  }, 25000);
});

it('only a host-resolved preview registration can start a service under accept_checks', async () => {
  const { service, input, db } = await setup();
  db.prepare('UPDATE runs SET snapshot_json=? WHERE id=?').run(
    JSON.stringify({ permissionMode: 'accept_checks' }),
    input.runId,
  );
  const preview = {
    id: 'web',
    command: process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60',
  };
  const current = service.projectTools.latest('default');
  const config = { checks: [], lspServers: [], previewServices: [preview] };
  const registered = service.configureProjectTools('default', current?.revision ?? 0, config);
  const registration = service.resolvePreviewService(input.runId, 'web');
  const command = { ...input, request: registration.request };
  const plan = await service.planCommand(command, live());
  await expect(service.runCommand(command, plan, null, live())).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  const arbitrary = { ...command, request: { ...command.request, command: 'echo unregistered' } };
  const otherPlan = await service.planCommand(arbitrary, live());
  await expect(
    service.runPreviewService(arbitrary, otherPlan, registration, null, live()),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(service.listCommands('session_1')).toHaveLength(0);
  expect(() => service.resolvePreviewService(input.runId, 'other')).toThrow();
  service.configureProjectTools('default', registered.revision, config);
  await expect(
    service.runPreviewService(command, plan, registration, null, live()),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const fresh = service.resolvePreviewService(input.runId, 'web');
  await expect(
    service.runPreviewService(command, plan, fresh, null, live()),
  ).resolves.toMatchObject({ state: 'running' });
  await service.stopRunServices(input.runId);
});

it('drops secret-only stdout before capture and requires fresh one-use values at spawn', async () => {
  const { service, input, db } = await setup();
  const value = 'synthetic-private-fixture';
  const command = {
    ...input,
    request: {
      command:
        process.platform === 'win32'
          ? 'if (!$env:SECRET_VAR) { exit 5 }; echo $env:SECRET_VAR'
          : 'test -n "$SECRET_VAR" || exit 5; echo "$SECRET_VAR"',
      requiredSecretEnvVars: ['SECRET_VAR'],
    },
  };
  const plan = await service.planCommand(command, live());
  expect(plan.requiredSecretEnvVars).toEqual(['SECRET_VAR']);
  await expect(service.runCommand(command, plan, plan.fingerprint, live())).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  let takes = 0;
  let injections = 0;
  const secret = {
    take: () => {
      takes++;
      return { SECRET_VAR: value };
    },
    injected: () => {
      injections++;
    },
  };
  for (const [owner, target] of [
    [{ ...command, attemptNo: command.attemptNo + 1 }, plan],
    [command, { ...plan, copyGeneration: (plan.copyGeneration ?? 0) + 1 }],
    [command, { ...plan, workspaceRef: { kind: 'session_paddock', sessionId: 'another_session' } }],
  ] as const) {
    await expect(
      service.runCommand(owner, target, plan.fingerprint, live(), secret),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  }
  expect(takes).toBe(0);
  const report = await service.runCommand(command, plan, plan.fingerprint, live(), secret);
  expect(report).toMatchObject({ exitCode: 0, cleanupConfirmed: true });
  expect(report).not.toHaveProperty('output');
  expect(service.commandReport('session_1', plan.operationId)).toEqual(report);
  expect(service.readCommandOutput('session_1', plan.operationId)).toEqual({
    text: '',
    nextOffset: 0,
    truncated: false,
  });
  expect(await service.runCommand(command, plan, plan.fingerprint, live(), secret)).toEqual(report);
  expect([takes, injections]).toEqual([1, 1]);
  const retained = service['commandRuntime']['operations'].get(plan.operationId);
  expect(retained).toBeDefined();
  expect(retained).not.toHaveProperty('input');
  expect(JSON.stringify(retained)).not.toContain(value);
  expect(retained?.key).not.toContain(value);
  expect(retained?.output).toBeNull();
  const saved = JSON.stringify(db.prepare('SELECT * FROM command_operations').all());
  expect(saved).not.toContain(value);
  expect(saved).not.toContain(
    createHash('sha256')
      .update(value + '\n')
      .digest('hex'),
  );
});

it('signals the secret command deadline to the Coordinator while keeping the stored result status-only', async () => {
  const { service, input } = await setup();
  const command = {
    ...input,
    request: {
      command: process.platform === 'win32' ? 'Start-Sleep -Seconds 60' : 'sleep 60',
      requiredSecretEnvVars: ['SECRET_VAR'],
      timeoutMs: 1000,
    },
  };
  const plan = await service.planCommand(command, live());
  const onTimeout = vi.fn();
  const secret = { take: () => ({ SECRET_VAR: 'private-value' }), injected: () => {}, onTimeout };
  const report = await service.runCommand(command, plan, plan.fingerprint, live(), secret);
  expect(report).toEqual({
    operationId: plan.operationId,
    state: 'failed',
    exitCode: expect.toSatisfy((v) => v === null || typeof v === 'number'),
    cleanupConfirmed: true,
  });
  expect(service.commandReport('session_1', plan.operationId)).toEqual(report);
  expect(onTimeout).toHaveBeenCalledOnce();
});

it('checks the project slot allowlist when planning and again before launch', async () => {
  const { service, input } = await setup();
  const config = { checks: [], lspServers: [], allowedSecretEnvVars: ['API_TOKEN'] };
  const revision = service.configureProjectTools(
    'default',
    service.projectTools.latest('default')?.revision ?? 0,
    config,
  );
  const command = { ...input, request: { ...input.request, requiredSecretEnvVars: ['OTHER'] } };
  await expect(service.planCommand(command, live())).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  command.request.requiredSecretEnvVars = ['API_TOKEN'];
  const plan = await service.planCommand(command, live());
  service.configureProjectTools('default', revision.revision, {
    ...config,
    allowedSecretEnvVars: [],
  });
  await expect(
    service.runCommand(command, plan, plan.fingerprint, live(), {
      take: () => {
        throw new Error('unexpected injection');
      },
      injected: () => {},
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it.each(['foreground', 'service'] as const)(
  'releases the writer when a %s command loses its secret immediately before spawn',
  async (mode) => {
    const { service, input } = await setup();
    const command = {
      ...input,
      request: { command: 'echo unexpected', mode, requiredSecretEnvVars: ['TOKEN'] },
    };
    const plan = await service.planCommand(command, live());
    await expect(
      service.runCommand(command, plan, plan.fingerprint, live(), {
        take: () => {
          throw new ToolRefusal('REVISION_CONFLICT', 'Expired request');
        },
        injected: () => {
          throw new Error('Unexpected spawn');
        },
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(service.commandReport('session_1', plan.operationId)).toEqual({
      operationId: plan.operationId,
      state: 'failed',
      exitCode: null,
      cleanupConfirmed: true,
    });
    const next = { ...input, effectId: 'next_command' };
    const fresh = await service.planCommand(next, live());
    expect(await service.runCommand(next, fresh, fresh.fingerprint, live())).toMatchObject({
      exitCode: 0,
      cleanupConfirmed: true,
    });
  },
);
