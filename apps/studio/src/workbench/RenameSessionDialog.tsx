import type { ListedSession } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Input,
} from '@corral/react/components';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';

export function RenameSessionDialog({
  session,
  onClose,
}: {
  session: ListedSession | null;
  onClose(): void;
}) {
  const t = useTranslations('Desktop');
  const ts = useTranslations('Sessions');
  const failureText = useFailureText();
  const { repository } = useServices();
  const router = useRouter();
  const [value, setValue] = useState(session?.title ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<Pick<ListedSession, 'title' | 'revision'> | null>(null);
  useEffect(() => {
    if (!session) return;
    setValue(session.title);
    setError('');
    setConflict(null);
  }, [session]);
  const save = async () => {
    if (!session || busy || !value.trim()) return;
    setBusy(true);
    setError('');
    try {
      const result = await repository.updateSession(session.sessionId, {
        title: value,
        expectedRevision: (conflict ?? session).revision,
      });
      if (!result.ok) {
        if (result.error === 'revision_conflict') {
          const current = await repository.getSession(session.sessionId);
          setConflict(current);
          if (!current) setError(ts('notFound'));
        } else if (result.error === 'not_found') {
          setConflict(null);
          setError(ts('notFound'));
        } else setError(failureText(result));
        return;
      }
      projectsChanged();
      onClose();
      void router.invalidate();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={session !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent showCloseButton={!busy} data-testid="rename-session-dialog">
        <DialogHeader>
          <DialogTitle>{t('rename')}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Input
            aria-label={t('sessionTitle')}
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat && !conflict)
                void save();
            }}
          />
        </DialogPanel>
        {error || conflict ? (
          <p role="alert" className="px-6 text-body text-destructive">
            {error || t('renameConflict', { title: conflict?.title ?? '' })}
          </p>
        ) : null}
        <DialogFooter>
          <Button disabled={busy || !value.trim()} onClick={() => void save()}>
            {t(conflict ? 'replaceTitle' : 'save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
