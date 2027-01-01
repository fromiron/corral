import type { PaddockSetup, ParentMerge, WorktreeView } from '@corral/client';
import type { PullRequestView, TextAttachment } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  fontWeights,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import { ArrowLeft, BookOpen, Ellipsis, GitBranch } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { desktop } from '../desktop.tsx';
import { Checks, ReviewContent } from '../pages/changes/ReviewPage.tsx';
import { useBinding, WorkingCopyPanel } from '../pages/FilesViews.tsx';
import { useServices } from '../services.tsx';
import { useBriefAnchor } from './briefAnchor.ts';
import { CheckpointPanel } from './CheckpointPanel.tsx';
import type { AttachmentCapture } from './context/bridge.ts';
import { readWorkingCopy } from './folderReads.ts';
import { GitPanel } from './GitPanel.tsx';
import { PaddockSetupStatus, setupWord } from './PaddockSetupStatus.tsx';
import { PullRequestRow, useFetchLatest } from './PullRequestRow.tsx';
import type { ReviewSearch } from './panels/routes.ts';
import { ReviewSetup } from './ReviewSetup.tsx';
import type { ReviewOpening } from './runReview.ts';
import { readWorkspaceAgain, WORKSPACE_CHANGED } from './workspaceEvents.ts';

export type ChangesView = 'review' | 'git' | 'checkpoints' | 'checks';
type ReviewDisplay = 'brief' | 'evidence' | undefined;

interface CopyState {
  worktree: WorktreeView | null;
  /** `unknown` until the first read; `none` when the session has no working copy. */
  state: 'unknown' | 'none' | 'ready' | 'failed';
  failure?: Failed;
  /** The copy's current branch; null while unknown, detached or without a copy. */
  branch: string | null;
  merge: ParentMerge | null;
  pr: PullRequestView | null;
  gitFailure: Failed | null;
  mergeFailure: Failed | null;
}

interface Failed {
  cause: unknown;
}

const NOTHING_READ = {
  branch: null,
  merge: null,
  pr: null,
  worktree: null,
  gitFailure: null,
  mergeFailure: null,
} as const;

const WHOLE: ReviewSearch = {};

const failureOf = (cause: unknown): Failed => ({ cause });

