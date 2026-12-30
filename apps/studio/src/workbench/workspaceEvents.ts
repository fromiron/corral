import { useCallback, useSyncExternalStore } from 'react';

/** Refreshes file lists and change views after a working copy or its saved files change. */
export const WORKSPACE_CHANGED = 'corral:workspace-changed';

export const CHECKS_CHANGED = 'corral:checks-changed';

const SESSION_OPENED = 'corral:session-opened';
const SHARED_CONFIG_CHANGED = 'corral:shared-config-changed';
const EXTERNAL_AGENTS_CHANGED = 'corral:external-agents-changed';

export function readWorkspaceAgain() {
  window.dispatchEvent(new Event(WORKSPACE_CHANGED));
}

export function sessionOpened() {
  window.dispatchEvent(new Event(SESSION_OPENED));
}

export function readSharedConfigAgain() {
  window.dispatchEvent(new Event(SHARED_CONFIG_CHANGED));
}

export function readExternalAgentsAgain() {
  window.dispatchEvent(new Event(EXTERNAL_AGENTS_CHANGED));
}

type Review = { brief: number; answer: number; listeners: Set<() => void> };
const reviews = new WeakMap<object, Map<string, Review>>();

export function readSessionReviewAgain(
  client: object,
  sessionId: string,
  scope: 'both' | 'brief' = 'both',
) {
  const review = reviews.get(client)?.get(sessionId);
  if (!review) return;
  review.brief++;
  if (scope === 'both') review.answer++;
  for (const listener of review.listeners) listener();
}

export function useSessionReviewVersion(
  client: object | null,
  sessionId: string | null,
  surface: 'brief' | 'answer',
) {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!client || !sessionId) return () => {};
      const active = reviews.get(client) ?? new Map<string, Review>();
      reviews.set(client, active);
      const review = active.get(sessionId) ?? {
        brief: 0,
        answer: 0,
        listeners: new Set<() => void>(),
      };
      active.set(sessionId, review);
      review.listeners.add(listener);
      return () => {
        review.listeners.delete(listener);
        if (!review.listeners.size) active.delete(sessionId);
      };
    },
    [client, sessionId],
  );
  const read = () => (client && sessionId && reviews.get(client)?.get(sessionId)?.[surface]) || 0;
  return useSyncExternalStore(subscribe, read, read);
}

function eventVersion(name: string) {
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    if (!listeners.size) window.addEventListener(name, changed);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener(name, changed);
    };
  };
  const read = () => version;
  const inactive = () => () => {};
  return (enabled = true) => useSyncExternalStore(enabled ? subscribe : inactive, read, read);
}

export const useWorkspaceVersion = eventVersion(WORKSPACE_CHANGED);

export const useSessionVisitVersion = eventVersion(SESSION_OPENED);

export const useChecksVersion = eventVersion(CHECKS_CHANGED);

export const useSharedConfigVersion = eventVersion(SHARED_CONFIG_CHANGED);

export const useExternalAgentsVersion = eventVersion(EXTERNAL_AGENTS_CHANGED);
