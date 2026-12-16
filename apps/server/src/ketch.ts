import { type ExecFileOptionsWithStringEncoding, execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { LiveSearch } from './inputs.ts';
import { InputError } from './safe-http.ts';

type Run = (
  file: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
) => Promise<{ stdout: string }>;

export async function ketchExecutable() {
  try {
    const cli = createRequire(import.meta.resolve('ketch-cli/package.json'));
    const pkg = cli.resolve(`@ketch-cli/${process.platform}-${process.arch}/package.json`);
    const file = join(dirname(pkg), 'bin', process.platform === 'win32' ? 'ketch.exe' : 'ketch');
    await access(file, constants.X_OK);
    return file;
  } catch {
    throw new InputError('web search unavailable');
  }
}

export function ketchWebSearch(maxRequests?: number, run: Run = promisify(execFile)): LiveSearch {
  return {
    enabled: true,
    ...(maxRequests !== undefined ? { maxRequests } : {}),
    async search({ query, limit, signal, dispatch }) {
      const file = await ketchExecutable();
      const cwd = dirname(file);
      const key = process.env.KETCH_BRAVE_API_KEY || process.env.BRAVE_SEARCH_API_KEY;
      const env = {
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        KETCH_CONFIG: join(cwd, 'corral-search.json'),
        ...(key ? { KETCH_BACKEND: 'brave', KETCH_BRAVE_API_KEY: key } : {}),
      };
      signal.throwIfAborted();
      dispatch();
      try {
        const { stdout } = await run(
          file,
          ['search', '--json', '--limit', String(limit), '--', query],
          {
            cwd,
            env,
            signal,
            encoding: 'utf8',
            windowsHide: true,
            shell: false,
            maxBuffer: 2 * 1024 * 1024,
            killSignal: 'SIGKILL',
          },
        );
        return JSON.parse(stdout);
      } catch {
        signal.throwIfAborted();
        throw new InputError('web search failed');
      }
    },
  };
}
