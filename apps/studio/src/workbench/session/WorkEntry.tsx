import type { GitStatus, PullRequestView, ReviewPrOrigin } from '@corral/contracts';
import { Button, Tooltip } from '@corral/react/components';
import { FileDiff, GitBranch, GitPullRequest } from '@corral/react/icons';
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { usePullRequestDialog } from '../PullRequestDialog.tsx';
import { PullRequestFacts, PullRequestHeadMark } from '../PullRequestRow.tsx';
import { useSessionPullRequest } from '../pullRequestData.ts';
import { pullRepository } from '../pullRequestSettlementData.ts';
import { ShipChanges } from '../ShipChanges.tsx';
import { readWorkspaceAgain } from '../workspaceEvents.ts';
import { useWorkspaceReading } from '../workspaceReading.ts';

export type DetailsTarget =
  | { panel: 'git' }
  | { panel: 'changes'; brief: true }
  | { panel: 'pr'; repository: string; pr: number; prView?: 'brief' };

type Linked = Extract<DetailsTarget, { panel: 'pr' }>;
export type BriefAction = {
  state: 'idle' | 'checking' | 'failed';
  open: () => void;
};

export function SessionWork({
  sessionId,
  version,
  origin,
  active,
  shown,
  copy,
  open,
  children,
}: {
  sessionId: string;
  version: string;
  origin: ReviewPrOrigin | null | undefined;
  active: boolean;
  shown: boolean;
  copy: boolean;
  open: (target: DetailsTarget) => void;
  children: (git: ReactNode, brief: BriefAction) => ReactNode;
}) {
  const { workspaces } = useServices();
  const read = useSessionPullRequest(
    workspaces?.pullRequestPassive ? sessionId : null,
    'passive',
    version,
  );
  const view: PullRequestView | null | undefined =
    read.state === 'failed' ? { kind: 'read_failed' } : read.value;
  const dialog = usePullRequestDialog(sessionId, readWorkspaceAgain);
  const summary = view?.kind === 'open' ? view.pr : view?.kind === 'none' ? view.previous : null;
  const repository = origin?.repository ?? (summary && pullRepository(summary.url, summary.number));
  const number = origin?.number ?? summary?.number;
  const linked: Linked | null =
    repository && number ? { panel: 'pr', repository, pr: number } : null;
  const [requested, setRequested] = useState<string | null>(null);
  const waiting = shown && requested === sessionId;
  if (requested && !waiting) setRequested(null);
  const checking = !origin && !!workspaces?.pullRequestPassive && read.state === 'loading';
  const failed =
    !origin &&
    !checking &&
    !!view &&
    (view.kind === 'read_failed' ||
      view.kind === 'gh_missing' ||
      view.kind === 'gh_signed_out' ||
      (!!summary && !linked));
  const openBrief = () =>
    open(linked ? { ...linked, prView: 'brief' } : { panel: 'changes', brief: true });
  const resume = useEffectEvent(() => {
    setRequested(null);
    if (!failed) openBrief();
  });
  useEffect(() => {
    if (waiting && !checking) resume();
  }, [waiting, checking]);
  const brief: BriefAction = {
    state: failed ? 'failed' : waiting ? 'checking' : 'idle',
    open: () => {
      if (waiting) return;
      if (!checking && !failed) return openBrief();
      setRequested(sessionId);
      if (failed) readWorkspaceAgain();
    },
  };
  const canShip =
    active &&
    copy &&
    workspaces?.gitShipProgress &&
    view?.branch &&
    (view.kind === 'none' ||
      (view.kind === 'open' && !view.reviewObservation) ||
      (view.kind === 'hidden' &&
        (view.reason === 'default_branch' || view.reason === 'nothing_to_open')));
  const readStatus = active && copy && !canShip && workspaces?.gitStatus;
  const status = useWorkspaceReading(
    ['details-status', sessionId, String(!!readStatus)],
    version,
    async () => (readStatus ? workspaces.gitStatus({ kind: 'session', id: sessionId }) : null),
  );
  const openGit = () => open({ panel: 'git' });
  const render = (form: ReactNode, current: GitStatus | undefined) =>
    children(
      <GitDetails view={view} linked={linked} status={current} open={open} begin={dialog.begin}>
        {form}
      </GitDetails>,
      brief,
    );
  return (
    <>
      {canShip && view ? (
        <ShipChanges sessionId={sessionId} view={view} openGit={openGit}>
          {render}
        </ShipChanges>
      ) : (
        render(null, status.state === 'ready' ? (status.value ?? undefined) : undefined)
      )}
      {dialog.element}
    </>
  );
}

