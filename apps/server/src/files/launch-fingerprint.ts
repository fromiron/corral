import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { access, open, realpath, stat } from 'node:fs/promises';
import {
  basename,
  delimiter,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from 'node:path';
import { canonicalJson, type RegisteredCheck } from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import { desktopCommandPathReady } from '../processes/command-path.ts';
import { isolatedCheckLaunch } from './check-isolation.ts';
import {
  frozenRecipe,
  installedNpm,
  installedPnpm,
  npmRecipe,
  PreparationRefusal,
  PreparationRuntimeUnavailable,
  preparationInputs,
  readNpmPreparationInputs,
} from './check-preparation.ts';
import { git } from './git.ts';

const LOCKFILES = [
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'uv.lock',
  'poetry.lock',
];
const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EINVAL'].includes(
    (error as NodeJS.ErrnoException).code ?? '',
  );

export async function fileHash(path: string, maxBytes = 256 * 1024 * 1024) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new Error('launch file exceeds supported size');
    const digest = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs ||
      after.size !== info.size
    )
      throw new Error('launch file changed during inspection');
    return digest.digest('hex');
  } finally {
    await handle.close();
  }
}

export class ExecutableMissing extends Error {
  readonly command: string;
  constructor(program: string) {
    super('registered executable is unavailable');
    this.command = redactPortableText(basename(program.replaceAll('\\', '/'))).replace(
      /[\r\n]/g,
      ' ',
    );
  }
}

export async function executablePath(
  command: string,
  root: string,
  environment?: NodeJS.ProcessEnv,
) {
  if (!environment && desktopCommandPathReady) await desktopCommandPathReady;
  const env = environment ?? process.env;
  const candidates =
    command.includes('/') || command.includes('\\') || isAbsolute(command)
      ? [resolve(root, command)]
      : (env.PATH ?? '/usr/bin:/bin')
          .split(delimiter)
          .filter(Boolean)
          .flatMap((directory) => {
            const base = environment ? resolve(root, directory, command) : join(directory, command);
            return process.platform === 'win32' && !/\.[A-Za-z]+$/.test(command)
              ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((ext) => base + ext.toLowerCase())
              : [base];
          });
  let onlyMissing = candidates.length > 0;
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return await realpath(candidate);
      onlyMissing = false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onlyMissing = false;
      if (!missing(error) && (error as NodeJS.ErrnoException).code !== 'EACCES') throw error;
    }
  }
  if (onlyMissing) throw new ExecutableMissing(command);
  throw new Error('registered executable is unavailable');
}

/** Private launch identity: public records receive only the resulting hash. */
export async function launchFingerprint(
  directory: string,
  revision: number,
  command: RegisteredCheck,
  externalExecutables: string[] = [],
  resolvedProgram?: string,
) {
  const root = await realpath(directory);
  const program = command.argv[0] as string;
  const executable = resolvedProgram ?? (await executablePath(program, root));
  const external = await Promise.all(
    externalExecutables.map(async (path) => {
      const resolved = await executablePath(path, root);
      return { path: resolved, hash: await fileHash(resolved) };
    }),
  );
  const files: Record<string, string | null> = {};
  for (const name of launchInputs(command)) {
    const path = resolve(root, name);
    try {
      const resolved = await realpath(path);
      const scope = relative(root, resolved);
      if (scope.startsWith('..') || isAbsolute(scope))
        throw new Error('launch input is outside the worktree scope');
      if ((await stat(resolved)).isFile()) files[name] = await fileHash(resolved);
    } catch (error) {
      if (!missing(error)) throw error;
      if (LOCKFILES.includes(name)) files[name] = null;
    }
  }
  return {
    executable,
    ...launchIdentity(command, revision, files, await fileHash(executable), external),
  };
}

function launchIdentity(
  command: RegisteredCheck,
  revision: number,
  files: Record<string, string | null>,
  executable: string,
  external: { path: string; hash: string }[] = [],
) {
  const toolchain = {
    executable,
    ...(external.length ? { external } : {}),
    nodeVersion: process.version,
  };
  return {
    fingerprint: hash({ revision, command, files, ...toolchain }),
    comparisonFingerprint: hash({ argv: command.argv, timeoutMs: command.timeoutMs, ...toolchain }),
  };
}

const launchInputs = (command: RegisteredCheck) =>
  new Set([...LOCKFILES, ...command.argv.slice(1).filter((arg) => !arg.startsWith('-'))]);
const inTree = (path: string) => !isAbsolute(path) && /[\\/]/.test(path);

const treePath = (name: string) => normalize(name).split(sep).filter(Boolean).join('/');

async function treeHashes(directory: string, tree: string, names: Iterable<string>) {
  const paths = new Map<string, string>();
  for (const name of names) {
    const path = treePath(name);
    if (path && path !== '.' && path !== '..' && !path.startsWith('../')) paths.set(name, path);
  }
  const listed = paths.size
    ? await git(directory, [
        '--no-replace-objects',
        '--literal-pathspecs',
        'ls-tree',
        '-z',
        tree,
        '--',
        ...new Set(paths.values()),
      ])
    : null;
  const entries = new Map<string, { mode: string; type: string; object: string }>();
  for (const line of listed?.stdout.toString().split('\0') ?? []) {
    const [, mode, type, object, path] = /^(\d{6}) (\w+) ([a-f0-9]+)\t(.*)$/s.exec(line) ?? [];
    if (mode && type && object && path) entries.set(path, { mode, type, object });
  }
  const found = new Map<string, { mode: string; hash: string } | null>();
  for (const [name, path] of paths) {
    const entry = entries.get(path);
    if (!entry) found.set(name, null);
    else if (entry.mode === '120000') throw new Error('launch input is a link in the tree');
    else if (entry.type === 'blob') {
      const bytes = await git(directory, [
        '--no-replace-objects',
        'cat-file',
        'blob',
        entry.object,
      ]);
      found.set(name, {
        mode: entry.mode,
        hash: createHash('sha256').update(bytes.stdout).digest('hex'),
      });
    }
  }
  return found;
}

