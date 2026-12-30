import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectToolConfigRevision } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import { git, gitText } from '../src/files/git.ts';
import { captureCandidateAvailable, discoverCaptures } from '../src/proof-brief/capture-options.ts';
import { routeDiscovery } from '../src/proof-brief/route-discovery.ts';

it('skips settings and Git for ordinary changes, and Git for saved services', async () => {
  const runGit = vi.fn(git);
  const trees = { directory: '', baseTree: 'before', headTree: 'after', copy: null };
  const config = vi.fn(() => ({ previewServices: [{ id: 'app', command: 'node app.cjs' }] }));
  expect(
    await captureCandidateAvailable(trees, [{ path: 'main.ts' }], config, runGit),
  ).toBeUndefined();
  expect(config).not.toHaveBeenCalled();
  expect(await captureCandidateAvailable(trees, [{ path: 'Page.tsx' }], config, runGit)).toBe(true);
  expect(runGit).not.toHaveBeenCalled();
});

it('checks the nearest package and both root lockfiles from the comparison, ignoring live edits', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
  const directory = folder.path;
  await gitText(directory, ['init', '-q']);
  await mkdir(join(directory, 'web'));
  await writeFile(join(directory, 'package.json'), '{"packageManager":"pnpm@12.31.0"}');
  const manifest = join(directory, 'web/package.json');
  await writeFile(manifest, '{"scripts":{"dev":"vite"}}');
  await gitText(directory, ['add', '.']);
  const unlocked = await gitText(directory, ['write-tree']);
  await writeFile(
    join(directory, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  );
  await gitText(directory, ['add', 'pnpm-lock.yaml']);
  const locked = await gitText(directory, ['write-tree']);
  const path = 'web/Page.tsx';
  await writeFile(join(directory, path), 'export const Page = () => null;');
  await gitText(directory, ['add', path]);
  const headTree = await gitText(directory, ['write-tree']);
  await writeFile(manifest, '{"scripts":{"dev":"vite && echo unsafe"}}');
  const available = (baseTree: string) =>
    captureCandidateAvailable(
      { directory, baseTree, headTree, copy: null },
      [{ path }],
      () => null,
    );
  expect(await available(locked)).toBe(true);
  expect(await available(unlocked)).toBe(false);
});

it('does not promote an isolated TSX change or a Node entry replaced by a symlink', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
  const directory = folder.path;
  await gitText(directory, ['init', '-q']);
  const path = 'Page.tsx';
  const tree = () => gitText(directory, ['write-tree']);
  const available = (baseTree: string, headTree: string) =>
    captureCandidateAvailable(
      { directory, baseTree, headTree, copy: null },
      [{ path }],
      () => null,
    );
  const empty = await tree();
  await writeFile(join(directory, path), 'export const Page = () => null;');
  await gitText(directory, ['add', path]);
  expect(await available(empty, await tree())).toBe(false);
  await project(directory, 'npm@10.0.0');
  const before = await tree();
  await writeFile(join(directory, path), 'export const Page = () => "changed";');
  await gitText(directory, ['add', path]);
  const oid = await gitText(directory, ['rev-parse', ':app.cjs']);
  await gitText(directory, ['update-index', '--cacheinfo', `120000,${oid},app.cjs`]);
  expect(await available(before, await tree())).toBe(false);
});

async function project(directory: string, packageManager: string) {
  await gitText(directory, ['init', '-q']);
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ packageManager, scripts: { dev: 'vite', start: 'node app.cjs' } }),
  );
  await writeFile(join(directory, 'app.cjs'), 'throw new Error("Discovery must not run this")');
  await gitText(directory, ['add', 'package.json', 'app.cjs']);
  const scope = {
    root: directory,
    projectId: 'app',
    bindingId: 'copy',
    key: 'app',
    copyGeneration: 1,
  };
  return async (baseTree: string, headTree = baseTree) => {
    const { options } = await discoverCaptures(
      { directory, baseTree, headTree, copy: null },
      scope,
      null,
    );
    return options.candidates;
  };
}

