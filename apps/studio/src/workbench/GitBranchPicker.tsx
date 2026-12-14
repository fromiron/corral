import type { FileBrowseScope } from '@corral/client';
import { isGitBranchName, type PullRequestBaseOption } from '@corral/contracts';
import { Select } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { branchLabel, INCLUDE_CHANGES, useGitRefs } from './gitBrowseData.ts';

export function GitBranchPicker({
  scope,
  value,
  onChange,
  original = false,
  disabled = false,
  pr,
}: {
  scope: FileBrowseScope;
  value: string;
  onChange(ref: string): void;
  original?: boolean;
  disabled?: boolean;
  pr?: {
    id: string;
    head: string;
    defaultBranch: string | null;
    options: readonly PullRequestBaseOption[];
  };
}) {
  const t = useTranslations('Git');
  const { mode, workspaces } = useServices();
  const tp = useTranslations('PullRequests.dialog');
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [cursor, setCursor] = useState({ offset: 0, previous: [] as string[] });
  const [revision, setRevision] = useState(0);
  const paging = useRef(false);
  const read = useGitRefs(scope, cursor.offset, revision, started && Boolean(workspaces?.gitRefs));
  const page = read.value;
  const refs = [
    ...new Set([
      ...cursor.previous,
      ...(page?.refs.map((tip) => tip.ref) ?? []),
      ...(value && value !== INCLUDE_CHANGES ? [value] : []),
    ]),
  ];
  const origin = 'refs/remotes/origin/';
  const options: { value: string; label: string; hint?: string }[] = [];
  if (pr) {
    const branches = new Set([
      pr.defaultBranch,
      ...pr.options.map((o) => o.branch),
      ...refs.filter((ref) => ref.startsWith(origin)).map((ref) => ref.slice(origin.length)),
      value,
    ]);
    for (const branch of branches) {
      if (!branch || branch === pr.head || !isGitBranchName(branch)) continue;
      const parent = pr.options.find((o) => o.branch === branch)?.parent;
      options.push({
        value: origin + branch,
        label: branch,
        ...(parent
          ? { hint: tp('baseParent', { title: parent.title }) }
          : branch === pr.defaultBranch
            ? { hint: tp('baseDefault') }
            : {}),
      });
    }
  } else for (const ref of refs) options.push({ value: ref, label: branchLabel(ref) });
  if (original && mode === 'server')
    options.unshift({ value: INCLUDE_CHANGES, label: t('includeChanges') });
  if (original) options.unshift({ value: 'original', label: t('originalHead') });
  if (read.state === 'failed') options.push({ value: 'retry', label: t('retry') });
  else if (page?.nextOffset != null) options.push({ value: 'more', label: t('moreBranches') });
  return (
    <Select
      {...(pr
        ? { id: pr.id, className: 'w-64 max-w-full' }
        : { size: 'compact' as const, variant: 'chip' as const })}
      label={pr ? tp('base') : t('baseBranch')}
      placeholder={pr ? tp('chooseBase') : t('baseBranch')}
      disabled={disabled}
      value={pr ? (value ? origin + value : null) : value || (original ? 'original' : null)}
      open={open}
      onOpenChange={(next) => {
        if (!next && paging.current) {
          paging.current = false;
          return;
        }
        if (next) setStarted(true);
        setOpen(next);
      }}
      options={options}
      onValueChange={(next) => {
        if (next === 'more' && page?.nextOffset != null) {
          paging.current = true;
          setCursor({ offset: page.nextOffset, previous: refs });
        } else if (next === 'retry') {
          paging.current = true;
          setRevision((r) => r + 1);
        } else if (pr) onChange(next.slice(origin.length));
        else onChange(next === 'original' ? '' : next);
      }}
    />
  );
}
