import type { ChildProcess, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  type CheckPlan,
  type Clock,
  Identifier,
  RegisteredCheck,
  type Scheduler,
  type VerificationOwner,
  type VerificationReason,
  VerificationReport,
} from '@corral/contracts';
import { type ToolCancellation, ToolExecutionError, ToolRefusal } from '@corral/core';
import {
  HostProcessCapacityError,
  spawnBackgroundProcess,
  spawnOwnedProcess,
} from '../processes/owned-process.ts';
import { checkNamespaceGone, isolatedCheckLaunch } from './check-isolation.ts';
import { CheckOutput } from './check-output.ts';
import {
  PreparationRefusal,
  PreparationRuntimeUnavailable,
  preparationInputs,
  privateInstallation,
} from './check-preparation.ts';
import { lowerBackgroundPriority } from './check-priority.ts';
import { checkGitEnvironment, git, gitText } from './git.ts';
import { ExecutableMissing } from './launch-fingerprint.ts';
import { killProcessGroup, processGroupGone } from './process-group.ts';

export interface VerificationInput {
  isolation?: 'linux-bwrap';
  priority?: 'background';
  verificationId: string;
  owner: VerificationOwner;
  sessionId: string;
  sourceDirectory: string;
  copyRoot: string;
  tree: string;
  configRevision: number;
  fingerprint: string;
  command: RegisteredCheck;
  authorizeDispatch?: () => void;
  onSpawn?: (executable: string) => void;
  onReservation?: (reserved: boolean) => void;
  onPreparationOutput?: (output: Pick<VerificationReport['output'], 'text' | 'truncated'>) => void;
  beforeDispatch?: () => Promise<void>;
  verifyContent?: (directory: string) => void;
  cleanupSnapshot?: () => Promise<void>;
  beforeLaunch?: (directory: string) => Promise<
    | string
    | {
        executable: string;
        comparisonFingerprint: string;
        preparation?: CheckPlan['preparation'];
        installer?: string;
      }
    | undefined
  >;
}

export function queuedVerification(input: VerificationInput, startedAt: string) {
  return VerificationReport.parse({
    verificationId: input.verificationId,
    owner: input.owner,
    sessionId: input.sessionId,
    commandId: input.command.id,
    configRevision: input.configRevision,
    fingerprint: input.fingerprint,
    tree: input.tree,
    state: 'queued',
    verdict: 'not_evaluated',
    exitCode: null,
    signal: null,
    timedOut: false,
    cleanupConfirmed: false,
    durationMs: 0,
    startedAt,
    endedAt: null,
    output: { text: '', bytes: 0, hash: '0'.repeat(64), truncated: false },
  });
}

export function disposableTreeCommit(
  directory: string,
  tree: string,
  startedAt: string,
  env: Record<string, string>,
) {
  return gitText(directory, ['commit-tree', tree, '-m', 'Corral verification snapshot'], {
    ...env,
    GIT_AUTHOR_NAME: 'Corral',
    GIT_AUTHOR_EMAIL: 'corral@localhost',
    GIT_COMMITTER_NAME: 'Corral',
    GIT_COMMITTER_EMAIL: 'corral@localhost',
    GIT_AUTHOR_DATE: startedAt,
    GIT_COMMITTER_DATE: startedAt,
  });
}

/** One check owns its immutable Git copy and child process group until cleanup completes. */
export class VerificationRunner {
  private readonly clock: Clock;
  private readonly timers: Scheduler;
  private readonly spawn: (...args: Parameters<typeof spawn>) => ChildProcess;
  constructor(options: {
    clock: Clock;
    timers: Scheduler;
    slots?: 'background';
    spawn?: (...args: Parameters<typeof spawn>) => ChildProcess;
  }) {
    this.clock = options.clock;
    this.timers = options.timers;
    this.spawn =
      options.spawn ??
      ((options.slots === 'background'
        ? spawnBackgroundProcess
        : spawnOwnedProcess) as typeof spawn);
  }

