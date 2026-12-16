import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveHostProcessGroup } from '@corral/adapter-pi/processes';
import type { TerminalCreate, TerminalStreamMessage } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkbenchOperations } from '../src/files/workbench-operations.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { PtyRuntime } from '../src/processes/pty.ts';
import type { PtyLaunchEvidence } from '../src/processes/pty-session.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setup(
  options: {
    prepare?: Gate;
    cleanup?: Gate;
    capture?: Gate;
    historyBytes?: number;
    captureFails?: boolean;
    foreground?: () => 'idle' | 'busy' | 'unknown';
  } = {},
) {
  const path = mkdtempSync(join(tmpdir(), 'corral-pty-test-'));
  const db = openDatabase(':memory:');
  const operations = new WorkbenchOperations(db, new FakeClock());
  const access = new WorkspaceAccessStore(db);
  const request: TerminalCreate = {
    operationId: 'terminal_1',
    target: {
      hostId: 'host',
      projectId: 'default',
      bindingId: 'binding',
      sessionId: 'session',
      copyGeneration: 1,
    },
    shellId: 'bash',
    cols: 80,
    rows: 24,
  };
  const spawned = new Gate();
  let data = (_chunk: string) => {};
  let exit = (_event: { exitCode: number; signal?: number }) => {};
  const child = {
    pid: 123,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData(callback: typeof data) {
      data = callback;
      return { dispose() {} };
    },
    onExit(callback: typeof exit) {
      exit = callback;
      spawned.open();
      return { dispose() {} };
    },
  };
  const spawn = vi.fn(
    (_file: string, _args: string[], _options: import('node-pty').IPtyForkOptions) => child,
  );
  const cleanup = vi.fn(async () => {
    await options.cleanup?.wait();
    return true;
  });
  const cleanupLaunch = vi.fn(async (_evidence: PtyLaunchEvidence) => !options.captureFails);
  const bootId = vi.fn(() => 'boot');
  const runtimeOptions = {
    operations,
    target: () => ({ target: request.target, path, writable: true }),
    prepare: async () => {
      await options.prepare?.wait();
      return path;
    },
    shells: async () => [{ id: 'bash' as const, label: 'Bash', executable: '/bin/bash' }],
    spawn,
    bootId,
    observeLaunch: (pid: number, owner: string, bootId: string) => ({
      pid,
      owner,
      bootId,
      startTicks: '42',
    }),
    capture: () => {
      if (options.captureFails) throw new Error('session ownership unavailable');
      const identity = {
        pid: 123,
        bootId: 'boot',
        startTicks: '42',
        sessionId: 123,
        owner: 'owner',
      };
      return options.capture ? options.capture.wait().then(() => identity) : identity;
    },
    cleanup,
    cleanupLaunch,
    newGeneration: () => 'generation_1',
    historyBytes: options.historyBytes,
    foreground: vi.fn(options.foreground ?? (() => 'idle' as const)),
  };
  const runtime = new PtyRuntime(runtimeOptions);
  cleanups.push(async () => {
    options.prepare?.open();
    options.cleanup?.open();
    await runtime.close();
    db.close();
    rmSync(path, { recursive: true, force: true });
  });
  const identity = { target: request.target, generation: 'generation_1' };
  return {
    runtime,
    runtimeOptions,
    db,
    operations,
    access,
    path,
    request,
    spawned,
    child,
    spawn,
    cleanup,
    cleanupLaunch,
    bootId,
    identity,
    data: (chunk: string) => data(chunk),
    exit: () => exit({ exitCode: 0 }),
  };
}

