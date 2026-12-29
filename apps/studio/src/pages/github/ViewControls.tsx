import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  InputField,
  InputGroup,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Select,
  Tooltip,
} from '@corral/react/components';
import { ChevronDown, ListFilter, Pin, RefreshCw, Search, Trash2 } from '@corral/react/icons';
import { useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import { type Filters, initial, type Kind, type Row, readViews, type View } from './views.ts';

const viewsChanged = 'corral:github-views';
function watchViews(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener(viewsChanged, notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener(viewsChanged, notify);
  };
}

function SavedViews({
  storageKey,
  filters,
  update,
}: {
  storageKey: string;
  filters: Filters;
  update: (f: Filters) => void;
}) {
  const t = useTranslations('GitHubWork');
  const saved = useSyncExternalStore(
    watchViews,
    () => JSON.stringify(readViews(storageKey)),
    () => '[]',
  );
  const views: View[] = JSON.parse(saved);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [failed, setFailed] = useState(false);
  const sameName = (v: View) => v.name.toLowerCase() === name.trim().toLowerCase();
  const duplicate = views.some(sameName);
  const store = (remove?: string) => {
    try {
      const current = readViews(storageKey);
      if (remove === undefined && current.some(sameName)) {
        window.dispatchEvent(new Event(viewsChanged));
        return false;
      }
      const next =
        remove === undefined
          ? [...current, { name: name.trim(), filters }]
          : current.filter((v) => v.name !== remove);
      localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(viewsChanged));
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  };
  return (
    <>
      <Menu>
        <MenuTrigger render={<Button variant="tertiary" size="compact" />}>
          <Pin />
          {t('views')}
          <ChevronDown />
        </MenuTrigger>
        <MenuPopup align="end">
          {views.map((v) => (
            <MenuItem key={v.name} onClick={() => update(v.filters)}>
              {v.name}
            </MenuItem>
          ))}
          {views.length > 0 ? <MenuSeparator /> : null}
          <MenuItem
            onClick={() => {
              setName('');
              setFailed(false);
              setOpen(true);
            }}
          >
            {t('saveView')}
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[min(94vw,420px)]">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() && !duplicate && store()) setOpen(false);
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('saveView')}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <InputGroup>
                <InputField
                  index={0}
                  label={t('viewName')}
                  value={name}
                  onChange={setName}
                  maxLength={48}
                />
              </InputGroup>
              {duplicate || failed ? (
                <p className="text-caption text-destructive" role="alert">
                  {t(duplicate ? 'duplicate' : 'saveFailed')}
                </p>
              ) : null}
              {views.length ? (
                <ul className="mt-4 grid gap-1">
                  {views.map((v) => (
                    <li key={v.name} className="flex items-center justify-between gap-3 text-body">
                      <span className="truncate">{v.name}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-compact"
                        aria-label={t('delete', { name: v.name })}
                        onClick={() => store(v.name)}
                      >
                        <Trash2 />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button type="submit" disabled={!name.trim() || duplicate}>
                {t('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ViewControls({
  kind,
  storageKey,
  rows,
  repos,
  filters,
  update,
  refresh,
  loading,
}: {
  kind: Kind;
  storageKey: string;
  rows: Row[];
  repos: string[];
  filters: Filters;
  update: (next: Filters) => void;
  refresh: () => void;
  loading: boolean;
}) {
  const t = useTranslations('GitHubWork');
  const pulls = kind === 'pulls';
  const searchLabel = t(pulls ? 'searchPulls' : 'searchIssues');
  const patch = (next: Partial<Filters>) => update({ ...filters, ...next });
  const count = (['role', 'checks', 'label', 'person', 'state'] as const).filter(
    (k) => filters[k] !== initial[k],
  ).length;
  const [expanded, setExpanded] = useState(count > 0);
  const choices = (
    all: 'allRepositories' | 'allLabels' | 'anyone',
    values: string[],
    value: string,
  ) => [
    { value: '', label: t(all) },
    ...[...new Set([...values, value].filter(Boolean))]
      .sort()
      .map((value) => ({ value, label: value })),
  ];
  const sort: Filters['sort'][] = ['recent', 'oldest', 'comments'];
  if (pulls) sort.push('changes');
  const roles: Filters['role'][] = ['all', pulls ? 'reviewRequested' : 'assigned', 'mine'];
  const checks: Filters['checks'][] = ['allChecks', 'passed', 'failed', 'pending', 'none'];
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 basis-64 grow items-center gap-2">
          <InputGroup className="min-w-0 grow">
            <InputField
              index={0}
              icon={Search}
              type="search"
              label={searchLabel}
              labelHidden
              placeholder={t('hint', { name: searchLabel, example: 'label:bug' })}
              value={filters.search}
              onChange={(search) => patch({ search })}
            />
          </InputGroup>
          <Tooltip content={t('refresh')}>
            <Button
              aria-label={t('refresh')}
              variant="ghost"
              size="icon-compact"
              disabled={loading}
              onClick={refresh}
            >
              <RefreshCw />
            </Button>
          </Tooltip>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:gap-1 max-sm:[&_button]:px-1.5">
          <Select
            label={t('sort')}
            variant="chip"
            value={filters.sort}
            onValueChange={(sort) => patch({ sort })}
            options={sort.map((value) => ({ value, label: t(value) }))}
          />
          <Button
            size="compact"
            variant="tertiary"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <ListFilter />
            {t('filters')}
            {count ? ' · ' + count : null}
          </Button>
          <SavedViews
            storageKey={storageKey}
            filters={filters}
            update={(next) => {
              update(next);
              setExpanded(true);
            }}
          />
          <Select
            className="max-w-44 max-sm:max-w-28"
            label={t('repository')}
            variant="chip"
            placeholder={t('allRepositories')}
            value={filters.repository}
            onValueChange={(repository) => patch({ repository })}
            options={choices('allRepositories', repos, filters.repository)}
          />
        </div>
      </div>
      {expanded ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
          <Select
            label={t('state')}
            variant="chip"
            value={filters.state}
            onValueChange={(state) => patch({ state })}
            options={[
              { value: 'open', label: t('open') },
              { value: 'closed', label: t(pulls ? 'closedAndMerged' : 'closed') },
            ]}
          />
          <Select
            label={t('role')}
            variant="chip"
            value={filters.role}
            onValueChange={(role) => patch({ role })}
            options={roles.map((value) => ({ value, label: t(value) }))}
          />
          <Select
            label={t('labels')}
            variant="chip"
            placeholder={t('allLabels')}
            value={filters.label}
            onValueChange={(label) => patch({ label })}
            options={choices(
              'allLabels',
              rows.flatMap((r) => r.item.labels),
              filters.label,
            )}
          />
          <Select
            label={t('person')}
            variant="chip"
            placeholder={t('anyone')}
            value={filters.person}
            onValueChange={(person) => patch({ person })}
            options={choices(
              'anyone',
              rows.flatMap(({ item }) =>
                item.author ? [item.author, ...item.assignees] : item.assignees,
              ),
              filters.person,
            )}
          />
          {pulls ? (
            <Select
              label={t('checks')}
              variant="chip"
              value={filters.checks}
              onValueChange={(checks) => patch({ checks })}
              options={checks.map((value) => ({ value, label: t(value) }))}
            />
          ) : null}
          <Button variant="ghost" size="compact" onClick={() => update(initial)}>
            {t('clear')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
