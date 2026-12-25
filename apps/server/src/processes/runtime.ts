import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandReport, Scheduler } from '@corral/contracts';
import { type OneShotCommandEnvironment, type ToolCancellation, ToolRefusal } from '@corral/core';
import { CheckOutput } from '../files/check-output.ts';
import { killProcessGroup, processGroupGone } from '../files/process-group.ts';
import type { CandidateOutput } from '../preview/candidates.ts';
import { attestProcessConnection } from './connection-owner.ts';
import {
  HostProcessCapacityError,
  ownedProcessStarted,
  spawnOwnedProcess,
} from './owned-process.ts';
import { commandEnvironment, type ShellCommand } from './shells.ts';

export type CommandOwner = {
  hostId: string;
  sessionId: string;
  runId: string;
  executionId: string;
  attemptNo: number;
  effectId: string;
};
/** A development task a person started; its receipt is a workbench operation. */
export type UserTaskOwner = {
  kind: 'user';
  hostId: string;
  sessionId: string;
  operationId: string;
};
export type OwnedCommandInput<Owner extends { sessionId: string } = CommandOwner> = {
  operationId: string;
  owner: Owner;
  /** Broker-resolved directory and shell, already pinned by the approved plan. */
  directory: string;
  command: Omit<ShellCommand, 'shellId'> & { shellId?: ShellCommand['shellId'] };
  timeoutMs?: number;
  /** Broker-resolved references only; never populated directly from a renderer request. */
  environment?: Record<string, string>;
  ownEnvironment?: boolean;
  hiddenPaths?: string[];
  secrets?: string[];
};
export type OwnedCommandReport = CommandReport & {
  state: Exclude<CommandReport['state'], 'running'>;
  startFailure?: 'capacity';
};
type Operation<Owner extends { sessionId: string }> = {
  started: Promise<boolean>;
  resolveStarted: (started: boolean) => void;
  child?: ChildProcess;
  owner: Owner;
  key: string;
  output: CheckOutput | null;
  completion: Promise<OwnedCommandReport>;
  stop: () => void;
  report?: OwnedCommandReport;
};

const timers: Scheduler = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

export class CommandCapacityError extends Error {
  readonly code = 'command_process_capacity';
  readonly limit: number;

  constructor(limit: number) {
    super(`Command process capacity reached (${limit} active processes)`);
    this.name = 'CommandCapacityError';
    this.limit = limit;
  }
}

/** Callers retain the worktree writer lease until completion AND confirmed cleanup. */
export class CommandRuntime<Owner extends { sessionId: string } = CommandOwner> {
  private readonly operations = new Map<string, Operation<Owner>>();
  private readonly completedIds: string[] = [];
  private readonly maxActiveProcesses: number;
  private activeProcesses = 0;

  constructor(options: { maxActiveProcesses?: number } = {}) {
    this.maxActiveProcesses = options.maxActiveProcesses ?? 12;
    if (!Number.isSafeInteger(this.maxActiveProcesses) || this.maxActiveProcesses < 1)
      throw new Error('maxActiveProcesses must be a positive safe integer');
  }

  run(
    input: OwnedCommandInput<Owner>,
    cancellation: ToolCancellation,
  ): Promise<OwnedCommandReport> {
    return this.startService(input, cancellation).completion;
  }

