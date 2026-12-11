import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';

export function useSessionArchive(onError: (message: string | null) => void) {
  const { repository } = useServices();
  const router = useRouter();
  const t = useTranslations('Sessions');
  const pending = useRef(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const setArchived = async (sessionId: string, archived: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setArchiving(sessionId);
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
  return { archiving, setArchived };
}
