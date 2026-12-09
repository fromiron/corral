import { RestCorralRepository } from '@corral/client';
import { useCallback } from 'react';
import { useServerApi } from './useServerApi.ts';
import { serverResult } from './workspaceReading.ts';

export function useRegenerateTitle(sessionId: string) {
  const api = useServerApi(RestCorralRepository);
  return useCallback(
    (operationId: string, expectedRevision: number) =>
      serverResult(api?.regenerateTitle(sessionId, { operationId, expectedRevision })),
    [api, sessionId],
  );
}
