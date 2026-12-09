import type { FileBrowseScope } from '@corral/client';
import type { GitCommitPage, GitComparisonFile, GitComparisonInput } from '@corral/contracts';
import { Button, cn, Select } from '@corral/react/components';
import { lazy, Suspense, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRemembered } from '../pages/Workbench.tsx';
import { shortHash } from './automation.ts';
import { GitBranchPicker } from './GitBranchPicker.tsx';
import { useGitCommits, useGitComparison } from './gitBrowseData.ts';
import type { Read } from './reading.ts';

const Patch = lazy(() => import('./GitHistoryPatch.tsx'));
export type HistoryMode = 'working' | 'commits' | 'compareBranch';

function ReadState({ read, refresh }: { read: Read<unknown>; refresh(): void }) {
  const t = useTranslations('Git');
  if (read.state === 'loading')
    return (
      <p role="status" className="text-caption">
        {t('loading')}
      </p>
    );
  if (read.state !== 'failed') return null;
  const key =
    read.error?.code === 'REVISION_CONFLICT'
      ? 'history.changed'
      : read.error?.code === 'TARGET_NOT_FOUND'
        ? 'history.missing'
        : 'history.failed';
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-caption">
      {t(key)}
      <Button variant="tertiary" size="compact" onClick={refresh}>
        {t('refresh')}
      </Button>
    </div>
  );
}

function CommitList({
  scope,
  selected,
  choose,
}: {
  scope: FileBrowseScope;
  selected: string;
  choose(sha: string): void;
}) {
  const t = useTranslations('Git.history');
  const [cursor, setCursor] = useState<{
    offset: number;
    head?: string;
    before: GitCommitPage['commits'];
  }>({ offset: 0, before: [] });
  const [revision, setRevision] = useState(0);
  const read = useGitCommits(scope, cursor.head, cursor.offset, revision);
  const page = read.value;
  const commits = [...cursor.before, ...(page?.commits ?? [])];
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <ReadState
        read={read}
        refresh={() => {
          setCursor({ offset: 0, before: [] });
          setRevision(revision + 1);
        }}
      />
      {read.state === 'ready' && !commits.length ? (
        <p className="text-caption">{t('noCommits')}</p>
      ) : null}
      {commits.map((row) => (
        <Button
          key={row.sha}
          size="compact"
          variant="ghost"
          aria-pressed={selected === row.sha}
          className={cn('max-w-full justify-start', selected === row.sha && 'bg-selected')}
          onClick={() => choose(row.sha)}
        >
          <span className="truncate">{row.subject}</span>
          <code>{shortHash(row.sha)}</code>
        </Button>
      ))}
      {read.state === 'ready' && page?.nextOffset != null && page.head ? (
        <Button
          variant="tertiary"
          size="compact"
          onClick={() => setCursor({ offset: page.nextOffset!, head: page.head!, before: commits })}
        >
          {t('more')}
        </Button>
      ) : null}
      {page?.truncated ? <p className="text-caption">{t('recentLimit')}</p> : null}
    </div>
  );
}

function FilePatch({
  scope,
  query,
  wrap,
  refresh,
}: {
  scope: FileBrowseScope;
  query: GitComparisonInput;
  wrap: boolean;
  refresh(): void;
}) {
  const t = useTranslations('Git'),
    files = useTranslations('Files');
  const read = useGitComparison(scope, query, 0);
  const value = read.state === 'ready' && read.value.kind === 'patch' ? read.value : null;
  return (
    <section className="min-w-0" aria-label={query.path}>
      <ReadState read={read} refresh={refresh} />
      {value?.binary ? (
        <p className="text-caption">{files('binary')}</p>
      ) : value ? (
        <Suspense fallback={<p role="status">{t('loading')}</p>}>
          <Patch patch={value.patch} wrap={wrap} />
        </Suspense>
      ) : null}
      {value?.truncated ? <p className="text-caption">{t('history.partial')}</p> : null}
    </section>
  );
}