it.each([
  ['pnpm@11.0.0', 'pnpm-lock.yaml'],
  ['pnpm@12', 'pnpm-lock.yaml'],
  ['npm@10.0.0', 'package-lock.json'],
  ['yarn@4.1.0', 'yarn.lock'],
  ['bun@1.2.0', 'bun.lock'],
])(
  'keeps direct Node previews and omits framework scripts without preparation on %s',
  async (manager, lock) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
    const candidates = await project(folder.path, manager);
    await writeFile(join(folder.path, lock), '');
    await gitText(folder.path, ['add', lock]);
    const options = await candidates(await gitText(folder.path, ['write-tree']));
    expect(options).toMatchObject([{ source: 'package', command: 'node app.cjs' }]);
    expect(options[0]).not.toHaveProperty('preparation');
  },
);

it('offers a framework preview only when both versions include the pinned manager and lockfile', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
  const candidates = await project(folder.path, 'pnpm@12.31.0');
  const unlocked = await gitText(folder.path, ['write-tree']);
  await writeFile(
    join(folder.path, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
  );
  await gitText(folder.path, ['add', 'pnpm-lock.yaml']);
  const locked = await gitText(folder.path, ['write-tree']);
  expect(await candidates(unlocked, locked)).toMatchObject([{ command: 'node app.cjs' }]);
  expect(await candidates(locked, unlocked)).toMatchObject([{ command: 'node app.cjs' }]);
  expect(await candidates(locked)).toMatchObject([
    { command: expect.stringMatching(/^vite --host /), preparation: 'pnpm_frozen' },
    { command: 'node app.cjs', preparation: 'pnpm_frozen' },
  ]);
});

it.each(['package-lock.json', 'npm-shrinkwrap.json'])(
  'checks tracked npm inputs on both trees for %s and never installs for direct Node scripts',
  async (lock) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
    const candidates = await project(folder.path, 'npm@10.0.0');
    const tree = async (contents: string) => {
      await writeFile(join(folder.path, lock), contents);
      await gitText(folder.path, ['add', lock]);
      return gitText(folder.path, ['write-tree']);
    };
    const valid = await tree('{"lockfileVersion":3,"packages":{"":{}}}');
    const unsupported = await tree('{"lockfileVersion":42}');
    const invalid = await tree('{"lockfileVersion":3,"packages":{"../external":{}}}');
    const options = await candidates(valid);
    expect(options).toMatchObject([
      { framework: 'Vite', preparation: 'npm_ci' },
      { command: 'node app.cjs' },
    ]);
    expect(options[1]).not.toHaveProperty('preparation');
    for (const pair of [
      [valid, unsupported],
      [invalid, valid],
    ] as const)
      expect(await candidates(...pair)).toMatchObject([{ command: 'node app.cjs' }]);
  },
);

it('does not advertise a framework preview for invalid npm inputs in the brief', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
  const directory = folder.path;
  await gitText(directory, ['init', '-q']);
  await writeFile(join(directory, 'package.json'), '{"scripts":{"dev":"vite"}}');
  await writeFile(join(directory, 'package-lock.json'), 'not JSON');
  await writeFile(join(directory, 'Page.tsx'), 'page');
  await gitText(directory, ['add', '.']);
  const tree = await gitText(directory, ['write-tree']);
  expect(
    await captureCandidateAvailable(
      { directory, baseTree: tree, headTree: tree, copy: null },
      [{ path: 'Page.tsx' }],
      () => null,
    ),
  ).toBe(false);
});

