import type { WorkspacePreview, WorkspacesApi } from '@corral/client';
import type { PortCandidate } from '@corral/contracts';
import { Button, cn, SectionLabel } from '@corral/react/components';
import { AppWindow, Globe } from '@corral/react/icons';
import { createContext, useContext } from 'react';
import { useTranslations } from 'use-intl';

export interface PreviewList {
  state: 'loading' | 'ready' | 'failed';
  leases: WorkspacePreview[];
  candidates: PortCandidate[];
}

export interface LivePreviews extends PreviewList {
  sessionId: string;
  runIds: readonly string[];
  open: (leaseId: string) => void;
  retry: () => void;
  openCandidate?: ((candidate: PortCandidate) => void) | undefined;
}

export const LivePreviewsContext = createContext<LivePreviews | null>(null);
export const useLivePreviews = () => useContext(LivePreviewsContext);

export function watchLivePreviews(
  workspaces: Pick<WorkspacesApi, 'previews'> &
    Partial<Pick<WorkspacesApi, 'watchPreviews' | 'previewCandidates'>>,
  sessionId: string,
  receive: (result: PreviewList) => void,
) {
  let live = true;
  let generation = 0;
  const failed = () => {
    generation += 1;
    if (live) receive({ state: 'failed', leases: [], candidates: [] });
  };
  const changed = (snapshot?: PortCandidate[]) => {
    const current = ++generation;
    void Promise.all([
      workspaces.previews(sessionId),
      snapshot ?? workspaces.previewCandidates?.(sessionId) ?? [],
    ]).then(
      ([items, candidates]) => {
        if (live && current === generation)
          receive({
            state: 'ready',
            leases: items.filter((lease) => lease.state === 'ready'),
            candidates,
          });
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

export const shownCandidates = ({
  leases,
  candidates,
}: Pick<PreviewList, 'leases' | 'candidates'>) =>
  candidates.filter(
    (candidate) =>
      !leases.some(
        (lease) =>
          lease.state === 'ready' &&
          lease.operationId === candidate.ownerId &&
          lease.port === candidate.port,
      ),
  );

export function useCandidateOwner() {
  const t = useTranslations('Preview');
  const tp = useTranslations('SessionPanel');
  return (candidate: PortCandidate) => {
    const terminal =
      candidate.ownerKind === 'terminal' && /^Terminal (\d+)$/.exec(candidate.ownerLabel);
    if (terminal) return tp('terminalTab', { number: Number(terminal[1]) });
    const run = candidate.ownerKind === 'command' && /^Run #(\d+)$/.exec(candidate.ownerLabel);
    if (run) return t('ownerRun', { number: Number(run[1]) });
    return candidate.ownerLabel;
  };
}

export function CandidateRows({
  candidates,
  onOpen,
  disabled,
  className,
}: {
  candidates: readonly PortCandidate[];
  onOpen: (candidate: PortCandidate) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('Preview');
  const owner = useCandidateOwner();
  if (!candidates.length) return null;
  return (
    <ul aria-label={t('candidates')} className={cn('flex min-w-0 flex-col', className)}>
      {candidates.map((candidate) => {
        const address = `localhost:${candidate.port}`;
        const name = owner(candidate);
        return (
          <li key={candidate.id}>
            <Button
              variant="ghost"
              className="h-auto w-full justify-start gap-2 py-1.5"
              aria-label={`${address} · ${name}`}
              disabled={disabled}
              onClick={() => onOpen(candidate)}
            >
              <AppWindow aria-hidden="true" />
              <span className="flex min-w-0 flex-col items-start text-left">
                <span className="max-w-full truncate">{address}</span>
                <span className="whitespace-normal text-caption text-muted-foreground">{name}</span>
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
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
