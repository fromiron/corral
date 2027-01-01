import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { canonicalJson } from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import {
  frozenRecipe,
  npmRecipe,
  preparationInputs,
  readNpmPreparationInputs,
} from '../files/check-preparation.ts';
import { readBytes, scopedPath } from './paths.ts';

export const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const hashValue = (value: unknown) => digest(canonicalJson(value));
export type DisplayCommand = string | string[];
export interface EntryContent {
  id: string;
  kind: 'check' | 'scenario' | 'setup' | 'mcp' | 'lsp' | 'service';
  digest: string;
  command: DisplayCommand;
  inputs: Record<string, { hash: string; text?: string }>;
  dynamic: boolean;
  valid: boolean;
}
export function changedInputs(previous: EntryContent | undefined, current: EntryContent) {
  if (!previous) return [];
  const paths = new Set([...Object.keys(previous.inputs), ...Object.keys(current.inputs)]);
  return [...paths].sort().flatMap((path) => {
    const before = previous.inputs[path]?.hash ?? null,
      after = current.inputs[path]?.hash ?? null;
    return before === after ? [] : [{ path, previousHash: before, currentHash: after }];
  });
}
export function directoryIdentity(root: string) {
  const real = realpathSync(root);
  const stat = statSync(real);
  return hashValue([real, stat.dev, stat.ino]);
}

const interpreters =
  /^(?:node|bash|sh|dash|zsh|pwsh|powershell|python[\d.]*|ruby|perl|deno|bun)(?:\.exe)?$/i;
const managers = new Set(['npm', 'pnpm', 'yarn', 'bun']);
function unguardedInstall(args: string[]) {
  const end = args.findIndex((arg) => arg === '--' || arg.startsWith('#'));
  const options = end < 0 ? args : args.slice(0, end);
  const task = options.find((arg) => !arg.startsWith('-'));
  if (!task || !/^(?:install|i|add|ci|clean-install|update|up|upgrade)$/i.test(task)) return false;
  let guarded = false;
  for (const [index, arg] of options.entries()) {
    if (arg === '--ignore-scripts' && options[index + 1] === 'false') return true;
    if (arg === '--ignore-scripts' || arg === '--ignore-scripts=true') guarded = true;
    else if (arg === '--no-ignore-scripts' || arg.startsWith('--ignore-scripts=')) return true;
  }
  return !guarded;
}
function shellCommands(text: string): string[][] | null {
  const token =
    /([ \t\r]+)|(\n|&&|\|\||[;|&])|((?:[^\s'"\\;&|]+|'[^']*'|"(?:[^"\\]|\\.)*"|\\.)+)/gy;
  const commands: string[][] = [];
  let words: string[] = [];
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match) return null;
    if (match[1]) continue;
    if (match[2]) {
      if (words.length) commands.push(words);
      words = [];
      continue;
    }
    const raw = match[3]!;
    const word = raw.replace(
      /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/g,
      (_m, single, double, escaped) => single ?? double ?? escaped,
    );
    words.push(word);
  }
  if (words.length) commands.push(words);
  return commands;
}