  startService(
    input: OwnedCommandInput<Owner>,
    cancellation: ToolCancellation,
    observe?: () => CandidateOutput,
    secret?: OneShotCommandEnvironment & { revalidate: () => Promise<void> },
    authorizeDispatch?: () => void,
    prepareDispatch?: () => Promise<() => void>,
  ) {
    const key = createHash('sha256')
      .update(JSON.stringify([input, Boolean(secret)]))
      .digest('hex');
    const existing = this.operations.get(input.operationId);
    if (existing) {
      if (existing.key !== key)
        throw new Error('Operation identity was reused with different input');
      return {
        operationId: input.operationId,
        completion: existing.completion,
        started: existing.started,
      };
    }
    if (this.activeProcesses >= this.maxActiveProcesses)
      throw new CommandCapacityError(this.maxActiveProcesses);
    let resolveStarted: (value: boolean) => void = () => {};
    const started = new Promise<boolean>((resolve) => {
      resolveStarted = resolve;
    });
    const operation: Operation<Owner> = {
      started,
      resolveStarted,
      owner: input.owner,
      key,
      output: CheckOutput.forCommand(
        Boolean(secret),
        [input.directory, ...(input.hiddenPaths ?? [])],
        input.secrets,
      ),
      completion: Promise.resolve(null as unknown as OwnedCommandReport),
      stop: () => {},
    };
    this.operations.set(input.operationId, operation);
    // Reserve before the first filesystem/spawn await; pending starts also consume capacity.
    this.activeProcesses += 1;
    operation.completion = this.execute(
      operation,
      input,
      cancellation,
      secret ? undefined : observe,
      secret,
      authorizeDispatch,
      prepareDispatch,
    ).then(
      (report) => {
        operation.report = report;
        // Uncertain termination must keep its reservation even after completion settles.
        if (report.cleanupConfirmed) {
          this.activeProcesses -= 1;
          operation.output = null;
          delete operation.child;
          operation.stop = () => {};
          this.completedIds.push(report.operationId);
          if (this.completedIds.length > 4096) {
            const oldest = this.completedIds.shift();
            if (oldest !== undefined) this.operations.delete(oldest);
          }
        }
        return report;
      },
      (error) => {
        if (error instanceof ToolRefusal && !operation.child) {
          this.activeProcesses -= 1;
          this.operations.delete(input.operationId);
        }
        throw error;
      },
    );
    return {
      operationId: input.operationId,
      completion: operation.completion,
      started: operation.started,
    };
  }

  list(owner: { sessionId: string }) {
    return [...this.operations]
      .filter(([, op]) => op.owner.sessionId === owner.sessionId)
      .map(([operationId, op]) => ({
        operationId,
        owner: op.owner,
        state: op.report?.state ?? 'running',
        cleanupConfirmed: op.report?.cleanupConfirmed ?? false,
      }));
  }

  read(operationId: string, offset = 0, limit = 8192) {
    if (!this.operations.has(operationId)) return null;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid output offset');
    const output = this.outputSnapshot(operationId);
    if (!output) return { text: '', nextOffset: 0, truncated: false };
    const text = output.text.slice(offset, offset + Math.max(1, Math.min(8192, limit)));
    return {
      text,
      nextOffset: offset + text.length,
      bytes: output.bytes,
      truncated: output.truncated,
    };
  }

  outputSnapshot(operationId: string): CommandReport['output'] | undefined {
    const operation = this.operations.get(operationId);
    return operation?.report?.output ?? operation?.output?.snapshot();
  }

  /** The live process group leader, while the command runs. */
  pid(operationId: string): number | undefined {
    const operation = this.operations.get(operationId);
    return operation && !operation.report ? operation.child?.pid : undefined;
  }

  stop(operationId: string) {
    const operation = this.operations.get(operationId);
    operation?.stop();
    return operation?.completion ?? null;
  }

  completion(operationId: string) {
    return this.operations.get(operationId)?.completion;
  }

  /** A proxy must establish the socket first, then attest before sending request bytes. */
  attestConnection(operationId: string, port: number, peerPort: number) {
    const operation = this.operations.get(operationId);
    if (
      !operation ||
      operation.report ||
      !operation.child?.pid ||
      operation.child.exitCode !== null ||
      operation.child.signalCode !== null
    )
      return Promise.resolve(false);
    return attestProcessConnection(operation.child, port, peerPort);
  }

  async close() {
    await Promise.all(
      [...this.operations.values()].map((op) => {
        if (!op.report) op.stop();
        return op.completion;
      }),
    );
  }

