import type { WorkSession } from '@corral/core';
import { useRouter } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';

type CrewMode = 'none' | 'auto';
export type CrewSelection = CrewMode | `corral:${string}`;
const modeKey = (sessionId: string) => `corral:team-mode:${sessionId}`;
export const savedCrew = (corralId: string): CrewSelection => `corral:${corralId}`;
const modeChanged = 'corral:team-mode-changed';
const fallbackModes = new Map<string, CrewMode>();

export function readCrewMode(sessionId: string): CrewMode {
  const fallback = fallbackModes.get(sessionId);
  if (fallback) return fallback;
  try {
    return window.localStorage.getItem(modeKey(sessionId)) === JSON.stringify('auto')
      ? 'auto'
      : 'none';
  } catch {
    return 'none';
  }
}

const subscribe = (notify: () => void) => {
  window.addEventListener(modeChanged, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(modeChanged, notify);
    window.removeEventListener('storage', notify);
  };
};

export function rememberCrewMode(sessionId: string, mode: CrewMode) {
  try {
    window.localStorage.setItem(modeKey(sessionId), JSON.stringify(mode));
    fallbackModes.delete(sessionId);
  } catch {
    fallbackModes.set(sessionId, mode);
  }
  window.dispatchEvent(new Event(modeChanged));
}

export function useCrewSelection(session: WorkSession) {
  const { repository } = useServices();
  const router = useRouter();
  const mode = useSyncExternalStore(subscribe, () => readCrewMode(session.sessionId));
  const selection = session.corralId ? savedCrew(session.corralId) : mode;
  const chooseCrew = async (next: CrewSelection) => {
    if (next === selection) return;
    const corralId = next === 'none' || next === 'auto' ? null : next.slice(7);
    if (corralId !== session.corralId) {
      const result = await repository.updateSession(session.sessionId, {
        corralId,
        expectedRevision: session.revision,
      });
      if (!result.ok) throw new Error(result.message);
    }
    if (next === 'none' || next === 'auto') rememberCrewMode(session.sessionId, next);
    if (corralId !== session.corralId) await router.invalidate();
  };
  return { selection, mode, chooseCrew };
}