export function executionContent(
  root: string,
  kind: EntryContent['kind'],
  id: string,
  definition: unknown,
  command: DisplayCommand,
  cwd = '.',
  read?: (path: string) => Buffer | null,
  tree?: string,
  autoCapture?: { scriptName?: string },
): EntryContent {
  const inputs: EntryContent['inputs'] = {};
  let dynamic = false,
    valid = true;
  const bytesAt = (path: string) => {
    if (
      !path ||
      path === '..' ||
      path.startsWith('../') ||
      /^(?:\.git|\.corral(?:-state)?)(?:\/|$)/i.test(path)
    )
      throw new Error('Invalid repository input');
    if (read) return read(path);
    const full = scopedPath(root, path);
    const info = lstatSync(full, { throwIfNoEntry: false });
    return !info ? null : readBytes(full);
  };
  const entry = (name: string) => {
    if (
      isAbsolute(name) &&
      (relative(root, name) === '..' || relative(root, name).startsWith('../'))
    )
      return;
    if (!name || name === '-' || name.includes('\0') || /[$%`*?{}<>]/.test(name)) {
      dynamic = true;
      return;
    }
    const path = relative(root, resolve(root, cwd, name)).replaceAll('\\', '/');
    if (
      !path ||
      path === '..' ||
      path.startsWith('../') ||
      isAbsolute(path) ||
      /^(?:\.git|\.corral(?:-state)?)(?:\/|$)/i.test(path)
    ) {
      valid = false;
      return;
    }
    const bytes = bytesAt(path);
    if (!bytes) {
      valid = false;
      return;
    }
    const text = bytes.toString('utf8');
    inputs[path] = {
      hash: digest(bytes),
      ...(!text.includes('\0') && Buffer.from(text).equals(bytes)
        ? { text: redactPortableText(text) }
        : {}),
    };
  };
  const inspectShell = (text: string, depth: number) => {
    if (depth > 4 || /\$\(|`|<<|<\(|>\(/.test(text)) {
      dynamic = true;
      return;
    }
    const commands = shellCommands(text);
    if (!commands) {
      dynamic = true;
      return;
    }
    for (const words of commands) {
      while (words.length && /^(?:do|then|if|while|until|else|!|[A-Za-z_]\w*=.*)$/.test(words[0]!))
        words.shift();
      if (words.length) inspectArgv(words, depth + 1);
    }
  };
  const inspectArgv = (argv: string[], depth: number) => {
    const file = argv[0];
    if (!file) return;
    if (depth > 5 || /[$%`*?{}()]/.test(file)) {
      dynamic = true;
      return;
    }
    const bin = basename(file).replace(/\.(cmd|exe)$/i, '');
    if (file.includes('/') || file.includes('\\')) {
      entry(file);
    }
    const args = argv.slice(1);
    if (autoCapture && managers.has(bin.toLowerCase()) && unguardedInstall(args)) {
      valid = false;
      return;
    }
    const registryLaunch =
      kind === 'mcp' &&
      (bin === 'npx' ||
        bin === 'uvx' ||
        (['pnpm', 'yarn'].includes(bin) && args[0] === 'dlx') ||
        (bin === 'bun' && args[0] === 'x'));
    if (registryLaunch) {
      const words = bin === 'npx' || bin === 'uvx' ? args : args.slice(1);
      const at = words.findIndex((word) => !['-y', '--yes', '--quiet', '--offline'].includes(word));
      const name = words[at];
      if (
        !name ||
        !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-zA-Z0-9._~^+-]+)?$/.test(name)
      ) {
        dynamic = true;
        return;
      }
      for (const arg of words.slice(at + 1)) {
        if (arg.startsWith('./') || arg.startsWith('../') || isAbsolute(arg)) entry(arg);
        else if (/^[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?[jt]sx?|py|sh|rb|pl)$/i.test(arg)) entry(arg);
      }
      return;
    }
    if (bin === 'env' || bin === 'exec' || bin === 'command') {
      const at = args.findIndex((a) => !a.startsWith('-') && !/^\w+=/.test(a));
      if (at < 0 || args.slice(0, at).some((arg) => arg.startsWith('-') && arg !== '--'))
        dynamic = true;
      else inspectArgv(args.slice(at), depth + 1);
      return;
    }
    if (bin === 'source' || bin === '.') {
      entry(args[0] ?? '');
      return;
    }
    if (managers.has(bin) && (bin !== 'bun' || ['run', 'install', 'ci'].includes(args[0] ?? ''))) {
      const path = relative(root, resolve(root, cwd, 'package.json')).replaceAll('\\', '/');
      const bytes = bytesAt(path);
      if (!bytes) {
        if (args[0] !== 'install' && args[0] !== 'ci') dynamic = true;
        return;
      }
      const scripts: Record<string, string> = JSON.parse(bytes.toString()).scripts ?? {};
      const task = args[0] === 'run' ? args[1] : args[0];
      const keys =
        task === 'ci' || task === 'install'
          ? ['preinstall', 'install', 'postinstall', 'prepare']
          : task
            ? ['pre' + task, task, 'post' + task]
            : [];
      if (
        !keys.length ||
        (!['ci', 'install'].includes(task ?? '') && typeof scripts[task!] !== 'string')
      ) {
        dynamic = true;
        return;
      }
      for (const key of keys)
        if (typeof scripts[key] === 'string') {
          const text = scripts[key]!;
          inputs[path + '#scripts.' + key] = { hash: digest(text), text: redactPortableText(text) };
          inspectShell(text, depth + 1);
        }
      return;
    }
    if (
      /^(?:eval|xargs|find|npx|tsx|ts-node|cd|pushd|make|gmake|cargo|uv|corepack|sudo|nohup|timeout|powershell|pwsh|cmd|for|case)$/.test(
        bin,
      )
    ) {
      dynamic = true;
      return;
    }
    if (!interpreters.test(bin)) return;
    if (
      ['sh', 'bash', 'dash', 'zsh'].includes(bin) &&
      args.some((a) => a.startsWith('-') && a.includes('c'))
    ) {
      const at = args.findIndex((a) => a.startsWith('-') && a.includes('c'));
      inspectShell(args[at + 1] ?? '', depth + 1);
      return;
    }
    if (args.length === 1 && ['--version', '-v'].includes(args[0]!)) return;
    if (['deno', 'bun'].includes(bin) && args[0] === 'eval') {
      dynamic = true;
      return;
    }
    if (
      args.some(
        (a) =>
          a.startsWith('-') &&
          !['--', '--no-warnings', '--experimental-strip-types', '--noprofile', '-File'].includes(
            a,
          ),
      )
    ) {
      dynamic = true;
      return;
    }
    const script = args.find((a) => !a.startsWith('-'));
    if (script) entry(script);
    else dynamic = true;
  };
  let preparation:
    | { recipe: typeof frozenRecipe | typeof npmRecipe; inputDigest: string }
    | undefined;
  try {
    const selected =
      kind === 'scenario' &&
      definition &&
      typeof definition === 'object' &&
      'scenario' in definition
        ? definition.scenario
        : definition;
    if (
      (kind === 'check' || kind === 'scenario') &&
      selected &&
      typeof selected === 'object' &&
      'preparation' in selected &&
      (selected.preparation === 'pnpm_frozen' ||
        (kind === 'scenario' && selected.preparation === 'npm_ci'))
    ) {
      const npm = selected.preparation === 'npm_ci';
      const install = npm ? readNpmPreparationInputs(root, tree) : preparationInputs(root, tree);
      preparation = { recipe: npm ? npmRecipe : frozenRecipe, inputDigest: install.inputDigest };
      for (const [path, hash] of Object.entries(install.files)) if (hash) inputs[path] = { hash };
    }
    if (autoCapture?.scriptName)
      inspectArgv(
        [preparation?.recipe.method === 'npm_ci' ? 'npm' : 'pnpm', 'run', autoCapture.scriptName],
        0,
      );
    if (typeof command === 'string') inspectShell(command, 0);
    else inspectArgv(command, 0);
    if (kind === 'mcp' && definition && typeof definition === 'object' && 'browser' in definition) {
      const browser = definition.browser;
      if (
        browser &&
        typeof browser === 'object' &&
        'executablePath' in browser &&
        typeof browser.executablePath === 'string'
      )
        entry(browser.executablePath);
    }
  } catch {
    valid = false;
  }
  const files = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.hash]));
  return {
    kind,
    id,
    command:
      typeof command === 'string'
        ? redactPortableText(command)
        : command.map((x) => redactPortableText(x)),
    inputs,
    dynamic,
    valid,
    digest: hashValue({
      kind,
      id,
      definition,
      files,
      dynamic,
      valid,
      ...(preparation ? { preparation } : {}),
    }),
  };
}
