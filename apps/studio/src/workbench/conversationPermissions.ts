import { PermissionSettingsApi } from '@corral/client';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useConversationGrants(sessionId: string, revision: string | number = 0) {
  const api = useServerApi(PermissionSettingsApi);
  return useWorkspaceReading(['conversation-grants', sessionId], revision, () =>
    serverResult(api?.grants(sessionId)),
  );
}
