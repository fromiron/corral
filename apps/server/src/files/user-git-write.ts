import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  GIT_IDENTITY_KEYS,
  type GitAuthor,
  type GitHead,
  type GitWriteCommand,
  type GitWriteFailure,
  type Scheduler,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { spawnOwnedProcess } from '../processes/owned-process.ts';
import { parseGitHubRemote } from '../pull-requests/gh.ts';
import { GitError, git, gitText } from './git.ts';
import { killProcessGroup, processGroupGone } from './process-group.ts';
import { GitReceiptOutput } from './user-git-output.ts';

const BASE_CONFIG = [
  'core.fsmonitor=false',
  'core.pager=cat',
  'core.quotePath=false',
  'diff.external=',
  'gc.auto=0',
];
const TIMEOUT: Record<GitWriteCommand['kind'], number> = {
  stage: 2 * 60_000,
  unstage: 2 * 60_000,
  commit: 10 * 60_000,
  branch: 60_000,
  switch: 2 * 60_000,
  fetch: 5 * 60_000,
  pull: 5 * 60_000,
  push: 10 * 60_000,
};
const REMOTE_KINDS = new Set<GitWriteCommand['kind']>(['fetch', 'pull', 'push']);
const HOOKS_OFF = `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`;

export class GitWriteError extends ToolRefusal {
  readonly reason: GitWriteFailure | undefined;
  constructor(
    code: ConstructorParameters<typeof ToolRefusal>[0],
    message: string,
    reason?: GitWriteFailure,
  ) {
    super(code, message);
    this.reason = reason;
  }
}

export function signingRequired(identity: Record<string, string>) {
  return /^(true|yes|on|1)$/i.test(identity['commit.gpgsign'] ?? '');
}

export function gitLoginEnvironment(): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PAGER: 'cat',
    LANG: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_NO_LAZY_FETCH: '1',
  };
  for (const key of [
    'SSH_AUTH_SOCK',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'GH_CONFIG_DIR',
    'GIT_CONFIG_GLOBAL',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
  ])
    if (process.env[key]) env[key] = process.env[key];
  return env;
}

function environment(signing: boolean, remote = false): NodeJS.ProcessEnv {
  if (remote) return gitLoginEnvironment();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    LANG: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_NO_LAZY_FETCH: '1',
    GIT_LITERAL_PATHSPECS: '1',
  };
  if (signing)
    for (const key of ['GNUPGHOME', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO'])
      if (process.env[key]) env[key] = process.env[key];
  return env;
}

export interface GitWriteRun {
  cancel(): void;
  done: Promise<{
    code: number | null;
    stderr: string;
    message: string;
    cancelled: boolean;
    cleaned: boolean;
  }>;
}

function run(
  root: string,
  args: string[],
  options: {
    config: string[];
    env: NodeJS.ProcessEnv;
    input?: Buffer;
    timeout: number;
    onSpawn?: (pid: number) => void;
  },
  timers: Scheduler,
): GitWriteRun {
  const child: ChildProcess = spawnOwnedProcess(
    'git',
    [...[...BASE_CONFIG, ...options.config].flatMap((entry) => ['-c', entry]), ...args],
    { cwd: root, env: options.env, windowsHide: true },
  );
  let cancelled = false;
  let stderr = '';
  let truncated = false;
  const output = new GitReceiptOutput(root);
  child.stdout?.resume();
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    const remaining = 4000 - stderr.length;
    if (chunk.length > remaining) truncated = true;
    stderr += chunk.slice(0, remaining);
    output.write(chunk);
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(options.input);
  const cancel = () => {
    cancelled = true;
    killProcessGroup(child);
  };
  const timeout = setTimeout(cancel, options.timeout);
  const done = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', (code) => resolve(code));
  }).then(async (code) => {
    clearTimeout(timeout);
    killProcessGroup(child);
    const cleaned = child.pid ? await processGroupGone(child.pid, timers) : true;
    const message = output.finish();
    return {
      code,
      stderr: truncated ? `${stderr}\n${message}` : stderr.trim(),
      message,
      cancelled,
      cleaned,
    };
  });
  try {
    if (child.pid) options.onSpawn?.(child.pid);
  } catch {
    stderr = 'The Git process identity could not be recorded.';
    cancel();
  }
  return { cancel, done };
}

