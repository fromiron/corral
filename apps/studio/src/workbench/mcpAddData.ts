import type { ProjectMcpAddPreviewRequest, ProjectMcpAddRequest } from '@corral/contracts';
import { useMemo } from 'react';
import { useServices } from '../services.tsx';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useProjectMcpAdd(projectId: string) {
  const { harnesses } = useServices();
  return useMemo(
    () => ({
      preview: (draft: ProjectMcpAddPreviewRequest) =>
        serverResult(harnesses?.previewMcpAdd(projectId, draft)),
      add: (command: ProjectMcpAddRequest) =>
        serverResult(harnesses?.addProjectMcp(projectId, command)),
    }),
    [harnesses, projectId],
  );
}
export function useMcpAddReceipts(
  projectId: string,
  serverId: string,
  revision: number | string = 0,
) {
  const { harnesses } = useServices();
  return useWorkspaceReading(['mcp-add-receipts', projectId, serverId], revision, () =>
    serverId
      ? serverResult(harnesses?.mcpAddReceipts(projectId, serverId))
      : Promise.resolve({ receipts: [] }),
  );
}
