import type { SetPullRequestWatch } from '@corral/contracts';
import { useCallback } from 'react';
import { useServices } from '../services.tsx';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function usePullRequestWatch(sessionId: string, version: number | string = 0) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['pull-request-watch', sessionId],
    version,
    () => serverResult(workspaces?.pullRequestWatch?.(sessionId)),
    (watch) => watch.enabled,
  );
}
export function useSetPullRequestWatch(sessionId: string) {
  const { workspaces } = useServices();
  return useCallback(
    (input: SetPullRequestWatch) =>
      serverResult(workspaces?.setPullRequestWatch?.(sessionId, input)),
    [sessionId, workspaces],
  );
}
