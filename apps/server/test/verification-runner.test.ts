import { ChildProcess, execFileSync, type spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationReport } from '@corral/contracts';
import { FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckOutput, PreparationDiagnostics } from '../src/files/check-output.ts';
import { checkLaunchFingerprint, treeLaunchFingerprint } from '../src/files/launch-fingerprint.ts';
import { VerificationRunner } from '../src/files/verification.ts';
import { spawnOwnedProcess } from '../src/processes/owned-process.ts';
import { systemTimers } from '../src/runtime.ts';
import { packageManager, workspaceFiles, writeWorkspace } from './fixtures/frozen-workspace.ts';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(script: string) {
  const directory = mkdtempSync(join(tmpdir(), 'corral-check-'));
  dirs.push(directory);
  const root = join(directory, 'repo');
  execFileSync('git', ['init', '-q', root]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: root })
      .toString()
      .trim();
  writeFileSync(join(root, 'a.txt'), 'original');
  writeFileSync(join(root, 'check.mjs'), script);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const clock = new FakeClock();
  return {
    root,
    clock,
    input: {
      verificationId: 'check_1',
      owner: {
        kind: 'execution' as const,
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 2,
        effectId: 'effect_1',
      },
      sessionId: 'session_1',
      sourceDirectory: root,
      copyRoot: join(directory, 'checks'),
      tree,
      configRevision: 1,
      fingerprint: 'a'.repeat(64),
      command: {
        id: 'check',
        name: 'Check',
        argv: [process.execPath, 'check.mjs'],
        timeoutMs: 20000,
      },
    },
  };
}
function cancellation() {
  const controller = new AbortController();
  return {
    cancel: () => controller.abort(),
    signal: {
      get aborted() {
        return controller.signal.aborted;
      },
      onCancel(fn: () => void) {
        controller.signal.addEventListener('abort', fn);
        return () => controller.signal.removeEventListener('abort', fn);
      },
    },
  };
}

