import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  checkLaunchFingerprint,
  ExecutableMissing,
  launchFingerprint,
  treeLaunchFingerprint,
} from '../src/files/launch-fingerprint.ts';

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-fingerprint-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const command = { id: 'check', name: 'Check', argv: ['node', 'check.mjs'], timeoutMs: 1000 };
it('fingerprints scripts, lockfiles, executable contents and config revision while allowing a relocated frozen copy', async () => {
  const root = temp();
  const copy = temp();
  for (const dir of [root, copy]) {
    writeFileSync(join(dir, 'check.mjs'), 'console.log(1)');
    writeFileSync(join(dir, 'package.json'), '{"scripts":{"check":"node check.mjs"}}');
  }
  const first = await launchFingerprint(root, 1, command);
  expect((await launchFingerprint(copy, 1, command)).fingerprint).toBe(first.fingerprint);
  expect(first.executable).toContain('node');
  writeFileSync(join(copy, 'package-lock.json'), '{}');
  expect((await launchFingerprint(copy, 1, command)).fingerprint).not.toBe(first.fingerprint);
  rmSync(join(copy, 'package-lock.json'));
  writeFileSync(join(copy, 'check.mjs'), 'console.log(2)');
  expect((await launchFingerprint(copy, 1, command)).fingerprint).not.toBe(first.fingerprint);
  expect((await launchFingerprint(root, 2, command)).fingerprint).not.toBe(first.fingerprint);
  const binary = join(temp(), 'runner');
  writeFileSync(binary, 'one', { mode: 0o700 });
  const binCommand = { ...command, argv: [binary] };
  const before = await launchFingerprint(root, 1, binCommand);
  writeFileSync(binary, 'two');
  expect((await launchFingerprint(root, 1, binCommand)).fingerprint).not.toBe(before.fingerprint);
});
it('refuses a package manifest linked outside the worktree', async () => {
  const root = temp(),
    outside = temp();
  writeFileSync(join(outside, 'secret.json'), '{}');
  symlinkSync(join(outside, 'secret.json'), join(root, 'package.json'));
  await expect(launchFingerprint(root, 1, command)).rejects.toThrow(/scope|link/);
});

function committed(files: Record<string, string>, link?: [string, string]) {
  const root = temp();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: root })
      .toString()
      .trim();
  git('init', '-q');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text, path.endsWith('.sh') ? { mode: 0o755 } : {});
  }
  if (link) symlinkSync(link[1], join(root, link[0]));
  git('add', '.');
  git('commit', '-qm', 'fixture');
  return { root, tree: git('rev-parse', 'HEAD^{tree}') };
}
it('fingerprints a tree to the value its checked-out copy has, before any copy exists', async () => {
  const files = {
    'check.mjs': 'console.log(1)',
    'package.json': '{"scripts":{"check":"node check.mjs"}}',
    'pnpm-lock.yaml': 'lockfileVersion: 9\n',
    'tools/run.sh': '#!/bin/sh\nexit 0\n',
    'test/a.test.mjs': '',
  };
  const { root, tree } = committed(files);
  for (const argv of [
    ['node', 'check.mjs'],
    ['node', '--test', 'test', 'missing.mjs'],
    ['./tools/run.sh', 'check.mjs'],
  ]) {
    const registered = { ...command, argv };
    const copy = await checkLaunchFingerprint(root, 3, registered);
    expect((await treeLaunchFingerprint(root, tree, 3, registered)).fingerprint).toBe(
      copy.fingerprint,
    );
    expect((await treeLaunchFingerprint(root, tree, 4, registered)).fingerprint).not.toBe(
      copy.fingerprint,
    );
  }
  writeFileSync(join(root, 'check.mjs'), 'console.log(2)');
  const later = await checkLaunchFingerprint(root, 3, command);
  expect((await treeLaunchFingerprint(root, tree, 3, command)).fingerprint).not.toBe(
    later.fingerprint,
  );
});
it.skipIf(process.platform === 'win32')(
  'does not reuse a launch when PATH picks a different installation of the same wrapper',
  async () => {
    const { root, tree } = committed({ 'check.mjs': '' });
    const first = temp();
    const other = temp();
    for (const bin of [first, other])
      writeFileSync(join(bin, 'runner'), '#!/bin/sh\nexec "$0.tool"\n', { mode: 0o700 });
    const registered = { ...command, argv: ['runner'] };
    const inherited = process.env.PATH;
    vi.stubEnv('PATH', first + ':' + inherited);
    const plan = await treeLaunchFingerprint(root, tree, 1, registered);
    expect((await checkLaunchFingerprint(root, 1, registered)).fingerprint).toBe(plan.fingerprint);
    vi.stubEnv('PATH', other + ':' + inherited);
    expect((await checkLaunchFingerprint(root, 1, registered)).fingerprint).not.toBe(
      plan.fingerprint,
    );
  },
);

it('refuses to fingerprint a tree whose launch input is a link or whose executable is not in it', async () => {
  const linked = committed({ 'real.json': '{}' }, ['package.json', 'real.json']);
  await expect(treeLaunchFingerprint(linked.root, linked.tree, 1, command)).rejects.toThrow();
  const plain = committed({ 'check.mjs': '' });
  await expect(
    treeLaunchFingerprint(plain.root, plain.tree, 1, { ...command, argv: ['./absent.sh'] }),
  ).rejects.toThrow(ExecutableMissing);
});
