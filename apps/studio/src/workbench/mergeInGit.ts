import type { JoinWorktrees } from '@corral/contracts';
import type { ApprovalView } from '@corral/core';
import type { JoinBranch, MergeInGit } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { readWorkspaceAgain } from './workspaceEvents.ts';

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

const madeBranches = new Map<string, readonly JoinBranch[]>();
let madeVersion = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const joinKey = (runId: string, splitActivationId: string) => `${runId}/${splitActivationId}`;

function rememberBranches(runId: string, splitActivationId: string, branches: JoinBranch[]) {
  const key = joinKey(runId, splitActivationId);
  const byArm = new Map((madeBranches.get(key) ?? []).map((item) => [item.armIndex, item]));
  for (const item of branches) byArm.set(item.armIndex, item);
  madeBranches.set(
    key,
    [...byArm.values()].sort((a, b) => a.armIndex - b.armIndex),
  );
  madeVersion += 1;
  for (const listener of listeners) listener();
}

export function useJoinBranches(runId: string | undefined) {
  useSyncExternalStore(
    subscribe,
    () => madeVersion,
    () => madeVersion,
  );
  return (approval: ApprovalView) =>
    runId && approval.joinWorktrees
      ? madeBranches.get(joinKey(runId, approval.joinWorktrees.splitActivationId))
      : undefined;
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
    rememberBranches(runId, join.splitActivationId, branches);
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
