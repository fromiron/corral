import { RestCorralRepository } from '@corral/client';
import type { DefineProjectTask } from '@corral/contracts';
import { useMemo } from 'react';
import { useServerApi } from './useServerApi.ts';
import { serverResult } from './workspaceReading.ts';

export function useProjectTaskCommands(projectId: string) {
  const api = useServerApi(RestCorralRepository);
  return useMemo(
    () => ({
      read: () => serverResult(api?.projectTasks(projectId)),
      define: (request: DefineProjectTask) =>
        serverResult(api?.defineProjectTask(projectId, request)),
    }),
    [api, projectId],
  );
}
