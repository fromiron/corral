import { existsSync } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { WorktreeSourceReason } from '@corral/contracts';
import { isSecretName, ToolRefusal } from '@corral/core';
import { registeredEditorWorktree } from './desktop-editor-target.ts';
import { git, gitText } from './git.ts';

export class WorktreeSourceError extends ToolRefusal {
  readonly reason: WorktreeSourceReason;
  constructor(reason: WorktreeSourceReason) {
    super(
      reason === 'source_changed' || reason === 'source_head'
        ? 'REVISION_CONFLICT'
        : reason === 'snapshot_limit'
          ? 'LIMIT_REACHED'
          : 'CAPABILITY_DENIED',
      'Cannot copy uncommitted changes (' + reason + ')',
    );
    this.reason = reason;
  }
}
type Env = Record<string, string>;
type Snapshot = { head: string; index: string; tree: string };
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 10000;
const operations = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
  'BISECT_START',
  'index.lock',
];
const nul = (paths: Iterable<string>) =>
  Buffer.from([...paths].map((path) => path + '\0').join(''));
const decode = (source: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(source);
const records = (source: Buffer) => decode(source).split('\0').filter(Boolean);
const same = (a: Snapshot, b: Snapshot) =>
  a.index === b.index && a.tree === b.tree && a.head === b.head;
const excluded = (path: string, blocked: string[]) =>
  isSecretName(path) ||
  path
    .split('/')
    .some((part) => /^(?:\.env.*|\.corral(?:-state)?|node_modules|\.venv)$/i.test(part)) ||
  blocked.some((dir) => path === dir || path.startsWith(dir + '/'));

async function inspectIndex(root: string, env: Env) {
  const dir = await gitText(root, ['rev-parse', '--absolute-git-dir'], env);
  if (operations.some((path) => existsSync(join(dir, path))))
    throw new WorktreeSourceError('git_operation');
  const options = { env };
  const listed = (await git(root, ['ls-files', '-v', '-z'], options)).stdout;
  if (records(listed).some((row) => /^(?:S|[a-z]) /.test(row)))
    throw new WorktreeSourceError('hidden_index');
  const sparse = await gitText(
    root,
    ['config', '--bool', '--get', 'core.sparseCheckout'],
    env,
  ).catch(() => null);
  if (sparse === 'true') throw new WorktreeSourceError('hidden_index');
  const debug = (await git(root, ['ls-files', '--debug', '-z'], options)).stdout.toString('utf8');
  for (const entry of debug.matchAll(/\0[^\0]*?flags: ([\da-f]+)\n/gi)) {
    if (Number.parseInt(entry[1]!, 16) & 0x20000000) throw new WorktreeSourceError('intent_to_add');
  }
  const entries = (await git(root, ['ls-files', '--stage', '-z'], options)).stdout;
  const paths = new Map<string, string>();
  for (const item of records(entries)) {
    const match = /^\d+ ([a-f0-9]+) 0\t([\s\S]+)$/.exec(item);
    if (!match) throw new WorktreeSourceError('git_operation');
    paths.set(match[2]!, match[1]!);
  }
  return { entries, paths };
}

async function checkFilters(root: string, env: Env, paths: Set<string>) {
  if (!paths.size) return;
  const input = nul(paths);
  for (const side of [[], ['--cached']]) {
    const fields = records(
      (await git(root, ['check-attr', ...side, '-z', '--stdin', 'filter'], { env, input })).stdout,
    );
    if (
      fields.length !== paths.size * 3 ||
      fields.some((value, i) => i % 3 === 2 && value !== 'unspecified' && value !== 'unset')
    )
      throw new WorktreeSourceError('git_filter');
  }
}

async function snapshot(
  root: string,
  head: string,
  env: Env,
  blocked: string[],
): Promise<Snapshot> {
  if ((await gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}'], env)) !== head)
    throw new WorktreeSourceError('source_head');
  const { entries, paths } = await inspectIndex(root, env);
  const changes = records(
    (
      await git(
        root,
        ['status', '--porcelain=v2', '--no-renames', '-z', '-uall', '--ignore-submodules=none'],
        { env },
      )
    ).stdout,
  );
  const changed = new Set<string>(),
    add = new Set<string>(),
    remove = new Set<string>();
  let size = 0;
  for (const row of changes) {
    if (row.startsWith('u ')) throw new WorktreeSourceError('git_operation');
    const isNew = row.startsWith('? ');
    const fields = /^1 (..) (....) (\d+) (\d+) (\d+) [a-f0-9]+ [a-f0-9]+ ([\s\S]+)$/.exec(row);
    if (!isNew && !fields) throw new WorktreeSourceError('unsupported_path');
    const path = isNew ? row.slice(2) : fields![6]!;
    if (excluded(path, blocked)) {
      if (isNew) continue;
      throw new WorktreeSourceError('unsupported_path');
    }
    if (path.endsWith('/')) throw new WorktreeSourceError('nested_repository');
    if (fields?.[2]?.startsWith('S') || fields?.slice(3, 6).includes('160000'))
      throw new WorktreeSourceError('dirty_submodule');
    if (fields?.[1] === '.A') throw new WorktreeSourceError('intent_to_add');
    if (
      fields?.slice(3, 6).includes('120000') ||
      isAbsolute(path) ||
      path.includes('\\') ||
      path
        .split('/')
        .some((part) => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')
    )
      throw new WorktreeSourceError('unsupported_path');
    changed.add(path);
    if (changed.size > MAX_FILES) throw new WorktreeSourceError('snapshot_limit');
    if (!isNew && fields![5] === '000000') {
      if (paths.has(path)) remove.add(path);
      continue;
    }
    const info = await lstat(join(root, path));
    if (!info.isFile()) throw new WorktreeSourceError('unsupported_path');
    size += info.size;
    if (size > MAX_BYTES) throw new WorktreeSourceError('snapshot_limit');
    add.add(path);
  }
  const objects = [...changed].flatMap((path) => (paths.has(path) ? [paths.get(path)!] : []));
  if (objects.length) {
    const sizes = decode(
      (
        await git(root, ['cat-file', '--batch-check=%(objectsize)'], {
          env,
          input: Buffer.from(objects.join('\n') + '\n'),
        })
      ).stdout,
    )
      .trim()
      .split('\n')
      .map(Number);
    if (sizes.some((n) => !Number.isSafeInteger(n)) || sizes.reduce((a, b) => a + b, 0) > MAX_BYTES)
      throw new WorktreeSourceError('snapshot_limit');
  }
  await checkFilters(root, env, new Set([...paths.keys(), ...add]));
  const temp = await mkdtemp(join(tmpdir(), 'corral-capture-'));
  const local = { ...env, GIT_INDEX_FILE: join(temp, 'index') };
  try {
    await git(root, ['update-index', '-z', '--index-info'], { env: local, input: entries });
    const index = await gitText(root, ['write-tree'], local);
    if (remove.size)
      await git(root, ['update-index', '--force-remove', '-z', '--stdin'], {
        env: local,
        input: nul(remove),
      });
    if (add.size)
      await git(root, ['update-index', '--add', '--replace', '-z', '--stdin'], {
        env: local,
        input: nul(add),
      });
    const tree = await gitText(root, ['write-tree'], local);
    return { head, index, tree };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function copySource(
  {
    original,
    path,
    head,
    branch,
    sessionId,
    generation,
  }: {
    original: string;
    path: string;
    head: string;
    branch: string;
    sessionId: string;
    generation: number;
  },
  environment: Env,
  forbidden: string[],
  current: () => void,
) {
  const env = {
    ...environment,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  const blocked = forbidden
    .map((dir) => relative(original, dir))
    .filter((p) => p && p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p))
    .map((p) => p.split(sep).join('/'));
  current();
  if (existsSync(path)) throw new WorktreeSourceError('source_changed');
  const source = await snapshot(original, head, env, blocked);
  current();
  await git(original, ['worktree', 'add', '--detach', '--no-checkout', path, head], { env });
  try {
    const copyEnv = { ...env, GIT_CEILING_DIRECTORIES: join(path, '..') };
    await git(path, ['read-tree', source.tree], { env: copyEnv });
    await git(path, ['checkout-index', '--all'], { env: copyEnv });
    await git(path, ['read-tree', source.index], { env: copyEnv });
    const restored = await snapshot(path, head, copyEnv, []);
    if (!same(source, restored) || !same(source, await snapshot(original, head, env, blocked)))
      throw new WorktreeSourceError('source_changed');
    current();
    const prefix = 'refs/corral/' + sessionId;
    const refs = [
      'create refs/heads/' + branch + ' ' + head,
      'update ' + prefix + '/base ' + source.tree,
      'update ' + prefix + '/generations/' + generation + '/common ' + source.tree,
    ];
    await git(path, ['update-ref', '--stdin'], {
      env: copyEnv,
      input: Buffer.from(refs.join('\n') + '\n'),
    });
    await git(path, ['symbolic-ref', 'HEAD', 'refs/heads/' + branch], { env: copyEnv });
    current();
    return source;
  } catch (error) {
    if (await registeredEditorWorktree(path, original))
      await git(original, ['worktree', 'remove', '--force', path], { env });
    throw error;
  }
}