it('does not advertise pnpm previews rejected by full discovery on either tree', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
  const directory = folder.path;
  const candidates = await project(directory, 'pnpm@12.31.0');
  const tree = async (version: string) => {
    await writeFile(
      join(directory, 'pnpm-lock.yaml'),
      `lockfileVersion: '${version}'\nimporters:\n  .: {}\n`,
    );
    await writeFile(join(directory, 'Page.tsx'), version);
    await gitText(directory, ['add', '.']);
    return gitText(directory, ['write-tree']);
  };
  const valid = await tree('9.0');
  const invalid = await tree('8.0');
  for (const [baseTree, headTree] of [
    [valid, invalid],
    [invalid, valid],
  ] as const) {
    expect(await candidates(baseTree, headTree)).toEqual([]);
    expect
      .soft(
        await captureCandidateAvailable(
          { directory, baseTree, headTree, copy: null },
          [{ path: 'Page.tsx' }],
          () => null,
        ),
      )
      .toBe(false);
  }
});

async function routeFixture(
  directory: string,
  files: Record<string, string>,
  previewServices?: ProjectToolConfigRevision['previewServices'],
) {
  await gitText(directory, ['init', '-q']);
  const write = async (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(directory, path, '..'), { recursive: true });
      await writeFile(join(directory, path), body);
    }
    await gitText(directory, ['add', '-f', '.']);
    return gitText(directory, ['write-tree']);
  };
  const baseTree = await write(files);
  return async (edits: Record<string, string>, navigated: string[] = []) => {
    const headTree = await write(edits);
    return discoverCaptures(
      { directory, baseTree, headTree, copy: null },
      { root: directory, projectId: 'p', bindingId: 'b', key: 'k', copyGeneration: 1 },
      previewServices
        ? {
            projectId: 'p',
            revision: 1,
            hash: 'a'.repeat(64),
            createdAt: '2026-01-01T00:00:00.000Z',
            checks: [],
            lspServers: [],
            previewServices,
          }
        : null,
      git,
      true,
      { navigated },
    );
  };
}

it('discovers static HTML and its relative, root-relative and CSS assets only in the pinned tree', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const files = {
    'site/about.htm':
      '<link href="../theme.css?rev=1"><img src="/images/logo.png#mark"><style>div {background:url( bg.svg )}</style>',
    'site/bg.svg': 'a',
    'images/logo.png': 'a',
    'theme.css': 'a',
    '.private/index.html': '<img src="/orphan.png">',
    'other.html': '<img src="https://example.test/orphan.png">',
  };
  const discover = await routeFixture(folder.path, files);
  for (const path of ['orphan.png', '.private/index.html', 'credentials/index.html', 'unused.css'])
    expect((await discover({ [path]: 'updated' })).options.candidates).toEqual([]);
  for (const path of ['site/bg.svg', 'images/logo.png', 'theme.css', 'site/about.htm']) {
    const { options } = await discover({
      'site/bg.svg': 'a',
      'images/logo.png': 'a',
      'theme.css': 'a',
      [path]: 'updated',
    });
    expect(options.candidates).toMatchObject([
      {
        route: '/site/about.htm',
        routeSource: 'direct_file',
        command: 'static-tree',
        source: 'static',
        cwd: '.',
      },
    ]);
    expect(options.candidates[0]).not.toHaveProperty('preparation');
    expect(options.canSave).toBe(false);
    expect(
      await captureCandidateAvailable(
        {
          directory: folder.path,
          baseTree: options.baseTree,
          headTree: options.headTree,
          copy: null,
        },
        [{ path }],
        () => null,
      ),
    ).toBe(true);
  }
  expect(
    (await discover({ 'package.json': '{"scripts":{"start":"node app.cjs"}}', 'app.cjs': '' }))
      .options.candidates,
  ).toMatchObject([{ source: 'package' }]);
});

