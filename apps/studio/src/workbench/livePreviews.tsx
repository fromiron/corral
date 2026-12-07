import type { WorkspacePreview, WorkspacesApi } from '@corral/client';
import { Button, cn, SectionLabel } from '@corral/react/components';
import { Globe } from '@corral/react/icons';
import { createContext, useContext } from 'react';
import { useTranslations } from 'use-intl';

export interface PreviewList {
  state: 'loading' | 'ready' | 'failed';
  leases: WorkspacePreview[];
}

export interface LivePreviews extends PreviewList {
  sessionId: string;
  runIds: readonly string[];
  open: (leaseId: string) => void;
  retry: () => void;
}

export const LivePreviewsContext = createContext<LivePreviews | null>(null);
export const useLivePreviews = () => useContext(LivePreviewsContext);

export function watchLivePreviews(
  workspaces: Pick<WorkspacesApi, 'previews'> & Partial<Pick<WorkspacesApi, 'watchPreviews'>>,
  sessionId: string,
  receive: (result: PreviewList) => void,
) {
  let live = true;
  let generation = 0;
  const failed = () => {
    generation += 1;
    if (live) receive({ state: 'failed', leases: [] });
  };
  const changed = () => {
    const current = ++generation;
    void workspaces.previews(sessionId).then(
      (items) => {
        if (live && current === generation)
          receive({ state: 'ready', leases: items.filter((lease) => lease.state === 'ready') });
      },
      () => {
        if (current === generation) failed();
      },
    );
  };
  const close = workspaces.watchPreviews?.(sessionId, { changed, error: failed });
  if (!close) changed();
  return () => {
    live = false;
    close?.();
  };
}

export const previewPath = (lease: WorkspacePreview) =>
  lease.kind === 'service' ? lease.path.split(/[?#]/, 1)[0] || '/' : lease.path;

export const previewOwnerRunId = (lease: WorkspacePreview) =>
  lease.owner?.kind === 'run' ? lease.owner.runId : lease.owner ? null : lease.runId;

export function usePreviewSource() {
  const t = useTranslations('Preview');
  const list = useLivePreviews();
  return (lease: WorkspacePreview) => {
    const run = previewOwnerRunId(lease);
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
          {list.leases.map((lease) => {
            const path = previewPath(lease);
            const provenance = source(lease);
            return (
              <li key={lease.leaseId}>
                <Button
                  variant="ghost"
                  className="h-auto w-full justify-start gap-2 py-1.5"
                  aria-label={`${path} · ${provenance}`}
                  onClick={() => list.open(lease.leaseId)}
                >
                  <Globe aria-hidden="true" />
                  <span className="flex min-w-0 flex-col items-start text-left">
                    <span className="max-w-full truncate" title={path}>
                      {path}
                    </span>
                    <span className="whitespace-normal text-caption text-muted-foreground">
                      {provenance}
                    </span>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
