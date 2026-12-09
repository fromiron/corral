import type {
  ChangeScopeQuery,
  ChangeSetView,
  FileOperationView,
  ReviewCommentView,
} from '@corral/client';
import {
  type CheckpointRestore,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
} from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { Button, cn, EmptyView, fontWeights, Select } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { changeGroups } from '../../workbench/changeGroups.ts';
import type { AttachmentCapture } from '../../workbench/context/bridge.ts';
import { uniqueFileOperations } from '../../workbench/fileReviewPresentation.ts';
import { HunkActions } from '../../workbench/HunkActions.tsx';
import type { HunkNavigation } from '../../workbench/HunkNavigator.tsx';
import { panelKey } from '../../workbench/panels/registry.ts';
import type { ReviewSearch } from '../../workbench/panels/routes.ts';
import { useReviewMarks } from '../../workbench/reviewMarks.ts';
import { reveal, reviewMoveFor, stepIndex } from '../../workbench/reviewNavigation.ts';
import { WORKSPACE_CHANGED } from '../../workbench/workspaceEvents.ts';
import { useBinding } from '../FilesViews.tsx';
import { WorkbenchLayout } from '../Workbench.tsx';
import { CommentsPanel } from './CommentsPanel.tsx';
import { type ComparisonJump, ComparisonSearch } from './ComparisonSearch.tsx';
import { DecisionPanel } from './DecisionPanel.tsx';
import { changeMark, FileDiff, FileList, foldedFile, ProvenanceMark } from './FileDiff.tsx';
import { LspProposals } from './LspProposals.tsx';

export { Checks } from '../../workbench/ChecksView.tsx';
export { ProofBrief, ProofBriefPanel } from './brief/ProofBrief.tsx';
export { CommentsPanel, DecisionPanel, FileDiff };

const semibold = { fontVariationSettings: fontWeights.semibold };
// The three columns sit side by side from an 880px review width (`@min-[880px]/review`).
const THREE_COLUMNS = 880;

function useThreeColumns(element: HTMLElement | null) {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWide(entry.contentRect.width >= THREE_COLUMNS);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return wide;
}

type ReviewScope = ChangeScopeQuery;

const scopeFromSearch = (search: { scope?: string; runId?: string }): ReviewScope =>
  search.scope === 'run' && search.runId
    ? { kind: 'run', runId: search.runId }
    : search.scope === 'review'
      ? { kind: 'review' }
      : { kind: 'session' };