  async run(
    input: VerificationInput,
    cancellation: ToolCancellation,
    update: (report: VerificationReport) => void = () => {},
  ): Promise<VerificationReport> {
    const command = RegisteredCheck.parse(input.command);
    const id = Identifier.parse(input.verificationId);
    const start = this.clock.monotonicMs();
    const directory = join(resolve(input.copyRoot), id);
    let home: string | undefined;
    const output = new CheckOutput([directory, input.sourceDirectory, input.copyRoot]);
    const startedAt = this.clock.nowIso();
    let report = queuedVerification(input, startedAt);
    update(report);
    let checkEnv: Record<string, string> = {};
    let sandboxPid: number | undefined;
    let sandboxNamespace: number | undefined;
    let sandboxExit: number | undefined;
    let copied = false;
    let spawned = false;
    let executable = command.argv[0] as string;
    let admitted = false;
    let startError: ToolExecutionError | undefined;
    let processClosed = true;
    let groupGone = true;
    let failure: VerificationReason = 'start_failed';
    const runPhase = async (
      direct: { executable: string; args: string[] },
      env: NodeJS.ProcessEnv,
      timeoutMs: number,
      output: CheckOutput,
      preparing: boolean,
    ) => {
      const outcome = await new Promise<{
        code: number | null;
        signal: string | null;
        failed: boolean;
        cancelled: boolean;
        timedOut: boolean;
        closed: boolean;
        pid?: number;
      }>((resolveOutcome) => {
        let child: ChildProcess | undefined;
        let failed = false,
          cancelled = false,
          timedOut = false,
          finished = false;
        let cancelDeadline = () => {};
        let cancelCleanup = () => {};
        let off = () => {};
        const kill = () => {
          if (child) killProcessGroup(child);
        };
        const finish = (code: number | null, signal: string | null, closed: boolean) => {
          if (finished) return;
          finished = true;
          cancelDeadline();
          cancelCleanup();
          off();
          kill();
          resolveOutcome({
            code,
            signal,
            failed,
            cancelled,
            timedOut,
            closed,
            ...(child?.pid ? { pid: child.pid } : {}),
          });
        };
        const stop = (timeout: boolean) => {
          if (finished) return;
          if (timeout) timedOut = true;
          else cancelled = true;
          kill();
          cancelCleanup();
          cancelCleanup = this.timers.after(8000, () => finish(null, null, false));
        };
        try {
          if (cancellation.aborted) {
            cancelled = true;
            finish(null, null, true);
            return;
          }
          child = this.spawn(direct.executable, direct.args, {
            cwd: directory,
            shell: false,
            detached: process.platform !== 'win32',
            stdio: input.isolation
              ? ['ignore', 'pipe', 'pipe', 'pipe']
              : ['ignore', 'pipe', 'pipe'],
            env,
          });
          if (child.pid && input.priority === 'background') lowerBackgroundPriority(child.pid);
          if (input.isolation) {
            let info = '';
            child.stdio[3]?.on('data', (chunk: Buffer) => {
              info = (info + chunk.toString()).slice(0, 4096);
              while (info.includes('\n')) {
                const newline = info.indexOf('\n');
                const line = info.slice(0, newline);
                info = info.slice(newline + 1);
                try {
                  const value = JSON.parse(line);
                  if (
                    Number.isSafeInteger(value['child-pid']) &&
                    value['child-pid'] > 0 &&
                    Number.isSafeInteger(value['pid-namespace'])
                  ) {
                    sandboxPid = value['child-pid'];
                    sandboxNamespace = value['pid-namespace'];
                  }
                  if (
                    sandboxPid &&
                    Number.isSafeInteger(value['exit-code']) &&
                    value['exit-code'] >= 0 &&
                    value['exit-code'] < 128
                  ) {
                    sandboxExit = value['exit-code'];
                    report = { ...report, isolation: input.isolation };
                  }
                } catch {
                  /* Missing terminal attestation cannot produce a usable check. */
                }
              }
            });
          }
          child.stdout?.on('data', (chunk: Buffer) => output.add('stdout', chunk));
          child.stderr?.on('data', (chunk: Buffer) => output.add('stderr', chunk));
          child.once('error', () => {
            failed = true;
          });
          // Descendants can retain stdio after the leader exits; stop them before waiting for close.
          child.once('exit', kill);
          child.once('close', (code, signal) => finish(code, signal, true));
          off = cancellation.onCancel(() => stop(false));
          cancelDeadline = this.timers.after(timeoutMs, () => stop(true));
          if (child.pid) {
            input.onReservation?.(true);
            if (!preparing) {
              spawned = true;
              input.onSpawn?.(executable);
            }
          }
          if (cancellation.aborted) stop(false);
        } catch (error) {
          failed = true;
          if (error instanceof HostProcessCapacityError) {
            startError = new ToolExecutionError('check_capacity', 'RESOURCE_CAPACITY');
            output.add('stderr', Buffer.from(error.message));
          } else if (error instanceof ToolRefusal)
            startError = new ToolExecutionError('check_not_started', error.code);
          if (child?.pid) {
            kill();
            cancelCleanup = this.timers.after(8000, () => finish(null, null, false));
          } else finish(null, null, true);
        }
      });
      processClosed = outcome.closed;
      groupGone = !outcome.pid || (await processGroupGone(outcome.pid, this.timers));
      if (input.isolation && outcome.pid)
        groupGone =
          groupGone &&
          !!sandboxPid &&
          sandboxNamespace !== undefined &&
          (await checkNamespaceGone(sandboxPid, sandboxNamespace, this.timers));

      if (outcome.pid && groupGone) input.onReservation?.(false);
      return outcome;
    };
    const ensureActive = () => {
      if (cancellation.aborted)
        throw new ToolRefusal('TARGET_TERMINAL', 'Verification was cancelled.');
    };
    let preparationStart = 0;
    const finishPreparation = (state: 'succeeded' | 'failed' | 'cancelled') => {
      if (report.preparation?.state === 'running')
        report = {
          ...report,
          preparation: {
            ...report.preparation,
            state,
            durationMs: Math.max(0, Math.round(this.clock.monotonicMs() - preparationStart)),
          },
        };
    };
    try {
      ensureActive();
      if (input.isolation && command.preparation) {
        failure = 'isolation_unconfirmed';
        const preparationRefusal = 'preparation_isolation_unsupported';
        report = { ...report, preparationRefusal };
        throw new PreparationRefusal(
          preparationRefusal,
          'Frozen installation is unavailable with Linux network isolation.',
        );
      }
      checkEnv = {
        ...(await checkGitEnvironment(input.sourceDirectory)),
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
      };
      const sourceHead = await gitText(
        input.sourceDirectory,
        ['rev-parse', '--verify', 'HEAD^{commit}'],
        checkEnv,
      ).catch(() => null);
      if (sourceHead) report = { ...report, sourceHead };
      await mkdir(input.copyRoot, { recursive: true, mode: 0o700 });
      const commit = await disposableTreeCommit(
        input.sourceDirectory,
        report.tree,
        startedAt,
        checkEnv,
      );
      ensureActive();
      await git(input.sourceDirectory, ['worktree', 'add', '--detach', directory, commit], {
        env: checkEnv,
      });
      copied = true;
      home = await mkdtemp(join(input.copyRoot, `${id}-home-`));
      const unchanged = async () => {
        const head = await gitText(directory, ['rev-parse', 'HEAD', 'HEAD^{tree}'], checkEnv);
        if (head !== commit + '\n' + report.tree) return false;
        return (
          (
            await git(directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
              env: checkEnv,
            })
          ).stdout.length === 0
        );
      };
      failure = 'target_unconfirmed';
      if (!(await unchanged()))
        throw new Error('The verification copy differs from the captured tree.');
      failure = 'start_failed';
      ensureActive();
      const initial = await input.beforeLaunch?.(directory);
      executable = typeof initial === 'object' ? initial.executable : (initial ?? executable);
      if (typeof initial === 'object')
        report = { ...report, comparisonFingerprint: initial.comparisonFingerprint };
      const direct = input.isolation
        ? await isolatedCheckLaunch(directory, executable, command.argv.slice(1))
        : { executable, args: command.argv.slice(1) };
      const preparation = typeof initial === 'object' ? initial.preparation : undefined;
      const installer = typeof initial === 'object' ? initial.installer : undefined;
      if (
        command.preparation &&
        (!preparation || preparation.method !== command.preparation || !installer)
      )
        throw new PreparationRuntimeUnavailable();
      const install =
        command.preparation && installer ? await privateInstallation(home, installer) : undefined;
      await input.beforeDispatch?.();
      ensureActive();
      input.verifyContent?.(directory);
      ensureActive();
      input.authorizeDispatch?.();
      admitted = true;
      ensureActive();
      report = { ...report, state: 'running' };
      if (install && preparation) {
        failure = 'setup_failed';
        preparationStart = this.clock.monotonicMs();
        report = {
          ...report,
          preparation: {
            method: preparation.method,
            inputDigest: preparation.inputDigest,
            state: 'running',
            durationMs: 0,
          },
        };
        update(report);
        const diagnostics = new CheckOutput([
          home,
          join(home, 'store'),
          join(home, 'state'),
          directory,
          input.sourceDirectory,
          input.copyRoot,
          install.executable,
          dirname(install.executable),
          executable,
          process.execPath,
          dirname(process.execPath),
        ]);
        const setup = await runPhase(
          install,
          install.env,
          preparation.timeoutMs,
          diagnostics,
          true,
        );
        if (!setup.pid) {
          const { preparation: _notStarted, ...unstarted } = report;
          report = unstarted;
          failure = 'start_failed';
          throw new Error('The installation process did not start.');
        }
        const { text, truncated } = diagnostics.finish();
        input.onPreparationOutput?.({ text, truncated });
        if (setup.timedOut) {
          failure = 'timed_out';
          report = { ...report, timedOut: true };
        } else if (!processClosed || !groupGone) failure = 'cleanup_unconfirmed';
        if (
          setup.cancelled ||
          setup.timedOut ||
          !processClosed ||
          !groupGone ||
          setup.failed ||
          setup.signal
        )
          throw new Error('Preparation interrupted.');
        ensureActive();
        failure = 'setup_changed_tree';
        if (
          !(await unchanged()) ||
          preparationInputs(directory).inputDigest !== preparation.inputDigest
        ) {
          report = { ...report, targetUnchanged: false };
          throw new Error('Preparation changed the verification copy.');
        }
        failure = 'setup_failed';
        if (setup.code !== 0) throw new Error('Frozen install failed.');
        ensureActive();
        const current = await input.beforeLaunch?.(directory);
        if (
          typeof current !== 'object' ||
          current.preparation?.inputDigest !== preparation.inputDigest ||
          current.installer !== installer ||
          current.executable !== executable ||
          current.comparisonFingerprint !== report.comparisonFingerprint
        )
          throw new Error('Preparation inputs changed.');
        input.verifyContent?.(directory);
        ensureActive();
        finishPreparation('succeeded');
        failure = 'start_failed';
      }
      update(report);
      ensureActive();
      const outcome = await runPhase(
        direct,
        install?.env ?? {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          XDG_CONFIG_HOME: home,
          LANG: 'C.UTF-8',
          CI: '1',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          NPM_CONFIG_USERCONFIG: join(home, 'npmrc'),
          NPM_CONFIG_GLOBALCONFIG: join(home, 'global-npmrc'),
        },
        command.timeoutMs,
        output,
        false,
      );
      const cancelled = outcome.cancelled || cancellation.aborted;
      let reason: VerificationReason | undefined;
      if (outcome.timedOut) reason = 'timed_out';
      else if (outcome.failed) reason = 'start_failed';
      else if (outcome.signal !== null) reason = 'signal';
      else if (
        input.isolation &&
        (report.isolation !== input.isolation || sandboxExit !== outcome.code)
      )
        reason = 'isolation_unconfirmed';
      else if (!processClosed || !groupGone) reason = 'cleanup_unconfirmed';
      report = {
        ...report,
        ...(reason && !cancelled ? { reason } : {}),
        state: cancelled ? 'cancelled' : reason ? 'error' : 'completed',
        verdict: cancelled
          ? 'not_evaluated'
          : reason
            ? 'inconclusive'
            : outcome.code === 0
              ? 'pass'
              : 'fail',
        exitCode: outcome.code,
        signal: outcome.signal,
        timedOut: outcome.timedOut,
      };
      if (processClosed && groupGone && report.state === 'completed') {
        failure = 'target_unconfirmed';
        const targetUnchanged = await unchanged();
        report = {
          ...report,
          targetUnchanged,
          ...(!targetUnchanged ? { reason: 'target_changed' as const } : {}),
          verdict: targetUnchanged ? report.verdict : 'inconclusive',
        };
      }
    } catch (error) {
      finishPreparation(cancellation.aborted ? 'cancelled' : 'failed');
      if (error instanceof ExecutableMissing || error instanceof PreparationRuntimeUnavailable)
        failure = 'runtime_unavailable';
      if (error instanceof ToolRefusal && !admitted)
        startError = new ToolExecutionError('check_not_started', error.code);
      report = {
        ...report,
        ...(!cancellation.aborted ? { reason: failure } : {}),
        state: cancellation.aborted ? 'cancelled' : 'error',
        verdict: cancellation.aborted ? 'not_evaluated' : 'inconclusive',
      };
    } finally {
      if (processClosed && groupGone) {
        try {
          if (input.cleanupSnapshot) await input.cleanupSnapshot();
          else {
            try {
              if (copied)
                await git(input.sourceDirectory, ['worktree', 'remove', '--force', directory], {
                  env: checkEnv,
                });
            } finally {
              if (home) await rm(home, { recursive: true, force: true });
            }
          }
          report = { ...report, cleanupConfirmed: true };
        } catch {
          report = {
            ...report,
            reason: 'cleanup_unconfirmed',
            state: report.state === 'cancelled' ? 'cancelled' : 'error',
            verdict: report.state === 'cancelled' ? 'not_evaluated' : 'inconclusive',
          };
        }
      }
    }
    report = {
      ...report,
      durationMs: Math.max(0, Math.round(this.clock.monotonicMs() - start)),
      endedAt: this.clock.nowIso(),
      output: output.finish(),
    };
    update(report);
    if (
      input.authorizeDispatch &&
      !spawned &&
      (!admitted || !report.preparation) &&
      report.state === 'error' &&
      report.cleanupConfirmed &&
      failure !== 'isolation_unconfirmed'
    )
      throw startError ?? new ToolExecutionError('check_not_started');
    return report;
  }
}