/** Whether the session has a working copy, the branch it is on, and its merge into a parent. */
function useCopy(
  sessionId: string,
  parentSessionId: string | null,
  copyChanged: string | undefined,
  visible: boolean,
  briefed: boolean,
): CopyState & { reread: (remote?: boolean) => void } {
  const { workspaces, mode } = useServices();
  const gitRead = mode !== 'browser';
  const anchor = useBriefAnchor(sessionId);
  const [read, setRead] = useState<({ sessionId: string } & CopyState) | null>(() => {
    const worktree =
      visible && briefed && workspaces && anchor?.prepared?.worktree(workspaces, sessionId);
    return worktree ? { ...NOTHING_READ, sessionId, worktree, state: 'ready' } : null;
  });
  const firstCopy = useRef(read?.worktree);
  const [tick, setTick] = useState(0);
  const [remoteTick, setRemoteTick] = useState(0);
  const remoteSeen = useRef<string | null>(null);
  const settingUp = useRef(false);
  useEffect(() => {
    const changed = () => setTick((value) => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, changed);
    const poll = window.setInterval(() => {
      if (settingUp.current) changed();
    }, 2000);
    return () => {
      window.removeEventListener(WORKSPACE_CHANGED, changed);
      window.clearInterval(poll);
    };
  }, []);
  useEffect(() => {
    void tick;
    if (!workspaces || !visible) {
      remoteSeen.current = null;
      return;
    }
    const remoteKey = `${sessionId}|${copyChanged}|${remoteTick}`;
    const remote = remoteSeen.current !== remoteKey;
    remoteSeen.current = remoteKey;
    let live = true;
    let answered = false;
    void (async (): Promise<CopyState> => {
      let copy: Awaited<ReturnType<typeof workspaces.worktree>>;
      try {
        const initial = firstCopy.current;
        firstCopy.current = null;
        copy =
          initial?.sessionId === sessionId ? initial : await readWorkingCopy(workspaces, sessionId);
      } catch (cause) {
        return { state: 'failed', failure: failureOf(cause), ...NOTHING_READ };
      }
      if (!live || !copy || copy.missing) return { state: 'none', ...NOTHING_READ };
      setRead((previous) =>
        previous?.sessionId === sessionId &&
        previous.state === 'ready' &&
        previous.worktree?.copyGeneration === copy.copyGeneration
          ? previous
          : { ...NOTHING_READ, sessionId, worktree: copy, state: 'ready' },
      );
      const [status, merge, pr] = await Promise.all([
        gitRead
          ? workspaces.gitStatus({ kind: 'session', id: sessionId }).then(
              (value) => ({ value, failure: null }),
              (cause: unknown) => ({ value: null, failure: failureOf(cause) }),
            )
          : { value: null, failure: null },
        parentSessionId
          ? workspaces.parentMerge(sessionId).then(
              (value) => ({ value, failure: null }),
              (cause: unknown) => ({ value: null, failure: failureOf(cause) }),
            )
          : { value: null, failure: null },
        gitRead
          ? (async () => workspaces.pullRequest(sessionId, remote))().catch(
              (): PullRequestView => ({ kind: 'read_failed' }),
            )
          : null,
      ]);
      const head = status.value;
      return {
        state: 'ready',
        worktree: copy,
        branch:
          head?.target.kind === 'session' && head.target.copyGeneration === copy.copyGeneration
            ? head.head.branch
            : null,
        merge: merge.value,
        pr,
        gitFailure: status.failure,
        mergeFailure: merge.failure,
      };
    })().then((copy) => {
      if (!live) return;
      answered = true;
      settingUp.current = copy.worktree?.setup?.state === 'running';
      setRead((previous) => {
        const before = previous?.sessionId === sessionId ? previous : null;
        return {
          sessionId,
          ...copy,
          branch: copy.gitFailure === null ? copy.branch : (before?.branch ?? null),
          merge: copy.mergeFailure === null ? copy.merge : (before?.merge ?? null),
        };
      });
    });
    return () => {
      live = false;
      if (remote && !answered) remoteSeen.current = null;
    };
  }, [workspaces, gitRead, sessionId, parentSessionId, tick, remoteTick, copyChanged, visible]);
  // Without a workspace service there is nothing to prepare; the sub-views say so themselves.
  const reread = (remote = false) =>
    remote ? setRemoteTick((value) => value + 1) : setTick((value) => value + 1);
  if (!workspaces) return { state: 'ready', ...NOTHING_READ, reread };
  return read?.sessionId === sessionId
    ? { ...read, reread }
    : { state: 'unknown', ...NOTHING_READ, reread };
}

function ReviewWorktreeHead({
  session,
  setup,
  onChanged,
}: {
  session: WorkSession;
  setup: PaddockSetup | null;
  onChanged: () => void;
}) {
  const { binding } = useBinding(session.projectId);
  return (
    <ReviewSetup
      sessionId={session.sessionId}
      projectId={session.projectId}
      setup={setup}
      setupCommand={binding?.setupCommand}
      configShown
      onChanged={onChanged}
    />
  );
}

function ChecksView({
  session,
  runId,
  visible,
  onAttach,
  copy,
}: {
  session: WorkSession;
  onAttach?: ((attachment: TextAttachment, capture: AttachmentCapture) => void) | undefined;
  copy: CopyState['state'];
  runId?: string;
  visible: boolean;
}) {
  const { binding, failed } = useBinding(session.projectId);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion((value) => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, changed);
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed);
  }, []);
  return (
    <Checks
      sessionId={session.sessionId}
      runId={runId}
      visible={visible}
      projectId={session.projectId}
      binding={binding}
      folderFailed={failed}
      readFailureSaid={copy === 'failed' || (copy === 'none' && Boolean(failed))}
      changed={version}
      titled={false}
      {...(onAttach ? { onAttach } : {})}
    />
  );
}

