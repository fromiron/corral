import type {
  ChangeScopeQuery,
  ChangeSetView,
  ReviewCommentView,
  WorktreeView,
} from '@corral/client';
import {
  type CheckpointRestore,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
} from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import {
  Button,
  cn,
  EmptyView,
  fontWeights,
  Select,
  StatusBadge,
  Tooltip,
} from '@corral/react/components';
import { ArrowDown, ArrowUp, BookOpen, FilePen, MessageSquare, Search } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import type { BriefFileLink } from '../../workbench/BriefExcerpt.tsx';
import { useBriefAnchor } from '../../workbench/briefAnchor.ts';
import { checkStanding } from '../../workbench/briefStanding.ts';
import { changeGroups } from '../../workbench/changeGroups.ts';
import type { AttachmentCapture } from '../../workbench/context/bridge.ts';
import { uniqueFileOperations } from '../../workbench/fileReviewPresentation.ts';
import { readWorkingCopy } from '../../workbench/folderReads.ts';
import { GitBranchPicker } from '../../workbench/GitBranchPicker.tsx';
import {
  GitCommitPicker,
  GitFilePatch,
  gitHistoryError,
} from '../../workbench/GitHistoryBrowser.tsx';
import { HunkActions } from '../../workbench/HunkActions.tsx';
import type { HunkNavigation } from '../../workbench/HunkNavigator.tsx';
import { InspectionReturn } from '../../workbench/InspectionReturn.tsx';
import { panelKey } from '../../workbench/panels/registry.ts';
import { type ReviewSearch, reviewSessionSearch } from '../../workbench/panels/routes.ts';
import { FilePath } from '../../workbench/RunApply.tsx';
import { RunCommands } from '../../workbench/RunCommands.tsx';
import { RunResultChecks } from '../../workbench/RunResult.tsx';
import { useReading } from '../../workbench/reading.ts';
import { useReviewMarks } from '../../workbench/reviewMarks.ts';
import { reveal, reviewMoveFor, stepIndex } from '../../workbench/reviewNavigation.ts';
import { isAbsent } from '../../workbench/runResult.ts';
import { type ReviewOpening, reviewOpeningState } from '../../workbench/runReview.ts';
import { inspectionTarget } from '../../workbench/traceInspection.ts';
import { WORKSPACE_CHANGED } from '../../workbench/workspaceEvents.ts';
import { serverResult } from '../../workbench/workspaceReading.ts';
import { useBinding } from '../FilesViews.tsx';
import { useRemembered, WorkbenchLayout } from '../Workbench.tsx';
import { BriefEvidence, CriteriaEvidence, CriteriaUnavailable } from './brief/BriefEvidence.tsx';
import { BriefFacts } from './brief/BriefFacts.tsx';
import { HistoricalBrief, useHistoricalBrief } from './brief/HistoricalBrief.tsx';
import { useStaleEvidence } from './brief/ProofBrief.tsx';
import { BackToGuide, ReviewGuideNav } from './brief/ReviewGuideNav.tsx';
import { prComparisonDrift } from './brief/ReviewGuideSection.tsx';
import { recordedCriteria, useProofBrief } from './brief/useProofBrief.tsx';
import { CommentsPanel, SentComments } from './CommentsPanel.tsx';
import { type ComparisonJump, ComparisonSearch } from './ComparisonSearch.tsx';
import { DecisionPanel } from './DecisionPanel.tsx';
import { EvidenceRow } from './EvidenceRow.tsx';
import { type ComparedFile, changeMark, FileDiff, type View } from './FileDiff.tsx';
import { FileList, foldedFile } from './FileList.tsx';
import { LspProposals } from './LspProposals.tsx';
import { ReviewBar } from './ReviewBar.tsx';

export { Checks } from '../../workbench/ChecksView.tsx';
export { ProofBrief, ProofBriefPanel } from './brief/ProofBrief.tsx';
export { CommentsPanel, DecisionPanel, FileDiff };

const semibold = { fontVariationSettings: fontWeights.semibold };
// The three columns sit side by side from an 880px review width (`@min-[880px]/review`).
const THREE_COLUMNS = 880;
const FIND_FROM = 8;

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
type GitRange = { kind: 'commit' | 'branch'; target: string };

type ReadError =
  | { kind: 'git'; reason: ReturnType<typeof gitHistoryError> }
  | { kind: 'workspace'; message: string };
type GitPage = { readFor: string; from: string; to: string; offset: number };

function gitBasis(scope: ReviewScope | null) {
  if (scope?.kind === 'commit') return { commit: scope.commit };
  if (scope?.kind === 'branch') return { baseRef: scope.baseRef };
  return null;
}

const NO_COMPARISON = new Set(['other_project', 'other_store', 'no_end_snapshot']);

function scopeFromSearch(search: ReviewSearch, git: GitRange): ReviewScope | null {
  const { scope, runId, toolCallId, otherRunId } = search;
  if (scope === 'git')
    return !git.target
      ? null
      : git.kind === 'commit'
        ? { kind: 'commit', commit: git.target }
        : { kind: 'branch', baseRef: git.target };
  if (scope === 'runs') return runId && otherRunId ? { kind: 'runs', runId, otherRunId } : null;
  if (scope === 'call' && runId && toolCallId) return { kind: 'call', runId, toolCallId };
  if (scope === 'run' && runId) return { kind: 'run', runId };
  return scope === 'review' ? { kind: 'review' } : { kind: 'session' };
}

