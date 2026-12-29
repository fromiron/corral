import type { WorkspacesApi } from '@corral/client';
import type {
  ContentSearchMatch,
  ContentSearchResult,
  ContentSearchTarget,
  FileEditProposal,
  TextRange,
} from '@corral/contracts';
import { Button, Input, Switch } from '@corral/react/components';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslations } from 'use-intl';
import type { DocumentStore } from './documents/store.ts';
import { EditProposals } from './EditProposalReview.tsx';
import type { SearchDocumentRequest } from './FilePanel.tsx';
import { useWorkspaceSearch } from './searchData.ts';
import { useVirtualRowFocus, virtualRows } from './virtualRows.ts';

const focusSearchInput = (input: HTMLInputElement | null) => input?.focus();

const sessionOpenEpoch = new Map<string, number>();

const nextOpenEpoch = (sessionId: string) => {
  const next = (sessionOpenEpoch.get(sessionId) ?? 0) + 1;
  sessionOpenEpoch.set(sessionId, next);
  return next;
};

const targetKey = (target: ContentSearchTarget) =>
  'kind' in target
    ? JSON.stringify(['project', target.id, target.bindingId])
    : JSON.stringify([
        target.hostId,
        target.projectId,
        target.bindingId,
        target.sessionId,
        target.copyGeneration,
      ]);

