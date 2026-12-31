import { posix } from 'node:path';
import {
  type ProjectToolConfigRevision,
  type ProofCaptureCandidate,
  ProofCaptureOptions,
  ResourcePath,
  type VisualCapturePreparation,
  type VisualScenarioConfig,
} from '@corral/contracts';
import {
  hasVisualChanges,
  isSecretName,
  redactCredentials,
  redactPortableText,
} from '@corral/core';
import { managerFor } from '../files/check-candidates.ts';
import { preparationInputs, readNpmPreparationInputs } from '../files/check-preparation.ts';
import { git, readBlobBatch } from '../files/git.ts';
import { decodeText, safeRelative } from '../files/service.ts';
import { hashValue } from '../repo-config/content.ts';
import type { ContentScope } from '../repo-config/decisions.ts';
import type { ProofComparisonTrees } from './review-guide.ts';
import { REVIEW_DIFF_OPTIONS } from './review-guide-diff.ts';
import { proofGitEnvironment, treeText } from './tree-file.ts';

type Manifest = { packageManager?: unknown; scripts?: Record<string, unknown> };
type Service = NonNullable<ProjectToolConfigRevision['previewServices']>[number];
type Suggestion = {
  service: Service;
  candidate: ProofCaptureCandidate;
  saved?: VisualScenarioConfig;
  scriptName?: string;
};
type Target = { route: string; relatedPath?: string };
type Files = ReadonlyMap<string, string>;
type CaptureTrees = ProofComparisonTrees & {
  objects?: Parameters<typeof readNpmPreparationInputs>[2];
};
const manifestLimit = 512 * 1024;
const scriptNames = [
  'dev',
  'start',
  'serve',
  'preview',
  'storybook',
  'dev:storybook',
  'storybook:dev',
];
const portVariable = process.platform === 'win32' ? '$env:PORT' : '"$PORT"';
const hostPort = '--host 127.0.0.1 --port ' + portVariable;
const launchers = [
  { pattern: /^storybook dev\b/, framework: 'Storybook', port: 6006, flags: hostPort + ' --ci' },
  {
    pattern: /^next dev\b/,
    framework: 'Next.js',
    port: 3000,
    flags: '--hostname 127.0.0.1 --port ' + portVariable,
  },
  { pattern: /^vite preview\b/, framework: 'Vite', port: 4173, flags: hostPort + ' --strictPort' },
  { pattern: /^vite\b/, framework: 'Vite', port: 5173, flags: hostPort + ' --strictPort' },
  { pattern: /^astro dev\b/, framework: 'Astro', port: 4321, flags: hostPort },
  { pattern: /^nuxt dev\b/, framework: 'Nuxt', port: 3000, flags: hostPort },
  { pattern: /^react-scripts start\b/, framework: 'Create React App', port: 3000, flags: '' },
  {
    pattern: /^node (?!-)(?:\.\/)?(?:[\w-]+\/)*[\w.-]+\.[cm]?js$/,
    framework: 'Node.js',
    flags: '',
  },
];

function scriptBody(scripts: Manifest['scripts'], name: string, automatic: boolean) {
  if (!scripts) return;
  for (let depth = 0; depth <= 2; depth++) {
    const body = scripts[name];
    if (typeof body !== 'string' || body.length > 500) return;
    const nested = /^(?:pnpm|npm) (?:run )?([\w:-]+)$/.exec(body.trim())?.[1];
    if (!nested) {
      if (!automatic && depth === 0 && (`pre${name}` in scripts || `post${name}` in scripts))
        return;
      return body;
    }
    name = nested;
  }
}

