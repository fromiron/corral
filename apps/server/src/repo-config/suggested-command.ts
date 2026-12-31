import { posix } from 'node:path';
import type { CaptureLaunch, VisualCapturePreparation } from '@corral/contracts';
import { redactCredentials } from '@corral/core';
import { frozenRecipe, npmRecipe } from '../files/check-preparation.ts';
import { ContentReviewRequired } from './decisions.ts';

const substitutions = /\$(?:\{(HOST|PORT)\}|(HOST|PORT)\b)/g;
const packageManager = /^(?:npm|pnpm|yarn|bun)$/;
const unsafeProgram =
  /^(?:sudo|doas|su|cmd|powershell|pwsh|bash|sh|dash|zsh|fish|env|exec|command|eval|xargs|nohup|npx|corepack|pipx|apt(?:-get)?|apk|brew|yum|dnf|pacman|zypper|snap|winget|choco|install)$/i;
const unsafeOption =
  /^(?:-g|-U|--(?:global|system|user|prefix|root|target|break-system-packages|exec|eval|command|script-shell|config|cwd|directory))(?:=|$)/i;

function argv(command: string, launch = false) {
  const [executable, ...words] = command.split(/ +/);
  if (
    !executable ||
    !/^(?:\.\/)?[a-zA-Z0-9_][\w+.-]*(?:\/[\w+.-]+)*$/.test(executable) ||
    words.length > 128 ||
    redactCredentials(command) !== command
  )
    throw new ContentReviewRequired();
  const bin = posix
    .basename(executable)
    .toLowerCase()
    .replace(/\.exe$/, '');
  if (
    unsafeProgram.test(bin) ||
    /\.(?:cmd|bat|ps1)$/i.test(executable) ||
    (packageManager.test(bin) && executable !== bin)
  )
    throw new ContentReviewRequired();
  const args = launch ? words.map((word) => word.replace(/(^|=)"([^"]+)"$/, '$1$2')) : words;
  const python = /^python[\d.]*$/.test(bin);
  const pythonPip = python && args[0] === '-m' && args[1] === 'pip';
  const interpreter = /^(?:python[\d.]*|node|ruby|perl|php|deno|bun)$/.test(bin);
  for (const [index, word] of [executable, ...args].entries()) {
    const literal = launch ? word.replace(substitutions, 'value') : word;
    const port =
      launch && word === '-p' && index > 1 && /^\$(?:PORT|\{PORT\})$/.test(args[index] ?? '');
    if (
      !/^[a-zA-Z0-9_@.,:+/=-]+$/.test(literal) ||
      /(?:^|[=:/])(?:\.\.|\.git|\.corral(?:-state)?)(?:\/|$)|(?:^|[=:])\/|\/\//i.test(literal) ||
      (unsafeOption.test(word) && !(python && word === '-u')) ||
      (interpreter && !pythonPip && !port && /^(?:-[ceEpr]|--print|eval)(?:$|=)/.test(word))
    )
      throw new ContentReviewRequired();
  }
  return { executable, args, bin, pythonPip };
}

export function suggestedLaunch(command: string) {
  const { executable, args, bin } = argv(command, true);
  const script = packageManager.test(bin) && (bin !== 'bun' || args[0] === 'run');
  if (
    (script && !/^(?:run|start|dev|serve|preview)$/.test(args[0] ?? '')) ||
    /^(?:pip[\d.]*|composer|gem)$/.test(bin) ||
    args.some((word) => /^(?:install|ci|add|sync|restore|--install)$/i.test(word)) ||
    (bin.startsWith('python') && args.includes('pip')) ||
    (bin === 'bun' && ['i', 'x'].includes(args[0] ?? ''))
  )
    throw new ContentReviewRequired();
  return { executable, args, script };
}

export function suggestedStart(command: string, port: number) {
  const { executable, args } = suggestedLaunch(command);
  return {
    executable,
    args: args.map((arg) =>
      arg.replace(substitutions, (_, braced, plain) =>
        (braced ?? plain) === 'HOST' ? '127.0.0.1' : String(port),
      ),
    ),
  };
}

function fixedInstall(
  executable: string,
  args: string[],
  actions: string[],
  approved: readonly string[],
) {
  if (
    !actions.includes(args[0] ?? '') ||
    args.slice(1).some((arg) => !approved.slice(1).includes(arg))
  )
    throw new ContentReviewRequired();
  return [executable, ...approved].join(' ');
}

export function suggestedInstall(command: string) {
  const { executable, args, bin, pythonPip } = argv(command);
  if (bin === 'npm')
    return {
      preparation: npmRecipe.method,
      command: fixedInstall(bin, args, ['ci', 'install', 'i'], npmRecipe.args),
    };
  if (bin === 'pnpm')
    return {
      preparation: frozenRecipe.method,
      command: fixedInstall(bin, args, ['install', 'i'], frozenRecipe.args),
    };
  if (bin === 'yarn' || bin === 'bun')
    return {
      command: fixedInstall(
        bin,
        args,
        ['install'],
        ['install', '--frozen-lockfile', '--ignore-scripts'],
      ),
    };
  if (bin === 'composer')
    return {
      command: fixedInstall(
        bin,
        args,
        ['install'],
        ['install', '--no-plugins', '--no-scripts', '--no-interaction'],
      ),
    };
  const pip = /^pip[\d.]*$/.test(bin);
  if (pip || pythonPip) {
    const rest = args.slice(pythonPip ? 2 : 0);
    if (rest.shift() !== 'install') throw new ContentReviewRequired();
    const requirements: string[] = [];
    while (rest.length) {
      const option = rest.shift();
      if (!option) throw new ContentReviewRequired();
      if (['--no-index', '--no-deps', '--require-hashes', '--no-cache-dir'].includes(option))
        continue;
      const path = rest.shift();
      if (!path || !['-r', '--requirement', '-c', '--constraint'].includes(option))
        throw new ContentReviewRequired();
      requirements.push(path);
    }
    if (!requirements.length) throw new ContentReviewRequired();
    return { command, requirements };
  }
  if (
    /^(?:make|gmake|cmake|gem|cargo|go|dotnet|uv|pipenv)$/.test(bin) &&
    args.some((arg) => /^(?:--install|install|tool)$/i.test(arg))
  )
    throw new ContentReviewRequired();
  return { command, executable, args };
}

export function suggestedPreparation(launch: CaptureLaunch): VisualCapturePreparation | undefined {
  return launch.installCommand ? suggestedInstall(launch.installCommand).preparation : undefined;
}
