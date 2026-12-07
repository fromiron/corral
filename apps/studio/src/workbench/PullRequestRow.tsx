import type { PullRequestSummary, PullRequestView, PullRequestWakeEvent } from '@corral/contracts';
import {
  Button,
  fontWeights,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Provenance,
  shortTree,
  Tooltip,
  useProvenanceLabels,
} from '@corral/react/components';
import { ExternalLink, GitPullRequest } from '@corral/react/icons';
import { useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import {
  newId,
  type Opening,
  PushFailed,
  pushBranch,
  usePullRequestDialog,
} from './PullRequestDialog.tsx';
import { LineageRail, READ_TIME } from './PullRequestLineage.tsx';

const TODAY_TIME = { timeStyle: 'short' } as const;

export function PullRequestFacts({ summary }: { summary: PullRequestSummary }) {
  const t = useTranslations('PullRequests');
  return (
    <>
      <span>
        {t(summary.isDraft && summary.state === 'open' ? 'state.draft' : `state.${summary.state}`)}
      </span>
      {summary.state === 'open' && summary.checks ? (
        <span className={summary.checks.failed ? 'text-danger' : undefined}>
          {summary.checks.failed
            ? t('checksFailed', { count: summary.checks.failed })
            : summary.checks.pending
              ? t('checksPending')
              : t('checksPassed')}
        </span>
      ) : null}
      {summary.state === 'open' && summary.review ? (
        <span>{t(`review.${summary.review}`)}</span>
      ) : null}
      {summary.state === 'open' && summary.conflicting ? (
        <span className="text-danger">{t('conflicting')}</span>
      ) : null}
    </>
  );
}

export function PullRequestHeadMark({
  view,
  commitsShown = false,
}: {
  view: Extract<PullRequestView, { kind: 'open' }>;
  commitsShown?: boolean;
}) {
  const t = useTranslations('PullRequests');
  const format = useFormatter();
  const labels = useProvenanceLabels();
  const headSha = view.pr.headSha;
  if (!headSha) return null;
  const time = format.dateTime(new Date(view.observedAt), READ_TIME);
  if (view.head !== headSha)
    return (
      <Provenance
        provenance={{ kind: 'stale', recordedTree: headSha, currentTree: view.head }}
        labels={{
          ...labels,
          ...(commitsShown
            ? { stale: `${labels.stale} · ${shortTree(headSha)} → ${shortTree(view.head)}` }
            : {}),
          staleDetail: (pr, local) => t('head.stale', { pr, local, time }),
        }}
      />
    );
  const read = t('head.observed', { time });
  return (
    <Tooltip content={read}>
      <span className="inline-flex">
        <Provenance provenance={{ kind: 'observed', tree: headSha }} labels={labels} />
        <span className="sr-only">{read}</span>
      </span>
    </Tooltip>
  );
}

function PullRequestWakeLog({ wakes }: { wakes: readonly PullRequestWakeEvent[] }) {
  return wakes.length ? <WakeLogPopover wakes={wakes} /> : null;
}

function WakeLogPopover({ wakes }: { wakes: readonly PullRequestWakeEvent[] }) {
  const t = useTranslations('PullRequests');
  const format = useFormatter();
  const today = useNow().toDateString();
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" />}>
        {t('wakes.button', { count: wakes.length })}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="none">
        <ol
          aria-label={t('wakes.title')}
          className="m-0 flex max-h-80 list-none flex-col divide-y divide-border overflow-y-auto p-0"
        >
          {wakes.map((wake) => (
            <li
              key={`${wake.at}:${wake.outcome}:${wake.reason}:${wake.headSha}`}
              data-wake-event={`${wake.outcome}:${wake.reason}`}
              className="flex flex-col gap-y-1.5 px-3 py-2 text-caption text-muted-foreground"
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-foreground">
                  <span style={{ fontVariationSettings: fontWeights.semibold }}>
                    {t(`wakes.outcome.${wake.outcome}`)}
                  </span>
                  {wake.reason === 'new_change' && wake.changes.length
                    ? null
                    : ` · ${t(`wakes.reason.${wake.reason}`)}`}
                </span>
                <time dateTime={wake.at} className="shrink-0 tabular-nums">
                  {format.dateTime(
                    new Date(wake.at),
                    new Date(wake.at).toDateString() === today ? TODAY_TIME : READ_TIME,
                  )}
                </time>
              </span>
              <span className="font-mono">
                {wake.nextHeadSha
                  ? `${shortTree(wake.headSha)} → ${shortTree(wake.nextHeadSha)}`
                  : shortTree(wake.headSha)}
              </span>
              {wake.changes.length ? (
                <span>
                  {wake.changes
                    .map((change) =>
                      change === 'conflicting'
                        ? t('conflicting')
                        : wake.checks.length
                          ? t('wakes.failed', { checks: wake.checks.join(', ') })
                          : t('checksFailed', { count: 1 }),
                    )
                    .join(' · ')}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      </PopoverPopup>
    </Popover>
  );
}

export function PullRequestRow({
  sessionId,
  view,
  onSync,
  onChanged,
}: {
  sessionId: string;
  view: PullRequestView | null;
  onSync(): void;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests');
  const { workspaces } = useServices();
  const dialog = usePullRequestDialog(sessionId, onChanged);
  const [pushing, setPushing] = useState(false);
  const [pushOperation, setPushOperation] = useState(() => newId('git'));
  if (!view || view.kind === 'hidden' || !workspaces) return null;

  const push = async () => {
    if (view.kind !== 'open' || pushing) return;
    setPushing(true);
    try {
      await pushBranch(workspaces, sessionId, view.branch, pushOperation);
      setPushOperation(newId('git'));
    } catch (failure) {
      if (failure instanceof PushFailed) setPushOperation(newId('git'));
    } finally {
      setPushing(false);
      onChanged();
    }
  };

  const summary = view.kind === 'open' ? view.pr : view.kind === 'none' ? view.previous : null;
  const wakes = view.kind === 'open' || view.kind === 'none' ? view.wakes : [];
  return (
    <div
      data-pull-request-row=""
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-caption text-muted-foreground"
    >
      <span className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-3 gap-y-1">
        {view.kind === 'gh_missing' ? t('ghMissing') : null}
        {view.kind === 'gh_signed_out' ? t('ghSignedOut', { command: 'gh auth login' }) : null}
        {view.kind === 'read_failed' ? (
          <>
            <span>{t('readFailed')}</span>
            <Button variant="ghost" onClick={onChanged}>
              {t('retry')}
            </Button>
          </>
        ) : null}
        {summary ? (
          <>
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <GitPullRequest size={14} aria-hidden className="shrink-0" />
              {t('number', { number: summary.number })}
            </span>
            <PullRequestFacts summary={summary} />
          </>
        ) : null}
        {view.kind === 'open' ? <PullRequestHeadMark view={view} /> : null}
      </span>
      <span
        data-pull-request-actions=""
        className="ml-auto inline-flex shrink-0 items-center gap-3 empty:hidden"
      >
        {view.kind === 'open' && view.push ? (
          <Button variant="tertiary" disabled={pushing} onClick={() => void push()}>
            {t('push')}
          </Button>
        ) : null}
        {view.kind === 'none' && view.action === 'sync' ? (
          <Button variant="tertiary" onClick={onSync}>
            {t('sync')}
          </Button>
        ) : null}
        {view.kind === 'none' && (view.action === 'push_and_open' || view.action === 'open') ? (
          <Button
            variant="tertiary"
            onClick={() =>
              dialog.begin(
                view.action as Opening,
                { branch: view.branch, base: view.base },
                view.baseOptions,
              )
            }
          >
            {t(view.action === 'push_and_open' ? 'pushAndOpen' : 'open')}
          </Button>
        ) : null}
        <PullRequestWakeLog wakes={wakes} />
        {summary ? (
          <a
            href={summary.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground"
          >
            {t('viewOnGitHub')}
            <ExternalLink size={12} aria-hidden />
          </a>
        ) : null}
      </span>
      {(view.kind === 'open' || view.kind === 'none') && view.lineage ? (
        <LineageRail lineage={view.lineage} />
      ) : null}
      {dialog.element}
    </div>
  );
}
