import {
  ASSISTANT_PROJECT_ID,
  type SessionSearchHit,
  type SessionSearchSource,
} from '@corral/contracts';
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
  Input,
  rowClass,
  Switch,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRemembered } from '../pages/Workbench.tsx';
import { useServices } from '../services.tsx';
import { useAssistant } from './assistant.ts';
import { SessionTriageStatus } from './SessionTriageStatus.tsx';
import { useSessionSearch } from './searchData.ts';

const searchHitKey = (hit: SessionSearchHit) =>
  JSON.stringify([
    hit.sessionId,
    hit.kind,
    hit.runId,
    hit.entryId,
    hit.artifactVersionId,
    hit.sequence,
  ]);

export function groupSearchHits(hits: SessionSearchHit[]) {
  const groups = new Map<string, { sessionId: string; title: string; hits: SessionSearchHit[] }>();
  const seen = new Set<string>();
  for (const hit of hits) {
    const key = searchHitKey(hit);
    if (seen.has(key)) continue;
    seen.add(key);
    const group = groups.get(hit.sessionId) ?? {
      sessionId: hit.sessionId,
      title: hit.title,
      hits: [],
    };
    group.hits.push(hit);
    groups.set(hit.sessionId, group);
  }
  return [...groups.values()];
}

export function SearchExcerpt({
  text,
  query,
  matches,
}: {
  text: string;
  query: string;
  matches?: SessionSearchHit['excerptMatches'];
}) {
  if (matches) {
    const content: ReactNode[] = [];
    let offset = 0;
    for (const { start, end } of matches) {
      content.push(
        text.slice(offset, start),
        <mark key={`${start}:${end}`}>{text.slice(start, end)}</mark>,
      );
      offset = end;
    }
    content.push(text.slice(offset));
    return content;
  }
  const needle = query.trim().normalize('NFKC');
  if (!needle) return text;
  const literal = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.split(new RegExp(`(${literal})`, 'gi')).map((part, index) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: static text matches have no state or identity beyond their position
    index % 2 ? <mark key={index}>{part}</mark> : part,
  );
}

function SearchResult({
  hit,
  query,
  onNavigate,
}: {
  hit: SessionSearchHit;
  query: string;
  onNavigate(): void;
}) {
  const t = useTranslations('SessionSearch');
  const tw = useTranslations('Workbench');
  const assistant = useAssistant();
  const sources = hit.sources ?? [hit];
  const branch = hit.branch && !hit.excerpt.includes(hit.branch) ? hit.branch : null;
  const link = (source: SessionSearchSource, content: ReactNode) => (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: hit.sessionId }}
      search={
        source.entryId
          ? { message: source.entryId }
          : source.runId
            ? {
                panel: 'run',
                run: source.runId,
                view: source.artifactVersionId ? 'results' : 'run',
                result: source.artifactVersionId ?? undefined,
                atSeq: source.artifactVersionId ? undefined : (source.sequence ?? undefined),
              }
            : {}
      }
      onClick={onNavigate}
      className={cn(rowClass, 'block rounded-lg fill-group p-2')}
    >
      {content}
    </Link>
  );
  const content = (
    <>
      <span className="block text-caption text-muted-foreground">
        {hit.projectId === ASSISTANT_PROJECT_ID ? `${assistant.name} · ` : ''}
        {hit.runNumber ? `${tw('runNumber', { number: hit.runNumber })} · ` : ''}
        {[...new Set(sources.map((source) => t(`kind.${source.kind}`)))].join(' · ')}
        {hit.archived ? ` · ${t('archived')}` : ''}
        {sources.length > 1 ? ` · ${t('sourceCount', { count: sources.length })}` : ''}
      </span>
      <span className="block whitespace-pre-wrap break-words text-caption">
        <SearchExcerpt text={hit.excerpt} query={query} matches={hit.excerptMatches} />
      </span>
      {branch || hit.pullRequest ? (
        <span className="mt-1 flex flex-wrap gap-1">
          {branch ? (
            <Badge size="compact" color="gray">
              {branch}
            </Badge>
          ) : null}
          {hit.pullRequest ? (
            <Badge size="compact" color="gray">
              #{hit.pullRequest.number}
            </Badge>
          ) : null}
        </span>
      ) : null}
      {hit.triage?.reason && !hit.archived ? (
        <span className="block text-caption text-muted-foreground">
          <SessionTriageStatus triage={hit.triage} />
        </span>
      ) : null}
    </>
  );
  return sources.length > 1 ? (
    <details>
      <summary className="rounded-sm p-2">{content}</summary>
      <ul className="space-y-1 pl-3">
        {sources.map((source, index) => (
          <li key={JSON.stringify(source)}>
            {link(
              source,
              `${t(`kind.${source.kind}`)} · ${t('sourceNumber', { number: index + 1 })}`,
            )}
          </li>
        ))}
      </ul>
    </details>
  ) : (
    link(hit, content)
  );
}