it.each([true, false])(
  'shares the human Git and gh settings without passing API keys into the terminal (explicit gh directory %s)',
  async (explicit) => {
    const s = setup();
    const config = join(s.path, 'config');
    vi.stubEnv('HOME', s.path);
    vi.stubEnv('XDG_CONFIG_HOME', config);
    vi.stubEnv('GH_CONFIG_DIR', explicit ? join(s.path, 'gh-custom') : undefined);
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(s.path, 'git-settings'));
    vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/test-bus');
    vi.stubEnv('SSH_AUTH_SOCK', 'test-agent');
    vi.stubEnv('OPENAI_API_KEY', 'fake-key');
    vi.stubEnv('GH_TOKEN', 'fake-token');
    try {
      await s.runtime.create('session', s.request);
      await s.spawned.wait();
      const env = s.spawn.mock.calls[0]?.[2].env;
      if (!env) throw new Error('Terminal environment missing');
      expect(env).toMatchObject({
        GH_CONFIG_DIR: explicit ? join(s.path, 'gh-custom') : join(config, 'gh'),
        GIT_CONFIG_GLOBAL: join(s.path, 'git-settings'),
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/test-bus',
        SSH_AUTH_SOCK: 'test-agent',
      });
      expect(env.HOME).not.toBe(s.path);
      expect(env.GH_TOKEN).toBeUndefined();
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.GH_PROMPT_DISABLED).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it('does not admit input while the spawned child is still establishing its PTY identity', async () => {
  const capture = new Gate();
  const s = setup({ capture });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  try {
    expect(s.runtime.get('session', 'terminal_1').state).toBe('starting');
    expect(() =>
      s.runtime.control('session', 'terminal_1', {
        ...s.identity,
        action: 'claim',
        attachmentId: 'view_1',
        expectedGeneration: 0,
        takeover: false,
      }),
    ).toThrow(/not running/);
  } finally {
    capture.open();
  }
});

it('a readiness rejection after explicit Stop cannot turn cancellation into startup failure', async () => {
  const s = setup();
  let rejectCapture!: (error: Error) => void;
  s.runtimeOptions.capture = () =>
    new Promise<never>((_resolve, reject) => {
      rejectCapture = reject;
    });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  await s.runtime.stop('session', 'terminal_1', s.identity);
  rejectCapture(new Error('process disappeared while waiting for readiness'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(s.runtime.get('session', 'terminal_1')).toMatchObject({
    state: 'exited',
    stopped: true,
    error: null,
  });
  expect(s.runtime.get('session', 'terminal_1').diagnostic).toBeUndefined();
  expect(s.operations.get('terminal_1')?.state).toBe('cancelled');
});

it('records a child exit during readiness before the capture promise rejects', async () => {
  const s = setup();
  let rejectCapture!: (error: Error) => void;
  s.runtimeOptions.capture = () =>
    new Promise<never>((_resolve, reject) => {
      rejectCapture = reject;
    });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  s.exit();
  rejectCapture(new Error('child already exited'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  await s.runtime.close();
  expect(s.runtime.get('session', 'terminal_1')).toMatchObject({
    state: 'failed',
    exitCode: 0,
    diagnostic: { phase: 'startup', code: 'process_exited' },
  });
  expect(s.operations.get('terminal_1')).toMatchObject({
    state: 'failed',
    result: { startupDiagnostic: { phase: 'startup', code: 'process_exited' } },
  });
  expect(s.access.ownersAt(s.path)).toHaveLength(0);
});

it('duplicate create keeps one writer and cancellation during preparation prevents spawn', async () => {
  const prepare = new Gate();
  const s = setup({ prepare });
  const first = await s.runtime.create('session', s.request);
  expect(first.state).toBe('starting');
  expect(await s.runtime.create('session', s.request)).toEqual(first);
  await expect(s.runtime.create('session', { ...s.request, cols: 90 })).rejects.toThrow(/changed/);
  expect(() => s.access.acquire({ kind: 'run', id: 'run' }, 'session', s.path, true, 1)).toThrow(
    /writer/,
  );
  const stopped = s.runtime.stop('session', 'terminal_1', s.identity);
  prepare.open();
  expect((await stopped).state).toBe('exited');
  expect(s.spawn).not.toHaveBeenCalled();
  expect(s.operations.get('terminal_1')?.state).toBe('cancelled');
  expect(s.access.ownersAt(s.path)).toEqual([]);
});

it('output keeps complete chunks and resize order; controller frames acknowledge once', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const controller = s.runtime.control('session', 'terminal_1', {
    ...s.identity,
    action: 'claim',
    attachmentId: 'view_1',
    expectedGeneration: 0,
    takeover: false,
  });
  const frame = {
    ...s.identity,
    attachmentId: 'view_1',
    controllerGeneration: controller.controllerGeneration,
    sequence: 1,
    data: 'echo 한글\r',
  };
  expect(s.runtime.input('session', 'terminal_1', frame).acceptedSequence).toBe(1);
  expect(s.runtime.input('session', 'terminal_1', frame).acceptedSequence).toBe(1);
  expect(s.child.write).toHaveBeenCalledTimes(1);
  expect(() => s.runtime.input('session', 'terminal_1', { ...frame, data: 'changed' })).toThrow(
    /sequence/,
  );
  s.data('\x1b[');
  s.data('31m한글');
  const { data: _data, ...resizeFrame } = frame;
  s.runtime.resize('session', 'terminal_1', { ...resizeFrame, sequence: 2, cols: 100, rows: 30 });
  const stream = s.runtime.subscribe(
    'session',
    'terminal_1',
    { generation: 'generation_1', afterSeq: 0 },
    () => {},
  );
  expect(stream.events.map((event) => event.type)).toEqual(['output', 'output', 'resize']);
  expect(stream.events[0]).toMatchObject({ data: '\x1b[' });
  expect(stream.view).toMatchObject({ initialCols: 80, cols: 100, lastSequence: 3 });
  stream.close();
  s.runtime.control('session', 'terminal_1', {
    ...s.identity,
    action: 'claim',
    attachmentId: 'view_2',
    expectedGeneration: 1,
    takeover: true,
  });
  expect(() => s.runtime.input('session', 'terminal_1', { ...frame, sequence: 3 })).toThrow(
    /controller/,
  );
});

it('prefix overflow preserves live output but refuses arbitrary tail replay', async () => {
  const s = setup({ historyBytes: 68 });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const live: TerminalStreamMessage[] = [];
  const stream = s.runtime.subscribe(
    'session',
    'terminal_1',
    { generation: 'generation_1', afterSeq: 0 },
    (event) => live.push(event),
  );
  s.data('\x1b[');
  s.data('31m한');
  expect(live.filter((event) => event.type === 'output')).toHaveLength(2);
  expect(() =>
    s.runtime.subscribe(
      'session',
      'terminal_1',
      { generation: 'generation_1', afterSeq: 0 },
      () => {},
    ),
  ).toThrow(/replay/);
  const continued = s.runtime.subscribe(
    'session',
    'terminal_1',
    { generation: 'generation_1', afterSeq: 2 },
    () => {},
  );
  expect(continued.events).toEqual([]);
  stream.close();
  continued.close();
});

it('leader exit retains writer until descendants are confirmed gone', async () => {
  const cleanup = new Gate();
  const s = setup({ cleanup });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  s.exit();
  expect(s.runtime.get('session', 'terminal_1').state).toBe('stopping');
  expect(s.access.ownersAt(s.path)).toHaveLength(1);
  cleanup.open();
  await s.runtime.stop('session', 'terminal_1', s.identity);
  expect(s.access.ownersAt(s.path)).toHaveLength(0);
});

it('restarted uncertain receipt never respawns and needs explicit cleanup', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  s.operations.recover();
  const restarted = new PtyRuntime(s.runtimeOptions);
  expect((await restarted.create('session', s.request)).state).toBe('uncertain');
  expect(s.spawn).toHaveBeenCalledTimes(1);
  expect(s.access.ownersAt(s.path)).toHaveLength(1);
  expect((await restarted.stop('session', 'terminal_1', s.identity)).state).toBe('exited');
  expect(s.access.ownersAt(s.path)).toHaveLength(0);
  await restarted.close();
});

it('ambiguous input invalidates the controller and explicit takeover never replays it', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const change = {
    ...s.identity,
    action: 'claim' as const,
    attachmentId: 'view_1',
    expectedGeneration: 0,
    takeover: false,
  };
  s.runtime.control('session', 'terminal_1', change);
  s.child.write.mockImplementationOnce(() => {
    throw new Error('write may have happened');
  });
  const frame = {
    ...s.identity,
    attachmentId: 'view_1',
    controllerGeneration: 1,
    sequence: 1,
    data: 'echo once\r',
  };
  expect(() => s.runtime.input('session', 'terminal_1', frame)).toThrow(/unknown/);
  expect(() => s.runtime.input('session', 'terminal_1', frame)).toThrow(/controller/);
  const recovered = s.runtime.control('session', 'terminal_1', {
    ...change,
    expectedGeneration: 2,
    takeover: true,
  });
  const reclaimed = s.runtime.control('session', 'terminal_1', {
    ...change,
    expectedGeneration: recovered.controllerGeneration,
    takeover: true,
  });
  expect(reclaimed.controllerGeneration).toBe(recovered.controllerGeneration + 1);
  expect(s.child.write).toHaveBeenCalledTimes(1);
});

it('the PTY reservation consumes the same twelfth host process slot', async () => {
  const s = setup();
  const permits = Array.from({ length: 11 }, () => reserveHostProcessGroup());
  try {
    await s.runtime.create('session', s.request);
    await s.spawned.wait();
    expect(() => reserveHostProcessGroup()).toThrow(/capacity/);
    await s.runtime.stop('session', 'terminal_1', s.identity);
    const last = reserveHostProcessGroup();
    last.releaseConfirmed();
  } finally {
    for (const permit of permits) permit.releaseConfirmed();
  }
});

it('restoring an existing owner above the cap keeps new admission blocked after another exit', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const permits = Array.from({ length: 11 }, () => reserveHostProcessGroup());
  s.operations.recover();
  const restarted = new PtyRuntime(s.runtimeOptions);
  try {
    permits[0]?.releaseConfirmed();
    expect(() => reserveHostProcessGroup()).toThrow(/capacity/);
    await restarted.stop('session', 'terminal_1', s.identity);
    const available = reserveHostProcessGroup();
    available.releaseConfirmed();
  } finally {
    await restarted.close();
    for (const permit of permits) permit.releaseConfirmed();
  }
});

it('reads the foreground at each view of a running shell, and says unknown before and after it runs', async () => {
  let foreground: 'idle' | 'busy' | 'unknown' = 'idle';
  const capture = new Gate();
  const s = setup({ capture, foreground: () => foreground });
  const created = await s.runtime.create('session', s.request);
  await s.spawned.wait();
  // Starting: the shell's identity is not established, so nothing is read.
  expect(created.foreground).toBe('unknown');
  expect(s.runtime.get('session', 'terminal_1').foreground).toBe('unknown');
  expect(s.runtimeOptions.foreground).not.toHaveBeenCalled();
  capture.open();
  await vi.waitFor(() => expect(s.runtime.get('session', 'terminal_1').state).toBe('running'));
  expect(s.runtime.get('session', 'terminal_1').foreground).toBe('idle');
  // Read again at each view, never remembered.
  foreground = 'busy';
  expect(s.runtime.get('session', 'terminal_1').foreground).toBe('busy');
  expect((await s.runtime.list('session')).terminals[0]?.foreground).toBe('busy');
  expect(s.runtimeOptions.foreground).toHaveBeenLastCalledWith(
    expect.objectContaining({ pid: 123, startTicks: '42' }),
  );
  // What the host keeps for the terminal does not carry it.
  expect(JSON.stringify(s.operations.get('terminal_1'))).not.toContain('foreground');
  await s.runtime.stop('session', 'terminal_1', s.identity);
  s.exit();
  expect(s.runtime.get('session', 'terminal_1').foreground).toBe('unknown');
});

it('records explicit stop separately from a shell exit code of zero', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const stopped = await s.runtime.stop('session', 'terminal_1', s.identity);
  s.exit();
  expect(stopped.state).toBe('exited');
  expect(s.runtime.get('session', 'terminal_1')).toMatchObject({
    stopped: true,
    exitCode: 0,
  });
  expect(s.operations.get('terminal_1')?.state).toBe('cancelled');
});

