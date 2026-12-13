import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CodeGraphQuery, CodeResponse, type Scheduler } from '@corral/contracts';

export const codeHelperFileName = (platform: string = process.platform) =>
  `corral-code-helper${platform === 'win32' ? '.exe' : ''}`;

export function builtCodeHelperPath() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const name = codeHelperFileName();
  return (
    [join(root, 'bin', name), join(root, 'helper/target/release', name)].find((path) =>
      existsSync(path),
    ) ?? null
  );
}

export type CodeBinding = { workspace: string; generation: number; root: string; revision: string };
export type CodeFile = { path: string; text: string };
type Operation = Pick<CodeGraphQuery, 'op' | 'query'> & { files: CodeFile[] };
type Wire = Record<string, unknown>;
type Launch = (binary: string) => ChildProcessWithoutNullStreams;
export const PARSER_VERSION = 'corral-graph-1';

const start: Launch = (binary) =>
  spawn(binary, ['--serve'], {
    stdio: 'pipe',
    windowsHide: true,
    env:
      process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {},
  });

const schedule: Scheduler['after'] = (ms, callback) => {
  const timer = setTimeout(callback, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

class Resident {
  readonly child: ChildProcessWithoutNullStreams;
  readonly ended: Promise<void>;
  private current:
    | { id: number; resolve: (value: Wire) => void; reject: (reason: Error) => void }
    | undefined;
  private bytes = 0;
  private buffer = '';
  private seq = 0;
  closed = false;
  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    this.ended = new Promise((resolve) =>
      child.once('close', () => {
        this.stop();
        resolve();
      }),
    );
    child.once('error', () => this.stop());
    child.stdin.on('error', () => this.stop());
    child.stdout.on('error', () => this.stop());
    child.stderr.resume();
    child.stdout.setEncoding('utf8').on('data', (s: string) => {
      this.bytes += Buffer.byteLength(s);
      if (this.bytes > 2 * 1024 * 1024) return this.stop();
      this.buffer += s;
      if (!s.includes('\n')) return;
      try {
        const message = JSON.parse(this.buffer);
        this.buffer = '';
        this.bytes = 0;
        if (!this.current || message?.id !== this.current.id || message.error) return this.stop();
        this.current.resolve(message);
        this.current = undefined;
      } catch {
        this.stop();
      }
    });
  }
  send(data: Wire) {
    if (this.current || this.closed) throw new Error('Code helper unavailable');
    const id = ++this.seq;
    const line = JSON.stringify({ ...data, id }) + '\n';
    if (Buffer.byteLength(line) > 16 * 1024 * 1024) throw new Error('Code input too large');
    return new Promise<Wire>((resolve, reject) => {
      this.current = { id, resolve, reject };
      this.child.stdin.write(line);
    });
  }
  stop() {
    if (this.closed) return;
    this.closed = true;
    this.current?.reject(new Error('Code helper interrupted'));
    this.current = undefined;
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
  }
}

interface Options {
  helper?: () => string | null;
  launch?: Launch;
  idleMs?: number;
  timers?: Scheduler;
}

export class CodeEngine {
  private readonly options: Options;
  private resident: Resident | undefined;
  private readonly cache = new Map<string, CodeResponse>();
  private cancelIdle = () => {};
  private queue = Promise.resolve();
  private closing = false;
  private pending = 0;
  constructor(options: Options = {}) {
    this.options = options;
  }
  get available() {
    return !this.closing && !!(this.options.helper ?? builtCodeHelperPath)();
  }
  query(binding: CodeBinding, request: Operation, authorize: () => void, signal?: AbortSignal) {
    if (this.pending >= 16 || this.closing)
      return Promise.reject(new Error('Code helper unavailable'));
    this.pending++;
    const next = this.queue
      .then(() => this.perform(binding, request, authorize, signal))
      .finally(() => {
        this.pending--;
      });
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private async perform(
    binding: CodeBinding,
    request: Operation,
    authorize: () => void,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (this.closing) throw new Error('Code helper closed');
    authorize();
    const key = createHash('sha256')
      .update(JSON.stringify([PARSER_VERSION, binding, request]))
      .digest('hex');
    const cached = this.cache.get(key);
    if (cached) return structuredClone(cached);
    this.cancelIdle();
    const helper = (this.options.helper ?? builtCodeHelperPath)();
    if (!helper) throw new Error('Code helper unavailable');
    const fresh = !this.resident || this.resident.closed;
    if (fresh) this.resident = new Resident((this.options.launch ?? start)(helper));
    const worker = this.resident!;
    const stop = () => worker.stop();
    const after = this.options.timers?.after.bind(this.options.timers) ?? schedule;
    const deadline = after(30000, stop);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      if (fresh) {
        const hello = await worker.send({ op: 'hello' });
        if (
          hello.protocol !== 1 ||
          hello.parser !== PARSER_VERSION ||
          hello.rules !== 60 ||
          !Array.isArray(hello.languages) ||
          hello.languages.length !== 31
        )
          throw new Error('Code helper protocol mismatch');
      }
      signal?.throwIfAborted();
      const reply = CodeResponse.parse(await worker.send(request));
      const paths = new Set(request.files.map((file) => file.path));
      if (
        reply.summary.files + reply.unsupported.length + reply.summary.errors.length !==
          paths.size ||
        reply.summary.matches !== reply.items.length ||
        reply.items.some(
          (item) => !paths.has(item.file) || (request.op === 'scan') !== 'ruleId' in item,
        ) ||
        [...reply.unsupported, ...reply.summary.errors].some((path) => !paths.has(path))
      )
        throw new Error('Code helper returned invalid coverage');
      signal?.throwIfAborted();
      if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, structuredClone(reply));
      this.cancelIdle = after(this.options.idleMs ?? 120000, stop);
      return reply;
    } catch {
      worker.stop();
      await worker.ended;
      signal?.throwIfAborted();
      throw new Error('Code helper did not complete the request');
    } finally {
      signal?.removeEventListener('abort', stop);
      deadline();
    }
  }
  async close() {
    this.closing = true;
    this.cancelIdle();
    this.resident?.stop();
    await this.resident?.ended;
    await this.queue;
    this.cache.clear();
  }
}
export { cliVerdict, combineScans, incompleteScan, scanVerdict } from './verdict.ts';
