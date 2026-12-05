import { createContext, useContext, useSyncExternalStore } from 'react';
import { forgetOnReset } from './viewMemory.ts';

const LIMIT = 200;
const FIRST_VIEW = 'flow';
const views = new Map<string, string>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const RunTabShownContext = createContext<string | null>(null);

export function shownRunView(runId: string): string | null {
  return views.get(runId) ?? null;
}

export function showRunView(runId: string, view: string) {
  if (views.get(runId) === view) return;
  views.delete(runId);
  views.set(runId, view);
  while (views.size > LIMIT) {
    const oldest = views.keys().next().value;
    if (oldest === undefined) break;
    views.delete(oldest);
  }
  for (const listener of listeners) listener();
}

export function forgetRunView(runId: string) {
  if (!views.delete(runId)) return;
  for (const listener of listeners) listener();
}

export function useWorkFlowShownBeside(runId: string): boolean {
  const shown = useContext(RunTabShownContext);
  const read = () => views.get(runId) ?? FIRST_VIEW;
  const view = useSyncExternalStore(subscribe, read, read);
  return shown === runId && view === FIRST_VIEW;
}

forgetOnReset(() => views.clear());