it('missing process identity remains uncertain across stop and restart with an explicit reason', async () => {
  const s = setup({ captureFails: true });
  const first = await s.runtime.create('session', s.request);
  const uncertain = new Gate();
  const stream = s.runtime.subscribe(
    'session',
    first.terminalId,
    { generation: first.generation, afterSeq: 0 },
    (event) => {
      if (event.type === 'status' && event.terminal.state === 'uncertain') uncertain.open();
    },
  );
  await uncertain.wait();
  stream.close();
  expect(s.child.kill).not.toHaveBeenCalled();
  expect(s.cleanup).not.toHaveBeenCalled();
  expect(s.cleanupLaunch).toHaveBeenCalledWith({
    pid: 123,
    bootId: 'boot',
    startTicks: '42',
    owner: 'generation_1',
  });
  expect(s.operations.get(first.terminalId)?.result).toMatchObject({
    launch: { pid: 123, bootId: 'boot', startTicks: '42', owner: 'generation_1' },
    startupDiagnostic: { phase: 'startup', code: 'startup_failed' },
  });
  const stopped = await s.runtime.stop('session', first.terminalId, s.identity);
  expect(stopped.state).toBe('uncertain');
  expect(stopped.error).toContain('unconfirmed');
  expect(s.access.ownersAt(s.path)).toHaveLength(1);
  expect(() => s.access.acquire({ kind: 'run', id: 'run' }, 'session', s.path, true, 1)).toThrow(
    /writer/,
  );
  s.operations.recover();
  const restarted = new PtyRuntime(s.runtimeOptions);
  expect((await restarted.stop('session', first.terminalId, s.identity)).state).toBe('uncertain');
  expect(s.access.ownersAt(s.path)).toHaveLength(1);
  s.cleanupLaunch.mockResolvedValue(true);
  expect((await restarted.stop('session', first.terminalId, s.identity)).state).toBe('exited');
  expect(s.access.ownersAt(s.path)).toHaveLength(0);
  expect(s.operations.get(first.terminalId)?.result).toMatchObject({
    startupDiagnostic: { phase: 'startup', code: 'startup_failed' },
  });
  await s.runtime.stop('session', first.terminalId, s.identity);
  await restarted.close();
});

