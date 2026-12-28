import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import {
  type CheckpointRestorePlan,
  canonicalJson,
  type RestorePointUnavailable,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { isSecretName } from './comparison-search.ts';
import { GitError, git, gitText } from './git.ts';
import type { RestorePath } from './restore-paths.ts';

type Entry = NonNullable<RestorePath['before']>;
type ReadFile = (
  root: string,
  path: string,
  limit: number,
) => Promise<{ bytes: Buffer | null; size: number }>;
type Capture =
  { tree: string; unavailable?: never } | { tree?: never; unavailable: RestorePointUnavailable };
export type DirectCommandChanges = RestorePath[] | null;

const env = { GIT_CONFIG_GLOBAL: '/dev/null' };
const fileLimit = 8 * 1024 * 1024;
const scopeLimit = 64 * 1024 * 1024;
const skipped = new Set([
  '.git',
  '.corral',
  '.corral-state',
  'node_modules',
  '.ssh',
  '.aws',
  '.gnupg',
]);
const same = (a: Entry | null, b: Entry | null) => a?.oid === b?.oid && a?.mode === b?.mode;

export function observedFilePath(path: string) {
  return (
    !isAbsolute(path) &&
    !path.includes('\\') &&
    !path
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '..' ||
          part === '.' ||
          skipped.has(part.toLowerCase()) ||
          part.startsWith('.corral-restore-') ||
          isSecretName(part),
      )
  );
}

