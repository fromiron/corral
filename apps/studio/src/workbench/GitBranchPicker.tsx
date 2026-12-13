import type { FileBrowseScope } from '@corral/client';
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
}: {
  scope: FileBrowseScope;
  value: string;
  onChange(ref: string): void;
  original?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations('Git');
  const { mode } = useServices();
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [cursor, setCursor] = useState({ offset: 0, previous: [] as string[] });
  const [revision, setRevision] = useState(0);
  const paging = useRef(false);
  const read = useGitRefs(scope, cursor.offset, revision, started);
  const page = read.value;
  const refs = [
    ...new Set([
      ...cursor.previous,
      ...(page?.refs.map((tip) => tip.ref) ?? []),
      ...(value && value !== INCLUDE_CHANGES ? [value] : []),
    ]),
  ];
  const options = refs.map((ref) => ({ value: ref, label: branchLabel(ref) }));
  if (original && mode === 'server')
    options.unshift({ value: INCLUDE_CHANGES, label: t('includeChanges') });
  if (original) options.unshift({ value: 'original', label: t('originalHead') });
  if (read.state === 'failed') options.push({ value: 'retry', label: t('retry') });
  else if (page?.nextOffset != null) options.push({ value: 'more', label: t('moreBranches') });
  return (
    <Select
      size="compact"
      variant="chip"
      label={t('baseBranch')}
      placeholder={t('baseBranch')}
      disabled={disabled}
      value={value || (original ? 'original' : null)}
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
        } else onChange(next === 'original' ? '' : next);
      }}
    />
  );
}
