import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const NODE_VERSION = readFileSync(
  new URL('../../../.node-version', import.meta.url),
  'utf8',
).trim();

export const proofCaptureHelpers = ['stability', 'browser-screen'] as const;
export function localProofImports(source: string) {
  return source.replaceAll('../../server/src/proof-brief/', './proof-brief/');
}

/** Hoisted runtime packages are physical trees: junctions cannot survive installation moves. */
export function assertRelocatableRuntime(root: string) {
  const componentBytes = {
    node: 0,
    studio: 0,
    server: 0,
    dependencies: 0,
    nativeHelpers: 0,
    correspondingSource: 0,
    notices: 0,
    other: 0,
  };
  const inventory = {
    bytes: 0,
    componentBytes,
    files: 0,
    directories: 0,
    links: [] as { path: string; target: string }[],
  };
  const component = (file: string): keyof typeof componentBytes => {
    if (file === 'node' || file === 'node.exe') return 'node';
    if (file.startsWith('apps/studio/')) return 'studio';
    if (file.startsWith('corresponding-source/')) return 'correspondingSource';
    if (file.startsWith('THIRD-PARTY-NOTICES/') || file === 'sbom.spdx.json') return 'notices';
    if (file.startsWith('server/node_modules/')) {
      if (/\/node_modules\/@corral\/(?:code|local)-intelligence\/bin\//.test(file))
        return 'nativeHelpers';
      return 'dependencies';
    }
    if (file.startsWith('server/') || file.startsWith('bin/')) return 'server';
    return 'other';
  };
  const visit = (path: string) => {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      inventory.links.push({ path, target: readlinkSync(path) });
    } else if (entry.isDirectory()) {
      inventory.directories++;
      for (const name of readdirSync(path)) visit(join(path, name));
    } else if (entry.isFile()) {
      inventory.files++;
      inventory.bytes += entry.size;
      componentBytes[component(relative(root, path).split(sep).join('/'))] += entry.size;
    } else {
      throw new Error(`Unsupported runtime filesystem entry: ${path}`);
    }
  };
  visit(resolve(root));
  assert.equal(
    inventory.links.length,
    0,
    `Runtime contains ${inventory.links.length} non-relocatable links; run prepare:runtime with the hoisted deployment.`,
  );
  return inventory;
}

export function packageManagerCommand(entry: string, node: string) {
  assert(
    !/\.(cmd|bat)$/i.test(entry),
    'Use pnpm with a JavaScript or native executable entry, not a shell wrapper.',
  );
  return /\.[cm]?js$/i.test(entry)
    ? { executable: node, args: [entry] }
    : { executable: entry, args: [] };
}

export function runtimeTarget(platform: string, arch: string) {
  assert(
    ['win32', 'darwin', 'linux'].includes(platform),
    `Unsupported desktop platform: ${platform}`,
  );
  assert(['x64', 'arm64'].includes(arch), `Unsupported desktop architecture: ${arch}`);
  return { platform, arch, node: platform === 'win32' ? 'node.exe' : 'node' };
}

export function macSigningOptions(env: NodeJS.ProcessEnv) {
  if (!env.CSC_LINK) return { identity: '-', timestamp: 'none', notarize: false };
  return {
    type: 'distribution',
    forceCodeSigning: true,
    notarize: Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID),
  };
}

export function assertRuntimeIdentity(
  value: unknown,
  platform: string,
  arch: string,
  candidate?: string,
) {
  const runtime = value as {
    platform?: string;
    arch?: string;
    version?: string;
    sourceCandidate?: string;
  } | null;
  assert(
    runtime?.platform === platform && runtime.arch === arch && runtime.version === NODE_VERSION,
    'Run prepare:runtime on this host before packaging; cross-compiling native dependencies is unsupported.',
  );
  if (candidate !== undefined)
    assert.equal(
      runtime.sourceCandidate,
      candidate,
      'The running package belongs to a different source candidate.',
    );
}

export function nodeLicensePath(executable: string) {
  const directory = dirname(executable);
  const license = [join(directory, 'LICENSE'), join(directory, '../LICENSE')].find(
    (path) => existsSync(path) && statSync(path).isFile(),
  );
  assert(
    license,
    'The bundled Node distribution must carry its license beside node.exe or above bin/node.',
  );
  return license;
}

export function copyCorrespondingSource(root: string, paths: string[], destination: string) {
  const files: Record<string, string> = {};
  const links: Record<string, string> = {};
  for (const path of paths) {
    const source = join(root, path);
    const entry = lstatSync(source, { throwIfNoEntry: false });
    if (!entry) continue;
    if (entry.isSymbolicLink()) {
      const link = readlinkSync(source);
      const inside = relative(resolve(root), resolve(dirname(source), link));
      if (
        isAbsolute(link) ||
        isAbsolute(inside) ||
        inside === '..' ||
        inside.startsWith(`..${sep}`)
      )
        throw new Error(`Source link must point inside the repository by a relative path: ${path}`);
      links[path] = link;
      continue;
    }
    const target = join(destination, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target);
    files[path] = createHash('sha256').update(readFileSync(target)).digest('hex');
  }
  return { files, links };
}
