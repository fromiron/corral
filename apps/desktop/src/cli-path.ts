import { execFileSync } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export interface CliPathReceipt {
  status: 'installed' | 'removed' | 'conflict' | 'shell_unsupported';
  command: string;
  target: string;
  pathChange: string | null;
  source?: string;
  manualDirectory?: string;
}

interface Installation {
  receipt: CliPathReceipt;
  shellLine?: string;
  appImage?: boolean;
  portable?: boolean;
}

interface WindowsPath {
  read(): string;
  write(value: string): void;
}

interface Options {
  runtime: string;
  home: string;
  userData: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  windowsPath?: WindowsPath;
}

const registryPath = 'HKCU\\Environment\\Path';
const registryScript = `
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
if ($env:CORRAL_WRITE_PATH -eq '1') {
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
  $key.SetValue('Path', $env:CORRAL_USER_PATH, $kind)
  Add-Type -Namespace Corral -Name Environment -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint flags, uint timeout, out System.UIntPtr result);'
  $result = [System.UIntPtr]::Zero
  [void][Corral.Environment]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
} else {
  $value = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value)))
}`;
function registry(env: NodeJS.ProcessEnv): WindowsPath {
  const call = (write: boolean, value = '') =>
    execFileSync(
      join(env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', registryScript],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...env, CORRAL_WRITE_PATH: write ? '1' : '0', CORRAL_USER_PATH: value },
      },
    );
  return {
    read: () => Buffer.from(call(false), 'base64').toString('utf8'),
    write: (value) => {
      call(true, value);
    },
  };
}

function readText(file: string) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function startupFile(options: Options, directory: string) {
  const { env, home, platform } = options;
  const suffix = directory === join(home, 'bin') ? 'bin' : '.local/bin';
  switch (basename(env.SHELL ?? '')) {
    case 'fish':
      return {
        file: join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fish/config.fish'),
        line: `fish_add_path --append --path "$HOME/${suffix}"`,
      };
    case 'zsh':
      return {
        file: join(env.ZDOTDIR || home, '.zshrc'),
        line: `export PATH="$PATH:$HOME/${suffix}"`,
      };
    case 'bash':
      if (platform === 'darwin') return null;
      return {
        file: join(home, '.bashrc'),
        line: `export PATH="$PATH:$HOME/${suffix}"`,
      };
    default:
      return null;
  }
}

function sameDirectory(left: string, right: string, windows: boolean) {
  const normalize = (value: string) =>
    windows ? value.replace(/[\\/]+$/, '').toLowerCase() : resolve(value);
  return normalize(left) === normalize(right);
}