export class DirectCheckpointStore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  private async withIndex<T>(work: (env: Record<string, string>) => Promise<T>) {
    const index = join(this.directory, 'index-' + randomUUID());
    try {
      return await work({ ...env, GIT_INDEX_FILE: index });
    } finally {
      await rm(index, { force: true });
    }
  }

  async capture(
    root: string,
    isGit: boolean,
    read: ReadFile,
    verification?: { excludedRoots: readonly string[] },
  ): Promise<Capture> {
    try {
      await gitText(root, ['--version']);
    } catch {
      return { unavailable: 'git_unavailable' };
    }
    if (!existsSync(join(this.directory, 'HEAD'))) {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await git(
        this.directory,
        ['init', '--bare', '--quiet', '--template=', '--object-format=sha1'],
        { env },
      );
    }
    if (verification) {
      await mkdir(join(this.directory, 'info'), { recursive: true, mode: 0o700 });
      await writeFile(
        join(this.directory, 'info', 'attributes'),
        '* -text -eol -ident -filter -working-tree-encoding\n',
        { flag: 'wx', mode: 0o600 },
      );
    }
    const scopeEnv: Record<string, string> = isGit
      ? {}
      : { GIT_DIR: this.directory, GIT_WORK_TREE: root };
    const inspect = async () => {
      const paths = (
        await git(
          root,
          [
            'ls-files',
            '-z',
            '--cached',
            '--others',
            '--exclude-standard',
            '--exclude=node_modules/',
            '--exclude=.corral/',
            '--exclude=.corral-state/',
            '--',
            '.',
          ],
          { env: scopeEnv },
        )
      ).stdout;
      if (verification && !isUtf8(paths))
        throw new ToolRefusal('CAPABILITY_DENIED', 'Snapshot file paths must use UTF-8.');
      const files = [
        ...new Set(
          paths
            .toString('utf8')
            .split('\0')
            .filter((path) => {
              if (!observedFilePath(path)) return false;
              if (!verification) return true;
              const file = join(root, path);
              return !verification.excludedRoots.some(
                (dir) => file === dir || file.startsWith(dir + sep),
              );
            }),
        ),
      ];
      if (files.length > 10000) return null;
      let total = 0;
      const regular = [];
      for (let i = 0; i < files.length; i += 12) {
        const group = await Promise.all(
          files.slice(i, i + 12).map(async (path) => {
            const file = join(root, path);
            const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
              throw error;
            });
            if (!info?.isFile() || (await realpath(file)) !== file) return null;
            return {
              path,
              size: info.size,
              mode: info.mode,
              ...(verification
                ? { dev: info.dev, ino: info.ino, mtime: info.mtimeMs, ctime: info.ctimeMs }
                : {}),
            };
          }),
        );
        for (const file of group) {
          if (!file) continue;
          total += file.size;
          if (file.size > fileLimit || total > scopeLimit) return null;
          regular.push(file);
        }
      }
      return regular;
    };
    const regular = await inspect();
    if (!regular) return { unavailable: 'capture_limit' };
    const entries: string[] = [];
    for (let i = 0; i < regular.length; i += 12) {
      const group = await Promise.allSettled(
        regular.slice(i, i + 12).map(async ({ path, size, mode }) => {
          const body = await read(root, path, size).catch((error) => {
            if (
              verification &&
              (error instanceof ToolRefusal || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error?.code))
            )
              throw new ToolRefusal(
                'REVISION_CONFLICT',
                'Files changed while Corral was capturing the snapshot. Try again.',
              );
            throw error;
          });
          if (!body.bytes || body.size !== size)
            throw new ToolRefusal('REVISION_CONFLICT', 'file changed during capture');
          const oid = createHash('sha1')
            .update('blob ' + size + '\0')
            .update(body.bytes)
            .digest('hex');
          if (!existsSync(join(this.directory, 'objects', oid.slice(0, 2), oid.slice(2)))) {
            await git(this.directory, ['hash-object', '-w', '--stdin', '--no-filters'], {
              env,
              input: body.bytes,
            });
          }
          return (mode & 0o100 ? '100755' : '100644') + ' ' + oid + '\t' + path + '\0';
        }),
      );
      for (const item of group) {
        if (item.status === 'rejected') throw item.reason;
        entries.push(item.value);
      }
    }
    if (verification && JSON.stringify(await inspect()) !== JSON.stringify(regular))
      throw new ToolRefusal(
        'REVISION_CONFLICT',
        'Files changed while Corral was capturing the snapshot. Try again.',
      );
    return {
      tree: await this.withIndex(async (index) => {
        await git(this.directory, ['update-index', '-z', '--index-info'], {
          env: index,
          input: Buffer.from(entries.join('')),
        });
        return gitText(this.directory, ['write-tree'], index);
      }),
    };
  }

  async changes(before: string, after: string): Promise<RestorePath[]> {
    if (before === after) return [];
    const { stdout } = await git(
      this.directory,
      ['diff-tree', '--no-renames', '--raw', '--no-abbrev', '-r', '-z', before, after],
      { env },
    );
    const fields = stdout.toString().split('\0');
    const changes: RestorePath[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [oldMode, newMode, oldOid, newOid] = fields[i]!.slice(1).split(' ');
      changes.push({
        path: fields[i + 1]!,
        before: oldMode === '000000' ? null : { mode: oldMode!, oid: oldOid! },
        after: newMode === '000000' ? null : { mode: newMode!, oid: newOid! },
      });
    }
    return changes;
  }

  private async treeEntries(tree: string) {
    const entries = new Map<string, Entry>();
    const { stdout } = await git(this.directory, ['ls-tree', '-r', '-z', tree], { env });
    for (const line of stdout.toString().split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      const [mode, , oid] = line.slice(0, tab).split(' ');
      entries.set(line.slice(tab + 1), { mode: mode!, oid: oid! });
    }
    return entries;
  }

  async plan(
    root: string,
    isGit: boolean,
    baseline: string,
    current: string,
    commands: DirectCommandChanges[],
    plain: (root: string, path: string) => Promise<string>,
  ) {
    const initial = await this.treeEntries(baseline);
    const live = await this.treeEntries(current);
    const latest = new Map<string, Entry | null>();
    const ambiguous = new Set<string>();
    const unfinished = commands.includes(null);
    for (const command of commands) {
      for (const change of command ?? []) {
        const previous = latest.has(change.path)
          ? latest.get(change.path)!
          : (initial.get(change.path) ?? null);
        if (!same(previous, change.before)) ambiguous.add(change.path);
        latest.set(change.path, change.after);
      }
    }
    if (unfinished) {
      for (const path of new Set([...initial.keys(), ...live.keys()])) {
        if (!same(initial.get(path) ?? null, live.get(path) ?? null) && !latest.has(path))
          latest.set(path, live.get(path) ?? null);
      }
    }
    const changes: RestorePath[] = [];
    const excludedPaths: NonNullable<CheckpointRestorePlan['excludedPaths']> = [];
    const excludedCounts = { ambiguous: 0, unfinished: 0 };
    for (const [path, post] of [...latest].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const before = live.get(path) ?? null;
      const after = initial.get(path) ?? null;
      let reason = unfinished
        ? ('unfinished' as const)
        : ambiguous.has(path) || !same(post, before)
          ? ('ambiguous' as const)
          : null;
      if (!reason && !same(before, after) && !before) {
        const kind = await plain(root, path).catch(() => 'blocked');
        if (kind !== 'missing' || (await this.ignored(root, isGit, path))) reason = 'ambiguous';
      }
      if (reason) {
        excludedPaths.push({ path, reason });
        excludedCounts[reason]++;
      } else if (!same(before, after)) changes.push({ path, before, after });
    }
    const targetTree = changes.length
      ? await this.withIndex(async (index) => {
          await git(this.directory, ['read-tree', current], { env: index });
          const updates = changes.map(
            ({ path, after }) =>
              (after ? after.mode + ' ' + after.oid : '0 ' + '0'.repeat(40)) + '\t' + path + '\0',
          );
          await git(this.directory, ['update-index', '-z', '--index-info'], {
            env: index,
            input: Buffer.from(updates.join('')),
          });
          return gitText(this.directory, ['write-tree'], index);
        })
      : current;
    return {
      expectedTree: createHash('sha256')
        .update(canonicalJson({ current, targetTree, excludedPaths }))
        .digest('hex'),
      currentTree: current,
      targetTree,
      excludedPaths,
      excludedCounts,
      files: changes.map(({ path, before, after }) => ({
        path,
        status: !before ? 'A' : !after ? 'D' : 'M',
      })),
    };
  }

  private async ignored(root: string, isGit: boolean, path: string) {
    try {
      await git(root, ['check-ignore', '-q', '--', path], {
        env: isGit ? {} : { GIT_DIR: this.directory, GIT_WORK_TREE: root },
      });
      return true;
    } catch (error) {
      if (error instanceof GitError && error.code === 1) return false;
      throw error;
    }
  }
}
