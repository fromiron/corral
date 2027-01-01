import { ApiError, type WorkspacesApi } from '@corral/client';
import type {
  RunCompletionFact,
  RunCompletionPage,
  RunNotificationMode,
  RunNotificationSettings,
  UndoneSettle,
} from '@corral/contracts';
import { type CompletionRef, completionKey, latestCompletion } from '@corral/contracts';
import type { CorralRepository, ListedSession, RunSummary, WorkSession } from '@corral/core';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { projectsChanged, useProjectsVersion } from '../projects.ts';
import { useServices } from '../services.tsx';
import { inAppGeneration, preferences } from './preferences.ts';
import { watchRefresh } from './refresh.ts';
import { sessionOpened, useSessionVisitVersion, WORKSPACE_CHANGED } from './workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

type VisitApi = Pick<WorkspacesApi, 'markSessionOpened'>;
type SettleApi = Pick<WorkspacesApi, 'settleSession' | 'undoSessionSettle'>;
type NotifyApi = Pick<
  WorkspacesApi,
  'runNotificationSettings' | 'setRunNotificationMode' | 'runCompletions'
>;

export const SessionListUpdates = createContext<{
  sessions: ListedSession[];
  runs: RunSummary[];
} | null>(null);

export function useProjectMeetings(sessions: WorkSession[], runs: RunSummary[]) {
  const live = useContext(SessionListUpdates);
  return useMemo(() => {
    if (!live || !sessions.some((s) => s.meeting)) return { sessions, runs };
    const latest = new Map(live.sessions.map((s) => [s.sessionId, s]));
    const tracked = new Set<string>();
    const rows = sessions.map((session) => {
      const current = session.meeting && latest.get(session.sessionId);
      if (
        !current ||
        current.revision < session.revision ||
        !(current.collaborationStatus || session.collaborationStatus)
      )
        return session;
      tracked.add(session.sessionId);
      const { collaborationStatus: _previous, ...rest } = session;
      return {
        ...rest,
        updatedAt: current.updatedAt,
        ...(current.collaborationStatus
          ? { collaborationStatus: current.collaborationStatus }
          : {}),
      };
    });
    if (!tracked.size) return { sessions, runs };
    const updated = new Map(runs.map((run) => [run.runId, run]));
    for (const run of live.runs)
      if (run.sessionId && tracked.has(run.sessionId)) updated.set(run.runId, run);
    return { sessions: rows, runs: [...updated.values()] };
  }, [live, sessions, runs]);
}

export function useSessionSidebar(projectId?: string, revision: number | string = 0) {
  const { workspaces } = useServices();
  const projectVersion = useProjectsVersion();
  const visitVersion = useSessionVisitVersion();
  return useWorkspaceReading(
    ['session-sidebar', projectId ?? ''],
    JSON.stringify([revision, projectVersion, visitVersion]),
    async () => ({
      generation: revision,
      rows: await serverResult(workspaces?.sessionSidebar?.(projectId)),
    }),
    () => true,
  );
}

function onViewingChange(listener: () => void) {
  function leave(event: PageTransitionEvent) {
    if (!event.persisted) unsubscribe();
  }
  function unsubscribe() {
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('focus', listener);
    window.removeEventListener('blur', listener);
    document.removeEventListener('visibilitychange', listener);
  }
  window.addEventListener('pagehide', leave);
  window.addEventListener('focus', listener);
  window.addEventListener('blur', listener);
  document.addEventListener('visibilitychange', listener);
  return unsubscribe;
}
const viewing = () => document.visibilityState === 'visible' && document.hasFocus();

export function useViewingConversation() {
  return useSyncExternalStore(onViewingChange, viewing, () => false);
}

export function useConversationVisit(api: VisitApi | null, sessionId: string) {
  const visible = useViewingConversation();
  const visit = useMemo(() => {
    const sent = new Set<string | null>();
    return (ref: CompletionRef | null) => {
      const key = ref === null ? null : completionKey(ref);
      if (!api || sent.has(key) || (ref === null && sent.size)) return;
      sent.add(key);
      void api.markSessionOpened(sessionId, ref).then(sessionOpened, () => {
        sent.delete(key);
      });
    };
  }, [api, sessionId]);
  return useCallback(
    (ref: CompletionRef | null) => {
      if (visible && viewing()) visit(ref);
    },
    [visible, visit],
  );
}

export function useMeetingAnswersRead(
  repository: Pick<CorralRepository, 'getSession'>,
  sessionId: string,
  markRead: (ref: CompletionRef) => void,
) {
  return useMemo(() => {
    const shown = new Set<string>();
    return (refs: CompletionRef[]) => {
      const fresh = refs.filter((ref) => !shown.has(completionKey(ref)));
      if (!fresh.length) return;
      for (const ref of fresh) shown.add(completionKey(ref));
      if (fresh.length === 1) return markRead(fresh[0]!);
      const markEach = () => fresh.forEach(markRead);
      void repository.getSession(sessionId).then((session) => {
        const latest = latestCompletion(session?.readState);
        if (latest && shown.has(completionKey(latest))) markRead(latest);
        else markEach();
      }, markEach);
    };
  }, [repository, sessionId, markRead]);
}

type SettleReceipt = UndoneSettle & {
  undoRevision?: number;
  pinnedBefore?: boolean;
  titleOnly?: boolean;
};
const receipts = new WeakMap<SettleApi, Map<string, SettleReceipt>>();
const listeners = new Set<() => void>();
const subscribeUndo = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function recordSettle(api: SettleApi, id: string, receipt?: SettleReceipt) {
  const rows = new Map(receipts.get(api));
  if (receipt) rows.set(id, receipt);
  else rows.delete(id);
  receipts.set(api, rows);
  for (const listener of listeners) listener();
  projectsChanged();
}

