import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { CaptureLaunch, ResourcePath } from '@corral/contracts';
import type { CaptureDefinition } from './auto-capture.ts';
import { digest, hashValue } from './content.ts';
import { ContentReviewRequired } from './decisions.ts';
import { decodeText, readBytes, scopedPath } from './paths.ts';
import { reviewTreeBytes } from './review-tree.ts';
import { suggestedInstall, suggestedLaunch } from './suggested-command.ts';

function checkPath(path: string) {
  if (
    !ResourcePath.safeParse(path).success ||
    /[:\p{Cf}]|(?:^|\/)(?:\.git|\.corral(?:-state)?)(?:\/|$)|\/$/iu.test(path)
  )
    throw new ContentReviewRequired();
  return path;
}

function relativeInput(path: string) {
  return checkPath(path.replace(/^\.\//, ''));
}

function directoryEntries(root: string, cwd: string, tree?: string) {
  if (cwd !== '.') checkPath(cwd);
  if (!tree) return readdirSync(cwd === '.' ? root : scopedPath(root, cwd));
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree)) throw new ContentReviewRequired();
  const path = cwd === '.' ? tree : `${tree}:${cwd}`;
  return execFileSync(
    'git',
    [
      '--no-replace-objects',
      '--literal-pathspecs',
      '-C',
      root,
      'ls-tree',
      '--name-only',
      '-z',
      path,
    ],
    { timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] },
  )
    .toString()
    .split('\0')
    .filter(Boolean);
}

const dependencyName =
  /^(?:.*\.lockb?|requirements(?:[._-].*)?\.txt|pyproject\.toml|setup\.(?:py|cfg)|Pipfile|Gemfile|.*\.gemspec|package(?:-lock)?\.json|composer\.json|go\.(?:mod|sum)|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|.*\.csproj|mix\.exs|pubspec\.yaml)$/i;
const packageSettings =
  /^(?:\.yarnrc(?:\.yml)?|bunfig\.toml|\.npmrc|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml)$/i;
const entryName = /\.(?:[cm]?[jt]sx?|py|pl|rb|java|jar|php|sh|go|lua|r|cs|fsx)$/i;

export function suggestedInputs(root: string, definition: CaptureDefinition, tree?: string) {
  try {
    const { scenario, service } = definition;
    const launch = CaptureLaunch.parse(definition.launch);
    const cwd = launch.cwd ?? '.';
    const install = launch.installCommand ? suggestedInstall(launch.installCommand) : undefined;
    if (
      service.command !== launch.command ||
      (service.cwd ?? '.') !== cwd ||
      service.shellId ||
      definition.scriptName ||
      scenario.serviceCommandId !== service.id ||
      scenario.preparation !== install?.preparation ||
      (!install && launch.dependencyFiles)
    )
      throw new ContentReviewRequired();
    const start = suggestedLaunch(launch.command);
    const { dependencyFiles, dependencyDigest, fileHashes } = suggestedFiles(
      root,
      cwd,
      install,
      launch.dependencyFiles,
      tree,
    );
    const custom = install && !install.preparation;
    return {
      argv: [start.executable, ...start.args],
      direct: !start.script,
      digest: hashValue({ files: fileHashes(start.executable, start.args), dependencyDigest }),
      policy: install
        ? {
            installCommand: install.command,
            installCwd: custom ? cwd : '.',
            installMayRunCode: !!custom,
            installMayUseNetwork: true,
            ...(dependencyFiles.length
              ? {
                  dependencyFiles,
                  dependencyDigest: custom ? dependencyDigest : hashValue(dependencyFiles),
                }
              : {}),
          }
        : {},
    };
  } catch {
    throw new ContentReviewRequired();
  }
}

export function suggestedFiles(
  root: string,
  cwd: string,
  install: ReturnType<typeof suggestedInstall> | undefined,
  declared: string[] | undefined,
  tree?: string,
) {
  const names = directoryEntries(root, cwd, tree);
  const bytes = (path: string) => {
    checkPath(path);
    const data = tree ? reviewTreeBytes(root, tree, path) : readBytes(scopedPath(root, path));
    if (!data) throw new ContentReviewRequired();
    return data;
  };
  const localFiles = (executable: string, args: string[]) => {
    const paths = new Set<string>();
    if (executable.includes('/')) paths.add(posix.join(cwd, executable));
    for (const arg of args) {
      const value = arg.replace(/^--?[\w-]+=/, '').replace(/^\.\//, '');
      if (value.startsWith('-') || !value) continue;
      if (
        entryName.test(value) ||
        value.includes('/') ||
        (value.includes('.') && names.includes(value))
      )
        paths.add(posix.join(cwd, value));
    }
    return [...paths];
  };
  const dependencies = new Map<string, string>();
  const add = (path: string, requirements = false) => {
    if (dependencies.has(path)) return;
    if (dependencies.size >= 256) throw new ContentReviewRequired();
    const data = bytes(path);
    dependencies.set(path, digest(data));
    if (!requirements) return;
    for (const line of decodeText(data).split(/\r?\n/)) {
      const text = line.replace(/\s*#.*$/, '').trim();
      if (!text) continue;
      const nested = /^(?:-[rc]\s*|--(?:requirement|constraint)(?:=|\s+))([\w./-]+)$/.exec(text);
      if (nested?.[1]) add(posix.join(posix.dirname(path), relativeInput(nested[1])), true);
      else if (text.startsWith('-') || /[\\/$@]/.test(text)) throw new ContentReviewRequired();
    }
  };
  const custom = install && !install.preparation;
  if (custom) {
    if (install.requirements) {
      for (const file of install.requirements) add(posix.join(cwd, relativeInput(file)), true);
    } else if (install.executable) {
      if (!declared?.length) throw new ContentReviewRequired();
      for (const path of localFiles(install.executable, install.args)) add(path);
    }
    for (const name of names)
      if (dependencyName.test(name) || packageSettings.test(name)) add(posix.join(cwd, name));
  }
  for (const path of declared ?? []) add(path);
  if (custom && !dependencies.size) throw new ContentReviewRequired();
  const dependencyFiles = [...dependencies.keys()].sort();
  const dependencyDigest = hashValue(dependencyFiles.map((file) => [file, dependencies.get(file)]));
  return {
    dependencyFiles,
    dependencyDigest,
    fileHashes: (executable: string, args: string[]) =>
      localFiles(executable, args).map((path) => [path, digest(bytes(path))]),
  };
}
