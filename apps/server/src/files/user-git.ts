import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  GitCommitMessageProposalRequest,
  GitDiff,
  GitDiffRequest,
  GitFileSide,
  GitHead,
  GitPushRemote,
  GitStatus,
  GitStatusEntry,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { checkGitEnvironment, GitError, git, gitText } from './git.ts';

type WithoutTarget<T> = T extends unknown ? Omit<T, 'target'> : never;
type Environment = Record<string, string>;
const MAX_TEXT = 1024 * 1024;
const MAX_ENTRIES = 2000;
const statusArgs = [
  'status',
  '--porcelain=v2',
  '-z',
  '--branch',
  '--untracked-files=all',
  '--renames',
  '--ignore-submodules=dirty',
];

interface Entry {
  value: GitStatusEntry;
  modes: string[];
  headOid: string | null;
  indexOid: string | null;
}

const oid = (value: string) => (/^0+$/.test(value) ? null : value);
const conflict = () =>
  new ToolRefusal('REVISION_CONFLICT', 'Git HEAD or index changed; refresh the Git view');

function fields(record: string, count: number) {
  const values: string[] = [];
  let start = 0;
  for (let index = 0; index < count; index += 1) {
    const end = record.indexOf(' ', start);
    if (end < 0) throw new ToolRefusal('SCHEMA_INVALID', 'Git returned an invalid status record');
    values.push(record.slice(start, end));
    start = end + 1;
  }
  values.push(record.slice(start));
  return values;
}

function parseStatus(bytes: Buffer) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ToolRefusal('CAPABILITY_DENIED', 'Git paths must use UTF-8 to be displayed');
  }
  const records = text.split('\0');
  const head: GitHead = {
    oid: null,
    branch: null,
    detached: false,
    unborn: false,
    shallow: false,
    upstream: null,
  };
  let ahead: number | null = null,
    behind: number | null = null;
  const entries: Entry[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith('# branch.oid ')) {
      const value = record.slice('# branch.oid '.length);
      head.unborn = value === '(initial)';
      head.oid = head.unborn ? null : value;
    } else if (record.startsWith('# branch.head ')) {
      const value = record.slice('# branch.head '.length);
      head.detached = value === '(detached)';
      head.branch = head.detached ? null : value;
    } else if (record.startsWith('# branch.upstream ')) {
      head.upstream = {
        name: record.slice('# branch.upstream '.length),
        ahead: null,
        behind: null,
      };
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (record.startsWith('# ')) {
    } else if (record.startsWith('? ')) {
      entries.push({
        value: {
          kind: 'untracked',
          path: record.slice(2),
          indexStatus: '.',
          worktreeStatus: '?',
          submodule: false,
        },
        modes: [],
        headOid: null,
        indexOid: null,
      });
    } else if (record.startsWith('1 ') || record.startsWith('2 ') || record.startsWith('u ')) {
      const kind = record[0] === '1' ? 'ordinary' : record[0] === '2' ? 'renamed' : 'unmerged';
      const count = kind === 'ordinary' ? 8 : kind === 'renamed' ? 9 : 10;
      const parts = fields(record, count);
      const originalPath = kind === 'renamed' ? records[++index] : undefined;
      if (kind === 'renamed' && !originalPath)
        throw new ToolRefusal('SCHEMA_INVALID', 'Git returned an incomplete rename');
      const xy = parts[1] ?? '';
      const modes = parts.slice(3, kind === 'unmerged' ? 7 : 6);
      entries.push({
        value: {
          kind,
          path: parts[count] ?? '',
          ...(originalPath ? { originalPath } : {}),
          indexStatus: xy[0] ?? '.',
          worktreeStatus: xy[1] ?? '.',
          submodule: parts[2]?.startsWith('S') ?? false,
        },
        modes,
        headOid: kind === 'unmerged' ? null : oid(parts[6] ?? ''),
        indexOid: kind === 'unmerged' ? null : oid(parts[7] ?? ''),
      });
    } else {
      throw new ToolRefusal('SCHEMA_INVALID', 'Git returned an unsupported status record');
    }
  }
  if (head.upstream) {
    head.upstream.ahead = ahead;
    head.upstream.behind = behind;
  }
  return { head, entries };
}

