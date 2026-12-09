import { ApiError, type WorkspacesApi } from '@corral/client';
import type {
  RunCompletionFact,
  RunNotificationMode,
  RunNotificationSettings,
} from '@corral/contracts';
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { projectsChanged } from '../projects.ts';
import { watchRefresh } from './refresh.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

type VisitApi = Pick<WorkspacesApi, 'markSessionOpened'>;
type SettleApi = Pick<WorkspacesApi, 'settleSession' | 'undoSessionSettle'>;
type NotifyApi = Pick<
  WorkspacesApi,
  'runNotificationSettings' | 'setRunNotificationMode' | 'runCompletions'
>;

function onViewingChange(listener: () => void) {
  window.addEventListener('focus', listener);
  window.addEventListener('blur', listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    window.removeEventListener('focus', listener);
    window.removeEventListener('blur', listener);
    document.removeEventListener('visibilitychange', listener);
  };
}
const viewing = () => document.visibilityState === 'visible' && document.hasFocus();

export function useConversationVisit(api: VisitApi | null, sessionId: string) {
  const visible = useSyncExternalStore(onViewingChange, viewing, () => false);
  const visit = useMemo(() => {
    const sent = new Set<string | null>();
    return (runId: string | null) => {
      if (!api || sent.has(runId) || (runId === null && sent.size)) return;
      sent.add(runId);
      void api.markSessionOpened(sessionId, runId).then(projectsChanged, () => {
        sent.delete(runId);
      });
    };
  }, [api, sessionId]);
  return useCallback(
    (runId: string | null) => {
      if (visible) visit(runId);
    },
    [visible, visit],
  );
}

const undos = new WeakMap<SettleApi, Map<string, number>>();
const listeners = new Set<() => void>();
const subscribeUndo = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function updateUndo(api: SettleApi, id: string, rev: number | undefined) {
  let tokens = undos.get(api);
  if (!tokens) {
    tokens = new Map();
    undos.set(api, tokens);
  }
  if (rev === undefined) tokens.delete(id);
  else tokens.set(id, rev);
  for (const listener of listeners) listener();
  projectsChanged();
}
export function useSessionSettle(api: SettleApi, sessionId: string, revision: number) {
  const token = useSyncExternalStore(
    subscribeUndo,
    () => undos.get(api)?.get(sessionId),
    () => undefined,
  );
  const undoRevision = token !== undefined && revision <= token ? token : null;
  return {
    undoRevision,
    async settle() {
      const result = await api.settleSession(sessionId, {
        settled: true,
        expectedRevision: revision,
      });
      updateUndo(api, sessionId, result.undoRevision);
      return result;
    },
    async undo() {
      if (undoRevision === null)
        throw new ApiError(409, 'REVISION_CONFLICT', 'Settle undo is no longer available');
      const clear = () => {
        if (undos.get(api)?.get(sessionId) === undoRevision) updateUndo(api, sessionId, undefined);
      };
      try {
        const result = await api.undoSessionSettle(sessionId, undoRevision);
        clear();
        return result;
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.code === 'REVISION_CONFLICT' || error.code === 'TARGET_NOT_FOUND')
        )
          clear();
        throw error;
      }
    },
  };
}

export type RunNotificationDelivery = (
  fact: RunCompletionFact,
  mode: Exclude<RunNotificationMode, 'off'>,
) => void;
const settingsChanged = 'corral:run-notification-settings';
function notificationStore(api: NotifyApi, deliver?: RunNotificationDelivery) {
  let current: { settings: RunNotificationSettings | null; error: Error | null } = {
    settings: null,
    error: null,
  };
  const listeners = new Set<() => void>();
  let watch: ReturnType<typeof watchRefresh> | undefined;
  let cursor: string | undefined;
  let generation = 0;
  const publish = (settings: RunNotificationSettings | null, error: Error | null) => {
    current = { settings, error };
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!watch)
        watch = watchRefresh(
          async (active) => {
            const issued = generation;
            try {
              const [settings, page] = await Promise.all([
                api.runNotificationSettings(),
                deliver ? api.runCompletions(cursor) : undefined,
              ]);
              if (!active() || issued !== generation) return;
              if (page) cursor = page.cursor;
              publish(settings, null);
              if (page && page.mode !== 'off')
                for (const fact of page.facts) deliver?.(fact, page.mode);
            } catch (error) {
              if (active() && issued === generation)
                publish(
                  current.settings,
                  error instanceof Error ? error : new Error(String(error)),
                );
            }
          },
          1500,
          [settingsChanged, WORKSPACE_CHANGED],
        );
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          watch?.dispose();
          watch = undefined;
          cursor = undefined;
        }
      };
    },
    refresh: () => watch?.refresh(),
    async save(mode: RunNotificationMode) {
      if (!current.settings)
        throw new ApiError(409, 'REVISION_CONFLICT', 'Read the notification setting first');
      try {
        const saved = await api.setRunNotificationMode(mode, current.settings.revision);
        generation++;
        publish(saved, null);
        window.dispatchEvent(new Event(settingsChanged));
        return saved;
      } catch (error) {
        watch?.refresh();
        throw error;
      }
    },
  };
}
export function useRunNotifications(api: NotifyApi, onFact?: RunNotificationDelivery) {
  const receiver = useRef(onFact);
  receiver.current = onFact;
  const listening = !!onFact;
  const store = useMemo(
    () =>
      notificationStore(
        api,
        listening ? (fact, mode) => receiver.current?.(fact, mode) : undefined,
      ),
    [api, listening],
  );
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return { ...state, save: store.save, refresh: store.refresh };
}
