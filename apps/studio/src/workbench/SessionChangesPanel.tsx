import type { PaddockSetup, ParentMerge } from '@corral/client';
import type { PullRequestView, TextAttachment } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  Tooltip,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { Ellipsis, GitBranch } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Checks, ProofBriefPanel, ReviewContent } from '../pages/changes/ReviewPage.tsx';
import { useBinding, WorkingCopyPanel } from '../pages/FilesViews.tsx';
import { useServices } from '../services.tsx';
import { CheckpointPanel } from './CheckpointPanel.tsx';
import type { AttachmentCapture } from './context/bridge.ts';
import { GitPanel } from './GitPanel.tsx';
import { PaddockSetupStatus, setupWord } from './PaddockSetupStatus.tsx';
import { PullRequestRow, useFetchLatest } from './PullRequestRow.tsx';
import type { ReviewSearch } from './panels/routes.ts';
import { ReviewSetup } from './ReviewSetup.tsx';
import { readWorkspaceAgain, WORKSPACE_CHANGED } from './workspaceEvents.ts';

/** The Changes tab's sub-views. All but Checkpoints have addresses. */
export type ChangesView = 'brief' | 'review' | 'git' | 'checkpoints' | 'checks';

interface CopyState {
  copyGeneration?: number | undefined;
  /** `unknown` until the first read; `none` when the session has no working copy. */
  state: 'unknown' | 'none' | 'ready' | 'failed';
  failure?: Failed;
  /** The copy's current branch; null while unknown, detached or without a copy. */
  branch: string | null;
  merge: ParentMerge | null;
  pr: PullRequestView | null;
  setup: PaddockSetup | null;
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
  setup: null,
  gitFailure: null,
  mergeFailure: null,
} as const;

const failureOf = (cause: unknown): Failed => ({ cause });

