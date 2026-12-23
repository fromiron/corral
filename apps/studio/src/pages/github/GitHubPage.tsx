import type { GitHubWorkList, GitHubWorkSource } from '@corral/contracts';
import {
  Badge,
  Button,
  cn,
  EmptyState,
  fontWeights,
  Page,
  SectionLabel,
} from '@corral/react/components';
import {
  CircleCheck,
  CircleDot,
  GitMerge,
  GitPullRequest,
  MessageCircle,
} from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useDeferredValue, useMemo, useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useCurrentProject, useProjectsVersion } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useReading } from '../../workbench/reading.ts';
import { useWorkspaceVersion } from '../../workbench/workspaceEvents.ts';
import { serverResult } from '../../workbench/workspaceReading.ts';
import { GitHubDetail } from './GitHubDetail.tsx';
import { ViewControls } from './ViewControls.tsx';
import {
  appendPage,
  type Filters,
  filterRows,
  group,
  initial,
  type Kind,
  keyOf,
  type Row,
} from './views.ts';

type Selection = { row: Row; origin: HTMLElement };
const recent = new WeakMap<object, Partial<Record<Kind, Filters>>>();
const sections = ['reviewRequested', 'assigned', 'mine', 'other'] as const;

function ListRow({ row, select, now }: { row: Row; select: (v: Selection) => void; now: Date }) {
  const { item, source } = row;
  const { pull } = item;
  const t = useTranslations('GitHubWork');
  const format = useFormatter();
  const Icon =
    item.state === 'merged'
      ? GitMerge
      : item.state === 'closed'
        ? CircleCheck
        : pull
          ? GitPullRequest
          : CircleDot;
  const checks = pull?.checks;
  const date = new Date(item.updatedAt);
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-haspopup="dialog"
        className="flex w-full min-w-0 items-start gap-3 rounded-lg p-3 text-left text-body hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--focus-ring)]"
        onClick={(e) => select({ row, origin: e.currentTarget })}
      >
        <Icon
          aria-hidden="true"
          className={cn(
            'mt-0.5 size-4 shrink-0',
            item.state === 'open' && !pull?.isDraft
              ? 'text-success'
              : item.state === 'merged'
                ? 'text-emphasis'
                : 'text-muted-foreground',
          )}
        />
        <span className="sr-only">{t(item.state)}</span>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-muted-foreground tabular-nums">#{item.number}</span>
            <span
              className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {item.title}
            </span>
            {pull?.isDraft ? <Badge size="compact">{t('draft')}</Badge> : null}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
            <span className="max-w-full truncate">{source.repository}</span>
            {item.author ? <span className="max-w-full truncate">@{item.author}</span> : null}
            {item.labels.slice(0, 3).map((label) => (
              <Badge key={label} size="compact" className="min-w-0 max-w-40 truncate">
                {label}
              </Badge>
            ))}
            {item.labels.length > 3 ? <span>+{item.labels.length - 3}</span> : null}
            {item.comments > 0 ? (
              <span
                className="inline-flex items-center gap-1"
                role="img"
                aria-label={t('commentsCount', { count: item.comments })}
              >
                <MessageCircle className="size-3" />
                {item.comments}
              </span>
            ) : null}
            {pull ? (
              <Badge
                size="compact"
                variant="dot"
                color={
                  checks === 'passed'
                    ? 'green'
                    : checks === 'failed'
                      ? 'red'
                      : checks === 'pending'
                        ? 'amber'
                        : 'gray'
                }
              >
                {t(checks ?? 'none')}
              </Badge>
            ) : null}
            {pull?.reviewDecision ? <span>{t(pull.reviewDecision)}</span> : null}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1 text-caption text-muted-foreground tabular-nums">
          {pull ? (
            <span className="flex flex-wrap justify-end gap-1">
              <span
                className="text-success"
                role="img"
                aria-label={t('added', { count: pull.additions })}
              >
                +{format.number(pull.additions)}
              </span>
              <span
                className="text-destructive"
                role="img"
                aria-label={t('removed', { count: pull.deletions })}
              >
                −{format.number(pull.deletions)}
              </span>
            </span>
          ) : null}
          <time
            dateTime={item.updatedAt}
            title={format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' })}
          >
            {format.relativeTime(date, now)}
          </time>
        </span>
      </button>
    </li>
  );
}

