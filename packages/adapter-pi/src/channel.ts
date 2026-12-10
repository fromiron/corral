import { type ChildProcess, type ForkOptions, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  installHostProcessCapacityBroker,
  isProcessCapacityFrame,
  reserveHostProcessGroup,
} from './processes/capacity.ts';
import { recordWorkerLease, recoverSdkWorkers } from './worker-leases.ts';

// The transport between host and one worker (one child process per execution,
// spawned when needed). The protocol does not depend on it, so tests use a memory pair and
// the server uses a child process.

export type ModelTransportStatus = 'started' | 'adapter_refused' | 'target_cancelled';
export interface Channel {
  onModelTransport?(
    handler: (modelCallId: string, status: ModelTransportStatus) => Promise<void>,
  ): void;
  send(frame: unknown): void;
  sendAsync?(frame: unknown): Promise<void>;
  onFrame(handler: (frame: unknown) => void): void;
  /** Called once when the worker is gone; `code` is null when it was killed by a signal. */
  onExit(
    handler: (code: number | null, cleanupConfirmed?: boolean, loss?: 'host_slot_lost') => void,
  ): void;
  kill(loss?: 'host_slot_lost'): void;
}

/** Two connected ends in one process: `host` for the adapter, `worker` for `runWorker`. */
export function memoryChannelPair(): { host: Channel; worker: Channel } {
  const handlers = { host: [] as ((f: unknown) => void)[], worker: [] as ((f: unknown) => void)[] };
  const exits: ((code: number | null, confirmed?: boolean, loss?: 'host_slot_lost') => void)[] = [];
  let alive = true;
  // Frames cross as JSON, as they would over IPC, and asynchronously.
  const deliver = (to: 'host' | 'worker', frame: unknown) => {
    if (!alive) return;
    const copy = JSON.parse(JSON.stringify(frame)) as unknown;
    void Promise.resolve().then(() => {
      if (alive) for (const handler of handlers[to]) handler(copy);
    });
  };
  const end = (code: number | null, loss?: 'host_slot_lost') => {
    if (!alive) return;
    alive = false;
    void Promise.resolve().then(() => {
      for (const exit of exits) exit(code, true, loss);
    });
  };
  return {
    host: {
      send: (frame) => deliver('worker', frame),
      onFrame: (handler) => void handlers.host.push(handler),
      onExit: (handler) => void exits.push(handler),
      kill: (loss) => end(null, loss),
    },
    worker: {
      send: (frame) => deliver('host', frame),
      onFrame: (handler) => void handlers.worker.push(handler),
      onExit: () => {},
      /** The worker process ending by itself, after what it already sent. */
      kill: () => void Promise.resolve().then(() => end(0)),
    },
  };
}

/**
 * A worker in its own Node process over the IPC channel. stdout is ignored and stderr is
 * kept only as a short diagnostic tail, never parsed as protocol.
 */
