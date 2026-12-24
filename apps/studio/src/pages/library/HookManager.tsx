import type { HarnessApi } from '@corral/client';
import type { HarnessEntryView } from '@corral/contracts';

import {
  Badge,
  Button,
  EmptyState,
  EmptyView,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Switch,
} from '@corral/react/components';
import { Boxes, Ellipsis, Zap } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useManagementConfirmation } from '../../workbench/harness/ConfirmAction.tsx';
import { EntryContent, entryId, entryKey } from '../../workbench/harness/EntryContent.tsx';
import { PackageManager } from '../../workbench/harness/PackageManager.tsx';
import { ResourceEditor } from '../../workbench/harness/ResourceEditor.tsx';
import { operationId } from '../../workbench/harness/Target.tsx';
import { LibraryGroup, LibraryItem, LibrarySplit } from '../../workbench/LibrarySplit.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';

const madeInCorral = ({ resource }: HarnessEntryView) =>
  resource.sourceLabel === 'Created in Corral' || resource.sourceLabel === 'Edited copy';

export function HookManager({ api, toolbar }: { api: HarnessApi; toolbar: HTMLElement | null }) {
  const t = useTranslations('Resources'),
    h = useTranslations('Harness');
  const more = useTranslations('Library.skills');
  const navigation = useSettingsNavigation();
  const confirmation = useManagementConfirmation();
  const [entries, setEntries] = useState<HarnessEntryView[]>([]),
    [loaded, setLoaded] = useState(false);
  const [selection, setSelection] = useState(''),
    [search, setSearch] = useState(''),
    [archived, setArchived] = useState(false);
  const [version, refresh] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [editor, setEditor] = useState<{ entry?: HarnessEntryView } | null>(null);
  const alive = useRef(true),
    add = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    void version;
    void api.entries().then(
      (value) => {
        if (active) {
          setEntries(value.filter((entry) => entry.kind === 'extension'));
          setLoaded(true);
        }
      },
      (e) => active && setError(e.message),
    );
    return () => {
      active = false;
    };
  }, [api, version]);
  const selected = entries.find((entry) => entryId(entry) === selection);
  // Only an exact match: a package's hash meant for the package list never picks its entry.
  const carried = useRef(navigation.item);
  const chosenRow = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!loaded || !carried.current) return;
    const item = carried.current;
    carried.current = undefined;
    const entry = entries.find((value) => entryId(value) === item);
    if (!entry) return;
    setArchived(Boolean(entry.archivedAt));
    setSelection(item);
    requestAnimationFrame(() => chosenRow.current?.scrollIntoView?.({ block: 'nearest' }));
  }, [loaded, entries]);
  useEffect(() => {
    if (!selection || entries.some((entry) => entryId(entry) === selection)) return;
    const sameBundle = entries.find((entry) => selection.startsWith(`${entry.resourceHash}:`));
    if (sameBundle) setSelection(entryId(sameBundle));
  }, [entries, selection]);
  const filtered = entries.filter(
    (entry) =>
      Boolean(entry.archivedAt) === archived &&
      `${entry.name} ${entry.description} ${entry.resource.name}`
        .toLocaleLowerCase()
        .includes(search.toLocaleLowerCase()),
  );
  const runSettingsTask = useSettingsTask('resources:extension');

  async function work(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await runSettingsTask(action);
      if (alive.current) refresh((n) => n + 1);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const trust = (entry: HarnessEntryView) =>
    void work(() => api.trust(entry.resourceHash, !entry.resource.trustedAt));
  const archive = (entry: HarnessEntryView) => {
    const save = () =>
      void work(() =>
        api.archiveEntry(
          entryKey(entry),
          entry.managementRevision,
          !entry.archivedAt,
          operationId(),
        ),
      );
    if (entry.archivedAt) save();
    else confirmation.request(t('archiveConfirm'), save);
  };
  const none = loaded && entries.length === 0;
  const wasNone = useRef(none);
  useLayoutEffect(() => {
    if (wasNone.current && !none && document.activeElement === document.body) add.current?.focus();
    wasNone.current = none;
  }, [none]);
  const [hooks, extensions] = [true, false].map((written) =>
    filtered.filter((entry) => madeInCorral(entry) === written),
  );
  const shelf = (title: string, shown: HarnessEntryView[] = []) =>
    shown.length ? (
      <LibraryGroup title={title} count={shown.length}>
        {shown.map((entry) => (
          <LibraryItem
            key={entryId(entry)}
            id={entryId(entry)}
            ref={selection === entryId(entry) ? chosenRow : undefined}
            tile={madeInCorral(entry) ? <Zap /> : <Boxes />}
            name={entry.name}
            note={
              entry.description ||
              (entry.profiles.length
                ? t('profileCount', { count: entry.profiles.length })
                : t('unused'))
            }
            status={
              entry.archivedAt ? (
                <Badge variant="dot" size="compact" color="gray" className="shrink-0">
                  {t('archived')}
                </Badge>
              ) : entry.resource.trustedAt ? null : (
                <Badge variant="dot" size="compact" color="amber" className="shrink-0">
                  {h('untrusted')}
                </Badge>
              )
            }
            chosen={selected === entry}
            onClick={() => setSelection(entryId(entry))}
          />
        ))}
      </LibraryGroup>
    ) : null;
  const list = (
    <div className="flex min-w-0 flex-col gap-6">
      {!loaded ? (
        error ? null : (
          <p role="status" className="text-body text-muted-foreground">
            {h('busy')}
          </p>
        )
      ) : none ? (
        <EmptyView
          title={t('emptyHooks')}
          action={{ label: t('addHook'), onClick: () => setEditor({}), ref: add }}
        />
      ) : filtered.length ? (
        <>
          {shelf(t('hookGroup'), hooks)}
          {shelf(t('extensionGroup'), extensions)}
        </>
      ) : (
        <EmptyState title={t(search ? 'noMatches' : archived ? 'noArchived' : 'onlyArchived')} />
      )}
      <PackageManager api={api} onChanged={() => refresh((n) => n + 1)} />
    </div>
  );
  return (
    <div className="grid min-w-0 gap-4">
      {toolbar && !none
        ? createPortal(
            <>
              {entries.some((entry) => entry.archivedAt) ? (
                <Switch
                  label={t('showArchived')}
                  size="compact"
                  checked={archived}
                  onToggle={() => setArchived(!archived)}
                />
              ) : null}
              <Input
                type="search"
                aria-label={t('search')}
                size="compact"
                className="w-44"
                value={search}
                placeholder={t('search')}
                onChange={(e) => setSearch(e.target.value)}
              />
              <Button
                ref={add}
                {...settingsRowTarget(navigation.item, 'hook-list')}
                size="compact"
                onClick={() => setEditor({})}
              >
                {t('addHook')}
              </Button>
            </>,
            toolbar,
          )
        : null}
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      <LibrarySplit
        list={list}
        onClose={() => setSelection('')}
        detail={
          selected && {
            id: entryId(selected),
            label: selected.name,
            actions: (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-compact"
                      aria-label={more('more')}
                      disabled={busy}
                    />
                  }
                >
                  <Ellipsis />
                </MenuTrigger>
                <MenuPopup align="end" className="w-44">
                  <MenuItem onClick={() => setEditor({ entry: selected })}>
                    {t('editCopy')}
                  </MenuItem>
                  {selected.resource.trustedAt ? (
                    <MenuItem onClick={() => trust(selected)}>{h('revoke')}</MenuItem>
                  ) : null}
                  <MenuItem onClick={() => archive(selected)}>
                    {t(selected.archivedAt ? 'restore' : 'archive')}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ),
            children: (
              <>
                <p className="-mt-3 text-caption text-muted-foreground">
                  {t(
                    selected.resource.sourceLabel === 'Created in Corral'
                      ? 'savedCopy'
                      : selected.resource.sourceLabel === 'Edited copy'
                        ? 'editedCopy'
                        : selected.resource.sourceKind === 'local'
                          ? 'importedCopy'
                          : 'pinnedPackage',
                  )}{' '}
                  · {selected.resource.version}
                </p>
                {selected.description ? (
                  <p className="break-words">{selected.description}</p>
                ) : null}
                {selected.resource.trustedAt ? null : (
                  <div className="flex flex-col items-start gap-2">
                    <Button size="compact" disabled={busy} onClick={() => trust(selected)}>
                      {h('trust')}
                    </Button>
                    <p className="text-caption text-warning">{h('nativeWarning')}</p>
                    <p className="text-caption text-muted-foreground">{t('packageTrust')}</p>
                  </div>
                )}
                <section aria-label={t('usedBy')} className="flex min-w-0 flex-col gap-2">
                  <h3 className="text-caption text-muted-foreground">{t('usedBy')}</h3>
                  {selected.profiles.length ? (
                    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                      {selected.profiles.map((profile) => (
                        <li key={profile.profileId}>
                          <Button
                            variant="tertiary"
                            size="compact"
                            render={
                              <Link
                                {...navigation.link(
                                  'harness',
                                  undefined,
                                  `${profile.profileId}:${profile.revision}`,
                                )}
                              />
                            }
                          >
                            {profile.name}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">{t('unused')}</p>
                  )}
                </section>
                {selected.successor ? (
                  <Button
                    variant="tertiary"
                    size="compact"
                    className="self-start"
                    onClick={() => {
                      if (!selected.successor) return;
                      setArchived(false);
                      setSelection(entryId(selected.successor));
                    }}
                  >
                    {t('viewCopy')}
                  </Button>
                ) : null}
                <div className="flex min-w-0 flex-col gap-2">
                  <EntryContent api={api} entry={selected} />
                </div>
              </>
            ),
          }
        }
      />
      {editor ? (
        <ResourceEditor
          api={api}
          kind="extension"
          entry={editor.entry}
          onClose={() => {
            setEditor(null);
            add.current?.focus();
          }}
          onSaved={(hash, entry) => {
            setEditor(null);
            setArchived(false);
            setSelection(`${hash}:${entry ?? 'extensions/hook.ts'}`);
            refresh((n) => n + 1);
            add.current?.focus();
          }}
        />
      ) : null}
      {confirmation.dialog}
    </div>
  );
}
