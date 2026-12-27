import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  matchesGlob,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';
import { type CheckPreparationRefusalReason, canonicalJson, ResourcePath } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { parseAllDocuments } from 'yaml';
import { decodeText, fileLimit, readBytes, scopedPath } from '../repo-config/paths.ts';

export const frozenRecipe = {
  method: 'pnpm_frozen',
  version: 1,
  timeoutMs: 300000,
  args: ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile', '--no-runtime'],
  privateOptions: ['--store-dir', '--state-dir', '--npmrc-auth-file'],
  environment: {
    CI: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    PNPM_CONFIG_PACKAGE_IMPORT_METHOD: 'copy',
    PNPM_CONFIG_PM_ON_FAIL: 'error',
  },
} as const;
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export class PreparationRefusal extends ToolRefusal {
  readonly reason: CheckPreparationRefusalReason;
  constructor(reason: CheckPreparationRefusalReason, message: string) {
    super('CAPABILITY_DENIED', message);
    this.reason = reason;
  }
}

export class PreparationRuntimeUnavailable extends PreparationRefusal {
  readonly command = 'pnpm';
  constructor() {
    super('runtime_unavailable', 'Couldn’t verify the required pnpm 12 executable and version.');
  }
}

function unsupported(): never {
  throw new PreparationRefusal(
    'preparation_inputs_unsupported',
    'Check the pnpm 12 project configuration and the tracked lockfile before installing dependencies.',
  );
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unsupported();
  return value as Record<string, unknown>;
}

function yaml(bytes: Buffer) {
  const docs = parseAllDocuments(decodeText(bytes), { logLevel: 'silent', stringKeys: true });
  if (!docs.length || docs.length > 2) unsupported();
  return docs.map((doc) => {
    if (doc.errors.length || doc.warnings.length) unsupported();
    return object(doc.toJS({ maxAliasCount: 0 }));
  });
}

function localPath(base: string, value: string) {
  if (!value || /^[~\\/]|[\\:%$\p{Cc}]/u.test(value)) unsupported();
  const tail = value.replace(/^(?:\.\.\/)+/, '');
  if (tail.split('/').includes('..')) unsupported();
  const path = posix.join(base, value).replace(/\/$/, '');
  if (!ResourcePath.safeParse(path).success || /(^|\/)(?:\.git|node_modules)(\/|$)/i.test(path))
    unsupported();
  return path;
}

const safeSettings = new Set([
  'packages',
  'skills',
  'permissions',
  'patchedDependencies',
  'overrides',
  'packageExtensions',
  'catalog',
  'catalogs',
  'autoInstallPeers',
  'strictPeerDependencies',
  'peerDependencyRules',
  'excludeLinksFromLockfile',
  'linkWorkspacePackages',
  'preferWorkspacePackages',
  'injectWorkspacePackages',
  'dedupePeerDependents',
  'allowBuilds',
  'onlyBuiltDependencies',
  'ignoredBuiltDependencies',
  'minimumReleaseAge',
  'minimumReleaseAgeExclude',
  'trustPolicy',
  'trustPolicyExclude',
  'supportedArchitectures',
  'hoistPattern',
  'publicHoistPattern',
  'shamefullyHoist',
  'nodeLinker',
  'engineStrict',
  'resolutionMode',
  'saveExact',
  'sharedWorkspaceLockfile',
  'ignoreScripts',
  'ignorePnpmfile',
]);

