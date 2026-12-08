import type {
  ProjectPullRequestFilter,
  ProjectPullRequestItem,
  ProjectPullRequestList,
} from '@corral/contracts';
import { Badge, Button, cn, EmptyState, Select, Tooltip, useSize } from '@corral/react/components';
import { ExternalLink } from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { READ_TIME } from '../../workbench/PullRequestLineage.tsx';
import { openPrReview, prReviewFailure } from '../../workbench/prReview.ts';
import { useReading } from '../../workbench/reading.ts';
import { useRemembered } from '../Workbench.tsx';

const FILTERS: ProjectPullRequestFilter[] = ['all', 'review_requested', 'mine'];
const TODAY_TIME = { timeStyle: 'short' } as const;
const OUTLINE = { className: 'border border-border', style: { backgroundColor: 'transparent' } };
const rowInline = (variant: string) => (variant === 'compact' ? 'px-1.5' : 'px-2');
const STRETCHED_ROW =
  'relative overflow-hidden rounded-lg transition-colors hover:bg-hover has-[[data-row-target]:focus-visible]:outline-2 has-[[data-row-target]:focus-visible]:outline-solid has-[[data-row-target]:focus-visible]:-outline-offset-2 has-[[data-row-target]:focus-visible]:outline-[color:var(--focus-ring)]';
const ROW_TARGET =
  "after:absolute after:-inset-[100vmax] after:content-[''] focus-visible:outline-0";
const ABOVE_ROW = 'relative z-10';