export function ContentSearch({
  api,
  edits,
  owner,
  sessionId,
  target,
  onOpenDocument,
  modeControl,
  targetLabel,
}: {
  api: Pick<WorkspacesApi, 'readDocument'>;
  edits?: Pick<WorkspacesApi, keyof WorkspacesApi>;
  owner: DocumentStore;
  sessionId: string;
  target: ContentSearchTarget;
  onOpenDocument: (document: SearchDocumentRequest, range?: TextRange) => boolean;
  modeControl?: ReactNode;
  targetLabel?: string;
}) {
  const { contents } = useWorkspaceSearch(sessionId);
  const source = 'kind' in target;
  const canReplace = typeof edits?.previewFileEdits === 'function';
  const hasHistory = typeof edits?.fileEditProposals === 'function';
  const t = useTranslations('ContentSearch');
  const te = useTranslations('FileEdits');
  const files = useTranslations('Files');
  const replacementId = useId();
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [composing, setComposing] = useState(false);
  const [selected, setSelected] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const itemId = useId();
  const [result, setResult] = useState<ContentSearchResult | null>(null);
  const [phase, setPhase] = useState<'idle' | 'searching' | 'preparing'>('idle');
  const [replacement, setReplacement] = useState('');
  const [proposal, setProposal] = useState<FileEditProposal | null>(null);
  const prepared = useRef<{ key: string; requestId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  const scope = `${targetKey(target)}:${JSON.stringify([query, caseSensitive])}`;
  const current = useRef(scope);
  current.current = scope;
  const scroll = useRef<HTMLDivElement>(null);
  const pendingKey = useRef<number | null>(null);
  const focusVisibleRow = useVirtualRowFocus();
  const hasDraft = useSyncExternalStore(
    owner.subscribe,
    () =>
      Object.values(owner.getState().documents).some(
        (entry) =>
          targetKey(entry.target) === targetKey(target) &&
          (entry.dirty || entry.saving || entry.pendingSave),
      ),
    () => false,
  );
  const syncSelection = (list: Virtualizer<HTMLDivElement, Element>) => {
    if (
      scroll.current &&
      list.scrollRect &&
      scroll.current.clientHeight > 0 &&
      Math.abs(scroll.current.clientHeight - list.scrollRect.height) > 1
    )
      return;
    const { visible } = virtualRows(list);
    if (pendingKey.current !== null) {
      if (visible.some((item) => item.index === pendingKey.current)) pendingKey.current = null;
      return;
    }
    const first = visible[0];
    if (first)
      setSelected((index) => (visible.some((item) => item.index === index) ? index : first.index));
  };
  const rows = useVirtualizer({
    count: result?.matches.length ?? 0,
    getScrollElement: () => scroll.current,
    estimateSize: () => 52,
    overscan: 6,
    onChange: (list) => syncSelection(list),
  });
  const mounted = rows.getVirtualItems();
  const active = mounted.find((item) => item.index === selected);
  const resolveActiveMatch = () => {
    if (!result) return undefined;
    if (pendingKey.current !== null) return result.matches[pendingKey.current];
    const { visible } = virtualRows(rows);
    const chosen = visible.some((item) => item.index === selected)
      ? selected
      : (visible[0]?.index ?? selected);
    return result.matches[chosen];
  };
  const hasMatches = Boolean(result?.matches.length);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new host or search must cancel previous reads.
  useEffect(() => {
    ++epoch.current;
    pendingKey.current = null;
    request.current?.abort();
    setResult(null);
    setProposal(null);
    setPhase(query && !composing ? 'searching' : 'idle');
    setError(null);
    setFailed(false);
    setSelected(0);
    if (query && !composing) timer.current = window.setTimeout(() => void search(), 150);
    return () => {
      window.clearTimeout(timer.current);
      ++epoch.current;
      request.current?.abort();
    };
  }, [scope, api, contents, composing]);
  const cancel = () => {
    ++epoch.current;
    request.current?.abort();
    setResult(null);
    window.clearTimeout(timer.current);
    setPhase('idle');
    setError(null);
  };
  const search = async () => {
    if (!query || query.length > 200 || composing) return;
    window.clearTimeout(timer.current);
    setFailed(false);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const revision = ++epoch.current;
    const queryId = `search_${crypto.randomUUID().replaceAll('-', '')}`;
    setResult(null);
    setPhase('searching');
    setError(null);
    try {
      const found = await contents({ target, queryId, query, caseSensitive }, controller.signal);
      if (controller.signal.aborted || revision !== epoch.current || current.current !== scope)
        return;
      if (
        found.queryId !== queryId ||
        targetKey(found.target) !== targetKey(target) ||
        found.query !== query ||
        found.caseSensitive !== caseSensitive
      ) {
        setError(t('stale'));
        return;
      }
      setResult(found);
    } catch {
      if (!controller.signal.aborted && revision === epoch.current && current.current === scope)
        setFailed(true);
    } finally {
      if (revision === epoch.current && current.current === scope) setPhase('idle');
    }
  };
  const affectedDraft = (paths: string[]) =>
    Object.values(owner.getState().documents).some(
      (entry) =>
        targetKey(entry.target) === targetKey(target) &&
        paths.includes(entry.path) &&
        (entry.dirty || entry.saving || entry.pendingSave || entry.conflict),
    );
  const previewReplace = async () => {
    if (
      source ||
      !edits ||
      !result ||
      result.truncated ||
      !result.matches.length ||
      phase === 'preparing'
    )
      return;
    if (affectedDraft(result.matches.map((match) => match.path))) {
      setError(te('dirty'));
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const revision = ++epoch.current;
    const key = `${scope}:${result.queryId}:${replacement}`;
    if (prepared.current?.key !== key)
      prepared.current = { key, requestId: `edit_${crypto.randomUUID().replaceAll('-', '')}` };
    setError(null);
    setPhase('preparing');
    try {
      const response = await edits.previewFileEdits(
        target.sessionId,
        {
          kind: 'replace',
          target,
          requestId: prepared.current.requestId,
          query: result.query,
          caseSensitive: result.caseSensitive,
          replacement,
        },
        controller.signal,
      );
      if (controller.signal.aborted || revision !== epoch.current || current.current !== scope)
        return;
      const candidate = response.proposals[0];
      if (!candidate) {
        setError(te('noActions'));
        return;
      }
      if (
        targetKey(candidate.target) !== targetKey(target) ||
        candidate.source.kind !== 'replace' ||
        candidate.source.query !== result.query ||
        candidate.source.caseSensitive !== result.caseSensitive ||
        candidate.source.replacement !== replacement
      ) {
        setError(te('changed'));
        return;
      }
      if (affectedDraft(candidate.files.map((file) => file.path))) {
        setError(te('dirty'));
        return;
      }
      setProposal(candidate);
    } catch (failure) {
      if (!controller.signal.aborted && revision === epoch.current && current.current === scope)
        setError(failure instanceof Error ? failure.message : te('failed'));
    } finally {
      if (revision === epoch.current && current.current === scope) setPhase('idle');
    }
  };
  const open = async (match: ContentSearchMatch) => {
    const revision = epoch.current;
    const opening = nextOpenEpoch(sessionId);
    const currentResult = () =>
      opening === sessionOpenEpoch.get(sessionId) &&
      revision === epoch.current &&
      current.current === scope;
    setError(null);
    try {
      if (source) {
        if (!onOpenDocument({ source: 'original', path: match.path }, match.range))
          setError(t('openFailed'));
        return;
      }
      const file = await api.readDocument(sessionId, match.path);
      if (!currentResult()) return;
      if (
        targetKey(file.target) !== targetKey(target) ||
        file.path !== match.path ||
        file.version?.sha256 !== match.sha256
      ) {
        setError(t('stale'));
        return;
      }
      const key = await owner.open(target.sessionId, match.path);
      if (!currentResult()) return;
      let entry = owner.getState().documents[key];
      if (
        entry &&
        targetKey(entry.target) === targetKey(target) &&
        !entry.dirty &&
        !entry.pendingSave &&
        entry.baseHash !== match.sha256
      ) {
        await owner.refresh(key);
        if (!currentResult()) return;
        entry = owner.getState().documents[key];
      }
      if (
        !entry ||
        targetKey(entry.target) !== targetKey(target) ||
        entry.baseHash !== match.sha256
      ) {
        setError(t('stale'));
        return;
      }
      if (entry.dirty || entry.pendingSave) {
        setError(t('draft'));
        return;
      }
      if (
        !onOpenDocument({ documentKey: key, target: entry.target, path: entry.path }, match.range)
      )
        setError(t('openFailed'));
    } catch (failure) {
      if (currentResult()) setError(failure instanceof Error ? failure.message : t('openFailed'));
    }
  };
  const handleResultKey = (event: KeyboardEvent<HTMLInputElement | HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    const input = event.currentTarget instanceof HTMLInputElement;
    if (input && event.key === 'Escape' && !targetLabel && query) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      setQuery('');
      return;
    }
    if (event.key === 'Enter' || (!input && event.key === ' ')) {
      event.preventDefault();
      const targetMatch = resolveActiveMatch();
      if (targetMatch) void open(targetMatch);
      else if (!hasMatches && phase !== 'searching') void search();
      return;
    }
    if (
      event.key === 'PageDown' ||
      event.key === 'PageUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      pendingKey.current = null;
      return;
    }
    const count = result?.matches.length ?? 0;
    if (!count || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const next = (selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    pendingKey.current = virtualRows(rows).visible.some((item) => item.index === next)
      ? null
      : next;
    setSelected(next);
    scroll.current?.scrollIntoView?.({ block: 'nearest' });
    rows.scrollToIndex(next, { align: 'auto' });
  };
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto"
      onWheel={() => {
        pendingKey.current = null;
      }}
      onPointerDown={() => {
        pendingKey.current = null;
      }}
      onScroll={() => syncSelection(rows)}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (composing) return;
          const targetMatch = resolveActiveMatch();
          if (targetMatch) void open(targetMatch);
          else if (!hasMatches) void search();
        }}
        className="flex shrink-0 min-w-0 flex-col gap-2"
      >
        <div className={`flex min-w-0 flex-wrap items-center gap-2${targetLabel ? ' pr-8' : ''}`}>
          {modeControl}
          {targetLabel ? (
            <span className="shrink-0 text-caption text-muted-foreground">{targetLabel}</span>
          ) : null}
          <Input
            ref={targetLabel ? focusSearchInput : undefined}
            type="search"
            role="combobox"
            aria-controls={hasMatches ? itemId : undefined}
            aria-expanded={hasMatches}
            aria-activedescendant={active ? `${itemId}-${active.index}` : undefined}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setQuery(event.currentTarget.value);
              setComposing(false);
            }}
            onKeyDown={handleResultKey}
            aria-label={t('placeholder')}
            placeholder={t('placeholder')}
            maxLength={200}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 max-w-full flex-[1_0_10rem]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Switch
            label={t('caseSensitive')}
            checked={caseSensitive}
            onToggle={() => setCaseSensitive(!caseSensitive)}
          />
          {phase === 'preparing' ? (
            <Button type="button" variant="ghost" onClick={cancel}>
              {te('cancel')}
            </Button>
          ) : null}
        </div>
      </form>
      {hasDraft ? <p className="text-caption text-muted-foreground">{t('diskOnly')}</p> : null}
      {failed ? (
        <div role="alert" className="flex items-center gap-2 text-caption">
          <span>{t(source ? 'sourceUnreadable' : 'worktreeUnreadable')}</span>
          <Button variant="ghost" onClick={() => void search()}>
            {files('retry')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
      <p role="status" className="text-caption text-muted-foreground">
        {phase === 'preparing'
          ? te('previewing')
          : phase === 'searching'
            ? t('searching')
            : result && (result.matches.length || result.skippedFiles || result.truncated)
              ? `${t('summary', {
                  matches: result.matches.length,
                  scanned: result.scannedFiles,
                })}${result.skippedFiles > 0 ? t('skipped', { skipped: result.skippedFiles }) : ''}`
              : null}
      </p>
      {result?.truncated ? (
        <p role="note" className="text-caption text-warning">
          {t('truncated')}
        </p>
      ) : null}
      {!source &&
      edits &&
      ((result?.matches.length && canReplace) || (!targetLabel && hasHistory)) ? (
        <details className="fill-group shrink-0 p-2">
          <summary className="cursor-pointer text-caption">{t('replace')}</summary>
          {result?.matches.length && canReplace ? (
            <div className="mt-2 flex flex-col gap-2">
              <label htmlFor={replacementId} className="flex flex-col gap-1 text-caption">
                {te('replacement')}
                <Input
                  id={replacementId}
                  aria-label={te('replacement')}
                  value={replacement}
                  onChange={(event) => {
                    setReplacement(event.target.value);
                    ++epoch.current;
                    request.current?.abort();
                    setPhase('idle');
                    setProposal(null);
                  }}
                />
              </label>
              <p className="text-caption text-muted-foreground">{te('savedOnly')}</p>
              <Button
                variant="tertiary"
                disabled={result.truncated || phase === 'preparing'}
                onClick={() => void previewReplace()}
              >
                {te('previewReplace')}
              </Button>
            </div>
          ) : null}
          {hasHistory ? (
            <EditProposals
              api={edits}
              owner={owner}
              target={target}
              proposal={proposal}
              onConsumed={() => setProposal(null)}
            />
          ) : null}
        </details>
      ) : null}
      {result && hasMatches ? (
        <div
          ref={scroll}
          id={itemId}
          role="listbox"
          data-inline-listbox
          onScroll={() => syncSelection(rows)}
          className="max-h-[50vh] min-h-14 flex-1 overflow-auto overscroll-contain"
          aria-label={t('contents')}
        >
          <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
            {mounted.map((row) => {
              const match = result.matches[row.index];
              if (!match) return null;
              const nameStart = match.path.lastIndexOf('/') + 1;
              const isActive = selected === row.index;
              return (
                <button
                  key={`${match.path}:${match.range.startLine}:${match.range.startColumn}`}
                  ref={isActive ? focusVisibleRow : undefined}
                  type="button"
                  id={`${itemId}-${row.index}`}
                  role="option"
                  title={`${match.path}:${match.range.startLine}:${match.range.startColumn}`}
                  tabIndex={isActive ? 0 : -1}
                  aria-selected={isActive}
                  onFocus={() => setSelected(row.index)}
                  onKeyDown={handleResultKey}
                  aria-label={t('open', {
                    path: match.path,
                    line: match.range.startLine,
                    column: match.range.startColumn,
                  })}
                  onClick={() => void open(match)}
                  style={{
                    position: 'absolute',
                    top: row.start,
                    left: 0,
                    width: '100%',
                    height: row.size,
                  }}
                  className="flex min-w-0 flex-col justify-center gap-1 rounded-sm px-2 text-left text-caption hover:bg-card aria-selected:bg-hover"
                >
                  <span className="flex w-full">
                    <span className="flex min-w-0">
                      {nameStart > 0 ? (
                        <bdi className="truncate">{match.path.slice(0, nameStart)}</bdi>
                      ) : null}
                      <bdi className="max-w-full shrink-0 truncate">
                        {match.path.slice(nameStart)}
                      </bdi>
                    </span>
                    <span className="shrink-0">
                      :{match.range.startLine}:{match.range.startColumn}
                    </span>
                  </span>
                  <span className="w-full truncate whitespace-pre font-mono text-muted-foreground">
                    {match.preview}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : result ? (
        <p role="status" className="p-2 text-caption text-muted-foreground">
          {t('empty')}
        </p>
      ) : null}
    </div>
  );
}