async function environment(root: string): Promise<Environment> {
  return { ...(await checkGitEnvironment(root)), GIT_NO_LAZY_FETCH: '1' };
}

async function indexHash(root: string, env: Environment) {
  const { stdout } = await git(root, ['ls-files', '--stage', '-z'], { env });
  return createHash('sha256').update(stdout).digest('hex');
}

async function headOid(root: string, env: Environment) {
  try {
    return await gitText(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], env);
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return null;
    throw error;
  }
}

export async function assertGitRevision(
  root: string,
  expect: GitCommitMessageProposalRequest['expect'],
) {
  const env = await environment(root);
  const [head, index] = await Promise.all([headOid(root, env), indexHash(root, env)]);
  if (head !== expect.head || index !== expect.indexHash) throw conflict();
}

async function status(root: string, env: Environment) {
  return parseStatus((await git(root, statusArgs, { env })).stdout);
}

const filtersDisabled = (env: Environment) => Number(env.GIT_CONFIG_COUNT) > 0;

async function localGitText(root: string, args: string[], env: Environment, input?: Buffer) {
  try {
    return (await git(root, args, { env, input })).stdout.toString('utf8').trimEnd();
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}

async function readPushRemotes(root: string, env: Environment, remotes: string[], head: GitHead) {
  const result: GitPushRemote[] = [];
  if (!remotes.length) return result;
  const countFrom = head.branch && !head.upstream && !head.shallow ? head.oid : null;
  const patterns = countFrom
    ? ['refs/remotes/']
    : remotes.map((remote) => `refs/remotes/${remote}/HEAD`);
  const listing = await localGitText(
    root,
    ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)', ...patterns],
    env,
  );
  const refs =
    listing?.split('\n').map((row) => {
      const [name = '', oid, target] = row.split('\t');
      return { name, oid, target };
    }) ?? [];
  for (const remote of remotes) {
    const prefix = `refs/remotes/${remote}/`;
    const remoteHead = `${prefix}HEAD`;
    const tracking = refs.filter(({ name }) => name.startsWith(prefix));
    const symref = tracking.find(({ name }) => name === remoteHead)?.target;
    const defaultBranch = symref?.startsWith(prefix) ? symref.slice(prefix.length) : null;
    const destination = tracking.find(({ name }) => name === `${prefix}${head.branch}`);
    const excludes = (destination ? [destination] : tracking).flatMap(({ name, oid }) =>
      name !== remoteHead && oid ? [`^${oid}`] : [],
    );
    const count =
      countFrom && excludes.length
        ? await localGitText(
            root,
            ['--no-replace-objects', 'rev-list', '--count', '--stdin'],
            env,
            Buffer.from(`${[countFrom, ...excludes].join('\n')}\n`),
          )
        : null;
    result.push({ remote, defaultBranch, firstPushCommitCount: count ? Number(count) : null });
  }
  return result;
}

export async function readUserGitSummary(root: string, signal: AbortSignal) {
  const env = await environment(root);
  const { stdout } = await git(root, [...statusArgs, '--no-ahead-behind'], { env, signal });
  const { head, entries } = parseStatus(stdout);
  return { head, changed: entries.length };
}