/** Whether the session has a working copy, the branch it is on, and its merge into a parent. */
function useCopy(
  sessionId: string,
  parentSessionId: string | null,
  copyChanged: string | undefined,
  visible: boolean,
): CopyState & { reread: (remote?: boolean) => void } {
  const { workspaces } = useServices();
  const [read, setRead] = useState<({ sessionId: string } & CopyState) | null>(null);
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
        copy = await workspaces.worktree(sessionId);
      } catch (cause) {
        return { state: 'failed', failure: failureOf(cause), ...NOTHING_READ };
      }
      if (!copy || copy.missing) return { state: 'none', ...NOTHING_READ };
      const [status, merge, pr] = await Promise.all([
        workspaces.gitStatus({ kind: 'session', id: sessionId }).then(
          (value) => ({ value, failure: null }),
          (cause: unknown) => ({ value: null, failure: failureOf(cause) }),
        ),
        parentSessionId
          ? workspaces.parentMerge(sessionId).then(
              (value) => ({ value, failure: null }),
              (cause: unknown) => ({ value: null, failure: failureOf(cause) }),
            )
          : { value: null, failure: null },
        (async () => workspaces.pullRequest(sessionId, remote))().catch(
          (): PullRequestView => ({ kind: 'read_failed' }),
        ),
      ]);
      const head = status.value;
      return {
        state: 'ready',
        copyGeneration: copy.copyGeneration,
        branch:
          head?.target.kind === 'session' && head.target.copyGeneration === copy.copyGeneration
            ? head.head.branch
            : null,
        merge: merge.value,
        pr,
        setup: copy.setup,
        gitFailure: status.failure,
        mergeFailure: merge.failure,
      };
    })().then((copy) => {
      if (!live) return;
      answered = true;
      settingUp.current = copy.setup?.state === 'running';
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
  }, [workspaces, sessionId, parentSessionId, tick, remoteTick, copyChanged, visible]);
  // Without a workspace service there is nothing to prepare; the sub-views say so themselves.
  const reread = (remote = false) =>
    remote ? setRemoteTick((value) => value + 1) : setTick((value) => value + 1);
  if (!workspaces) return { state: 'ready', ...NOTHING_READ, reread };
  return read?.sessionId === sessionId
    ? {
        state: read.state,
        copyGeneration: read.copyGeneration,
        ...(read.failure === undefined ? {} : { failure: read.failure }),
        branch: read.branch,
        merge: read.merge,
        pr: read.pr,
        setup: read.setup,
        gitFailure: read.gitFailure,
        mergeFailure: read.mergeFailure,
        reread,
      }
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
  onAttach,
  copy,
}: {
  session: WorkSession;
  onAttach?: ((attachment: TextAttachment, capture: AttachmentCapture) => void) | undefined;
  copy: CopyState['state'];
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

/**
 * The Changes tab. One header row: the sub-views, the review's compare range and a menu that
 * names the copy's branch and holds "mark all read". With a worktree it opens on the Brief; Review (files, changes
 * and the decision area), Git, Checkpoints and Checks are the other sub-views. Each stays
 * mounted once opened, so moving between them keeps drafts, selections and reads. A session
 * without a working copy shows the copy's setup once, above whichever sub-view is open.
 */
export function SessionChangesPanel({
  session,
  reviewSearch,
  requestedView,
  onReviewChange,
  onViewChange,
  onSessionChange,
  onAttach,
  visible = true,
  copyChanged,
  mergeBranch,
}: {
  session: WorkSession;
  mergeBranch?: string | undefined;
  /** False while the host keeps the tab mounted behind another one. */
  visible?: boolean;
  /** Changes whenever a run of the session starts or ends, which may change the copy. */
  copyChanged?: string | undefined;
  /** The review's address; present while the address names the Review sub-view. */
  reviewSearch?: ReviewSearch | undefined;
  /** A sub-view the address names other than Review (Brief, Git or Checks). */
  requestedView?: ChangesView | undefined;
  onReviewChange(search: ReviewSearch | undefined): void;
  /** Moves the address to another sub-view; without it, leaving Review clears the review. */
  onViewChange?: ((view: Exclude<ChangesView, 'review'>) => void) | undefined;
  onSessionChange?: () => void | Promise<void>;
  /** Puts a captured text (check output, fix request) into the session composer. */
  onAttach?: ((attachment: TextAttachment, capture: AttachmentCapture) => void) | undefined;
}) {
  const tr = useTranslations('Review');
  const tg = useTranslations('Git');
  const tp = useTranslations('Checkpoints');
  const tk = useTranslations('Checks');
  const tf = useTranslations('Files');
  const tb = useTranslations('ProofBrief');
  const failureText = useFailureText();
  const { workspaces } = useServices();
  const copy = useCopy(session.sessionId, session.parentSessionId ?? null, copyChanged, visible);
  const parentLink =
    copy.merge?.branch && copy.merge.parentPaddock && copy.merge.commits ? (
      <Link
        to="/sessions/$sessionId"
        params={{ sessionId: copy.merge.parentSessionId }}
        search={{ panel: 'git', merge: copy.merge.branch }}
      />
    ) : null;
  const reviewing = reviewSearch !== undefined;
  const [remembered, setRemembered] = useState<ReviewSearch | undefined>(reviewSearch);
  if (reviewSearch && reviewSearch !== remembered) setRemembered(reviewSearch);
  const search = reviewSearch ?? remembered ?? {};
  // The address picks Brief, Review, Git or Checks. Without one the view opens on the Brief
  // (Review while there is no worktree), and leaving the sub-view the address picked returns
  // there, while a sub-view chosen here in the meantime stays.
  const entry: ChangesView | null = reviewing
    ? 'review'
    : requestedView === 'brief' || requestedView === 'checks' || requestedView === 'git'
      ? requestedView
      : null;
  const [view, setView] = useState<ChangesView | null>(entry);
  const [seen, setSeen] = useState(entry);
  let chosen = view;
  if (entry !== seen) {
    chosen = entry ?? (view === seen ? null : view);
    setSeen(entry);
    setView(chosen);
  }
  const shown: ChangesView = chosen ?? (copy.state === 'none' ? 'review' : 'brief');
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
    if (next === 'review') onReviewChange(search);
    else if (onViewChange) onViewChange(next);
    else if (reviewing) onReviewChange(undefined);
  };
  const branch = copy.branch && tf('branch', { branch: copy.branch });
  const ready = copy.state === 'ready';
  const missing = copy.state === 'none';
  const failed = copy.state === 'failed';
  return (
    <Tabs
      value={shown}
      onValueChange={(value) => choose(value as ChangesView)}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <div className="@container flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1.5 border-b border-border px-2 py-2 sm:gap-x-2 sm:px-3">
        <TabsList aria-label={tr('changesViews')} className={tabStripList}>
          <TabItem value="brief" label={tb('tab')} className={tabStripItem} />
          <TabItem value="review" label={tr('tabReview')} className={tabStripItem} />
          <TabItem value="git" label={tg('title')} className={tabStripItem} />
          <TabItem value="checkpoints" label={tp('tab')} className={tabStripItem} />
          <TabItem value="checks" label={tk('title')} className={tabStripItem} />
        </TabsList>
        <div
          ref={setRangeSlot}
          hidden={shown !== 'review' || !(ready || missing)}
          className="flex min-w-0 items-center"
        />
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {parentLink && shown !== 'git' ? (
            <Button variant="secondary" render={parentLink}>
              {tg('mergeIntoParent')}
            </Button>
          ) : null}
          <Menu>
            <Tooltip content={branch ? `${tr('more')} · ${branch}` : tr('more')}>
              <MenuTrigger render={<Button variant="ghost" size="icon" aria-label={tr('more')} />}>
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
              {/* The baseline always covers the whole current copy (#78 IA-07); the item names
                  it, and the longer note is its tooltip. */}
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
              <MenuItem
                disabled={!ready}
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
      {setupWord(copy.setup) || (session.reviewPrOrigin && ready) ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2 empty:hidden">
          {setupWord(copy.setup) ? (
            <PaddockSetupStatus
              sessionId={session.sessionId}
              setup={copy.setup}
              onChanged={() => copy.reread()}
            />
          ) : null}
          {session.reviewPrOrigin && ready ? (
            <ReviewWorktreeHead
              session={session}
              setup={copy.setup}
              onChanged={() => copy.reread()}
            />
          ) : null}
        </div>
      ) : null}
      <PullRequestRow
        sessionId={session.sessionId}
        archived={Boolean(session.archivedAt)}
        view={copy.pr}
        copyGeneration={copy.copyGeneration}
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
        // The copy's setup: the shared empty view, laid out as the sub-views lay out theirs.
        <div className="shrink-0 p-3">
          <WorkingCopyPanel sessionId={session.sessionId} projectId={session.projectId} />
        </div>
      ) : null}
      <TabPanel value="brief" keepMounted className="min-h-0 flex-1 overflow-auto">
        {visible && visited.has('brief') && ready ? (
          <ProofBriefPanel
            key={session.sessionId}
            session={session}
            shown={visible && shown === 'brief'}
            copyChanged={childCopyChanged}
            prRefresh={latestPr.offered && session.reviewPrOrigin ? latestPr : undefined}
          />
        ) : null}
      </TabPanel>
      <TabPanel value="review" keepMounted className="min-h-0 flex-1">
        {visited.has('review') && (ready || missing) ? (
          <ReviewContent
            session={session}
            search={search}
            onSearch={(patch) => onReviewChange({ ...search, ...patch })}
            rangeSlot={rangeSlot}
            onPrepareCopy={() => choose('git')}
            onSessionChange={onSessionChange}
            shown={visible && shown === 'review'}
            copyChanged={childCopyChanged}
            onAttach={onAttach}
          />
        ) : null}
      </TabPanel>
      <TabPanel value="git" keepMounted className="min-h-0 flex-1 overflow-auto">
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
      </TabPanel>
      <TabPanel value="checkpoints" keepMounted className="min-h-0 flex-1 overflow-auto p-3">
        {visited.has('checkpoints') ? (
          <CheckpointPanel
            key={session.sessionId}
            sessionId={session.sessionId}
            copy={!missing}
            onRead={setSourcePoints}
          />
        ) : null}
      </TabPanel>
      <TabPanel value="checks" keepMounted className="min-h-0 flex-1 overflow-auto p-3">
        {visited.has('checks') ? (
          <ChecksView session={session} onAttach={onAttach} copy={copy.state} />
        ) : null}
      </TabPanel>
    </Tabs>
  );
}