export function processChannel(
  entry: string,
  options: {
    env?: NodeJS.ProcessEnv;
    leaseDirectory?: string;
    childLeaseDirectory?: string;
    launch?: Pick<ForkOptions, 'execPath' | 'execArgv'>;
  } = {},
): Channel {
  const processOwner = randomUUID();
  const reservation = reserveHostProcessGroup();
  let child: ChildProcess;
  try {
    child = fork(entry, [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'json',
      detached: process.platform !== 'win32',
      // Parent eval/debug/preload flags do not describe the standalone worker entry.
      execArgv: [],
      ...options.launch,
      // The worker needs no secrets from the environment: credentials arrive per request.
      env: {
        NODE_ENV: process.env.NODE_ENV ?? 'production',
        PATH: process.env.PATH ?? '',
        ...(process.platform === 'win32' ? {} : { CORRAL_WORKER_GROUP: '1' }),
        ...options.env,
        CORRAL_PROCESS_OWNER: processOwner,
        CORRAL_PROCESS_CAPACITY_BROKER: '1',
      },
    });
  } catch (error) {
    reservation.releaseConfirmed();
    throw error;
  }
  const capacity = installHostProcessCapacityBroker(child);
  child.stderr?.on('data', () => {});
  let exited = false;
  let releaseLease: ReturnType<typeof recordWorkerLease> | undefined;
  let loss: 'host_slot_lost' | undefined;
  const exitHandlers: ((
    code: number | null,
    cleanupConfirmed?: boolean,
    loss?: 'host_slot_lost',
  ) => void)[] = [];
  const stopChildren = () => {
    if (process.platform !== 'win32' && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* The group is already gone. */
      }
    }
  };
  const ended = (code: number | null) => {
    if (exited) return;
    capacity.stop();
    stopChildren();
    exited = true;
    const confirmed = (cleanupConfirmed = true) => {
      try {
        if (cleanupConfirmed) {
          reservation.releaseConfirmed();
        }
      } catch {
        /* Remaining records are rechecked at startup. */
      }
      for (const handler of exitHandlers) {
        if (loss) handler(code, cleanupConfirmed, loss);
        else handler(code, cleanupConfirmed);
      }
    };
    void (async () => {
      if (releaseLease) await releaseLease.reap();
      else if (child.pid) {
        let gone = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          try {
            process.kill(process.platform === 'win32' ? child.pid : -child.pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
            gone = true;
            break;
          }
          await delay(20);
        }
        if (!gone) throw new Error('Worker group cleanup is unconfirmed');
      }
      if (options.childLeaseDirectory) {
        await recoverSdkWorkers(options.childLeaseDirectory);
        rmSync(options.childLeaseDirectory, { recursive: true, force: true });
      }
    })().then(
      () => confirmed(),
      () => confirmed(false),
    );
  };
  child.on('exit', ended);
  child.on('error', () => {
    if (!child.pid) ended(null);
    else {
      loss = 'host_slot_lost';
      stopChildren();
      child.kill('SIGKILL');
    }
  });
  if (options.leaseDirectory && child.pid) {
    try {
      releaseLease = recordWorkerLease(options.leaseDirectory, child.pid, processOwner);
    } catch (error) {
      stopChildren();
      child.kill('SIGKILL');
      throw error;
    }
  }
  return {
    send: (frame) => {
      if (!exited && child.connected) child.send(frame as never, () => {});
    },
    sendAsync: (frame) =>
      new Promise<void>((resolve, reject) => {
        if (exited || !child.connected) {
          resolve();
          return;
        }
        child.send(frame as never, (error) => (error ? reject(error) : resolve()));
      }),
    onFrame: (handler) =>
      void child.on('message', (frame: unknown) => {
        if (!isProcessCapacityFrame(frame)) handler(frame);
      }),
    onExit: (handler) => void exitHandlers.push(handler),
    kill: (reason) => {
      if (!exited) {
        if (reason) loss = reason;
        stopChildren();
        child.kill('SIGKILL');
      }
    },
  };
}

/** Compatibility isolation for trusted native extensions; this is not an OS sandbox. */
export function sdkProcessChannel(
  entry: string,
  options: { leaseDirectory?: string; env?: Record<string, string> } = {},
): Channel {
  const directory = mkdtempSync(join(tmpdir(), 'corral-sdk-'));
  const childLeaseDirectory = join(options.leaseDirectory ?? directory, `children-${randomUUID()}`);
  try {
    const channel = processChannel(entry, {
      ...options,
      childLeaseDirectory,
      env: {
        ...options.env,
        CORRAL_WORKER_DIR: directory,
        CORRAL_WORKER_LEASE_DIR: childLeaseDirectory,
        HOME: directory,
        XDG_CONFIG_HOME: join(directory, 'config'),
        CLAUDE_CONFIG_DIR: join(directory, 'claude'),
        JITI_FS_CACHE: join(directory, 'jiti'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        NPM_CONFIG_USERCONFIG: join(directory, 'user.npmrc'),
        NPM_CONFIG_GLOBALCONFIG: join(directory, 'global.npmrc'),
      },
    });
    channel.onExit((_code, confirmed) => {
      if (confirmed !== false) rmSync(directory, { recursive: true, force: true });
    });
    return channel;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
