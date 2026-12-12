import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolRefusal } from '@corral/core';
import { GitError, git, gitText } from './git.ts';
import type { CopyRemovalPlan } from './removal-confirmation.ts';

interface PreparingCopy {
  worktree_path: string;
  created_branch: string | null;
  base_commit: string;
  binding_id: string;
  copy_generation: number;
}

export async function discardPreparingCopy(
  copy: PreparingCopy,
  binding: { id: string; root_path: string },
  plan: CopyRemovalPlan,
  head: string,
  draftTree: string | undefined,
  environment: () => Promise<Record<string, string>>,
  remove: (confirmation?: string) => Promise<void>,
) {
  if (
    copy.binding_id !== binding.id ||
    plan.bindingId !== binding.id ||
    copy.copy_generation !== plan.copyGeneration
  )
    throw new ToolRefusal('REVISION_CONFLICT', 'The new working copy changed');
  let confirmation: string | undefined;
  if (draftTree && !plan.missing) {
    if (!(await matchesDraftPreparation(copy, plan, head, draftTree, await environment())))
      throw new ToolRefusal('REVISION_CONFLICT', 'The unfinished draft has separate changes');
    confirmation = plan.lossConfirmation ?? undefined;
  }
  await remove(confirmation);
  const branch = copy.created_branch && `refs/heads/${copy.created_branch}`;
  if (
    branch &&
    plan.branch === copy.created_branch &&
    (await gitText(binding.root_path, ['rev-parse', '--verify', branch])) === head
  )
    await git(binding.root_path, ['update-ref', '-d', branch, head]);
}

async function matchesDraftPreparation(
  copy: PreparingCopy,
  plan: CopyRemovalPlan,
  head: string,
  seed: string,
  env: Record<string, string>,
) {
  const path = copy.worktree_path;
  if (
    !copy.created_branch ||
    plan.branch !== copy.created_branch ||
    copy.base_commit !== head ||
    plan.draftComments ||
    plan.uncertainWrites ||
    plan.openRuns.length ||
    (await gitText(path, ['rev-parse', 'HEAD'], env)) !== head
  )
    return false;
  const index = await gitText(path, ['write-tree'], env);
  if (
    index !== seed &&
    index !== (await gitText(path, ['rev-parse', `${head}^{tree}`], env)) &&
    index !== (await gitText(path, ['hash-object', '-t', 'tree', '--stdin'], env))
  )
    return false;
  const temporaryIndex = join(tmpdir(), `corral-draft-index-${randomUUID()}`);
  const comparison = { ...env, GIT_INDEX_FILE: temporaryIndex };
  try {
    await git(path, ['read-tree', seed], { env: comparison });
    const others = await git(path, ['ls-files', '--others', '-z'], { env: comparison });
    if (others.stdout.length) return false;
    await git(
      path,
      ['diff', '--quiet', '--no-ext-diff', '--no-renames', '--diff-filter=d', seed, '--'],
      {
        env: comparison,
      },
    );
    return true;
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return false;
    throw error;
  } finally {
    await rm(temporaryIndex, { force: true });
  }
}