describe('owned verification runner', { timeout: 25000 }, () => {
  it('does not claim a direct snapshot pass when private repository cleanup fails', async () => {
    const f = fixture("console.log('done')");
    const runner = new VerificationRunner({ clock: f.clock, timers: systemTimers });
    const report = await runner.run(
      {
        ...f.input,
        owner: {
          kind: 'direct_snapshot',
          sessionId: f.input.sessionId,
          operationId: 'once',
          bindingId: 'binding',
          identity: 'a'.repeat(64),
          capturedAt: f.clock.nowIso(),
        },
        cleanupSnapshot: async () => {
          throw new Error('busy');
        },
      },
      cancellation().signal,
    );
    expect(report).toMatchObject({
      exitCode: 0,
      verdict: 'inconclusive',
      state: 'error',
      reason: 'cleanup_unconfirmed',
      cleanupConfirmed: false,
    });
  });

  it('keeps both direct snapshot directories if the process never confirms close', async () => {
    const f = fixture('');
    const child = new ChildProcess();
    const runner = new VerificationRunner({
      clock: f.clock,
      timers: { after: (_ms, fn) => systemTimers.after(1, fn) },
      spawn: () => child,
    });
    const report = await runner.run(
      {
        ...f.input,
        owner: {
          kind: 'direct_snapshot',
          sessionId: f.input.sessionId,
          operationId: 'once',
          bindingId: 'binding',
          identity: 'a'.repeat(64),
          capturedAt: f.clock.nowIso(),
        },
        cleanupSnapshot: async () => {
          rmSync(f.root, { force: true, recursive: true });
        },
      },
      cancellation().signal,
    );
    expect(report).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      cleanupConfirmed: false,
    });
    expect(existsSync(f.root)).toBe(true);
    expect(existsSync(join(f.input.copyRoot, f.input.verificationId))).toBe(true);
  });

  it('keeps the source HEAD observed at verification time when the working copy later advances', async () => {
    const f = fixture('console.log("ok");');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: f.root })
        .toString()
        .trim();
    const before = git('rev-parse', 'HEAD');
    const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
      f.input,
      cancellation().signal,
    );
    git('commit', '-q', '--allow-empty', '-m', 'next');
    expect(git('rev-parse', 'HEAD')).not.toBe(before);
    expect(report).toMatchObject({ tree: f.input.tree, sourceHead: before });
  });
  it.skipIf(process.platform !== 'linux').each([
    [false, undefined],
    [true, undefined],
    [true, 'background'],
  ] as const)(
    'namespace cleanup owns detached descendants (cancel=%s, priority=%s)',
    async (cancelled, priority) => {
      const f = fixture(
        `import {spawn} from 'node:child_process'; spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}).unref(); console.log('READY'); ${cancelled ? 'setInterval(()=>{},1000);' : ''}`,
      );
      const cancel = cancellation();
      const runner = new VerificationRunner({
        clock: f.clock,
        timers: systemTimers,
        spawn: (...args: Parameters<typeof spawn>) => {
          const child = (spawnOwnedProcess as typeof spawn)(...args);
          if (cancelled) child.stdout?.on('data', () => cancel.cancel());
          return child;
        },
      });
      const report = await runner.run(
        { ...f.input, priority, isolation: 'linux-bwrap' },
        cancel.signal,
      );
      expect(report, report.output.text).toMatchObject({
        state: cancelled ? 'cancelled' : 'completed',
        verdict: cancelled ? 'not_evaluated' : 'pass',
        cleanupConfirmed: true,
      });
      expect(existsSync(join(f.input.copyRoot, f.input.verificationId))).toBe(false);
    },
  );
  it.skipIf(process.platform !== 'linux')(
    'sandbox exec failures are inconclusive even after the namespace started',
    async () => {
      const f = fixture('');
      const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
        {
          ...f.input,
          isolation: 'linux-bwrap',
          beforeLaunch: async (directory) => join(directory, 'a.txt'),
        },
        cancellation().signal,
      );
      expect(report).toMatchObject({
        state: 'error',
        verdict: 'inconclusive',
        reason: 'isolation_unconfirmed',
        cleanupConfirmed: true,
      });
      expect(report.isolation).toBeUndefined();
    },
  );
  it.skipIf(process.platform !== 'linux')(
    'isolated snapshot checkout and status never execute repository filters on the host',
    async () => {
      const f = fixture(
        "import fs from 'node:fs'; if(fs.readFileSync('a.txt','utf8') !== 'original') process.exit(1);",
      );
      const marker = join(f.root, '..', 'filter-ran');
      writeFileSync(join(f.root, '.gitattributes'), '*.txt filter=probe\n');
      execFileSync('git', ['add', '.'], { cwd: f.root });
      f.input.tree = execFileSync('git', ['write-tree'], { cwd: f.root }).toString().trim();
      for (const name of ['clean', 'smudge'])
        execFileSync('git', ['config', `filter.probe.${name}`, `tee '${marker}'`], { cwd: f.root });
      const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
        { ...f.input, isolation: 'linux-bwrap' },
        cancellation().signal,
      );
      expect(existsSync(marker)).toBe(false);
      expect(report, report.output.text).toMatchObject({ verdict: 'pass', targetUnchanged: true });
    },
  );
  it.skipIf(process.platform !== 'linux')(
    'a background check runs at the lowest CPU priority and an ordinary check does not',
    async () => {
      const f = fixture(
        "import {readFileSync} from 'node:fs'; console.log('NICE=' + readFileSync('/proc/self/stat','utf8').split(') ').pop().split(' ')[16]);",
      );
      const runner = new VerificationRunner({ clock: f.clock, timers: systemTimers });
      const niceness = async (priority?: 'background') =>
        /NICE=(-?\d+)/.exec(
          (
            await runner.run(
              {
                ...f.input,
                verificationId: 'check_' + (priority ?? 'plain'),
                ...(priority ? { priority } : {}),
              },
              cancellation().signal,
            )
          ).output.text,
        )?.[1];
      expect(await niceness()).toBe(String(getPriority()));
      expect(await niceness('background')).toBe('19');
    },
  );
  it('exit zero without sandbox attestation is inconclusive', async () => {
    const f = fixture('');
    const report = await new VerificationRunner({
      clock: f.clock,
      timers: systemTimers,
      spawn: ((_exe, _args, options) =>
        spawnOwnedProcess(process.execPath, ['-e', ''], options)) as typeof spawn,
    }).run({ ...f.input, isolation: 'linux-bwrap' }, cancellation().signal);
    expect(report).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      reason: 'isolation_unconfirmed',
    });
    expect(report.isolation).toBeUndefined();
    expect(report.preparationRefusal).toBeUndefined();
  });
  it.skipIf(process.platform !== 'linux')(
    'isolated checks cannot read the host, Git administration or inherited secrets',
    async () => {
      const f = fixture('');
      vi.stubEnv('CORRAL_CHECK_SECRET', 'fixture-secret');
      const privateFile = join(f.input.copyRoot, '..', 'private.txt');
      writeFileSync(privateFile, 'host-only');
      writeFileSync(
        join(f.root, 'check.mjs'),
        `
      import assert from 'node:assert/strict';
      import {execFileSync} from 'node:child_process';
      import fs from 'node:fs';
      import os from 'node:os';
      assert.equal(fs.existsSync(${JSON.stringify(privateFile)}), false);
      assert.equal(fs.existsSync(${JSON.stringify(join(f.root, '.git'))}), false);
      try { assert.equal(fs.readFileSync('.git', 'utf8'), ''); } catch (error) { assert.equal(error.code, 'EACCES'); }
      assert.equal(process.env.CORRAL_CHECK_SECRET, undefined);
      assert.equal(execFileSync('node', ['-p', 'process.version'], {encoding:'utf8'}).trim(), process.version);
      assert.ok(Object.values(os.networkInterfaces()).flat().every((nic) => nic.internal));
      console.log('isolated fixture passed');
    `,
      );
      execFileSync('git', ['add', '.'], { cwd: f.root });
      f.input.tree = execFileSync('git', ['write-tree'], { cwd: f.root }).toString().trim();
      const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
        { ...f.input, isolation: 'linux-bwrap' },
        cancellation().signal,
      );
      expect(report, report.output.text).toMatchObject({
        state: 'completed',
        verdict: 'pass',
        isolation: 'linux-bwrap',
        cleanupConfirmed: true,
        targetUnchanged: true,
      });
      expect(report.output.text).toContain('isolated fixture passed');
      expect(readFileSync(privateFile, 'utf8')).toBe('host-only');
    },
  );
  it('a failed sandbox launch never falls back to the registered host command', async () => {
    const f = fixture('');
    const launched: string[] = [];
    const report = await new VerificationRunner({
      clock: f.clock,
      timers: systemTimers,
      spawn: ((executable: string) => {
        launched.push(executable);
        throw new Error('sandbox unavailable');
      }) as typeof spawn,
    }).run({ ...f.input, isolation: 'linux-bwrap' }, cancellation().signal);
    expect(report).toMatchObject({ state: 'error', verdict: 'inconclusive' });
    expect(launched).toEqual(process.platform === 'linux' ? ['/usr/bin/bwrap'] : []);
  });
  it.skipIf(process.platform !== 'linux').each(['bad interpreter', 'missing', 'not executable'])(
    'reports a startup failure at either priority when ./check cannot start (%s)',
    async (problem) => {
      const f = fixture('');
      if (problem !== 'missing') {
        writeFileSync(
          join(f.root, 'check'),
          problem === 'bad interpreter' ? '#!/nonexistent/corral-interpreter\n' : '#!/bin/sh\n',
          { mode: problem === 'not executable' ? 0o644 : 0o755 },
        );
        execFileSync('git', ['add', 'check'], { cwd: f.root });
        f.input.tree = execFileSync('git', ['write-tree'], { cwd: f.root }).toString().trim();
      }
      const runner = new VerificationRunner({ clock: f.clock, timers: systemTimers });
      for (const priority of [undefined, 'background'] as const) {
        const onSpawn = vi.fn();
        const report = await runner.run(
          { ...f.input, priority, command: { ...f.input.command, argv: ['./check'] }, onSpawn },
          cancellation().signal,
        );
        expect(report).toMatchObject({
          state: 'error',
          verdict: 'inconclusive',
          reason: 'start_failed',
          cleanupConfirmed: true,
        });
        expect(onSpawn).not.toHaveBeenCalled();
      }
    },
  );
  it.each([undefined, 'background'] as const)(
    'keeps a real failure even when it prints module not found and exits 127 (priority=%s)',
    async (priority) => {
      const f = fixture("console.error('module not found'); process.exit(127)");
      const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
        { ...f.input, priority },
        cancellation().signal,
      );
      expect(report).toMatchObject({ state: 'completed', verdict: 'fail', exitCode: 127 });
      expect(report.output.text).toContain('module not found');
      expect(report.reason).toBeUndefined();
    },
  );
  it.skipIf(process.platform === 'win32')(
    'distinguishes a signal from a test failure',
    async () => {
      const f = fixture("process.kill(process.pid, 'SIGTERM')");
      const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
        f.input,
        cancellation().signal,
      );
      expect(report).toMatchObject({
        state: 'error',
        verdict: 'inconclusive',
        reason: 'signal',
        signal: 'SIGTERM',
      });
    },
  );
  it('a check that changes its own candidate cannot establish a pass', async () => {
    const f = fixture(
      "import fs from 'node:fs'; fs.writeFileSync('a.txt','changed during verification'); console.log('modified a.txt');",
    );
    const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
      f.input,
      cancellation().signal,
    );
    expect(report).toMatchObject({
      state: 'completed',
      verdict: 'inconclusive',
      reason: 'target_changed',
      targetUnchanged: false,
    });
    expect(report.output.text).toContain('modified a.txt');
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('original');
  });
  it('a cancelled duplicate cannot remove a directory owned by a different invocation', async () => {
    const f = fixture('');
    const existing = join(f.input.copyRoot, f.input.verificationId);
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, 'keep.txt'), 'keep');
    const cancel = cancellation();
    cancel.cancel();
    await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
      f.input,
      cancel.signal,
    );
    expect(readFileSync(join(existing, 'keep.txt'), 'utf8')).toBe('keep');
  });
  it('executes the captured tree in a separate copy, preserving owner and injected duration', async () => {
    const f = fixture(`import fs from 'node:fs'; console.log(fs.readFileSync('a.txt','utf8'));`);
    writeFileSync(join(f.root, 'a.txt'), 'changed after capture');
    const updates: string[] = [];
    const runner = new VerificationRunner({
      clock: f.clock,
      timers: systemTimers,
      spawn: (...args: Parameters<typeof spawn>) => {
        f.clock.advance(250.75);
        return (spawnOwnedProcess as typeof spawn)(...args);
      },
    });
    const report = await runner.run(f.input, cancellation().signal, (r) => updates.push(r.state));
    expect(report).toMatchObject({
      owner: f.input.owner,
      tree: f.input.tree,
      state: 'completed',
      verdict: 'pass',
      exitCode: 0,
      durationMs: 251,
      cleanupConfirmed: true,
    });
    expect(report.output.text).toContain('original');
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('changed after capture');
    expect(updates).toEqual(['queued', 'running', 'completed']);
    expect(existsSync(join(f.input.copyRoot, f.input.verificationId))).toBe(false);
  });

  it('spawn failure is recorded once and never becomes an ordinary failed check', async () => {
    const f = fixture('');
    f.input.command.argv = ['/nonexistent/corral-test-command'];
    const updates: string[] = [];
    const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
      f.input,
      cancellation().signal,
      (r) => updates.push(r.state),
    );
    expect(report).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      reason: 'start_failed',
      cleanupConfirmed: true,
    });
    expect(updates.filter((s) => s === 'error')).toHaveLength(1);
    expect(report.output.text).not.toContain('/nonexistent');
  });

  it('cancellation stops the process group, closes once and never reports a pass', async () => {
    const f = fixture(
      `import {spawn} from 'node:child_process'; const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'], {stdio:'ignore'}); console.log('READY:'+child.pid); setInterval(()=>{},1000);`,
    );
    const cancel = cancellation();
    let descendant = 0;
    const runner = new VerificationRunner({
      clock: f.clock,
      timers: systemTimers,
      spawn: (...args: Parameters<typeof spawn>) => {
        const child = (spawnOwnedProcess as typeof spawn)(...args);
        child.stdout?.on('data', (chunk) => {
          const match = /READY:(\d+)/.exec(String(chunk));
          if (match) {
            descendant = Number(match[1]);
            cancel.cancel();
          }
        });
        return child;
      },
    });
    const report = await runner.run(f.input, cancel.signal);
    expect(descendant).toBeGreaterThan(0);
    expect(report).toMatchObject({ state: 'cancelled', verdict: 'not_evaluated' });
    expect(report.cleanupConfirmed).toBe(true);
    if (process.platform === 'win32') {
      expect(() => process.kill(descendant, 0)).toThrow();
    }
    // A killed orphan may remain as a zombie until init reaps it; it cannot keep writing.
    const state = (() => {
      try {
        return readFileSync(`/proc/${descendant}/stat`, 'utf8').split(' ')[2];
      } catch {
        return 'gone';
      }
    })();
    expect(['gone', 'Z']).toContain(state);
  });

  it('times out with an inconclusive verdict and skips an already cancelled invocation', async () => {
    const f = fixture('setInterval(()=>{},1000);');
    f.input.command.timeoutMs = 1000;
    const runner = new VerificationRunner({ clock: f.clock, timers: systemTimers });
    expect(await runner.run(f.input, cancellation().signal)).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      reason: 'timed_out',
      timedOut: true,
      cleanupConfirmed: true,
    });
    const cancel = cancellation();
    cancel.cancel();
    expect(
      await runner.run({ ...f.input, verificationId: 'check_2' }, cancel.signal),
    ).toMatchObject({ state: 'cancelled', verdict: 'not_evaluated' });
    expect(existsSync(join(f.input.copyRoot, 'check_2'))).toBe(false);
  });

  it('bounds and redacts fragmented output without losing the head and tail', async () => {
    const f = fixture(
      `process.stdout.write('first\\nAuthorization: Bear'); setTimeout(()=> {process.stdout.write('er sk-sensitivecredential1234\\n'+process.cwd()+'\\n'+'x'.repeat(200000)+'\\nlast\\n');},20);`,
    );
    const report = await new VerificationRunner({ clock: f.clock, timers: systemTimers }).run(
      f.input,
      cancellation().signal,
    );
    expect(report.output.text).toContain('first');
    expect(report.output.text).toContain('last');
    expect(report.output.text).not.toContain('sensitivecredential');
    expect(report.output.text).not.toContain(f.input.copyRoot);
    expect(report.output.bytes).toBeGreaterThan(200000);
    expect(report.output.truncated).toBe(true);
    expect(Buffer.byteLength(report.output.text)).toBeLessThanOrEqual(65536);
    expect(report.output.hash).toMatch(/^[a-f0-9]{64}$/);
  });
});

