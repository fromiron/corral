import { spawn } from 'node:child_process';
import { existsSync, readlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export interface CanvasDocument {
  studio: string;
  url: string;
  html: string;
  headers: Record<string, string>;
}
export function canvasProcess(
  input: CanvasDocument,
  binary: string,
  entry?: string,
  timeout = 60_000,
) {
  const display = process.env.WAYLAND_DISPLAY;
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (
    process.platform !== 'linux' ||
    !runtime ||
    !display ||
    !/^wayland-[0-9]+$/.test(display) ||
    !existsSync(join(runtime, display))
  )
    throw new Error('Canvas isolation unavailable');
  const files = ['/usr', '/lib', '/lib64', '/bin', '/etc/fonts', '/etc/ld.so.cache'].filter(
    existsSync,
  );
  const child = spawn(
    '/usr/bin/bwrap',
    [
      '--unshare-all',
      '--die-with-parent',
      '--cap-drop',
      'ALL',
      ...files.flatMap((path) => ['--ro-bind', path, path]),
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--dir',
      '/tmp/home',
      '--perms',
      '0700',
      '--dir',
      '/tmp/display',
      '--ro-bind',
      join(runtime, display),
      '/tmp/display/wayland-0',
      '--ro-bind',
      dirname(binary),
      '/opt/electron',
      ...(entry ? ['--ro-bind', dirname(entry), '/opt/viewer'] : []),
      '--chdir',
      '/tmp',
      '--',
      `/opt/electron/${basename(binary)}`,
      ...(entry ? [`/opt/viewer/${basename(entry)}`] : []),
      '--corral-canvas-viewer',
      '--user-data-dir=/tmp/profile',
      '--ozone-platform=wayland',
      '--disable-gpu',
      '--dns-prefetch-disable',
    ],
    {
      env: {
        HOME: '/tmp/home',
        XDG_RUNTIME_DIR: '/tmp/display',
        WAYLAND_DISPLAY: 'wayland-0',
        PATH: '/usr/bin',
        CORRAL_PARENT_NET: readlinkSync('/proc/self/ns/net'),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(new Error('Canvas isolation unavailable')));
    child.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error('Canvas viewer closed')),
    );
  });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(input));
  const deadline = setTimeout(() => child.kill('SIGKILL'), timeout);
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once('data', (chunk) =>
      chunk.toString().trim() === 'ready'
        ? resolve()
        : reject(new Error('Canvas failed to initialize')),
    );
    void closed.then(() => reject(new Error('Canvas closed before loading')), reject);
  });
  void closed.finally(() => clearTimeout(deadline)).catch(() => {});
  return { ready, closed, stop: () => child.kill('SIGKILL') };
}
