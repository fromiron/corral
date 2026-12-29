import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson, type FileImage } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { checkGitEnvironment, git } from './git.ts';
import { safeRelative } from './service.ts';

export const digest = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
export const contentHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const sameImage = (a: FileImage | null, b: FileImage | null) =>
  Boolean(a && b && a.kind !== 'unsupported' && canonicalJson(a) === canonicalJson(b));
const absent: FileImage = { kind: 'absent', hash: null, mode: null };
const unsupported: FileImage = { kind: 'unsupported', hash: null, mode: null };
export async function observeOriginal(
  root: string,
  path: string,
): Promise<{ image: FileImage; bytes: Buffer | null; entry?: string; permissions?: number }> {
  try {
    if (safeRelative(path) !== path) return { image: unsupported, bytes: null };
    const parts = path.split('/');
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const info = await lstat(current);
      if (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory()))
        return { image: unsupported, bytes: null };
      if (index === parts.length - 1) {
        if (!info.isFile()) return { image: unsupported, bytes: null };
        await using fd = await open(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        const before = await fd.stat();
        if (!before.isFile() || before.dev !== info.dev || before.ino !== info.ino)
          return { image: unsupported, bytes: null };
        const bytes = await fd.readFile();
        const after = await fd.stat();
        if (before.ctimeMs !== after.ctimeMs || before.size !== bytes.length)
          return { image: unsupported, bytes: null };
        return {
          image: {
            kind: 'file',
            hash: contentHash(bytes),
            mode: after.mode & 0o100 ? '100755' : '100644',
          },
          bytes,
          permissions: after.mode & 0o777,
          entry: `${after.dev}:${after.ino}`,
        };
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { image: absent, bytes: null };
  }
  return { image: unsupported, bytes: null };
}
export const modeDetail = (mode?: number) =>
  mode === undefined ? null : 'mode:' + mode.toString(8);
export const originalMode = (detail: string | null) =>
  detail && /^mode:[0-7]{1,3}$/.test(detail) ? Number.parseInt(detail.slice(5), 8) : undefined;

type Entry = { mode: string; oid: string };
export const treeEnv = {
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
export async function treeFiles(root: string, tree: string) {
  const raw = (await git(root, ['ls-tree', '-rz', tree], { env: treeEnv })).stdout;
  const rows = new TextDecoder('utf8', { fatal: true }).decode(raw).split('\0').filter(Boolean);
  return new Map(
    rows.map((row) => {
      const tab = row.indexOf('\t');
      const [mode, , oid] = row.slice(0, tab).split(' ');
      return [row.slice(tab + 1), { mode: mode!, oid: oid! }];
    }),
  );
}
export type Checkout = { path: string; env: Record<string, string> };
export const checkoutEnv = async (root: string) => ({
  ...treeEnv,
  ...(await checkGitEnvironment(root)),
});
export const checkoutAt = (root: string, tree: string, path: string, env: Record<string, string>) =>
  git(root, ['cat-file', '--filters', tree + ':' + path], { env }).then((r) => r.stdout);
export async function treeImage(
  root: string,
  entry: Entry | undefined,
  cache: Map<string, string>,
  checkout?: Checkout,
): Promise<FileImage> {
  if (!entry) return absent;
  if (entry.mode !== '100644' && entry.mode !== '100755') return unsupported;
  const key = checkout ? entry.oid + '\0' + checkout.path : entry.oid;
  let hash = cache.get(key);
  if (!hash) {
    const bytes = await git(
      root,
      checkout
        ? ['cat-file', '--filters', '--path=' + checkout.path, entry.oid]
        : ['cat-file', 'blob', entry.oid],
      { env: checkout?.env ?? treeEnv },
    ).then(
      (r) => r.stdout,
      () => null,
    );
    if (!bytes) return unsupported;
    hash = contentHash(bytes);
    cache.set(key, hash);
  }
  return { kind: 'file', hash, mode: entry.mode };
}

export function recordIntegrationBaseline(
  db: Db,
  id: string,
  sessionId: string,
  generation: number,
  originalId: string,
  path: string,
  image: FileImage,
  operation: 'apply' | 'revert',
) {
  db.prepare(`INSERT INTO run_integration_baselines
    (integration_id,session_id,generation,original_id,path,image_json,through_observation)
    VALUES(?,?,?,?,?,?,CASE WHEN ?='apply' THEN (SELECT COALESCE(MAX(rowid),0) FROM run_snapshots WHERE session_id=?) ELSE 0 END)`).run(
    id,
    sessionId,
    generation,
    originalId,
    path,
    canonicalJson(image),
    operation,
    sessionId,
  );
}
