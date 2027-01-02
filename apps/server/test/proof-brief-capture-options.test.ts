import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectToolConfigRevision } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, it, vi } from 'vitest';
import { git, gitText } from '../src/files/git.ts';
import { captureCandidateAvailable, discoverCaptures } from '../src/proof-brief/capture-options.ts';
import {
  type RouteHistory,
  routeDiscovery,
  routeHistory,
} from '../src/proof-brief/route-discovery.ts';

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
  return async (edits: Record<string, string>, history: string[] | RouteHistory = []) => {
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
      Array.isArray(history) ? { navigated: history } : history,
    );
  };
}

it.each(['9.15.0', '10.0.1', '11.0.0'])(
  'explains unsupported pnpm %s previews',
  async (version) => {
    await using folder = await mkdtempDisposable(join(tmpdir(), 'capture-options-'));
    const discover = await routeFixture(folder.path, {
      'package.json': JSON.stringify({
        packageManager: `pnpm@${version}`,
        scripts: { dev: 'vite' },
      }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'",
      'index.html': 'before',
    });
    const result = await discover({ 'index.html': 'after' });
    expect(result.options.candidates).toEqual([]);
    expect(result.unsupported).toBe('pnpm');
  },
);

it('ranks only referring static pages by recent capture, then index.html', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const stylesheet = '<link rel="stylesheet" href="/theme.css">';
  const discover = await routeFixture(folder.path, {
    'about.html': stylesheet,
    'download.html': '<a href="/theme.css">Stylesheet</a>',
    'canonical.html': '<link rel="canonical" href="/theme.css">',
    'untyped.html': '<link href="/theme.css">',
    'index.html': stylesheet,
    'shop.html': stylesheet,
    'unused.html': '<link rel="stylesheet" href="https://example.test/theme.css">',
  });
  const edits = { 'theme.css': 'body { color: blue }' };
  expect.soft((await discover(edits)).selected[0]).toMatchObject({
    candidate: { route: '/index.html' },
    unselectedScreens: ['/about.html', '/shop.html'],
  });
  const readiness = { kind: 'text' as const, value: 'Shop', timeoutMs: 8000 };
  const recent = ['/unused.html', '/shop.html'].map((route) => ({
    route,
    readiness,
    routeSource: 'direct_file' as const,
    cwd: '.',
    source: 'static' as const,
    serviceId: 'proof_static_tree',
    command: 'static-tree',
  }));
  const { selected } = await discover(edits, { navigated: [], recent });
  expect(selected.map(({ candidate }) => candidate.route)).toEqual([
    '/shop.html',
    '/index.html',
    '/about.html',
  ]);
  expect(selected[0]?.candidate.readiness).toEqual(readiness);
});

it('prefers a nested index that loads the changed image over unrelated links', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const discover = await routeFixture(folder.path, {
    'index.html': '<a href="site/item.png">Download</a>',
    'site/about.html': '<img src="item.png">',
    'site/index.html': '<img src="item.png">',
  });
  const { selected } = await discover({ 'site/item.png': 'changed' });
  expect(selected.map((item) => item.candidate.route)).toEqual([
    '/site/index.html',
    '/site/about.html',
  ]);
});

it('names a second dynamic page without inventing a URL and recognizes the one opened in preview', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'service-routes-'));
  const discover = await routeFixture(folder.path, {}, [{ id: 'web', command: 'next dev' }]);
  const { selected } = await discover(
    {
      'app/orders/[id]/page.tsx': 'order',
      'app/products/[id]/page.tsx': 'product',
    },
    ['/orders/7'],
  );
  expect(selected[0]).toMatchObject({
    candidate: { route: '/orders/7', routeSource: 'agent_navigation' },
    relatedScreen: true,
    unselectedScreens: ['app/products/[id]/page.tsx'],
  });
});

