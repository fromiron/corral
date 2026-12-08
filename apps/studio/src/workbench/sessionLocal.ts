import type { PromptStash } from './promptStash.ts';
import { clearSessionDraft } from './sessionDraft.ts';

const handoffPrefix = (sessionId: string) => `corral:meeting-handoff:${sessionId}:`;
const meetingKeys = (sessionId: string) =>
  ['records', 'deferred', 'board-seen'].map((name) => `corral:meeting-${name}:v1:${sessionId}`);

function storageKeys(match: (key: string) => boolean) {
  const keys: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && match(key)) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys;
}

export function sessionHandoffDraftCount(sessionId: string) {
  return storageKeys(
    (key) => key.startsWith(handoffPrefix(sessionId)) && Boolean(localStorage.getItem(key)),
  ).length;
}

/** Composer text, stashed prompts, handoff drafts and the meeting's view state for a deleted session. */
export function clearDeletedSessionLocal(sessionId: string, promptStash: PromptStash) {
  clearSessionDraft(sessionId);
  void promptStash.removeSession(sessionId);
  const meeting = meetingKeys(sessionId);
  for (const key of storageKeys(
    (item) => item.startsWith(handoffPrefix(sessionId)) || meeting.includes(item),
  )) {
    try {
      localStorage.removeItem(key);
    } catch {
      // A refused write cannot put the deleted session back.
    }
  }
}