function frozenFixture() {
  const f = fixture("import value from 'fixture-local'; console.log(value)");
  writeWorkspace(f.root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: f.root }).toString().trim();
  const capture = () => {
    git('add', '.');
    return git('write-tree');
  };
  const command = { ...f.input.command, preparation: 'pnpm_frozen' as const };
  const input = {
    ...f.input,
    command,
    tree: capture(),
    beforeLaunch: (dir: string) => checkLaunchFingerprint(dir, 1, command),
  };
  return { ...f, input, capture };
}

describe('frozen preparation', { timeout: 25000 }, () => {
  it('runs the installed pnpm offline with a private store, no scripts and a single admission', async () => {
    vi.stubEnv('NPM_TOKEN', 'sensitive-credential');
    vi.stubEnv('SSH_AUTH_SOCK', 'secret-socket');
    const { input, clock, root } = frozenFixture();
    const phases: string[] = [];
    let diagnostics = '';
    let home = '';
    const runner = new VerificationRunner({
      clock,
      timers: systemTimers,
      spawn: (...args: Parameters<typeof spawn>) => {
        const [file, argv, opts] = args;
        if (phases.at(-1) === 'running') {
          expect(argv.slice(0, 5)).toEqual([
            'install',
            '--frozen-lockfile',
            '--ignore-scripts',
            '--ignore-pnpmfile',
            '--no-runtime',
          ]);
          expect(opts.shell).toBe(false);
          expect(opts.env).toMatchObject({
            CI: '1',
            PNPM_CONFIG_PACKAGE_IMPORT_METHOD: 'copy',
            PNPM_CONFIG_PM_ON_FAIL: 'error',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_TERMINAL_PROMPT: '0',
          });
          expect(opts.env).not.toHaveProperty('SSH_AUTH_SOCK');
          expect(opts.env).not.toHaveProperty('NPM_TOKEN');
          home = opts.env!.HOME!;
          expect(home).not.toBe(process.env.HOME);
          expect(home.startsWith(String(opts.cwd) + '/')).toBe(false);
          expect(argv.slice(5)).toEqual([
            '--store-dir',
            join(home, 'store'),
            '--state-dir',
            join(home, 'state'),
            '--npmrc-auth-file',
            join(home, 'npmrc'),
          ]);
          expect(readFileSync(join(home, 'npmrc'), 'utf8')).toBe('');
          expect(file).not.toContain('corepack/dist');
          opts.env!.PNPM_CONFIG_OFFLINE = 'true';
          clock.advance(155);
        }
        phases.push('spawn');
        return (spawnOwnedProcess as typeof spawn)(...args);
      },
    });
    const report = await runner.run(
      {
        ...input,
        authorizeDispatch: () => phases.push('grant'),
        onSpawn: () => phases.push('check'),
        onPreparationOutput: (out) => {
          diagnostics = out.text;
        },
      },
      cancellation().signal,
      (r) => {
        if (r.preparation) phases.push(r.preparation.state!);
      },
    );
    expect(report, diagnostics).toMatchObject({
      state: 'completed',
      verdict: 'pass',
      cleanupConfirmed: true,
      targetUnchanged: true,
      preparation: {
        method: 'pnpm_frozen',
        state: 'succeeded',
        durationMs: 155,
        inputDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(phases).toEqual([
      'grant',
      'running',
      'spawn',
      'succeeded',
      'spawn',
      'check',
      'succeeded',
    ]);
    expect(report.output.text.trim()).toBe('loaded');
    expect(diagnostics).toContain('pnpm');
    expect(JSON.stringify(report)).not.toContain('Lockfile is up to date');
    expect(existsSync(join(root, 'node_modules'))).toBe(false);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(join(input.copyRoot, input.verificationId))).toBe(false);
  });

  it('never admits or launches incompatible isolation or a refused grant', async () => {
    const { input, clock } = frozenFixture();
    const spawn = vi.fn(() => {
      throw Error('unexpected spawn');
    });
    const runner = new VerificationRunner({ clock, timers: systemTimers, spawn });
    const authorizeDispatch = vi.fn(() => {
      throw Error('not authorized');
    });
    const reports: VerificationReport[] = [];
    const report = await runner.run(
      { ...input, isolation: 'linux-bwrap', authorizeDispatch },
      cancellation().signal,
      (record) => reports.push(VerificationReport.parse(JSON.parse(JSON.stringify(record)))),
    );
    expect(report).toMatchObject({
      state: 'error',
      reason: 'isolation_unconfirmed',
      preparationRefusal: 'preparation_isolation_unsupported',
      exitCode: null,
      verdict: 'inconclusive',
    });
    expect(reports.map((record) => record.state)).toEqual(['queued', 'error']);
    expect(reports.at(-1)).toEqual(report);
    expect(report.isolation).toBeUndefined();
    expect(report.preparation).toBeUndefined();
    expect(authorizeDispatch).not.toHaveBeenCalled();
    await expect(
      runner.run({ ...input, authorizeDispatch }, cancellation().signal),
    ).rejects.toMatchObject({ reason: 'check_not_started' });
    expect(authorizeDispatch).toHaveBeenCalledOnce();
    expect(spawn).not.toHaveBeenCalled();
  });
  it('refuses an unavailable exact runtime without bootstrapping a package manager', async () => {
    const { root, clock, input, capture } = frozenFixture();
    for (const file of ['package.json', 'pnpm-lock.yaml'] as const)
      writeFileSync(
        join(root, file),
        workspaceFiles[file].replaceAll(packageManager.slice('pnpm@'.length), '12.9999.9999'),
      );
    const tree = capture();
    await expect(input.beforeLaunch(root)).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
      reason: 'runtime_unavailable',
    });
    const spawn = vi.fn(() => {
      throw Error('unexpected launch');
    });
    const runner = new VerificationRunner({ clock, timers: systemTimers, spawn });
    const report = await runner.run({ ...input, tree }, cancellation().signal);
    expect(report).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      reason: 'runtime_unavailable',
      cleanupConfirmed: true,
    });
    expect(report.preparation).toBeUndefined();
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each(['failure', 'tracked', 'untracked', 'lock', 'head', 'cancel', 'timeout'] as const)(
    'does not start a check after installation %s',
    async (mode) => {
      const { input, clock } = frozenFixture();
      const cancel = cancellation();
      const action = {
        failure: 'process.exit(23)',
        tracked: "fs.writeFileSync('a.txt','changed')",
        untracked: "fs.writeFileSync('unexpected','new')",
        lock: "fs.appendFileSync('pnpm-lock.yaml','# edited')",
        head: "require('child_process').execFileSync('git',['-c','user.name=x','-c','user.email=x@x','commit','--allow-empty','-qm','changed'])",
        cancel: 'setInterval(()=>{},1000)',
        timeout: 'setInterval(()=>{},1000)',
      }[mode];
      const grant = vi.fn();
      const check = vi.fn();
      let diagnostic = '';
      const runner = new VerificationRunner({
        clock,
        timers: {
          after: (ms, fn) => systemTimers.after(mode === 'timeout' && ms === 300000 ? 150 : ms, fn),
        },
        spawn: (...args: Parameters<typeof spawn>) => {
          const [, argv, opts] = args;
          const child = spawnOwnedProcess(
            process.execPath,
            [
              '-e',
              `const fs=require('fs');console.log('private-install',process.cwd(),process.env.HOME,process.argv[1],'Authorization: Bearer sk-sensitivecredential1234');${action}`,
              argv[6]!,
            ],
            opts,
          );
          if (mode === 'cancel') child.stdout?.once('data', () => cancel.cancel());
          return child;
        },
      });
      const result = await runner.run(
        {
          ...input,
          authorizeDispatch: grant,
          onSpawn: check,
          onPreparationOutput: (out) => {
            diagnostic = out.text;
          },
        },
        cancel.signal,
      );
      expect(grant).toHaveBeenCalledOnce();
      expect(check).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        state: mode === 'cancel' ? 'cancelled' : 'error',
        verdict: mode === 'cancel' ? 'not_evaluated' : 'inconclusive',
        cleanupConfirmed: true,
        exitCode: null,
        output: { text: '', bytes: 0 },
        preparation: { state: mode === 'cancel' ? 'cancelled' : 'failed' },
      });
      if (mode !== 'cancel')
        expect(result.reason).toBe(
          mode === 'failure'
            ? 'setup_failed'
            : mode === 'timeout'
              ? 'timed_out'
              : 'setup_changed_tree',
        );
      if (mode !== 'timeout') expect(diagnostic).toContain('private-install');
      expect(diagnostic).not.toContain(input.copyRoot);
      expect(diagnostic).not.toContain('sensitivecredential');
      expect(JSON.stringify(result)).not.toContain('private-install');
    },
  );
  it('hashes pinned manifests, config and patches separately from the comparison policy', async () => {
    const { root, input, capture } = frozenFixture();
    symlinkSync('/elsewhere', join(root, 'unrelated'));
    writeFileSync(join(root, 'fix.patch'), 'v1');
    writeFileSync(
      join(root, 'pnpm-workspace.yaml'),
      workspaceFiles['pnpm-workspace.yaml'] + 'patchedDependencies: {foo: fix.patch}\n',
    );
    const tree = capture();
    const pinned = () => treeLaunchFingerprint(root, tree, 1, input.command);
    const first = await pinned();
    expect(first).toMatchObject({
      preparation: { method: 'pnpm_frozen', timeoutMs: 300000, inputDigest: expect.any(String) },
    });
    expect(await input.beforeLaunch(root)).toMatchObject(first);
    let previous = first;
    for (const file of ['fix.patch', 'packages/local/package.json', 'pnpm-lock.yaml', '.npmrc']) {
      appendFileSync(join(root, file), file === '.npmrc' ? '# example' : '\n');
      const next = await input.beforeLaunch(root);
      expect(next.fingerprint).not.toBe(previous.fingerprint);
      expect(next.preparation?.inputDigest).not.toBe(previous.preparation?.inputDigest);
      expect(next.comparisonFingerprint).toBe(first.comparisonFingerprint);
      previous = next;
    }
    expect(await pinned()).toEqual(first);
    expect((await checkLaunchFingerprint(root, 2, input.command)).comparisonFingerprint).toBe(
      first.comparisonFingerprint,
    );
    const { preparation: _, ...plain } = input.command;
    expect((await checkLaunchFingerprint(root, 1, plain)).comparisonFingerprint).not.toBe(
      first.comparisonFingerprint,
    );
  });
  it.each([
    ['.npmrc', '//registry.npmjs.org/:_authToken=private'],
    ['pnpm-workspace.yaml', 'storeDir: /outside'],
    ['pnpm-workspace.yaml', 'pnpmfile: hooks.cjs'],
    ['pnpm-workspace.yaml', 'patchedDependencies: {foo: ../escape.patch}'],
    ['pnpm-workspace.yaml', 'packages: ["../outside/*"]'],
    ['package.json', JSON.stringify({ packageManager: 'pnpm@12.9999.9999' })],
    ['package.json', JSON.stringify({ packageManager, dependencies: { a: 'file:../outside' } })],
    ['pnpm-lock.yaml', 'packages: {foo: {resolution: {directory: ../outside, type: directory}}}'],
  ])('rejects unsafe or unavailable input %s %s', async (file, value) => {
    const { root, input } = frozenFixture();
    writeFileSync(join(root, file), value);
    await expect(input.beforeLaunch(root)).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  });
  it('rejects untracked locks, links in install paths and redirected workspace manifests', async () => {
    const { root, input } = frozenFixture();
    execFileSync('git', ['rm', '--cached', '-f', 'pnpm-lock.yaml'], { cwd: root });
    await expect(input.beforeLaunch(root)).rejects.toThrow();
    execFileSync('git', ['add', 'pnpm-lock.yaml'], { cwd: root });
    symlinkSync(tmpdir(), join(root, 'node_modules'));
    await expect(input.beforeLaunch(root)).rejects.toThrow();
    rmSync(join(root, 'node_modules'));
    const path = join(root, 'packages/local/package.json');
    rmSync(path);
    symlinkSync(join(root, 'package.json'), path);
    await expect(input.beforeLaunch(root)).rejects.toThrow();
  });
});

