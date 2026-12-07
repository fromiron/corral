import type { ComparisonSearchMatch, ComparisonSearchResult } from '@corral/contracts';
import { cn, fontWeights, Input } from '@corral/react/components';
import { useCallback, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';

export interface ComparisonJump {
  from: string;
  to: string;
  path: string;
  side: 'base' | 'head';
  line: number;
  at: number;
}

type Search =
  | { phase: 'searching'; from: string; to: string }
  | { phase: 'done'; from: string; to: string; result: ComparisonSearchResult }
  | { phase: 'failed'; from: string; to: string; message: string };

const semibold = { fontVariationSettings: fontWeights.semibold };

export interface ComparisonRow {
  side: 'base' | 'head';
  line: number;
  matches: ComparisonSearchMatch[];
}

const LEAD = 8;

export function groupByFile(matches: readonly ComparisonSearchMatch[]) {
  const files = new Map<string, Map<string, ComparisonRow>>();
  for (const match of matches) {
    const rows = files.get(match.path) ?? new Map<string, ComparisonRow>();
    files.set(match.path, rows);
    const key = `${match.side}:${match.line}`;
    const row = rows.get(key) ?? { side: match.side, line: match.line, matches: [] };
    rows.set(key, row);
    row.matches.push(match);
  }
  return [...files].map(([path, rows]) => ({ path, rows: [...rows.values()] }));
}

export function previewSegments(row: ComparisonRow, query: string, caseSensitive: boolean) {
  const [first] = row.matches;
  if (!first) return [];
  const text = first.preview;
  const start = first.column - 1 - Math.min(first.column - 1, 120);
  const same = (value: string) =>
    caseSensitive ? value === query : value.toLowerCase() === query.toLowerCase();
  const hits = row.matches
    .map((match) => ({
      from: match.column - 1 - start,
      to: match.column - 1 - start + match.length,
    }))
    .filter((hit) => hit.from >= 0 && hit.to <= text.length && same(text.slice(hit.from, hit.to)));
  const segments: { at: number; text: string; hit: boolean }[] = [];
  let at = 0;
  for (const hit of hits) {
    if (hit.from < at) continue;
    if (hit.from > at) segments.push({ at, text: text.slice(at, hit.from), hit: false });
    segments.push({ at: hit.from, text: text.slice(hit.from, hit.to), hit: true });
    at = hit.to;
  }
  if (at < text.length) segments.push({ at, text: text.slice(at), hit: false });
  const lead = segments[0];
  if (lead && !lead.hit) {
    const trimmed = lead.text.trimStart();
    lead.text = hits.length && trimmed.length > LEAD ? `…${trimmed.slice(-LEAD)}` : trimmed;
  }
  return segments;
}

export function ComparisonSearch({
  sessionId,
  from,
  to,
  onJump,
}: {
  sessionId: string;
  from: string;
  to: string;
  onJump: (jump: ComparisonJump) => void;
}) {
  const t = useTranslations('Review');
  const { workspaces } = useServices();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Search | null>(null);
  const request = useRef<AbortController | null>(null);
  const shown = search && search.from === from && search.to === to ? search : null;
  const release = useCallback(() => () => request.current?.abort(), []);
  const run = async () => {
    if (!workspaces || !query) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSearch({ phase: 'searching', from, to });
    try {
      const result = await workspaces.searchComparison(
        sessionId,
        { from, to, query, caseSensitive: false },
        controller.signal,
      );
      if (request.current === controller) setSearch({ phase: 'done', from, to, result });
    } catch (failure) {
      if (request.current !== controller || controller.signal.aborted) return;
      setSearch({
        phase: 'failed',
        from,
        to,
        message: failure instanceof Error ? failure.message : String(failure),
      });
    }
  };
  const result = shown?.phase === 'done' ? shown.result : null;
  return (
    <search aria-label={t('search.title')} className="flex min-w-0 shrink-0 flex-col gap-1 p-2">
      <form
        ref={release}
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <Input
          type="search"
          aria-label={t('search.title')}
          placeholder={t('search.placeholder')}
          maxLength={200}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>
      {shown ? (
        <p
          role={shown.phase === 'failed' ? 'alert' : 'status'}
          className={cn(
            'm-0 px-1 text-caption',
            shown.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {shown.phase === 'searching'
            ? t('search.searching')
            : shown.phase === 'failed'
              ? t('search.failed', { message: shown.message })
              : t('search.summary', {
                  matches: shown.result.matches.length,
                  searched: shown.result.searchedFiles,
                  total: shown.result.totalFiles,
                })}
          {result?.truncated ? (
            <span data-testid="comparison-search-truncated" className="text-warning">
              {' · '}
              {t('search.truncated')}
            </span>
          ) : null}
        </p>
      ) : null}
      {result?.matches.length ? (
        <div className="flex max-h-72 min-w-0 flex-col gap-2 overflow-auto">
          {groupByFile(result.matches).map((group) => (
            <section key={group.path} aria-label={group.path} className="flex min-w-0 flex-col">
              <h4
                className="m-0 truncate px-1 font-mono text-caption"
                style={semibold}
                title={group.path}
              >
                {group.path}
              </h4>
              <ul className="m-0 flex list-none flex-col p-0">
                {group.rows.map((row) => (
                  <li key={`${row.side}:${row.line}`}>
                    <button
                      type="button"
                      data-testid="comparison-search-match"
                      aria-label={t('search.open', {
                        path: group.path,
                        side: row.side,
                        line: row.line,
                      })}
                      onClick={() =>
                        onJump({
                          from,
                          to,
                          path: group.path,
                          side: row.side,
                          line: row.line,
                          at: Date.now(),
                        })
                      }
                      className="grid w-full min-w-0 grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-1.5 rounded-sm px-1 py-0.5 text-left text-caption hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span
                        className={cn(
                          'font-mono',
                          row.side === 'base' ? 'text-destructive' : 'text-success',
                        )}
                      >
                        {row.side}
                      </span>
                      <span className="text-muted-foreground tabular-nums">L{row.line}</span>
                      <span className="truncate whitespace-pre font-mono">
                        {previewSegments(row, result.query, result.caseSensitive).map((segment) =>
                          segment.hit ? (
                            <mark
                              key={segment.at}
                              className="rounded-xs bg-warning/30 text-foreground"
                            >
                              {segment.text}
                            </mark>
                          ) : (
                            <span key={segment.at}>{segment.text}</span>
                          ),
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </search>
  );
}