export function createCliPath(options: Options) {
  const { runtime, home, userData, env, platform } = options;
  const windows = platform === 'win32';
  const stateFile = join(userData, 'cli-path.json');
  const managed = join(userData, 'cli-launcher');
  const saved = (): Installation | null => {
    const text = readText(stateFile);
    return text ? JSON.parse(text) : null;
  };
  const userPath = options.windowsPath ?? registry(env);
  const entries = (env.PATH ?? '').split(windows ? ';' : ':').filter(Boolean);
  const windowEntries = () => userPath.read().split(';').filter(Boolean);
  const names = windows ? ['corral.exe', 'corral.com', 'corral.bat', 'corral.cmd'] : ['corral'];

  function undo(installation: Installation) {
    const { command, pathChange } = installation.receipt;
    if (windows && pathChange) {
      userPath.write(
        windowEntries()
          .filter((dir) => !sameDirectory(dir, dirname(command), true))
          .join(';'),
      );
    }
    if (installation.shellLine && pathChange && existsSync(pathChange)) {
      const before = readText(pathChange);
      const lines = before.split('\n');
      const index = lines.indexOf(installation.shellLine);
      if (index >= 0) {
        lines.splice(index, 1);
        writeFileSync(pathChange, lines.join('\n'));
      }
    }
    if (
      !windows &&
      lstatSync(command, { throwIfNoEntry: false })?.isSymbolicLink() &&
      readlinkSync(command) === installation.receipt.target
    ) {
      rmSync(command);
    }
    if (installation.appImage) rmSync(join(managed, 'corral'), { force: true });
    if (installation.portable) rmSync(managed, { recursive: true, force: true });
  }

  async function install(): Promise<CliPathReceipt> {
    const prior = saved();
    if (prior) return prior.receipt;
    const portable = windows && Boolean(env.PORTABLE_EXECUTABLE_FILE);
    const bundle = portable ? managed : runtime;
    const shipped = join(bundle, 'bin', windows ? 'corral.cmd' : 'corral');
    const appImage = !windows ? env.APPIMAGE : undefined;
    const defaultBin = join(home, '.local/bin');
    const candidates = [defaultBin, join(home, 'bin')];
    const directory = windows
      ? dirname(shipped)
      : (entries.find((entry) => candidates.includes(entry)) ?? defaultBin);
    const command = windows ? shipped : join(directory, 'corral');
    const target = appImage
      ? join(managed, 'corral')
      : windows
        ? join(bundle, 'server/cli/src/main.js')
        : shipped;
    const receipt: CliPathReceipt = { status: 'installed', command, target, pathChange: null };
    if (appImage || portable) receipt.source = appImage || env.PORTABLE_EXECUTABLE_FILE;
    const installation: Installation = { receipt };
    const conflict = entries
      .flatMap((entry) => names.map((name) => join(entry, name)))
      .find((file) => {
        try {
          accessSync(file, windows ? constants.F_OK : constants.X_OK);
          return true;
        } catch {
          return false;
        }
      });
    if (conflict && !(windows && sameDirectory(conflict, command, true)))
      return { ...receipt, status: 'conflict', command: conflict };
    if (!windows && lstatSync(command, { throwIfNoEntry: false }))
      return { ...receipt, status: 'conflict' };
    const onPath = entries.some((entry) => sameDirectory(entry, directory, windows));
    const setup = windows || onPath ? null : startupFile(options, directory);
    if (!windows && !onPath && !setup) {
      receipt.status = 'shell_unsupported';
      receipt.manualDirectory = directory;
    }
    mkdirSync(userData, { recursive: true });
    try {
      if (portable) {
        const temporary = mkdtempSync(join(userData, 'cli-install-'));
        try {
          for (const part of ['bin', 'node.exe', 'server', 'apps/studio/dist']) {
            await cp(join(runtime, part), join(temporary, part), {
              recursive: true,
              mode: constants.COPYFILE_FICLONE,
            });
          }
          renameSync(temporary, managed);
          installation.portable = true;
        } finally {
          rmSync(temporary, { recursive: true, force: true });
        }
      }
      if (windows) {
        const values = windowEntries();
        if (!values.some((entry) => sameDirectory(entry, directory, true))) {
          userPath.write([...values, directory].join(';'));
          receipt.pathChange = registryPath;
        }
      } else {
        let launcher = shipped;
        if (appImage) {
          mkdirSync(managed, { recursive: true });
          launcher = join(managed, 'corral');
          const imageWord = `'${appImage.replaceAll("'", "'\"'\"'")}'`;
          writeFileSync(
            launcher,
            `#!/bin/sh\napp=${imageWord}\n${readFileSync(join(runtime, 'bin/appimage.sh'), 'utf8')}`,
            { mode: 0o755, flag: 'wx' },
          );
          installation.appImage = true;
        }
        mkdirSync(directory, { recursive: true });
        symlinkSync(launcher, command);
        if (setup) {
          const before = readText(setup.file);
          if (!before.split('\n').includes(setup.line)) {
            mkdirSync(dirname(setup.file), { recursive: true });
            appendFileSync(
              setup.file,
              `${before && !before.endsWith('\n') ? '\n' : ''}${setup.line}\n`,
            );
            receipt.pathChange = setup.file;
            installation.shellLine = setup.line;
          }
        }
      }
      writeFileSync(`${stateFile}.new`, JSON.stringify(installation), { mode: 0o600 });
      renameSync(`${stateFile}.new`, stateFile);
      return receipt;
    } catch (error) {
      undo(installation);
      throw error;
    }
  }

  let installing: Promise<CliPathReceipt> | null = null;
  return {
    status: () => saved()?.receipt ?? null,
    install: () =>
      (installing ??= install().finally(() => {
        installing = null;
      })),
    async remove(): Promise<CliPathReceipt> {
      if (installing) await installing;
      const prior = saved();
      if (!prior) return { status: 'removed', command: '', target: '', pathChange: null };
      undo(prior);
      rmSync(stateFile);
      return { ...prior.receipt, status: 'removed' };
    },
  };
}
