import { SchedulesApi } from '@corral/client';
import { useServerApi } from './useServerApi.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useSchedules(revision: number | string = 0) {
  const api = useServerApi(SchedulesApi);
  return useWorkspaceReading(
    ['schedules'],
    revision,
    () => serverResult(api?.list()),
    () => true,
  );
}
export function useScheduleOccurrences(
  scheduleId: string,
  page: { before?: string; limit?: number } = {},
  revision: number | string = 0,
) {
  const api = useServerApi(SchedulesApi);
  return useWorkspaceReading(
    ['schedule-occurrences', scheduleId, page.before ?? '', String(page.limit ?? 100)],
    revision,
    () => serverResult(api?.occurrences(scheduleId, page)),
    () => page.before === undefined,
  );
}
