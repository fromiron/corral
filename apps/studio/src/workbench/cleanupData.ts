import { WorktreeCleanupApi } from '@corral/client';
import { useServices } from '../services.tsx';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useWorktreeCleanupSettings(revision: string | number = 0) {
  const api = useServerApi(WorktreeCleanupApi);
  return useWorkspaceReading(['worktree-cleanup-settings'], revision, () =>
    serverResult(api?.settings()),
  );
}
export function useWorktreeCandidates(projectId: string, revision: string | number = 0) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['worktree-candidates', projectId], revision, () =>
    serverResult(workspaces?.worktreeCandidates(projectId)),
  );
}
export function useWorktreeCleanupReceipts(projectId: string, revision: string | number = 0) {
  const api = useServerApi(WorktreeCleanupApi);
  return useWorkspaceReading(['worktree-cleanup-receipts', projectId], revision, () =>
    serverResult(api?.receipts(projectId)),
  );
}
