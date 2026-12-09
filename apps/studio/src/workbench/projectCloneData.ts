import { ProjectClonesApi } from '@corral/client';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useProjectClones(version: string | number = 0) {
  const api = useServerApi(ProjectClonesApi);
  return useWorkspaceReading(
    ['project-clones'],
    version,
    () => serverResult(api?.list()),
    ({ operations }) => operations.some((op) => op.state === 'running'),
  );
}