  private async execute(
    operation: Operation<Owner>,
    input: OwnedCommandInput<Owner>,
    cancellation: ToolCancellation,
    observe?: () => CandidateOutput,
    secret?: OneShotCommandEnvironment & { revalidate: () => Promise<void> },
    authorizeDispatch?: () => void,
    prepareDispatch?: () => Promise<() => void>,
  ): Promise<OwnedCommandReport> {
    let candidates: CandidateOutput | undefined;
    const { output } = operation;
    let child: ChildProcess | undefined;
    let started: Promise<void> | undefined;
    let cancelled = cancellation.aborted;
    let timedOut = false;
    let home: string | undefined;
    let cleanupConfirmed = true;
    let failure = false;
    let capacity = false;
    let off = () => {};
    let cancelDeadline = () => {};
    let cancelWatchdog = () => {};
    let finish:
      | ((outcome: { code: number | null; signal: string | null; closed: boolean }) => void)
      | undefined;
    operation.stop = () => {
      if (operation.report) return;
      cancelled = true;
      candidates?.close();
      if (child) killProcessGroup(child);
      cancelWatchdog();
      cancelWatchdog = timers.after(8000, () =>
        finish?.({ code: null, signal: null, closed: false }),
      );
    };
    let outcome = { code: null as number | null, signal: null as string | null, closed: true };
    try {
      // Resolving before launch also rejects missing worktrees instead of silently changing cwd.
      const directory = await realpath(input.directory);
      home = await mkdtemp(join(tmpdir(), 'corral-command-'));
      off = cancellation.onCancel(operation.stop);
      if (secret) await secret.revalidate();
      const check =
        prepareDispatch && !cancelled && !cancellation.aborted
          ? await prepareDispatch()
          : undefined;
      if (!cancelled && !cancellation.aborted) {
        outcome = await new Promise((resolve) => {
          finish = resolve;
          const env = {
            ...(input.ownEnvironment ? {} : commandEnvironment(home as string)),
            ...input.environment,
            ...secret?.take(),
          };
          try {
            check?.();
            authorizeDispatch?.();
          } catch (error) {
            if (error instanceof ToolRefusal) throw error;
            throw new ToolRefusal(
              'STORAGE_UNAVAILABLE',
              'Tool authorization could not be recorded',
            );
          }
          if (cancelled || cancellation.aborted) {
            cancelled = true;
            resolve({ code: null, signal: null, closed: true });
            return;
          }
          child = spawnOwnedProcess(input.command.executable, input.command.args, {
            cwd: directory,
            env,
            shell: false,
            stdio: output ? ['ignore', 'pipe', 'pipe'] : 'ignore',
          });
          operation.child = child;
          started = ownedProcessStarted(child, Boolean(secret)).then((confirmed) => {
            if (confirmed) secret?.injected();
            operation.resolveStarted(confirmed);
          });
          void started.catch(() => operation.stop());
          cleanupConfirmed = !child.pid;
          if (output) {
            candidates = observe?.();
            for (const stream of ['stdout', 'stderr'] as const) {
              child[stream]?.once('end', () => candidates?.end(stream));
              child[stream]?.on('data', (chunk: Buffer) => {
                output.add(stream, chunk);
                candidates?.write(stream, chunk);
              });
            }
          } else {
            child.stdout?.resume();
            child.stderr?.resume();
          }
          child.once('error', () => {
            failure = true;
          });
          child.once('exit', () => {
            candidates?.close();
            killProcessGroup(child as ChildProcess);
          });
          child.once('close', (code, signal) => resolve({ code, signal, closed: true }));
          cancelDeadline = timers.after(
            Math.max(100, Math.min(input.timeoutMs ?? 120000, 3600000)),
            () => {
              timedOut = true;
              secret?.onTimeout?.();
              operation.stop();
            },
          );
          if (cancellation.aborted) operation.stop();
        });
        if (secret) await started;
        cleanupConfirmed =
          outcome.closed && (!child?.pid || (await processGroupGone(child.pid, timers)));
      } else cancelled = true;
    } catch (error) {
      failure = true;
      if (!child && error instanceof ToolRefusal) throw error;
      if (error instanceof HostProcessCapacityError) {
        capacity = true;
        output?.add('stderr', Buffer.from(error.message));
      }
      if (child) {
        killProcessGroup(child);
        cleanupConfirmed = false;
      }
    } finally {
      candidates?.close();
      candidates = undefined;
      operation.resolveStarted(false);
      off();
      cancelDeadline();
      cancelWatchdog();
      if (home && cleanupConfirmed) await rm(home, { recursive: true, force: true });
    }
    const result: Pick<
      OwnedCommandReport,
      'operationId' | 'state' | 'exitCode' | 'cleanupConfirmed'
    > = {
      operationId: input.operationId,
      state: !cleanupConfirmed
        ? 'uncertain'
        : timedOut || failure
          ? 'failed'
          : cancelled
            ? 'cancelled'
            : 'completed',
      exitCode: outcome.code,
      cleanupConfirmed,
    };
    return output
      ? {
          ...result,
          ...(capacity && authorizeDispatch ? { startFailure: 'capacity' } : {}),
          signal: outcome.signal,
          timedOut,
          output: output.finish(),
        }
      : { ...result, ...(capacity && authorizeDispatch ? { startFailure: 'capacity' } : {}) };
  }
}
