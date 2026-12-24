import type { FileListView } from '@corral/client';
import type { TextAttachment, TextRange, WorkspaceTarget } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import {
  Button,
  fontWeights,
  Input,
  Select,
  Textarea,
  Tooltip,
  useSize,
} from '@corral/react/components';
import { RefreshCw, Search, X } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslations } from 'use-intl';
import { useRemembered } from '../pages/Workbench.tsx';
import { useServices } from '../services.tsx';
import { formatChord } from '../shortcuts.ts';
import { ContentSearch } from './ContentSearch.tsx';
import { contentSearchTarget, usesSourceFolder } from './contentSearchTarget.ts';
import type { AttachmentCapture } from './context/bridge.ts';
import { publishTreeSource } from './DocumentHeader.tsx';
import { DocumentPanel } from './DocumentPanel.tsx';
import { DocumentCloseDialog } from './documents/DocumentCloseDialog.tsx';
import type { RecoveryDraft } from './documents/recovery.ts';
import { type CloseChoice, type DocumentBuffer, documentStore } from './documents/store.ts';
import { FileTree } from './FileTree.tsx';
import { type FolderListing, needsListing, visibleRows } from './fileTree.ts';
import { fileSourceKey, type TreeState, useTreeState } from './fileTreeState.ts';
import { useSettingsNavigation } from './navigation.ts';
import { openQuickOpen, takeFileReveal, useFileReveal } from './QuickOpen.tsx';
import { runResultFiles } from './runResults.ts';
import { SourceReadOnlyNote } from './SourceReadOnlyNote.tsx';
import { readSourceFilesAgain } from './session/sourceReread.ts';
import { useWorkspaceFiles } from './useWorkspaceFiles.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

const noDocuments = { documents: {} as Record<string, DocumentBuffer> };
const noSubscription = () => () => {};
const emptyDocuments = () => noDocuments;
const fileViewId = (sessionId: string, path: string) => JSON.stringify(['files', sessionId, path]);
const noPaths: ReadonlySet<string> = new Set();
const noListings: ReadonlyMap<string, FolderListing> = new Map();
const noRuns: readonly RunSummary[] = [];
const parentsOf = (path: string) =>
  path
    .split('/')
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join('/'));
const toggled = (paths: ReadonlySet<string>, path: string, on: boolean) => {
  const next = new Set(paths);
  if (on) next.add(path);
  else next.delete(path);
  return next;
};
/** Folder listings read for one root listing of one scope; a refresh starts again. */
interface FolderReads {
  base: FileListView;
  scopeKey: string;
  listings: ReadonlyMap<string, FolderListing>;
  loading: ReadonlySet<string>;
  failed: ReadonlySet<string>;
}
const freshReads = (base: FileListView, scopeKey: string): FolderReads => ({
  base,
  scopeKey,
  listings: noListings,
  loading: noPaths,
  failed: noPaths,
});

export interface FileReference {
  path: string;
  start: number;
  end: number;
}
export interface OpenDocumentRequest {
  documentKey: string;
  target: WorkspaceTarget;
  path: string;
}
export type SearchDocumentRequest = OpenDocumentRequest | { source: 'original'; path: string };
export const referenceText = ({ path, start, end }: FileReference) =>
  `@${path.includes(' ') ? JSON.stringify(path) : path}:L${start}${end === start ? '' : `-L${end}`}`;

/**
 * The 파일 tab: the folder tree, its head and the recovery cards. A file of the copy opens its
 * 문서 tab; a file of the source folder opens its read-only 문서 tab.
 */
