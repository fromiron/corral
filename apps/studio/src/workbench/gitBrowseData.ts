import type { FileBrowseScope, WorkspacesApi } from '@corral/client';
import { useServices } from '../services.tsx';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useGitRefs(
  scope: FileBrowseScope,
  offset: number,
  revision: number,
  enabled: boolean,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['git-refs', scope.kind, scope.id, String(offset), String(enabled)],
    revision,
    () =>
      enabled ? serverResult(workspaces?.gitRefs?.(scope, offset, 50)) : Promise.resolve(null),
  );
}

export function createFromBranch(
  api: Pick<WorkspacesApi, 'createWorktree'>,
  sessionId: string,
  ref?: string,
) {
  return ref ? api.createWorktree(sessionId, { baseRef: ref }) : api.createWorktree(sessionId);
}

export const branchLabel = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');