export function ReviewContent({
  session,
  search,
  opening,
  onSearch,
  onPrepareCopy,
  onSessionChange,
  rangeSlot,
  shown = true,
  copyChanged,
  onAttach,
  evidence = false,
  briefRequested = false,
  onOpenWholeBrief,
  initialWorktree,
  prRefresh,
  onOpenView,
}: {
  evidence?: boolean;
  briefRequested?: boolean;
  onOpenWholeBrief?: (() => void) | undefined;
  initialWorktree?: WorktreeView | null;
  prRefresh?: Parameters<typeof useProofBrief>[0]['prRefresh'];
  onOpenView?: ((view: 'git' | 'checks') => void) | undefined;
  session: WorkSession;
  search: ReviewSearch;
  opening?: ReviewOpening | undefined;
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
  const tc = useTranslations('ReviewScope');
  const tg = useTranslations('Git');
  const tl = useTranslations('ReviewFiles');
  const te = useTranslations('ReviewEvidence');
  const tb = useTranslations('ProofBrief');
  const shell = useTranslations('Shell');
  const services = useServices();
  const { workspaces, transport, mode } = services;
  const current = useRef({ services, session });
  current.current = { services, session };
  const [gitRange, setGitRange] = useState<GitRange & { sessionId: string }>({
    sessionId: session.sessionId,
    kind: 'commit',
    target: '',
  });
  const git: GitRange =
    gitRange.sessionId === session.sessionId ? gitRange : { kind: 'commit', target: '' };
  const scope = scopeFromSearch(search, git);
  const requested =
    scope?.kind === 'run' &&
    opening &&
    'runId' in opening &&
    opening.sessionId === session.sessionId &&
    scope.runId === opening.runId &&
    opening.evidence
      ? opening
      : null;
  const history = useHistoricalBrief(shown ? requested : null);
  const prFiles = history.read.value?.details?.files;
  const recorded = useMemo(() => {
    if (!requested?.pinnedPr) return requested?.recorded;
    return { from: requested.from, to: requested.to, files: prFiles ?? [], unavailable: null };
  }, [requested, prFiles]);
  const basis = gitBasis(scope);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [wrap, setWrap] = useRemembered('corral.git.wrap', true);
  const own =
    scope?.kind === 'session' ||
    scope?.kind === 'review' ||
    scope?.kind === 'run' ||
    scope?.kind === 'call';
  const rangeValue =
    search.scope === 'git'
      ? git.kind
      : search.scope === 'runs'
        ? 'runs'
        : scope?.kind === 'run'
          ? `run:${scope.runId}`
          : scope?.kind === 'call'
            ? `call:${scope.runId}:${scope.toolCallId}`
            : (scope?.kind ?? 'session');
  const scopeKey = !scope
    ? `${rangeValue}:`
    : scope.kind === 'commit'
      ? `commit:${scope.commit}:${ignoreWhitespace}`
      : scope.kind === 'branch'
        ? `branch:${scope.baseRef}:${ignoreWhitespace}`
        : scope.kind === 'runs'
          ? `runs:${scope.runId}:${scope.otherRunId}`
          : rangeValue;
  const scopeNow = useRef(scope);
  scopeNow.current = scope;
  const readFor = `${session.sessionId}\n${scopeKey}`;
  const [loadedChanges, setChanges] = useState<{
    readFor: string;
    version: number;
    changes: ChangeSetView;
    nextOffset?: number | null;
  } | null>(null);
  const [gitPage, setGitPage] = useState<GitPage | null>(null);
  const page = gitPage?.readFor === readFor ? gitPage : null;
  const gitScope = { kind: 'session' as const, id: session.sessionId };
  const changes = loadedChanges?.readFor === readFor ? loadedChanges.changes : null;
  const [error, setError] = useState<ReadError | null>(null);
  const [noCopy, setNoCopy] = useState(false);
  const [copyRead, setCopyRead] = useState<{
    sessionId: string;
    read: boolean;
    copy: boolean;
    copyGeneration: number | null;
  } | null>(null);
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
  const [seen, setSeen] = useState({ shown, copyChanged, opening, visit: 0 });
  if (seen.shown !== shown || seen.copyChanged !== copyChanged || seen.opening !== opening) {
    if (
      (shown && !seen.shown) ||
      seen.copyChanged !== copyChanged ||
      (opening !== undefined && seen.opening !== opening)
    ) {
      setVersion((value) => value + 1);
      setRunTick((tick) => tick + 1);
    }
    setSeen({ shown, copyChanged, opening, visit: seen.visit + Number(seen.opening !== opening) });
  }
  const { binding, failed: folderFailed } = useBinding(session.projectId);
  const folderPending = binding === undefined && folderFailed === null;
  const hasNoFolder = binding === null;
  const [loadedComments, setComments] = useState<{
    sessionId: string;
    comments: ReviewCommentView[];
  }>({ sessionId: session.sessionId, comments: [] });
  const comments = loadedComments.sessionId === session.sessionId ? loadedComments.comments : [];
  const reviewed = useReviewMarks(services.workspaceId ?? mode, session.sessionId);
  const reloadComments = useCallback(async () => {
    if (!workspaces) return;
    const sessionId = session.sessionId;
    const value = await workspaces.comments(sessionId).catch(() => null);
    if (value && current.current.services.workspaces === workspaces)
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
  const openingCopy = useRef(initialWorktree ? { workspaces, copy: initialWorktree } : null);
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
    const chosen = scopeNow.current;
    const git = gitBasis(chosen);
    const sessionId = session.sessionId;
    if (folderPending && (chosen?.kind === 'session' || chosen?.kind === 'review')) return;
    const first = openingCopy.current;
    openingCopy.current = null;
    void (async () => {
      const copy =
        version === 0 &&
        chosen?.kind === 'session' &&
        first?.workspaces === workspaces &&
        first.copy.sessionId === sessionId
          ? first.copy
          : await readWorkingCopy(workspaces, sessionId).catch(() => undefined);
      if (!live) return;
      const hasCopy = Boolean(copy && !copy.missing);
      setCopyRead({
        sessionId,
        read: Boolean(copy?.reviewed),
        copy: hasCopy,
        copyGeneration: copy && !copy.missing ? copy.copyGeneration : null,
      });
      if (!chosen) return;
      if (copy === null && (chosen.kind === 'session' || chosen.kind === 'review')) {
        if (hasNoFolder) {
          setChanges(null);
          setError(null);
          setNoCopy(true);
          return;
        }
      }
      try {
        if (git) {
          const result = await serverResult(
            workspaces.gitComparison?.(
              { kind: 'session', id: sessionId },
              {
                ...git,
                ignoreWhitespace,
                ...(page ? { from: page.from, to: page.to, offset: page.offset } : {}),
              },
            ),
          );
          if (!live || result.kind !== 'files') return;
          setError(null);
          setNoCopy(false);
          const files = result.files.map((file) => ({
            ...file,
            provenance: 'external_observed' as const,
            beforeBlob: null,
            afterBlob: null,
          }));
          setChanges((prior) => {
            const earlier = page && prior?.readFor === key ? prior.changes.files : [];
            const earlierPaths = new Set(earlier.map((file) => file.path));
            return {
              readFor: key,
              version,
              nextOffset: result.nextOffset,
              changes: {
                from: result.from,
                to: result.to,
                unavailable: null,
                files: [...earlier, ...files.filter((file) => !earlierPaths.has(file.path))],
              },
            };
          });
          return;
        }
        const result =
          recorded ??
          (await (chosen.kind === 'session'
            ? workspaces.changes(sessionId, chosen, 'run')
            : workspaces.changes(sessionId, chosen)));
        if (!live) return;
        setError(null);
        setNoCopy(false);
        setChanges((shown) => ({
          readFor: key,
          version,
          changes:
            shown?.readFor === key && sameChanges(shown.changes, result) ? shown.changes : result,
        }));
      } catch (failure) {
        if (!live) return;
        const nothingKept = !git && !hasCopy && (isAbsent(failure) || mode === 'browser');
        setNoCopy(nothingKept);
        setError(
          nothingKept
            ? null
            : git
              ? { kind: 'git', reason: gitHistoryError(failure) }
              : {
                  kind: 'workspace',
                  message: failure instanceof Error ? failure.message : String(failure),
                },
        );
      }
    })();
    return () => {
      live = false;
    };
  }, [
    workspaces,
    session.sessionId,
    scopeKey,
    recorded,
    version,
    mode,
    ignoreWhitespace,
    page,
    folderPending,
    hasNoFolder,
  ]);
  const refreshGit = () => {
    setChanges(null);
    setGitPage(null);
    setVersion((value) => value + 1);
  };
  const whole = scope?.kind === 'session' || scope?.kind === 'review';
  const anchor = useBriefAnchor(session.sessionId);
  const reading = useProofBrief({
    session,
    prepared: briefRequested && shown ? anchor?.prepared : undefined,
    shown,
    copyChanged,
    enabled: evidence && whole,
    inline: true,
    prRefresh,
  });
  const brief = evidence && whole ? reading.brief : null;
  const staleEvidence = useStaleEvidence(
    brief?.overallProvenance ?? null,
    Boolean(brief && prComparisonDrift(brief) === 'prRemote'),
  );
  const nextGitOffset = loadedChanges?.readFor === readFor ? loadedChanges.nextOffset : null;
  const nextGitPage =
    nextGitOffset != null && changes?.from && changes.to
      ? { readFor, from: changes.from, to: changes.to, offset: nextGitOffset }
      : null;

  const listed = changes && !changes.unavailable ? changes.files : [];
  const { groups, recent } = useMemo(
    () => ({
      groups: changeGroups(changes, foldedFile),
      recent: new Map<string, ComparedFile>(),
    }),
    [changes],
  );
  const commentsByPath = useMemo(
    () =>
      Map.groupBy(
        own ? comments.filter((c) => c.from === changes?.from && c.to === changes?.to) : [],
        (c) => c.path,
      ),
    [own, comments, changes?.from, changes?.to],
  );
  const first = groups?.[0]?.files[0] ?? listed.find((f) => !foldedFile(f)) ?? listed[0];
  const sessionOpening =
    opening?.sessionId === session.sessionId && scope?.kind === 'session' && !('runId' in opening)
      ? opening
      : null;
  const cannotCompare =
    sessionOpening?.notice === 'unknown' || sessionOpening?.notice === 'replaced';
  const criteriaUnavailable = sessionOpening?.criteriaUnavailable;
  const selected =
    ((basis && listed.length) || scope?.kind === 'session') &&
    !listed.some((file) => file.path === search.file)
      ? cannotCompare
        ? null
        : (first?.path ?? null)
      : (search.file ?? first?.path ?? null);
  const [hunkSaid, setHunkSaid] = useState<{
    path: string;
    state: CheckpointRestore['state'];
  } | null>(null);
  if (hunkSaid && hunkSaid.path !== selected) setHunkSaid(null);
  const [fromBrief, setFromBrief] = useState<{ readFor: string; file: string } | null>(null);
  const choose = (file: string) => {
    setFromBrief(null);
    onSearch({ file });
  };
  const [jump, setJump] = useState<ComparisonJump | null>(null);
  const [lastSource, setLastSource] = useState<NonNullable<typeof requested>['lineTarget']>();
  if (lastSource !== requested?.lineTarget) {
    setLastSource(requested?.lineTarget);
    if (requested?.lineTarget) {
      const { lineTarget, from, to } = requested;
      setJump({
        ...lineTarget,
        from,
        to,
        at: lineTarget.side === 'base' ? -lineTarget.line : lineTarget.line,
      });
      setFromBrief({ readFor, file: lineTarget.path });
    }
  }
  const numbered = runs.toReversed().sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const runNumber = (runId: string) => numbered.findIndex((run) => run.runId === runId) + 1;
  const thisRun =
    search.scope !== 'git' &&
    search.scope !== 'session' &&
    search.scope !== 'review' &&
    search.runId
      ? search.runId
      : numbered.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId;
  const setScope = (value: string) => {
    if (value === rangeValue) return;
    setGitPage(null);
    const cleared = { toolCallId: undefined, otherRunId: undefined, file: undefined };
    if (value === 'commit' || value === 'branch') {
      setGitRange({ sessionId: session.sessionId, kind: value, target: '' });
      onSearch({ scope: 'git', runId: undefined, ...cleared });
    } else if (value === 'runs') return;
    else if (value.startsWith('run:'))
      onSearch({ scope: 'run', runId: value.slice(4), ...cleared });
    else onSearch({ scope: value as 'session' | 'review', runId: undefined, ...cleared });
  };
  const copyKnown = copyRead?.sessionId === session.sessionId ? copyRead : null;
  const sinceRead = Boolean(copyKnown?.read);
  const gitShown =
    (Boolean(copyKnown?.copy) && Boolean(workspaces?.gitCommits)) || search.scope === 'git';
  const trees =
    changes?.from && changes.to
      ? t('compareRange', { from: changes.from.slice(0, 8), to: changes.to.slice(0, 8) })
      : undefined;
  const runLabel = (runId: string) =>
    runNumber(runId) ? tw('runNumber', { number: runNumber(runId) }) : tr('selectedRun');
  const conversation = tc('conversation');
  const ranges: {
    value: string;
    label: string;
    triggerLabel?: string;
    group?: string;
    separatorBefore?: boolean;
    disabled?: boolean;
  }[] = [
    { value: 'session', label: t('scopes.session'), group: conversation },
    ...(sinceRead || scope?.kind === 'review'
      ? [{ value: 'review', label: t('scopes.review'), group: conversation }]
      : []),
    ...(scope?.kind === 'run'
      ? [{ value: rangeValue, label: runLabel(scope.runId), group: conversation }]
      : []),
    ...(scope?.kind === 'call'
      ? [
          {
            value: rangeValue,
            label: tc('call'),
            triggerLabel: `${runLabel(scope.runId)} · ${tc('call')}`,
            group: conversation,
          },
        ]
      : []),
    ...(gitShown
      ? [
          { value: 'commit', label: tc('commit'), group: tc('git') },
          { value: 'branch', label: tc('branch'), group: tc('git') },
        ]
      : []),
    ...(scope?.kind === 'runs'
      ? [
          {
            value: 'runs',
            label: tc('comparedFiles'),
            triggerLabel: tc('comparedFiles'),
            separatorBefore: true,
          },
        ]
      : []),
  ];
  const range = (
    <>
      {search.scope === 'call' && search.runId && search.toolCallId ? (
        <InspectionReturn
          target={inspectionTarget('call', session.sessionId, search.runId, search.toolCallId)}
          to="trace"
        />
      ) : null}
      {search.compare ? (
        <InspectionReturn
          target={inspectionTarget('review', session.sessionId)}
          to="comparison"
          compare={search.compare}
        />
      ) : null}
      <Select
        variant="chip"
        label={t('scope')}
        value={rangeValue}
        onValueChange={setScope}
        options={ranges.map((option) =>
          option.value === rangeValue && trees
            ? { ...option, hint: <span className="font-mono">{trees}</span> }
            : option,
        )}
      />
      {search.scope === 'git' && git.kind === 'commit' ? (
        <GitCommitPicker
          key={session.sessionId}
          scope={gitScope}
          value={git.target}
          onChange={(target) => {
            setGitPage(null);
            setGitRange({ sessionId: session.sessionId, kind: 'commit', target });
            onSearch({ file: undefined });
          }}
        />
      ) : null}
      {search.scope === 'git' && git.kind === 'branch' ? (
        <GitBranchPicker
          key={session.sessionId}
          scope={gitScope}
          value={git.target}
          onChange={(target) => {
            setGitPage(null);
            setGitRange({ sessionId: session.sessionId, kind: 'branch', target });
            onSearch({ file: undefined });
          }}
        />
      ) : null}
      {search.scope === 'git' ? (
        <>
          <Button
            variant="ghost"
            aria-pressed={ignoreWhitespace}
            onClick={() => {
              setGitPage(null);
              setIgnoreWhitespace(!ignoreWhitespace);
            }}
          >
            {tg('history.whitespace')}
          </Button>
          <Button variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            {tg('history.wrap')}
          </Button>
        </>
      ) : null}
    </>
  );

  const fileNav = useRef<HTMLElement>(null);
  const linked =
    fromBrief?.readFor === readFor && fromBrief.file === search.file && (!requested || !!changes);
  const mountFiles = useCallback(
    (node: HTMLElement | null) => {
      fileNav.current = node;
      if (!node || !linked) return;
      const row = [...node.querySelectorAll<HTMLButtonElement>('button[data-review-file]')].find(
        (button) => button.dataset.reviewFile === fromBrief.file,
      );
      if (!row) return;
      const group = row.closest('details');
      if (group) group.open = true;
      row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: 'start', inline: 'nearest' });
    },
    [linked, fromBrief],
  );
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
  const fileRow = (paths: string[]) =>
    [
      ...(fileNav.current?.querySelectorAll<HTMLButtonElement>('button[data-review-file]') ?? []),
    ].find((row) => paths.includes(row.dataset.reviewFile ?? ''));
  const unfilteredRow = (paths: string[]) => {
    const row = fileRow(paths);
    if (row) return row;
    flushSync(() => setFinding(false));
    return fileRow(paths);
  };
  const focusShownFile = (path: string) => {
    const first = unfilteredRow([path]);
    const row =
      fileNav.current?.querySelector<HTMLElement>(
        `button[data-review-file="${CSS.escape(path)}"][aria-expanded="true"]`,
      ) ?? first;
    const fold = row?.closest('details');
    if (fold) fold.open = true;
    row?.focus({ preventScroll: true });
  };
  const moves = useRef(moveFile);
  moves.current = moveFile;
  const evidenceId = useId();
  const jumpButton = useRef<HTMLButtonElement>(null);
  const focusHeading = () => {
    const heading = document.getElementById(evidenceId);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
  };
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
  const threeColumns = useThreeColumns(root);
  const [view, setView] = useState<View>('unified');
  const shownFile = listed.find((f) => f.path === selected);
  const active = runs.some((run) => !TERMINAL_RUN_STATUSES.has(run.status));
  const [composing, setComposing] = useState(false);
  const [finding, setFinding] = useState<boolean | null>(null);
  const noFiles = Boolean(changes) && (Boolean(changes?.unavailable) || !changes?.files.length);
  const pinned = Boolean(changes?.from && changes.to);
  const comparable = pinned && !changes?.unavailable && !error && !noCopy;
  const past =
    comparable &&
    opening?.sessionId === session.sessionId &&
    'runId' in opening &&
    scope?.kind === 'run' &&
    scope.runId === opening.runId &&
    changes?.from === opening.from &&
    changes.to === opening.to
      ? opening
      : null;
  const wantsBrief = Boolean((evidence && whole && (briefRequested || linked)) || past?.evidence);
  const [lastBrief, setLastBrief] = useState(wantsBrief);
  if (shown && lastBrief !== wantsBrief) setLastBrief(wantsBrief);
  const focused = shown ? wantsBrief : lastBrief;
  if (
    rangeSlot !== undefined &&
    scope?.kind === 'session' &&
    copyKnown &&
    !copyKnown.copy &&
    changes?.unavailable === 'no_command' &&
    !changes.files.length &&
    loadedRuns.sessionId === session.sessionId &&
    !runsLost &&
    !runs.length &&
    !comments.length &&
    !error
  )
    return null;
  const wide = threeColumns && !focused;
  const pastNumber = past && (past.criterion?.number ?? runNumber(past.runId));
  const message = past?.notice ?? sessionOpening?.notice;
  const notice =
    comparable && message
      ? tc(`opening.${message}`)
      : cannotCompare && noCopy && rangeSlot !== undefined
        ? t('noCopyTitle')
        : null;
  const idleFor = (file: (typeof listed)[number] | undefined) => {
    const hash = file && !pinned ? (file.afterBlob ?? file.beforeBlob) : null;
    return !changes
      ? null
      : changes.unavailable
        ? NO_COMPARISON.has(changes.unavailable)
          ? tc('noFileCompare', { reason: tc(`reason.${changes.unavailable}`) })
          : scope?.kind === 'run' || scope?.kind === 'call'
            ? t('noBaseline')
            : tc('fileEvidenceUnavailable')
        : changes.files.length === 0
          ? scope?.kind === 'run' || scope?.kind === 'call'
            ? t('runChangedNothing')
            : t('nothingChanged')
          : hash
            ? tc('hashOnly', { hash: hash.slice(0, 8) })
            : t('chooseFile');
  };
  const detail = (path: string | null, tools?: HTMLElement | null) => {
    if (basis && path && changes?.from && changes.to)
      return (
        <GitFilePatch
          scope={gitScope}
          query={{ ...basis, path, from: changes.from, to: changes.to, ignoreWhitespace }}
          revision={version}
          wrap={wrap}
          onRefresh={refreshGit}
        />
      );
    if (path && changes?.from && changes.to) {
      const { from, to } = changes;
      const key = `${session.sessionId}:${scopeKey}:${from}:${to}:${path}`;
      const file = listed.find((item) => item.path === path);
      return (
        <FileDiff
          fill
          path={path}
          loadKey={key}
          recent={recent}
          keepAs={key}
          load={() =>
            (workspaces as NonNullable<typeof workspaces>).fileVersions(
              session.sessionId,
              from,
              to,
              path,
            )
          }
          jump={jump?.path === path && jump.from === from && jump.to === to ? jump : undefined}
          mark={tools === undefined ? changeMark(reviewed, file) : undefined}
          toolSlot={tools}
          navigation={path === selected ? hunkNav : undefined}
          view={view}
          onView={setView}
          comments={commentsByPath.get(path)}
          {...(own
            ? {
                commentSlot,
                onComposing: setComposing,
                onComment: async (comment) => {
                  await workspaces?.addComment(session.sessionId, { ...comment, from, to, path });
                  await reloadComments();
                },
              }
            : {})}
        />
      );
    }
    const idle = idleFor(listed.find((item) => item.path === path));
    return idle ? (
      <EmptyView
        {...(noFiles ? { 'data-testid': 'no-changes' } : {})}
        title={idle}
        className="m-3"
      />
    ) : scope ? (
      <p className="m-auto px-6 py-10 text-center text-caption text-muted-foreground">
        {t('preparing')}
      </p>
    ) : null;
  };
  const counted = listed.reduce(
    (sum, file) => ({
      added: sum.added + (file.additions ?? 0),
      removed: sum.removed + (file.deletions ?? 0),
    }),
    { added: 0, removed: 0 },
  );
  const live = comments.filter((c) => c.state === 'draft' || c.state === 'submitted').length;
  const showBrief =
    evidence &&
    whole &&
    !noCopy &&
    !(reading.read.state === 'failed' && reading.read.error?.code === 'TARGET_NOT_FOUND' && !brief);
  const judged = scope?.kind === 'session' && pinned && listed.length > 0;
  const checksAtDecision =
    judged &&
    !error &&
    reading.read.state !== 'failed' &&
    brief?.overallProvenance.kind === 'stale' &&
    brief.overallProvenance.sourceKind === 'verification_report' &&
    checkStanding(brief).state === 'stale';
  const facts = showBrief ? (
    <BriefFacts
      brief={brief}
      checksBelow
      checksAtDecision={checksAtDecision}
      failed={reading.read.state === 'failed'}
      compact={focused && !!brief?.details?.presentation}
      jump={
        wide || focused ? undefined : { ref: jumpButton, target: evidenceId, focus: focusHeading }
      }
      remoteMoved={brief && prComparisonDrift(brief) === 'prRemote' ? staleEvidence : null}
    />
  ) : null;
  const guide = brief && listed.length ? brief.reviewGuide : null;
  const finds = finding ?? (!focused && listed.length > FIND_FROM);
  const dot = (
    <span aria-hidden className="text-muted-foreground">
      ·
    </span>
  );
  const summary =
    (!error && listed.length > 0) || (!wide && showBrief) ? (
      <div
        data-testid="review-summary"
        className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 pl-1 text-body"
      >
        {!error && listed.length > 0 ? (
          <h3 className="m-0 text-body" style={semibold}>
            {t(scope?.kind === 'review' ? 'newChanges' : 'files', { count: listed.length })}
          </h3>
        ) : null}
        {!error && (counted.added || counted.removed) ? (
          <span className="flex gap-1 text-caption tabular-nums">
            {counted.added ? <span className="text-success">+{counted.added}</span> : null}
            {counted.removed ? <span className="text-destructive">−{counted.removed}</span> : null}
          </span>
        ) : null}
        {!wide ? facts : null}
        {live ? (
          <>
            {dot}
            <span className="text-caption text-muted-foreground">
              {tl('comments', { count: live })}
            </span>
          </>
        ) : null}
      </div>
    ) : null;
  const tools = (
    <>
      {range}
      {listed.length ? (
        <Tooltip content={tl('find')}>
          <Button
            variant={finds ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0 @max-[18rem]:max-h-[44px] @max-[18rem]:max-w-[44px]"
            aria-label={tl('find')}
            aria-expanded={finds}
            onClick={() => setFinding(!finds)}
          >
            <Search aria-hidden />
          </Button>
        </Tooltip>
      ) : null}
    </>
  );
  const commentsChanged = async () => {
    refreshRuns();
    await reloadComments();
    await onSessionChange?.();
  };
  const sent = comments.filter((c) => c.state !== 'draft');
  const waiting = sent.filter((c) => c.state === 'submitted').length;
  const fileLink: BriefFileLink = (file, source) => (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: session.sessionId }}
      state={past?.evidence ? reviewOpeningState(past.runId) : {}}
      search={reviewSessionSearch(
        past
          ? { scope: 'run', runId: past.runId, file }
          : { scope: scope?.kind === 'review' ? 'review' : 'session', file },
      )}
      onClick={(event) => {
        if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return;
        const report = past ? history.read.value : brief;
        setJump(
          report?.baseTree && report.headTree && source
            ? {
                from: report.baseTree,
                to: report.headTree,
                path: file,
                line: source.line,
                side: source.side,
                at: Date.now(),
              }
            : null,
        );
        setFromBrief({ readFor, file });
        setFinding(false);
      }}
    />
  );
  const canCaptureFromWhole =
    onOpenWholeBrief && copyKnown?.copy && mode === 'server' && !session.archivedAt;
  const records = (
    <>
      {past?.evidence && shown ? (
        <HistoricalBrief
          history={history}
          fileLink={fileLink}
          previewProjectId={canCaptureFromWhole ? session.projectId : undefined}
        />
      ) : null}
      {past && (past.checks.length || past.checkQueue.length) ? (
        <div data-evidence="checks" className="px-3 py-1.5 text-caption">
          <RunResultChecks checks={past.checks} queue={past.checkQueue} commandSaid={false} />
        </div>
      ) : null}
      {past?.observedCommands?.length ? (
        <div data-evidence="commands" className="px-3 py-1.5">
          <RunCommands run={past} />
        </div>
      ) : null}
      {past ? (
        <CriteriaEvidence
          brief={{ sessionId: session.sessionId, ...recordedCriteria(past.criteria) }}
          selection={{
            anchor: shown && past.criterion ? { ...past.criterion, at: seen.visit } : null,
            opened: past.criterion ? seen.visit : undefined,
            historical: pastNumber
              ? te('criteriaAtRun', { number: pastNumber })
              : te('criteriaAtThisRun'),
            unavailable: false,
          }}
        />
      ) : null}
      {sent.length ? (
        <EvidenceRow
          name="comments"
          icon={<MessageSquare />}
          title={tr('commentsHeading')}
          result={te(waiting ? 'commentsWaiting' : 'commentsDone', {
            count: waiting || sent.length,
          })}
        >
          <SentComments
            bare
            sessionId={session.sessionId}
            comments={comments}
            current={changes}
            onChange={commentsChanged}
          />
        </EvidenceRow>
      ) : null}
      {workspaces && mode === 'server' ? (
        <LspProposals
          key={`lsp:${session.sessionId}`}
          api={workspaces}
          sessionId={session.sessionId}
          version={version}
          onApplied={() => {
            setVersion((current) => current + 1);
            reading.again();
          }}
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
      {shown && (
        <Operations
          key={readFor}
          session={session}
          runNumber={runNumber}
          runId={scope?.kind === 'run' || scope?.kind === 'call' ? scope.runId : undefined}
          toolCallId={scope?.kind === 'call' ? scope.toolCallId : undefined}
          version={version}
        />
      )}
    </>
  );
  const evidencePane = own ? (
    <aside
      aria-labelledby={evidenceId}
      data-testid="review-evidence"
      className={cn(
        'min-w-0 pb-3 not-has-[[data-evidence]]:hidden',
        focused &&
          'mx-auto w-full max-w-(--chat-content-max-width) border-b border-border has-[[data-primary=composition]]:max-w-5xl',
        wide && 'col-start-3 row-start-1 min-h-0 scroll-py-2 overflow-auto border-l border-border',
      )}
    >
      <div
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 bg-background px-3 py-1.5',
          wide && 'sticky top-0 z-10',
        )}
      >
        <h3
          id={evidenceId}
          tabIndex={-1}
          ref={
            shown &&
            (past?.evidence || (briefRequested && reading.read.state !== 'loading')) &&
            anchor?.criterion === undefined &&
            !anchor?.guide
              ? anchor?.reveal
              : undefined
          }
          className="m-0 min-w-0 scroll-mt-2 text-body"
          style={semibold}
        >
          {past?.evidence && pastNumber
            ? te('runHeading', { number: pastNumber })
            : showBrief
              ? tb('tab')
              : te('heading')}
        </h3>
        {focused && mode === 'browser' ? (
          <StatusBadge status="simulated" label={shell('stateSimulated')} />
        ) : null}
        {focused && listed.length ? (
          <Button
            variant="ghost"
            onClick={() => {
              const item = unfilteredRow(listed.map(({ path }) => path));
              const fold = item?.closest('details');
              if (fold) fold.open = true;
              item?.focus({ preventScroll: true });
              item?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
            }}
          >
            <ArrowDown aria-hidden />
            {te('files')}
          </Button>
        ) : showBrief && !wide ? (
          <Button
            variant="ghost"
            aria-label={te('files')}
            onClick={() => jumpButton.current?.focus()}
          >
            <ArrowUp aria-hidden />
            {te('files')}
          </Button>
        ) : null}
        {showBrief && mode !== 'browser' ? (
          <Tooltip content={tb('readingView')}>
            <Button
              variant="ghost"
              size="icon"
              className="ms-auto"
              aria-label={tb('readingView')}
              render={<Link to="/review/$sessionId" params={{ sessionId: session.sessionId }} />}
            >
              <BookOpen aria-hidden />
            </Button>
          </Tooltip>
        ) : null}
        {wide && facts ? (
          <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1">{facts}</div>
        ) : null}
      </div>
      {evidence && whole ? (
        <BriefEvidence
          sessionId={session.sessionId}
          reading={reading}
          checksAtDecision={checksAtDecision}
          guideInNavigation={Boolean(guide)}
          fileLink={fileLink}
          shown={shown && briefRequested}
          criteriaUnavailable={criteriaUnavailable}
          onOpenChecks={onOpenView ? () => onOpenView('checks') : undefined}
        >
          {records}
        </BriefEvidence>
      ) : (
        records
      )}
    </aside>
  ) : null;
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
          data-review-root=""
          className="@container/review flex h-full min-h-0 min-w-0 flex-1 flex-col"
        >
          {rangeSlot && !noCopy
            ? createPortal(
                <>
                  {summary}
                  <div
                    className={cn(
                      'ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-1',
                      search.scope !== 'git' &&
                        search.scope !== 'call' &&
                        !search.compare &&
                        '@max-[18rem]:flex-nowrap @max-[18rem]:[&>div]:min-w-0',
                    )}
                  >
                    {tools}
                  </div>
                </>,
                rangeSlot,
              )
            : null}
          {rangeSlot === undefined ? (
            <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-2">
              {summary}
              {tools}
            </header>
          ) : null}
          {notice ? (
            <p
              role="status"
              className={cn(
                'm-0 shrink-0 px-3 py-1.5 text-caption wrap-anywhere',
                cannotCompare ? 'text-warning' : 'text-muted-foreground',
              )}
            >
              {notice}
            </p>
          ) : null}
          {criteriaUnavailable && (!evidence || noCopy) ? <CriteriaUnavailable /> : null}
          {runsLost ? (
            <p role="alert" className="m-0 p-3 text-body text-destructive">
              {ts('connectionLost')}
            </p>
          ) : null}
          {noCopy && rangeSlot !== undefined ? null : noCopy ? (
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
              {error.kind === 'git' ? tg(error.reason) : t('failed', { message: error.message })}
              <Button
                variant="tertiary"
                aria-label={error.kind === 'git' ? undefined : te('retryFiles')}
                onClick={error.kind === 'git' ? refreshGit : () => setVersion((n) => n + 1)}
              >
                {error.kind === 'git' ? tg('refresh') : t('retry')}
              </Button>
            </div>
          ) : null}
          <div
            className={cn(
              noCopy || (error && !showBrief) ? 'hidden' : 'flex',
              'min-h-0 flex-1 flex-col',
              wide && 'grid grid-rows-[minmax(0,1fr)_auto]',
              wide &&
                (own
                  ? 'grid-cols-[13rem_minmax(0,1fr)_19rem] @min-[1200px]/review:grid-cols-[16rem_minmax(0,1fr)_24rem]'
                  : 'grid-cols-[13rem_minmax(0,1fr)]'),
            )}
          >
            <div
              data-testid="review-stream"
              className={
                wide
                  ? 'contents'
                  : 'min-h-[min(8rem,40%)] min-w-0 flex-1 scroll-py-2 overflow-auto [container-type:size]'
              }
            >
              {focused ? evidencePane : null}
              {error ? null : (
                <>
                  <nav
                    ref={mountFiles}
                    aria-label={t('reviewHeading')}
                    className={cn(
                      'flex min-w-0 flex-col',
                      wide && 'col-start-1 row-span-2 row-start-1 min-h-0 border-r border-border',
                    )}
                  >
                    {brief && guide ? (
                      <ReviewGuideNav
                        brief={brief}
                        guide={guide}
                        shown={{
                          from: changes?.from ?? null,
                          to: changes?.to ?? null,
                          copyGeneration: copyKnown?.copyGeneration ?? null,
                        }}
                        wide={wide}
                        focused={focused}
                        current={
                          jump?.path === selected &&
                          jump?.from === changes?.from &&
                          jump?.to === changes?.to
                            ? (jump?.stop ?? null)
                            : null
                        }
                        actions={reading.guideActions}
                        onStop={(stop, key) => {
                          if (!changes?.from || !changes.to) return;
                          if (!wide) focusShownFile(stop.filePath);
                          choose(stop.filePath);
                          setJump({
                            from: changes.from,
                            to: changes.to,
                            path: stop.filePath,
                            side: 'head',
                            line: stop.startLine,
                            endLine: stop.endLine,
                            stop: key,
                            at: Date.now(),
                          });
                        }}
                        onUncovered={(paths) => {
                          const row = unfilteredRow(paths);
                          const fold = row?.closest('details');
                          if (fold) fold.open = true;
                          row?.focus();
                          reveal(row);
                        }}
                      />
                    ) : null}
                    <FileList
                      key={cannotCompare ? seen.visit : focused ? 'brief' : 'comparison'}
                      changes={changes}
                      groups={groups}
                      runLabel={(runId) =>
                        runNumber(runId) ? tw('runNumber', { number: runNumber(runId) }) : t('run')
                      }
                      compareLabel={(runId) =>
                        runNumber(runId)
                          ? t('compareRunNamed', {
                              run: tw('runNumber', { number: runNumber(runId) }),
                            })
                          : t('compareRun')
                      }
                      onRun={(runId) => setScope(`run:${runId}`)}
                      selected={focused && !search.file ? null : selected}
                      revealed={jump?.path === selected ? jump?.at : undefined}
                      reviewed={reviewed}
                      onChoose={choose}
                      finding={finds}
                      detail={wide ? undefined : detail}
                      above={
                        !wide &&
                        jump?.stop &&
                        jump.from === changes?.from &&
                        jump.to === changes?.to
                          ? { path: jump.path, node: <BackToGuide /> }
                          : undefined
                      }
                      search={
                        mode === 'server' && workspaces && own && changes?.from && changes.to ? (
                          <ComparisonSearch
                            sessionId={session.sessionId}
                            from={changes.from}
                            to={changes.to}
                            active={jump}
                            onJump={(next) => {
                              choose(next.path);
                              setJump(next);
                              setFinding(true);
                            }}
                          />
                        ) : null
                      }
                    />
                    {nextGitPage ? (
                      <Button variant="tertiary" onClick={() => setGitPage(nextGitPage)}>
                        {tg('history.more')}
                      </Button>
                    ) : null}
                  </nav>
                  {(wide || !listed.length) && !(requested?.pinnedPr && !prFiles) ? (
                    <section
                      aria-label={selected ?? t('chooseFile')}
                      className={cn(
                        'flex min-w-0 flex-col',
                        wide && 'col-start-2 row-span-2 row-start-1 min-h-0 overflow-hidden',
                      )}
                    >
                      {detail(selected)}
                    </section>
                  ) : null}
                </>
              )}
              {!focused ? evidencePane : null}
            </div>
            {own && changes && !error ? (
              <footer
                data-testid="review-actions"
                className={cn(
                  'min-w-0 border-border bg-background has-[button]:border-t',
                  wide ? 'col-start-3 row-start-2 border-l' : 'flex min-h-0 flex-col',
                )}
              >
                <ReviewBar
                  key={`decision:${session.sessionId}`}
                  session={session}
                  runs={runs}
                  runsReady={loadedRuns.sessionId === session.sessionId && !runsLost}
                  sourceRunId={thisRun}
                  comments={comments}
                  changes={changes}
                  changed={version}
                  comparisonReady={loadedChanges?.version === version && !error && !noCopy}
                  decidable={scope?.kind === 'session' && pinned}
                  judged={judged}
                  linked={Boolean(binding)}
                  folderFailed={folderFailed}
                  active={active}
                  runId={
                    cannotCompare
                      ? undefined
                      : numbered.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId
                  }
                  runNumber={(runId) => runNumber(runId) || undefined}
                  staleEvidence={checksAtDecision ? te('earlierChecks') : staleEvidence}
                  composing={composing}
                  commentSlot={setCommentSlot}
                  onConflict={() => {
                    setVersion((value) => value + 1);
                    reading.again();
                  }}
                  onCommentsChange={commentsChanged}
                  onOpenGit={onOpenView && mode !== 'browser' ? () => onOpenView('git') : undefined}
                  onOpenWhole={
                    scope?.kind === 'run' && copyKnown?.copy
                      ? past?.evidence && onOpenWholeBrief
                        ? onOpenWholeBrief
                        : () =>
                            onSearch({
                              scope: 'session',
                              runId: undefined,
                              toolCallId: undefined,
                              otherRunId: undefined,
                              file: selected ?? undefined,
                            })
                      : undefined
                  }
                  renderPart={
                    mode === 'server' && workspaces && selected && changes.from && changes.to
                      ? (close) => (
                          <HunkActions
                            key={`${session.sessionId}:${selected}:${changes.from}:${changes.to}`}
                            sessionId={session.sessionId}
                            projectId={session.projectId}
                            from={changes.from as string}
                            to={changes.to as string}
                            path={selected}
                            active={active}
                            said={hunkSaid?.path === selected ? hunkSaid.state : null}
                            onResult={(state) =>
                              setHunkSaid(state ? { path: selected, state } : null)
                            }
                            onApplied={() => {
                              setVersion((value) => value + 1);
                              reading.again();
                            }}
                            onAttach={onAttach}
                            onClose={close}
                          />
                        )
                      : undefined
                  }
                />
              </footer>
            ) : null}
          </div>
        </div>
      }
    />
  );
}

