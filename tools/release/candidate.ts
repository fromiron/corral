import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
export const ROOT = join(import.meta.dirname, '..', '..');

export function candidateFiles(root = ROOT): string[] {
  return [
    ...new Set(
      execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: root,
        encoding: 'utf8',
      })
        .split('\0')
        .filter(Boolean),
    ),
  ].sort();
}

/** Includes staged, unstaged and new source; evidence for another working tree is rejected. */
export function candidateHash(root = ROOT): string {
  return hashEntries(root, candidateFiles(root));
}

function statEntry(fullPath: string) {
  try {
    return lstatSync(fullPath, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') return 'eloop' as const;
    throw error;
  }
}

function hashEntries(root: string, paths: string[]): string {
  const hash = createHash('sha256');
  for (const path of paths) {
    const fullPath = join(root, path);
    const entry = statEntry(fullPath);
    hash.update(path).update('\0');
    if (entry === 'eloop') hash.update('<eloop>');
    else if (!entry) hash.update('<deleted>');
    else if (entry.isSymbolicLink()) hash.update(readlinkSync(fullPath));
    else if (entry.isDirectory()) {
      const git = statEntry(join(fullPath, '.git'));
      hash.update('<directory>');
      if (git && git !== 'eloop') hash.update(hashEntries(fullPath, candidateFiles(fullPath)));
    } else hash.update(readFileSync(fullPath));
    hash.update('\0');
  }
  return hash.digest('hex');
}
