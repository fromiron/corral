import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SharedConfigStatus } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { git } from '../files/git.ts';
import { WorkspaceError } from '../files/service.ts';
import { digest, inspectConfig } from './inspect.ts';
import { fileLimit, scopedPath } from './paths.ts';

export async function inspectReviewTree(
  directory: string,
  tree: string,
): Promise<SharedConfigStatus> {
  const env = { GIT_NO_REPLACE_OBJECTS: '1' };
  const options = { env, maxBuffer: fileLimit };
  const empty = inspectConfig(null);
  const root = await mkdtemp(join(tmpdir(), 'corral-review-config-'));
  try {
    const entry = (await git(directory, ['ls-tree', tree, '--', '.corral'], options)).stdout
      .toString()
      .trim();
    if (!entry) return empty;
    if (!/^040000 tree [a-f0-9]+\t\.corral$/.test(entry)) throw new Error();
    await mkdir(join(root, '.corral'));
    const listing = (
      await git(
        directory,
        [
          'ls-tree',
          '-r',
          '-z',
          tree,
          '--',
          '.corral/checks.json',
          '.corral/scenarios.json',
          '.corral/skills',
          '.corral/crews',
        ],
        options,
      )
    ).stdout
      .toString()
      .split('\0')
      .filter(Boolean);
    if (listing.length > 200) throw new Error();
    for (const line of listing) {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t(\.corral\/.+)$/.exec(line);
      if (!match?.[1] || !match[2]) throw new Error();
      const path = scopedPath(root, match[2]);
      const bytes = (await git(directory, ['cat-file', 'blob', match[1]], options)).stdout;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
    }
    const { files: _files, ...status } = inspectConfig(root);
    status.diskHash = status.versionHash = digest(tree + ':' + status.diskHash);
    return status;
  } catch {
    return {
      ...empty,
      state: 'unreadable',
      reason: 'The pinned shared configuration could not be inspected safely',
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function readReviewConfig(db: Db, sessionId: string, expectedHash?: string) {
  const row = db
    .prepare<
      [string],
      { generation: number; tree: string | null; config: string | null; approved: string | null }
    >(`
    SELECT w.copy_generation AS generation, w.pinned_head_tree AS tree, w.review_config_json AS config, a.digest AS approved
    FROM work_sessions s LEFT JOIN session_worktrees w ON w.session_id=s.id AND w.removed_at IS NULL
    LEFT JOIN pr_review_config_approvals a ON a.session_id=s.id AND a.tree=w.pinned_head_tree
    WHERE s.id=? AND s.review_pr_origin_json IS NOT NULL`)
    .get(sessionId);
  if (!row) return null;
  if (!row.tree || !row.config)
    throw new WorkspaceError('CAPABILITY_DENIED', 'The review copy is unavailable');
  const status: SharedConfigStatus = JSON.parse(row.config);
  if (expectedHash !== undefined) {
    if (status.state !== 'untrusted' || expectedHash !== status.diskHash)
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'Inspect the current pinned configuration before approval',
      );
    db.prepare(
      'INSERT OR REPLACE INTO pr_review_config_approvals(session_id,tree,digest) VALUES(?,?,?)',
    ).run(sessionId, row.tree, expectedHash);
  }
  if (status.diskHash && (expectedHash ?? row.approved) === status.diskHash) {
    status.state = 'trusted';
    status.trustedHash = status.diskHash;
    status.trustedItems = status.items;
    status.diffAgainstTrusted = { added: [], modified: [], removed: [] };
  }
  return {
    status,
    authorization: {
      sessionId,
      copyGeneration: row.generation,
      pinnedHeadTree: row.tree,
      configDigest: status.diskHash,
    },
  };
}

export function reviewConfig(
  db: Db,
  sessionId: string,
  expectedHash?: string,
): SharedConfigStatus | null {
  return readReviewConfig(db, sessionId, expectedHash)?.status ?? null;
}

export function requireReviewConfig(db: Db, sessionId: string) {
  const review = readReviewConfig(db, sessionId);
  if (
    review &&
    ((review.status.state !== 'trusted' && review.status.state !== 'absent') ||
      db
        .prepare(
          'SELECT 1 FROM pr_review_refresh_receipts WHERE session_id=? AND result_json IS NULL',
        )
        .get(sessionId))
  )
    throw new WorkspaceError(
      'CAPABILITY_DENIED',
      'Inspect and trust the pinned PR shared configuration first',
    );
  return review?.authorization ?? null;
}
