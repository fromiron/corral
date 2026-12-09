import { ConversationBranchesApi } from '@corral/client';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useBranchPoints(sessionId: string, runId: string, revision: string | number = 0) {
  const api = useServerApi(ConversationBranchesApi);
  return useWorkspaceReading(['branch-points', sessionId, runId], revision, () =>
    serverResult(api?.points(sessionId, runId)),
  );
}
export function useBranchDraft(sessionId: string, revision: string | number = 0) {
  const api = useServerApi(ConversationBranchesApi);
  return useWorkspaceReading(['branch-draft', sessionId], revision, () =>
    serverResult(api?.read(sessionId)),
  );
}
