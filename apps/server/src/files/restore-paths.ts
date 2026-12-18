import { createHash } from 'node:crypto';
import {
  type FileHandle,
  type link,
  lstat,
  mkdir,
  open,
  type rename,
  rm,
  type unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { git, gitText } from './git.ts';

type BlobEntry = { mode: string; oid: string };
export type RestorePath = { path: string; before: BlobEntry | null; after: BlobEntry | null };

type Displaced = RestorePath & { before: BlobEntry };

async function matchesOpenBlob(file: FileHandle, blob: BlobEntry) {
  const info = await file.stat({ bigint: true });
  if (process.platform !== 'win32' && Boolean(info.mode & 0o100n) !== (blob.mode === '100755'))
    return false;
  const hash = createHash(blob.oid.length === 64 ? 'sha256' : 'sha1');
  hash.update(`blob ${info.size}\0`);
  for await (const chunk of file.createReadStream({ start: 0, autoClose: false }))
    hash.update(chunk);
  return hash.digest('hex') === blob.oid;
}

export class RestorePathChanged extends Error {}

export async function applyRestorePaths(
  root: string,
  journal: string,
  changes: RestorePath[],
  io: { rename: typeof rename; link: typeof link; unlink: typeof unlink },
  checkPath: (root: string, path: string) => Promise<unknown>,
  verifyTree: () => Promise<boolean>,
  objects = root,
) {
  await mkdir(journal, { mode: 0o700 });
  await writeFile(join(journal, 'paths.json'), JSON.stringify(changes), { flag: 'wx' });
  const displaced: Displaced[] = [];
  const installed = new Map<string, { dev: bigint; ino: bigint }>();
  const matchesBlob = async (path: string, blob: BlobEntry) => {
    const info = await lstat(path);
    return (
      info.isFile() &&
      (process.platform === 'win32' || Boolean(info.mode & 0o100) === (blob.mode === '100755')) &&
      (await gitText(objects, ['hash-object', '--no-filters', '--', path])) === blob.oid
    );
  };
  const restoreDisplaced = async (change: RestorePath) => {
    const target = join(root, change.path);
    const backup = join(journal, 'before', change.path);
    await checkPath(root, change.path);
    try {
      await io.link(backup, target);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !change.after) return;
    }
    const staged = installed.get(change.path);
    if (!staged) return;
    const current = await lstat(target, { bigint: true });
    if (current.dev !== staged.dev || current.ino !== staged.ino) return;
    const saved = join(journal, 'installed', change.path);
    await mkdir(dirname(saved), { recursive: true });
    await io.rename(target, saved);
    const moved = await lstat(saved, { bigint: true });
    const ours =
      moved.dev === staged.dev &&
      moved.ino === staged.ino &&
      (await matchesBlob(saved, change.after));
    await io.link(ours ? backup : saved, target);
  };
  const verifyDisplaced = async (change: Displaced) => {
    if (await matchesBlob(join(journal, 'before', change.path), change.before)) return;
    await restoreDisplaced(change);
    throw new RestorePathChanged();
  };
  for (const change of changes) {
    const target = join(root, change.path);
    const staged = join(journal, 'after', change.path);
    if (change.after) {
      await mkdir(dirname(staged), { recursive: true });
      const { stdout } = await git(objects, ['cat-file', 'blob', change.after.oid]);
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
      const original = { ...change, before: change.before };
      displaced.push(original);
      await verifyDisplaced(original);
    }
    if (change.after) {
      await mkdir(dirname(target), { recursive: true });
      await checkPath(root, change.path);
      try {
        await io.link(staged, target);
        if (change.before) installed.set(change.path, await lstat(staged, { bigint: true }));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new RestorePathChanged();
        if (change.before)
          await io.link(join(journal, 'before', change.path), target).catch(() => {});
        throw error;
      }
    }
  }
  const matches = await verifyTree();
  for (const change of displaced) await verifyDisplaced(change);
  if (!matches) return false;
  await using handles = new AsyncDisposableStack();
  const opened: { change: Displaced; file: FileHandle }[] = [];
  const retired: { change: Displaced; file: FileHandle }[] = [];
  const saved: RestorePath[] = [];
  try {
    for (const change of displaced) {
      const backup = join(journal, 'before', change.path);
      const file = handles.use(await open(backup, 'r'));
      await verifyDisplaced(change);
      opened.push({ change, file });
    }
    for (const { change, file } of opened) {
      await io.unlink(join(journal, 'before', change.path));
      retired.push({ change, file });
    }
    await rm(journal, { recursive: true });
  } finally {
    for (const { change, file } of retired) {
      if (await matchesOpenBlob(file, change.before)) continue;
      const backup = join(journal, 'before', change.path);
      await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
      await writeFile(backup, file.createReadStream({ start: 0, autoClose: false }), {
        flag: 'wx',
        mode: (await file.stat()).mode & 0o777,
      });
      saved.push(change);
    }
    if (saved.length) {
      await writeFile(join(journal, 'paths.json'), JSON.stringify(changes));
      for (const change of saved) await restoreDisplaced(change);
    }
  }
  return saved.length === 0;
}
