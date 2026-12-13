import { type ChildProcess, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { AcpProtocolPreference, AcpProtocolVersion } from '@corral/contracts';
import packageJson from '../package.json' with { type: 'json' };
import { record } from './provider.ts';
import { appendAcpStderrTail, sanitizeAcpStderrExcerpt } from './stderr.ts';

const MAX_FRAME = 2 * 1024 * 1024;
const FORCE_CONFIRM_MS = 1_500;

type Message = Record<string, unknown>;
type Pending = {
  id: number;
  method: string;
  resolve: (msg: Message) => void;
  reject: (err: Error) => void;
  deadline: ReturnType<typeof setTimeout> | undefined;
};
export type TerminationMode = 'normal' | 'forced' | 'unconfirmed';
export class AcpTimeout extends Error {}
export class AcpInvalidFrame extends Error {}
export class AcpWorkerLost extends Error {}
export class AcpUnsupportedVersion extends Error {}

export class AcpRefusal extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface AcpProcessGroup {
  prepare(
    binary: string,
    args: readonly string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ): {
    command: string;
    args: readonly string[];
    register(pid: number): void;
    dispose(): Promise<void>;
  };
  gone(pid: number): Promise<boolean>;
}

export interface AgentLaunch {
  readonly processGroup?: AcpProcessGroup | undefined;
  readonly binary: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly killGroup?: ((child: ChildProcess) => void) | undefined;
}

export interface AgentPeer {
  onRequest?(method: string, params: unknown): Promise<unknown>;
  onNotification?(method: string, params: unknown): void;
}

function killOwnGroup(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') child.kill('SIGKILL');
    else process.kill(-child.pid, 'SIGKILL');
  } catch {}
}

