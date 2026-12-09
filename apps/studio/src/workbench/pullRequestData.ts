import { ApiError } from '@corral/client';
import type { ProjectPullRequestFilter } from '@corral/contracts';
import { useServices } from '../services.tsx';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function pullRequestReadFailure(
  error: unknown,
): 'gh_missing' | 'gh_signed_out' | 'read_failed' | null {
  if (!(error instanceof ApiError) || error.code !== 'PULL_REQUEST_READ_FAILED') return null;
  return error.reason === 'gh_missing' || error.reason === 'gh_signed_out'
    ? error.reason
    : 'read_failed';
}
export function useProjectPullRequests(
  projectId: string,
  filter: ProjectPullRequestFilter,
  revision: string | number = 0,
) {
  const { automation } = useServices();
  return useWorkspaceReading(['project-prs', projectId, filter], revision, () =>
    serverResult(automation?.listProjectPullRequests(projectId, filter)),
  );
}
export function useSessionPullRequest(
  sessionId: string | null,
  mode: 'passive' | 'local' | 'remote',
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['session-pr', sessionId ?? '', mode], revision, () =>
    sessionId === null
      ? Promise.resolve(null)
      : serverResult(
          mode === 'passive'
            ? workspaces?.pullRequestPassive(sessionId)
            : workspaces?.pullRequest(sessionId, mode === 'remote'),
        ),
  );
}
