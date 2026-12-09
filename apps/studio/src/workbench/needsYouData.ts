import type { WorkspacesApi } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { observeReading, type Read } from './reading.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';
import { serverResult } from './workspaceReading.ts';

type InboxClient = Pick<WorkspacesApi, 'allInbox'>;
const sources = new WeakMap<InboxClient, ReturnType<typeof observeReading<NeedsYouItem[]>>>();
const unavailable = observeReading<NeedsYouItem[]>(() => serverResult(undefined));
function inbox(client: InboxClient | null) {
  if (!client?.allInbox) return unavailable;
  let source = sources.get(client);
  if (!source) {
    source = observeReading(
      () => serverResult(client.allInbox?.()),
      undefined,
      () => true,
      [WORKSPACE_CHANGED],
    );
    sources.set(client, source);
  }
  return source;
}
export function useNeedsYou(projectId?: string): Read<NeedsYouItem[]> {
  const { workspaces } = useServices();
  const source = inbox(workspaces);
  const all = useSyncExternalStore(source.subscribe, source.read, source.read);
  return useMemo(
    () =>
      projectId === undefined || !all.value
        ? all
        : { ...all, value: all.value.filter((row) => row.projectId === projectId) },
    [all, projectId],
  );
}
