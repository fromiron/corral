import { ApiError } from '@corral/client';
import { useServices } from '../services.tsx';
import { useReading } from './reading.ts';
import { useWorkspaceVersion } from './workspaceEvents.ts';

export function serverResult<T>(result: Promise<T> | undefined): Promise<T> {
  return result ?? Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE'));
}

const LAST_READ_KEPT = 500;
const lastReadByServices = new WeakMap<object, Map<string, unknown>>();

function lastReadOf(services: object) {
  const kept = lastReadByServices.get(services) ?? new Map<string, unknown>();
  lastReadByServices.set(services, kept);
  return kept;
}

function keepLastRead(lastRead: Map<string, unknown>, key: string, value: unknown) {
  lastRead.delete(key);
  lastRead.set(key, value);
  if (lastRead.size > LAST_READ_KEPT) lastRead.delete(lastRead.keys().next().value as string);
}

export function useWorkspaceReading<T>(
  subject: readonly string[],
  revision: string | number,
  load: () => Promise<T>,
  pollWhile?: (value: T) => boolean,
) {
  const workspace = useWorkspaceVersion();
  const lastRead = lastReadOf(useServices());
  const key = JSON.stringify(subject);
  return useReading(
    key,
    JSON.stringify([workspace, revision]),
    () =>
      load().then((value) => {
        keepLastRead(lastRead, key, value);
        return value;
      }),
    pollWhile,
    lastRead.get(key) as T | undefined,
  );
}
