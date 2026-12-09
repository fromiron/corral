import { PermissionSettingsApi } from '@corral/client';
import { useServices } from '../services.tsx';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useConversationGrants(sessionId: string, revision: string | number = 0) {
  const api = useServerApi(PermissionSettingsApi);
  return useWorkspaceReading(['conversation-grants', sessionId], revision, () =>
    serverResult(api?.grants(sessionId)),
  );
}
export function useConversationContentReview(
  sessionId: string,
  armId?: string,
  revision: string | number = 0,
) {
  const { automation } = useServices();
  return useWorkspaceReading(
    ['conversation-content-review', sessionId, armId ?? ''],
    revision,
    () => serverResult(automation?.reviewSharedConfig(sessionId, armId)),
  );
}
