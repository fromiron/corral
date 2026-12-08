import type { JoinWorktrees } from '@corral/contracts';
import type { ApprovalView } from '@corral/core';
import type { JoinBranch, MergeInGit } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useServices } from '../services.tsx';
import { useReading } from './reading.ts';
import { readWorkspaceAgain, useWorkspaceVersion } from './workspaceEvents.ts';

export function branchToMerge(
  join: Pick<JoinWorktrees, 'arms' | 'conflictFiles'>,
  branches: readonly JoinBranch[],
  armIndex?: number,
): string | undefined {
  const branchOf = (index: number) => branches.find((item) => item.armIndex === index)?.branch;
  if (armIndex !== undefined) return branchOf(armIndex);
  const conflicts = new Set(join.conflictFiles);
  const arms = [...join.arms].sort((a, b) => a.armIndex - b.armIndex);
  const arm =
    arms.find((item) => item.changedFiles.some((path) => conflicts.has(path))) ??
    arms.find((item) => item.changedFiles.length > 0);
  return arm ? branchOf(arm.armIndex) : undefined;
}

export function useJoinBranches(runId: string | undefined) {
  const { workspaces } = useServices();
  const version = useWorkspaceVersion();
  const read = useReading(`join-branches:${runId ?? ''}`, String(version), async () =>
    runId && workspaces ? (await workspaces.joinBranches(runId)).branches : [],
  );
  const made = read.value ?? [];
  return (approval: ApprovalView): readonly JoinBranch[] | undefined => {
    const split = approval.joinWorktrees?.splitActivationId;
    const found = made
      .filter((item) => item.splitActivationId === split)
      .map(({ armIndex, branch }) => ({ armIndex, branch }));
    return found.length ? found : undefined;
  };
}

export function useMergeInGit(
  runId: string | undefined,
  sessionId: string | null | undefined,
): MergeInGit | undefined {
  const { workspaces } = useServices();
  const navigate = useNavigate();
  if (!workspaces || !runId || !sessionId) return undefined;
  return async (approval, armIndex) => {
    const join = approval.joinWorktrees;
    if (!join) return [];
    const { branches } = await workspaces.materializeJoinBranches(
      runId,
      join.splitActivationId,
      armIndex === undefined ? undefined : [armIndex],
    );
    readWorkspaceAgain();
    const merge = branchToMerge(join, branches, armIndex);
    await navigate({
      to: '/sessions/$sessionId',
      params: { sessionId },
      search: { panel: 'git', ...(merge ? { merge } : {}) },
    });
    return branches;
  };
}
