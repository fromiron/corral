import type { PullRequestView } from '@corral/contracts';
import {
  Button,
  chipClass,
  cn,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Tooltip,
  useProvenanceLabels,
} from '@corral/react/components';
import { CircleAlert, ExternalLink, GitBranch, GitPullRequest, History } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { usePullRequestDialog } from '../PullRequestDialog.tsx';
import { PullRequestFacts, PullRequestHeadMark } from '../PullRequestRow.tsx';
import { useSessionPullRequest } from '../pullRequestData.ts';
import { ShipChanges } from '../ShipChanges.tsx';
import { readWorkspaceAgain } from '../workspaceEvents.ts';

export type WorkView = (PullRequestView & { branch: string }) | { kind: 'unavailable' };

const TAIL = 7;

export function useWorkView(sessionId: string | null, version: string): WorkView | null {
  const { workspaces } = useServices();
  const read = useSessionPullRequest(workspaces ? sessionId : null, 'passive', version);
  const view = 'value' in read ? read.value : null;
  if (view?.kind === 'read_failed' && !view.branch) return { kind: 'unavailable' };
  if (!view?.branch) return null;
  return read.state === 'failed' ? { kind: 'unavailable' } : (view as WorkView);
}

function BranchName({ branch, alone }: { branch: string; alone: boolean }) {
  const cut = Math.max(0, branch.length - TAIL);
  return (
    <span
      className={cn(
        'flex min-w-0 max-w-56 font-mono',
        !alone && '@max-lg/composer-surface:sr-only',
      )}
    >
      <span className={alone ? (cut > 8 ? 'min-w-[8ch] truncate' : 'shrink-0') : 'sr-only'}>
        {branch.slice(0, cut)}
      </span>
      <span data-branch-tail="" className="shrink-0 whitespace-nowrap">
        {branch.slice(cut)}
      </span>
    </span>
  );
}

export function WorkEntry({
  sessionId,
  view,
  leading = false,
}: {
  sessionId: string;
  view: WorkView;
  leading?: boolean;
}) {
  const t = useTranslations('PullRequests');
  const labels = useProvenanceLabels();
  const { workspaces } = useServices();
  const [shown, setShown] = useState(false);
  const dialog = usePullRequestDialog(sessionId, readWorkspaceAgain);
  const trigger = cn(chipClass, leading && 'relative -left-2.5');
  if (view.kind === 'unavailable')
    return (
      <Popover onOpenChange={setShown}>
        <PopoverTrigger data-work-entry="" data-unavailable="" className={cn(trigger, 'shrink-0')}>
          <GitBranch size={14} aria-hidden className="shrink-0" />
          <CircleAlert size={14} aria-hidden className="shrink-0 text-warning" />
          <span className="sr-only">{t('readFailed')}</span>
        </PopoverTrigger>
        <PopoverPopup align="start" side="top" width="sm">
          <div className="flex flex-col items-start gap-2 text-caption text-muted-foreground">
            <p className="m-0">{t('readFailed')}</p>
            <Button variant="tertiary" onClick={readWorkspaceAgain}>
              {t('retry')}
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
    );
  const pr = view.kind === 'open' ? view.pr : null;
  const stale = view.kind === 'open' && !!view.pr.headSha && view.head !== view.pr.headSha;
  const summary = pr ?? (view.kind === 'none' ? view.previous : null);
  const reason =
    view.kind === 'gh_missing'
      ? t('ghMissing')
      : view.kind === 'gh_signed_out'
        ? t('ghSignedOut', { command: 'gh auth login' })
        : view.kind === 'read_failed'
          ? t('readFailed')
          : null;
  const opening =
    view.kind === 'none' && (view.action === 'open' || view.action === 'push_and_open')
      ? {
          action: view.action,
          into: { branch: view.branch, base: view.base },
          options: view.baseOptions,
        }
      : null;
  return (
    <>
      <Popover onOpenChange={setShown}>
        <Tooltip content={view.branch}>
          <PopoverTrigger
            data-work-entry=""
            data-stale={stale ? '' : undefined}
            className={trigger}
          >
            <GitBranch
              size={14}
              aria-hidden
              className={cn('shrink-0', pr && !leading && '@max-lg/composer-surface:hidden')}
            />
            <BranchName branch={view.branch} alone={leading} />
            {pr ? (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
                <GitPullRequest size={14} aria-hidden className="shrink-0" />#{pr.number}
              </span>
            ) : null}
            {stale ? (
              <>
                <History size={14} aria-hidden className="shrink-0 text-warning" />
                <span className="sr-only">{labels.stale}</span>
              </>
            ) : null}
          </PopoverTrigger>
        </Tooltip>
        <PopoverPopup align="start" side="top" width="md">
          <div className="flex flex-col gap-3 text-caption text-muted-foreground">
            {summary ? (
              <div className="flex flex-col gap-1.5">
                <a
                  href={summary.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-start gap-1.5 text-body text-foreground hover:underline"
                >
                  <span className="min-w-0 break-words">{summary.title}</span>
                  <ExternalLink size={12} aria-hidden className="mt-1 shrink-0" />
                </a>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <PullRequestFacts summary={summary} />
                  {view.kind === 'open' ? <PullRequestHeadMark view={view} commitsShown /> : null}
                </div>
              </div>
            ) : null}
            {reason ? <p className="m-0">{reason}</p> : null}
            {shown &&
            workspaces?.gitShipProgress &&
            !reason &&
            (view.kind === 'none' ||
              (view.kind === 'open' && !view.reviewObservation) ||
              (view.kind === 'hidden' &&
                (view.reason === 'default_branch' || view.reason === 'nothing_to_open'))) ? (
              <ShipChanges sessionId={sessionId} view={view} />
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="tertiary"
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId }}
                    search={{ panel: 'changes' }}
                  />
                }
              >
                {t('work.openChanges')}
              </Button>
              {opening ? (
                <Button
                  variant="tertiary"
                  onClick={() => dialog.begin(opening.action, opening.into, opening.options)}
                >
                  {t(opening.action === 'push_and_open' ? 'pushAndOpen' : 'open')}
                </Button>
              ) : null}
              {view.kind === 'none' && view.action === 'sync' ? (
                <Button
                  variant="tertiary"
                  render={
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId }}
                      search={{ panel: 'git' }}
                    />
                  }
                >
                  {t('sync')}
                </Button>
              ) : null}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {dialog.element}
    </>
  );
}
