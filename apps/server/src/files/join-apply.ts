import { type link, lstat, mkdir, type rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { git, gitText } from './git.ts';

type BlobEntry = { mode: string; oid: string };
export type JoinPath = { path: string; before: BlobEntry | null; after: BlobEntry | null };

export class JoinPathChanged extends Error {}

export async function applyJoinPaths(
  root: string,
  journal: string,
  changes: JoinPath[],
  io: { rename: typeof rename; link: typeof link },
  checkPath: (root: string, path: string) => Promise<unknown>,
  verifyTree: () => Promise<boolean>,
) {
  await mkdir(journal, { mode: 0o700 });
  await writeFile(join(journal, 'paths.json'), JSON.stringify(changes), { flag: 'wx' });
  const displaced: JoinPath[] = [];
  const verifyDisplaced = async (change: JoinPath) => {
    const backup = join(journal, 'before', change.path);
    const info = await lstat(backup);
    if (
      !info.isFile() ||
      (process.platform !== 'win32' &&
        Boolean(info.mode & 0o100) !== (change.before!.mode === '100755')) ||
      (await gitText(root, ['hash-object', '--no-filters', '--', backup])) !== change.before!.oid
    ) {
      await checkPath(root, change.path)
        .then(() => io.link(backup, join(root, change.path)))
        .catch(() => {});
      throw new JoinPathChanged();
    }
  };
  for (const change of changes) {
    const target = join(root, change.path);
    const staged = join(journal, 'after', change.path);
    if (change.after) {
      await mkdir(dirname(staged), { recursive: true });
      const { stdout } = await git(root, ['cat-file', 'blob', change.after.oid]);
      await writeFile(staged, stdout, {
        flag: 'wx',
        mode: change.after.mode === '100755' ? 0o755 : 0o644,
      });
    }
    await checkPath(root, change.path);
    if (change.before) {
      const backup = join(journal, 'before', change.path);
      await mkdir(dirname(backup), { recursive: true });
      await io.rename(target, backup);
      displaced.push(change);
      await verifyDisplaced(change);
    }
    if (change.after) {
      await mkdir(dirname(target), { recursive: true });
      await checkPath(root, change.path);
      try {
        await io.link(staged, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new JoinPathChanged();
        if (change.before)
          await io.link(join(journal, 'before', change.path), target).catch(() => {});
        throw error;
      }
    }
  }
  const matches = await verifyTree();
  for (const change of displaced) await verifyDisplaced(change);
  if (matches) await rm(journal, { recursive: true });
  return matches;
}