function repositoryInputs(root: string, tree?: string) {
  if (tree && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) unsupported();
  const run = (args: string[], maxBuffer: number) =>
    execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root, ...args], {
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
      },
      timeout: 6000,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer,
    });
  const entries = new Map<string, string>();
  const list = run(
    tree
      ? ['ls-tree', '-r', '-z', tree]
      : [
          '-c',
          'core.fsmonitor=false',
          'ls-files',
          '-t',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
        ],
    16 * 1024 * 1024,
  );
  for (const line of decodeTextList(list)) {
    if (tree) {
      const match = /^(\d+) \w+ ([0-9a-f]+)\t(.+)$/s.exec(line);
      if (!match) unsupported();
      entries.set(match[3]!, /^100(?:644|755)$/.test(match[1]!) ? match[2]! : 'link');
    } else entries.set(line.slice(2), line[0]!);
  }
  if (!entries.has('pnpm-lock.yaml') || entries.get('pnpm-lock.yaml') === '?') unsupported();
  const files = new Map<string, string | null>();
  let total = 0;
  const inspect = (path: string) => {
    if (!tree) return scopedPath(root, path);
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++)
      if (entries.get(parts.slice(0, i).join('/')) === 'link') unsupported();
    return path;
  };
  const read = (path: string, required = true) => {
    const full = inspect(path);
    const limit = path === 'pnpm-lock.yaml' ? 8 * 1024 * 1024 : fileLimit;
    const ref = entries.get(path);
    const bytes = tree
      ? ref
        ? run(['cat-file', 'blob', ref], limit)
        : null
      : lstatSync(full, { throwIfNoEntry: false })
        ? readBytes(full, limit)
        : null;
    if (!bytes && required) unsupported();
    total += bytes?.length ?? 0;
    if (total > 32 * 1024 * 1024 || files.size >= 1024) unsupported();
    files.set(path, bytes ? sha256(bytes) : null);
    return bytes;
  };
  return { entries, files, inspect, read };
}

function decodeTextList(bytes: Buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\0').filter(Boolean);
}

export function preparationInputs(root: string, tree?: string) {
  try {
    return readPreparationInputs(root, tree);
  } catch {
    unsupported();
  }
}

