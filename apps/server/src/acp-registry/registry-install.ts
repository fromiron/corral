import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { resolveAcpExecutable } from '@corral/adapter-acp';
import {
  type AcpRegistryCatalog,
  type AcpRegistryInstallation,
  AcpRegistryListing,
  type InstallAcpRegistryAgent,
} from '@corral/contracts';
import { z } from 'zod';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import {
  ACP_REGISTRY_URL,
  archiveKind,
  httpsUrl,
  platformDistributions,
  platformTargets,
  type RegistryDistribution,
  type RegistryEntry,
  readRegistryIndex,
  registryPath,
} from './registry-index.ts';

export interface AcpRegistryInstallResult {
  installation: AcpRegistryInstallation;
  name: string;
  command: string[];
  environment?: Record<string, string> | undefined;
}

export interface RegistryInstaller {
  list(): Promise<AcpRegistryCatalog>;
  install(input: InstallAcpRegistryAgent): Promise<AcpRegistryInstallResult>;
}

type RunInstallCommand = (
  executable: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv | undefined },
) => Promise<string>;

const exec = promisify(execFile);
const run: RunInstallCommand = async (executable, args, options) => {
  const { stdout } = await exec(executable, args, {
    ...options,
    shell: false,
    windowsHide: true,
    timeout: 10 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
};

const unavailable = () =>
  new FeatureError(502, 'ACP_REGISTRY_UNAVAILABLE', 'Could not read the ACP Registry index');
const installFailed = () =>
  new FeatureError(502, 'ACP_INSTALL_FAILED', 'Could not install the ACP Registry agent');
const invalidArchive = () =>
  new FeatureError(502, 'ACP_ARCHIVE_INVALID', 'ACP Registry archive contains unsupported entries');
const checksumMismatch = () =>
  new FeatureError(502, 'ACP_CHECKSUM_MISMATCH', 'The agent archive did not match its SHA-256');

const INDEX_LIMIT = 1024 * 1024;
const ARCHIVE_LIMIT = 512 * 1024 * 1024;
const NpmManifest = z.object({
  name: z.string(),
  version: z.string(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]),
});
type Info = Omit<AcpRegistryListing, 'distribution' | 'integrity'>;
type Binary = Extract<RegistryDistribution, { kind: 'binary' }>;
type Package = Exclude<RegistryDistribution, { kind: 'binary' }>;
type Command = { executable: string; prepend?: string[] };
type ArchiveTool = { command: string; zipInfo: boolean };
type Candidate =
  | { distribution: Binary; archive: ArchiveTool | null }
  | { distribution: Package; command: Command };
type AvailableDistribution = (distribution: RegistryDistribution) => Candidate | null;

function listed(info: Info, candidate: Candidate): AcpRegistryListing {
  const distribution = candidate.distribution;
  const { id, version, name, description } = info;
  return {
    id,
    version,
    name,
    description,
    distribution: distribution.kind,
    integrity: distribution.kind === 'binary' && distribution.sha256 ? 'sha256' : 'registry',
  };
}

function contained(root: string, child: string): boolean {
  const path = relative(root, child);
  return path !== '' && path !== '..' && !isAbsolute(path) && !path.startsWith(`..${sep}`);
}

async function installedFile(root: string, path: string) {
  const target = await realpath(path);
  if (!contained(await realpath(root), target) || !(await stat(target)).isFile())
    throw installFailed();
  return target;
}

function namesInListing(output: string) {
  return output.split(/\r?\n/).filter((line) => line !== '');
}

function validArchive(names: string[], types: string[]) {
  if (!names.length || names.length !== types.length || names.length > 20000) return false;
  return names.every((name, index) => {
    const type = types[index];
    return (
      (type === '-' || type === 'd') &&
      (name === '.' || name === './' ? type === 'd' : registryPath(name) !== null)
    );
  });
}

function npmBin(info: Info, distribution: Package, manifest: z.infer<typeof NpmManifest>) {
  const bin = manifest.bin;
  if (typeof bin === 'string') return bin;
  const packageBase = distribution.packageName.split('/').at(-1) ?? '';
  const paths = [...new Set(Object.values(bin))];
  return bin[packageBase] ?? bin[info.id] ?? (paths.length === 1 ? paths[0] : undefined);
}

const normalizePyName = (name: string) => name.toLowerCase().replace(/[._-]+/g, '-');

export class AcpRegistryInstaller implements RegistryInstaller {
  private readonly directory: string;
  private readonly fetcher: typeof fetch;
  private readonly resolveExecutable: typeof resolveAcpExecutable;
  private readonly run: RunInstallCommand;
  private readonly targets: readonly string[];

  constructor(
    directory: string,
    options: {
      fetch?: typeof fetch;
      executable?: typeof resolveAcpExecutable;
      run?: RunInstallCommand;
      targets?: readonly string[];
    } = {},
  ) {
    this.directory = resolve(directory);
    this.fetcher = options.fetch ?? fetch;
    this.resolveExecutable = options.executable ?? resolveAcpExecutable;
    this.run = options.run ?? run;
    this.targets = options.targets ?? platformTargets();
  }

  private async fetch(url: string, time: number, failure: () => FeatureError) {
    if (!httpsUrl(url)) throw failure();
    const response = await this.fetcher(url, { signal: AbortSignal.timeout(time) }).catch(() => {
      throw failure();
    });
    if (!response.ok || !response.body || (response.url && !httpsUrl(response.url))) {
      await response.body?.cancel().catch(() => undefined);
      throw failure();
    }
    return response.body;
  }

  private async index() {
    try {
      const body = await this.fetch(ACP_REGISTRY_URL, 30000, unavailable);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > INDEX_LIMIT) throw unavailable();
        chunks.push(chunk);
      }
      const entries = readRegistryIndex(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const releases = new Map<string, RegistryEntry | null>();
      for (const entry of entries) {
        const key = `${entry.id}@${entry.version}`;
        releases.set(key, releases.has(key) ? null : entry);
      }
      return releases;
    } catch {
      throw unavailable();
    }
  }

  private async available(): Promise<AvailableDistribution> {
    const executable = async (name: string) =>
      (await this.resolveExecutable(name)) ??
      (process.platform === 'win32'
        ? this.resolveExecutable(name === 'npm' ? 'npm.cmd' : `${name}.exe`)
        : null);
    const [npm, uv, tar, bsdtar, unzip] = await Promise.all(
      ['npm', 'uv', 'tar', 'bsdtar', 'unzip'].map(executable),
    );
    let npmCommand: Command | null = npm ? { executable: npm } : null;
    if (npm && process.platform === 'win32' && /\.(cmd|bat)$/i.test(npm)) {
      const cli = join(dirname(npm), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      npmCommand = (await stat(cli).catch(() => null))?.isFile()
        ? { executable: process.execPath, prepend: [cli] }
        : null;
    }
    return (distribution: RegistryDistribution): Candidate | null => {
      if (distribution.kind === 'binary') {
        const kind = archiveKind(distribution.archive);
        const command =
          kind === 'tar'
            ? (tar ?? bsdtar)
            : (bsdtar ?? (process.platform === 'win32' ? tar : null));
        if (kind === 'raw') return { distribution, archive: null };
        if (command) return { distribution, archive: { command, zipInfo: false } };
        if (kind === 'zip' && unzip)
          return { distribution, archive: { command: unzip, zipInfo: true } };
        return null;
      }
      const command = distribution.kind === 'npx' ? npmCommand : uv ? { executable: uv } : null;
      return command ? { distribution, command } : null;
    };
  }

  private candidate(entry: RegistryEntry, isAvailable: AvailableDistribution) {
    for (const distribution of platformDistributions(entry, this.targets)) {
      const candidate = isAvailable(distribution);
      if (candidate) return candidate;
    }
    return null;
  }

  async list(): Promise<AcpRegistryCatalog> {
    const [index, isAvailable] = await Promise.all([this.index(), this.available()]);
    return {
      agents: [...index.values()].flatMap((entry) => {
        if (!entry) return [];
        const candidate = this.candidate(entry, isAvailable);
        return candidate ? [AcpRegistryListing.parse(listed(entry, candidate))] : [];
      }),
    };
  }

  async install(input: InstallAcpRegistryAgent): Promise<AcpRegistryInstallResult> {
    const [index, isAvailable] = await Promise.all([this.index(), this.available()]);
    const entry = index.get(`${input.id}@${input.version}`);
    if (entry === null) throw conflict('The ACP Registry release is ambiguous');
    if (!entry) {
      if ([...index.values()].some((candidate) => candidate?.id === input.id))
        throw conflict('The ACP Registry version changed');
      throw missing('No such ACP Registry agent');
    }
    const candidate = this.candidate(entry, isAvailable);
    if (!candidate)
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'This server cannot install this distribution',
      );
    const folder = await mkdir(this.directory, { recursive: true })
      .then(() => mkdtemp(join(this.directory, `${entry.id}-`)))
      .catch(() => {
        throw installFailed();
      });
    try {
      const command =
        'archive' in candidate
          ? await this.installBinary(candidate.distribution, candidate.archive, folder)
          : await this.installPackage(entry, candidate.distribution, candidate.command, folder);
      const { name, description: _description, ...installation } = listed(entry, candidate);
      return { installation, name, command, environment: candidate.distribution.env };
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw error instanceof FeatureError ? error : installFailed();
    }
  }

  private async installBinary(distribution: Binary, archive: ArchiveTool | null, folder: string) {
    const body = await this.fetch(distribution.archive, 10 * 60 * 1000, installFailed);
    const download = join(folder, 'download');
    const extracted = join(folder, 'agent');
    const path = registryPath(distribution.cmd);
    if (!path) throw invalidArchive();
    await mkdir(extracted);
    const file = await open(download, 'wx', 0o600);
    const hash = createHash('sha256');
    let size = 0;
    try {
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > ARCHIVE_LIMIT) throw invalidArchive();
        hash.update(chunk);
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
    if (!size) throw invalidArchive();
    if (distribution.sha256 && hash.digest('hex') !== distribution.sha256.toLowerCase())
      throw checksumMismatch();
    const target = join(extracted, ...path.split('/'));
    if (!archive) {
      await mkdir(dirname(target), { recursive: true });
      await rename(download, target);
    } else {
      await this.extractArchive(archive, download, extracted, folder);
      await rm(download);
    }
    const executable = await installedFile(extracted, target);
    if (process.platform !== 'win32') await chmod(executable, 0o700);
    return [executable, ...(distribution.args ?? [])];
  }

  private async extractArchive(
    archive: ArchiveTool,
    download: string,
    output: string,
    cwd: string,
  ) {
    const { command, zipInfo } = archive;
    const [names, metadata] = await Promise.all([
      this.run(command, zipInfo ? ['-Z', '-1', download] : ['-tf', download], { cwd }),
      this.run(command, zipInfo ? ['-Z', '-l', download] : ['-tvf', download], { cwd }),
    ]);
    const entries = namesInListing(names);
    const details = namesInListing(metadata);
    const rows = zipInfo ? details.slice(2, -1) : details;
    if (
      !validArchive(
        entries,
        rows.map((entry) => entry.charAt(0)),
      )
    )
      throw invalidArchive();
    await this.run(
      command,
      zipInfo
        ? ['-q', download, '-d', output]
        : ['--no-same-owner', '--no-same-permissions', '-xf', download, '-C', output],
      { cwd },
    );
  }

  private async installPackage(
    entry: Info,
    distribution: Package,
    { executable, prepend = [] }: Command,
    cwd: string,
  ) {
    const { packageName, packageVersion, args = [] } = distribution;
    if (distribution.kind === 'npx') {
      await this.run(
        executable,
        [
          ...prepend,
          '--prefix',
          cwd,
          'install',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--save-exact',
          '--cache',
          join(cwd, 'cache'),
          '--registry=https://registry.npmjs.org/',
          `${packageName}@${packageVersion}`,
        ],
        { cwd },
      );
      const root = join(cwd, 'node_modules', ...packageName.split('/'));
      const manifestPath = await installedFile(cwd, join(root, 'package.json'));
      if ((await stat(manifestPath)).size > INDEX_LIMIT) throw installFailed();
      const manifest = NpmManifest.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
      if (manifest.name !== packageName || manifest.version !== packageVersion)
        throw installFailed();
      const path = registryPath(npmBin(entry, distribution, manifest) ?? '');
      if (!path) throw installFailed();
      const binary = await installedFile(root, join(root, ...path.split('/')));
      return [process.execPath, binary, ...args];
    }
    const bin = join(cwd, 'bin');
    const env = {
      ...process.env,
      UV_TOOL_DIR: join(cwd, 'tools'),
      UV_TOOL_BIN_DIR: bin,
      UV_CACHE_DIR: join(cwd, 'cache'),
    };
    await this.run(
      executable,
      [
        '--no-config',
        'tool',
        'install',
        '--no-build',
        '--default-index',
        'https://pypi.org/simple',
        `${packageName}==${packageVersion}`,
      ],
      { cwd, env },
    );
    const installed = await this.run(executable, ['--no-config', 'tool', 'list'], { cwd, env });
    const packages = installed.split(/\r?\n/).flatMap((line) => {
      const match = /^(\S+) v(\S+)(?:\s|$)/.exec(line);
      return match?.[1] && match[2] ? [[normalizePyName(match[1]), match[2]]] : [];
    });
    if (
      !packages.some(
        ([name, version]) => name === normalizePyName(packageName) && version === packageVersion,
      )
    )
      throw installFailed();
    for (const name of new Set([entry.id, packageName, packageName.replaceAll('-', '_')])) {
      const command = join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
      try {
        await installedFile(cwd, command);
        return [command, ...args];
      } catch {}
    }
    throw installFailed();
  }
}
