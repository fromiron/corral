import { spawn } from 'node:child_process';

export type GhResult = {
  code: number | 'missing' | 'timeout';
  stdout: string;
  stderr?: string;
  truncated?: true;
};
export type GhRunner = (args: string[], input?: string) => Promise<GhResult>;

export function isGhSignedOut(result: GhResult) {
  return (
    result.code === 4 ||
    (typeof result.code === 'number' &&
      result.code !== 0 &&
      /\bHTTP\s+401\b|^(?:To get started with GitHub CLI, please run:|You are not logged into any GitHub hosts\b)/im.test(
        result.stderr ?? '',
      ))
  );
}

export function ghReadFailure(result: GhResult) {
  if (result.code === 'missing') return 'gh_missing';
  return isGhSignedOut(result) ? 'gh_signed_out' : 'read_failed';
}

export async function repositoryReadFailure(gh: GhRunner, result: GhResult) {
  const kind = ghReadFailure(result);
  if (
    kind !== 'read_failed' ||
    !/\bHTTP\s+404\b|could not resolve to a Repository\b/i.test(result.stderr ?? '')
  )
    return kind;
  const account = await gh(['api', 'user', '--jq', '.id']);
  return ghReadFailure(account);
}

const GITHUB_REMOTE =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export function parseGitHubRemote(url: string): { owner: string; name: string } | null {
  const match = GITHUB_REMOTE.exec(url.trim());
  return match?.[1] &&
    match[2] &&
    ![match[1], match[2]].some((part) => part === '.' || part === '..')
    ? { owner: match[1], name: match[2] }
    : null;
}

export class GhOutputLimit extends Error {
  constructor() {
    super('GitHub output exceeded the 4 MiB read limit.');
  }
}

export const OUTPUT_LIMIT = 4 * 1024 * 1024;

export function ghRunner(options: { cwd: string; timeoutMs?: number }): GhRunner {
  return (args, input) =>
    new Promise((resolve) => {
      const child = spawn('gh', args, {
        cwd: options.cwd,
        env: {
          ...process.env,
          GH_HOST: 'github.com',
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
          GH_PAGER: 'cat',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
      let bytes = 0;
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result: GhResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish({ code: 'timeout', stdout, stderr });
      }, options.timeoutMs ?? 30_000);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > OUTPUT_LIMIT) {
          child.kill('SIGKILL');
          finish({ code: 1, stdout: '', stderr: 'gh output exceeds 4 MiB', truncated: true });
        } else stdout += chunk;
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        if (stderr.length < 64 * 1024) stderr += chunk;
      });
      child.on('error', (error: NodeJS.ErrnoException) =>
        finish({ code: error.code === 'ENOENT' ? 'missing' : 1, stdout, stderr }),
      );
      child.on('close', (code) => finish({ code: code ?? 1, stdout, stderr }));
    });
}
