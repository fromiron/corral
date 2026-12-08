import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { GitHead, RewrittenPush } from '@corral/contracts';
import { GitError, git, gitText } from './git.ts';
import {
  GitWriteError,
  gitDir,
  gitRemoteRead,
  readPinnedRemote,
  supportsPinnedOrigin,
} from './user-git-write.ts';

export interface RebaseStart {
  branch: string;
  beforeHead: string;
  ontoCommit: string;
  canonicalPushDestination: string | null;
  incorporatedRemoteOid: string | null;
}

export interface LastCorralRebase extends RebaseStart {
  operationId: string;
  copyGeneration: number;
  afterHead: string;
  completedAt: string;
}

async function ancestor(root: string, oid: string, head: string) {
  try {
    await git(root, ['--no-replace-objects', 'merge-base', '--is-ancestor', oid, head], {
      env: { GIT_NO_LAZY_FETCH: '1' },
    });
    return true;
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return false;
    throw error;
  }
}

async function trackingOid(root: string, branch: string) {
  return gitText(root, ['show-ref', '--verify', '--hash', `refs/remotes/origin/${branch}`]).catch(
    () => null,
  );
}

async function remoteText(root: string, args: string[]) {
  return (await gitRemoteRead(root, args)).stdout.toString('utf8').replace(/\n$/, '');
}

export async function pushDestination(root: string) {
  const url = await remoteText(root, ['remote', 'get-url', '--push', '--all', 'origin']);
  const supported =
    isAbsolute(url) ||
    /^(?:https?|ssh|file):\/\//.test(url) ||
    /^(?:[\w.-]+@)?[\w.-]+:(?!:|\/\/).+/.test(url);
  if (!supported || url.includes('\n') || url.includes('\r') || url.includes('\0')) return null;
  if ((await remoteText(root, ['ls-remote', '--get-url', '--', url])) !== url) return null;
  const localPath = url.startsWith('file://') ? fileURLToPath(url) : isAbsolute(url) ? url : null;
  const canonical = localPath ? await realpath(localPath) : url;
  return {
    url: url.startsWith('file://') ? pathToFileURL(canonical).href : canonical,
    hash: createHash('sha256').update(canonical).digest('hex'),
  };
}

export async function rebaseStart(
  root: string,
  beforeHead: string,
  ontoCommit: string,
): Promise<RebaseStart> {
  const branch = (await gitText(root, ['symbolic-ref', 'HEAD'])).slice('refs/heads/'.length);
  const remote = await trackingOid(root, branch);
  const destination = await pushDestination(root).catch(() => null);
  return {
    branch,
    beforeHead,
    ontoCommit,
    canonicalPushDestination: destination?.hash ?? null,
    incorporatedRemoteOid:
      remote && (await ancestor(root, remote, beforeHead).catch(() => false)) ? remote : null,
  };
}

async function remoteConfig(root: string, ...args: string[]) {
  try {
    return await remoteText(root, ['config', ...args]);
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return '';
    throw error;
  }
}

export async function rewrittenPush(
  root: string,
  record: LastCorralRebase,
  head: GitHead,
): Promise<{ view: RewrittenPush; destinationUrl?: string } | null> {
  const { branch, oid } = head;
  if (!branch || !oid || head.shallow || record.branch !== branch) return null;
  const upstreamRemote = await remoteConfig(root, '--get', `branch.${branch}.remote`);
  if (upstreamRemote && upstreamRemote !== 'origin') return null;
  const expectedRemoteOid = await trackingOid(root, branch);
  if (!expectedRemoteOid) return null;
  const remoteCommitCount = Number(
    await gitText(
      root,
      ['--no-replace-objects', 'rev-list', '--count', `${oid}..${expectedRemoteOid}`],
      { GIT_NO_LAZY_FETCH: '1' },
    ),
  );
  if (!remoteCommitCount) return null;
  const view = { expectedRemoteOid, submittedHead: oid, remoteCommitCount };
  const denied = (reason: string) => ({ view: { ...view, eligible: false, reason } });
  if (!(await ancestor(root, expectedRemoteOid, record.beforeHead)))
    return denied('remote_ahead_unincorporated');
  if (
    !record.incorporatedRemoteOid ||
    !(await ancestor(root, record.afterHead, oid)) ||
    (await ancestor(root, record.beforeHead, oid))
  )
    return denied('history_changed');
  const destination = await pushDestination(root);
  if (!destination || destination.hash !== record.canonicalPushDestination)
    return denied('destination_changed');
  if (
    !(await supportsPinnedOrigin(root, destination.url)) ||
    (await remoteConfig(root, '--bool', '--get-all', 'remote.origin.mirror'))
      .split('\n')
      .includes('true') ||
    (await remoteConfig(root, '--bool', '--get-all', 'push.followTags'))
      .split('\n')
      .includes('true') ||
    (await remoteConfig(root, '--get-all', 'remote.origin.push')).includes('refs/tags/')
  )
    return denied('unsupported_push_config');
  const info = (
    await readPinnedRemote(root, destination.url, ['--symref'], 'HEAD')
  ).stdout.toString('utf8');
  const defaultRef = /^ref: (refs\/heads\/.+)\tHEAD$/m.exec(info)?.[1];
  if (!defaultRef || defaultRef === `refs/heads/${branch}`) return denied('default_branch');
  const dir = await gitDir(root);
  const markers = [
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
  ];
  for (const name of markers) {
    const entry = await lstat(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (entry) return denied('active_sequence');
  }
  if (
    (await gitText(root, ['symbolic-ref', 'HEAD'])) !== `refs/heads/${branch}` ||
    (await gitText(root, ['rev-parse', '--verify', 'HEAD'])) !== oid
  )
    return denied('worktree_changed');
  return { view: { ...view, eligible: true }, destinationUrl: destination.url };
}

export function leaseDenied(reason?: string) {
  return reason === 'remote_ahead_unincorporated'
    ? new GitWriteError(
        'CAPABILITY_DENIED',
        '원격에 이 워크트리에 없는 커밋이 있습니다. 먼저 가져오세요.',
        reason,
      )
    : new GitWriteError('CAPABILITY_DENIED', '이 워크트리에서 다시 쓴 이력을 올릴 수 없습니다.');
}