it('records a legacy recovery boot before allowing a later verified OS restart to release ownership', async () => {
  const s = setup({ captureFails: true });
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  await s.runtime.stop('session', 'terminal_1', s.identity);
  const stored = s.operations.get('terminal_1')?.result as { terminal: unknown };
  s.db
    .prepare('UPDATE workbench_operations SET result_json=? WHERE operation_id=?')
    .run(JSON.stringify({ kind: 'terminal', terminal: stored.terminal }), 'terminal_1');
  s.cleanupLaunch.mockImplementation(async (evidence) => evidence.bootId !== s.bootId());
  const restarted = new PtyRuntime(s.runtimeOptions);
  const first = await restarted.stop('session', 'terminal_1', s.identity);
  expect(first.state).toBe('uncertain');
  expect(first.diagnostic).toEqual({ phase: 'recovery', code: 'host_restart_required' });
  expect(s.operations.get('terminal_1')?.result).toMatchObject({
    launch: { bootId: 'boot', owner: 'generation_1' },
  });
  expect(s.access.ownersAt(s.path)).toHaveLength(1);
  const again = new PtyRuntime(s.runtimeOptions);
  expect((await again.stop('session', 'terminal_1', s.identity)).state).toBe('uncertain');
  s.bootId.mockReturnValue('new-boot');
  expect((await again.stop('session', 'terminal_1', s.identity)).state).toBe('exited');
  expect(s.access.ownersAt(s.path)).toHaveLength(0);
  await restarted.stop('session', 'terminal_1', s.identity);
  await s.runtime.stop('session', 'terminal_1', s.identity);
  await restarted.close();
  await again.close();
});

it('cannot overwrite recovery evidence for another generation or a settled terminal receipt', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  const saved = s.operations.get('terminal_1')?.result;
  expect(s.operations.updateTerminalEvidence('terminal_1', 'another-generation', saved)).toBe(
    false,
  );
  await s.runtime.stop('session', 'terminal_1', s.identity);
  expect(s.operations.updateTerminalEvidence('terminal_1', 'generation_1', saved)).toBe(false);
  expect(s.operations.get('terminal_1')?.state).toBe('cancelled');
});

it('restores stopped status from legacy cancelled receipts without that display field', async () => {
  const s = setup();
  await s.runtime.create('session', s.request);
  await s.spawned.wait();
  await s.runtime.stop('session', 'terminal_1', s.identity);
  const result = s.operations.get('terminal_1')?.result as { terminal: { stopped?: boolean } };
  delete result.terminal.stopped;
  s.db
    .prepare('UPDATE workbench_operations SET result_json=? WHERE operation_id=?')
    .run(JSON.stringify(result), 'terminal_1');
  const restarted = new PtyRuntime(s.runtimeOptions);
  expect(restarted.get('session', 'terminal_1')).toMatchObject({ state: 'exited', stopped: true });
  await restarted.close();
});