export function ReviewContent({
  session,
  search,
  onSearch,
  onPrepareCopy,
  onSessionChange,
  rangeSlot,
  shown = true,
  copyChanged,
  onAttach,
}: {
  session: WorkSession;
  search: ReviewSearch;
  onSearch: (patch: Partial<ReviewSearch>) => void;
  onPrepareCopy?: () => void;
  onSessionChange?: () => void | Promise<void>;
  /**
   * Where the host's header shows the compare range. A host that gives one owns the view's
   * header (and its "mark all read" action); without one this view shows the range itself.
   */
  rangeSlot?: HTMLElement | null;
  /** False while a host keeps the view mounted behind another; showing it again reads it again. */
  shown?: boolean;
  /** Changes whenever the copy may have changed outside this view (a run of the session moved). */
  copyChanged?: string | undefined;
  /** Where the host takes attachments to its composer; without one, nothing is attached here. */
  onAttach?:
    | ((attachment: TextAttachment, capture: AttachmentCapture) => void | Promise<void>)
    | undefined;
}) {
  const t = useTranslations('Files');
  const tr = useTranslations('Review');
  const tw = useTranslations('Workbench');
  const ts = useTranslations('Sessions');
  const services = useServices();
  const { workspaces, transport, mode } = services;
  const current = useRef({ services, session });
  current.current = { services, session };
  const scope = scopeFromSearch(search);
  const scopeKey = scope.kind === 'run' ? `run:${scope.runId}` : scope.kind;
  const readFor = `${session.sessionId}\n${scopeKey}`;
  const [loadedChanges, setChanges] = useState<{ readFor: string; changes: ChangeSetView } | null>(
    null,
  );
  const changes = loadedChanges?.readFor === readFor ? loadedChanges.changes : null;
  const [error, setError] = useState<string | null>(null);
  const [noCopy, setNoCopy] = useState(false);
  const [copyRead, setCopyRead] = useState<{ sessionId: string; read: boolean } | null>(null);
  const [loadedRuns, setRuns] = useState<{ sessionId: string; runs: RunSummary[] }>({
    sessionId: '',
    runs: [],
  });
  const runs = loadedRuns.sessionId === session.sessionId ? loadedRuns.runs : [];
  const [runTick, setRunTick] = useState(0);
  const [runsLost, setRunsLost] = useState(false);
  const refreshRuns = useCallback(() => setRunTick((tick) => tick + 1), []);
  const runActive = runs.some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion((value) => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, changed);
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed);
  }, []);
  const [seen, setSeen] = useState({ shown, copyChanged });
  if (seen.shown !== shown || seen.copyChanged !== copyChanged) {
    if ((shown && !seen.shown) || seen.copyChanged !== copyChanged) {
      setVersion((value) => value + 1);
      setRunTick((tick) => tick + 1);
    }
    setSeen({ shown, copyChanged });
  }
  const { binding, failed: folderFailed } = useBinding(session.projectId);
  const [loadedComments, setComments] = useState<{
    sessionId: string;
    comments: ReviewCommentView[];
  }>({ sessionId: session.sessionId, comments: [] });
  const comments = loadedComments.sessionId === session.sessionId ? loadedComments.comments : [];
  const reviewed = useReviewMarks(services.workspaceId ?? mode, session.sessionId);
  const reloadComments = useCallback(async () => {
    if (!workspaces) return;
    const sessionId = session.sessionId;
    const value = await workspaces.comments(sessionId).catch(() => []);
    if (current.current.services.workspaces === workspaces)
      setComments((shown) =>
        current.current.session.sessionId === sessionId ? { sessionId, comments: value } : shown,
      );
  }, [workspaces, session.sessionId]);
  useEffect(() => {
    void reloadComments();
  }, [reloadComments]);

  useEffect(() => {
    void runTick;
    let live = true;
    const sessionId = session.sessionId;
    void transport.listRuns().then(
      (all) => {
        if (!live) return;
        setRuns({ sessionId, runs: all.filter((r) => r.sessionId === sessionId) });
        setRunsLost(false);
      },
      () => live && setRunsLost(true),
    );
    return () => {
      live = false;
    };
  }, [transport, session.sessionId, runTick]);
  useEffect(() => {
    if (!runActive && !runsLost) return;
    const timer = setInterval(refreshRuns, 1500);
    return () => clearInterval(timer);
  }, [runActive, runsLost, refreshRuns]);
  const lastRead = useRef<string | null>(null);
  useEffect(() => {
    void version;
    if (!workspaces) return;
    let live = true;
    const key = `${session.sessionId}\n${scopeKey}`;
    if (lastRead.current !== key) {
      lastRead.current = key;
      setError(null);
      setNoCopy(false);
    }
    const chosen = scopeFromSearch({
      scope: scopeKey.split(':')[0],
      runId: scopeKey.split(':')[1],
    });
    const sessionId = session.sessionId;
    void (async () => {
      const copy = await workspaces.worktree(sessionId).catch(() => null);
      if (live) setCopyRead({ sessionId, read: Boolean(copy?.reviewed) });
      if (!copy || copy.missing) {
        if (live) {
          setError(null);
          setNoCopy(true);
        }
        return;
      }
      const result = await (chosen.kind === 'session'
        ? workspaces.changes(session.sessionId, chosen, 'run')
        : workspaces.changes(session.sessionId, chosen));
      if (!live) return;
      setError(null);
      setNoCopy(false);
      setChanges((shown) =>
        shown?.readFor === key && sameChanges(shown.changes, result)
          ? shown
          : { readFor: key, changes: result },
      );
    })().catch(
      (failure: unknown) =>
        live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [workspaces, session.sessionId, scopeKey, version]);

  const listed = changes && !changes.unavailable ? changes.files : [];
  const groups = changeGroups(changes, foldedFile);
  const first = groups?.[0]?.files[0] ?? listed.find((f) => !foldedFile(f)) ?? listed[0];
  const selected = search.file ?? first?.path ?? null;
  const [hunkSaid, setHunkSaid] = useState<{
    path: string;
    state: CheckpointRestore['state'];
  } | null>(null);
  if (hunkSaid && hunkSaid.path !== selected) setHunkSaid(null);
  const choose = (file: string) => onSearch({ file });
  const [jump, setJump] = useState<ComparisonJump | null>(null);
  const setScope = (value: string) => {
    const [kind, runId] = value.split(':');
    onSearch({
      scope: kind as 'session' | 'review' | 'run',
      runId,
      file: undefined,
    });
  };
  const numbered = runs.toReversed().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const runNumber = (runId: string) => numbered.findIndex((run) => run.runId === runId) + 1;
  const sinceRead = copyRead?.sessionId === session.sessionId && copyRead.read;
  const trees =
    changes?.from && changes.to
      ? t('compareRange', { from: changes.from.slice(0, 8), to: changes.to.slice(0, 8) })
      : undefined;
  const ranges = [
    { value: 'session', label: t('scopes.session') },
    ...(sinceRead || scope.kind === 'review'
      ? [{ value: 'review', label: t('scopes.review') }]
      : []),
    ...(scope.kind === 'run'
      ? [
          {
            value: scopeKey,
            label: runNumber(scope.runId)
              ? tw('runNumber', { number: runNumber(scope.runId) })
              : tr('selectedRun'),
          },
        ]
      : []),
  ].map((option) =>
    option.value === scopeKey && trees
      ? { ...option, hint: <span className="font-mono">{trees}</span> }
      : option,
  );
  const range = (
    <Select
      variant="chip"
      label={t('scope')}
      value={scopeKey}
      onValueChange={setScope}
      options={ranges}
    />
  );

  const fileNav = useRef<HTMLElement>(null);
  const hunkNav = useRef<HunkNavigation | null>(null);
  const moveFile = (direction: 1 | -1) => {
    const rows = [
      ...(fileNav.current?.querySelectorAll<HTMLButtonElement>('button[data-review-file]') ?? []),
    ].filter((row) => !row.closest('details:not([open])'));
    const paths = [...new Set(rows.map((row) => row.dataset.reviewFile ?? ''))];
    const at = selected ? paths.indexOf(selected) : -1;
    const next = stepIndex(at < 0 ? null : at, paths.length, direction);
    if (next === null) return false;
    const row = rows.find((candidate) => candidate.dataset.reviewFile === paths[next]);
    choose(paths[next] as string);
    row?.focus();
    reveal(row);
    return true;
  };
  const moves = useRef(moveFile);
  moves.current = moveFile;
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!root) return;
    const onKey = (event: KeyboardEvent) => {
      const move = reviewMoveFor(event);
      if (!move) return;
      const done =
        move === 'nextChange' || move === 'previousChange'
          ? (hunkNav.current?.move(move === 'nextChange' ? 1 : -1) ?? false)
          : moves.current(move === 'nextFile' ? 1 : -1);
      if (done) event.preventDefault();
    };
    root.addEventListener('keydown', onKey);
    return () => root.removeEventListener('keydown', onKey);
  }, [root]);
  const [commentSlot, setCommentSlot] = useState<HTMLElement | null>(null);
  const wide = useThreeColumns(root);
  const [decisionSlot, setDecisionSlot] = useState<HTMLElement | null>(null);
  const [sendSlot, setSendSlot] = useState<HTMLElement | null>(null);
  const [fold, setFold] = useState<{ file: string | null; collapsed: boolean } | null>(null);
  const listFolded = fold && fold.file === selected ? fold.collapsed : selected !== null;
  const shownFile = listed.find((f) => f.path === selected);
  const headMark =
    !wide && listFolded && shownFile && shownFile.provenance !== 'managed_agent' ? (
      <ProvenanceMark provenance={shownFile.provenance} />
    ) : undefined;
  const active = runs.some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
  const drafts = comments.filter((comment) => comment.state === 'draft').length;
  const [composing, setComposing] = useState(false);
  const noFiles = Boolean(changes) && (Boolean(changes?.unavailable) || !changes?.files.length);
  const idle = !changes
    ? null
    : changes.unavailable
      ? t('noBaseline')
      : changes.files.length === 0
        ? scope.kind === 'run'
          ? t('runChangedNothing')
          : t('nothingChanged')
        : t('chooseFile');
  return (
    <WorkbenchLayout
      key={panelKey(services, {
        kind: 'review',
        projectId: session.projectId,
        sessionId: session.sessionId,
      })}
      main={
        <div
          ref={setRoot}
          className="@container/review flex h-full min-h-0 min-w-0 flex-1 flex-col"
        >
          {rangeSlot ? createPortal(range, rangeSlot) : null}
          {rangeSlot === undefined ? (
            <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-2">
              {range}
            </header>
          ) : null}
          {runsLost ? (
            <p role="alert" className="m-0 p-3 text-body text-destructive">
              {ts('connectionLost')}
            </p>
          ) : null}
          {noCopy ? (
            <section
              data-testid="review-empty"
              className="mx-auto flex max-w-lg flex-col items-start gap-3 p-8"
            >
              <div className="flex items-start gap-1 text-subtitle">
                <h3 className="text-subtitle" style={semibold}>
                  {t('noCopyTitle')}
                </h3>
              </div>
              <p className="m-0 text-body text-muted-foreground">{t('noCopyBody')}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  render={
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: session.sessionId }}
                      search={{ panel: 'artifacts' }}
                    />
                  }
                >
                  {t('openResults')}
                </Button>
                <Button
                  variant="tertiary"
                  onClick={onPrepareCopy}
                  render={
                    onPrepareCopy ? undefined : (
                      <Link
                        to="/sessions/$sessionId"
                        params={{ sessionId: session.sessionId }}
                        search={{ panel: 'changes' }}
                      />
                    )
                  }
                >
                  {t('makeCopyThere')}
                </Button>
              </div>
            </section>
          ) : error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 p-3 text-body text-destructive"
            >
              {t('failed', { message: error })}
              <Button variant="tertiary" onClick={() => setVersion((n) => n + 1)}>
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div
            className={cn(
              noCopy || error ? 'hidden' : 'grid',
              'min-h-0 flex-1 auto-rows-max grid-cols-1 content-start overflow-auto',
              '@min-[880px]/review:grid-cols-[13rem_minmax(0,1fr)_17.5rem]',
              '@min-[880px]/review:grid-rows-[minmax(0,1fr)] @min-[880px]/review:content-stretch @min-[880px]/review:overflow-hidden',
            )}
          >
            <nav
              ref={fileNav}
              aria-label={t('reviewHeading')}
              className={cn(
                'flex min-h-0 min-w-0 flex-col border-b border-border',
                '@min-[880px]/review:border-r @min-[880px]/review:border-b-0',
              )}
            >
              {mode === 'server' && workspaces && changes?.from && changes.to ? (
                <ComparisonSearch
                  sessionId={session.sessionId}
                  from={changes.from}
                  to={changes.to}
                  active={jump}
                  onJump={(next) => {
                    choose(next.path);
                    setJump(next);
                  }}
                />
              ) : null}
              <FileList
                changes={changes}
                groups={groups}
                runLabel={(runId) =>
                  runNumber(runId) ? tw('runNumber', { number: runNumber(runId) }) : t('run')
                }
                compareLabel={(runId) =>
                  runNumber(runId)
                    ? t('compareRunNamed', { run: tw('runNumber', { number: runNumber(runId) }) })
                    : t('compareRun')
                }
                onRun={(runId) => setScope(`run:${runId}`)}
                selected={selected}
                reviewed={reviewed}
                onChoose={choose}
                collapsed={listFolded}
                onFold={(collapsed) => setFold({ file: selected, collapsed })}
                sinceRead={scope.kind === 'review'}
              />
            </nav>
            <section
              aria-label={selected ?? t('chooseFile')}
              className={cn('flex min-h-0 min-w-0 flex-col', '@min-[880px]/review:overflow-hidden')}
            >
              {selected && changes?.from && changes.to ? (
                <FileDiff
                  fill
                  path={selected}
                  loadKey={`${session.sessionId}:${scopeKey}:${changes.from}:${changes.to}:${selected}`}
                  keepAs={`${session.sessionId}:${scopeKey}:${changes.from}:${changes.to}:${selected}`}
                  load={() =>
                    (workspaces as NonNullable<typeof workspaces>).fileVersions(
                      session.sessionId,
                      changes.from as string,
                      changes.to as string,
                      selected,
                    )
                  }
                  jump={
                    jump?.path === selected && jump.from === changes.from && jump.to === changes.to
                      ? jump
                      : undefined
                  }
                  mark={changeMark(reviewed, shownFile)}
                  pathMark={headMark}
                  navigation={hunkNav}
                  comments={comments.filter(
                    (c) => c.from === changes.from && c.to === changes.to && c.path === selected,
                  )}
                  commentSlot={commentSlot}
                  onComposing={setComposing}
                  onComment={async (comment) => {
                    await workspaces?.addComment(session.sessionId, {
                      ...comment,
                      from: changes.from as string,
                      to: changes.to as string,
                      path: selected,
                    });
                    await reloadComments();
                  }}
                />
              ) : idle ? (
                <EmptyView
                  {...(noFiles ? { 'data-testid': 'no-changes' } : {})}
                  title={idle}
                  className="m-3"
                />
              ) : (
                <p className="m-auto px-6 py-10 text-center text-caption text-muted-foreground">
                  {t('preparing')}
                </p>
              )}
            </section>
            <aside
              aria-label={tr('decisionArea')}
              className={cn(
                'flex min-w-0 flex-col gap-3 border-t border-border p-3',
                '@min-[640px]/review:grid @min-[640px]/review:grid-cols-2 @min-[640px]/review:items-start @min-[640px]/review:gap-x-6',
                '@min-[880px]/review:flex @min-[880px]/review:items-stretch @min-[880px]/review:overflow-auto @min-[880px]/review:border-t-0 @min-[880px]/review:border-l',
              )}
            >
              {scope.kind === 'session' && changes?.from && changes.to ? (
                <DecisionPanel
                  key={`decision:${session.sessionId}`}
                  sessionId={session.sessionId}
                  from={changes.from}
                  to={changes.to}
                  expectedCopyGeneration={changes.reviewComparison?.copyGeneration}
                  expectedComparison={changes.reviewComparison?.origin}
                  onConflict={() => setVersion((value) => value + 1)}
                  changed={version}
                  linked={Boolean(binding)}
                  review={Boolean(session.reviewPrOrigin)}
                  folderFailed={folderFailed}
                  active={active}
                  runId={numbered.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId}
                  runNumber={(runId) => runNumber(runId) || undefined}
                  primary={drafts === 0 && !composing}
                  judged={listed.length > 0}
                  barSlot={wide ? undefined : decisionSlot}
                  detailsClassName="@min-[640px]/review:col-start-2"
                />
              ) : null}
              <CommentsPanel
                key={`comments:${session.sessionId}`}
                session={session}
                runs={runs}
                runsReady={loadedRuns.sessionId === session.sessionId && !runsLost}
                comments={comments}
                current={changes}
                composer={<div ref={setCommentSlot} className="empty:hidden" />}
                stepBack={composing}
                sendSlot={wide ? undefined : sendSlot}
                className="@min-[640px]/review:col-start-1 @min-[640px]/review:row-span-2 @min-[640px]/review:row-start-1"
                onChange={async () => {
                  refreshRuns();
                  await reloadComments();
                  await onSessionChange?.();
                }}
              />
              <div
                className={cn(
                  'flex min-w-0 flex-col gap-3 empty:hidden @min-[640px]/review:col-start-2',
                  '@min-[640px]/review:[&>*:first-child]:border-t-0 @min-[640px]/review:[&>*:first-child]:pt-0',
                  '@min-[880px]/review:[&>*:first-child]:border-t @min-[880px]/review:[&>*:first-child]:pt-3',
                )}
              >
                {selected && changes?.from && changes.to ? (
                  <HunkActions
                    key={`${session.sessionId}:${selected}:${changes.from}:${changes.to}`}
                    sessionId={session.sessionId}
                    projectId={session.projectId}
                    from={changes.from}
                    to={changes.to}
                    path={selected}
                    active={active}
                    said={hunkSaid?.path === selected ? hunkSaid.state : null}
                    onResult={(state) => setHunkSaid(state ? { path: selected, state } : null)}
                    onApplied={() => setVersion((value) => value + 1)}
                    onAttach={onAttach}
                  />
                ) : null}
                {workspaces && mode === 'server' ? (
                  <LspProposals
                    key={`lsp:${session.sessionId}`}
                    api={workspaces}
                    sessionId={session.sessionId}
                    version={version}
                    onApplied={() => setVersion((current) => current + 1)}
                    renderFile={(proposal, file) => (
                      <FileDiff
                        path={file.path}
                        loadKey={`${proposal.hash}:${file.path}`}
                        load={async () => ({
                          before: { kind: 'text', text: file.before },
                          after: { kind: 'text', text: file.after },
                        })}
                        mark={{
                          pressed: reviewed.has(`proposal:${proposal.hash}:${file.path}`),
                          toggle: () => reviewed.toggle(`proposal:${proposal.hash}:${file.path}`),
                        }}
                        comments={[]}
                      />
                    )}
                  />
                ) : null}
                <Operations sessionId={session.sessionId} />
              </div>
            </aside>
          </div>
          {!wide && !noCopy && !error ? (
            <div
              data-testid="review-actions"
              className="hidden shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-background px-3 py-2 has-[button]:flex"
            >
              <div ref={setDecisionSlot} className="contents" />
              <div ref={setSendSlot} className="contents" />
            </div>
          ) : null}
        </div>
      }
    />
  );
}

