import { ApiError, type FileBrowseScope } from '@corral/client';
import type { GitCommitPage, GitComparisonInput } from '@corral/contracts';
import { Button, Select } from '@corral/react/components';
import { lazy, type ReactNode, Suspense, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { shortHash } from './automation.ts';
import { useGitCommits, useGitComparison } from './gitBrowseData.ts';

const Patch = lazy(() => import('./GitHistoryPatch.tsx'));

export function gitHistoryError(error: unknown) {
  const code = error instanceof ApiError ? error.code : undefined;
  return code === 'REVISION_CONFLICT'
    ? 'history.changed'
    : code === 'TARGET_NOT_FOUND'
      ? 'history.missing'
      : 'history.failed';
}

export function GitFilePatch({
  scope,
  query,
  revision,
  wrap,
  onRefresh,
}: {
  scope: FileBrowseScope;
  query: GitComparisonInput;
  revision: number;
  wrap: boolean;
  onRefresh: () => void;
}) {
  const t = useTranslations('Git');
  const files = useTranslations('Files');
  const read = useGitComparison(scope, query, revision);
  if (read.state === 'loading')
    return (
      <p role="status" className="p-3 text-caption">
        {t('loading')}
      </p>
    );
  if (read.state === 'failed')
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-caption">
        {t(gitHistoryError(read.error))}
        <Button variant="tertiary" onClick={onRefresh}>
          {t('refresh')}
        </Button>
      </div>
    );
  if (read.value.kind !== 'patch') return null;
  return (
    <>
      {read.value.binary ? (
        <p className="p-3 text-caption">{files('binary')}</p>
      ) : (
        <Suspense
          fallback={
            <p role="status" className="p-3 text-caption">
              {t('loading')}
            </p>
          }
        >
          <Patch patch={read.value.patch} wrap={wrap} />
        </Suspense>
      )}
      {read.value.truncated ? <p className="p-3 text-caption">{t('history.partial')}</p> : null}
    </>
  );
}

export function GitCommitPicker({
  scope,
  value,
  onChange,
}: {
  scope: FileBrowseScope;
  value: string;
  onChange(sha: string): void;
}) {
  const t = useTranslations('Git');
  const ts = useTranslations('ReviewScope');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<{
    offset: number;
    head?: string;
    before: GitCommitPage['commits'];
  }>({ offset: 0, before: [] });
  const [revision, setRevision] = useState(0);
  const paging = useRef(false);
  const read = useGitCommits(scope, cursor.head, cursor.offset, revision);
  const page = read.value;
  const commits = [...cursor.before, ...(page?.commits ?? [])];
  const options: { value: string; label: string; hint?: ReactNode; disabled?: boolean }[] =
    commits.map((row) => ({
      value: row.sha,
      label: row.subject,
      hint: <span className="font-mono">{shortHash(row.sha)}</span>,
    }));
  if (value && !commits.some((row) => row.sha === value))
    options.unshift({ value, label: shortHash(value) });
  if (read.state === 'failed') options.push({ value: 'retry', label: t('retry') });
  else if (page?.nextOffset != null && page.head)
    options.push({ value: 'more', label: t('history.more') });
  else if (read.state === 'ready' && !commits.length)
    options.push({ value: 'none', label: t('history.noCommits'), disabled: true });
  return (
    <Select
      size="compact"
      variant="chip"
      label={ts('commit')}
      placeholder={ts('commit')}
      value={value || null}
      open={open}
      onOpenChange={(next) => {
        if (!next && paging.current) {
          paging.current = false;
          return;
        }
        setOpen(next);
      }}
      options={options}
      onValueChange={(next) => {
        if (next === 'more' && page?.nextOffset != null && page.head) {
          paging.current = true;
          setCursor({ offset: page.nextOffset, head: page.head, before: commits });
        } else if (next === 'retry') {
          paging.current = true;
          setRevision((count) => count + 1);
        } else onChange(next);
      }}
    />
  );
}