it('finds changed images via linked local stylesheets relative to the HTML and CSS files', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const discover = await routeFixture(folder.path, {
    'index.html': '<link rel="stylesheet" href="styles/main.css?v=1">',
    'sub/index.html': '<link href="/styles/main.css" rel="alternate StyleSheet">',
    'other.html':
      '<link rel="stylesheet" href="https://example.test/styles/main.css"><link rel="icon" href="styles/main.css">',
    'hidden.html': '<link rel="stylesheet" href="/.private/style.css">',
    'styles/main.css': 'body { background: url("../assets/hero.png?size=2#image"); }',
    '.private/style.css': 'body { background: url(/assets/hero.png); }',
  });
  const { options } = await discover({ 'assets/hero.png': 'changed' });
  expect(options.candidates.map((c) => c.route)).toEqual(['/index.html', '/sub/index.html']);
  await writeFile(join(folder.path, 'styles/main.css'), 'body {}');
  expect(
    await captureCandidateAvailable(
      {
        directory: folder.path,
        baseTree: options.baseTree,
        headTree: options.headTree,
        copy: null,
      },
      [{ path: 'assets/hero.png' }],
      () => null,
    ),
  ).toBe(true);
});

it.each(['registered', 'package'])(
  'offers static HTML when the %s preview is unusable',
  async (source) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
    const previewServices =
      source === 'registered' ? [{ id: 'app', command: 'node /home/example/app.js' }] : [];
    const discover = await routeFixture(
      folder.path,
      {
        'index.html': 'before',
        ...(source === 'package'
          ? { 'package.json': '{"scripts":{"dev":"vite"}}', 'package-lock.json': 'invalid' }
          : {}),
      },
      previewServices,
    );
    const { options } = await discover({ 'index.html': 'after' });
    expect.soft(options.candidates).toMatchObject([{ source: 'static', route: '/index.html' }]);
    expect(
      await captureCandidateAvailable(
        {
          directory: folder.path,
          baseTree: options.baseTree,
          headTree: options.headTree,
          copy: null,
        },
        [{ path: 'index.html' }],
        () => ({ previewServices }),
      ),
    ).toBe(true);
  },
);

it('limits indirect static discovery to 64 HTML files', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const discover = await routeFixture(folder.path, {
    ...Object.fromEntries(
      Array.from({ length: 64 }, (_, i) => ['page' + i + '.html', '<p>example</p>']),
    ),
    'z.html': '<img src="last.png">',
  });
  expect((await discover({ 'last.png': 'changed' })).options.candidates).toEqual([]);
});

const appFiles = { 'package.json': '{"scripts":{"start":"node app.cjs"}}', 'app.cjs': '' };
it.each([
  ['app/orders/[id]/page.tsx', '/orders/42'],
  ['pages/orders/[...slug].tsx', '/orders/42/detail'],
  ['src/app/orders/[[...slug]]/page.tsx', '/orders'],
  ['routes/orders/$id.tsx', '/orders/42'],
  ['routes/orders/:id.tsx', '/orders/42'],
  ['app/주문/[id]/page.tsx', '/%EC%A3%BC%EB%AC%B8/42'],
])('only resolves dynamic %s from matching navigation within the run', async (file, route) => {
  const discover = (paths: string[], navigated: string[]) =>
    routeDiscovery('', '', new Map(), paths, git, { navigated })('.', false);
  expect(await discover([file], ['/unrelated'])).toMatchObject([{ needsRoutePrompt: true }]);
  expect(await discover([file], [])).toMatchObject([{ needsRoutePrompt: true }]);
  expect(await discover([file], ['/wrong', route, '/orders/older'])).toMatchObject([
    { route, routeSource: 'agent_navigation' },
  ]);
  expect(await discover([file, 'pages/home.tsx'], [route])).toMatchObject([
    { route: '/home', routeSource: 'direct_file' },
  ]);
});

it('only reuses remembered routes matching the changed dynamic page', async () => {
  const discover = (route: string) =>
    routeDiscovery('', '', new Map(), ['app/orders/[id]/page.tsx'], git, {
      navigated: [],
      remembered: new Map([['.', route]]),
    })('.', false);
  expect(await discover('/orders/17')).toMatchObject([
    { route: '/orders/17', routeSource: 'saved_route' },
  ]);
  expect(await discover('/users/7')).toMatchObject([{ route: '/', needsRoutePrompt: true }]);
  expect(await discover('/orders/17/details')).toMatchObject([{ needsRoutePrompt: true }]);
});

