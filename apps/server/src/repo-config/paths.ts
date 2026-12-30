import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { join } from 'node:path';
import { ResourcePath } from '@corral/contracts';

export class PathError extends Error {}
export const fileLimit = 512 * 1024;
export function scopedPath(root: string, path: string) {
  if (
    !ResourcePath.safeParse(path).success ||
    path.split('/').some((part) => part.toLowerCase() === '.git') ||
    path.endsWith('/')
  )
    throw new PathError('Invalid relative path');
  if (lstatSync(root).isSymbolicLink()) throw new PathError('Folder is a symbolic link');
  let current = realpathSync(root);
  for (const part of path.split('/')) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new PathError('Symbolic link is not allowed');
  }
  return current;
}
export function readBytes(path: string, limit = fileLimit, expected?: Stats) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (
      expected &&
      (info.dev !== expected.dev ||
        info.ino !== expected.ino ||
        info.ctimeMs !== expected.ctimeMs ||
        info.nlink !== expected.nlink)
    )
      throw new PathError('File changed during inspection');
    if (!info.isFile() || info.size > limit) throw new PathError('Expected a bounded regular file');
    const bytes = Buffer.alloc(info.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used !== info.size) throw new PathError('File changed during inspection');
    return bytes.subarray(0, used);
  } finally {
    closeSync(fd);
  }
}
export function decodeText(bytes: Buffer) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PathError('Expected UTF-8 text');
  }
  if (text.includes('\0')) throw new PathError('Expected text');
  return text;
}