export async function npmLaunchFingerprint(
  directory: string,
  tree?: string,
  ...excludedRoots: string[]
) {
  const inputs = readNpmPreparationInputs(directory, tree);
  const npm = await installedNpm(directory, ...excludedRoots);
  if (!npm) return null;
  const [node, binary, cli] = await Promise.all([
    fileHash(await realpath(process.execPath)),
    fileHash(npm.binary),
    npm.cli === npm.binary ? null : fileHash(npm.cli),
  ]);
  const preparation = {
    method: npmRecipe.method,
    inputDigest: inputs.inputDigest,
    timeoutMs: npmRecipe.timeoutMs,
  };
  return {
    fingerprint: hash({
      preparation,
      recipe: npmRecipe,
      platform: process.platform,
      arch: process.arch,
      node,
      nodeVersion: process.version,
      npmVersion: npm.version,
      binary,
      cli: cli ?? binary,
    }),
    installer: npm.cli,
    preparation,
  };
}

async function checkPolicy(directory: string, command: RegisteredCheck, tree?: string) {
  const platform = { platform: process.platform, arch: process.arch };
  if (!command.preparation) return { policy: platform };
  const inputs = preparationInputs(directory, tree);
  const program = await executablePath('pnpm', directory).catch(() => undefined);
  const pnpm = await installedPnpm(inputs.version, directory, program);
  if (!pnpm) throw new PreparationRuntimeUnavailable();
  const [binary, node] = await Promise.all([
    fileHash(pnpm),
    fileHash(await realpath(process.execPath)),
  ]).catch(() => {
    throw new PreparationRuntimeUnavailable();
  });
  return {
    policy: { ...platform, recipe: frozenRecipe, pnpmVersion: inputs.version, binary, node },
    preparation: {
      method: frozenRecipe.method,
      inputDigest: inputs.inputDigest,
      timeoutMs: frozenRecipe.timeoutMs,
    },
    installer: pnpm,
    override: command.argv[0] === 'pnpm' ? pnpm : undefined,
  };
}

function checkIdentity(
  launch: { fingerprint: string; comparisonFingerprint: string },
  runtime: Awaited<ReturnType<typeof checkPolicy>>,
) {
  const { policy, preparation, installer } = runtime;
  return {
    fingerprint: hash({
      launch: launch.fingerprint,
      policy,
      ...(preparation ? { preparation } : {}),
    }),
    comparisonFingerprint: hash({ launch: launch.comparisonFingerprint, policy }),
    ...(preparation ? { preparation, installer } : {}),
  };
}

export async function treeLaunchFingerprint(
  sourceDirectory: string,
  tree: string,
  revision: number,
  command: RegisteredCheck,
) {
  const program = command.argv[0] as string;
  const runtime = await checkPolicy(sourceDirectory, command, tree);
  const inputs = [...launchInputs(command)];
  for (const name of inputs)
    if (isAbsolute(name) && existsSync(name))
      throw new Error('launch input is outside the worktree scope');
  const found = await treeHashes(sourceDirectory, tree, [
    ...inputs.filter((name) => !isAbsolute(name)),
    ...(inTree(program) ? [program] : []),
  ]);
  const inside = found.get(program);
  if (inTree(program) && inside === null) throw new ExecutableMissing(program);
  if (inTree(program) && inside?.mode !== '100755')
    throw new Error('registered executable is unavailable');
  const executable = inTree(program)
    ? inside!.hash
    : await fileHash(runtime.override ?? (await executablePath(program, sourceDirectory)));
  const files: Record<string, string | null> = {};
  for (const name of inputs) {
    const entry = isAbsolute(name) ? null : found.get(name);
    if (entry) files[name] = entry.hash;
    else if (entry === null && LOCKFILES.includes(name)) files[name] = null;
  }
  return checkIdentity(launchIdentity(command, revision, files, executable), runtime);
}

export async function checkLaunchFingerprint(
  directory: string,
  revision: number,
  command: RegisteredCheck,
  isolation?: 'linux-bwrap',
) {
  if (isolation && command.preparation)
    throw new PreparationRefusal(
      'preparation_isolation_unsupported',
      'Frozen installation is unavailable with Linux network isolation.',
    );
  const runtime = await checkPolicy(directory, command);
  const raw = await launchFingerprint(
    directory,
    revision,
    command,
    isolation ? ['/usr/bin/bwrap', process.execPath] : [],
    runtime.override,
  );
  const launch = { executable: raw.executable, ...checkIdentity(raw, runtime) };
  if (!isolation) return launch;
  const sandbox = await isolatedCheckLaunch(directory, launch.executable, command.argv.slice(1));
  const policy = {
    isolation,
    policy: 1,
    executable: sandbox.executable,
    args: sandbox.args.map((arg) => (arg === resolve(directory) ? '<captured-tree>' : arg)),
  };
  return {
    ...launch,
    fingerprint: hash({ launch: launch.fingerprint, ...policy }),
    comparisonFingerprint: hash({ launch: launch.comparisonFingerprint, ...policy }),
  };
}
