import { spawnSync } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { linuxSystemMounts } from '@corral/adapter-pi';
import type { Scheduler } from '@corral/contracts';

export function isolatedChecksAvailable(): boolean {
  if (process.platform !== 'linux') return false;
  const probe = spawnSync(
    '/usr/bin/bwrap',
    [
      '--unshare-all',
      '--as-pid-1',
      '--new-session',
      '--die-with-parent',
      '--cap-drop',
      'ALL',
      '--clearenv',
      ...linuxSystemMounts(),
      '--',
      '/usr/bin/true',
    ],
    { stdio: 'ignore', timeout: 2000 },
  );
  return !probe.error && probe.status === 0;
}

export async function detachArmHardlinks(root: string) {
  const directories = [root];
  for (const directory of directories) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (directory === root && entry.name === '.git') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) directories.push(path);
      if (!entry.isFile() || (await lstat(path)).nlink === 1) continue;
      const staging = await mkdtemp(join(directory, '.corral-arm-'));
      try {
        const copy = join(staging, 'file');
        await copyFile(path, copy, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        await rename(copy, path);
      } finally {
        await rm(staging, { force: true, recursive: true });
      }
    }
  }
}

/** Same namespace boundary as the Pi sandbox; only the captured check copy is writable. */
export async function isolatedCheckLaunch(
  directory: string,
  executable: string,
  argv: string[],
  commandOptions?: { cwd: string; environment?: Record<string, string> },
) {
  if (process.platform !== 'linux' || !existsSync('/usr/bin/bwrap'))
    throw new Error('Linux check isolation requires bubblewrap; no fallback was started');
  const source = await realpath(executable);
  const path = relative(await realpath(directory), source);
  const inCopy = path !== '..' && !path.startsWith('../') && !isAbsolute(path);
  if (!inCopy && !source.startsWith('/usr/') && source !== (await realpath(process.execPath)))
    throw new Error(
      'isolated check executable must be in the captured tree or the system toolchain',
    );
  const command = inCopy ? `/workspace/${path}` : '/check-executable';
  return {
    executable: '/usr/bin/bwrap',
    args: [
      '--unshare-all',
      '--new-session',
      '--die-with-parent',
      '--cap-drop',
      'ALL',
      '--clearenv',
      '--as-pid-1',
      ...(commandOptions ? [] : ['--json-status-fd', '3']),
      ...linuxSystemMounts(),
      '--tmpfs',
      '/usr/local',
      ...(existsSync('/usr/lib/node_modules') ? ['--tmpfs', '/usr/lib/node_modules'] : []),
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--tmpfs',
      '/home',
      '--dir',
      '/home/check',
      '--bind',
      resolve(directory),
      '/workspace',
      '--ro-bind',
      '/dev/null',
      '/workspace/.git',
      ...(!inCopy ? ['--ro-bind', source, command] : []),
      '--dir',
      '/usr/local/bin',
      '--ro-bind',
      process.execPath,
      '/usr/local/bin/node',
      '--setenv',
      'HOME',
      '/home/check',
      '--setenv',
      'XDG_CONFIG_HOME',
      '/home/check',
      '--setenv',
      'PATH',
      '/usr/local/bin:/usr/bin:/bin',
      '--setenv',
      'LANG',
      'C.UTF-8',
      '--setenv',
      'CI',
      '1',
      '--setenv',
      'GIT_CONFIG_NOSYSTEM',
      '1',
      '--setenv',
      'GIT_TERMINAL_PROMPT',
      '0',
      '--setenv',
      'NPM_CONFIG_USERCONFIG',
      '/home/check/npmrc',
      '--setenv',
      'NPM_CONFIG_GLOBALCONFIG',
      '/home/check/global-npmrc',
      ...Object.entries(commandOptions?.environment ?? {}).flatMap(([name, value]) => [
        '--setenv',
        name,
        value,
      ]),
      '--chdir',
      resolve('/workspace', commandOptions?.cwd ?? '.'),
      '--',
      command,
      ...argv,
    ],
  };
}

/** An exited namespace init kills every descendant, including processes that detached. */
export async function checkNamespaceGone(
  pid: number,
  namespace: number,
  timers: Scheduler,
): Promise<boolean> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      if ((await readlink(`/proc/${pid}/ns/pid`)) !== `pid:[${namespace}]`) return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
    await new Promise<void>((resolve) => timers.after(50, resolve));
  }
  return false;
}
