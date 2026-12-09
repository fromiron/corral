import type { ComparisonSearch, ContentSearch, SessionSearchRequest } from '@corral/contracts';
import { useMemo } from 'react';
import { useServices } from '../services.tsx';
import { useReading } from './reading.ts';
import { serverResult } from './workspaceReading.ts';

export function useSessionSearch(request: SessionSearchRequest | null, revision = 0) {
  const { workspaces } = useServices();
  const key = JSON.stringify([
    'session-search',
    request?.query,
    request?.projectId,
    request?.includeTranscript ?? false,
    request?.includeArchived ?? false,
    request?.offset ?? 0,
  ]);
  return useReading(key, String(revision), () =>
    request?.query.trim()
      ? serverResult(workspaces?.searchSessions(request))
      : Promise.resolve(null),
  );
}
export function useWorkspaceSearch(sessionId: string) {
  const { workspaces } = useServices();
  return useMemo(
    () => ({
      contents: (request: ContentSearch, signal?: AbortSignal) =>
        serverResult(workspaces?.searchContents(sessionId, request, signal)),
      comparison: (request: ComparisonSearch, signal?: AbortSignal) =>
        serverResult(workspaces?.searchComparison(sessionId, request, signal)),
    }),
    [workspaces, sessionId],
  );
}