it('scopes navigation and prioritizes services with changed visual files', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'service-routes-'));
  const discover = await routeFixture(
    folder.path,
    {
      'api/app.cjs': '',
      'web/app.cjs': '',
    },
    [
      { id: 'api', command: 'node app.cjs', cwd: 'api' },
      { id: 'web', command: 'node app.cjs', cwd: 'web' },
    ],
  );
  const edits = { 'api/README.md': 'new', 'web/app/orders/[id]/page.tsx': 'changed' };
  const pending = await discover(edits);
  expect
    .soft(pending.selected[0])
    .toMatchObject({ service: { id: 'web' }, needsRoutePrompt: true });
  const { options } = await discover(edits, ['/orders/34']);
  expect(options.candidates[0]).toMatchObject({
    cwd: 'web',
    route: '/orders/34',
    routeSource: 'agent_navigation',
  });
  expect(options.candidates.filter((c) => c.cwd === 'api' && c.route === '/orders/34')).toEqual([]);
});

it('keeps page navigation and dynamic prompts on the app when Storybook shares its folder', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'service-routes-'));
  const page = 'web/app/orders/[id]/page.tsx';
  const discover = await routeFixture(folder.path, { [page]: 'old' }, [
    { id: 'stories', command: 'storybook dev', cwd: 'web' },
    { id: 'app', command: 'next dev', cwd: 'web' },
  ]);
  const edits = { [page]: 'new', 'web/Button.tsx': 'new' };
  expect.soft((await discover(edits)).selected[0]).toMatchObject({
    service: { id: 'app' },
    needsRoutePrompt: true,
  });
  const { selected } = await discover(edits, ['/orders/7']);
  expect.soft(selected[0]).toMatchObject({
    service: { id: 'app' },
    candidate: { route: '/orders/7', routeSource: 'agent_navigation' },
  });
  expect(selected.filter(({ candidate }) => candidate.route === '/orders/7')).toHaveLength(1);
});

it('only matches Storybook history to story routes within a shared folder', async () => {
  const story = '/iframe.html?id=forms-button--primary&viewMode=story';
  const discover = (route: string, storybook: boolean) =>
    routeDiscovery('', '', new Map(), ['web/Button.tsx'], git, {
      navigated: [],
      remembered: new Map([['web', route]]),
    })('web', storybook);
  expect.soft(await discover('/orders/7', true)).toMatchObject([{ routeSource: 'home_fallback' }]);
  expect.soft(await discover(story, false)).toMatchObject([{ routeSource: 'home_fallback' }]);
  expect(await discover(story, true)).toMatchObject([{ route: story, routeSource: 'saved_route' }]);
});

it('skips type imports and re-exports when locating a runtime component consumer', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-routes-'));
  const discover = await routeFixture(folder.path, {
    ...appFiles,
    'src/pages/a.tsx': 'import type { Props } from "../Badge";',
    'src/pages/b.tsx': 'export type { Props } from "../Badge";',
    'src/pages/c.tsx': 'import { type Props } from "../Badge";',
    'src/pages/d.tsx': 'export { type Props, type Size as BadgeSize, } from "../Badge";',
    'src/pages/default.tsx': 'import Badge, { type Props } from "../Badge";',
    'src/pages/mixed.tsx': 'import { Badge, type Props } from "../Badge";',
    'src/pages/profile.tsx': 'import Badge from "../Badge";',
  });
  expect((await discover({ 'src/Badge.tsx': 'changed' })).options.candidates).toMatchObject([
    { route: '/default', routeSource: 'component_import' },
    { route: '/mixed', routeSource: 'component_import' },
    { route: '/profile', routeSource: 'component_import' },
  ]);
});

