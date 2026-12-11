import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  type ExternalTerminalHandle,
  type ExternalTerminalOutput,
  ExternalTerminalRequest,
} from '@corral/contracts';
import { unknownRecord } from './client-policy.ts';
import { AcpRefusal } from './transport.ts';

const TERMINAL_METHODS = new Set([
  'terminal/create',
  'terminal/output',
  'terminal/wait_for_exit',
  'terminal/kill',
  'terminal/release',
]);
const OUTPUT_CAP = 16 * 1024;
export const isAcpTerminalMethod = (method: string) => TERMINAL_METHODS.has(method);

export function parseAcpTerminalLaunch(value: unknown, root: string) {
  const raw = unknownRecord(value);
  if (!raw || (raw.cwd != null && typeof raw.cwd !== 'string')) return null;
  const cwd = relative(root, resolve(root, typeof raw.cwd === 'string' ? raw.cwd : '.'));
  if (isAbsolute(cwd) || cwd === '..' || cwd.startsWith(`..${sep}`)) return null;
  let env = raw.env === undefined ? {} : raw.env;
  if (Array.isArray(env)) {
    if (env.length > 64) return null;
    const entries = new Map<string, string>();
    for (const entry of env) {
      const variable = unknownRecord(entry);
      if (
        typeof variable?.name !== 'string' ||
        typeof variable.value !== 'string' ||
        entries.has(variable.name)
      )
        return null;
      entries.set(variable.name, variable.value);
    }
    env = Object.fromEntries(entries);
  }
  const request = ExternalTerminalRequest.safeParse({
    command: raw.command,
    args: raw.args === undefined ? [] : raw.args,
    cwd: cwd ? cwd.split(sep).join('/') : '.',
    env,
  });
  return request.success ? request.data : null;
}

const invalid = () => new AcpRefusal(-32602, 'Invalid or inactive ACP terminal');

function limitedOutput(snapshot: ExternalTerminalOutput, limit: number): ExternalTerminalOutput {
  const bytes = Buffer.from(snapshot.output);
  if (bytes.length <= limit) return snapshot;
  let from = bytes.length - limit;
  while (from < bytes.length && (bytes[from]! & 0xc0) === 0x80) from++;
  return { ...snapshot, output: bytes.subarray(from).toString('utf8'), truncated: true };
}

interface Terminal {
  readonly opened: Promise<ExternalTerminalHandle>;
  readonly outputLimit: number;
  stopping?: Promise<void>;
  released?: true;
}

export function acpTerminalPrompt(options: {
  cwd: string;
  sessionId: string;
  start(request: ExternalTerminalRequest): Promise<ExternalTerminalHandle>;
  nextId?: () => string;
}) {
  const terminals = new Map<string, Terminal>();
  let closed = false;
  const stop = (terminal: Terminal) => {
    terminal.stopping ??= terminal.opened.then(
      (handle) => handle.kill(),
      () => {},
    );
    return terminal.stopping;
  };

  async function request(
    method: 'terminal/create',
    params: unknown,
  ): Promise<{ terminalId: string }>;
  async function request(method: string, params: unknown): Promise<object>;
  async function request(method: string, params: unknown): Promise<object> {
    if (!isAcpTerminalMethod(method)) throw new AcpRefusal(-32601, 'Method not found');
    const raw = unknownRecord(params);
    if (closed || raw?.sessionId !== options.sessionId) throw invalid();
    if (method === 'terminal/create') {
      const launch = parseAcpTerminalLaunch(raw, options.cwd);
      const limit = raw.outputByteLimit ?? OUTPUT_CAP;
      if (!launch || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)
        throw invalid();
      const id = `terminal_${(options.nextId ?? randomUUID)()}`;
      if (terminals.has(id)) throw invalid();
      const opened = options.start(launch);
      terminals.set(id, { opened, outputLimit: Math.min(limit, OUTPUT_CAP) });
      try {
        await opened;
      } catch (error) {
        terminals.delete(id);
        if (error instanceof AcpRefusal) throw error;
        if (unknownRecord(error)?.code === 'ACP_TERMINAL_PERMISSION_REQUIRED')
          throw new AcpRefusal(
            -32603,
            'Request permission with session/request_permission before retrying.',
          );
        throw new AcpRefusal(-32603, 'ACP terminal could not start');
      }
      if (closed) throw invalid();
      return { terminalId: id };
    }

    const id = raw.terminalId;
    if (typeof id !== 'string') throw invalid();
    const terminal = terminals.get(id);
    if (!terminal || terminal.released) throw invalid();
    if (method === 'terminal/kill' || method === 'terminal/release') {
      if (method === 'terminal/release') terminal.released = true;
      try {
        await stop(terminal);
      } finally {
        if (terminal.released) terminals.delete(id);
      }
      return {};
    }
    const handle = await terminal.opened;
    if (closed || terminal.released || terminals.get(id) !== terminal) throw invalid();
    if (method === 'terminal/output') return limitedOutput(handle.output(), terminal.outputLimit);
    return handle.waitForExit();
  }

  let cleanup: Promise<void> | undefined;
  function close() {
    closed = true;
    const remaining = Array.from(terminals.values());
    terminals.clear();
    cleanup ??= Promise.allSettled(remaining.map(stop)).then(() => {});
    return cleanup;
  }
  return { request, close };
}
