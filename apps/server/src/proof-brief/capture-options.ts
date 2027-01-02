import { posix } from 'node:path';
import {
  isStorybookCaptureRoute,
  type ProjectToolConfigRevision,
  type ProofCaptureCandidate,
  ProofCaptureOptions,
  ResourcePath,
  type VisualCapturePreparation,
  type VisualScenarioConfig,
} from '@corral/contracts';
import { isSecretName, redactCredentials, redactPortableText } from '@corral/core';
import { managerFor } from '../files/check-candidates.ts';
import { preparationInputs, readNpmPreparationInputs } from '../files/check-preparation.ts';
import { git, readBlobBatch } from '../files/git.ts';
import { decodeText, safeRelative } from '../files/service.ts';
import { hashValue } from '../repo-config/content.ts';
import type { ContentScope } from '../repo-config/decisions.ts';
import type { ProofComparisonTrees } from './review-guide.ts';
import { REVIEW_DIFF_OPTIONS } from './review-guide-diff.ts';
import {
  inServiceScope,
  isStoryRoute,
  matchesRoute,
  type RouteHistory,
  routeDiscovery,
  type Target,
  visualFile,
} from './route-discovery.ts';
import {
  regularFiles,
  safeTreePath,
  staticPath,
  staticTargets,
  templateFiles,
} from './static-tree.ts';
import { proofGitEnvironment, treeText } from './tree-file.ts';

type Manifest = { packageManager?: unknown; scripts?: Record<string, unknown> };
type Service = NonNullable<ProjectToolConfigRevision['previewServices']>[number];
export type Suggestion = {
  service: Service;
  scopeRank: number;
  recency?: number;
  relatedScreen?: true;
  unselectedScreens?: string[];
  candidate: ProofCaptureCandidate & { routeSource: Target['routeSource'] };
  saved?: VisualScenarioConfig;
  scriptName?: string;
  needsRoutePrompt?: true;
};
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
  { pattern: /^react-router dev\b/, framework: 'React Router', port: 5173, flags: hostPort },
  { pattern: /^remix vite:dev\b/, framework: 'Remix', port: 5173, flags: hostPort },
  { pattern: /^svelte-kit dev\b/, framework: 'SvelteKit', port: 5173, flags: hostPort },
  { pattern: /^vite(?: dev)?\b/, framework: 'Vite', port: 5173, flags: hostPort + ' --strictPort' },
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
      !/^(?: +(?:(?:--port|-p)[= ]\d{1,5}|(?:--host(?:name)?|-H)(?:[= ](?:127\.0\.0\.1|localhost))?|--mode[= ][\w-]+|--(?:ci|strictPort|open|no-open|turbo|turbopack|webpack)))*$/.test(
        args,
      )
    )
      return;
    const hint = Number(/(?:--port|-p)[= ](\d+)/.exec(args)?.[1]) || port;
    if (hint && hint > 65535) return;
    const safe = args.match(/--(?:mode[= ][\w-]+|turbo(?:pack)?|webpack)\b/g) ?? [];
    return {
      framework,
      port: hint,
      flags: [flags, ...safe].filter(Boolean).join(' '),
      entry: match[0],
    };
  }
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

