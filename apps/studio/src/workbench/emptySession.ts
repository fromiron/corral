import type { WorkSession } from '@corral/core';
import { hasDraftContent, readComposerDraft } from './sessionDraft.ts';

export function latestEmptySession<T extends WorkSession>(sessions: readonly T[]): T | null {
  const empty = sessions.filter(
    (session) =>
      session.autoTitle === true &&
      session.entries.length === 0 &&
      !session.objective.trim() &&
      !session.criteria?.length &&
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
