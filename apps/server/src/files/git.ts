import { execFile } from 'node:child_process';
import { GitReceiptOutput } from './user-git-output.ts';

// Git as a bounded child process: argv only, never a shell string. Hooks, fsmonitor,
// pagers and external diff helpers are switched off; prompts never wait for input. Repository
// filters may still run on `add` (clean filters), which is why worktrees and checks need the
// person to trust the repository first.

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
    const child = execFile(
      'git',
      [...SAFE_CONFIG, ...args],
      {
        cwd,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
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
            options.maxBuffer &&
            stdout.length >= options.maxBuffer &&
            (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ) {
            resolve({ stdout: stdout.subarray(0, options.maxBuffer), stderr: '', truncated: true });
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
