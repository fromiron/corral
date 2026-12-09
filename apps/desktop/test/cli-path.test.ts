import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createCliPath } from '../src/cli-path.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "corral's path "));
  roots.push(home);
  const runtime = join(home, 'App', 'resources', 'runtime');
  const userData = join(home, 'app data');
  mkdirSync(join(runtime, 'server/cli/src'), { recursive: true });
  cpSync(new URL('../cli-bin/', import.meta.url), join(runtime, 'bin'), { recursive: true });
  writeFileSync(
    join(runtime, 'server/cli/src/main.js'),
    'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = 3;',
  );
  cpSync(process.execPath, join(runtime, 'node'));
  const env = { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' };
  const options = { runtime, userData, home, env, platform: 'linux' as const };
  return { ...options, options };
}

it.runIf(process.platform !== 'win32')(
  'installs the shipped command for a new shell, forwards arguments and exit code, and undoes only its own changes after reopening',
  async () => {
    const { home, runtime, options } = fixture();
    const rc = join(home, '.zshrc');
    writeFileSync(rc, 'export KEEP=1\n');
    const installer = createCliPath(options);
    const receipt = await installer.install();
    expect(receipt).toMatchObject({
      status: 'installed',
      command: join(home, '.local/bin/corral'),
      target: join(runtime, 'bin/corral'),
      pathChange: rc,
    });
    expect(readlinkSync(receipt.command)).toBe(receipt.target);
    expect(await installer.install()).toEqual(receipt);
    const result = spawnSync(
      '/bin/sh',
      ['-c', '. "$HOME/.zshrc" && corral "$@"', 'sh', 'arg with spaces', '--json'],
      { env: { ...options.env, HOME: home }, encoding: 'utf8' },
    );
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toEqual(['arg with spaces', '--json']);
    writeFileSync(rc, 'export LATER=1\n', { flag: 'a' });
    const reopened = createCliPath(options);
    expect(reopened.status()).toEqual(receipt);
    expect((await reopened.remove()).status).toBe('removed');
    expect(existsSync(receipt.command)).toBe(false);
    expect(readFileSync(rc, 'utf8').trim()).toBe('export KEEP=1\nexport LATER=1');
  },
);

it.runIf(process.platform !== 'win32')(
  'keeps an existing command intact and reports the path of the conflict',
  async () => {
    const { home, options } = fixture();
    const dir = join(home, 'bin');
    mkdirSync(dir);
    const command = join(dir, 'corral');
    writeFileSync(command, 'existing command', { mode: 0o755 });
    const installer = createCliPath({ ...options, env: { ...options.env, PATH: dir } });
    expect(await installer.install()).toMatchObject({ status: 'conflict', command });
    expect(readFileSync(command, 'utf8')).toBe('existing command');
    expect(existsSync(join(home, '.zshrc'))).toBe(false);
  },
);

it.runIf(process.platform === 'linux')(
  'opens the installed AppImage after its original mount has gone, including extraction without FUSE',
  async () => {
    const { home, options, runtime } = fixture();
    const image = join(home, "portable's Corral.AppImage");
    writeFileSync(
      image,
      [
        '#!/bin/sh',
        'case "$1" in',
        '--appimage-mount) exit 1 ;;',
        '--appimage-extract) mkdir -p squashfs-root/resources && ln -s "$FIXTURE_ARCHIVE" squashfs-root/resources/runtime ;;',
        'esac',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const installer = createCliPath({ ...options, env: { ...options.env, APPIMAGE: image } });
    const receipt = await installer.install();
    expect(receipt.source).toBe(image);
    expect(readlinkSync(receipt.command)).toBe(receipt.target);
    const archive = join(home, 'archive');
    renameSync(runtime, archive);
    const call = spawnSync(receipt.command, ['two words', '--json'], {
      env: { ...process.env, FIXTURE_ARCHIVE: archive },
      encoding: 'utf8',
    });
    expect(call.status).toBe(3);
    expect(JSON.parse(call.stdout)).toEqual(['two words', '--json']);
    await installer.remove();
    expect(existsSync(receipt.target)).toBe(false);
  },
);

it('keeps the portable Windows command available after extraction is removed and preserves other user PATH entries on undo', async () => {
  const { options, runtime, home } = fixture();
  cpSync(join(runtime, 'node'), join(runtime, 'node.exe'));
  mkdirSync(join(runtime, 'apps/studio/dist'), { recursive: true });
  writeFileSync(join(runtime, 'apps/studio/dist/index.html'), 'Studio');
  let path = '%USERPROFILE%\\bin';
  const windowsPath = {
    read: () => path,
    write: (value: string) => {
      path = value;
    },
  };
  const installer = createCliPath({
    ...options,
    platform: 'win32',
    env: { PATH: '', PORTABLE_EXECUTABLE_FILE: join(home, 'Corral portable.exe') },
    windowsPath,
  });
  const receipt = await installer.install();
  expect(receipt.status).toBe('installed');
  expect(receipt.command).toMatch(/corral\.cmd$/);
  expect(path.split(';')).toEqual(['%USERPROFILE%\\bin', dirname(receipt.command)]);
  rmSync(runtime, { recursive: true });
  expect(readFileSync(receipt.command, 'utf8')).toContain('node.exe');
  expect(existsSync(receipt.target)).toBe(true);
  path += ';later';
  await installer.remove();
  expect(path).toBe('%USERPROFILE%\\bin;later');
  expect(existsSync(receipt.command)).toBe(false);
});

it.runIf(process.platform !== 'win32')(
  'leaves a usable CLI link and the existing macOS login profile when the shell needs manual PATH setup',
  async () => {
    const { home, options } = fixture();
    const profile = join(home, '.profile');
    writeFileSync(profile, 'export KEEP=1\n');
    const installer = createCliPath({
      ...options,
      platform: 'darwin',
      env: { ...options.env, SHELL: '/bin/bash' },
    });
    const receipt = await installer.install();
    expect(receipt.status).toBe('shell_unsupported');
    expect(receipt.pathChange).toBeNull();
    expect(readlinkSync(receipt.command)).toBe(receipt.target);
    expect(spawnSync(receipt.command, ['two words']).status).toBe(3);
    expect(existsSync(join(home, '.bash_profile'))).toBe(false);
    await installer.remove();
    expect(readFileSync(profile, 'utf8')).toBe('export KEEP=1\n');
    expect(existsSync(receipt.command)).toBe(false);
  },
);