it('refuses a changed preparation input even if Git suppresses the lockfile status', async () => {
  const { clock, input } = frozenFixture();
  const runner = new VerificationRunner({
    clock,
    timers: systemTimers,
    spawn: ((_file, _args, options) =>
      spawnOwnedProcess(
        process.execPath,
        [
          '-e',
          `require('child_process').execFileSync('git',['update-index','--assume-unchanged','pnpm-lock.yaml']);require('fs').appendFileSync('pnpm-lock.yaml','#changed')`,
        ],
        options,
      )) as typeof spawn,
  });
  const check = vi.fn();
  const report = await runner.run({ ...input, onSpawn: check }, cancellation().signal);
  expect(report).toMatchObject({
    state: 'error',
    reason: 'setup_changed_tree',
    preparation: { state: 'failed' },
  });
  expect(check).not.toHaveBeenCalled();
});

it('does not retain preparation evidence for a process that could not start', async () => {
  const { clock, input } = frozenFixture();
  const runner = new VerificationRunner({
    clock,
    timers: systemTimers,
    spawn: () => {
      throw new Error('spawn error');
    },
  });
  const diagnostics = vi.fn();
  const report = await runner.run(
    { ...input, onPreparationOutput: diagnostics },
    cancellation().signal,
  );
  expect(report).toMatchObject({ state: 'error', verdict: 'inconclusive', cleanupConfirmed: true });
  expect(report.preparation).toBeUndefined();
  expect(diagnostics).not.toHaveBeenCalled();
});

