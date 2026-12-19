import { useSyncExternalStore } from 'react';
import { type DocumentBuffer, type DocumentStore, documentKey } from '../documents/store.ts';
import type { OpenTab } from '../panel/model.ts';
import { type TabKey, tabKey } from '../panel/tabs.ts';

const noDocuments: Record<string, DocumentBuffer> = {};
const noSubscription = () => () => {};

export function useUnsavedTabs({
  tabs,
  documents,
  hostId,
  projectId,
  sessionId,
}: {
  tabs: readonly OpenTab[];
  documents: DocumentStore | null | undefined;
  hostId: string | undefined;
  projectId: string;
  sessionId: string;
}): Partial<Record<TabKey, 'unsaved' | 'pending'>> {
  const buffers = useSyncExternalStore(
    documents?.subscribe ?? noSubscription,
    () => documents?.getState().documents ?? noDocuments,
    () => noDocuments,
  );
  const unsaved: Partial<Record<TabKey, 'unsaved' | 'pending'>> = {};
  for (const tab of tabs) {
    if (tab.kind !== 'document' || tab.source !== 'copy' || !tab.copy || !hostId) continue;
    const entry =
      buffers[
        documentKey(
          {
            hostId,
            projectId,
            sessionId,
            bindingId: tab.copy.bindingId,
            copyGeneration: tab.copy.generation,
          },
          tab.path,
        )
      ];
    if (!entry) continue;
    if (entry.pendingSave && !entry.saving) unsaved[tabKey(tab)] = 'pending';
    else if (entry.dirty || entry.pendingSave) unsaved[tabKey(tab)] = 'unsaved';
  }
  return unsaved;
}