export function changedFiles(paths: readonly string[], after: Files) {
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

function preparationSupport(trees: CaptureTrees, before: Files, after: Files) {
  let pnpmSupported: boolean | undefined;
  let npmSupported: boolean | undefined;
  return (preparation?: VisualCapturePreparation) => {
    if (preparation === 'pnpm_frozen') {
      pnpmSupported ??= [before, after].every(pnpmLocked) && supportsPnpm(trees);
      return pnpmSupported;
    }
    if (preparation === 'npm_ci') {
      npmSupported ??= [before, after].every(npmLocked) && supportsNpm(trees);
      return npmSupported;
    }
    return true;
  };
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
  let unsupported: 'npm' | 'bun' | 'yarn' | 'pnpm' | undefined;
  let canServeStatic = true;
  for (const cwd of directories) {
    const [previous, head] = cwd === '.' ? root : await read(cwd);
    const base = previous ?? (automatic ? head : undefined);
    if (!head) continue;
    const hasPreviewScript = scriptNames.some((name) => scriptInfo(head.scripts, name, true));
    if (!base) {
      if (hasPreviewScript) canServeStatic = false;
      continue;
    }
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
    if (manager !== managers[0]) {
      if (hasPreviewScript) canServeStatic = false;
      continue;
    }
    const npm =
      manager === 'npm' && !!previous && root.every(Boolean) && [before, after].every(npmLocked);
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
    if (hasPreviewScript && !frozen && !npm) {
      canServeStatic = false;
      const declared = head.packageManager ?? root[1]?.packageManager;
      if (
        manager &&
        (manager !== 'pnpm' ||
          (typeof declared === 'string' && /^pnpm@(?:9|10|11)\b/.test(declared)))
      )
        unsupported ??= manager;
    }
    if (automatic && (manager === 'yarn' || manager === 'bun')) continue;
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
  return { previews, unsupported, canServeStatic };
}

export async function captureCandidateAvailable(
  trees: CaptureTrees,
  files: readonly { path: string }[],
  readConfig: () => Pick<ProjectToolConfigRevision, 'previewServices' | 'visualScenarios'> | null,
  runGit = git,
  cached?: ReadonlyMap<string, Buffer>,
) {
  if (!files.some(({ path }) => visualFile(path))) return;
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
  const { previews, canServeStatic } = await packagePreviews(
    before,
    after,
    directories,
    async (cwd) =>
      [before, after].map((side) => {
        const oid = side.get(posix.join(cwd, 'package.json'));
        if (!oid) return undefined;
        const body = cached?.get(oid) ?? bodies.get(oid);
        return body && manifest(decodeText(body, true));
      }),
  );
  const supported = preparationSupport(trees, before, after);
  return (
    previews.some(({ preparation }) => supported(preparation)) ||
    (canServeStatic && (await staticTargets(directory, after, changed, runGit)).length > 0)
  );
}

function screenLabel(route: string) {
  if (route.length > 2048 || redactCredentials(route) !== route) return;
  if (route === '/' || isStorybookCaptureRoute(route)) return route;
  if (!route.startsWith('/')) return;
  try {
    const path = decodeURIComponent(route.slice(1));
    if (safeTreePath(path) && !/[?#]/.test(path) && redactCredentials(path) === path) return route;
  } catch {}
}

export function screenPath(route: string) {
  if (isStorybookCaptureRoute(route))
    return `/iframe.html?id=${new URLSearchParams(route.split('?')[1]).get('id')}`;
  return route.split(/[?#]/, 1)[0] ?? '';
}

export async function discoverCaptures(
  trees: CaptureTrees,
  scope: ContentScope,
  config: ProjectToolConfigRevision | null,
  runGit = git,
  automatic = false,
  history: RouteHistory = { navigated: [] },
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
  const indicated =
    automatic &&
    history.proposed !== undefined &&
    (history.proposed.length > 0 || history.navigated.length > 0);
  const savedFiles = new Set(history.methods?.flatMap((screen) => screen.files));
  const empty =
    automatic &&
    !indicated &&
    !(await names).some((path) => visualFile(path) || savedFiles.has(path));
  const head = empty
    ? Promise.resolve(new Map<string, string>())
    : regularFiles(directory, headTree, runGit);
  const [before, after, paths] = await Promise.all([
    empty ? head : regularFiles(directory, baseTree, runGit),
    head,
    names,
  ]);
  const changed = changedFiles(paths, after);
  const changedPaths = new Set(changed);
  const savedMethods = (history.methods ?? [])
    .filter((screen) => screen.files.some((path) => changedPaths.has(path)))
    .slice(0, 3)
    .map((screen) => ({ ...screen, files: screen.files.filter((path) => changedPaths.has(path)) }));
  const directories = packageDirectories(changed, after);
  const visualPaths = changed.filter(visualFile);
  const screens = new Map<string, { label: string; file: string; pattern?: RegExp }>();
  const targets = routeDiscovery(
    directory,
    headTree,
    after,
    visualPaths,
    runGit,
    history,
    (file, pattern) => {
      if (
        automatic &&
        screens.size < 256 &&
        file.length <= 2048 &&
        safeTreePath(file) &&
        redactCredentials(file) === file
      )
        screens.set(file, { label: file, file, pattern });
    },
  );
  const supported = preparationSupport(trees, before, after);
  const templates = new Set<string>();
  const add = async (
    suggestions: Suggestion[],
    service: Service,
    source: ProofCaptureCandidate['source'],
    framework?: string,
    port?: number,
    preparation?: VisualCapturePreparation,
    scriptName?: string,
  ) => {
    const cwd = service.cwd ?? '.';
    const storybook = framework === 'Storybook';
    const inScope = visualPaths.some((path) => inServiceScope(path, cwd, storybook));
    const configured =
      config?.visualScenarios?.filter(
        (s) => s.serviceCommandId === service.id && (!storybook || isStoryRoute(s.route)),
      ) ?? [];
    const recent = history.recent?.filter(
      (screen) =>
        screen.cwd === cwd &&
        screen.source === source &&
        screen.serviceId === service.id &&
        screen.command === service.command &&
        screen.shellId === service.shellId,
    );
    let routes: Target[] =
      source === 'static'
        ? await staticTargets(directory, after, changed, runGit, recent)
        : await targets(cwd, storybook, recent);
    if (source === 'static' && automatic) {
      const proposed = history.proposed?.length
        ? history.proposed
        : savedMethods.map(({ route }) => route);
      for (const route of proposed) {
        const path = staticPath(route);
        if (
          path &&
          /\.html?$/i.test(path) &&
          after.has(path) &&
          !routes.some((r) => r.relatedPath === path)
        )
          routes.push({
            route,
            routeSource: history.proposed?.length ? 'agent_proposal' : 'saved_method',
            relatedPath: path,
          });
      }
      const hinted = [...proposed, ...(history.override ? [history.override] : [])];
      const pages = [
        ...new Set([
          ...hinted.flatMap((route) => staticPath(route) ?? []),
          ...routes.flatMap((item) => item.relatedPath ?? []).slice(0, 64),
        ]),
      ];
      for (const path of await templateFiles(directory, before, after, pages, runGit))
        templates.add(path);
      if (templates.size)
        routes = routes.filter((route) => !route.relatedPath || !templates.has(route.relatedPath));
    }
    if (automatic)
      for (const target of routes) {
        if (screens.size >= 256) break;
        const label = target.relatedPath && screenLabel(target.route);
        if (label && target.relatedPath)
          screens.set(screenPath(label), { label, file: target.relatedPath });
      }
    for (const target of routes.slice(0, 4)) {
      const saved =
        (target.relatedPath ? configured.find((s) => s.route === target.route) : configured[0]) ??
        (automatic ? configured[0] : undefined);
      const inherited =
        source === 'registered' &&
        [before, after].every((files) => files.has(posix.join(cwd, 'package.json')))
          ? (['pnpm_frozen', 'npm_ci'] as const).find(supported)
          : undefined;
      const prepared =
        preparation ??
        (saved ? saved.preparation : configured.find((s) => s.preparation)?.preparation) ??
        inherited;
      if (!supported(prepared)) continue;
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
        scopeRank: !inScope ? 0 : cwd === '.' ? 1 : 2,
        ...(target.recency !== undefined && !saved ? { recency: target.recency } : {}),
        ...(saved ? { saved } : {}),
        ...(!saved && target.needsRoutePrompt ? { needsRoutePrompt: true } : {}),
        ...(scriptName ? { scriptName } : {}),
        candidate: {
          id: 'option_' + hashValue([source, service, route]).slice(0, 24),
          source,
          routeSource: saved ? 'configured' : target.routeSource,
          command: service.command,
          ...(service.cwd ? { cwd: service.cwd } : {}),
          ...(framework ? { framework } : {}),
          ...(port ? { port } : {}),
          ...(target.relatedPath ? { relatedPath: target.relatedPath } : {}),
          ...(prepared ? { preparation: prepared } : {}),
          route,
          readiness: saved?.readiness ??
            target.readiness ?? {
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
  const suggestions: Suggestion[] = [];
  for (const service of config?.previewServices ?? []) {
    if (!registeredPreview(service)) continue;
    const launcher = launchers.find(({ pattern }) => pattern.test(service.command.trim()));
    const storybook = /\bstorybook\b/.test(service.command);
    const port = Number(/(?:--port|-p|PORT)[= ](\d{1,5})\b/.exec(service.command)?.[1]);
    await add(
      suggestions,
      service,
      'registered',
      storybook ? 'Storybook' : launcher?.framework,
      port && port <= 65535 ? port : storybook ? 6006 : launcher?.port,
    );
  }
  const { previews, unsupported, canServeStatic } = await packagePreviews(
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
    await add(suggestions, service, 'package', info.framework, info.port, preparation, scriptName);
  const staticFallback = async () => {
    if (!canServeStatic) return [];
    const fallback: Suggestion[] = [];
    await add(fallback, { id: 'proof_static_tree', command: 'static-tree', cwd: '.' }, 'static');
    return fallback;
  };
  const priority = [
    'configured',
    'direct_file',
    'agent_navigation',
    'component_import',
    'recent_capture',
    'saved_route',
    'home_fallback',
  ];
  suggestions.sort(
    (left, right) =>
      right.scopeRank - left.scopeRank ||
      (automatic
        ? priority.indexOf(left.candidate.routeSource) -
            priority.indexOf(right.candidate.routeSource) ||
          (left.recency ?? 0) - (right.recency ?? 0) ||
          Number(!!right.needsRoutePrompt) - Number(!!left.needsRoutePrompt)
        : 0),
  );
  const includeStatic =
    !suggestions.length ||
    (!automatic && suggestions.every((s) => s.candidate.source === 'registered'));
  const fallback = includeStatic ? await staticFallback() : [];
  const withScreens = (items: Suggestion[]) => {
    if (screens.size)
      for (const item of items) {
        const chosen = screenPath(history.override ?? item.candidate.route);
        const others: string[] = [];
        for (const [path, { label, pattern }] of screens) {
          const match = pattern
            ? !item.needsRoutePrompt && matchesRoute([pattern], chosen, false)
            : path === chosen;
          if (match) item.relatedScreen = true;
          else if (others.length < 32) others.push(label);
        }
        if (others.length) item.unselectedScreens = others;
      }
    return items;
  };
  const selected = withScreens([...suggestions.slice(0, 32 - fallback.length), ...fallback]);
  const candidates = selected.map(({ candidate }) => candidate);
  const options = ProofCaptureOptions.parse({
    baseTree,
    headTree,
    copyGeneration: scope.copyGeneration,
    fingerprint: hashValue([scope.key, baseTree, headTree, config?.hash ?? null, candidates]),
    canSave:
      candidates.some((candidate) => candidate.source !== 'static') &&
      !scope.reviewOrigin &&
      !scope.independentReview &&
      (config?.visualScenarios?.length ?? 0) < 16 &&
      (config?.previewServices?.length ?? 0) < 16,
    candidates,
  });
  return {
    options,
    selected,
    changed,
    savedMethods,
    screenInventory() {
      const pages = [...screens.values()].map(({ label, file, pattern }) => ({
        name: label,
        file,
        ...(pattern ? { pattern: pattern.source } : { route: screenPath(label) }),
      }));
      const covered = new Set(pages.map((page) => page.file));
      return [
        ...pages,
        ...visualPaths
          .filter((path) => !covered.has(path) && safeTreePath(path) && path.length <= 2048)
          .map((file) => ({ file, name: file })),
      ].slice(0, 256);
    },
    async *withStaticFallback() {
      yield* selected;
      if (!includeStatic) yield* withScreens(await staticFallback());
    },
    unsupported,
    templates,
    visual: paths.some(visualFile) || indicated || savedMethods.length > 0,
  };
}
