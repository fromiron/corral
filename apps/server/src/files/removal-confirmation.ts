import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  canonicalJson,
  type GitStatus,
  type GitStatusEntry,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { canonicalEditorWorktree, registeredEditorWorktree } from './desktop-editor-target.ts';
import { gitText } from './git.ts';
import { fileHash } from './launch-fingerprint.ts';
import { readUserGitStatus } from './user-git.ts';
import type { WorkbenchOperations } from './workbench-operations.ts';
import type { WorkspaceAccessStore } from './workspace-access.ts';

export interface CopyRemovalPlan {
  lossConfirmation?: string | null;
  sessionId: string;
  bindingId: string;
  copyGeneration: number;
  missing: boolean;
  branch: string | null;
  git: { staged: number; unstaged: number; untracked: number; unmerged: number } | null;
  owners: {
    kind: 'run' | 'user';
    id: string;
    state: 'active' | 'uncertain';
    writer: boolean;
    operation?: string;
  }[];
  draftComments: number;
  uncertainWrites: number;
  openRuns: string[];
}

export async function inspectCopyRemoval(
  row: { session_id: string; binding_id: string; copy_generation: number; worktree_path: string },
  checkDetachedHead: boolean,
  db: Db,
  accessStore: WorkspaceAccessStore,
  operations: WorkbenchOperations,
  worktreeRoot: string,
) {
  const sessionId = row.session_id;
  const missing = !existsSync(row.worktree_path);
  let branch: string | null = null;
  let git: CopyRemovalPlan['git'] = null;
  let status: Awaited<ReturnType<typeof readUserGitStatus>> | undefined;
  let detachedHeadUnretained: boolean | undefined;
  if (!missing)
    try {
      const binding = db
        .prepare<[string], { root_path: string }>(
          'SELECT root_path FROM workspace_bindings WHERE id=?',
        )
        .get(row.binding_id);
      const canonical = canonicalEditorWorktree(worktreeRoot, row.worktree_path);
      if (!binding || !canonical || !(await registeredEditorWorktree(canonical, binding.root_path)))
        throw new Error('working copy registration changed');
      status = await readUserGitStatus(row.worktree_path);
      if (checkDetachedHead && !status.head.branch) {
        const refs =
          status.head.oid &&
          (await gitText(row.worktree_path, [
            'for-each-ref',
            '--contains',
            status.head.oid,
            '--format=%(refname)',
            'refs/heads',
            'refs/tags',
            'refs/remotes',
          ]).catch(() => ''));
        detachedHeadUnretained = !refs;
      }
      branch = status.head.branch;
      git = { staged: 0, unstaged: 0, untracked: 0, unmerged: 0 };
      for (const entry of status.entries) {
        if (entry.kind === 'untracked') git.untracked += 1;
        else if (entry.kind === 'unmerged') git.unmerged += 1;
        else {
          if (entry.indexStatus !== '.') git.staged += 1;
          if (entry.worktreeStatus !== '.') git.unstaged += 1;
        }
      }
    } catch {
      status = undefined;
    }
  const path = missing ? resolve(row.worktree_path) : realpathSync.native(row.worktree_path);
  const key = process.platform === 'win32' ? path.toLowerCase() : path;
  const owners = accessStore.ownersAt(key).map((access) => {
    const operation = access.owner_kind === 'user' ? operations.get(access.owner_id) : undefined;
    return {
      kind: access.owner_kind,
      id: access.owner_id,
      state: access.state as 'active' | 'uncertain',
      writer: access.writer === 1,
      ...(operation ? { operation: operation.kind } : {}),
    };
  });
  const count = (sql: string) => (db.prepare(sql).get(sessionId) as { n: number }).n;
  return withRemovalConfirmation(
    {
      sessionId,
      bindingId: row.binding_id,
      copyGeneration: row.copy_generation,
      missing,
      branch,
      git,
      ...(detachedHeadUnretained ? { detachedHeadUnretained } : {}),
      owners,
      draftComments: count(
        "SELECT COUNT(*) AS n FROM review_comments WHERE session_id = ? AND state = 'draft'",
      ),
      uncertainWrites: count(
        "SELECT COUNT(*) AS n FROM file_operations WHERE session_id = ? AND state IN ('planned','uncertain')",
      ),
      openRuns: (
        db.prepare('SELECT id, status FROM runs WHERE session_id = ?').all(sessionId) as {
          id: string;
          status: RunStatus;
        }[]
      )
        .filter((run) => !TERMINAL_RUN_STATUSES.has(run.status))
        .map((run) => run.id),
    },
    status,
    row.worktree_path,
    checkDetachedHead,
  );
}

async function fileRevision(root: string, entry: GitStatusEntry) {
  const path = resolve(root, entry.path);
  const inside = relative(root, path);
  if (
    !inside ||
    inside === '..' ||
    inside.startsWith(`..${sep}`) ||
    isAbsolute(inside) ||
    entry.submodule
  )
    throw new Error('unavailable removal target');
  try {
    const metadata = await lstat(path);
    if ((await realpath(dirname(path))) !== dirname(path))
      throw new Error('noncanonical removal target');
    if (metadata.isSymbolicLink()) return [metadata.mode, await readlink(path)];
    if (!metadata.isFile()) throw new Error('unknown removal target');
    return [metadata.mode, await fileHash(path, Infinity)];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function withRemovalConfirmation<T extends CopyRemovalPlan>(
  plan: T,
  status: Omit<GitStatus, 'target'> | undefined,
  root: string,
  cleanup: boolean,
): Promise<T & { lossConfirmation?: string | null }> {
  if (cleanup) return plan;
  if (!plan.missing && (!status || status.truncated)) return { ...plan, lossConfirmation: null };
  if (!status?.entries.length && !plan.draftComments && !plan.uncertainWrites) return plan;
  const digest = createHash('sha256').update(
    canonicalJson([plan, status?.head.oid ?? null, status?.indexHash ?? null]),
  );
  try {
    for (const entry of status?.entries ?? []) {
      digest.update(canonicalJson([entry, await fileRevision(root, entry)]));
    }
    return { ...plan, lossConfirmation: digest.digest('hex') };
  } catch {
    return { ...plan, lossConfirmation: null };
  }
}