export async function readUserGitStatus(
  root: string,
  options: { pushRemotes?: boolean } = {},
): Promise<Omit<GitStatus, 'target'>> {
  const env = await environment(root);
  const hash = await indexHash(root, env);
  const [observed, shallow] = await Promise.all([
    status(root, env),
    gitText(root, ['rev-parse', '--is-shallow-repository'], env),
  ]);
  const [branches, remoteList] = await Promise.all([
    gitText(
      root,
      ['for-each-ref', '--count=200', '--format=%(refname:strip=2)', 'refs/heads'],
      env,
    ),
    localGitText(root, ['remote'], env),
  ]);
  const lines = (text: string) => text.split('\n').filter(Boolean);
  const head = { ...observed.head, shallow: shallow === 'true' };
  const remotes = remoteList === null ? null : lines(remoteList);
  const pushRemotes =
    options.pushRemotes && remotes ? await readPushRemotes(root, env, remotes, head) : undefined;
  const [lastHead, lastIndex] = await Promise.all([headOid(root, env), indexHash(root, env)]);
  if (lastHead !== observed.head.oid || lastIndex !== hash) throw conflict();
  return {
    head,
    indexHash: hash,
    entries: observed.entries.slice(0, MAX_ENTRIES).map((entry) => entry.value),
    truncated: observed.entries.length > MAX_ENTRIES,
    filtersDisabled: filtersDisabled(env),
    branches: lines(branches),
    ...(remotes && { remotes }),
    ...(pushRemotes && { pushRemotes }),
  };
}

export async function readGitBlob(
  root: string,
  object: string | null,
  env: Environment,
  runGit = git,
): Promise<GitFileSide> {
  if (!object) return { kind: 'absent' };
  const { stdout: size } = await runGit(root, ['cat-file', '-s', object], { env });
  const bytes = Number(size.toString().trim());
  if (bytes > MAX_TEXT) return { kind: 'too_large', bytes };
  const { stdout } = await runGit(root, ['cat-file', 'blob', object], {
    env,
    maxBuffer: MAX_TEXT + 1,
  });
  if (stdout.includes(0)) return { kind: 'binary', bytes: stdout.length };
  try {
    return {
      kind: 'text',
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout),
    };
  } catch {
    return { kind: 'binary', bytes: stdout.length };
  }
}

export async function readUserGitDiff(
  root: string,
  request: Omit<GitDiffRequest, 'target'>,
  readWorktreeFile: (path: string) => Promise<GitFileSide>,
): Promise<WithoutTarget<GitDiff>> {
  const env = await environment(root);
  const firstIndex = await indexHash(root, env);
  const observed = await status(root, env);
  if (request.indexHash !== firstIndex || request.head !== observed.head.oid) throw conflict();
  const entry = observed.entries.find(
    ({ value }) =>
      value.path === request.path &&
      (request.side === 'untracked'
        ? value.kind === 'untracked'
        : value.kind !== 'untracked' &&
          (request.side === 'staged' ? value.indexStatus : value.worktreeStatus) !== '.'),
  );
  if (!entry) {
    throw new ToolRefusal('REVISION_CONFLICT', 'The selected Git change is no longer available');
  }
  const common = {
    ...request,
    ...(entry.value.originalPath ? { originalPath: entry.value.originalPath } : {}),
    filtersDisabled: filtersDisabled(env),
  };
  let reason: 'unmerged' | 'symlink' | 'gitlink' | undefined;
  if (entry.value.kind === 'unmerged') reason = 'unmerged';
  else if (entry.modes.includes('160000')) reason = 'gitlink';
  else if (entry.modes.includes('120000')) reason = 'symlink';
  else if (request.side === 'untracked' && (await lstat(join(root, request.path))).isSymbolicLink())
    reason = 'symlink';
  let result: WithoutTarget<GitDiff>;
  if (reason) result = { ...common, kind: 'unsupported', reason };
  else {
    const before = await readGitBlob(
      root,
      request.side === 'staged' ? entry.headOid : entry.indexOid,
      env,
    );
    const after =
      request.side === 'staged'
        ? await readGitBlob(root, entry.indexOid, env)
        : await readWorktreeFile(request.path);
    result = { ...common, kind: 'diff', before, after };
  }
  const [lastHead, lastIndex] = await Promise.all([headOid(root, env), indexHash(root, env)]);
  if (lastHead !== request.head || lastIndex !== request.indexHash) throw conflict();
  return result;
}
