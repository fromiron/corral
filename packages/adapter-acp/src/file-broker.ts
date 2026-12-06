import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readlink } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
export function pinDirectory(path: string) {
  return open(path, directoryFlags);
}
export function relativeTarget(root: string, path: unknown) {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.split('/').includes('..'))
    return null;
  const target = isAbsolute(path) ? relative(root, path) : path;
  if (target.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git'))
    return null;
  return target;
}

export async function plainTarget(root: FileHandle, rootPath: string, path: string) {
  let target = `/proc/self/fd/${root.fd}`;
  if ((await readlink(target)) !== rootPath) return false;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const info = await lstat(target).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) return true;
    if (index === parts.length - 1) return info.isFile();
    if (!info.isDirectory()) return false;
  }
  return false;
}