export function useSessionSettleReceipts(api: SettleApi | null) {
  const rows = useSyncExternalStore(
    subscribeUndo,
    () => (api ? receipts.get(api) : undefined),
    () => undefined,
  );
  return useMemo(
    () => rows && new Map([...rows].filter(([, receipt]) => !receipt.titleOnly)),
    [rows],
  );
}

export function useSessionSettle(
  api: SettleApi | null,
  sessionId: string,
  revision: number,
  pinnedBefore?: boolean,
  origin: 'sidebar' | 'title' = 'sidebar',
) {
  const receipt = useSyncExternalStore(
    subscribeUndo,
    () => {
      const row = api ? receipts.get(api)?.get(sessionId) : undefined;
      return origin === 'sidebar' && row?.titleOnly ? undefined : row;
    },
    () => undefined,
  );
  const token = receipt?.undoRevision;
  const undoRevision = token !== undefined && revision <= token ? token : null;
  const set = async (settled: boolean) => {
    if (!api) return;
    const expectedRevision = Math.max(revision, receipt?.revision ?? 0);
    const result = await api.settleSession(sessionId, {
      settled,
      expectedRevision,
    });
    const { undoRevision: newToken, ...triage } = result;
    if (newToken !== undefined || !settled)
      recordSettle(api, sessionId, {
        revision: newToken ?? expectedRevision + 1,
        triage,
        undoRevision: newToken,
        pinnedBefore,
        titleOnly: settled && origin === 'title',
      });
    return result;
  };
  return {
    undoRevision,
    settled: receipt && receipt.revision > revision ? Boolean(receipt.triage?.settled) : undefined,
    settle: () => set(true),
    activate: () => set(false),
    async undo() {
      if (!api || undoRevision === null)
        throw new ApiError(409, 'REVISION_CONFLICT', 'Settle undo is no longer available');
      try {
        const result = await api.undoSessionSettle(sessionId, undoRevision);
        if (receipts.get(api)?.get(sessionId) === receipt)
          recordSettle(api, sessionId, { ...result, pinnedBefore: receipt?.pinnedBefore });
        return result;
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500 &&
          ['REVISION_CONFLICT', 'TARGET_NOT_FOUND', 'SCHEMA_INVALID'].includes(error.code) &&
          receipts.get(api)?.get(sessionId) === receipt
        )
          recordSettle(api, sessionId);
        throw error;
      }
    },
  };
}

export type RunNotificationDelivery = (
  fact: RunCompletionFact,
  channels: { mode: RunNotificationMode; inApp: boolean },
) => void;

function deliverPage(page: RunCompletionPage, inApp: boolean, deliver: RunNotificationDelivery) {
  const key = (fact: RunCompletionFact) =>
    JSON.stringify([fact.sessionId, completionKey(fact.runId ?? fact)]);
  const pending = new Map<
    string,
    { fact: RunCompletionFact; mode: RunNotificationMode; inApp: boolean }
  >();
  if (page.mode !== 'off')
    for (const fact of page.facts) pending.set(key(fact), { fact, mode: page.mode, inApp: false });
  if (inApp)
    for (const fact of page.inAppFacts ?? []) {
      const id = key(fact);
      pending.set(id, { fact, mode: pending.get(id)?.mode ?? 'off', inApp: true });
    }
  for (const { fact, mode, inApp } of pending.values()) deliver(fact, { mode, inApp });
}

const settingsChanged = 'corral:run-notification-settings';
function notificationStore(api: NotifyApi | null, deliver?: RunNotificationDelivery) {
  let current: { settings: RunNotificationSettings | null; error: Error | null } = {
    settings: null,
    error: null,
  };
  const listeners = new Set<() => void>();
  let watch: ReturnType<typeof watchRefresh> | undefined;
  let cursor: string | undefined;
  let baseline: number | undefined;
  let generation = 0;
  const publish = (settings: RunNotificationSettings | null, error: Error | null) => {
    if (current.settings?.revision === settings?.revision && current.error === error) return;
    current = { settings, error };
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (api && !watch)
        watch = watchRefresh(
          async (active) => {
            const issued = generation;
            const alerts = inAppGeneration();
            try {
              const [settings, page] = await Promise.all([
                api.runNotificationSettings(),
                deliver ? api.runCompletions(cursor, { inApp: true }) : undefined,
              ]);
              if (!active() || issued !== generation) return;
              const previous = cursor;
              const inApp =
                baseline === alerts &&
                inAppGeneration() === alerts &&
                preferences.getState().inAppNotifications;
              if (page) {
                cursor = page.cursor;
                baseline = alerts;
              }
              publish(settings, null);
              if (page && deliver && previous !== undefined && previous !== cursor)
                deliverPage(page, inApp, deliver);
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
          baseline = undefined;
        }
      };
    },
    refresh: () => watch?.refresh(),
    async save(mode: RunNotificationMode) {
      if (!api || !current.settings)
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
export function useRunNotifications(api: NotifyApi | null, onFact?: RunNotificationDelivery) {
  const receiver = useRef(onFact);
  receiver.current = onFact;
  const listening = !!onFact;
  const store = useMemo(
    () =>
      notificationStore(
        api,
        listening ? (fact, channels) => receiver.current?.(fact, channels) : undefined,
      ),
    [api, listening],
  );
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return { ...state, save: store.save, refresh: store.refresh };
}
