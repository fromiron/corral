import { Button, fontWeights } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { previewDesktop as desktop } from '../desktop.tsx';
import { useServices } from '../services.tsx';
import { usePreviewTabs } from './browser/previewTabs.tsx';
import { useLivePreviews, usePreviewSource } from './livePreviews.tsx';
import { PreviewView } from './PreviewView.tsx';

/** Human and model open the same run-owned lease; source navigation keeps concurrent runs distinct. */
export function PreviewLeases({
  sessionId,
  onRead,
}: {
  sessionId: string;
  /** After each read: whether any preview of the session is running. */
  onRead?: (running: boolean) => void;
}) {
  const t = useTranslations('Preview');
  const format = useFormatter();
  const { workspaces } = useServices();
  // The desktop's browser tab, else its separate preview window, else an inline frame.
  const tabs = usePreviewTabs();
  const interactive = Boolean(tabs || desktop);
  const list = useLivePreviews();
  const source = usePreviewSource();
  const leases = list?.sessionId === sessionId ? list.leases : [];
  const [opened, setOpened] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reported = useRef(onRead);
  reported.current = onRead;
  useEffect(() => {
    if (list?.sessionId === sessionId && list.state === 'ready')
      reported.current?.(list.leases.length > 0);
  }, [list, sessionId]);
  if (list?.state === 'failed')
    return (
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <p role="status">{t('readFailed')}</p>
        <Button size="compact" variant="tertiary" onClick={list.retry}>
          {t('retryList')}
        </Button>
      </div>
    );
  if (!leases.length) return null;
  return (
    <section aria-label={t('opened')} className="flex flex-col gap-2 border-b border-border pb-2">
      <h3 className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('opened')}
      </h3>
      <ul className="flex flex-col gap-2">
        {leases.map((lease) => (
          <li key={lease.leaseId} className="flex flex-col gap-1 text-caption">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate" title={lease.path}>
                {lease.kind === 'service' ? `${t('service')} · ` : ''}
                {lease.path}
              </span>
              <time dateTime={lease.createdAt} className="shrink-0 text-muted-foreground">
                {format.dateTime(new Date(lease.createdAt), { timeStyle: 'short' })}
              </time>
            </div>
            <p className="text-muted-foreground">{source(lease)}</p>
            <div className="flex flex-wrap items-center gap-2">
              {interactive || lease.kind === 'static' ? (
                <Button
                  variant="tertiary"
                  onClick={() => {
                    setError(null);
                    if (tabs) {
                      if (tabs.open(lease.leaseId)) setOpened(lease.leaseId);
                    } else if (desktop)
                      void desktop.openPreview(sessionId, lease.leaseId).then(
                        () => setOpened(lease.leaseId),
                        (reason: unknown) =>
                          setError(reason instanceof Error ? reason.message : String(reason)),
                      );
                    else setOpened(lease.leaseId);
                  }}
                >
                  {interactive ? t('openInteractive') : t('open')}
                </Button>
              ) : (
                <span className="text-muted-foreground">{t('desktopOnly')}</span>
              )}
              {lease.owner?.kind !== 'user' && lease.runId ? (
                <Link
                  className="text-primary underline"
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'run', run: lease.runId, view: 'run' }}
                >
                  {t('runSource')}
                </Link>
              ) : null}
              <Button
                variant="ghost"
                onClick={async () => {
                  try {
                    await workspaces?.stopPreview(sessionId, lease.leaseId);
                  } catch (reason) {
                    setError(reason instanceof Error ? reason.message : String(reason));
                  }
                }}
              >
                {t('close')}
              </Button>
            </div>
            {opened === lease.leaseId ? (
              <>
                <PreviewView
                  sessionId={sessionId}
                  lease={lease}
                  inline={!interactive && lease.kind === 'static'}
                  output={
                    lease.kind === 'service' && lease.operationId
                      ? { kind: 'command', operationId: lease.operationId }
                      : null
                  }
                />
                {!interactive && lease.kind === 'static' ? (
                  <p className="text-2xs text-muted-foreground">{t('staticOnly')}</p>
                ) : null}
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
