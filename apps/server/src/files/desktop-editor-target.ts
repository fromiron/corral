import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gitText } from './git.ts';

export type DesktopEditorRefusal = {
  ok: false;
  reason: 'untrusted_project' | 'worktree_missing' | 'generation_mismatch';
};

export type DesktopEditorTarget = DesktopEditorRefusal | { ok: true; path: string };

export function canonicalEditorWorktree(root: string, path: string): string | null {
  const inside = relative(root, path);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return null;
  try {
    const canonical = realpathSync.native(path);
    const expected = join(realpathSync.native(root), inside);
    if (
      relative(expected, canonical) ||
      !lstatSync(root).isDirectory() ||
      !lstatSync(path).isDirectory() ||
      !lstatSync(join(canonical, '.git')).isFile()
    )
      return null;
    return canonical;
  } catch {
    return null;
  }
}

export async function registeredEditorWorktree(path: string, original: string): Promise<boolean> {
  try {
    const [gitDir, projectCommonDir] = await Promise.all([
      gitText(path, ['rev-parse', '--absolute-git-dir']),
      gitText(original, ['rev-parse', '--git-common-dir']),
    ]);
    const adminDir = realpathSync.native(gitDir);
    const worktrees = join(realpathSync.native(resolve(original, projectCommonDir)), 'worktrees');
    if (relative(worktrees, dirname(adminDir))) return false;
    const gitFile = (await readFile(join(adminDir, 'gitdir'), 'utf8')).replace(/\r?\n$/, '');
    return realpathSync.native(resolve(adminDir, gitFile)) === join(path, '.git');
  } catch {
    return false;
  }
}
