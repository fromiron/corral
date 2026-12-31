import { posix } from 'node:path';
import { ResourcePath, type RouteDiscoverySource } from '@corral/contracts';
import { hasVisualChanges, redactCredentials, redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { git } from '../files/git.ts';
import { safeTreePath, treeSources } from './static-tree.ts';
import { treeText } from './tree-file.ts';

export type RouteHistory = {
  navigated: string[];
  remembered?: ReadonlyMap<string, string>;
};
export type Target = {
  route: string;
  relatedPath?: string;
  routeSource: RouteDiscoverySource;
  needsRoutePrompt?: true;
};

export function routeHistory(
  db: Db,
  projectId: string,
  sessionId: string,
  runId?: string,
): RouteHistory {
  const navigated = runId
    ? db
        .prepare<[string, string], { route: string }>(
          'SELECT route FROM proof_run_navigated_routes WHERE session_id=? AND run_id=? ORDER BY id DESC',
        )
        .all(sessionId, runId)
        .map((r) => r.route)
    : [];
  const saved = db
    .prepare<[string], { cwd: string; route: string }>(
      'SELECT cwd,route FROM proof_route_memory WHERE project_id=?',
    )
    .all(projectId);
  return {
    navigated,
    remembered: new Map(saved.map(({ cwd, route }) => [cwd, route])),
  };
}

export function isStoryRoute(route: string) {
  return route.startsWith('/iframe.html?');
}

function matchesRoute(patterns: RegExp[], route: string, storybook: boolean) {
  if (storybook) return isStoryRoute(route);
  const [path = ''] = route.split(/[?#]/, 1);
  if (path === '/iframe.html') return false;
  if (!patterns.length) return true;
  if (/%2f|%5c/i.test(path)) return false;
  const decoded = path
    .split('/')
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    })
    .join('/');
  return patterns.some((pattern) => pattern.test(decoded));
}

function pageRoute(path: string) {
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
  else if (/^routes\/.+\.[jt]sx?$/.test(file))
    route = file
      .slice(7)
      .replace(/\.[jt]sx?$/, '')
      .replace(/(^|\/)index$/, '');
  else return;
  const parts = route.split('/').filter((part) => part && !/^\([\w-]+\)$/.test(part));
  const tokens: string[] = [];
  let dynamic = false;
  for (const [i, part] of parts.entries()) {
    if (/^[\p{L}\p{N}_-]+$/u.test(part)) {
      tokens.push('/' + part);
      continue;
    }
    dynamic = true;
    if (/^(?:\[[\w-]+\]|[:$][\w-]+)$/.test(part)) tokens.push('/[^/]+');
    else if (i === parts.length - 1 && /^\[\.\.\.[\w-]+\]$/.test(part)) tokens.push('/.+');
    else if (i === parts.length - 1 && /^\[\[\.\.\.[\w-]+\]\]$/.test(part)) tokens.push('(?:/.*)?');
    else return;
  }
  return dynamic ? new RegExp('^' + tokens.join('') + '/?$', 'u') : '/' + parts.join('/');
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

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro'];
const scriptPage = /(?:^|\/)(?:app\/(?:.*\/)?page|routes\/.+)\.[jt]s$/;
export function visualFile(path: string) {
  return scriptPage.test(path) || hasVisualChanges([{ path }]);
}
const storyFile = /\.stories\.[cm]?[jt]sx?$/;
type Files = ReadonlyMap<string, string>;

export function inServiceScope(path: string, cwd: string, storybook: boolean) {
  const prefix = cwd === '.' ? '' : cwd + '/';
  if (!path.startsWith(prefix)) return false;
  if (storyFile.test(path)) return storybook;
  return !storybook || !pageRoute(path.slice(prefix.length));
}

function typeOnly(statement: string) {
  if (/^(?:import|export)\s+type\b/.test(statement)) return true;
  const named = /^(?:import|export)\s*\{([^}]*)\}/.exec(statement)?.[1];
  if (!named?.trim()) return false;
  return named
    .trim()
    .replace(/,$/, '')
    .split(',')
    .every((item) => /^type\s+[\w$]+(?:\s+as\s+[\w$]+)?$/.test(item.trim()));
}

function aliases(path: string, text: string) {
  const result = new Map<string, string[]>();
  try {
    const json = text
      .replace(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (token) =>
        token.startsWith('/') ? ' ' : token,
      )
      .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (token) => (token === ',' ? '' : token));
    const options = JSON.parse(json)?.compilerOptions;
    for (const [key, values] of Object.entries(options?.paths ?? {})) {
      if (!key.endsWith('/*') || !Array.isArray(values)) continue;
      const dirs = values
        .filter((v) => typeof v === 'string' && v.endsWith('/*'))
        .map((v) => posix.join(posix.dirname(path), options.baseUrl ?? '.', v.slice(0, -1)));
      if (dirs.length) result.set(key.slice(0, -1), dirs);
    }
  } catch {}
  return result;
}

