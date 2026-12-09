import type { GitCommitPage, GitCommitPageQuery, GitComparisonQuery } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { git, gitText } from './git.ts';
import { resolveGitBranch } from './user-git-refs.ts';

const env = {
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_LITERAL_PATHSPECS: '1',
};
const unavailable = () => new ToolRefusal('TARGET_NOT_FOUND', 'commit_unavailable');

async function tip(root: string, sha: string) {
  const commit = await gitText(
    root,
    ['rev-parse', '--verify', '--quiet', sha + '^{commit}'],
    env,
  ).catch(() => null);
  if (!commit || (sha !== 'HEAD' && commit !== sha)) throw unavailable();
  return commit;
}

export async function gitCommits(root: string, q: GitCommitPageQuery): Promise<GitCommitPage> {
  const head = q.head ? await tip(root, q.head) : await tip(root, 'HEAD').catch(() => null);
  if (!head) return { head: null, commits: [], nextOffset: null, truncated: false };
  const limit = Math.min(q.limit, 100 - q.offset);
  const data = await git(
    root,
    [
      'log',
      '-z',
      '--no-notes',
      '--no-show-signature',
      '--format=%H%x00%cI%x00%<(256,trunc)%s',
      `--skip=${q.offset}`,
      `--max-count=${limit + 1}`,
      head,
      '--',
    ],
    { env, maxBuffer: 128 * 1024 },
  );
  const fields = data.stdout.toString('utf8').split('\0');
  const commits: GitCommitPage['commits'] = [];
  for (let i = 0; i + 3 < fields.length; i += 3)
    commits.push({
      sha: fields[i]!,
      committedAt: fields[i + 1]!,
      subject: fields[i + 2]!.trimEnd(),
    });
  const hasMore = commits.length > limit,
    end = q.offset + limit;
  return {
    head,
    commits: commits.slice(0, limit),
    nextOffset: hasMore && end < 100 ? end : null,
    truncated: hasMore && end === 100,
  };
}

export async function comparisonTrees(
  root: string,
  q: GitComparisonQuery,
  worktree: () => Promise<string>,
) {
  let from: string, to: string;
  if (q.commit) {
    const sha = await tip(root, q.commit);
    const object = await git(root, ['cat-file', 'commit', sha], {
      env,
      maxBuffer: 128 * 1024,
      allowTruncatedStdout: true,
    });
    const [treeLine, parentLine] = object.stdout.toString('utf8').split('\n', 2);
    to = treeLine!.slice('tree '.length);
    from = parentLine?.startsWith('parent ')
      ? await gitText(root, ['rev-parse', '--verify', parentLine.slice(7) + '^{tree}'], env).catch(
          () => {
            throw unavailable();
          },
        )
      : (
          await git(root, ['hash-object', '-t', 'tree', '--stdin'], { env, input: Buffer.alloc(0) })
        ).stdout
          .toString('utf8')
          .trim();
  } else {
    const base = await resolveGitBranch(root, q.baseRef!);
    const head = await tip(root, 'HEAD');
    const common = await gitText(root, ['merge-base', head, base], env).catch(() => {
      throw new ToolRefusal('REVISION_CONFLICT', 'no_common_base');
    });
    from = await gitText(root, ['rev-parse', '--verify', common + '^{tree}'], env);
    to = await worktree();
  }
  if (q.from !== undefined && (q.from !== from || q.to !== to))
    throw new ToolRefusal('REVISION_CONFLICT', 'comparison_changed');
  return { from, to };
}

export async function comparisonPatch(
  root: string,
  from: string,
  to: string,
  path: string,
  ignoreWhitespace: boolean,
) {
  const result = await git(
    root,
    [
      'diff',
      '--no-color',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      ...(ignoreWhitespace ? ['--ignore-all-space'] : []),
      from,
      to,
      '--',
      path,
    ],
    { env, maxBuffer: 256 * 1024, allowTruncatedStdout: true },
  );
  const bytes = result.truncated
    ? result.stdout.subarray(0, result.stdout.lastIndexOf(10) + 1)
    : result.stdout;
  return { patch: bytes.toString('utf8'), truncated: result.truncated === true };
}