function failure(stderr: string, message: string, signing: boolean, hooks: boolean): GitWriteError {
  if (/index\.lock|Unable to create .*\.lock/i.test(stderr))
    return new GitWriteError('RESOURCE_CAPACITY', message, 'locked');
  if (signing && /sign|gpg|ssh-keygen/i.test(stderr))
    return new GitWriteError('CAPABILITY_DENIED', message, 'signing_unavailable');
  if (/already (?:checked out|used by worktree)/i.test(stderr))
    return new GitWriteError('CAPABILITY_DENIED', message, 'branch_in_use');
  if (/non-fast-forward|not possible to fast-forward|fetch first|diverg/i.test(stderr))
    return new GitWriteError('REVISION_CONFLICT', message, 'non_fast_forward');
  if (
    /does not appear to be a git repository|could not read from remote|authentication failed|permission denied|could not read username|repository not found|could not resolve host/i.test(
      stderr,
    )
  )
    return new GitWriteError('CAPABILITY_DENIED', message, 'remote_unavailable');
  if (hooks) return new GitWriteError('POLICY_ERROR', message, 'hook_failed');
  return new GitWriteError('POLICY_ERROR', message);
}

export function lockFailure(error: unknown): GitWriteError | null {
  return error instanceof GitError && /index\.lock/i.test(error.message)
    ? new GitWriteError(
        'RESOURCE_CAPACITY',
        error.receiptMessage ?? 'The Git index is locked.',
        'locked',
      )
    : null;
}

