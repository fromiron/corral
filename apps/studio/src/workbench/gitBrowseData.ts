import { ApiError, type FileBrowseScope, type WorkspacesApi } from '@corral/client';
import type { GitComparisonInput } from '@corral/contracts';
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

export const unavailableBase = (ref: string | undefined, error: unknown) =>
  Boolean(ref && error instanceof ApiError && error.code === 'TARGET_NOT_FOUND');

export function createFromBranch(
  api: Pick<WorkspacesApi, 'createWorktree'>,
  sessionId: string,
  ref?: string,
) {
  return ref ? api.createWorktree(sessionId, { baseRef: ref }) : api.createWorktree(sessionId);
}

export const branchLabel = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');

export function useGitCommits(
  scope: FileBrowseScope,
  head: string | undefined,
  offset: number,
  revision: number,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['git-commits', scope.kind, scope.id, head ?? 'HEAD', String(offset)],
    revision,
    () => serverResult(workspaces?.gitCommits?.(scope, { ...(head ? { head } : {}), offset })),
  );
}

export function useGitComparison(
  scope: FileBrowseScope,
  input: GitComparisonInput,
  revision: number,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['git-comparison', scope.kind, scope.id, JSON.stringify(input)],
    revision,
    () => serverResult(workspaces?.gitComparison?.(scope, input)),
  );
}