function resolveImport(
  files: Files,
  path: string,
  spec: string,
  mappings: ReturnType<typeof aliases>,
) {
  const bases = spec.startsWith('.') ? [posix.join(posix.dirname(path), spec)] : [];
  for (const [key, dirs] of mappings)
    if (spec.startsWith(key))
      for (const dir of dirs) bases.push(posix.join(dir, spec.slice(key.length)));
  for (const base of bases) {
    if (!safeTreePath(base)) continue;
    if (files.has(base)) return base;
    for (const candidate of [base.replace(/\.[cm]?jsx?$/, ''), base + '/index'])
      for (const ext of extensions) if (files.has(candidate + ext)) return candidate + ext;
  }
}

async function reverseGraph(directory: string, files: Files, runGit: typeof git) {
  const paths: string[] = [];
  for (const path of files.keys()) {
    if (
      (posix.basename(path) === 'tsconfig.json' || extensions.includes(posix.extname(path))) &&
      safeTreePath(path) &&
      ResourcePath.safeParse(path).success &&
      redactCredentials(path) === path
    )
      paths.push(path);
    if (paths.length === 200) break;
  }
  const sources = await treeSources(directory, files, paths, runGit);
  const configs = new Map<string, ReturnType<typeof aliases>>();
  for (const [path, body] of sources)
    if (posix.basename(path) === 'tsconfig.json')
      configs.set(posix.dirname(path), aliases(path, body));
  const reverse = new Map<string, Set<string>>();
  for (const [path, body] of sources) {
    if (path.endsWith('.json')) continue;
    let dir = posix.dirname(path);
    while (dir !== '.' && !configs.has(dir)) dir = posix.dirname(dir);
    const mappings = configs.get(dir) ?? new Map();
    const imports =
      /\/\/[^\n\r]*|\/\*[\s\S]*?\*\/|\b(?:(?:import|require)\s*\(\s*|(?:import|export)\b[\w$*,\s{}]{1,2048}?\bfrom\s*|import\s*)['"]([^'"\r\n]+)['"]/g;
    const script = path.endsWith('.astro')
      ? (/^\s*---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(body)?.[1] ?? '')
      : body;
    for (const match of script.matchAll(imports)) {
      if (!match[1] || typeOnly(match[0])) continue;
      const dependency = resolveImport(files, path, match[1], mappings);
      if (!dependency) continue;
      const parents = reverse.get(dependency) ?? new Set();
      parents.add(path);
      reverse.set(dependency, parents);
    }
  }
  return { reverse, sources };
}

export function routeDiscovery(
  directory: string,
  tree: string,
  files: Files,
  changed: string[],
  runGit: typeof git,
  history: RouteHistory,
) {
  let graph: ReturnType<typeof reverseGraph> | undefined;
  const cache = new Map<string, Target[]>();
  async function discover(cwd: string, storybook: boolean): Promise<Target[]> {
    const prefix = cwd === '.' ? '' : cwd + '/';
    const scoped = changed.filter((path) => inServiceScope(path, cwd, storybook));
    const dynamic: RegExp[] = [];
    const found: Target[] = [];
    const add = (relatedPath: string, source: RouteDiscoverySource, body?: string) => {
      const route = storybook
        ? storyRoute(body ?? null)
        : pageRoute(relatedPath.slice(prefix.length));
      if (route instanceof RegExp) dynamic.push(route);
      else if (route && !found.some((t) => t.route === route))
        found.push({ route, relatedPath, routeSource: source });
    };
    if (storybook) {
      for (const path of scoped.filter((p) => storyFile.test(p)).slice(0, 6))
        add(path, 'direct_file', (await treeText(directory, tree, path, runGit)) ?? '');
    } else for (const path of scoped) add(path, 'direct_file');
    if (found.length) return found.slice(0, 4);
    const route =
      scoped.length && history.navigated.find((path) => matchesRoute(dynamic, path, storybook));
    if (route) return [{ route, routeSource: 'agent_navigation' }];
    if (!dynamic.length && scoped.length) {
      graph ??= reverseGraph(directory, files, runGit);
      const { reverse, sources } = await graph;
      const visited = new Set(scoped);
      let level = scoped;
      for (let depth = 0; depth < 4 && level.length; depth++) {
        const next: string[] = [];
        for (const file of level)
          for (const path of reverse.get(file) ?? []) {
            if (visited.has(path) || !path.startsWith(prefix)) continue;
            visited.add(path);
            if (storyFile.test(path)) {
              if (storybook) add(path, 'component_import', sources.get(path));
            } else if (!pageRoute(path.slice(prefix.length))) next.push(path);
            else if (!storybook) add(path, 'component_import');
            if (found.length === 4) return found;
          }
        level = next;
      }
      if (found.length) return found;
    }
    const saved = history.remembered?.get(cwd);
    if (saved && matchesRoute(dynamic, saved, storybook))
      return [{ route: saved, routeSource: 'saved_route' }];
    return [
      {
        route: '/',
        routeSource: 'home_fallback',
        ...(dynamic.length ? { needsRoutePrompt: true as const } : {}),
      },
    ];
  }
  return async (cwd: string, storybook: boolean) => {
    const key = JSON.stringify([cwd, storybook]);
    const prior = cache.get(key);
    if (prior) return prior;
    const routes = await discover(cwd, storybook);
    cache.set(key, routes);
    return routes;
  };
}