const WRITE_KINDS = new Set(['write', 'move', 'delete']);

function sameChanges(a: ChangeSetView, b: ChangeSetView) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Operations({
  session,
  runNumber,
  runId,
  toolCallId,
  version,
}: {
  session: WorkSession;
  runNumber: (runId: string) => number;
  runId?: string | undefined;
  toolCallId?: string | undefined;
  version: number;
}) {
  const t = useTranslations('Files');
  const ts = useTranslations('Sessions');
  const tr = useTranslations('RunResult');
  const te = useTranslations('ReviewEvidence');
  const format = useFormatter();
  const { workspaces } = useServices();
  const [limit, setLimit] = useState(50);
  const read = useReading(
    JSON.stringify([session.sessionId, runId, toolCallId]),
    String(version),
    async () =>
      uniqueFileOperations(
        (await workspaces?.fileOperations(
          session.sessionId,
          runId ? { runId, ...(toolCallId ? { toolCallId } : {}) } : undefined,
        )) ?? [],
      ),
    () => true,
  );
  const requests = new Map(
    session.entries.flatMap((entry) =>
      entry.runId && entry.intent !== 'steer' ? [[entry.runId, entry.text] as const] : [],
    ),
  );
  const shown = (read.state === 'failed' ? [] : (read.value ?? [])).filter(
    (op) => (!runId || op.run_id === runId) && (!toolCallId || op.tool_call_id === toolCallId),
  );
  if (shown.length === 0) return null;
  const uncertain = shown.filter((op) => op.state === 'uncertain').length;
  return (
    <EvidenceRow
      name="writes"
      icon={<FilePen />}
      title={t('operations')}
      tone={uncertain ? 'warn' : 'quiet'}
      result={
        uncertain
          ? te('writesUncertain', { count: uncertain })
          : te('writes', { count: shown.length })
      }
    >
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption">
        {shown.slice(0, limit).map((op) => (
          <li
            key={op.id}
            className={op.state === 'uncertain' ? 'text-warning' : 'text-muted-foreground'}
          >
            <details>
              <summary className="flex min-w-0 cursor-pointer items-baseline gap-2 rounded-sm hover:text-foreground">
                <FilePath
                  path={op.to_path ? `${op.path} → ${op.to_path}` : op.path}
                  className="flex-1 text-foreground"
                />
                <span className="shrink-0">
                  {[
                    t(`write.${WRITE_KINDS.has(op.kind) ? (op.kind as 'write') : 'write'}`),
                    op.state === 'applied' || op.state === 'uncertain'
                      ? null
                      : t(`writeState.${op.state}`),
                    runNumber(op.run_id)
                      ? ts('runNumber', { number: runNumber(op.run_id) })
                      : (requests.get(op.run_id) ?? t('run')),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <time dateTime={op.created_at} className="shrink-0 tabular-nums">
                  {format.dateTime(new Date(op.created_at), { timeStyle: 'medium' })}
                </time>
              </summary>
              <code className="break-all">
                {format.dateTime(new Date(op.created_at), {
                  dateStyle: 'short',
                  timeStyle: 'medium',
                })}
                {' · '}
                {op.id} · {op.execution_id ?? op.run_id}
              </code>
            </details>
            {op.state === 'uncertain' ? <span className="block">{t('uncertain')}</span> : null}
          </li>
        ))}
      </ul>
      {shown.length > limit && (
        <Button variant="ghost" onClick={() => setLimit(shown.length)}>
          {tr('more', { count: shown.length - limit })}
        </Button>
      )}
    </EvidenceRow>
  );
}