it('retains only the last 64 bounded redacted diagnostics and clears one session independently', () => {
  const cache = new PreparationDiagnostics();
  const output = new CheckOutput(['/private/store', '/private/tool']);
  output.add('stdout', Buffer.from('first /private/store Authorization: Bea'));
  output.add(
    'stdout',
    Buffer.from('rer sk-sensitivecredential1234\n' + 'line\n'.repeat(12000) + 'last /private/tool'),
  );
  const redacted = output.finish();
  for (let n = 0; n < 64; n++) cache.retain(n === 0 ? 'first' : 'second', 'item_' + n, redacted);
  expect(cache.read('second', 'item_0')).toEqual({ available: false });
  expect(cache.read('first', 'item_0')).toEqual({
    available: true,
    text: redacted.text,
    truncated: true,
  });
  cache.retain('second', 'item_64', redacted);
  expect(cache.read('second', 'item_1')).toEqual({ available: false });
  const first = cache.read('first', 'item_0');
  expect(first.available).toBe(true);
  expect(JSON.stringify(first)).not.toMatch(/sensitivecredential|private\/store|private\/tool/);
  cache.clear('first');
  expect(cache.read('first', 'item_0')).toEqual({ available: false });
  expect(cache.read('second', 'item_64').available).toBe(true);
  cache.clear();
  expect(cache.read('second', 'item_64')).toEqual({ available: false });
});