function GitDetails({
  view,
  linked,
  status,
  open,
  begin,
  children,
}: {
  view: PullRequestView | null | undefined;
  linked: Linked | null;
  status: GitStatus | undefined;
  open: (target: DetailsTarget) => void;
  begin: ReturnType<typeof usePullRequestDialog>['begin'];
  children: ReactNode;
}) {
  const t = useTranslations('PullRequests');
  const details = useTranslations('SessionDetails');
  const branch = view?.branch ?? status?.head.branch;
  const summary = view?.kind === 'open' ? view.pr : view?.kind === 'none' ? view.previous : null;
  const reason =
    view?.kind === 'gh_missing'
      ? t('ghMissing')
      : view?.kind === 'gh_signed_out'
        ? t('ghSignedOut', { command: 'gh auth login' })
        : view?.kind === 'read_failed'
          ? t('readFailed')
          : null;
  const openGit = () => open({ panel: 'git' });
  const cut = Math.max(0, (branch?.length ?? 0) - 7);
  const opening =
    view?.kind === 'none' && (view.action === 'open' || view.action === 'push_and_open')
      ? view.action
      : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {branch ? (
        <Tooltip content={branch}>
          <Button
            variant="ghost"
            className="w-full justify-start"
            aria-label={branch}
            onClick={openGit}
          >
            <GitBranch aria-hidden />
            <span className="flex min-w-0 font-mono">
              <span className="truncate">{branch.slice(0, cut)}</span>
              <span data-branch-tail="" className="shrink-0">
                {branch.slice(cut)}
              </span>
            </span>
          </Button>
        </Tooltip>
      ) : null}
      {linked ? (
        <Button
          variant="ghost"
          className="h-auto w-full justify-start py-1 text-left"
          onClick={() => open(linked)}
        >
          <span className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-1">
              <GitPullRequest aria-hidden />#{linked.pr}
              {summary ? <span className="truncate">{summary.title}</span> : null}
            </span>
            {summary ? (
              <span className="flex flex-wrap gap-x-2 text-caption text-muted-foreground">
                <PullRequestFacts summary={summary} />
              </span>
            ) : null}
          </span>
        </Button>
      ) : null}
      {view?.kind === 'open' &&
      view.pr.headSha &&
      (view.reviewObservation?.stale ?? view.head !== view.pr.headSha) ? (
        <PullRequestHeadMark view={view} commitsShown />
      ) : null}
      {reason ? (
        <div role="alert" className="text-caption text-muted-foreground">
          {reason}{' '}
          {view?.kind === 'read_failed' ? (
            <Button variant="tertiary" onClick={readWorkspaceAgain}>
              {t('retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Button variant="ghost" className="w-full justify-start" onClick={openGit}>
        <FileDiff aria-hidden />
        {status
          ? details('changes', { count: status.entries.length, more: status.truncated ? '+' : '' })
          : t('work.openChanges')}
      </Button>
      {children}
      <div className="flex flex-wrap gap-1">
        {opening && view?.kind === 'none' ? (
          <Button
            variant="tertiary"
            onClick={() =>
              begin(opening, { branch: view.branch, base: view.base }, view.baseOptions)
            }
          >
            {t(opening === 'push_and_open' ? 'pushAndOpen' : 'open')}
          </Button>
        ) : null}
        {view?.kind === 'none' && view.action === 'sync' ? (
          <Button variant="tertiary" onClick={openGit}>
            {t('sync')}
          </Button>
        ) : null}
        {view?.kind === 'open' && view.push && !view.reviewObservation ? (
          <Button variant="tertiary" onClick={openGit}>
            {details('push')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
