import { GitBranchRef, type GitRefPage, type GitRefPageQuery } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { git, gitText } from './git.ts';

const refFormat = '--format=%(refname)%09%(objectname)%09%(objecttype)%09%(symref)';
const localEnv = {
  GIT_NO_LAZY_FETCH: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
};

function branchOf(line: string) {
  const [ref, commit, type, symbolic] = line.split('\t');
  return ref && commit && type === 'commit' && !symbolic && GitBranchRef.safeParse(ref).success
    ? { ref, commit }
    : null;
}

export async function readGitRefs(
  root: string,
  { offset, limit }: GitRefPageQuery,
): Promise<GitRefPage> {
  const result = await git(
    root,
    [
      'for-each-ref',
      `--count=${offset + limit + 1}`,
      '--sort=refname',
      refFormat,
      'refs/heads',
      'refs/remotes',
    ],
    { env: localEnv, maxBuffer: 16 * 1024 * 1024 },
  );
  const lines = result.stdout.toString('utf8').split('\n').filter(Boolean);
  const end = Math.min(offset + limit, 10001);
  return {
    refs: lines.slice(offset, end).flatMap((line) => branchOf(line) ?? []),
    nextOffset: lines.length > end && end <= 10000 ? end : null,
    truncated: lines.length > end && end > 10000,
  };
}

export async function resolveGitBranch(root: string, ref: string): Promise<string> {
  if (!GitBranchRef.safeParse(ref).success)
    throw new ToolRefusal('SCHEMA_INVALID', 'invalid_branch_ref');
  const result = await git(root, ['for-each-ref', '--count=1', refFormat, ref], {
    env: localEnv,
    maxBuffer: 8192,
  });
  const match = branchOf(result.stdout.toString('utf8').trimEnd());
  if (match?.ref !== ref) throw new ToolRefusal('TARGET_NOT_FOUND', 'branch_unavailable');
  return match.commit;
}

export async function gitUpstream(root: string) {
  const head = await gitText(root, ['symbolic-ref', '--quiet', 'HEAD'], localEnv).catch(() => null);
  if (!head) return null;
  const spec = await gitText(
    root,
    [
      'for-each-ref',
      '--count=1',
      '--format=%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)',
      head,
    ],
    localEnv,
  );
  const [ref, remote, source] = spec.split('\t');
  if (!ref?.startsWith('refs/remotes/') || !remote || !source) return null;
  const commit = await resolveGitBranch(root, ref).catch(() => null);
  return commit ? { ref, commit, remote, source } : null;
}

export async function fetchedRebaseTarget(root: string, remote: string, branch: string) {
  const configured = await gitUpstream(root);
  const ref =
    configured?.remote === remote && configured.source === `refs/heads/${branch}`
      ? configured.ref
      : `refs/remotes/${remote}/${branch}`;
  const [commit, fetched] = await Promise.all([
    resolveGitBranch(root, ref),
    gitText(root, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], localEnv),
  ]);
  return commit === fetched ? { ref, commit } : undefined;
}
