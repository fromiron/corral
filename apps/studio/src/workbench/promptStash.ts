import { useSyncExternalStore } from 'react';

export const PROMPT_STASH_MAX_ENTRIES = 20;
export const PROMPT_STASH_MAX_BYTES = 32 * 1024;

export interface StashEntry {
  id: string;
  text: string;
  createdAt: string;
}

export type StashResult =
  | { ok: true; entries: StashEntry[] }
  | { ok: false; reason: 'empty' | 'full' | 'tooLarge' | 'unavailable' };

const stashKey = (sessionId: string) => `corral:prompt-stash:v1:${sessionId}`;
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; entries: StashEntry[] }>();
const NONE: StashEntry[] = [];

const isEntry = (value: unknown): value is StashEntry => {
  const entry = value as Partial<StashEntry> | null;
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.text === 'string' &&
    entry.text.trim().length > 0 &&
    new TextEncoder().encode(entry.text).length <= PROMPT_STASH_MAX_BYTES &&
    typeof entry.createdAt === 'string' &&
    !Number.isNaN(Date.parse(entry.createdAt))
  );
};

function rawOf(sessionId: string): string | null {
  try {
    return localStorage.getItem(stashKey(sessionId));
  } catch {
    return null;
  }
}

export function readStash(sessionId: string): StashEntry[] {
  const raw = rawOf(sessionId);
  const known = cache.get(sessionId);
  if (known && known.raw === raw) return known.entries;
  let entries = NONE;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) entries = parsed.filter(isEntry).slice(0, PROMPT_STASH_MAX_ENTRIES);
  } catch {
    entries = NONE;
  }
  cache.set(sessionId, { raw, entries });
  return entries;
}

function write(sessionId: string, entries: StashEntry[]): boolean {
  try {
    if (entries.length) localStorage.setItem(stashKey(sessionId), JSON.stringify(entries));
    else localStorage.removeItem(stashKey(sessionId));
  } catch {
    return false;
  }
  for (const listener of [...listeners]) listener();
  return true;
}

export function stashPrompt(
  sessionId: string,
  text: string,
  entry: { id: string; createdAt: string },
): StashResult {
  if (!text.trim()) return { ok: false, reason: 'empty' };
  if (new TextEncoder().encode(text).length > PROMPT_STASH_MAX_BYTES)
    return { ok: false, reason: 'tooLarge' };
  const entries = readStash(sessionId);
  if (entries.length >= PROMPT_STASH_MAX_ENTRIES) return { ok: false, reason: 'full' };
  const next = [{ ...entry, text }, ...entries];
  return write(sessionId, next)
    ? { ok: true, entries: next }
    : { ok: false, reason: 'unavailable' };
}

export function takeStashed(sessionId: string, id: string): StashEntry | null {
  const entries = readStash(sessionId);
  const found = entries.find((entry) => entry.id === id) ?? null;
  if (!found) return null;
  return write(
    sessionId,
    entries.filter((entry) => entry.id !== id),
  )
    ? found
    : null;
}

export function dropStashed(sessionId: string, id: string) {
  write(
    sessionId,
    readStash(sessionId).filter((entry) => entry.id !== id),
  );
}

export function clearStash(sessionId: string) {
  write(sessionId, []);
  cache.delete(sessionId);
}

export function withRestored(current: string, restored: string): string {
  return current.trim() ? `${current.replace(/\s+$/, '')}\n\n${restored}` : restored;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function usePromptStash(sessionId: string): StashEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => readStash(sessionId),
    () => NONE,
  );
}
