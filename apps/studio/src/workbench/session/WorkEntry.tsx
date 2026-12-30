import type { GitStatus, PullRequestView, ReviewPrOrigin } from '@corral/contracts';
import { Button, Tooltip } from '@corral/react/components';
import { FileDiff, GitBranch, GitPullRequest } from '@corral/react/icons';
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import type { BriefTarget } from '../briefAnchor.ts';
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
export function useSessionLinks(
  sessionId: string,
  version: string,
  origin?: ReviewPrOrigin | null,
  enabled = true,
) {
  const { workspaces } = useServices();
  const [attempt, retry] = useState(0);
  const read = useSessionPullRequest(
    enabled && workspaces?.pullRequestPassive ? sessionId : null,
    'passive',
    JSON.stringify([version, attempt]),
  );
  const view: PullRequestView | null | undefined =
    read.state === 'failed' ? { kind: 'read_failed' } : read.value;
  const summary = view?.kind === 'open' ? view.pr : view?.kind === 'none' ? view.previous : null;
  const repository = origin?.repository ?? (summary && pullRepository(summary.url, summary.number));
  const number = origin?.number ?? summary?.number;
  const linked: Linked | null =
    repository && number ? { panel: 'pr', repository, pr: number } : null;
  const checking = !origin && !!workspaces?.pullRequestPassive && read.state === 'loading';
  const failed =
    !origin &&
    !checking &&
    !!view &&
    (view.kind === 'read_failed' ||
      view.kind === 'gh_missing' ||
      view.kind === 'gh_signed_out' ||
      (!!summary && !linked));
  return { sessionId, view, linked, checking, failed, retry: () => retry((n) => n + 1) };
}

export type SessionLinks = ReturnType<typeof useSessionLinks>;
export type BriefAction = ReturnType<typeof useBriefAction>;

export function useBriefAction(
  { sessionId, linked, checking, failed, retry }: SessionLinks,
  shown: boolean,
  open: (where: DetailsTarget, target?: BriefTarget) => void,
) {
  const [pending, setPending] = useState<{
    sessionId: string;
    target?: BriefTarget | undefined;
    failed: boolean;
    from: Element | null;
  } | null>(null);
  const requested = shown && pending?.sessionId === sessionId ? pending : null;
  if (pending && !requested) setPending(null);
  const waiting = !!requested && !requested.failed;
  const go = (target?: BriefTarget, local = false) => {
    setPending(null);
    const where: DetailsTarget =
      linked && !local ? { ...linked, prView: 'brief' } : { panel: 'changes', brief: true };
    if (target) open(where, target);
    else open(where);
  };
  const resume = useEffectEvent(() => {
    if (!requested) return;
    const active = document.activeElement;
    if (
      requested.from !== document.body &&
      active &&
      active !== document.body &&
      active !== requested.from
    )
      return setPending(null);
    if (failed) setPending({ ...requested, failed: true });
    else go(requested.target);
  });
  useEffect(() => {
    if (waiting && !checking) resume();
  }, [waiting, checking]);
  const request = (target?: BriefTarget) => {
    if ((linked || checking || failed) && target && target !== 'guide' && 'prepared' in target)
      target = target.guide ? 'guide' : undefined;
    if (!checking && !failed) return go(target);
    setPending({ sessionId, target, failed, from: document.activeElement });
  };
  return {
    state: waiting ? 'checking' : failed ? 'failed' : 'idle',
    requested: !!requested,
    request,
    local: () => go(requested?.target, true),
    dismiss: () => setPending(null),
    open: () => {
      if (!waiting) request();
    },
    retry: () => {
      if (waiting) return;
      if (!failed) return request(requested?.target);
      setPending({
        sessionId,
        target: requested?.target,
        failed: false,
        from: document.activeElement,
      });
      retry();
    },
  } as const;
}

export function BriefFeedback({
  action,
  dismissible = false,
}: {
  action: BriefAction;
  dismissible?: boolean;
}) {
  const t = useTranslations('SessionDetails');
  const tf = useTranslations('Sessions');
  if (action.state === 'idle' || (dismissible && !action.requested)) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-caption"
      role={action.state === 'failed' ? 'alert' : 'status'}
    >
      {action.state === 'checking' ? (
        t('checkingPr')
      ) : (
        <>
          {t('linkFailed')}
          <Button variant="tertiary" onClick={action.retry}>
            {t('retryBrief')}
          </Button>
          <Button variant="tertiary" onClick={action.local}>
            {t('localBrief')}
          </Button>
        </>
      )}
      {dismissible ? (
        <Button variant="tertiary" onClick={action.dismiss}>
          {tf('cancel')}
        </Button>
      ) : null}
    </div>
  );
}

export function SessionWork({
  sessionId,
  version,
  links,
  active,
  shown,
  copy,
  open,
  children,
}: {
  sessionId: string;
  version: string;
  links: SessionLinks;
  active: boolean;
  shown: boolean;
  copy: boolean;
  open: (target: DetailsTarget) => void;
  children: (git: ReactNode, brief: BriefAction) => ReactNode;
}) {
  const { workspaces } = useServices();
  const { view, linked } = links;
  const brief = useBriefAction(links, shown, open);
  const dialog = usePullRequestDialog(sessionId, readWorkspaceAgain);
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
        <Button size="row" variant="ghost" className="w-full" onClick={() => open(linked)}>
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
