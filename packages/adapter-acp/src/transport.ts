import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { record } from './provider.ts';

const bwrap = '/usr/bin/bwrap';
function namespace() {
  return [
    '--unshare-all',
    '--die-with-parent',
    '--cap-drop',
    'ALL',
    ...['/usr/bin', '/usr/lib', '/usr/lib64', '/lib', '/lib64', '/bin']
      .filter(existsSync)
      .flatMap((path) => ['--ro-bind', path, path]),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/tmp/home',
  ];
}
export function isolationAvailable() {
  return (
    process.platform === 'linux' &&
    spawnSync(bwrap, [...namespace(), '--', '/usr/bin/true'], {
      cwd: '/',
      env: {},
      stdio: 'ignore',
      timeout: 2000,
    }).status === 0
  );
}
type Message = Record<string, unknown>;
type Pending = {
  id: number;
  method: string;
  resolve: (msg: Message) => void;
  reject: (err: Error) => void;
  deadline: ReturnType<typeof setTimeout>;
};
export type TerminationMode = 'normal' | 'forced' | 'unconfirmed';
export class AcpTimeout extends Error {}
export class AcpInvalidFrame extends Error {}
export class AcpWorkerLost extends Error {}

export function connect(
  binary: string,
  args: readonly string[],
  onRequest: (msg: Message) => Promise<void>,
  cwd?: string,
  onNotification?: (msg: Message) => void,
) {
  const child = spawn(
    bwrap,
    [
      ...namespace(),
      ...(cwd ? ['--tmpfs', cwd, '--remount-ro', cwd] : []),
      '--chdir',
      cwd ?? '/tmp/home',
      '--ro-bind',
      binary,
      '/agent',
      '--',
      '/agent',
      ...args,
    ],
    {
      cwd: '/',
      env: { HOME: '/tmp/home', PATH: '/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: true,
    },
  );
  let pending: Pending | undefined;
  let next = 0,
    buffer = '',
    broken = false,
    invalidFrame = false;
  let failure: Error | undefined;
  const fail = (cause: Error = new AcpWorkerLost('ACP connection failed')) => {
    broken = true;
    if (!failure || cause instanceof AcpInvalidFrame) failure = cause;
    if (pending) {
      clearTimeout(pending.deadline);
      pending.reject(cause);
      pending = undefined;
    }
  };
  const closed = new Promise<void>((resolve) => {
    child.on('error', fail);
    child.once('close', () => {
      fail();
      resolve();
    });
  });
  child.stdin.on('error', fail);
  child.stdout.on('error', fail).on('end', () => {
    if (buffer) {
      invalidFrame = true;
      fail(new AcpInvalidFrame('ACP sent an unreadable frame'));
    } else fail();
  });
  const send = (message: object) => {
    if (!broken && child.stdin.writable && !child.stdin.writableEnded)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (broken) return;
    try {
      buffer += chunk;
      let end = buffer.indexOf('\n');
      while (end >= 0) {
        if (end > 2 * 1024 * 1024) throw new Error();
        const msg = record(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
        if (msg?.jsonrpc !== '2.0') throw new Error();
        if (typeof msg.method === 'string') {
          if (typeof msg.id === 'string' || typeof msg.id === 'number')
            void onRequest(msg).catch(fail);
          else onNotification?.(msg);
        } else if (pending && pending.id === msg.id) {
          const item = pending;
          pending = undefined;
          clearTimeout(item.deadline);
          const result = record(msg.result);
          const code = record(msg.error)?.code;
          if (msg.error || !result)
            item.reject(
              Object.assign(new Error('ACP request refused'), {
                code: Number.isInteger(code) ? code : -32603,
              }),
            );
          else item.resolve(result);
        } else throw new Error();
        end = buffer.indexOf('\n');
      }
      if (buffer.length > 2 * 1024 * 1024) throw new Error();
    } catch {
      invalidFrame = true;
      fail(new AcpInvalidFrame('ACP sent an unreadable frame'));
    }
  });
  const request = (method: string, params: object, timeout = 5000) =>
    new Promise<Message>((resolve, reject) => {
      if (broken) return reject(failure ?? new Error('ACP connection unavailable'));
      if (pending || child.stdin.writableEnded)
        return reject(new Error('ACP connection unavailable'));
      const id = ++next;
      pending = {
        id,
        method,
        resolve,
        reject,
        deadline: setTimeout(() => fail(new AcpTimeout(`ACP ${method} timed out`)), timeout),
      };
      send({ id, method, params });
    });
  const groupGone = () => {
    if (!child.pid) return true;
    try {
      process.kill(-child.pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  };
  const waitClosed = (ms: number) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      void closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  const confirmExit = async (ms: number) => {
    if (!(await waitClosed(ms))) return false;
    for (let i = 0; i < 10; i++) {
      if (groupGone()) return true;
      await delay(20);
    }
    return groupGone();
  };
  let closing: Promise<TerminationMode> | undefined;
  const close = () =>
    (closing ??= (async (): Promise<TerminationMode> => {
      child.stdin.end();
      if (await confirmExit(500)) return 'normal';
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            fail();
            return 'unconfirmed';
          }
        }
      }
      if (await confirmExit(1000)) return 'forced';
      fail();
      return 'unconfirmed';
    })());
  return {
    send,
    request,
    close,
    get waitingFor() {
      return pending?.method;
    },
    get cleanExit() {
      return child.exitCode === 0 && !invalidFrame && !buffer;
    },
    get protocolError() {
      return failure instanceof AcpInvalidFrame ? failure : undefined;
    },
  };
}
export type Connection = ReturnType<typeof connect>;
export function initialize(connection: Connection) {
  return connection.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { writeTextFile: true } },
  });
}