export function SessionChangesPanel({
  session,
  checksRunId,
  reviewSearch,
  opening,
  requestedView,
  onReviewChange,
  onOpenWholeBrief,
  onViewChange,
  onSessionChange,
  onAttach,
  visible = true,
  copyChanged,
  mergeBranch,
}: {
  session: WorkSession;
  mergeBranch?: string | undefined;
  checksRunId?: string;
  /** False while the host keeps the tab mounted behind another one. */
  visible?: boolean;
  /** Changes whenever a run of the session starts or ends, which may change the copy. */
  copyChanged?: string | undefined;
  reviewSearch?: ReviewSearch | undefined;
  opening?: ReviewOpening | undefined;
  requestedView?: ChangesView | 'brief' | undefined;
  onReviewChange(search: ReviewSearch | undefined, display?: ReviewDisplay): void;
  onOpenWholeBrief?: () => void;
  onViewChange?: ((view: Exclude<ChangesView, 'review'>) => void) | undefined;
  onSessionChange?: () => void | Promise<void>;
  /** Puts a captured text (check output, fix request) into the session composer. */
  onAttach?: ((attachment: TextAttachment, capture: AttachmentCapture) => void) | undefined;
}) {
  const tr = useTranslations('Review');
  const tg = useTranslations('Git');
  const tp = useTranslations('Checkpoints');
  const tf = useTranslations('Files');
  const tb = useTranslations('ProofBrief');
  const tl = useTranslations('ReviewFiles');
  const failureText = useFailureText();
  const { workspaces, mode } = useServices();
  const demo = mode === 'browser';
  const briefed = requestedView === 'brief' && !reviewSearch;
  const copy = useCopy(
    session.sessionId,
    session.parentSessionId ?? null,
    copyChanged,
    visible,
    briefed,
  );
  const setup = copy.worktree?.setup ?? null;
  const parentLink =
    copy.merge?.branch && copy.merge.parentPaddock && copy.merge.commits ? (
      <Link
        to="/sessions/$sessionId"
        params={{ sessionId: copy.merge.parentSessionId }}
        search={{ panel: 'git', merge: copy.merge.branch }}
      />
    ) : null;
  const reviewing = reviewSearch !== undefined;
  const current = briefed ? WHOLE : reviewSearch;
  const recorded =
    current?.scope === 'run' &&
    opening &&
    'runId' in opening &&
    opening.sessionId === session.sessionId &&
    current.runId === opening.runId &&
    opening.evidence;
  const display: ReviewDisplay = briefed ? 'brief' : recorded ? 'evidence' : undefined;
  const [remembered, setRemembered] = useState({ search: current, display });
  const search = current ?? remembered.search ?? WHOLE;
  const entry =
    reviewing || briefed ? 'review' : requestedView === 'brief' ? null : (requestedView ?? null);
  const [view, setView] = useState<ChangesView | null>(entry);
  const [seen, setSeen] = useState(entry);
  let chosen = view;
  if (entry !== seen) {
    chosen = entry ?? (view === seen ? null : view);
    setSeen(entry);
    setView(chosen);
  }
  const shown: ChangesView =
    demo && (chosen === 'git' || chosen === 'checkpoints') ? 'review' : (chosen ?? 'review');
  if (
    shown === 'review' &&
    current &&
    (current !== remembered.search || display !== remembered.display)
  )
    setRemembered({ search: current, display });
  const [visited, setVisited] = useState<ReadonlySet<ChangesView>>(() => new Set([shown]));
  if (!visited.has(shown)) setVisited(new Set([...visited, shown]));
  const [rangeSlot, setRangeSlot] = useState<HTMLDivElement | null>(null);
  const [linkCopy, setLinkCopy] = useState<'copied' | 'failed' | null>(null);
  const [revealBranch, setRevealBranch] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [sourcePoints, setSourcePoints] = useState<boolean | null>(null);
  const [pointsOf, setPointsOf] = useState(session.sessionId);
  if (pointsOf !== session.sessionId) {
    setPointsOf(session.sessionId);
    setSourcePoints(null);
  }
  const onCopyChanged = () => {
    setRefreshTick((count) => count + 1);
    copy.reread(true);
  };
  const latestPr = useFetchLatest(session.sessionId, onCopyChanged);
  const childCopyChanged = refreshTick ? `${copyChanged ?? ''}\n${refreshTick}` : copyChanged;
  const choose = (next: ChangesView) => {
    setView(next);
    if (next === 'review') onReviewChange(search, remembered.display);
    else if (onViewChange) onViewChange(next);
    else if (reviewing) onReviewChange(undefined);
  };
  const branch = copy.branch && tf('branch', { branch: copy.branch });
  const ready = copy.state === 'ready';
  const readerAvailable =
    !demo &&
    ready &&
    (shown !== 'review' ||
      !search.scope ||
      search.scope === 'session' ||
      search.scope === 'review');
  const missing = copy.state === 'none';
  const failed = copy.state === 'failed';
  const titles = { git: tg('title'), checkpoints: tp('tab'), checks: tl('menuChecks') };
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col scroll-py-2 overflow-x-clip overflow-y-auto">
      <div className="@container flex min-h-11 shrink-0 items-center gap-x-1 gap-y-1.5 border-b border-border px-2 py-1.5">
        {shown === 'review' ? null : (
          <>
            <Button variant="ghost" onClick={() => choose('review')}>
              <ArrowLeft aria-hidden />
              {tl('back')}
            </Button>
            <h3
              data-testid="changes-view"
              className="m-0 min-w-0 truncate text-body"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {titles[shown]}
            </h3>
          </>
        )}
        <div
          ref={setRangeSlot}
          hidden={shown !== 'review' || !(ready || missing)}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1"
        />
        <div className="ml-auto flex shrink-0 items-center gap-1 self-start">
          {parentLink && shown !== 'git' ? (
            <Button variant="secondary" render={parentLink}>
              {tg('mergeIntoParent')}
            </Button>
          ) : null}
          <Menu>
            <Tooltip content={branch ? `${tr('more')} · ${branch}` : tr('more')}>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    className="@max-[18rem]:max-h-[44px] @max-[18rem]:max-w-[44px]"
                    aria-label={tr('more')}
                  />
                }
              >
                <Ellipsis aria-hidden />
              </MenuTrigger>
            </Tooltip>
            <MenuPopup align="end" className="min-w-56">
              {branch ? (
                <MenuGroup>
                  <MenuGroupLabel className="flex min-w-0 items-center gap-1">
                    <GitBranch size={12} aria-hidden className="shrink-0" />
                    <span className="sr-only">{branch}</span>
                    <span aria-hidden className="truncate font-mono">
                      {copy.branch}
                    </span>
                  </MenuGroupLabel>
                </MenuGroup>
              ) : null}
              {(demo ? (['checks'] as const) : (['git', 'checkpoints', 'checks'] as const)).map(
                (next) => (
                  <MenuItem key={next} disabled={shown === next} onClick={() => choose(next)}>
                    {next === 'checks' ? tl('menuChecks') : titles[next]}
                  </MenuItem>
                ),
              )}
              <MenuSeparator />
              <MenuItem
                disabled={!ready || !workspaces}
                title={tf('reviewedNote')}
                onClick={() =>
                  void workspaces
                    ?.markReviewed(session.sessionId)
                    .then(() => window.dispatchEvent(new Event(WORKSPACE_CHANGED)))
                }
              >
                {tf('markReviewed')}
              </MenuItem>
              {readerAvailable ? (
                <MenuItem
                  icon={BookOpen}
                  render={
                    <Link to="/review/$sessionId" params={{ sessionId: session.sessionId }} />
                  }
                >
                  {tb('readingView')}
                </MenuItem>
              ) : null}
              {readerAvailable && !desktop ? (
                <MenuItem
                  onClick={() => {
                    setLinkCopy(null);
                    const link = new URL(
                      `/review/${encodeURIComponent(session.sessionId)}`,
                      window.location.href,
                    ).href;
                    void (navigator.clipboard?.writeText(link) ?? Promise.reject()).then(
                      () => setLinkCopy('copied'),
                      () => setLinkCopy('failed'),
                    );
                  }}
                >
                  {tb('copyLink')}
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
          <span role="status" className="sr-only">
            {linkCopy === 'copied' ? tb('linkCopied') : ''}
          </span>
        </div>
      </div>
      {linkCopy === 'failed' ? (
        <p
          role="alert"
          className="m-0 shrink-0 border-b border-border px-3 py-2 text-caption text-destructive"
        >
          {tb('copyLinkFailed')}
        </p>
      ) : null}
      {setupWord(setup) || (session.reviewPrOrigin && ready) ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2 empty:hidden">
          {setupWord(setup) ? (
            <PaddockSetupStatus
              sessionId={session.sessionId}
              setup={setup}
              onChanged={() => copy.reread()}
            />
          ) : null}
          {session.reviewPrOrigin && ready ? (
            <ReviewWorktreeHead session={session} setup={setup} onChanged={() => copy.reread()} />
          ) : null}
        </div>
      ) : null}
      <PullRequestRow
        sessionId={session.sessionId}
        archived={Boolean(session.archivedAt)}
        view={copy.pr}
        copyGeneration={copy.worktree?.copyGeneration}
        review={session.reviewPrOrigin}
        onSync={() => {
          setRevealBranch((count) => count + 1);
          choose('git');
        }}
        latest={latestPr}
        onChanged={onCopyChanged}
      />
      {failed ? (
        <div className="flex shrink-0 flex-col items-start gap-2 p-3">
          <p role="alert" className="m-0 text-body text-destructive">
            {tf('copyReadFailed', { message: copy.failure ? failureText(copy.failure.cause) : '' })}
          </p>
          <Button variant="tertiary" onClick={readWorkspaceAgain}>
            {tf('retry')}
          </Button>
        </div>
      ) : null}
      {copy.gitFailure !== null || copy.mergeFailure !== null ? (
        <div className="flex shrink-0 flex-col items-start gap-2 p-3">
          <div role="alert" className="flex flex-col gap-1 text-body text-destructive">
            {copy.gitFailure !== null ? (
              <p className="m-0">
                {tf('gitReadFailed', { message: failureText(copy.gitFailure.cause) })}
              </p>
            ) : null}
            {copy.mergeFailure !== null ? (
              <p className="m-0">
                {tf('mergeReadFailed', { message: failureText(copy.mergeFailure.cause) })}
              </p>
            ) : null}
          </div>
          <Button variant="tertiary" onClick={readWorkspaceAgain}>
            {tf('retry')}
          </Button>
        </div>
      ) : null}
      {missing && (shown !== 'checkpoints' || sourcePoints === false) ? (
        <div className="shrink-0 p-3">
          <WorkingCopyPanel sessionId={session.sessionId} projectId={session.projectId} />
        </div>
      ) : null}
      <div
        data-view="review"
        hidden={shown !== 'review'}
        className="min-h-[min(18rem,100%)] flex-1 empty:min-h-0"
      >
        {visited.has('review') && (ready || missing || recorded) ? (
          <ReviewContent
            session={session}
            search={search}
            opening={opening}
            briefRequested={briefed}
            onOpenWholeBrief={onOpenWholeBrief}
            initialWorktree={briefed && visible && visited.size === 1 ? copy.worktree : null}
            onSearch={(patch) => onReviewChange({ ...search, ...patch })}
            rangeSlot={rangeSlot}
            onPrepareCopy={() => choose('git')}
            onSessionChange={onSessionChange}
            shown={visible && shown === 'review'}
            copyChanged={childCopyChanged}
            onAttach={onAttach}
            evidence={ready && visible && (!demo || briefed)}
            prRefresh={latestPr.offered && session.reviewPrOrigin ? latestPr : undefined}
            onOpenView={choose}
          />
        ) : null}
      </div>
      <div
        data-view="git"
        hidden={shown !== 'git'}
        className="min-h-[min(18rem,100%)] flex-1 overflow-auto"
      >
        {visited.has('git') ? (
          <div className="flex flex-col gap-4 p-3">
            {missing || failed ? null : (
              <WorkingCopyPanel
                sessionId={session.sessionId}
                projectId={session.projectId}
                reviewVariant="tertiary"
              />
            )}
            <GitPanel
              sessionId={session.sessionId}
              projectId={session.projectId}
              shown={visible && shown === 'git'}
              onRefresh={() => copy.reread(true)}
              paddockFailureSaid={copy.gitFailure !== null}
              revealBranch={revealBranch}
              {...(parentLink ? { parentLink } : {})}
              {...(mergeBranch ? { mergeBranch } : {})}
            />
          </div>
        ) : null}
      </div>
      <div
        data-view="checkpoints"
        hidden={shown !== 'checkpoints'}
        className="min-h-[min(18rem,100%)] flex-1 overflow-auto p-3"
      >
        {visited.has('checkpoints') ? (
          <CheckpointPanel
            key={session.sessionId}
            sessionId={session.sessionId}
            copy={!missing}
            onRead={setSourcePoints}
          />
        ) : null}
      </div>
      <div
        data-view="checks"
        hidden={shown !== 'checks'}
        className="min-h-[min(18rem,100%)] flex-1 scroll-py-2 overflow-auto p-3"
      >
        {visited.has('checks') ? (
          <ChecksView
            session={session}
            runId={checksRunId}
            visible={visible && shown === 'checks'}
            onAttach={onAttach}
            copy={copy.state}
          />
        ) : null}
      </div>
    </div>
  );
}
