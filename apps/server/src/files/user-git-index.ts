import { copyFile, lstat, mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitWriteCommand } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { git } from './git.ts';
import { assertGitRevision } from './user-git.ts';
import { GitWriteError, gitDir } from './user-git-write.ts';

const changed = () => new ToolRefusal('REVISION_CONFLICT', 'Review the selected Git changes again');

export async function prepareGitIndex(
  root: string,
  command: Extract<GitWriteCommand, { kind: 'stage' | 'unstage' }>,
) {
  const directory = await gitDir(root);
  const index = join(directory, 'index');
  const temporary = await mkdtemp(join(directory, 'corral-stage-'));
  const path = join(temporary, 'index');
  const selected = new Set(command.paths);
  const unselected = async (file: string) => {
    const result = await git(root, ['ls-files', '--stage', '-z'], {
      env: { GIT_INDEX_FILE: file },
    });
    return result.stdout
      .toString()
      .split('\0')
      .filter((row) => !selected.has(row.slice(row.indexOf('\t') + 1)))
      .join('\0');
  };
  const cleanup = () => rm(temporary, { recursive: true, force: true });
  try {
    await copyFile(index, path).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      await git(root, ['read-tree', '--empty'], { env: { GIT_INDEX_FILE: path } });
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
  return {
    path,
    cleanup,
    async publish(checkWorkingFiles: () => Promise<void>, guard: () => void) {
      const lockPath = index + '.lock';
      const lock = await open(lockPath, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST')
          throw new GitWriteError(
            'RESOURCE_CAPACITY',
            'Another Git process holds the index lock',
            'locked',
          );
        throw error;
      });
      const owner = await lock.stat();
      const owned = async () => {
        const now = await lstat(lockPath).catch(() => null);
        return now?.dev === owner.dev && now.ino === owner.ino;
      };
      try {
        const [before, after] = await Promise.all([unselected(index), unselected(path)]);
        if (before !== after) throw changed();
        await lock.writeFile(await readFile(path));
        await lock.sync();
        await lock.close();
        await assertGitRevision(root, command.expect);
        await checkWorkingFiles();
        if (!(await owned())) throw changed();
        guard();
        await rename(lockPath, index);
      } finally {
        await lock.close();
        if (await owned()) await rm(lockPath, { force: true });
      }
    },
  };
}