it.each([
  ['src/pages/profile.astro', '---\nimport Badge from "../Badge";\n---\n<Badge />'],
  ['src/pages/profile.tsx', 'import Badge from "@/Badge";'],
])('resolves %s with Astro frontmatter or JSONC tsconfig paths', async (page, body) => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-routes-'));
  const discover = await routeFixture(folder.path, {
    ...appFiles,
    'tsconfig.json': `{
      // project aliases
      "compilerOptions": { /* active */ "paths": { "@/*": ["src/*",], }, },
    }`,
    [page]: body,
  });
  expect((await discover({ 'src/Badge.tsx': 'changed' })).options.candidates).toMatchObject([
    { route: '/profile', routeSource: 'component_import' },
  ]);
});

it('follows static, barrel, lazy and aliased imports up to four hops and four pages', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-routes-'));
  const discover = await routeFixture(folder.path, {
    ...appFiles,
    'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
    'src/components/index.ts': 'export {Badge} from "./Badge";',
    'src/Box.tsx': 'import {Badge} from "./components";',
    'src/Card.js': 'const Box = require("./Box.js");',
    'src/Deep.ts': 'export * from "./Card";',
    'src/pages/ignored.tsx': 'import "../Deep";',
    'src/pages/pricing.tsx': 'const card = import("@/Card");',
    'src/pages/z1.vue': '<script>import Card from "@/Card"</script>',
    'src/pages/z2.tsx': 'import {Badge} from "@/components";',
    'src/pages/z3.tsx': 'import {Badge} from "@/components";',
    'src/pages/z4.tsx': 'import {Badge} from "@/components";',
  });
  const edits = { 'src/components/Badge.tsx': 'export const Badge = () => null' };
  const { options } = await discover(edits);
  expect(options.candidates).toHaveLength(4);
  expect(options.candidates).toContainEqual(
    expect.objectContaining({ route: '/pricing', routeSource: 'component_import' }),
  );
  expect(options.candidates.map((c) => c.route)).not.toContain('/ignored');
  expect((await discover(edits, ['/cart'])).options.candidates).toMatchObject([
    { route: '/cart', routeSource: 'agent_navigation' },
  ]);
});

it('bounds reverse import discovery to 200 files and falls back for orphan components', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-routes-'));
  const discover = await routeFixture(folder.path, {
    ...appFiles,
    ...Object.fromEntries(
      Array.from({ length: 201 }, (_, i) => ['src/a' + i + '.js', 'export const x=1;']),
    ),
    'src/pages/pricing.tsx': 'import Badge from "../components/Badge";',
  });
  expect(
    (await discover({ 'src/components/Badge.tsx': 'changed' })).options.candidates,
  ).toMatchObject([{ route: '/', routeSource: 'home_fallback' }]);
});

it('discovers JavaScript app pages and only uses concrete paths for dynamic importers', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-dynamic-'));
  const path = 'app/orders/[id]/page.js';
  const discover = await routeFixture(folder.path, {
    ...appFiles,
    [path]: 'import Badge from "../../Badge";',
    'app/Badge.tsx': 'before',
    'pages/unrelated.tsx': '// import Badge from "../app/Badge";',
  });
  const changed = await discover({ 'app/Badge.tsx': 'after' });
  expect(changed.selected[0]).toMatchObject({ needsRoutePrompt: true });
  const direct = await discover({ 'app/Badge.tsx': 'before', [path]: 'updated' }, ['/orders/42']);
  expect(direct.options.candidates).toMatchObject([
    { routeSource: 'agent_navigation', route: '/orders/42' },
  ]);
});

it('finds the importing Storybook story from a component without relying on a matching file name', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'import-story-'));
  const discover = await routeFixture(folder.path, {
    'package.json': JSON.stringify({
      packageManager: 'pnpm@12.31.0',
      scripts: { storybook: 'storybook dev' },
    }),
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
    'src/Widgets.stories.tsx':
      "import{Badge}from './Badge'; export default {title:'Atoms/Widget'}; export const Demo = {};",
  });
  expect((await discover({ 'src/Badge.tsx': 'new' })).options.candidates).toMatchObject([
    {
      route: '/iframe.html?id=atoms-widget--demo&viewMode=story',
      routeSource: 'component_import',
    },
  ]);
});
