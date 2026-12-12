import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { type LivePresence, sessionRunOpen } from './sessionList.ts';

type ArchiveOrigin = { sessionId: string; scope: string; refused: boolean };

export function archiveListScope(path: string, live: LivePresence | undefined) {
  return JSON.stringify([path, live?.runId, live && sessionRunOpen(live.presence)]);
}

export function useSessionArchive(
  onError: (message: string | null) => void,
  scopeOf?: (sessionId: string) => string,
) {
  const { repository } = useServices();
  const router = useRouter();
  const t = useTranslations('Sessions');
  const pending = useRef(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [origin, setOrigin] = useState<ArchiveOrigin | null>(null);
  if (origin && scopeOf?.(origin.sessionId) !== origin.scope) setOrigin(null);
  const setArchived = async (sessionId: string, archived: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setArchiving(sessionId);
    const target = scopeOf ? { sessionId, scope: scopeOf(sessionId), refused: false } : null;
    setOrigin(target);
    onError(null);
    try {
      const session = await repository.getSession(sessionId);
      if (!session) return onError(t('notFound'));
      if (Boolean(session.archivedAt) !== archived) {
        const result = await repository.updateSession(sessionId, {
          archived,
          expectedRevision: session.revision,
        });
        if (!result.ok) {
          if (target && result.error === 'run_active') {
            setOrigin((current) => (current === target ? { ...target, refused: true } : current));
            return;
          }
          onError(
            result.error === 'run_active'
              ? t('archiveActive')
              : result.error === 'revision_conflict'
                ? t('archiveConflict')
                : result.message,
          );
          if (result.error !== 'revision_conflict') return;
        }
      }
      projectsChanged();
      await router.invalidate();
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      pending.current = false;
      setArchiving(null);
    }
  };
  return { archiving, setArchived, refusedSessionId: origin?.refused ? origin.sessionId : null };
}
