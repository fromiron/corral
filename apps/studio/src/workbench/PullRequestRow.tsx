import type {
  PullRequestSummary,
  PullRequestView,
  PullRequestWakeEvent,
  ReviewPrOrigin,
} from '@corral/contracts';
import {
  Badge,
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
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { conflictCode, failureText } from './automation.ts';
import { PullRequestCommentWatch } from './PullRequestCommentWatch.tsx';
import {
  newId,
  type Opening,
  PushFailed,
  pushBranch,
  usePullRequestDialog,
} from './PullRequestDialog.tsx';
import { LineageRail, READ_TIME } from './PullRequestLineage.tsx';
import { PullRequestSettlement } from './PullRequestSettlement.tsx';
import { useGitHubTerminalLogin } from './pullRequestData.ts';
import { pullRepository } from './pullRequestSettlementData.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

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

function pinnedStaleLabel(
  stale: string,
  origin: ReviewPrOrigin,
  view: Extract<PullRequestView, { kind: 'open' }>,
  githubBase: string,
) {
  if (view.pr.headSha && view.pr.headSha !== origin.headSha)
    return `${stale} · ${shortTree(origin.headSha)} → ${shortTree(view.pr.headSha)}`;
  if (view.pr.baseRefName !== origin.baseRefName)
    return `${stale} · base ${origin.baseRefName} → ${view.pr.baseRefName}`;
  return `${stale} · base ${shortTree(origin.baseSha)} → ${shortTree(githubBase)}`;
}

export function PullRequestHeadMark({
  view,
  origin,
  commitsShown = false,
}: {
  view: Extract<PullRequestView, { kind: 'open' }>;
  origin?: ReviewPrOrigin | null | undefined;
  commitsShown?: boolean;
}) {
  const t = useTranslations('PullRequests');
  const format = useFormatter();
  const labels = useProvenanceLabels();
  const headSha = view.pr.headSha;
  if (!headSha) return null;
  const time = format.dateTime(new Date(view.observedAt), READ_TIME);
  const pinned = view.reviewObservation;
  if (pinned ? pinned.stale : view.head !== headSha)
    return (
      <Provenance
        provenance={{ kind: 'stale', recordedTree: headSha, currentTree: view.head }}
        labels={{
          ...labels,
          ...(pinned && origin
            ? { stale: pinnedStaleLabel(labels.stale, origin, view, pinned.baseSha) }
            : pinned
              ? { stale: `${labels.stale} · ${shortTree(view.head)} → ${shortTree(headSha)}` }
              : commitsShown
                ? { stale: `${labels.stale} · ${shortTree(headSha)} → ${shortTree(view.head)}` }
                : {}),
          staleDetail: (pr, local) =>
            pr === local ? t('head.observed', { time }) : t('head.stale', { pr, local, time }),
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

const BODY_STATE_MARKS = ['section_removed', 'body_write_denied', 'edited_listener'] as const;
type BodyStateMark = (typeof BODY_STATE_MARKS)[number];

function EvidenceBlockMark({ view }: { view: Extract<PullRequestView, { kind: 'open' }> }) {
  const t = useTranslations('PullRequests');
  const state = view.evidenceBlock?.state;
  if (!state || !BODY_STATE_MARKS.includes(state as BodyStateMark)) return null;
  return (
    <Badge
      data-evidence-block={state}
      className="border border-border"
      style={{ backgroundColor: 'transparent' }}
    >
      {t(`bodyState.${state as BodyStateMark}`)}
    </Badge>
  );
}

function AddEvidenceBlock({
  sessionId,
  number,
  onChanged,
}: {
  sessionId: string;
  number: number;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests');
  const { workspaces } = useServices();
  const [adding, setAdding] = useState(false);
  if (!workspaces?.addPullRequestEvidenceBlock) return null;
  const add = async () => {
    setAdding(true);
    try {
      await workspaces.addPullRequestEvidenceBlock?.(sessionId, number);
    } catch {
    } finally {
      setAdding(false);
      onChanged();
    }
  };
  return (
    <Button variant="ghost" disabled={adding} onClick={() => void add()}>
      {t('addEvidenceBlock')}
    </Button>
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

const FINAL_REFRESH_REFUSAL = 'Git refused checkout and the original review copy is intact';
const heldRefreshes = new Map<string, string>();
const inSessionStorage = <T,>(use: (storage: Storage) => T) => {
  try {
    return use(window.sessionStorage);
  } catch {
    return null;
  }
};
const pendingRefresh = (key: string) => {
  const operation =
    inSessionStorage((storage) => storage.getItem(key)) ??
    heldRefreshes.get(key) ??
    newId('review');
  heldRefreshes.set(key, operation);
  inSessionStorage((storage) => storage.setItem(key, operation));
  return operation;
};
const settleRefresh = (key: string, operationId: string) => {
  if (heldRefreshes.get(key) === operationId) heldRefreshes.delete(key);
  inSessionStorage((storage) => {
    if (storage.getItem(key) === operationId) storage.removeItem(key);
  });
};
const finallyRefused = (cause: unknown) =>
  conflictCode(cause) === 'REVISION_CONFLICT' && failureText(cause) === FINAL_REFRESH_REFUSAL;

export function useFetchLatest(sessionId: string, onChanged: () => void) {
  const t = useTranslations('PullRequests');
  const { automation, workspaceId } = useServices();
  const [fetching, setFetching] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const key = `corral:pr-review-refresh:${workspaceId ?? ''}:${sessionId}`;
  const fetchLatest = async () => {
    if (!automation) return;
    setFetching(true);
    setFailure(null);
    const operationId = pendingRefresh(key);
    try {
      await automation.refreshPrReviewSession(sessionId, { operationId });
      settleRefresh(key, operationId);
      readWorkspaceAgain();
      onChanged();
    } catch (cause) {
      if (finallyRefused(cause)) settleRefresh(key, operationId);
      setFailure(
        conflictCode(cause) === 'REVISION_CONFLICT' && failureText(cause).includes('local changes')
          ? t('fetchUncommitted')
          : t('fetchFailed', { message: failureText(cause) }),
      );
    } finally {
      setFetching(false);
    }
  };
  return { fetching, failure, fetchLatest, offered: Boolean(automation) };
}

export function PullRequestRow({
  sessionId,
  archived = false,
  copyGeneration,
  view,
  review,
  onSync,
  latest,
  onChanged,
}: {
  sessionId: string;
  archived?: boolean;
  copyGeneration?: number | undefined;
  view: PullRequestView | null;
  review?: ReviewPrOrigin | null | undefined;
  onSync(): void;
  latest: ReturnType<typeof useFetchLatest>;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests');
  const { workspaces, terminals } = useServices();
  const navigate = useNavigate();
  const openLogin = useGitHubTerminalLogin(sessionId);
  const dialog = usePullRequestDialog(sessionId, onChanged);
  const [pushing, setPushing] = useState(false);
  const [pushOperation, setPushOperation] = useState(() => newId('git'));
  if (!view || view.kind === 'hidden' || !workspaces) return null;
  const own = !review;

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
  const repository = summary ? pullRepository(summary.url, summary.number) : null;
  const openPr = (pr: number) => {
    if (repository)
      void navigate({
        to: '/sessions/$sessionId',
        params: { sessionId },
        search: { panel: 'pr', repository, pr },
      });
  };
  const wakes = view.kind === 'open' || view.kind === 'none' ? view.wakes : [];
  return (
    <div
      data-pull-request-row=""
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-caption text-muted-foreground"
    >
      <span className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-3 gap-y-1">
        {view.kind === 'gh_missing' ? t('ghMissing') : null}
        {view.kind === 'gh_signed_out' ? (
          <>
            <span>{t('ghSignedOut', { command: 'gh auth login' })}</span>
            {terminals ? (
              <Button variant="ghost" onClick={() => void openLogin()}>
                {t('terminalLogin')}
              </Button>
            ) : null}
          </>
        ) : null}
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
              {repository ? (
                <Button variant="ghost" size="compact" onClick={() => openPr(summary.number)}>
                  {t('number', { number: summary.number })}
                </Button>
              ) : (
                t('number', { number: summary.number })
              )}
            </span>
            <PullRequestFacts summary={summary} />
          </>
        ) : null}
        {view.kind === 'open' ? <PullRequestHeadMark view={view} origin={review} /> : null}
        {own && view.kind === 'open' ? <EvidenceBlockMark view={view} /> : null}
      </span>
      <span
        data-pull-request-actions=""
        className="ml-auto inline-flex max-w-full flex-wrap items-center gap-3 empty:hidden"
      >
        {latest.offered && view.kind === 'open' && review && view.reviewObservation?.stale ? (
          <Button
            variant="primary"
            disabled={latest.fetching}
            onClick={() => void latest.fetchLatest()}
          >
            {t('fetchLatest')}
          </Button>
        ) : null}
        {own && view.kind === 'open' && view.push ? (
          <Button variant="tertiary" disabled={pushing} onClick={() => void push()}>
            {t('push')}
          </Button>
        ) : null}
        {own &&
        ((view.kind === 'none' && view.action === 'sync') ||
          (view.kind === 'open' && view.sync)) ? (
          <Button variant="tertiary" onClick={onSync}>
            {t('sync')}
          </Button>
        ) : null}
        {own &&
        view.kind === 'none' &&
        (view.action === 'push_and_open' || view.action === 'open') ? (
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
        {own && view.kind === 'open' && view.evidenceBlock?.state === 'no_markers' ? (
          <AddEvidenceBlock sessionId={sessionId} number={view.pr.number} onChanged={onChanged} />
        ) : null}
        {own && summary && workspaces.pullRequestWatch ? (
          <PullRequestCommentWatch
            key={JSON.stringify([sessionId, summary.number, summary.url])}
            sessionId={sessionId}
            pr={summary}
            archived={archived}
            onChanged={onChanged}
          />
        ) : null}
        {own ? <PullRequestWakeLog wakes={wakes} /> : null}
        {own && summary ? (
          <PullRequestSettlement
            sessionId={sessionId}
            view={view}
            copyGeneration={copyGeneration}
            onChanged={onChanged}
          />
        ) : null}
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
      {review && latest.failure ? (
        <p role="alert" className="m-0 basis-full text-destructive">
          {latest.failure}
        </p>
      ) : null}
      {own && (view.kind === 'open' || view.kind === 'none') && view.lineage ? (
        <LineageRail lineage={view.lineage} onOpen={repository ? openPr : undefined} />
      ) : null}
      {dialog.element}
    </div>
  );
}