export function ProjectPullRequests({ projectId }: { projectId: string }) {
  const t = useTranslations('PullRequests.list');
  const tw = useTranslations('Workspace.environment');
  const tl = useTranslations('PullRequests.lineage');
  const { automation } = useServices();
  const format = useFormatter();
  const size = useSize();
  const today = useNow().toDateString();
  const [saved, setFilter] = useRemembered<ProjectPullRequestFilter>(
    `corral:project-pr-filter:${projectId}`,
    'all',
  );
  const filter = FILTERS.includes(saved) ? saved : 'all';
  const [round, setRound] = useState(0);
  const read = useReading(`project-prs:${projectId}:${filter}`, String(round), () =>
    automation
      ? automation.listProjectPullRequests(projectId, filter)
      : Promise.reject(new Error('no server')),
  );
  const list = read.value;
  const observation: Extract<ProjectPullRequestList, { kind: 'ready' }> | null =
    list?.kind === 'ready' ? list : (list?.lastObserved ?? null);
  const notice =
    list && list.kind !== 'ready' ? list.kind : read.state === 'failed' ? 'read_failed' : null;
  const noticeText =
    notice === 'gh_missing'
      ? t('ghMissing')
      : notice === 'gh_signed_out'
        ? t.rich('ghSignedOut', {
            command: 'gh auth login',
            code: (chunks) => <code>{chunks}</code>,
          })
        : notice
          ? t('readFailed')
          : null;
  const observedAt = observation ? new Date(observation.observedAt) : null;
  return (
    <section aria-label={t('label')} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          variant="chip"
          label={t('filterLabel')}
          value={filter}
          onValueChange={setFilter}
          options={FILTERS.map((value) => ({ value, label: t(`filter.${value}`) }))}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {observedAt && observation ? (
            <time dateTime={observation.observedAt} className="text-caption text-muted-foreground">
              {t('observed', {
                time: format.dateTime(
                  observedAt,
                  observedAt.toDateString() === today ? TODAY_TIME : READ_TIME,
                ),
              })}
            </time>
          ) : null}
          {observation?.truncated ? (
            <Badge size="compact" {...OUTLINE}>
              {tl('status.truncated')}
            </Badge>
          ) : null}
          <Button
            variant="tertiary"
            size="compact"
            disabled={read.state === 'loading'}
            onClick={() => setRound((value) => value + 1)}
          >
            {t('refresh')}
          </Button>
        </div>
      </div>
      {!list && read.state === 'loading' ? (
        <p role="status" className="text-body text-muted-foreground">
          {tw('loading')}
        </p>
      ) : noticeText && !observation ? (
        <EmptyState title={noticeText} />
      ) : (
        <>
          {noticeText ? (
            <p
              role="alert"
              className={cn(
                'text-caption',
                notice === 'read_failed' ? 'text-destructive' : 'text-muted-foreground',
                rowInline(size.variant),
              )}
            >
              {noticeText}
            </p>
          ) : null}
          {observation && observation.items.length === 0 ? (
            <EmptyState title={t(`empty.${filter}`)} />
          ) : observation ? (
            <ul className="flex flex-col sm:grid sm:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto_auto] sm:gap-x-3">
              {observation.items.map((item) => (
                <PullRequestListRow key={item.number} projectId={projectId} item={item} />
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

function PullRequestListRow({
  projectId,
  item,
}: {
  projectId: string;
  item: ProjectPullRequestItem;
}) {
  const t = useTranslations('PullRequests');
  const tl = useTranslations('PullRequests.list');
  const palette = useTranslations('CommandPalette');
  const { automation } = useServices();
  const navigate = useNavigate();
  const size = useSize();
  const described = useId();
  const [opening, setOpening] = useState<{ failure: string | null } | null>(null);
  const openReview = async () => {
    if (!automation) return;
    setOpening({ failure: null });
    try {
      await openPrReview(automation, navigate, projectId, item.number);
    } catch (failure) {
      setOpening({ failure: prReviewFailure(failure, item.number, palette) });
    }
  };
  const checks = item.checks;
  return (
    <li className="sm:col-span-full sm:grid sm:grid-cols-subgrid">
      <div
        data-pull-request-number={item.number}
        className={cn(
          'flex flex-col gap-0.5 sm:col-span-full sm:grid sm:grid-cols-subgrid sm:items-center sm:gap-3',
          rowInline(size.variant),
          size.variant === 'compact' ? 'min-h-7 py-1' : 'min-h-9 py-1.5',
          !item.isFork && STRETCHED_ROW,
        )}
      >
        <div className="flex min-w-0 items-baseline gap-2 sm:contents">
          <span className="shrink-0 text-muted-foreground tabular-nums">#{item.number}</span>
          <span className="flex min-w-0 items-center gap-2">
            <span title={item.title} className="line-clamp-2 min-w-0 text-foreground sm:truncate">
              {item.title}
            </span>
            {item.isDraft ? (
              <Badge size="compact" className={cn('shrink-0', ABOVE_ROW)}>
                {t('state.draft')}
              </Badge>
            ) : null}
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:contents">
          <span className="min-w-0 truncate text-caption text-muted-foreground empty:hidden sm:empty:block">
            {item.author}
          </span>
          <span className="flex empty:hidden sm:empty:flex">
            {checks ? (
              <Badge
                variant="dot"
                size="compact"
                color={checks.failed ? 'red' : checks.pending ? 'amber' : 'green'}
                className={ABOVE_ROW}
              >
                {checks.failed
                  ? t('checksFailed', { count: checks.failed })
                  : checks.pending
                    ? t('checksPending')
                    : t('checksPassed')}
              </Badge>
            ) : null}
          </span>
          <span className="flex empty:hidden sm:empty:flex">
            {item.reviewDecision ? (
              <Badge
                variant="dot"
                size="compact"
                className={ABOVE_ROW}
                color={
                  item.reviewDecision === 'approved'
                    ? 'green'
                    : item.reviewDecision === 'changes_requested'
                      ? 'red'
                      : 'gray'
                }
              >
                {t(`review.${item.reviewDecision}`)}
              </Badge>
            ) : null}
          </span>
          <div className="ml-auto flex min-h-7 items-center justify-end gap-2 sm:ml-0">
            {item.isFork ? (
              <>
                <Tooltip content={tl('forkDetail')}>
                  <Badge size="compact" {...OUTLINE}>
                    {tl('fork')}
                  </Badge>
                </Tooltip>
                <span id={described} className="sr-only">
                  {tl('forkDetail')}
                </span>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-describedby={described}
                  className="inline-flex items-center gap-1 whitespace-nowrap text-caption text-muted-foreground hover:text-foreground"
                >
                  {t('viewOnGitHub')}
                  <ExternalLink size={12} aria-hidden />
                </a>
              </>
            ) : item.linkedSession ? (
              <Button
                variant="tertiary"
                size="compact"
                data-row-target=""
                className={ROW_TARGET}
                title={item.linkedSession.title}
                aria-label={tl('openSession', {
                  title: item.linkedSession.title,
                })}
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId: item.linkedSession.sessionId }}
                  />
                }
              >
                <span className="block max-w-40 truncate sm:max-w-48">
                  {item.linkedSession.title}
                </span>
              </Button>
            ) : (
              <Button
                variant="tertiary"
                size="compact"
                data-row-target=""
                className={ROW_TARGET}
                disabled={opening !== null && opening.failure === null}
                onClick={() => void openReview()}
              >
                {tl('openReview')}
              </Button>
            )}
          </div>
        </div>
      </div>
      {opening?.failure ? (
        <p role="alert" className="col-span-full px-2 pb-1 text-caption text-destructive">
          {opening.failure}
        </p>
      ) : null}
    </li>
  );
}
