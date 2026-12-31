import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { git, gitText } from '../src/files/git.ts';
import { captureCandidateAvailable, discoverCaptures } from '../src/proof-brief/capture-options.ts';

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
  await writeFile(join(directory, 'pnpm-lock.yaml'), '');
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