it('lists up to 32 unselected changed pages independently of the capture option limit', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'service-routes-'));
  const discover = await routeFixture(folder.path, {}, [{ id: 'web', command: 'next dev' }]);
  const names = Array.from({ length: 35 }, (_, i) => `/item${String(i).padStart(2, '0')}`);
  const { selected } = await discover({
    ...Object.fromEntries(names.map((route) => [`pages${route}.tsx`, 'new'])),
    'pages/item01/credentials/index.tsx': 'sensitive',
  });
  expect(selected[0]?.unselectedScreens).toEqual(names.slice(1, 33));
  expect(selected[1]?.unselectedScreens).toEqual([names[0], ...names.slice(2, 33)]);
});

it('lists changed Storybook screens by local story ID and excludes sensitive titles', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'story-routes-'));
  const discover = await routeFixture(folder.path, {}, [{ id: 'story', command: 'storybook dev' }]);
  const names = ['Badge', 'Card', 'Dialog', 'Field', 'Menu', 'Select', 'Toolbar'];
  const { selected } = await discover(
    Object.fromEntries(
      [...names, 'sk-not-a-real-credential'].map((name, i) => [
        `button${i}.stories.tsx`,
        `export default {title:'Controls/${name}'}; export const Demo = {};`,
      ]),
    ),
  );
  expect(selected[0]?.unselectedScreens).toEqual(
    names
      .slice(1)
      .map((name) => `/iframe.html?id=controls-${name.toLowerCase()}--demo&viewMode=story`),
  );
});

