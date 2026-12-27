import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Readable } from 'node:stream';

interface CommandPathOptions {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  terminal: boolean;
  timeoutMs?: number;
}

function loginPath(shell: string, home: string, env: NodeJS.ProcessEnv, timeoutMs: number) {
  return new Promise<string>((resolve) => {
    const child = spawn(shell, ['-ilc', 'printf \'%s\' "$PATH" >&3'], {
      cwd: home,
      env,
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    const pathPipe = child.stdio[3] as Readable;
    let value = '';
    const stop = () => {
      clearTimeout(timer);
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
      pathPipe.destroy();
      resolve('');
    };
    const timer = setTimeout(stop, timeoutMs);
    pathPipe.setEncoding('utf8');
    pathPipe.on('data', (chunk: string) => {
      value += chunk;
      if (value.length > 65536) stop();
    });
    pathPipe.on('error', stop);
    child.once('error', stop);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 && !/[\0\r\n]/.test(value) ? value : '');
    });
  });
}

export function desktopCommandPath({
  platform,
  env,
  home,
  terminal,
  timeoutMs = 2500,
}: CommandPathOptions) {
  if (platform !== 'darwin' && platform !== 'linux')
    return { initial: env.PATH, ready: Promise.resolve(env.PATH) };
  const dirs = new Set((env.PATH ?? '').split(':').filter(Boolean));
  for (const dir of [
    ...(platform === 'darwin' ? ['/opt/homebrew/bin'] : []),
    '/usr/local/bin',
    join(home, '.local/bin'),
    '/usr/bin',
    '/bin',
  ]) {
    if (dirs.has(dir)) continue;
    try {
      if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) dirs.add(dir);
    } catch {}
  }
  const initial = [...dirs].join(':');
  const shell = env.SHELL;
  if (terminal || !shell || !isAbsolute(shell)) return { initial, ready: Promise.resolve(initial) };
  const ready = loginPath(
    shell,
    home,
    {
      PATH: initial,
      HOME: home,
      SHELL: shell,
      USER: env.USER,
      LOGNAME: env.LOGNAME,
      ZDOTDIR: env.ZDOTDIR,
      XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
    },
    timeoutMs,
  )
    .then((path) => {
      for (const entry of path.split(':')) if (isAbsolute(entry)) dirs.add(entry);
      return [...dirs].join(':');
    })
    .catch(() => initial);
  return { initial, ready };
}
