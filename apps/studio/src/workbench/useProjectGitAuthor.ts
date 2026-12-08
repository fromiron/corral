import { ApiError } from '@corral/client';
import type { GitAuthor } from '@corral/contracts';
import { useMemo } from 'react';
import { useServices } from '../services.tsx';

export function useProjectGitAuthor(projectId: string) {
  const { workspaces } = useServices();
  return useMemo(
    () => ({
      read: async () => {
        if (!workspaces) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE');
        return workspaces.projectGitAuthor(projectId);
      },
      remember: async (author: GitAuthor) => {
        if (!workspaces) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE');
        return workspaces.rememberProjectGitAuthor(projectId, author);
      },
    }),
    [projectId, workspaces],
  );
}
