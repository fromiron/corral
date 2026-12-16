import type { PullRequestDetail, PullRequestView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  Badge,
  Button,
  CopyTextButton,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  shortTree,
} from '@corral/react/components';
import { Ellipsis, RefreshCw } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { useFormatter, useTranslations } from 'use-intl';
import { LineageRail, READ_TIME } from '../PullRequestLineage.tsx';
import { useFetchLatest } from '../PullRequestRow.tsx';
import { PullRequestSettlement } from '../PullRequestSettlement.tsx';
import type { Comparison } from './comparison.ts';
import { PullRequestChecksPopover } from './PullRequestChecksPopover.tsx';

export function PullRequestPanelHeader({
  detail,
  session,
  context,
  reload,
  onReviewRefresh,
}: {
  detail: PullRequestDetail;
  session: WorkSession;
  context: Comparison;
  reload: () => void;
  onReviewRefresh: () => void;
}) {
  const { repository, number, pr, author, updatedAt, comparison } = detail;
  const { identity, mergeTarget, deleteTarget, review, moved } = context;
  const { sessionId } = session;
  const navigate = useNavigate();
  const latest = useFetchLatest(sessionId, onReviewRefresh);
  const t = useTranslations('PrPanel'),
    p = useTranslations('PullRequests');
  const format = useFormatter();
  const state = pr.isDraft && pr.state === 'open' ? 'draft' : pr.state;
  const stateColors = { draft: 'gray', open: 'green', merged: 'violet', closed: 'red' } as const;
  const base = {
    branch: pr.headRefName,
    base: pr.baseRefName,
    observedAt: detail.observedAt,
    head: detail.headSha,
    wakes: [],
  };
  const view: PullRequestView =
    pr.state === 'open'
      ? { ...base, kind: 'open', pr, push: false, mergeTarget }
      : { ...base, kind: 'none', previous: pr, action: null, deleteTarget };
  const url = `https://github.com/${repository}/pull/${number}`;
  const pair = (trees: typeof comparison.local) =>
    trees ? `${shortTree(trees.baseTree)} → ${shortTree(trees.headTree)}` : '—';
  return (
    <header className="flex min-w-0 flex-col gap-1 pb-2 text-caption [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="focus-ring min-w-0 rounded-lg text-emphasis hover:underline"
        >
          {repository} #{number}
        </a>
        <Badge color={stateColors[state]}>{p(`state.${state}`)}</Badge>
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-1">
          {identity && (mergeTarget || deleteTarget) ? (
            <PullRequestSettlement
              sessionId={sessionId}
              view={view}
              copyGeneration={identity.copyGeneration}
              onChanged={reload}
              hideCopy
            />
          ) : null}
          <Button size="icon" variant="ghost" aria-label={t('reload')} onClick={reload}>
            <RefreshCw aria-hidden size={14} />
          </Button>
          <Popover>
            <PopoverTrigger render={<Button size="icon" variant="ghost" aria-label={t('more')} />}>
              <Ellipsis aria-hidden />
            </PopoverTrigger>
            <PopoverPopup align="end" className="flex items-center gap-2">
              <CopyTextButton text={url} label={p('settlement.copy')} />
              <code>gh pr checkout {number}</code>
              <CopyTextButton text={`gh pr checkout ${number}`} label={t('copyCheckout')} />
            </PopoverPopup>
          </Popover>
        </div>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <strong className="min-w-0 text-body">{pr.title}</strong>
        <span className="text-muted-foreground">
          {author ? '@' + author + ' · ' : null}
          <time dateTime={updatedAt}>{format.dateTime(new Date(updatedAt), READ_TIME)}</time>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
        <code className="min-w-0">
          {pr.baseRefName} ← {pr.headRefName}
        </code>
        <span>
          {t('files', { count: detail.changedFiles, total: format.number(detail.changedFiles) })}
        </span>
        <span className="text-success">+{format.number(detail.additions)}</span>
        <span className="text-destructive">−{format.number(detail.deletions)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 tabular-nums">
        <PullRequestChecksPopover detail={detail} />
        {context.matched ? (
          <Badge variant="dot">{t('observed', { sha: shortTree(detail.headSha) })}</Badge>
        ) : null}
      </div>
      {context.linked && !context.matched ? (
        <div className="flex flex-wrap items-center gap-1 text-warning">
          <strong>{t(comparison.status === 'unavailable' ? 'unavailable' : 'stale')}</strong>
          {review && moved ? (
            <span>
              {review.headSha !== detail.headSha
                ? `${shortTree(review.headSha)} → ${shortTree(detail.headSha)}`
                : review.baseRefName !== pr.baseRefName
                  ? `base ${review.baseRefName} → ${pr.baseRefName}`
                  : review.headRefName !== pr.headRefName
                    ? `${review.headRefName} → ${pr.headRefName}`
                    : `base ${shortTree(review.baseSha)} → ${shortTree(detail.baseSha)}`}
            </span>
          ) : (
            <>
              <span>{t('mismatch')}</span>
              <code>
                {t('local')} {pair(comparison.local)} · PR {pair(comparison.remote)}
              </code>
            </>
          )}
          {review && moved && latest.offered ? (
            <Button
              variant="tertiary"
              disabled={latest.fetching}
              onClick={() => void latest.fetchLatest()}
            >
              {p('fetchLatest')}
            </Button>
          ) : null}
          {latest.failure ? <span role="alert">{latest.failure}</span> : null}
        </div>
      ) : null}
      {detail.lineage ? (
        <LineageRail
          lineage={detail.lineage}
          onOpen={(pr) =>
            void navigate({
              to: '/sessions/$sessionId',
              params: { sessionId },
              search: { panel: 'pr', repository, pr },
            })
          }
        />
      ) : null}
    </header>
  );
}
