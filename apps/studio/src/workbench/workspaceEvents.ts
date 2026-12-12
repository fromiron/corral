import { useSyncExternalStore } from 'react';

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
  return () => useSyncExternalStore(subscribe, read, read);
}

export const useWorkspaceVersion = eventVersion(WORKSPACE_CHANGED);

export const useSessionVisitVersion = eventVersion(SESSION_OPENED);

export const useChecksVersion = eventVersion(CHECKS_CHANGED);

export const useSharedConfigVersion = eventVersion(SHARED_CONFIG_CHANGED);

export const useExternalAgentsVersion = eventVersion(EXTERNAL_AGENTS_CHANGED);