function sameChanges(a: ChangeSetView, b: ChangeSetView) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Operations({ sessionId }: { sessionId: string }) {
  const t = useTranslations('Files');
  const format = useFormatter();
  const { workspaces, repository } = useServices();
  const [ops, setOps] = useState<FileOperationView[]>([]);
  const [requests, setRequests] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    void workspaces?.fileOperations(sessionId).then(
      (items) => {
        if (current) setOps(uniqueFileOperations(items));
      },
      () => {
        if (current) setOps([]);
      },
    );
    void repository.getSession(sessionId).then(
      (session) => {
        if (current)
          setRequests(
            Object.fromEntries(
              session?.entries.flatMap((entry) =>
                entry.runId && entry.intent !== 'steer' ? [[entry.runId, entry.text]] : [],
              ) ?? [],
            ),
          );
      },
      () => {
        if (current) setRequests({});
      },
    );
    return () => {
      current = false;
    };
  }, [workspaces, repository, sessionId]);
  if (ops.length === 0) return null;
  return (
    <section
      aria-labelledby="ops-heading"
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      <h3 id="ops-heading" className="m-0 text-body" style={semibold}>
        {t('operations')}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption">
        {ops.slice(0, 50).map((op) => (
          <li
            key={op.id}
            className={op.state === 'uncertain' ? 'text-warning' : 'text-muted-foreground'}
          >
            {op.kind}{' '}
            <span className="font-mono">{op.to_path ? `${op.path} → ${op.to_path}` : op.path}</span>{' '}
            · {op.state}
            <p className="m-0 line-clamp-2 wrap-anywhere">
              <time dateTime={op.created_at}>
                {format.dateTime(new Date(op.created_at), {
                  dateStyle: 'short',
                  timeStyle: 'medium',
                })}
              </time>
              {' · '}
              {requests[op.run_id] ?? op.run_id}
            </p>
            <details>
              <summary>{t('operationDetails')}</summary>
              <code className="break-all">
                {op.id} · {op.execution_id ?? op.run_id}
              </code>
            </details>
            {op.state === 'uncertain' ? <span className="block">{t('uncertain')}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
