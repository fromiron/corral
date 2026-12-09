import { ApiError, ConversationBranchesApi } from '@corral/client';
import type { BranchMessagePoints, ConversationBranchDraft } from '@corral/contracts';
import { createContext, useContext } from 'react';
import { useProjectsVersion } from '../projects.ts';
import { type StudioServices, useServices } from '../services.tsx';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

const opened = new WeakMap<StudioServices['transport'], ConversationBranchDraft>();

export function rememberOpenedBranch(
  transport: StudioServices['transport'],
  draft: ConversationBranchDraft,
) {
  opened.set(transport, draft);
}

export const BranchConversation = createContext<{
  api: ConversationBranchesApi;
  title: string;
} | null>(null);
const pendingPoints = new WeakMap<
  ConversationBranchesApi,
  Map<string, Promise<BranchMessagePoints>>
>();

export function useBranchPoints(sessionId: string, runId: string, revision: string | number = 0) {
  const api = useServerApi(ConversationBranchesApi);
  const client = useContext(BranchConversation)?.api ?? api;
  return useWorkspaceReading(['branch-points', sessionId, runId], revision, () => {
    if (!client) return serverResult<BranchMessagePoints>(undefined);
    let reads = pendingPoints.get(client);
    if (!reads) {
      reads = new Map();
      pendingPoints.set(client, reads);
    }
    const key = JSON.stringify([sessionId, runId, revision]);
    const pending = reads.get(key);
    if (pending) return pending;
    const next = client.points(sessionId, runId).finally(() => reads.delete(key));
    reads.set(key, next);
    return next;
  });
}
export function useBranchDraft(sessionId: string, revision: string | number = 0) {
  const { transport } = useServices();
  const api = useServerApi(ConversationBranchesApi);
  return useWorkspaceReading(['branch-draft', sessionId], revision, async () => {
    const arrival = opened.get(transport);
    if (arrival?.sessionId === sessionId) {
      opened.delete(transport);
      return arrival;
    }
    try {
      return api ? await api.read(sessionId) : null;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'TARGET_NOT_FOUND') return null;
      throw error;
    }
  });
}

export function useBranchSource(sessionId: string, runId: string) {
  const { repository, transport } = useServices();
  const revision = useProjectsVersion();
  return useWorkspaceReading(['branch-source', sessionId, runId], revision, async () => {
    const parent = await repository.getSession(sessionId);
    if (!parent) return null;
    const runs = (await transport.listRuns().catch(() => []))
      .filter((run) => run.sessionId === sessionId)
      .reverse()
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return { title: parent.title, number: runs.findIndex((run) => run.runId === runId) + 1 };
  });
}