export function launch(agent: AgentLaunch, peer: AgentPeer = {}) {
  const prepared = agent.processGroup?.prepare(agent.binary, agent.args, {
    cwd: agent.cwd,
    env: agent.env,
  });
  const child = spawn(prepared?.command ?? agent.binary, prepared?.args ?? agent.args, {
    cwd: agent.cwd,
    env: agent.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  if (prepared) {
    const pid = child.pid;
    if (pid) {
      prepared.register(pid);
      child.once('close', () => void agent.processGroup?.gone(pid).catch(() => false));
    } else void prepared.dispose().catch(() => {});
  }
  const pending = new Map<number, Pending>();
  const disconnectListeners = new Set<(error: Error) => void>();
  let next = 0,
    buffer = '',
    stderr = '',
    broken = false,
    exited = false,
    invalidFrame = false;
  let failure: Error | undefined;
  const fail = (cause: Error = new AcpWorkerLost('ACP connection failed')) => {
    broken = true;
    if (!failure || cause instanceof AcpInvalidFrame) failure = cause;
    for (const item of pending.values()) {
      clearTimeout(item.deadline);
      item.reject(cause);
    }
    pending.clear();
    const listeners = [...disconnectListeners];
    disconnectListeners.clear();
    for (const listener of listeners) listener(cause);
  };
  const closed = new Promise<void>((resolve) => {
    child.on('error', () => fail());
    child.once('close', () => {
      exited = true;
      fail();
      resolve();
    });
  });
  child.stdin.on('error', () => fail());
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = appendAcpStderrTail(stderr, chunk);
  });
  child.stderr.on('error', () => {});
  const send = (message: object) => {
    if (!broken && child.stdin.writable && !child.stdin.writableEnded)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const answer = (id: string | number, method: string, params: unknown) => {
    const handled = peer.onRequest
      ? peer.onRequest(method, params)
      : Promise.reject(new AcpRefusal(-32601, 'Method not found'));
    handled.then(
      (result) => send({ id, result: result ?? {} }),
      (error) =>
        send({
          id,
          error:
            error instanceof AcpRefusal
              ? { code: error.code, message: error.message }
              : { code: -32603, message: 'Internal error' },
        }),
    );
  };
  const receive = (line: string) => {
    const msg = record(JSON.parse(line));
    if (msg?.jsonrpc !== '2.0') throw new Error();
    if (typeof msg.method === 'string') {
      if (typeof msg.id === 'string' || typeof msg.id === 'number')
        answer(msg.id, msg.method, msg.params);
      else
        try {
          peer.onNotification?.(msg.method, msg.params);
        } catch {}
      return;
    }
    const item = typeof msg.id === 'number' ? pending.get(msg.id) : undefined;
    if (!item) return;
    pending.delete(item.id);
    clearTimeout(item.deadline);
    const result = record(msg.result);
    const error = record(msg.error);
    const code = error?.code;
    if (msg.error || !result)
      item.reject(
        Object.assign(new Error('ACP request refused'), {
          code: Number.isInteger(code) ? code : -32603,
          ...(code === -32022 ? { data: error?.data } : {}),
        }),
      );
    else item.resolve(result);
  };
  child.stdout.on('error', () => fail());
  child.stdout.on('end', () => {
    if (buffer) {
      invalidFrame = true;
      fail(new AcpInvalidFrame('ACP sent an unreadable frame'));
    } else fail();
  });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (broken) return;
    try {
      buffer += chunk;
      let end = buffer.indexOf('\n');
      while (end >= 0) {
        if (end > MAX_FRAME) throw new Error();
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.trim()) receive(line);
        end = buffer.indexOf('\n');
      }
      if (buffer.length > MAX_FRAME) throw new Error();
    } catch {
      invalidFrame = true;
      fail(new AcpInvalidFrame('ACP sent an unreadable frame'));
    }
  });
  const request = (method: string, params: object, timeout?: number) =>
    new Promise<Message>((resolve, reject) => {
      if (broken || child.stdin.writableEnded)
        return reject(failure ?? new AcpWorkerLost('ACP connection unavailable'));
      const id = ++next;
      pending.set(id, {
        id,
        method,
        resolve,
        reject,
        deadline:
          timeout === undefined
            ? undefined
            : setTimeout(() => {
                if (!pending.delete(id)) return;
                reject(new AcpTimeout(`ACP ${method} timed out`));
              }, timeout),
      });
      send({ id, method, params });
    });
  const waitClosed = (ms: number) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      void closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  const kill = () => (agent.killGroup ?? killOwnGroup)(child);
  const groupGone = async (pid: number) => {
    if (agent.processGroup) return agent.processGroup.gone(pid).catch(() => false);
    if (process.platform === 'win32') return false;
    try {
      process.kill(-pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  };
  let forcing: Promise<TerminationMode> | undefined;
  const forceClose = () =>
    (forcing ??= (async (): Promise<TerminationMode> => {
      const deadline = performance.now() + FORCE_CONFIRM_MS;
      try {
        kill();
      } catch {}
      if (await waitClosed(FORCE_CONFIRM_MS)) {
        while (child.pid && !(await groupGone(child.pid))) {
          const remaining = deadline - performance.now();
          if (remaining <= 0) {
            fail();
            return 'unconfirmed';
          }
          await delay(Math.min(50, remaining));
        }
        return 'forced';
      }
      fail();
      return 'unconfirmed';
    })());
  let closing: Promise<TerminationMode> | undefined;
  const close = () => {
    if (forcing) return forcing;
    closing ??= (async (): Promise<TerminationMode> => {
      if (!child.stdin.writableEnded) child.stdin.end();
      if (await waitClosed(500)) {
        if (
          !child.pid ||
          (!agent.processGroup && process.platform === 'win32') ||
          (await groupGone(child.pid))
        )
          return 'normal';
      }
      return forceClose();
    })();
    return closing;
  };
  return {
    request,
    notify: (method: string, params: object) => send({ method, params }),
    close,
    forceClose,
    kill,
    closed,
    hasPendingRequest(method: string, id: unknown) {
      return typeof id === 'number' && pending.get(id)?.method === method;
    },
    onDisconnect(listener: (error: Error) => void) {
      if (failure) listener(failure);
      else disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
    get alive() {
      return !broken && !exited;
    },
    get cleanExit() {
      return child.exitCode === 0 && !invalidFrame && !buffer;
    },
    get protocolError() {
      return failure instanceof AcpInvalidFrame ? failure : undefined;
    },
    stderrTail: (homeDirectory: string) =>
      sanitizeAcpStderrExcerpt(stderr, homeDirectory, agent.env),
  };
}
export type AgentConnection = ReturnType<typeof launch>;

export const STARTUP_TIMEOUT_MS = 90_000;

type InitializeOptions = {
  readonly protocolPreference?: AcpProtocolPreference;
  readonly login?: boolean;
  readonly form?: boolean;
  readonly terminal?: boolean;
  readonly timeoutMs?: number;
};

interface InitializingPeer {
  request(method: string, params: Message, timeout?: number): Promise<Message>;
  close(): Promise<unknown>;
  readonly protocolError?: Error | undefined;
  readonly cleanExit?: boolean | undefined;
}

function initializeParams(version: AcpProtocolVersion, options: InitializeOptions): Message {
  const elicitation = {
    ...(options.form !== false ? { form: {} } : {}),
    ...(options.login ? { url: {} } : {}),
  };
  if (version === 1)
    return {
      protocolVersion: 1,
      clientCapabilities: {
        ...(Object.keys(elicitation).length ? { elicitation } : {}),
        ...(options.terminal ? { terminal: true } : {}),
      },
    };
  return {
    protocolVersion: 2,
    capabilities: Object.keys(elicitation).length ? { elicitation } : {},
    info: { name: 'corral', title: 'Corral', version: packageJson.version },
  };
}

async function initializeVersion(
  peer: InitializingPeer,
  version: AcpProtocolVersion,
  options: InitializeOptions,
) {
  try {
    return await peer.request(
      'initialize',
      initializeParams(version, options),
      options.timeoutMs ?? STARTUP_TIMEOUT_MS,
    );
  } catch (error) {
    const refusal = record(error);
    if (refusal?.code !== -32022) throw error;
    const data = record(refusal.data);
    if (
      version === 2 &&
      data?.requested === 2 &&
      Array.isArray(data.supported) &&
      data.supported.includes(1)
    )
      return { protocolVersion: 1 };
    throw new AcpUnsupportedVersion('ACP agent refused the requested protocol version');
  }
}

export async function negotiateAcpAgent<Peer extends InitializingPeer>(
  connect: () => Peer | Promise<Peer>,
  options: InitializeOptions = {},
): Promise<{ peer: Peer; version: AcpProtocolVersion; initialize: Message }> {
  const preference = options.protocolPreference ?? 'auto';
  let version: AcpProtocolVersion = preference === 'v1' ? 1 : 2;
  let peer = await connect();
  let initialize = await initializeVersion(peer, version, options);
  if (preference === 'auto' && initialize.protocolVersion === 1) {
    const teardown = await peer.close();
    if (teardown === 'unconfirmed')
      throw new AcpWorkerLost('ACP could not close the connection before falling back to v1');
    if (peer.protocolError) throw peer.protocolError;
    if (teardown === 'normal' && peer.cleanExit === false)
      throw new AcpWorkerLost('ACP exited abnormally before falling back to v1');
    peer = await connect();
    version = 1;
    initialize = await initializeVersion(peer, version, options);
  }
  if (initialize.protocolVersion !== version) {
    if (!Number.isSafeInteger(initialize.protocolVersion))
      throw new AcpInvalidFrame('ACP initialize did not report a protocol version');
    throw new AcpUnsupportedVersion('ACP agent selected an unsupported protocol version');
  }
  if (version === 2) {
    const info = record(initialize.info);
    if (
      !record(initialize.capabilities) ||
      typeof info?.name !== 'string' ||
      typeof info.version !== 'string'
    )
      throw new AcpInvalidFrame('ACP v2 initialize omitted capabilities or agent information');
  }
  return { peer, version, initialize };
}
