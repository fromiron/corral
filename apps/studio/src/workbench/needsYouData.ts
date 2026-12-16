import type { WorkspacesApi } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { inAppGeneration } from './preferences.ts';
import { observeReading, type Read } from './reading.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';
import { serverResult } from './workspaceReading.ts';

type InboxClient = Pick<WorkspacesApi, 'allInbox'>;
type InboxSnapshot = { items: NeedsYouItem[]; generation: number };
const sources = new WeakMap<InboxClient, ReturnType<typeof observeReading<InboxSnapshot>>>();
const unavailable = observeReading<InboxSnapshot>(() => serverResult(undefined));
function inbox(client: InboxClient | null) {
  if (!client?.allInbox) return unavailable;
  let source = sources.get(client);
  if (!source) {
    source = observeReading(
      async () => ({
        generation: inAppGeneration(),
        items: await serverResult(client.allInbox?.()),
      }),
      undefined,
      () => true,
      [WORKSPACE_CHANGED],
    );
    sources.set(client, source);
  }
  return source;
}
export function useNeedsYouSnapshot() {
  const { workspaces } = useServices();
  const source = inbox(workspaces);
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}

export function useNeedsYou(projectId?: string): Read<NeedsYouItem[]> {
  const all = useNeedsYouSnapshot();
  return useMemo(() => {
    const items = all.value?.items;
    const value =
      projectId === undefined ? items : items?.filter((row) => row.projectId === projectId);
    if (all.state === 'ready') return { state: 'ready', value: value ?? [] };
    return { ...all, value };
  }, [all, projectId]);
}