function readPreparationInputs(root: string, tree?: string) {
  const { entries, files, inspect, read } = repositoryInputs(root, tree);
  const rootManifest = object(JSON.parse(decodeText(read('package.json')!)));
  const version =
    typeof rootManifest.packageManager === 'string' &&
    /^pnpm@(12\.\d+\.\d+)$/.exec(rootManifest.packageManager)?.[1];
  if (!version) unsupported();
  const workspace = read('pnpm-workspace.yaml', false);
  const settings = workspace ? yaml(workspace) : [];
  if (settings.length > 1) unsupported();
  const config = settings[0] ?? {};
  if (config.skills || config.permissions) {
    const skills = object(config.skills);
    if (Object.keys(skills).length !== 1 || !Array.isArray(skills.dirs) || !skills.dirs.length)
      unsupported();
    for (const dir of skills.dirs) {
      if (typeof dir !== 'string') unsupported();
      inspect(localPath('.', dir));
    }
    for (const permission of Object.values(object(config.permissions ?? {}))) {
      const item = object(permission);
      if (
        Object.keys(item).length !== 1 ||
        !Array.isArray(item.skills) ||
        item.skills.some((name) => typeof name !== 'string' || !/^[a-z0-9_-]+$/i.test(name))
      )
        unsupported();
      for (const dir of skills.dirs)
        for (const name of item.skills) {
          const path = localPath(dir, name);
          if (entries.has(path)) inspect(path);
        }
    }
  }
  const patterns = config.packages ?? (workspace ? ['**'] : []);
  if (!Array.isArray(patterns) || patterns.length > 100) unsupported();
  for (const glob of patterns) {
    if (
      typeof glob !== 'string' ||
      !/^!?[\w@.*/-]+$/.test(glob) ||
      glob.includes('..') ||
      /^!?\//.test(glob)
    )
      unsupported();
    const prefix = glob.replace(/^!/, '').split('*')[0]!.replace(/\/$/, '');
    if (prefix && prefix !== '.') inspect(localPath('.', prefix));
  }
  const selected = (dir: string) =>
    patterns.some((p) => !p.startsWith('!') && matchesGlob(dir, p)) &&
    !patterns.some((p) => p.startsWith('!') && matchesGlob(dir, p.slice(1)));
  const manifests = new Set(['package.json']);
  for (const path of entries.keys()) {
    if (path.split('/').includes('node_modules')) unsupported();
    if (path.endsWith('/package.json') && selected(posix.dirname(path))) manifests.add(path);
    if (
      selected(path) &&
      (entries.get(path) === 'link' ||
        (!tree && lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink()))
    )
      unsupported();
  }

  const local = (dir: string, name: string) => {
    const path = localPath(dir, name);
    if (/\.(?:tgz|tar\.gz)$/.test(path)) {
      if (!files.has(path)) read(path);
    } else {
      const manifest = path + '/package.json';
      inspect(manifest);
      if (!entries.has(manifest)) unsupported();
      manifests.add(manifest);
    }
  };
  const checkReferences = (value: unknown, dir: string, depth = 0): void => {
    if (depth > 48) unsupported();
    if (typeof value === 'string') {
      if (
        /\$\{|git(?:\+\w+)?:|git@|ssh:|https?:\/\/[^/\s]*@|https?:\/\/.*[?]|^\/|^[a-z]:[\\/]|^~[\\/]/i.test(
          value,
        )
      )
        unsupported();
      const ref = /(?:^|@)(?:file|link|portal):(.*)$/i.exec(value);
      if (ref) local(dir, ref[1]!);
      else if (/^(?:workspace:)?\.{1,2}\//.test(value))
        local(dir, value.replace(/^workspace:/, ''));
      else if (/^workspace:(?:[/~]|[A-Za-z]:)/.test(value) && value !== 'workspace:~')
        unsupported();
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (
          /^(?:repo|commit|gitHosted|runtime|configDependencies|packageManagerDependencies)$/i.test(
            key,
          ) &&
          !(key === 'configDependencies' && Object.keys(object(item)).length === 0) &&
          !(
            key === 'packageManagerDependencies' &&
            Object.keys(object(item)).length === 1 &&
            object(object(item).pnpm).version === version &&
            object(object(item).pnpm).specifier === version
          )
        )
          unsupported();
        if (key === 'directory' || key === 'tarball') {
          if (typeof item !== 'string') unsupported();
          if (key === 'directory' || !item.startsWith('https://'))
            local(dir, item.replace(/^file:/, ''));
        }
        if (/(?:^|@)(?:file|link|portal):/i.test(key)) checkReferences(key, dir, depth + 1);
        checkReferences(item, dir, depth + 1);
      }
    }
  };
  const checkSettings = (settings: Record<string, unknown>) => {
    if (
      Object.keys(settings).some((k) => !safeSettings.has(k)) ||
      settings.ignoreScripts === false ||
      settings.ignorePnpmfile === false ||
      settings.sharedWorkspaceLockfile === false
    )
      unsupported();
    for (const path of Object.values(object(settings.patchedDependencies ?? {}))) {
      if (typeof path !== 'string') unsupported();
      read(localPath('.', path));
    }
    checkReferences(settings.overrides, '.');
    checkReferences(settings.catalog, '.');
    checkReferences(settings.catalogs, '.');
    checkReferences(settings.packageExtensions, '.');
  };
  checkSettings(config);
  for (const doc of yaml(read('pnpm-lock.yaml')!)) {
    if (String(doc.lockfileVersion) !== '9.0') unsupported();
    const { importers, ...rest } = doc;
    for (const [dir, importer] of Object.entries(object(importers))) {
      if (dir !== '.' && !manifests.has(localPath('.', dir) + '/package.json')) unsupported();
      checkReferences(importer, dir);
    }
    checkReferences(rest, '.');
    for (const patch of Object.values(object(doc.patchedDependencies ?? {}))) {
      if (typeof patch === 'string' && /^[0-9a-f]{64}$/.test(patch)) continue;
      const path = object(patch).path;
      if (typeof path !== 'string') unsupported();
      read(localPath('.', path));
    }
  }
  for (const path of manifests) {
    const dir = posix.dirname(path);
    const manifest =
      path === 'package.json' ? rootManifest : object(JSON.parse(decodeText(read(path)!)));
    if (
      (manifest.packageManager !== undefined &&
        manifest.packageManager !== rootManifest.packageManager) ||
      manifest.devEngines ||
      manifest.runtime
    )
      unsupported();
    if (manifest.pnpm) {
      const pnpm = object(manifest.pnpm);
      if (pnpm.skills || pnpm.permissions || pnpm.packages) unsupported();
      checkSettings(pnpm);
    }
    for (const key of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
      'overrides',
      'resolutions',
    ])
      checkReferences(manifest[key], dir);
    inspect(posix.join(dir, 'node_modules'));
    const npmrc = read(posix.join(dir, '.npmrc'), false);
    if (
      npmrc &&
      decodeText(npmrc)
        .split(/\r?\n/)
        .some(
          (line) =>
            !/^\s*(?:[;#].*|(?:strict-peer-dependencies|auto-install-peers|engine-strict|shamefully-hoist)\s*=\s*(?:true|false))?\s*$/i.test(
              line,
            ),
        )
    )
      unsupported();
    for (const file of [
      '.pnpmfile.cjs',
      '.pnpmfile.mjs',
      '.pnpmfile.js',
      'pnpmfile.cjs',
      'pnpmfile.mjs',
    ]) {
      read(posix.join(dir, file), false);
    }
  }
  const sorted = Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { version, files: sorted, inputDigest: sha256(canonicalJson(sorted)) };
}

export async function installedPnpm(version: string, root: string, program?: string) {
  const home =
    process.env.COREPACK_HOME ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'node/corepack');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidates = new Set([
    program,
    process.env.npm_execpath,
    join(home, 'v1', 'pnpm', version, 'pnpm-native' + suffix),
  ]);
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate)) continue;
    try {
      const path = await realpath(candidate);
      const rel = relative(resolve(root), path);
      if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) continue;
      const meta = JSON.parse(decodeText(readBytes(join(dirname(path), 'package.json'))));
      if (meta.version !== version || !(meta.name === 'pnpm' || /^@pnpm\/exe\./.test(meta.name)))
        continue;
      if (!lstatSync(path).isFile()) continue;
      const fd = await open(path, 'r');
      try {
        const magic = Buffer.alloc(4);
        await fd.read(magic, 0, 4, 0);
        if (!/^(?:7f454c46|cffaedfe|feedfacf|cafebabe|4d5a....)$/.test(magic.toString('hex')))
          continue;
        if (process.platform !== 'win32' && ((await fd.stat()).mode & 0o111) === 0) continue;
        return path;
      } finally {
        await fd.close();
      }
    } catch {}
  }
  return null;
}

export async function privateInstallation(home: string, executable: string) {
  const paths = ['store', 'state', 'npmrc'].map((name) => join(home, name));
  const [store, state, npmrc] = paths as [string, string, string];
  const tmp = join(home, 'tmp');
  await Promise.all([store, state, tmp].map((dir) => mkdir(dir, { mode: 0o700 })));
  await writeFile(npmrc, '', { flag: 'wx', mode: 0o600 });
  const env = {
    ...frozenRecipe.environment,
    HOME: home,
    USERPROFILE: home,
    LANG: 'C.UTF-8',
    PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: state,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    NPM_CONFIG_USERCONFIG: npmrc,
    NPM_CONFIG_GLOBALCONFIG: join(home, 'global-npmrc'),
    GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
  };
  return {
    executable,
    args: [
      ...frozenRecipe.args,
      ...frozenRecipe.privateOptions.flatMap((flag, i) => [flag, paths[i]!]),
    ],
    env,
  };
}
