import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { JoinWorktrees } from '@corral/contracts';
import { GitError, git, gitText } from './git.ts';

type Merge = Pick<JoinWorktrees, 'mergeStatus' | 'mergedTreeHash' | 'conflictFiles'>;
const manual: Merge = { mergeStatus: 'indeterminate', mergedTreeHash: null, conflictFiles: [] };
const identity = {
  GIT_AUTHOR_NAME: 'Corral',
  GIT_COMMITTER_NAME: 'Corral',
  GIT_AUTHOR_EMAIL: 'run@corral.invalid',
  GIT_COMMITTER_EMAIL: 'run@corral.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
};
export function branchCommit(
  root: string,
  tree: string,
  parents: string[],
  subject = 'Corral branch snapshot',
  env: Record<string, string> = {},
) {
  return gitText(root, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', subject], {
    ...identity,
    ...env,
  });
}

export async function mergeBranchTrees(root: string, commits: string[]): Promise<Merge> {
  const temp = await mkdtemp(join(tmpdir(), 'corral-merge-'));
  try {
    const format = await gitText(root, ['rev-parse', '--show-object-format']);
    await git(temp, ['init', '--bare', '--template=', '--object-format=' + format, '.'], {
      env: identity,
    });
    const objects = resolve(root, await gitText(root, ['rev-parse', '--git-path', 'objects']));
    const env = { ...identity, GIT_DIR: temp, GIT_OBJECT_DIRECTORY: objects };
    let head = commits[0];
    if (!head) return manual;
    await git(temp, ['merge-tree', '--write-tree', '--name-only', '-z', head, head], { env });
    for (const commit of commits) {
      const entries = (
        await git(temp, ['ls-tree', '-rz', commit], { env, maxBuffer: 8 * 1024 * 1024 })
      ).stdout
        .toString()
        .split('\0')
        .filter(Boolean);
      if (entries.some((entry) => !/^100(?:644|755) blob /.test(entry))) return manual;
    }
    for (const next of commits.slice(1)) {
      let tree: string;
      try {
        tree = (
          await git(temp, ['merge-tree', '--write-tree', '--name-only', '-z', head, next], {
            env,
            maxBuffer: 1024 * 1024,
          })
        ).stdout
          .toString()
          .split('\0')[0]!;
      } catch (error) {
        if (!(error instanceof GitError) || error.code !== 1 || !error.stdout) return manual;
        const fields = error.stdout.toString().split('\0');
        const end = fields.indexOf('', 1);
        if (
          end < 2 ||
          fields
            .slice(end + 1)
            .some((s) =>
              /CONFLICT \((?:file\/directory|directory|distinct types|rename\/rename)/i.test(s),
            )
        )
          return manual;
        return {
          mergeStatus: 'conflict',
          mergedTreeHash: null,
          conflictFiles: fields.slice(1, end),
        };
      }
      head = await branchCommit(temp, tree, [head, next], 'Corral branch merge', env);
    }
    return {
      mergeStatus: 'clean',
      mergedTreeHash: await gitText(temp, ['rev-parse', head + '^{tree}'], env),
      conflictFiles: [],
    };
  } catch {
    return manual;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