export function SessionSearchDialog({
  open,
  onOpenChange,
  initialQuery,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  initialQuery: string;
}) {
  if (!open) return null;
  return (
    <OpenSessionSearch key={initialQuery} initialQuery={initialQuery} onOpenChange={onOpenChange} />
  );
}

function OpenSessionSearch({
  initialQuery,
  onOpenChange,
}: {
  initialQuery: string;
  onOpenChange(open: boolean): void;
}) {
  const t = useTranslations('SessionSearch');
  const { workspaces, workspaceId } = useServices();
  const [query, setQuery] = useState(initialQuery);
  const [settled, setSettled] = useState(initialQuery);
  const [choice, setPrivateText] = useRemembered<unknown>(
    `corral:private-transcript-search:${workspaceId ?? window.location.origin}`,
    false,
  );
  const privateText = choice === true;
  const [archived, setArchived] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [rebuildFailed, setRebuildFailed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  const read = useSessionSearch(
    workspaces && query.trim() && query === settled
      ? {
          query,
          includeTranscript: privateText,
          includeArchived: archived,
          offset,
        }
      : null,
    revision,
  );
  const result = read.state === 'ready' ? read.value : null;
  const error = read.state === 'failed' || rebuildFailed ? t('failed') : null;
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
        </DialogHeader>
        {/* The switches say what is searched; the result line names the scope it covered. */}
        <DialogPanel className="space-y-3">
          <Input
            aria-label={t('query')}
            value={query}
            maxLength={200}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
            }}
          />
          <div className="flex flex-wrap gap-3 text-body">
            <Switch
              label={t('private')}
              checked={privateText}
              onToggle={() => {
                setPrivateText(!privateText);
                setOffset(0);
              }}
            />
            <Switch
              label={t('archived')}
              checked={archived}
              onToggle={() => {
                setArchived(!archived);
                setOffset(0);
              }}
            />
          </div>
          {result ? (
            <p role="status" className="text-caption text-muted-foreground">
              {t(result.scope)} · {t('count', { count: result.total })}
            </p>
          ) : null}
          {result?.total === 0 && !privateText ? (
            <p role="status" className="text-caption">
              {t('privateEmpty')}
            </p>
          ) : null}
          <ul className="max-h-[50vh] space-y-3 overflow-y-auto">
            {groupSearchHits(result?.hits ?? []).map((group) => (
              <li key={group.sessionId}>
                <h3
                  className="text-subtitle"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  <SearchExcerpt text={group.title} query={query} />
                </h3>
                <ul className="space-y-1">
                  {group.hits.map((hit) => (
                    <li key={searchHitKey(hit)}>
                      <SearchResult
                        hit={hit}
                        query={query}
                        onNavigate={() => onOpenChange(false)}
                      />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button
              size="compact"
              variant="tertiary"
              disabled={!offset}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              {t('previous')}
            </Button>
            <Button
              size="compact"
              variant="tertiary"
              disabled={!result || offset + 50 >= result.total}
              onClick={() => setOffset(offset + 50)}
            >
              {t('next')}
            </Button>
            <Button
              size="compact"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setRebuildFailed(false);
                setBusy(true);
                void workspaces
                  ?.rebuildSessionSearch()
                  .then(() => setRevision((value) => value + 1))
                  .catch(() => setRebuildFailed(true))
                  .finally(() => setBusy(false));
              }}
            >
              {t('rebuild')}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}
