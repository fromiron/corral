import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type CodeGraphQuery,
  CodeResponse,
  type ContentSearch,
  type Scheduler,
} from '@corral/contracts';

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
type Launch = (
  binary: string,
  mode: '--serve' | '--search-contents',
) => ChildProcessWithoutNullStreams;
export const PARSER_VERSION = 'corral-graph-1';

const start: Launch = (binary, mode) =>
  spawn(binary, [mode], {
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

const maxFrame = 16 * 1024 * 1024;

function graphFrames(binding: CodeBinding, { files, ...query }: Operation) {
  if (files.length > 128) throw new Error('Code input too large');
  const hash = createHash('sha256').update(JSON.stringify([PARSER_VERSION, binding, query]));
  const envelope =
    Buffer.byteLength(JSON.stringify({ ...query, files: [], id: Number.MAX_SAFE_INTEGER })) + 1;
  const frames: CodeFile[][] = [];
  let batch: CodeFile[] = [];
  let size = envelope;
  for (const file of files) {
    if (Buffer.byteLength(file.text) > 1024 * 1024) throw new Error('Code input too large');
    const encoded = JSON.stringify(file);
    const length = Buffer.byteLength(encoded);
    if (length + envelope > maxFrame) throw new Error('Code input too large');
    hash.update(encoded);
    if (size + length + Number(!!batch.length) > maxFrame) {
      frames.push(batch);
      batch = [];
      size = envelope;
    }
    size += length + Number(!!batch.length);
    batch.push(file);
  }
  frames.push(batch);
  return { key: hash.digest('hex'), frames };
}

function graphCoverage(reply: CodeResponse, files: CodeFile[], op: Operation['op']) {
  const paths = new Set(files.map((file) => file.path));
  const missing = [...reply.unsupported, ...reply.summary.errors];
  if (
    reply.summary.files + missing.length !== paths.size ||
    reply.summary.matches !== reply.items.length ||
    missing.some((path) => !paths.delete(path)) ||
    reply.items.some((item) => !paths.has(item.file) || (op === 'scan') !== 'ruleId' in item)
  )
    throw new Error('Code helper returned invalid coverage');
}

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
  constructor(child: ChildProcessWithoutNullStreams, replyLimit = 2 * 1024 * 1024) {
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
      if (this.bytes > replyLimit) return this.stop();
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
    if (Buffer.byteLength(line) > maxFrame) throw new Error('Code input too large');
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

export interface ContentBatch {
  scannedFiles: number;
  skippedFiles: number;
  readBytes: number;
  truncated: boolean;
  candidate?: string;
  selection?: { sha256: string; lines: [number, string][] };
  toolHit?: { line: number; offset: number };
}

function contentBatch(reply: Wire, length: number, remaining: number, tool: boolean): ContentBatch {
  const { scannedFiles, skippedFiles, readBytes, truncated, candidate, selection, toolHit } = reply;
  const count = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const invalid = () => new Error('Invalid content search reply');
  if (
    !count(scannedFiles) ||
    !count(skippedFiles) ||
    !count(readBytes) ||
    readBytes > remaining ||
    typeof truncated !== 'boolean' ||
    (tool && truncated) ||
    scannedFiles + skippedFiles > length
  )
    throw invalid();
  const result: ContentBatch = { scannedFiles, skippedFiles, readBytes, truncated };
  if (candidate === undefined && selection === undefined && toolHit === undefined) {
    if (!truncated && scannedFiles + skippedFiles !== length) throw invalid();
    return result;
  }
  if (truncated || !scannedFiles) throw invalid();
  if (selection !== undefined) {
    if (
      tool ||
      candidate !== undefined ||
      toolHit !== undefined ||
      !selection ||
      typeof selection !== 'object' ||
      !('sha256' in selection) ||
      typeof selection.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(selection.sha256) ||
      !('lines' in selection) ||
      !Array.isArray(selection.lines) ||
      !selection.lines.length ||
      selection.lines.length > 256
    )
      throw invalid();
    let previous = -1;
    let bytes = 0;
    for (const row of selection.lines) {
      if (
        !Array.isArray(row) ||
        row.length !== 2 ||
        !count(row[0]) ||
        row[0] <= previous ||
        typeof row[1] !== 'string' ||
        !row[1] ||
        /[\0\r\n]/.test(row[1])
      )
        throw invalid();
      previous = row[0];
      bytes += Buffer.byteLength(row[1]);
      if (bytes + previous > Math.min(readBytes, 1024 * 1024)) throw invalid();
    }
    result.selection = { sha256: selection.sha256, lines: selection.lines };
  } else if (toolHit !== undefined) {
    if (
      !tool ||
      candidate !== undefined ||
      !toolHit ||
      typeof toolHit !== 'object' ||
      !('line' in toolHit) ||
      !('offset' in toolHit) ||
      !count(toolHit.line) ||
      !count(toolHit.offset) ||
      !toolHit.line ||
      toolHit.line > toolHit.offset + 1 ||
      toolHit.offset >= Math.min(readBytes, 1024 * 1024)
    )
      throw invalid();
    result.toolHit = { line: toolHit.line, offset: toolHit.offset };
  } else {
    if (
      typeof candidate !== 'string' ||
      candidate.includes('\0') ||
      Buffer.byteLength(candidate) > Math.min(1024 * 1024, readBytes)
    )
      throw invalid();
    result.candidate = candidate;
  }
  return result;
}

export class CodeEngine {
  private readonly options: Options;
  private resident: Resident | undefined;
  private readonly scans = new Set<Resident>();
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
  get scanning() {
    return this.scans.size > 0;
  }
  openContentScan(
    root: string,
    input: Pick<ContentSearch, 'query' | 'caseSensitive'> & { tool?: boolean },
    signal?: AbortSignal,
  ) {
    if (process.platform === 'win32' || this.closing || this.scans.size >= 4 || signal?.aborted)
      return;
    const helper = (this.options.helper ?? builtCodeHelperPath)();
    if (!helper) return;
    const { query, tool = false } = input;
    const caseSensitive = input.caseSensitive || !/\p{Cased}|\u0307/iu.test(query);
    const ambiguous = tool ? /[\u0080-\u{10ffff}i]/iu : /[\u0080-\u{10ffff}]/iu;
    const ascii = caseSensitive
      ? ''
      : (query.split(ambiguous).sort((a, b) => b.length - a.length)[0] ?? '');
    const worker = new Resident(
      (this.options.launch ?? start)(helper, '--search-contents'),
      6 * 1024 * 1024 + 1024,
    );
    this.scans.add(worker);
    const stop = () => worker.stop();
    const after = this.options.timers?.after.bind(this.options.timers) ?? schedule;
    const deadline = after(30000, stop);
    signal?.addEventListener('abort', stop, { once: true });
    const ended = worker.ended.then(() => {
      this.scans.delete(worker);
      signal?.removeEventListener('abort', stop);
      deadline();
    });
    return {
      async next(files: { path: string; bytes: number }[], remaining: number) {
        const reply = await worker.send({
          root,
          query,
          caseSensitive,
          ascii,
          tool,
          files,
          remaining,
        });
        signal?.throwIfAborted();
        return contentBatch(reply, files.length, remaining, tool);
      },
      close() {
        stop();
        return ended;
      },
    };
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
    const { key, frames } = graphFrames(binding, request);
    const cached = this.cache.get(key);
    if (cached) return structuredClone(cached);
    this.cancelIdle();
    const helper = (this.options.helper ?? builtCodeHelperPath)();
    if (!helper) throw new Error('Code helper unavailable');
    const fresh = !this.resident || this.resident.closed;
    if (fresh) this.resident = new Resident((this.options.launch ?? start)(helper, '--serve'));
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
      const parts: CodeResponse[] = [];
      for (const files of frames) {
        signal?.throwIfAborted();
        if (parts.length) authorize();
        const part = CodeResponse.parse(await worker.send({ ...request, files }));
        graphCoverage(part, files, request.op);
        parts.push(part);
      }
      const items = parts.flatMap((part) => part.items);
      const reply = CodeResponse.parse({
        id: parts[0]!.id,
        rules: [...new Set(parts.flatMap((part) => part.rules))].sort(),
        items: items.slice(0, 512),
        unsupported: parts.flatMap((part) => part.unsupported),
        truncated: items.length > 512 || parts.some((part) => part.truncated),
        summary: {
          files: parts.reduce((count, part) => count + part.summary.files, 0),
          errors: parts.flatMap((part) => part.summary.errors),
          matches: Math.min(512, items.length),
        },
      });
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
    const scans = [...this.scans];
    for (const scan of scans) scan.stop();
    await Promise.all([this.resident?.ended, ...scans.map((scan) => scan.ended)]);
    await this.queue;
    this.cache.clear();
  }
}
export { cliVerdict, combineScans, incompleteScan, scanVerdict } from './verdict.ts';
