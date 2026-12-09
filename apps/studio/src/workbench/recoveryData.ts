import { RunRecoveryApi } from '@corral/client';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useRunRecovery(runId: string | null, revision: string | number = 0) {
  const api = useServerApi(RunRecoveryApi);
  return useWorkspaceReading(
    ['run-recovery', runId ?? ''],
    revision,
    () => (runId ? serverResult(api?.read(runId)) : Promise.resolve({ recovery: null })),
    runId ? (answer) => answer.recovery?.status === 'pending' : undefined,
  );
}
export function useRecoverySettings(revision: string | number = 0) {
  const api = useServerApi(RunRecoveryApi);
  return useWorkspaceReading(['recovery-settings'], revision, () => serverResult(api?.settings()));
}