function Comparison({
  scope,
  basis,
  wrap,
  refresh,
}: {
  scope: FileBrowseScope;
  basis: GitComparisonInput;
  wrap: boolean;
  refresh(): void;
}) {
  const t = useTranslations('Git');
  const [page, setPage] = useState<{
    offset: number;
    before: GitComparisonFile[];
    from?: string;
    to?: string;
  }>({ offset: 0, before: [] });
  const [file, setFile] = useState<{ path: string; from: string; to: string } | null>(null);
  const [previousSpace, setPreviousSpace] = useState(basis.ignoreWhitespace);
  if (previousSpace !== basis.ignoreWhitespace) {
    setPreviousSpace(basis.ignoreWhitespace);
    setPage({ offset: 0, before: [] });
  }
  const read = useGitComparison(
    scope,
    {
      ...basis,
      offset: page.offset,
      ...(page.from && page.to ? { from: page.from, to: page.to } : {}),
    },
    0,
  );
  const found = read.value?.kind === 'files' ? read.value : null;
  const files = [...page.before, ...(found?.files ?? [])];
  return (
    <div className="min-w-0 space-y-2">
      <ReadState read={read} refresh={refresh} />
      {read.state === 'ready' && !files.length ? (
        <p className="text-caption">{t('noChanges')}</p>
      ) : null}
      {found ? (
        <div className="flex flex-col items-start gap-1">
          {files.map((row) => (
            <Button
              key={row.path}
              variant="ghost"
              size="compact"
              disabled={read.state !== 'ready'}
              aria-pressed={file?.path === row.path}
              className={cn('max-w-full justify-start', file?.path === row.path && 'bg-selected')}
              onClick={() => setFile({ path: row.path, from: found.from, to: found.to })}
            >
              <code className="truncate">{row.path}</code>
              {row.additions !== null ? (
                <span className="text-muted-foreground">
                  +{row.additions} −{row.deletions}
                </span>
              ) : null}
            </Button>
          ))}
          {found.nextOffset != null && read.state === 'ready' ? (
            <Button
              variant="tertiary"
              size="compact"
              onClick={() =>
                setPage({
                  offset: found.nextOffset!,
                  before: files,
                  from: found.from,
                  to: found.to,
                })
              }
            >
              {t('history.more')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {file && files.some((row) => row.path === file.path) ? (
        <FilePatch scope={scope} query={{ ...basis, ...file }} wrap={wrap} refresh={refresh} />
      ) : null}
    </div>
  );
}

export function GitHistoryBrowser({
  scope,
  mode,
  onMode,
}: {
  scope: FileBrowseScope;
  mode: HistoryMode;
  onMode(mode: HistoryMode): void;
}) {
  const t = useTranslations('Git.history');
  const [target, setTarget] = useState('');
  const [ignore, setIgnore] = useState(false);
  const [wrap, setWrap] = useRemembered('corral.git.wrap', true);
  const [version, setVersion] = useState(0);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <Select
          variant="chip"
          size="compact"
          label={t('source')}
          value={mode}
          options={(['working', 'commits', 'compareBranch'] as const).map((value) => ({
            value,
            label: t(value),
          }))}
          onValueChange={(value) => {
            setTarget('');
            onMode(value);
          }}
        />
        {mode === 'compareBranch' ? (
          <GitBranchPicker scope={scope} value={target} onChange={setTarget} />
        ) : null}
        {mode !== 'working' ? (
          <>
            <Button
              size="compact"
              variant="ghost"
              aria-pressed={ignore}
              onClick={() => setIgnore(!ignore)}
            >
              {t('whitespace')}
            </Button>
            <Button
              size="compact"
              variant="ghost"
              aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}
            >
              {t('wrap')}
            </Button>
          </>
        ) : null}
      </div>
      {mode === 'commits' ? (
        <CommitList scope={scope} selected={target} choose={setTarget} />
      ) : null}
      {mode !== 'working' && target ? (
        <Comparison
          key={JSON.stringify([mode, target, version])}
          scope={scope}
          basis={{
            ...(mode === 'commits' ? { commit: target } : { baseRef: target }),
            ignoreWhitespace: ignore,
          }}
          wrap={wrap}
          refresh={() => setVersion((v) => v + 1)}
        />
      ) : null}
    </div>
  );
}
