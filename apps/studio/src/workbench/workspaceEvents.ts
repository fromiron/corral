import { useSyncExternalStore } from 'react';

/** Refreshes file lists and change views after a working copy or its saved files change. */
export const WORKSPACE_CHANGED = 'corral:workspace-changed';

export const CHECKS_CHANGED = 'corral:checks-changed';

export function readWorkspaceAgain() {
  window.dispatchEvent(new Event(WORKSPACE_CHANGED));
}

let workspaceVersion = 0;
const workspaceListeners = new Set<() => void>();

function workspaceChanged() {
  workspaceVersion += 1;
  for (const listener of workspaceListeners) listener();
}

function subscribeWorkspace(listener: () => void) {
  if (!workspaceListeners.size) window.addEventListener(WORKSPACE_CHANGED, workspaceChanged);
  workspaceListeners.add(listener);
  return () => {
    workspaceListeners.delete(listener);
    if (!workspaceListeners.size) window.removeEventListener(WORKSPACE_CHANGED, workspaceChanged);
  };
}

const readWorkspaceVersion = () => workspaceVersion;

export function useWorkspaceVersion() {
  return useSyncExternalStore(subscribeWorkspace, readWorkspaceVersion, readWorkspaceVersion);
}