it('reuses published screens from this conversation and copy before saved routes, retaining readiness', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'service-routes-'));
  const web = { id: 'web', command: 'next dev', cwd: 'web' };
  const discover = await routeFixture(
    folder.path,
    {
      'web/pages/profile.tsx': 'import "../Badge";',
    },
    [web],
  );
  const db = openDatabase(':memory:');
  try {
    db.exec(`INSERT INTO projects(id,name,description,revision,created_at,updated_at) VALUES ('p','Example','',1,'now','now');
 INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES ('s','p','Demo','',0,1,'now','now','[]'), ('other','p','Other','',0,1,'now','now','[]');
 INSERT INTO workspace_bindings(id,project_id,root_path,is_git,verify_json,created_at,updated_at) VALUES ('b','p','example',1,'{}','now','now');
 INSERT INTO session_worktrees(session_id,binding_id,worktree_path,base_commit,base_tree,created_at) VALUES ('s','b','copy','base','tree','now'), ('other','b','other','base','tree','now');
 INSERT INTO proof_route_memory VALUES ('p','web','/saved','now')`);
    const readiness = { kind: 'text', value: 'Review order', timeoutMs: 12345 };
    const add = (
      id: string,
      route: string,
      {
        state = 'completed',
        session = 's',
        generation = 1,
        service = web,
        published = true,
        capturedReadiness = readiness,
        routeSource = 'direct_file',
        finished = '03',
      } = {},
    ) => {
      const scenario = {
        scenarioId: id,
        revision: 1,
        serviceCommandId: service.id,
        name: 'Test',
        route,
        readiness,
        viewports: [{ width: 320, height: 240, label: 'Small' }],
        themes: ['light'],
      };
      const plan = {
        definition: { service, scenario, source: 'registered' },
        recipe: service,
        routeSource,
      };
      const tree = 'a'.repeat(40);
      db.prepare(
        "INSERT INTO runs(id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES (?,?,'hash','{}','succeeded',1,'{}','now',?)",
      ).run(id, id, session);
      db.prepare(
        "INSERT INTO result_run_targets(run_id,session_id,source,lineage_json,project_id,observation_id) VALUES (?,?,'worktree','[]','p',?)",
      ).run(id, session, id);
      db.prepare(`INSERT INTO proof_auto_runs(run_id,session_id,project_id,binding_id,copy_generation,original_id,copy_identity,run_end_tree,state,plan_json,created_at,updated_at,finished_at)
 VALUES (?,?,'p','b',?,'origin','copy',?,?,?,'now','now',?)`).run(
        id,
        session,
        generation,
        tree,
        state,
        JSON.stringify(plan),
        finished,
      );
      if (!published) return;
      const condition = db
        .prepare(`INSERT INTO proof_visual_conditions(session_id,binding_id,copy_generation,browser_kind,browser_version,recipe_json)
 VALUES (?,'b',?,'chromium','1',?)`)
        .run(
          session,
          generation,
          JSON.stringify({ route, readiness: capturedReadiness, scopeHash: id }),
        );
      db.prepare(`INSERT INTO proof_visual_snapshots(id,condition_id,tree,is_baseline,width,height,png_bytes,png_sha256,captured_at)
 VALUES (?,?,?,0,320,240,5,?,'now')`).run(id, condition.lastInsertRowid, tree, 'a'.repeat(64));
      db.prepare("INSERT INTO proof_visual_run_variants VALUES (?,?,1,'Test',0,'Small',?)").run(
        id,
        id,
        id,
      );
    };
    add('checkout', '/checkout', { finished: '02' });
    add('order', '/orders/17', { finished: '01' });
    add('previous-copy', '/old', { generation: 2 });
    add('different-session', '/other', { session: 'other' });
    add('different-folder', '/api', { service: { ...web, cwd: 'api' } });
    add('different-command', '/app', { service: { ...web, command: 'vite' } });
    add('missing', '/removed', { published: false });
    add('stale', '/mismatch', { capturedReadiness: { ...readiness, value: 'Old' } });
    add('incomplete', '/failed', { state: 'failed' });
    add('fallback', '/', { routeSource: 'home_fallback' });
    add('current', '/', { state: 'pending_discovery', published: false });
    const history = routeHistory(db, 'p', 's', 'current');
    const edits = { 'web/style.css': 'body {}' };
    const { selected } = await discover(edits, history);
    expect.soft(selected.map((s) => s.candidate)).toMatchObject([
      { route: '/checkout', routeSource: 'recent_capture', readiness },
      { route: '/orders/17', routeSource: 'recent_capture', readiness },
    ]);
    expect(selected[0]?.unselectedScreens).toBeUndefined();
    expect(
      (await discover(edits, { ...history, navigated: ['/new'] })).selected[0]?.candidate,
    ).toMatchObject({ route: '/new', routeSource: 'agent_navigation' });
    expect(
      (await discover({ 'web/Badge.tsx': 'new' }, history)).selected[0]?.candidate,
    ).toMatchObject({ route: '/profile', routeSource: 'component_import' });
    expect(
      (await discover({ 'web/app/orders/[id]/page.tsx': 'new' }, history)).selected[0]?.candidate,
    ).toMatchObject({ route: '/orders/17', routeSource: 'recent_capture', readiness });
    db.prepare(
      "UPDATE proof_auto_runs SET route_override='/checkout?step=2' WHERE run_id='current'",
    ).run();
    const retry = await discover(
      { 'web/pages/cart.tsx': 'cart', 'web/pages/checkout.tsx': 'checkout' },
      routeHistory(db, 'p', 's', 'current'),
    );
    expect(retry.selected[0]?.unselectedScreens).toEqual(['web/app/orders/[id]/page.tsx', '/cart']);
  } finally {
    db.close();
  }
});

it('discovers static HTML and its relative, root-relative and CSS assets only in the pinned tree', async () => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'static-routes-'));
  const files = {
    'site/about.htm':
      '<link rel="stylesheet" href="../theme.css?rev=1"><img src="/images/logo.png#mark"><style>div {background:url( bg.svg )}</style>',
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

it.each([
  'vite dev --open --mode demo',
  'react-router dev -p 5010',
  'remix vite:dev',
  'svelte-kit dev',
])('recognizes %s and prepares matching registered packages', async (command) => {
  await using folder = await mkdtempDisposable(join(tmpdir(), 'launchers-'));
  const discover = await routeFixture(
    folder.path,
    {
      'package.json': JSON.stringify({ packageManager: 'pnpm@12.31.0', scripts: { dev: command } }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
    },
    [{ id: 'registered', command: 'pnpm run dev' }],
  );
  const { selected } = await discover({ 'Page.tsx': 'changed' });
  expect(selected.map((s) => s.candidate)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: 'registered', preparation: 'pnpm_frozen' }),
      expect.objectContaining({ source: 'package', preparation: 'pnpm_frozen' }),
    ]),
  );
});