export function FilePanel({
  projectId,
  sessionId,
  onReference,
  onAttach,
  onOpenDocument,
  onOpenOriginal,
  headEnd,
  runs = noRuns,
}: {
  projectId: string;
  sessionId: string;
  /** The session's runs, oldest first: a result file names its run by its number among them. */
  runs?: readonly RunSummary[];
  onReference: (reference: FileReference) => void;
  onAttach?: (attachment: TextAttachment, capture: AttachmentCapture) => void | Promise<void>;
  onOpenDocument?: (document: SearchDocumentRequest, range?: TextRange) => boolean;
  /** A file of the project's source folder opens its read-only 문서 tab. */
  onOpenOriginal?: (path: string) => boolean;
  /** At the head's end: the tree column's close. */
  headEnd?: ReactNode;
}) {
  const t = useTranslations('Desktop');
  const tf = useTranslations('Files');
  const place = useTranslations('Composer.workPlace');
  const tq = useTranslations('QuickOpen');
  const te = useTranslations('Documents');
  // A kept file's row grows with its path: the control height of the interface density is its least.
  const pathRow = useSize().variant === 'compact' ? 'min-h-7' : 'min-h-9';
  const ts = useTranslations('ContentSearch');
  const tw = useTranslations('Workbench');
  const navigation = useSettingsNavigation();
  const services = useServices();
  const { workspaces, mode, workspaceId } = services;
  const owner = workspaces && mode === 'server' ? documentStore(workspaces) : null;
  const { documents } = useSyncExternalStore(
    owner?.subscribe ?? noSubscription,
    owner?.getState ?? emptyDocuments,
    emptyDocuments,
  );
  const [savedSource, setSource] = useRemembered<'project' | 'session' | null>(
    fileSourceKey(sessionId),
    null,
  );
  const source = savedSource === 'project' || savedSource === 'session' ? savedSource : undefined;
  const [tree, updateTree] = useTreeState(sessionId);
  const { query, searchMode, resultsOn, filterClosed } = tree;
  const { scope, list, hasCopy, copy, binding, loading, error, refresh } = useWorkspaceFiles(
    projectId,
    sessionId,
    source,
    searchMode === 'names',
  );
  const setQuery = (next: string) => updateTree({ query: next });
  const setSearchMode = (next: TreeState['searchMode']) => updateTree({ searchMode: next });
  const setResultsOn = (next: boolean) => updateTree({ resultsOn: next });
  const setOpened = (next: (opened: TreeState['opened']) => TreeState['opened']) =>
    updateTree((state) => ({ opened: next(state.opened) }));
  const setFilterClosed = (
    next: (closed: TreeState['filterClosed']) => TreeState['filterClosed'],
  ) => updateTree((state) => ({ filterClosed: next(state.filterClosed) }));
  const [readError, setReadError] = useState<string | null>(null);
  const [retainedKey, setRetainedKey] = useState<string | null>(null);
  const [sessionRecoveries, setSessionRecoveries] = useState<RecoveryDraft[]>([]);
  const [recoveryReadError, setRecoveryReadError] = useState(false);
  const openEpoch = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Completed reads must not open a dock in another host or session.
  useEffect(
    () => () => {
      openEpoch.current++;
    },
    [owner, projectId, sessionId],
  );
  const [closing, setClosing] = useState<{ key: string; path: string } | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState(false);
  const refreshRecoveries = useCallback(async () => {
    if (!owner || !workspaceId) return;
    const candidates = await owner.sessionRecoveries({ hostId: workspaceId, projectId, sessionId });
    setSessionRecoveries(candidates);
    setRecoveryReadError(false);
  }, [owner, workspaceId, projectId, sessionId]);
  useEffect(() => {
    void list;
    void refreshRecoveries().catch(() => setRecoveryReadError(true));
  }, [refreshRecoveries, list]);
  const panel = useRef<HTMLDivElement>(null);
  // The tree: the root listing, plus each incomplete folder's own listing once it is expanded.
  const scopeKey = scope ? `${scope.kind}:${scope.id}` : '';
  const [reads, setReads] = useState<FolderReads>(() => freshReads(list, scopeKey));
  const folders =
    reads.base === list && reads.scopeKey === scopeKey ? reads : freshReads(list, scopeKey);
  const opened = tree.opened;
  const expanded = opened.scopeKey === scopeKey ? opened.paths : noPaths;
  // The Results filter: only the session copy has run writes to attribute.
  const resultsAvailable = scope?.kind === 'session';
  const results = resultsOn && resultsAvailable;
  const runKey = runs.map((run) => `${run.runId}:${run.status}`).join(',');
  const madeKey = `${scopeKey}:${runKey}`;
  /** `files` is null when the records could not be read: nothing is then attributed. */
  const [made, setMade] = useState<{ key: string; files: ReadonlyMap<string, string> | null }>();
  const madeFiles = made?.key === madeKey ? made.files : undefined;
  useEffect(() => {
    // A tree refresh or a run's start or end reads the records again.
    void list;
    if (!results || !workspaces) return;
    let live = true;
    const key = madeKey;
    void Promise.all([
      workspaces.fileOperations(sessionId),
      workspaces.changes(sessionId, { kind: 'session' }),
    ]).then(
      ([operations, changes]) => {
        if (live) setMade({ key, files: runResultFiles(operations, changes.files) });
      },
      () => {
        if (live) setMade({ key, files: null });
      },
    );
    return () => {
      live = false;
    };
  }, [results, workspaces, sessionId, madeKey, list]);
  const only = useMemo(
    () => (results ? new Set(madeFiles?.keys() ?? []) : undefined),
    [results, madeFiles],
  );
  const runNotes = useMemo(() => {
    if (!results || !madeFiles) return undefined;
    const notes = new Map<string, string>();
    for (const [path, runId] of madeFiles) {
      // The same number the run's status pill shows.
      const number = runs.findIndex((run) => run.runId === runId) + 1;
      if (number) notes.set(path, tw('runNumber', { number }));
    }
    return notes;
  }, [results, madeFiles, runs, tw]);
  const filterKey = `${results ? 'results' : ''}:${query}`;
  const collapsed = filterClosed.key === filterKey ? filterClosed.paths : noPaths;
  const filtering = Boolean(query.trim()) || results;
  const listings = useMemo(
    () => new Map<string, FolderListing>([['', list], ...folders.listings]),
    [list, folders.listings],
  );
  const treeRows = useMemo(
    () =>
      visibleRows(listings, {
        expanded,
        query,
        ...(only ? { only } : {}),
        collapsed,
        loading: folders.loading,
        failed: folders.failed,
      }),
    [listings, expanded, query, only, collapsed, folders.loading, folders.failed],
  );
  // Folders to read: the expanded ones, and while filtering for results, each result's folder.
  const reading = useMemo(() => {
    const paths = new Set(expanded);
    for (const path of only ?? []) {
      const folder = parentsOf(path).at(-1);
      if (folder) paths.add(folder);
    }
    return paths;
  }, [expanded, only]);
  useEffect(() => {
    if (!workspaces || !scope) return;
    const wanted = [...reading].filter(
      (path) =>
        needsListing(path, listings) && !folders.loading.has(path) && !folders.failed.has(path),
    );
    if (!wanted.length) return;
    const base = list;
    const key = scopeKey;
    // A read answers only the listing and scope it was asked for.
    const current = (state: FolderReads) => state.base === base && state.scopeKey === key;
    setReads((state) => {
      const start = current(state) ? state : freshReads(base, key);
      return { ...start, loading: new Set([...start.loading, ...wanted]) };
    });
    for (const path of wanted)
      void workspaces.listFiles(scope, path).then(
        (view) =>
          setReads((state) =>
            current(state)
              ? {
                  ...state,
                  listings: new Map(state.listings).set(path, view),
                  loading: toggled(state.loading, path, false),
                }
              : state,
          ),
        () =>
          setReads((state) =>
            current(state)
              ? {
                  ...state,
                  loading: toggled(state.loading, path, false),
                  failed: toggled(state.failed, path, true),
                }
              : state,
          ),
      );
  }, [workspaces, scope, scopeKey, list, reading, listings, folders.loading, folders.failed]);
  const toggleFolder = (path: string, open: boolean) => {
    if (filtering)
      setFilterClosed((state) => ({
        key: filterKey,
        paths: toggled(state.key === filterKey ? state.paths : noPaths, path, !open),
      }));
    else
      setOpened((state) => ({
        scopeKey,
        paths: toggled(state.scopeKey === scopeKey ? state.paths : noPaths, path, open),
      }));
    // Opening a folder that could not be read reads it again.
    if (open && folders.failed.has(path))
      setReads((state) => ({ ...state, failed: toggled(state.failed, path, false) }));
  };
  const scopeKind = scope?.kind;
  // The tree's select names its source; a document head beside it then names only another one.
  useEffect(
    () =>
      scopeKind
        ? publishTreeSource(sessionId, scopeKind === 'session' ? 'copy' : 'source')
        : undefined,
    [sessionId, scopeKind],
  );
  const currentCopy = (entry: DocumentBuffer | undefined) =>
    Boolean(
      entry &&
        copy &&
        !copy.missing &&
        !copy.removedAt &&
        entry.target.bindingId === copy.bindingId &&
        entry.target.copyGeneration === copy.copyGeneration,
    );
  const open = async (path: string, sessionFile = false) => {
    setReadError(null);
    if (onOpenDocument && owner && (scopeKind === 'session' || sessionFile)) {
      const epoch = openEpoch.current;
      try {
        const key = await owner.open(sessionId, path);
        if (openEpoch.current !== epoch) return;
        const entry = owner.getState().documents[key];
        // Whatever the file holds, a session-copy file has one home: its document tab.
        if (entry) {
          // The panel says why when no tab opens (its 20 문서 tabs).
          onOpenDocument({ documentKey: key, target: entry.target, path: entry.path });
          return;
        }
      } catch (failure) {
        if (openEpoch.current === epoch)
          setReadError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
    }
    if (onOpenOriginal && scopeKind === 'project') onOpenOriginal(path);
  };
  // Quick open shows a folder, or a source-folder file, here: in its tree, under its source.
  const reveal = useFileReveal(sessionId);
  const [revealed, setRevealed] = useState<{ path: string; seq: number } | null>(null);
  const switching = useRef<{ seq: number; scope: typeof scope } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Runs once per request, when its source is the one listed.
  useEffect(() => {
    if (!reveal || loading) return;
    if (scopeKind !== reveal.source) {
      // The tree lists the request's source first; a source still missing once it was read
      // again drops the request.
      if (switching.current?.seq === reveal.seq) {
        if (switching.current.scope !== scope) takeFileReveal(reveal.seq);
      } else if (savedSource === reveal.source) takeFileReveal(reveal.seq);
      else {
        switching.current = { seq: reveal.seq, scope };
        setSource(reveal.source);
      }
      return;
    }
    takeFileReveal(reveal.seq);
    setQuery('');
    setSearchMode('names');
    setOpened((state) => ({
      scopeKey,
      paths: new Set([
        ...(state.scopeKey === scopeKey ? state.paths : noPaths),
        ...parentsOf(reveal.path),
        ...(reveal.kind === 'folder' ? [reveal.path] : []),
      ]),
    }));
    setRevealed({ path: reveal.path, seq: reveal.seq });
    if (reveal.kind === 'file') void open(reveal.path);
  }, [reveal, loading, scopeKind, scopeKey, savedSource]);
  const retained = Object.values(documents).filter(
    (entry) =>
      entry.target.sessionId === sessionId &&
      (entry.dirty || entry.pendingSave) &&
      (!scope || !currentCopy(entry)),
  );
  /** Closes a kept draft's view (the drafts list, its close dialog). */
  const close = async (path: string, choice: CloseChoice | undefined, key: string) => {
    const entry = documents[key];
    if (!entry || !owner) return;
    setCloseBusy(true);
    setCloseError(false);
    try {
      const result = await owner.closeView(entry.key, fileViewId(sessionId, path), choice);
      if (result === 'closed') {
        setRetainedKey(null);
        setClosing(null);
        void refreshRecoveries().catch(() => setRecoveryReadError(true));
      } else if (result === 'cancelled') setClosing(null);
      else {
        setClosing({ key: entry.key, path });
        setCloseError(result === 'failed');
      }
    } catch {
      setClosing({ key: entry.key, path });
      setCloseError(true);
    } finally {
      setCloseBusy(false);
    }
  };
  const closingEntry = closing ? documents[closing.key] : undefined;
  const closeDialog = (
    <DocumentCloseDialog
      path={closing?.path ?? null}
      busy={closeBusy}
      failed={closeError || Boolean(closingEntry?.pendingSave)}
      saveDisabled={
        !currentCopy(closingEntry) ||
        Boolean(closingEntry?.pendingSave && !closingEntry?.canRetrySave)
      }
      discardDisabled={Boolean(closingEntry?.pendingSave)}
      finalFocus={() => panel.current?.querySelector<HTMLElement>('button') ?? false}
      onChoose={(choice) => closing && void close(closing.path, choice, closing.key)}
      onDismiss={() => setClosing(null)}
    />
  );
  const candidates = sessionRecoveries.filter(
    (candidate) =>
      !retained.some(
        (entry) => entry.key === candidate.documentKey && entry.text === candidate.text,
      ),
  );
  const recoveryCandidates =
    owner && candidates.length ? (
      <section className="flex min-w-0 flex-col gap-2 fill-group p-3" aria-label={te('recovery')}>
        <p className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {te('recovery')}
        </p>
        {candidates.map((candidate) => {
          const sameCopy = Boolean(
            copy &&
              !copy.missing &&
              !copy.removedAt &&
              candidate.target.bindingId === copy.bindingId &&
              candidate.target.copyGeneration === copy.copyGeneration,
          );
          return (
            <details key={candidate.id} className="min-w-0 text-caption">
              <summary
                className="cursor-pointer break-all py-2"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {candidate.path}
              </summary>
              <p className="mb-2 text-muted-foreground">
                {te(sameCopy ? 'recoveryHint' : 'previousCopyHint')}
              </p>
              <Textarea
                readOnly
                aria-label={te('draftContent')}
                value={candidate.text}
                className="font-mono text-caption"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {sameCopy ? (
                  <Button
                    variant="tertiary"
                    onClick={() => {
                      setSource('session');
                      void open(candidate.path, true);
                    }}
                  >
                    {te('openRecoveryFile')}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  onClick={() => {
                    void owner
                      .discardRecoveryCandidate(candidate)
                      .then(refreshRecoveries)
                      .catch(() => setRecoveryReadError(true));
                  }}
                >
                  {te('discardRecovery')}
                </Button>
              </div>
            </details>
          );
        })}
      </section>
    ) : null;
  const retainedDrafts =
    owner && retained.length ? (
      <section
        className="flex min-w-0 flex-col gap-2 fill-group p-3"
        aria-label={te(scope ? 'previousCopy' : 'preservedDrafts')}
      >
        <p className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {te(scope ? 'previousCopy' : 'preservedDrafts')}
        </p>
        <p className="text-caption text-muted-foreground">
          {te(scope ? 'previousCopyHint' : 'unavailableDraftHint')}
        </p>
        {retained.map((entry) => (
          <div key={entry.key} className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              className={`h-auto min-w-0 flex-1 justify-start whitespace-normal break-all text-left ${pathRow}`}
              onClick={() => setRetainedKey(entry.key)}
            >
              {entry.path}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('closeFile', { path: entry.path })}
              onClick={() => void close(entry.path, undefined, entry.key)}
            >
              <X />
            </Button>
          </div>
        ))}
        {retained.some((entry) => entry.key === retainedKey) && retainedKey ? (
          <DocumentPanel
            key={retainedKey}
            owner={owner}
            documentKey={retainedKey}
            viewId={fileViewId(sessionId, documents[retainedKey]?.path ?? '')}
            onReference={onReference}
            onAttach={onAttach}
            readOnlyTarget
          />
        ) : null}
      </section>
    ) : null;
  const fileSetup =
    searchMode === 'names' && scope?.kind === 'project' && !hasCopy && !loading ? (
      <SourceReadOnlyNote sessionId={sessionId} />
    ) : null;
  if (!scope && !loading)
    return (
      <div ref={panel} className="space-y-2 p-3 text-caption text-muted-foreground">
        {headEnd ? <div className="flex justify-end">{headEnd}</div> : null}
        {retainedDrafts}
        {recoveryCandidates}
        {recoveryReadError ? <p role="alert">{te('recoveryReadFailed')}</p> : null}
        {closeDialog}
        {error ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="m-0 text-destructive">
              {tf(
                error.what === 'folder'
                  ? 'folderReadFailed'
                  : error.what === 'copy'
                    ? 'copyReadFailed'
                    : 'listReadFailed',
                { message: error.message },
              )}
            </p>
            <Button variant="tertiary" onClick={readWorkspaceAgain}>
              {tf('retry')}
            </Button>
          </div>
        ) : (
          <p>{t('linkToBrowse')}</p>
        )}
        <Link {...navigation.link('project', projectId)} className="text-primary underline">
          {tf('openFolderSettings')}
        </Link>
      </div>
    );
  const searchModeControl = (
    <Select
      label={ts('mode')}
      className="min-w-0 max-w-full shrink-0"
      value={searchMode}
      onValueChange={setSearchMode}
      options={[
        { value: 'names' as const, label: ts('names') },
        { value: 'contents' as const, label: ts('contents') },
      ]}
    />
  );
  const searchTarget =
    scopeKind === 'project' && hasCopy
      ? null
      : contentSearchTarget(workspaceId, projectId, sessionId, copy, binding);
  const unreadable = copy?.missing
    ? 'worktreeUnreadable'
    : binding?.missing && usesSourceFolder(sessionId, binding)
      ? 'sourceUnreadable'
      : null;
  return (
    <div
      ref={panel}
      // Only the tree gives up height in a short pane; everything else keeps its own.
      className="flex min-h-0 flex-1 flex-col gap-2 [&>:not([role=tree])]:shrink-0"
      data-testid="file-panel"
    >
      {fileSetup}
      {retainedDrafts}
      {recoveryCandidates}
      {recoveryReadError ? (
        <p role="alert" className="text-caption text-danger">
          {te('recoveryReadFailed')}
        </p>
      ) : null}
      {/* The head in two rows: where the tree reads from with the panel's own tools, then what
          narrows the tree: the filter, how it matches and the Results filter (in contents
          mode, which replaces the tree, the content search takes the second row). */}
      <div className="flex min-w-0 items-center gap-2">
        {/* The picker gives up its width (its value truncates) so the tools keep their place. */}
        <div className="min-w-0">
          {searchMode === 'contents' ? (
            <span className="text-caption text-muted-foreground">
              {place(
                (scopeKind === 'project' && hasCopy) ||
                  (searchTarget && 'kind' in searchTarget) ||
                  unreadable === 'sourceUnreadable'
                  ? 'direct'
                  : 'worktree',
              )}
            </span>
          ) : (
            <Select
              label={t('fileSource')}
              variant="ghost"
              className="min-w-0 justify-start"
              value={scopeKind ?? 'project'}
              onValueChange={setSource}
              options={[
                { value: 'project' as const, label: t('sourceFolder') },
                ...(hasCopy ? [{ value: 'session' as const, label: t('sessionCopy') }] : []),
              ]}
            />
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Tooltip content={tq('title')} shortcut={formatChord({ mod: true, key: 'p' })}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={tq('title')}
              aria-keyshortcuts={
                /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+P' : 'Control+P'
              }
              onClick={openQuickOpen}
            >
              <Search />
            </Button>
          </Tooltip>
          <Tooltip content={t('refreshFiles')}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('refreshFiles')}
              onClick={() => {
                refresh();
                // The conversation's open source-folder 문서 tabs read their files again too.
                readSourceFilesAgain(sessionId);
              }}
            >
              <RefreshCw />
            </Button>
          </Tooltip>
          {headEnd}
        </div>
      </div>
      {searchMode === 'names' ? (
        // One row in any width the panel takes: the field gives up its width, never its row.
        <div className="flex min-w-0 items-center gap-2">
          {searchModeControl}
          <Input
            aria-label={t('filterFiles')}
            placeholder={t('filterFiles')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1"
          />
          {resultsAvailable ? (
            <Button
              variant={results ? 'secondary' : 'ghost'}
              aria-pressed={results}
              className="shrink-0"
              onClick={() => setResultsOn(!resultsOn)}
            >
              {tf('results')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {searchMode === 'contents' ? (
        searchTarget && workspaces && owner && onOpenDocument ? (
          <ContentSearch
            key={JSON.stringify(searchTarget)}
            api={workspaces}
            edits={workspaces}
            owner={owner}
            sessionId={sessionId}
            target={searchTarget}
            onOpenDocument={onOpenDocument}
            modeControl={searchModeControl}
          />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {searchModeControl}
              <Input
                disabled
                placeholder={ts('placeholder')}
                aria-label={ts('placeholder')}
                className="min-w-0 max-w-full flex-[1_0_10rem]"
              />
            </div>
            <p
              className="text-caption text-muted-foreground"
              role={unreadable ? 'alert' : undefined}
            >
              {ts(unreadable ?? (hasCopy ? 'needsCopy' : 'needsCopyPreparation'))}
            </p>
            {unreadable ? (
              <Button variant="tertiary" className="self-start" onClick={refresh}>
                {tf('retry')}
              </Button>
            ) : hasCopy && scopeKind === 'project' ? (
              <Button
                variant="tertiary"
                className="self-start"
                onClick={() => setSource('session')}
              >
                {ts('selectCopy')}
              </Button>
            ) : !hasCopy ? (
              <Button
                variant="tertiary"
                className="self-start"
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId }}
                    search={{ panel: 'changes' }}
                  />
                }
              >
                {ts('prepareCopy')}
              </Button>
            ) : null}
          </div>
        )
      ) : null}
      {searchMode === 'names' ? (
        <>
          {results && madeFiles === null ? (
            <p role="alert" className="p-2 text-caption text-danger">
              {tf('resultsFailed')}
            </p>
          ) : treeRows.length ? (
            <FileTree
              label={tf('tree')}
              rows={treeRows}
              active={null}
              onOpen={(path) => void open(path)}
              onToggle={toggleFolder}
              reveal={revealed}
              {...(runNotes ? { notes: runNotes } : {})}
            />
          ) : results && madeFiles === undefined ? (
            <p className="p-2 text-caption text-muted-foreground">{tf('folderLoading')}</p>
          ) : results ? (
            <p className="p-2 text-caption text-muted-foreground">{tf('noResultFiles')}</p>
          ) : !loading ? (
            <p className="p-2 text-caption text-muted-foreground">{t('noFiles')}</p>
          ) : null}
          {list.truncated ? (
            <p role="note" className="text-caption text-muted-foreground">
              {t('filesTruncated')}
            </p>
          ) : null}
        </>
      ) : null}
      {readError ? (
        <p role="alert" className="text-caption text-danger">
          {readError}
        </p>
      ) : null}
      {closeDialog}
    </div>
  );
}