function scriptInfo(scripts: Manifest['scripts'], name: string, automatic = false) {
  const body = scriptBody(scripts, name, automatic);
  if (!body) return;
  for (const { pattern, framework, port, flags } of launchers) {
    const match = pattern.exec(body.trim());
    if (!match) continue;
    const args = match.input.slice(match[0].length);
    if (
      !/^(?: +(?:(?:--port|-p)[= ]\d{1,5}|(?:--host(?:name)?|-H)(?:[= ](?:127\.0\.0\.1|localhost))?|--(?:ci|strictPort|no-open|turbo|turbopack|webpack)))*$/.test(
        args,
      )
    )
      return;
    const hint = Number(/(?:--port|-p)[= ](\d+)/.exec(args)?.[1]) || port;
    if (hint && hint > 65535) return;
    return { framework, port: hint, flags, entry: match[0] };
  }
}

function pageRoute(path: string): string | undefined {
  const file = path.replace(/^src\//, '');
  let route: string;
  if (/^app\/(?:.*\/)?page\.[jt]sx?$/.test(file))
    route = file.slice(4).replace(/page\.[jt]sx?$/, '');
  else if (/^routes\/(?:.*\/)?\+page\.svelte$/.test(file))
    route = file.slice(7).replace(/\+page\.svelte$/, '');
  else if (/^pages\/(?!api\/|_).+\.(?:[jt]sx?|vue|astro)$/.test(file))
    route = file
      .slice(6)
      .replace(/\.[^.]+$/, '')
      .replace(/(^|\/)index$/, '');
  else if (/^routes\/[\w/-]+\.[jt]sx?$/.test(file))
    route = file
      .slice(7)
      .replace(/\.[jt]sx?$/, '')
      .replace(/(^|\/)index$/, '');
  else return;
  const parts = route.split('/').filter((part) => part && !/^\([\w-]+\)$/.test(part));
  if (parts.every((part) => /^[\p{L}\p{N}_-]+$/u.test(part))) return '/' + parts.join('/');
}

function storyRoute(source: string | null) {
  if (!source) return;
  const title = /\btitle\s*:\s*['"]([\w /.-]{1,120})['"]/.exec(source)?.[1];
  const story = /\bexport\s+(?:const|function)\s+([A-Z][a-zA-Z0-9_]{0,79})\b/.exec(source)?.[1];
  if (!title || !story || redactPortableText(title) !== title) return;
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  const id = slug(title);
  if (id)
    return (
      '/iframe.html?id=' +
      id +
      '--' +
      slug(story.replace(/([a-z])([A-Z])/g, '$1-$2')) +
      '&viewMode=story'
    );
}

async function regularFiles(directory: string, tree: string, runGit: typeof git) {
  const { stdout } = await runGit(directory, ['ls-tree', '-rz', tree], {
    env: proofGitEnvironment,
    maxBuffer: 8 * 1024 * 1024,
  });
  const files = new Map<string, string>();
  for (const entry of stdout.toString().split('\0')) {
    const [, oid, path] = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(entry) ?? [];
    if (!oid || !path || /(?:^|\/)(?:\.git|\.corral(?:-state)?|node_modules)(?:\/|$)/.test(path))
      continue;
    files.set(path, oid);
  }
  return files;
}

function manifest(text: string | null) {
  if (!text || Buffer.byteLength(text) > manifestLimit) return;
  try {
    const parsed: Manifest = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    if (parsed.scripts && (typeof parsed.scripts !== 'object' || Array.isArray(parsed.scripts)))
      return;
    return parsed;
  } catch {
    return;
  }
}

function registeredPreview(service: Service) {
  return !!service.command.trim() && redactPortableText(service.command) === service.command;
}

function changedFiles(paths: readonly string[], after: Files) {
  return paths
    .filter(
      (path) =>
        after.has(path) &&
        !isSecretName(path) &&
        ResourcePath.safeParse(path).success &&
        redactCredentials(path) === path,
    )
    .slice(0, 256);
}

function packageDirectories(changed: readonly string[], after: Files) {
  const directories = new Set<string>();
  for (const path of changed) {
    let cwd = posix.dirname(path);
    while (cwd !== '.' && !after.has(cwd + '/package.json')) cwd = posix.dirname(cwd);
    if (cwd !== '.') directories.add(cwd);
    if (directories.size === 6) break;
  }
  directories.add('.');
  return directories;
}

function pnpmLocked(files: Files) {
  return files.has('package.json') && files.has('pnpm-lock.yaml');
}

function supportsPnpm({ directory, baseTree, headTree, objects }: CaptureTrees) {
  try {
    for (const tree of new Set([baseTree, headTree])) preparationInputs(directory, tree, objects);
    return true;
  } catch {
    return false;
  }
}

function npmLocked(files: Files) {
  return (
    files.has('package.json') &&
    (files.has('package-lock.json') || files.has('npm-shrinkwrap.json')) &&
    !['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].some((lock) => files.has(lock))
  );
}

function supportsNpm({ directory, baseTree, headTree, objects }: CaptureTrees) {
  try {
    for (const tree of new Set([baseTree, headTree]))
      readNpmPreparationInputs(directory, tree, objects);
    return true;
  } catch {
    return false;
  }
}

async function packagePreviews(
  before: Files,
  after: Files,
  directories: Set<string>,
  read: (cwd: string) => Promise<(Manifest | undefined)[]>,
  automatic = false,
) {
  const root = await read('.');
  const previews = [];
  let unsupported: 'npm' | 'bun' | 'yarn' | undefined;
  for (const cwd of directories) {
    const [previous, head] = cwd === '.' ? root : await read(cwd);
    const base = previous ?? (automatic ? head : undefined);
    if (!base || !head) continue;
    const managers = await Promise.all(
      [before, after].map((files, side) => {
        const declared = (side ? head : base).packageManager;
        const parent = root[side]?.packageManager;
        if (declared && parent && declared !== parent) return null;
        return managerFor(
          declared ?? parent,
          async (file) => files.has(file) || files.has(posix.join(cwd, file)),
        );
      }),
    );
    const manager = managers[1];
    if (manager !== managers[0]) continue;
    const npm =
      manager === 'npm' && !!previous && root.every(Boolean) && [before, after].every(npmLocked);
    if (automatic && manager && manager !== 'pnpm' && !npm) {
      unsupported ??= manager;
      if (manager !== 'npm') continue;
    }
    const frozen =
      manager === 'pnpm' &&
      !!previous &&
      before.has('pnpm-lock.yaml') &&
      after.has('pnpm-lock.yaml') &&
      root.every(
        (manifest) =>
          typeof manifest?.packageManager === 'string' &&
          /^pnpm@12\.\d+\.\d+$/.test(manifest.packageManager),
      );
    for (const name of scriptNames) {
      const info = scriptInfo(head.scripts, name, automatic);
      if (!info || (!automatic && scriptInfo(base.scripts, name)?.entry !== info.entry)) continue;
      const preparation: VisualCapturePreparation | undefined = frozen
        ? 'pnpm_frozen'
        : npm && info.framework !== 'Node.js'
          ? 'npm_ci'
          : undefined;
      if (info.framework === 'Node.js') {
        const path = posix.join(cwd, info.entry.slice('node '.length));
        if (
          (!automatic && !before.has(path)) ||
          !after.has(path) ||
          isSecretName(path) ||
          redactPortableText(path) !== path
        )
          continue;
      } else if (!preparation) continue;
      const command = info.flags ? `${info.entry} ${info.flags}` : info.entry;
      const service = {
        id: 'preview_' + hashValue([cwd, command]).slice(0, 24),
        command,
        ...(cwd !== '.' ? { cwd } : {}),
        timeoutMs: 60000,
      };
      previews.push({ service, info, preparation, scriptName: name });
    }
  }
  return { previews, unsupported };
}

export async function captureCandidateAvailable(
  trees: CaptureTrees,
  files: readonly { path: string }[],
  readConfig: () => Pick<ProjectToolConfigRevision, 'previewServices' | 'visualScenarios'> | null,
  runGit = git,
  cached?: ReadonlyMap<string, Buffer>,
) {
  if (!hasVisualChanges(files)) return;
  const config = readConfig();
  if (config?.visualScenarios?.length) return;
  if (config?.previewServices?.some(registeredPreview)) return true;
  const { directory, baseTree, headTree } = trees;
  const [before, after] = await Promise.all([
    regularFiles(directory, baseTree, runGit),
    regularFiles(directory, headTree, runGit),
  ]);
  const changed = changedFiles(
    files.map(({ path }) => path),
    after,
  );
  const directories = packageDirectories(changed, after);
  const requested = new Map<string, { maxBytes: number }>();
  for (const cwd of directories) {
    const path = posix.join(cwd, 'package.json');
    if (path.includes('\uFFFD') || safeRelative(path) !== path) return;
    for (const side of [before, after]) {
      const oid = side.get(path);
      if (oid && !cached?.has(oid)) requested.set(oid, { maxBytes: manifestLimit });
    }
  }
  const bodies = await readBlobBatch(directory, requested, { env: proofGitEnvironment }, runGit);
  const { previews } = await packagePreviews(before, after, directories, async (cwd) =>
    [before, after].map((side) => {
      const oid = side.get(posix.join(cwd, 'package.json'));
      if (!oid) return undefined;
      const body = cached?.get(oid) ?? bodies.get(oid);
      return body && manifest(decodeText(body, true));
    }),
  );
  return (
    previews.some(({ preparation }) => preparation !== 'npm_ci') ||
    (previews.length > 0 && supportsNpm(trees))
  );
}

export async function discoverCaptures(
  trees: CaptureTrees,
  scope: ContentScope,
  config: ProjectToolConfigRevision | null,
  runGit = git,
  automatic = false,
) {
  const { directory, baseTree, headTree } = trees;
  const names = runGit(
    directory,
    [...REVIEW_DIFF_OPTIONS, '--name-only', '-z', baseTree, headTree, '--'],
    {
      env: proofGitEnvironment,
      maxBuffer: 1024 * 1024,
    },
  ).then((diff) => diff.stdout.toString().split('\0'));
  const visible = (paths: string[]) => hasVisualChanges(paths.map((path) => ({ path })));
  const empty = automatic && !visible(await names);
  const head = empty
    ? Promise.resolve(new Map<string, string>())
    : regularFiles(directory, headTree, runGit);
  const [before, after, paths] = await Promise.all([
    empty ? head : regularFiles(directory, baseTree, runGit),
    head,
    names,
  ]);
  const changed = changedFiles(paths, after);
  const directories = packageDirectories(changed, after);
  const storyFiles = new Set(changed.filter((path) => /\.stories\.[jt]sx?$/.test(path)));
  for (const path of changed) {
    const prefix = path.replace(/\.(?:[jt]sx?|vue|svelte|css)$/, '');
    for (const ext of ['tsx', 'jsx', 'ts', 'js']) {
      const story = prefix + '.stories.' + ext;
      if (after.has(story) && ResourcePath.safeParse(story).success) storyFiles.add(story);
    }
  }
  const stories: Target[] = [];
  for (const relatedPath of [...storyFiles].slice(0, 6)) {
    const route = storyRoute(await treeText(directory, headTree, relatedPath, runGit));
    if (route) stories.push({ route, relatedPath });
  }
  const targets = (cwd: string, storybook: boolean): Target[] => {
    const prefix = cwd === '.' ? '' : cwd + '/';
    const scoped = changed.filter((p) => p.startsWith(prefix));
    const found = storybook
      ? stories.filter((s) => s.relatedPath?.startsWith(prefix))
      : scoped.flatMap((relatedPath) => {
          const route = pageRoute(relatedPath.slice(prefix.length));
          return route ? [{ route, relatedPath }] : [];
        });
    return found.length ? found.slice(0, 4) : [{ route: '/' }];
  };
  const suggestions: Suggestion[] = [];
  let pnpmSupported: boolean | undefined;
  let npmSupported: boolean | undefined;
  const add = (
    service: Service,
    source: ProofCaptureCandidate['source'],
    framework?: string,
    port?: number,
    preparation?: VisualCapturePreparation,
    scriptName?: string,
  ) => {
    const storybook = framework === 'Storybook';
    const configured =
      config?.visualScenarios?.filter((s) => s.serviceCommandId === service.id) ?? [];
    for (const target of targets(service.cwd ?? '.', storybook)) {
      const saved =
        (target.relatedPath ? configured.find((s) => s.route === target.route) : configured[0]) ??
        (automatic ? configured[0] : undefined);
      const prepared =
        preparation ??
        (saved ? saved.preparation : configured.find((s) => s.preparation)?.preparation);
      if (prepared === 'pnpm_frozen') {
        pnpmSupported ??= [before, after].every(pnpmLocked) && supportsPnpm(trees);
        if (!pnpmSupported) continue;
      }
      if (prepared === 'npm_ci') {
        npmSupported ??= [before, after].every(npmLocked) && supportsNpm(trees);
        if (!npmSupported) continue;
      }
      const route = saved?.route ?? target.route;
      if (
        suggestions.some(
          (s) =>
            s.service.command === service.command &&
            (s.service.cwd ?? '.') === (service.cwd ?? '.') &&
            s.candidate.route === route,
        )
      )
        continue;
      suggestions.push({
        service,
        ...(saved ? { saved } : {}),
        ...(scriptName ? { scriptName } : {}),
        candidate: {
          id: 'option_' + hashValue([source, service, route]).slice(0, 24),
          source,
          command: service.command,
          ...(service.cwd ? { cwd: service.cwd } : {}),
          ...(framework ? { framework } : {}),
          ...(port ? { port } : {}),
          ...(target.relatedPath ? { relatedPath: target.relatedPath } : {}),
          ...(prepared ? { preparation: prepared } : {}),
          route,
          readiness: saved?.readiness ?? {
            kind: 'selector',
            value: storybook && target.relatedPath ? '#storybook-root > *' : 'body',
            timeoutMs: 15000,
          },
          viewports: saved?.viewports ?? [
            { width: 1440, height: 900, label: 'Desktop' },
            { width: 390, height: 844, label: 'Mobile' },
          ],
          themes: saved?.themes ?? ['light'],
        },
      });
    }
  };
  for (const service of config?.previewServices ?? []) {
    if (!registeredPreview(service)) continue;
    const launcher = launchers.find(({ pattern }) => pattern.test(service.command.trim()));
    const storybook = /\bstorybook\b/.test(service.command);
    const port = Number(/(?:--port|-p|PORT)[= ](\d{1,5})\b/.exec(service.command)?.[1]);
    add(
      service,
      'registered',
      storybook ? 'Storybook' : launcher?.framework,
      port && port <= 65535 ? port : storybook ? 6006 : launcher?.port,
    );
  }
  const { previews, unsupported } = await packagePreviews(
    before,
    after,
    directories,
    (cwd) =>
      Promise.all(
        [baseTree, headTree].map(async (tree) =>
          manifest(await treeText(directory, tree, posix.join(cwd, 'package.json'), runGit)),
        ),
      ),
    automatic,
  );
  for (const { service, info, preparation, scriptName } of previews)
    add(service, 'package', info.framework, info.port, preparation, scriptName);
  if (automatic) suggestions.sort((left, right) => Number(!!right.saved) - Number(!!left.saved));
  const selected = suggestions.slice(0, 32);
  const candidates = selected.map(({ candidate }) => candidate);
  const options = ProofCaptureOptions.parse({
    baseTree,
    headTree,
    copyGeneration: scope.copyGeneration,
    fingerprint: hashValue([scope.key, baseTree, headTree, config?.hash ?? null, candidates]),
    canSave:
      !scope.reviewOrigin &&
      !scope.independentReview &&
      (config?.visualScenarios?.length ?? 0) < 16 &&
      (config?.previewServices?.length ?? 0) < 16,
    candidates,
  });
  return {
    options,
    selected,
    unsupported,
    visual: visible(paths),
  };
}