function pinnedTransport(url: string, origin = false) {
  const token = `corral-${randomUUID()}`;
  const remote = origin ? 'origin' : token;
  return {
    remote,
    config: [
      ...(origin
        ? ['remote.origin.url=', 'remote.origin.pushurl=', 'remote.origin.mirror=false']
        : []),
      `remote.${remote}.url=${token}`,
      `remote.${remote}.pushurl=${token}`,
    ],
    env: {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${url}.insteadOf`,
      GIT_CONFIG_VALUE_0: token,
    },
  };
}

export async function supportsPinnedOrigin(root: string, url: string) {
  const { config, env } = pinnedTransport(url, true);
  const { stdout } = await gitRemoteRead(
    root,
    [
      '-c',
      'remote.origin.pushurl=corral-reset-probe',
      ...config.flatMap((entry) => ['-c', entry]),
      'remote',
      'get-url',
      '--push',
      '--all',
      'origin',
    ],
    env,
  );
  return stdout.toString('utf8') === `${url}\n`;
}

export function readPinnedRemote(root: string, url: string, options: string[], ref: string) {
  const { remote, config, env } = pinnedTransport(url);
  return gitRemoteRead(
    root,
    [...config.flatMap((entry) => ['-c', entry]), 'ls-remote', ...options, '--', remote, ref],
    env,
  );
}

export interface GitWritePlan {
  env?: Record<string, string>;
  args: string[];
  config: string[];
  input: Buffer;
  signing: boolean;
  hooks: boolean;
}

export function planGitWrite(
  command: GitWriteCommand,
  identity: Record<string, string>,
  head: GitHead,
  destinationUrl?: string,
): GitWritePlan {
  const paths = Buffer.from(
    command.kind === 'stage' || command.kind === 'unstage' ? `${command.paths.join('\0')}\0` : '',
    'utf8',
  );
  const pathspec = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  const plain = (args: string[], hooks = false): GitWritePlan => ({
    args,
    config: hooks ? [] : [HOOKS_OFF],
    input: Buffer.alloc(0),
    signing: false,
    hooks,
  });
  if (command.kind === 'branch') return plain(['switch', '-c', command.name]);
  if (command.kind === 'switch') return plain(['switch', '--no-overwrite-ignore', command.branch]);
  if (command.kind === 'fetch') return plain(['fetch', command.remote]);
  if (command.kind === 'pull')
    return plain(['pull', '--ff-only', '--no-rebase', command.remote, command.branch]);
  if (command.kind === 'push' && command.lease) {
    if (!destinationUrl)
      throw new GitWriteError(
        'CAPABILITY_DENIED',
        'The validated push destination is unavailable.',
      );
    const transport = pinnedTransport(destinationUrl, true);
    const ref = `refs/heads/${command.branch}`;
    const plan = plain(
      [
        'push',
        `--force-with-lease=${ref}:${command.lease.expectedRemoteOid}`,
        '--',
        transport.remote,
        `${command.lease.submittedHead}:${ref}`,
      ],
      command.runHooks,
    );
    plan.env = transport.env;
    plan.config.push(
      ...transport.config,
      `remote.origin.fetch=${ref}`,
      `remote.origin.fetch=^${ref}`,
      'push.followTags=false',
      'push.recurseSubmodules=no',
    );
    return plan;
  }
  if (command.kind === 'push')
    return plain(
      [
        'push',
        ...(head.upstream ? [] : ['--set-upstream']),
        '--',
        command.remote,
        `refs/heads/${command.branch}:refs/heads/${command.branch}`,
      ],
      command.runHooks,
    );
  if (command.kind === 'stage')
    return {
      args: ['add', '-A', ...pathspec],
      config: [],
      input: paths,
      signing: false,
      hooks: false,
    };
  if (command.kind === 'unstage')
    return {
      args: head.oid
        ? ['reset', '-q', head.oid, ...pathspec]
        : ['rm', '--cached', '-q', '-r', ...pathspec],
      config: [],
      input: paths,
      signing: false,
      hooks: false,
    };
  return planGitCommit(command, identity, 'whitespace');
}

export function planGitCommit(
  command: { message: string; runHooks: boolean; author?: GitAuthor },
  identity: Record<string, string>,
  cleanup: 'strip' | 'whitespace' = 'strip',
): GitWritePlan {
  const name = command.author?.name ?? identity['user.name'];
  const email = command.author?.email ?? identity['user.email'];
  if (!name || !email)
    throw new GitWriteError('GIT_AUTHOR_REQUIRED', 'GIT_AUTHOR_REQUIRED', 'author_missing');
  const signing = signingRequired(identity);
  const config = [
    `user.name=${name}`,
    `user.email=${email}`,
    `author.name=${name}`,
    `author.email=${email}`,
    `committer.name=${name}`,
    `committer.email=${email}`,
    ...GIT_IDENTITY_KEYS.filter(
      (key) => key !== 'user.name' && key !== 'user.email' && identity[key] !== undefined,
    ).map((key) => `${key}=${identity[key]}`),
  ];
  if (!command.runHooks) config.push(HOOKS_OFF);
  return {
    args: [
      'commit',
      '-q',
      '--cleanup=' + cleanup,
      '-F',
      '-',
      ...(command.runHooks ? [] : ['--no-verify']),
    ],
    config,
    input: Buffer.from(command.message, 'utf8'),
    signing,
    hooks: command.runHooks,
  };
}

export function startGitWrite(
  root: string,
  command: GitWriteCommand,
  plan: GitWritePlan,
  timers: Scheduler,
  processOptions?: GitPlanProcessOptions,
): GitWriteRun {
  return run(
    root,
    plan.args,
    {
      config: plan.config,
      env: {
        ...environment(plan.signing, REMOTE_KINDS.has(command.kind)),
        ...plan.env,
        ...(processOptions ? { CORRAL_PROCESS_OWNER: processOptions.owner } : {}),
      },
      onSpawn: processOptions?.onSpawn,
      input: plan.input,
      timeout: TIMEOUT[command.kind],
    },
    timers,
  );
}

export interface GitPlanProcessOptions {
  owner: string;
  onSpawn(pid: number): void;
}
export function startGitPlan(
  root: string,
  plan: GitWritePlan,
  timers: Scheduler,
  processOptions?: GitPlanProcessOptions,
): GitWriteRun {
  return run(
    root,
    plan.args,
    {
      config: plan.config,
      env: {
        ...environment(plan.signing),
        ...plan.env,
        GIT_EDITOR: 'true',
        GIT_SEQUENCE_EDITOR: 'false',
        GIT_MERGE_AUTOEDIT: 'no',
        ...(processOptions ? { CORRAL_PROCESS_OWNER: processOptions.owner } : {}),
      },
      input: plan.input,
      timeout: 10 * 60_000,
      onSpawn: processOptions?.onSpawn,
    },
    timers,
  );
}

export function gitWriteFailure(
  result: Awaited<GitWriteRun['done']>,
  plan: GitWritePlan,
): GitWriteError | null {
  if (result.cancelled)
    return new GitWriteError('TARGET_TERMINAL', 'The Git change was cancelled.');
  if (result.code === 0) return null;
  return failure(result.stderr, result.message, plan.signing, plan.hooks);
}

export async function gitDir(root: string) {
  const dir = await gitText(root, ['rev-parse', '--git-dir']);
  return isAbsolute(dir) ? dir : join(root, dir);
}

export async function indexLocked(root: string) {
  return existsSync(join(await gitDir(root), 'index.lock'));
}

export async function githubPushRepository(root: string, remote: string) {
  const urls = await Promise.all(
    [[], ['--push', '--all']].map(async (flags) =>
      (await gitRemoteRead(root, ['remote', 'get-url', ...flags, remote])).stdout
        .toString('utf8')
        .trim(),
    ),
  );
  const repositories = urls.map((url) => {
    const parsed = parseGitHubRemote(url);
    return parsed ? `${parsed.owner}/${parsed.name}`.toLowerCase() : null;
  });
  return repositories[0] && repositories[0] === repositories[1] ? repositories[0] : null;
}

export async function remoteBranch(root: string, remote: string, branch: string, pinned = false) {
  const ref = `refs/heads/${branch}`;
  const { stdout } = pinned
    ? await readPinnedRemote(root, remote, ['--heads'], ref)
    : await gitRemoteRead(root, ['ls-remote', '--heads', remote, ref]);
  for (const line of stdout.toString('utf8').split('\n')) {
    const [oid, name] = line.split('\t');
    if (name === ref && oid) return oid;
  }
  return null;
}

export function gitRemoteRead(root: string, args: string[], env?: Record<string, string>) {
  return git(root, args, {
    env: { GIT_CONFIG_NOSYSTEM: '0', ...environment(false, true), ...env } as Record<
      string,
      string
    >,
  });
}

const reflogAction = (requestHash: string) => `corral-${requestHash}`;

export function setCommitReflogAction(plan: GitWritePlan, requestHash: string) {
  plan.config.push('core.logAllRefUpdates=true');
  plan.env = { ...plan.env, GIT_REFLOG_ACTION: reflogAction(requestHash) };
}

export async function readAttributedCommit(
  root: string,
  requestHash: string,
  author: GitAuthor | undefined,
  parent: string | null,
  mergeParent?: string,
) {
  if (!author) return null;
  const options = { env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1' } };
  try {
    const head = await gitText(
      root,
      [
        '--no-replace-objects',
        '-c',
        'log.showSignature=false',
        'reflog',
        'show',
        '-1',
        '--no-patch',
        '--no-notes',
        '--format=%H',
        '--basic-regexp',
        `--grep-reflog=^${reflogAction(requestHash)}: `,
        'HEAD',
      ],
      options.env,
    );
    if (!head) return null;
    const { stdout } = await git(
      root,
      ['--no-replace-objects', 'cat-file', 'commit', head],
      options,
    );
    const header = stdout.subarray(0, stdout.indexOf('\n\n')).toString('utf8').split('\n');
    const parents = header
      .filter((line) => line.startsWith('parent '))
      .map((line) => line.slice(7));
    const ident = `${author.name} <${author.email}> `;
    if (
      (parents[0] ?? null) !== parent ||
      (mergeParent !== undefined && (parents.length !== 2 || parents[1] !== mergeParent)) ||
      !header.some((line) => line.startsWith(`author ${ident}`)) ||
      !header.some((line) => line.startsWith(`committer ${ident}`))
    )
      return null;
    return {
      head,
      tree: header.find((line) => line.startsWith('tree '))?.slice(5),
      signed: header.some((line) => /^gpgsig(?:-sha256)? /.test(line)),
    };
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}
