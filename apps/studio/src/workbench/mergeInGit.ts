import type { MergeInGit } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useServices } from '../services.tsx';

export function useMergeInGit(
  runId: string | undefined,
  sessionId: string | null | undefined,
): MergeInGit | undefined {
  const { workspaces } = useServices();
  const navigate = useNavigate();
  if (!workspaces || !runId || !sessionId) return undefined;
  return async (approval) => {
    if (!approval.joinWorktrees) return [];
    const { branches } = await workspaces.materializeJoinBranches(
      runId,
      approval.joinWorktrees.splitActivationId,
    );
    await navigate({
      to: '/sessions/$sessionId',
      params: { sessionId },
      search: { panel: 'git' },
    });
    return branches;
  };
}
