import type { WorkSession } from '@corral/core';
import { hasDraftContent, readComposerDraft } from './sessionDraft.ts';

// The project's "new conversation" details (name, purpose, completion criteria),
// remembered in this browser until a conversation starts with them.

export interface NewSessionDraft {
  title: string;
  objective: string;
  /** Completion criteria as typed, one per line; trimmed and filtered only when sent. */
  criteria: string;
}

export const EMPTY_DRAFT: NewSessionDraft = {
  title: '',
  objective: '',
  criteria: '',
};

export const newSessionDraftKey = (projectId: string) => `corral:new-session:v1:${projectId}`;

export function latestEmptySession<T extends WorkSession>(sessions: readonly T[]): T | null {
  const empty = sessions.filter(
    (session) =>
      session.autoTitle === true &&
      session.entries.length === 0 &&
      !session.objective.trim() &&
      !session.criteria?.length &&
      !session.playbook &&
      !session.archivedAt &&
      !session.triage?.settled &&
      !session.meeting &&
      !session.parentSessionId &&
      !hasDraftContent(readComposerDraft(session.sessionId)),
  );
  return empty.reduce<T | null>(
    (latest, session) => (!latest || session.updatedAt > latest.updatedAt ? session : latest),
    null,
  );
}