function Results({
  data,
  rows,
  append,
  filters,
  update,
}: {
  data: GitHubWorkList;
  rows: Row[];
  append: (source: GitHubWorkSource, page: GitHubWorkSource) => void;
  filters: Filters;
  update: (filters: Filters) => void;
}) {
  const t = useTranslations('GitHubWork');
  const format = useFormatter();
  const now = useNow({ updateInterval: 60000 });
  const { automation } = useServices();
  const [selection, select] = useState<Selection | null>(null);
  const sources = data.repositories;
  const navigation = useSettingsNavigation();
  const project = useCurrentProject();
  const [more, setMore] = useState('');
  const [failure, setFailure] = useState<'viewerChanged' | 'read_failed' | null>(null);
  const query = useDeferredValue(filters);
  const filtered = useMemo(() => filterRows(rows, query), [rows, query]);
  const visible = sources.filter((s) => !filters.repository || s.repository === filters.repository);
  const readable = visible.filter((s) => !s.failure);
  const next = async (source: GitHubWorkSource) => {
    if (!source.next || !automation || more) return;
    setMore(source.repository);
    setFailure(null);
    try {
      const continuation = await automation.githubWork({
        kind: data.kind,
        state: data.state,
        repository: source.repository,
        after: source.next,
      });
      const row = continuation.repositories[0];
      if (!row || row.failure) {
        setFailure('read_failed');
        return;
      }
      if (
        data.viewer !== continuation.viewer ||
        row.repository.toLowerCase() !== source.repository.toLowerCase()
      ) {
        setFailure('viewerChanged');
        return;
      }
      append(source, row);
    } catch {
      setFailure('read_failed');
    } finally {
      setMore('');
    }
  };
  if (!sources.length)
    return (
      <EmptyState
        title={t('noRepositories')}
        action={
          <Button
            size="compact"
            variant="tertiary"
            render={<Link {...navigation.link('workspace', project)} />}
          >
            {t('connect')}
          </Button>
        }
      />
    );
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap justify-between gap-2 text-caption text-muted-foreground">
        <span role="status">{t('stats', { repos: readable.length, items: filtered.length })}</span>
        <time dateTime={data.observedAt}>
          {t('observed', {
            time: format.dateTime(new Date(data.observedAt), { timeStyle: 'short' }),
          })}
        </time>
      </div>
      {visible
        .filter((s) => s.failure)
        .map((s) => (
          <p key={s.repository} role="alert" className="break-words text-body text-destructive">
            {s.repository} · {t(s.failure ?? 'read_failed')}
          </p>
        ))}
      {sections.map((section) => {
        const rows = filtered.filter((row) => group(row.item) === section);
        if (!rows.length) return null;
        return (
          <section key={section} className="grid min-w-0 gap-1">
            <div className="border-b border-border px-3 pb-2">
              <SectionLabel count={rows.length}>{t(section)}</SectionLabel>
            </div>
            <ul className="min-w-0 divide-y divide-border/50">
              {rows.map((row) => (
                <ListRow key={keyOf(row)} row={row} now={now} select={select} />
              ))}
            </ul>
          </section>
        );
      })}
      {!filtered.length && (!visible.length || readable.length > 0) ? (
        <EmptyState
          title={t(
            filters.state === 'open' && !sources.some((s) => s.items.length || s.failure)
              ? data.kind === 'issues'
                ? 'noIssues'
                : 'noPulls'
              : 'noMatches',
          )}
          action={
            <Button size="compact" variant="ghost" onClick={() => update(initial)}>
              {t('clear')}
            </Button>
          }
        />
      ) : null}
      {failure ? (
        <p role="alert" className="text-body text-destructive">
          {t(failure)}
        </p>
      ) : null}
      {readable
        .filter((s) => s.next)
        .map((s) => (
          <Button
            size="compact"
            variant="tertiary"
            key={s.repository}
            disabled={!!more}
            onClick={() => void next(s)}
          >
            {t('more', { repository: s.repository })}
          </Button>
        ))}
      {selection ? (
        <GitHubDetail
          row={selection.row}
          viewer={data.viewer}
          origin={selection.origin}
          close={() => {
            select(null);
            selection.origin.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function WorkList({ kind }: { kind: Kind }) {
  const t = useTranslations('GitHubWork');
  const shell = useTranslations('Shell');
  const services = useServices();
  const version = useProjectsVersion();
  const [filters, set] = useState(() => recent.get(services)?.[kind] ?? initial);
  const update = (value: Filters) => {
    recent.set(services, { ...recent.get(services), [kind]: value });
    set(value);
  };
  const [round, refresh] = useState(0);
  const key = JSON.stringify([kind, filters.state, round, version]);
  const entries = useReading(key, '', () =>
    services.mode === 'server'
      ? serverResult(services.automation?.githubWork({ kind, state: filters.state }))
      : Promise.resolve(null),
  );
  const [pages, setPages] = useState<{ first: GitHubWorkList; combined: GitHubWorkList }>();
  const data = pages && pages.first === entries.value ? pages.combined : entries.value;
  const sources = data?.repositories;
  const unlinked = sources?.length === 0;
  const workspace = useWorkspaceVersion();
  const [seen, setSeen] = useState(workspace);
  if (seen !== workspace) {
    setSeen(workspace);
    if (unlinked) refresh((r) => r + 1);
  }
  const rows = useMemo(
    () => sources?.flatMap((source) => source.items.map((item) => ({ item, source }))) ?? [],
    [sources],
  );
  return (
    <main className="min-h-0 min-w-0 flex-1">
      <Page
        title={shell(kind)}
        toolbar={
          services.mode === 'server' && !unlinked ? (
            <ViewControls
              kind={kind}
              storageKey={`corral:github-views:${services.workspaceId ?? 'local'}:${kind}`}
              filters={filters}
              update={update}
              loading={entries.state === 'loading'}
              rows={rows}
              repos={sources?.map((s) => s.repository) ?? []}
              refresh={() => refresh((r) => r + 1)}
            />
          ) : null
        }
      >
        {entries.state === 'loading' ? (
          <p role="status" className="text-body text-muted-foreground">
            {t('loading')}
          </p>
        ) : entries.state === 'failed' ? (
          <p role="alert" className="text-body text-destructive">
            {t('read_failed')}
          </p>
        ) : !data || !entries.value ? (
          <EmptyState title={t('demo')} />
        ) : (
          <Results
            key={key}
            data={data}
            rows={rows}
            filters={filters}
            update={update}
            append={(source, page) => {
              if (entries.value)
                setPages({
                  first: entries.value,
                  combined: {
                    ...data,
                    repositories: data.repositories.map((s) =>
                      s === source ? appendPage(s, page) : s,
                    ),
                  },
                });
            }}
          />
        )}
      </Page>
    </main>
  );
}
export function IssuesPage() {
  return <WorkList kind="issues" />;
}
export function PullsPage() {
  return <WorkList kind="pulls" />;
}
