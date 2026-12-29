import type { SessionIntent, WorkSession } from '@corral/core';
import { Button } from '@corral/react/components';
import { X } from '@corral/react/icons';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { WORKSPACE_CHANGED } from '../../pages/FilesViews.tsx';
import { useServices } from '../../services.tsx';

// The rows around the input that say what the next request is and what it would start with.

export function ComposerHeader({
  starting,
  onCancelStart,
}: {
  starting: boolean | 'cancelling';
  onCancelStart: () => void;
}) {
  const t = useTranslations('Sessions');
  return (
    <>
      {starting === 'cancelling' ? (
        <span role="status" className="px-2 text-caption text-muted-foreground">
          {t('checkingCancellation')}
        </span>
      ) : starting ? (
        <Button variant="tertiary" data-slot="composer-run-header" onClick={onCancelStart}>
          <X className="size-3.5" />
          {t('cancelStart')}
        </Button>
      ) : null}
    </>
  );
}

export function ComposerStatus({
  liveUnavailable,
  reasoningBlocked,
  error,
  notice = null,
  onViewRun,
}: {
  liveUnavailable: boolean;
  reasoningBlocked: boolean;
  error: string | null;
  notice?: string | null;
  onViewRun?: (() => void) | undefined;
}) {
  const tc = useTranslations('Composer');
  const activity = useTranslations('Activity');
  return (
    <>
      {liveUnavailable || reasoningBlocked ? (
        <div className="flex flex-col gap-1 px-4 pt-1 text-caption text-warning">
          {liveUnavailable ? <p role="alert">{tc('liveUnavailable')}</p> : null}
          {reasoningBlocked ? (
            <p role="status" data-testid="reasoning-not-supported">
              {tc('reasoningUnsupportedHint')}
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="px-4 pt-1 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      {notice && !error ? (
        <p role="status" className="px-4 pt-1 text-caption text-muted-foreground">
          {notice}
          {onViewRun ? (
            <Button variant="ghost" onClick={onViewRun}>
              {activity('viewRecord')}
            </Button>
          ) : null}
        </p>
      ) : null}
    </>
  );
}

export function PreRun({
  session,
  runMode,
  intent,
}: {
  session: WorkSession;
  runMode: 'mock' | 'live';
  intent: SessionIntent;
}) {
  if (intent !== 'next') return null;
  return <PreRunSummary session={session} mode={runMode} />;
}

function PreRunSummary({ session, mode }: { session: WorkSession; mode: 'mock' | 'live' }) {
  const t = useTranslations('Sessions');
  const { workspaces } = useServices();
  const [copy, setCopy] = useState(false);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  useEffect(() => {
    const changed = () => setWorkspaceRevision((value) => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, changed);
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed);
  }, []);
  useEffect(() => {
    void workspaceRevision;
    let live = true;
    void (workspaces?.worktree(session.sessionId) ?? Promise.resolve(null))
      .catch(() => null)
      .then((found) => live && setCopy(Boolean(found)));
    return () => {
      live = false;
    };
  }, [workspaces, session.sessionId, workspaceRevision]);
  const modeLabel = mode === 'live' ? t('modeLive') : t('modeMock');
  const files = copy ? t('filesCopy') : null;
  return (
    <span data-testid="pre-run" className="sr-only">
      {[files, modeLabel].filter(Boolean).join(' · ')}
    </span>
  );
}
