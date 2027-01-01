import { execFile } from 'node:child_process';
import { GitReceiptOutput } from './user-git-output.ts';

// Git as a bounded child process: argv only, never a shell string. Hooks, fsmonitor,
// pagers and external diff helpers are switched off; prompts never wait for input. Repository
// filters may still run on `add` (clean filters): a linked folder runs on this computer.

const SAFE_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.pager=cat',
  '-c',
  'core.quotePath=false',
  '-c',
  'diff.external=',
  '-c',
  'gc.auto=0',
];

export class GitError extends Error {
  readonly code: number | null;
  readonly stdout?: Buffer;
  readonly receiptMessage?: string;
  constructor(message: string, code: number | null, stdout?: Buffer, receiptMessage?: string) {
    super(message);
    this.code = code;
    this.stdout = stdout;
    this.receiptMessage = receiptMessage;
  }
}

export interface GitResult {
  truncated?: true;
  stdout: Buffer;
  stderr: string;
}

export function git(
  cwd: string,
  args: string[],
  options: {
    env?: Record<string, string>;
    maxBuffer?: number;
    allowTruncatedStdout?: boolean;
    input?: Buffer;
    signal?: AbortSignal;
  } = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const maxBuffer = options.maxBuffer ?? 64 * 1024 * 1024;
    const child = execFile(
      'git',
      [...SAFE_CONFIG, ...args],
      {
        cwd,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: process.env.HOME ?? '',
          LANG: 'C.UTF-8',
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          ...options.env,
        },
        timeout: 60_000,
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (
            options.allowTruncatedStdout &&
            stdout.length >= maxBuffer &&
            (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ) {
            resolve({ stdout: stdout.subarray(0, maxBuffer), stderr: '', truncated: true });
            return;
          }
          const code = typeof error.code === 'number' ? error.code : null;
          const diagnostic = stderr.toString();
          const output = new GitReceiptOutput(cwd);
          output.write(diagnostic);
          reject(
            new GitError(
              `git ${args[0]} failed: ${diagnostic.trim().slice(0, 300)}`,
              code,
              code === 1 && stdout.length <= 1024 * 1024 ? stdout : undefined,
              output.finish(),
            ),
          );
          return;
        }
        resolve({ stdout, stderr: stderr.toString() });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(options.input);
  });
}

export async function gitText(cwd: string, args: string[], env?: Record<string, string>) {
  return (await git(cwd, args, env ? { env } : {})).stdout.toString('utf8').trim();
}

type BlobOptions = { env?: Record<string, string>; signal?: AbortSignal };

export async function blobSizes(cwd: string, blobs: string[], options: BlobOptions) {
  const sizes = new Map<string, number>();
  if (!blobs.length) return sizes;
  const { stdout } = await git(
    cwd,
    ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'],
    { ...options, input: Buffer.from(`${blobs.join('\n')}\n`) },
  );
  for (const line of stdout.toString('utf8').split('\n')) {
    const [name, type, size] = line.split(' ');
    if (name && type === 'blob' && size) sizes.set(name, Number(size));
  }
  return sizes;
}

export async function readBlobBatch(
  cwd: string,
  requested: ReadonlyMap<string, number | { maxBytes: number }>,
  options: BlobOptions,
  runGit = git,
) {
  const bodies = new Map<string, Buffer>();
  if (!requested.size) return bodies;
  let maxBuffer = 0;
  for (const [blob, size] of requested)
    maxBuffer += (typeof size === 'number' ? size : size.maxBytes) + blob.length + 32;
  const { stdout } = await runGit(cwd, ['cat-file', '--batch'], {
    ...options,
    input: Buffer.from(`${[...requested.keys()].join('\n')}\n`),
    maxBuffer,
  });
  let offset = 0;
  for (const [blob, expected] of requested) {
    let size: number;
    if (typeof expected === 'number') size = expected;
    else {
      const newline = stdout.indexOf(10, offset);
      if (newline < offset || newline > offset + blob.length + 31)
        throw new GitError('Comparison blob unavailable', null);
      size = Number(stdout.toString('utf8', offset + blob.length + ' blob '.length, newline));
      if (!Number.isSafeInteger(size) || size < 0 || size > expected.maxBytes)
        throw new GitError('Comparison blob unavailable', null);
    }
    const header = Buffer.from(`${blob} blob ${size}\n`);
    const start = offset + header.length;
    const end = start + size;
    if (!stdout.subarray(offset, start).equals(header) || stdout[end] !== 10)
      throw new GitError('Comparison blob unavailable', null);
    bodies.set(blob, stdout.subarray(start, end));
    offset = end + 1;
  }
  if (offset !== stdout.length) throw new GitError('Comparison blob unavailable', null);
  return bodies;
}

/** Check snapshots must not run repository clean/smudge/process filters on the host. */
export async function checkGitEnvironment(cwd: string): Promise<Record<string, string>> {
  const env: Record<string, string> = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1' };
  let keys: string[];
  try {
    keys = (
      await git(
        cwd,
        [
          'config',
          '--null',
          '--name-only',
          '--get-regexp',
          '^filter\\..*\\.(clean|smudge|process|required)$',
        ],
        { env },
      )
    ).stdout
      .toString()
      .split('\0')
      .filter(Boolean);
  } catch (error) {
    if (!(error instanceof GitError) || error.code !== 1) throw error;
    keys = [];
  }
  const overrides = new Map(keys.map((key) => [key, key.endsWith('.required') ? 'false' : '']));
  env.GIT_CONFIG_COUNT = String(overrides.size);
  [...overrides].forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}
