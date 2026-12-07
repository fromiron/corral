import type { WorkspacePreview } from '@corral/client';
import { Button, cn, SectionLabel } from '@corral/react/components';
import { Globe } from '@corral/react/icons';
import { createContext, useContext } from 'react';
import { useTranslations } from 'use-intl';

export interface LivePreviews {
  sessionId: string;
  state: 'loading' | 'ready' | 'failed';
  leases: WorkspacePreview[];
  runIds: readonly string[];
  open: (leaseId: string) => void;
  retry: () => void;
}

export const LivePreviewsContext = createContext<LivePreviews | null>(null);
export const useLivePreviews = () => useContext(LivePreviewsContext);

export function usePreviewSource() {
  const t = useTranslations('Preview');
  const list = useLivePreviews();
  return (lease: WorkspacePreview) => {
    const run = lease.owner?.kind === 'run' ? lease.owner.runId : lease.owner ? null : lease.runId;
    const number = run ? (list?.runIds.indexOf(run) ?? -1) + 1 : 0;
    const owner = number
      ? t('ownerRun', { number })
      : run
        ? t('ownerRunId', { run })
        : t('ownerUser');
    const source =
      lease.provenance === 'live_worktree'
        ? t('liveWorktree')
        : lease.provenance === 'run_snapshot'
          ? t('runSnapshot')
          : null;
    return [owner, source].filter(Boolean).join(' · ');
  };
}

export function LivePreviewRows({ className }: { className?: string }) {
  const t = useTranslations('Preview');
  const list = useLivePreviews();
  const source = usePreviewSource();
  if (!list || (list.state !== 'failed' && !list.leases.length)) return null;
  return (
    <section aria-label={t('running')} className={cn('flex min-w-0 flex-col gap-1', className)}>
      <SectionLabel>{t('running')}</SectionLabel>
      {list.state === 'failed' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-caption text-muted-foreground">
            {t('readFailed')}
          </p>
          <Button variant="tertiary" size="compact" onClick={list.retry}>
            {t('retryList')}
          </Button>
        </div>
      ) : (
        <ul className="flex min-w-0 flex-col">
          {list.leases.map((lease) => (
            <li key={lease.leaseId}>
              <Button
                variant="ghost"
                className="h-auto w-full justify-start gap-2 py-1.5"
                onClick={() => list.open(lease.leaseId)}
              >
                <Globe aria-hidden="true" />
                <span className="flex min-w-0 flex-col items-start text-left">
                  <span className="max-w-full truncate" title={lease.path}>
                    {lease.path}
                  </span>
                  <span className="whitespace-normal text-caption text-muted-foreground">
                    {source(lease)}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
