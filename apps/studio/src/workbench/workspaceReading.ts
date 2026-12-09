import { ApiError } from '@corral/client';
import { useReading } from './reading.ts';
import { useWorkspaceVersion } from './workspaceEvents.ts';

export function serverResult<T>(result: Promise<T> | undefined): Promise<T> {
  return result ?? Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE'));
}

export function useWorkspaceReading<T>(
  subject: readonly string[],
  revision: string | number,
  load: () => Promise<T>,
  pollWhile?: (value: T) => boolean,
) {
  const workspace = useWorkspaceVersion();
  return useReading(
    JSON.stringify(subject),
    JSON.stringify([workspace, revision]),
    load,
    pollWhile,
  );
}
