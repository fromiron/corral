import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SharedConfigStatus } from '@corral/contracts';
import { git } from '../files/git.ts';
import { digest, inspectConfig } from './inspect.ts';
import { fileLimit, scopedPath } from './paths.ts';

export async function inspectReviewTree(
  directory: string,
  tree: string,
  include: 'all' | 'checks' = 'all',
): Promise<SharedConfigStatus> {
  const env = { GIT_NO_REPLACE_OBJECTS: '1' };
  const options = { env, maxBuffer: fileLimit };
  const empty = inspectConfig(null);
  const root = await mkdtemp(join(tmpdir(), 'corral-review-config-'));
  try {
    const entry = (await git(directory, ['ls-tree', tree, '--', '.corral'], options)).stdout
      .toString()
      .trim();
    if (!entry) return empty;
    if (!/^040000 tree [a-f0-9]+\t\.corral$/.test(entry)) throw new Error();
    await mkdir(join(root, '.corral'));
    const listing = (
      await git(
        directory,
        [
          'ls-tree',
          '-r',
          '-z',
          tree,
          '--',
          '.corral/checks.json',
          ...(include === 'all' ? ['.corral/scenarios.json', '.corral/skills'] : []),
        ],
        options,
      )
    ).stdout
      .toString()
      .split('\0')
      .filter(Boolean);
    if (listing.length > 200) throw new Error();
    for (const line of listing) {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t(\.corral\/.+)$/.exec(line);
      if (!match?.[1] || !match[2]) throw new Error();
      const path = scopedPath(root, match[2]);
      const bytes = (await git(directory, ['cat-file', 'blob', match[1]], options)).stdout;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
    }
    const { files: _files, ...status } = inspectConfig(root);
    status.diskHash = status.versionHash = digest(tree + ':' + JSON.stringify(_files));
    return status;
  } catch {
    return {
      ...empty,
      state: 'unreadable',
      reason: 'The pinned shared configuration could not be inspected safely',
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export function reviewTreeBytes(root: string, tree: string, path: string): Buffer | null {
  if (
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree) ||
    path.split('/').some((p) => !p || ['.', '..', '.git', '.corral'].includes(p))
  )
    throw new Error('Invalid repository entry');
  const run = (args: string[]) =>
    execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root, ...args], {
      maxBuffer: fileLimit + 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 6000,
    });
  const item = run(['ls-tree', '-z', tree, '--', path]).toString();
  if (!item) return null;
  const entry = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(item);
  if (!entry?.[1]) throw new Error('Invalid repository entry');
  const bytes = run(['cat-file', 'blob', entry[1]]);
  if (bytes.length > fileLimit) throw new Error('Repository entry exceeds the review limit');
  return bytes;
}
