import type { HarnessApi } from '@corral/client';
import type { HarnessEntryView } from '@corral/contracts';
import { BUILTIN_SKILLS } from '@corral/core';
import {
  Badge,
  Button,
  EmptyState,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Switch,
} from '@corral/react/components';
import { Ellipsis } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { LibraryGroup, LibraryItem, LibrarySplit } from '../LibrarySplit.tsx';
import { useSettingsNavigation } from '../navigation.ts';
import { useSettingsTask } from '../SettingsLifecycle.tsx';
import { settingsRowTarget } from '../settingsRowTarget.ts';
import { useManagementConfirmation } from './ConfirmAction.tsx';
import { EntryContent, entryId, entryKey } from './EntryContent.tsx';
import { ResourceEditor } from './ResourceEditor.tsx';
import { SkillQualityPanel } from './SkillQualityPanel.tsx';
import { loadSkillCatalog, type SkillCatalog, skillState, versionsOf } from './skillCatalog.ts';
import { bundledSkill, skillIcon, useSkillDescription, useSkillName } from './skillText.ts';
import { operationId } from './Target.tsx';

type Editor = { importing?: boolean; entry?: HarnessEntryView };

const PACKS = [...new Set(BUILTIN_SKILLS.map((skill) => skill.pack))];
const packOf = (entry: HarnessEntryView) => bundledSkill(entry.resourceHash, entry.entry)?.pack;

const STATE_COLOR = {
  archived: 'gray',
  skillDisabled: 'gray',
  needsTrust: 'amber',
  newVersion: 'blue',
} as const;

type UsageData<T> = { state: 'loading' | 'failed' } | { state: 'ready'; value: T };

function useUsageData<T>(load: () => Promise<T>, revision = 0) {
  const [data, setData] = useState<UsageData<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void revision;
    void attempt;
    setData({ state: 'loading' });
    void load().then(
      (value) => active && setData({ state: 'ready', value }),
      () => active && setData({ state: 'failed' }),
    );
    return () => {
      active = false;
    };
  }, [load, revision, attempt]);
  return [data, () => setAttempt((value) => value + 1)] as const;
}

function UsageGroup({
  label,
  state,
  failure,
  retry,
  children,
}: {
  label: string;
  state: UsageData<unknown>['state'];
  failure: string;
  retry: () => void;
  children: ReactNode;
}) {
  const l = useTranslations('Library');
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-caption text-muted-foreground">{label}</h3>
      {state === 'loading' ? (
        <p role="status" className="text-muted-foreground">
          {l('loading')}
        </p>
      ) : state === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
          {failure}
          <Button variant="tertiary" onClick={retry}>
            {l('retry')}
          </Button>
        </div>
      ) : (
        children
      )}
    </section>
  );
}

function SkillUsages({
  api,
  selected,
  revision,
}: {
  api: HarnessApi;
  selected: HarnessEntryView;
  revision: number;
}) {
  const t = useTranslations('Resources');
  const l = useTranslations('Library.skills');
  const navigation = useSettingsNavigation();
  // Profile use is part of an entry snapshot. Read it independently of the catalog so
  // its failure can be retried without closing the detail or reloading other groups.
  const loadPolicies = useCallback(async () => {
    const byEntry = new Map<string, HarnessEntryView['profiles']>();
    for (const entry of await api.entries()) {
      if (entry.kind === 'skill') byEntry.set(entryId(entry), entry.profiles);
    }
    return byEntry;
  }, [api]);
  const [policies, retry] = useUsageData(loadPolicies, revision);
  const profiles = policies.state === 'ready' ? policies.value.get(entryId(selected)) : undefined;
  return (
    <UsageGroup
      label={t('usedBy')}
      state={policies.state === 'ready' && !profiles ? 'failed' : policies.state}
      failure={l('policiesFailed')}
      retry={retry}
    >
      {profiles?.length ? (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {profiles.map((profile) => {
            const id = `${profile.profileId}:${profile.revision}`;
            return (
              <li key={id}>
                <Button
                  variant="tertiary"
                  size="compact"
                  render={<Link {...navigation.link('harness', navigation.projectId, id)} />}
                >
                  {profile.name}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t('unused')}</p>
      )}
    </UsageGroup>
  );
}

export function SkillManager({ api, toolbar }: { api: HarnessApi; toolbar: HTMLElement | null }) {
  const t = useTranslations('Resources'),
    l = useTranslations('Library'),
    h = useTranslations('Harness');
  const skills = useTranslations('Library.skills');
  const describe = useSkillDescription();
  const nameOf = useSkillName();
  const navigation = useSettingsNavigation();
  const confirmation = useManagementConfirmation();
  const run = useSettingsTask('resources:skill');
  const [catalog, setCatalog] = useState<SkillCatalog | null>(null);
  const [attempt, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const [selection, setSelection] = useState('');
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const carried = useRef(navigation.item);
  useEffect(() => {
    let active = true;
    void attempt;
    setFailed(false);
    void loadSkillCatalog(api).then(
      (loaded) => {
        if (!active) return;
        setCatalog(loaded);
        if (carried.current) {
          const entry = loaded.entries.find((e) => entryId(e) === carried.current);
          carried.current = undefined;
          if (entry) {
            setSelection(entryId(entry));
            setArchived(Boolean(entry.archivedAt));
          }
        }
      },
      () => {
        if (active) {
          setCatalog(null);
          setFailed(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [api, attempt]);
  function changed() {
    refresh((n) => n + 1);
    window.dispatchEvent(new Event('corral:harness-changed'));
  }
  async function work(action: () => Promise<unknown>) {
    setBusy(true);
    setActionFailed(false);
    try {
      await run(action);
      changed();
    } catch {
      setActionFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function open(next: Editor, button: HTMLButtonElement) {
    trigger.current = button;
    setEditor(next);
  }
  function close() {
    setEditor(null);
    trigger.current?.focus();
  }
  function choose(entry: HarnessEntryView) {
    setActionFailed(false);
    setSelection(entryId(entry));
  }
  function walk(entry: HarnessEntryView) {
    if (entry.archivedAt) setArchived(true);
    setSearch('');
    choose(entry);
  }
  const entries = catalog?.entries ?? [];
  const query = search.trim().toLocaleLowerCase();
  const filtered = entries.filter(
    (entry) =>
      (archived || !entry.archivedAt) &&
      `${nameOf(entry)} ${entry.name} ${describe(entry.resourceHash, entry.entry, entry.description)} ${entry.resource.name}`
        .toLocaleLowerCase()
        .includes(query),
  );
  const selected = filtered.find((entry) => entryId(entry) === selection);
  const names = new Map<string, number>();
  for (const entry of entries) names.set(entry.name, (names.get(entry.name) ?? 0) + 1);
  const versions = selected ? versionsOf(selected, entries) : null;
  const previous = versions?.chain[versions.index - 1],
    next = versions?.chain[versions.index + 1];
  const own = filtered.filter((entry) => !packOf(entry) && entry.resource.sourceKind === 'local');
  const installed = Map.groupBy(
    filtered.filter((entry) => entry.resource.sourceKind !== 'local'),
    (entry) => entry.resource.name,
  );
  const shelves: [string, HarnessEntryView[]][] = [
    [skills('mine'), own],
    ...PACKS.map((pack): [string, HarnessEntryView[]] => [
      skills(`packs.${pack}`),
      filtered.filter((entry) => packOf(entry) === pack),
    ]),
    ...installed,
  ];
  const stateBadge = (entry: HarnessEntryView) => {
    const state = skillState(entry, catalog?.disabled ?? new Set());
    return state ? (
      <Badge variant="dot" size="compact" color={STATE_COLOR[state]} className="shrink-0">
        {t(state)}
      </Badge>
    ) : null;
  };
  const tileOf = (entry: HarnessEntryView) => {
    const Icon = skillIcon(entry);
    return <Icon />;
  };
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
  const trust = (entry: HarnessEntryView) =>
    void work(() => api.trust(entry.resourceHash, !entry.resource.trustedAt));
  const list = (
    <div className="flex min-w-0 flex-col gap-6">
      {shelves.map(([title, shelf]) =>
        shelf.length ? (
          <LibraryGroup key={title} title={title} count={shelf.length}>
            {shelf.map((entry) => {
              const about = describe(entry.resourceHash, entry.entry, entry.description);
              return (
                <LibraryItem
                  key={entryId(entry)}
                  id={entryId(entry)}
                  tile={tileOf(entry)}
                  name={nameOf(entry)}
                  note={
                    (names.get(entry.name) ?? 0) > 1 ? `${entry.resource.name} · ${about}` : about
                  }
                  status={stateBadge(entry)}
                  chosen={selected === entry}
                  onClick={() => choose(entry)}
                />
              );
            })}
          </LibraryGroup>
        ) : null,
      )}
    </div>
  );
  const pack = selected ? packOf(selected) : undefined;
  return (
    <div className="grid min-w-0 gap-4">
      {toolbar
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
              {entries.length ? (
                <Input
                  type="search"
                  aria-label={t('skillSearch')}
                  placeholder={t('skillSearch')}
                  size="compact"
                  className="w-44"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              ) : null}
              <Button
                {...settingsRowTarget(navigation.item, 'skill-import')}
                variant="tertiary"
                size="compact"
                onClick={(event) => open({ importing: true }, event.currentTarget)}
              >
                {t('importSkills')}
              </Button>
              <Button
                {...settingsRowTarget(navigation.item, 'skill-create')}
                size="compact"
                onClick={(event) => open({}, event.currentTarget)}
              >
                {t('createSkill')}
              </Button>
            </>,
            toolbar,
          )
        : null}
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-destructive">
          {l('listFailed')}
          <Button variant="tertiary" size="compact" onClick={() => refresh((n) => n + 1)}>
            {l('retry')}
          </Button>
        </div>
      ) : !catalog ? (
        <p role="status" className="text-body text-muted-foreground">
          {l('loading')}
        </p>
      ) : !filtered.length ? (
        <EmptyState
          title={t(!entries.length ? 'emptySkills' : query ? 'noMatches' : 'onlyArchived')}
        />
      ) : (
        <LibrarySplit
          list={list}
          onClose={() => setSelection('')}
          detail={
            selected && {
              id: entryId(selected),
              label: nameOf(selected),
              actions: (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        ref={more}
                        variant="ghost"
                        size="icon-compact"
                        aria-label={skills('more')}
                        disabled={busy}
                      />
                    }
                  >
                    <Ellipsis />
                  </MenuTrigger>
                  <MenuPopup align="end" className="w-44">
                    <MenuItem
                      onClick={() => {
                        trigger.current = more.current;
                        setEditor({ entry: selected });
                      }}
                    >
                      {t('edit')}
                    </MenuItem>
                    {selected.resource.trustedAt ? (
                      <MenuItem onClick={() => trust(selected)}>{t('revokeSkill')}</MenuItem>
                    ) : null}
                    <MenuItem onClick={() => archive(selected)}>
                      {t(selected.archivedAt ? 'restoreSkill' : 'archiveSkill')}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ),
              children: (
                <>
                  <div className="-mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
                    <span className="[overflow-wrap:anywhere]">
                      {pack ? skills(`packs.${pack}`) : selected.resource.name} · /{selected.name}
                    </span>
                    {stateBadge(selected)}
                  </div>
                  <p className="break-words">
                    {describe(selected.resourceHash, selected.entry, selected.description)}
                  </p>
                  {selected.resource.trustedAt ? null : (
                    <div className="flex flex-col items-start gap-2">
                      <Button size="compact" disabled={busy} onClick={() => trust(selected)}>
                        {t('trustSkill')}
                      </Button>
                      {selected.resource.fileCount > 1 ? (
                        <p className="text-caption text-muted-foreground">{t('packageTrust')}</p>
                      ) : null}
                    </div>
                  )}
                  {actionFailed ? (
                    <p role="alert" className="text-destructive">
                      {h('error')}
                    </p>
                  ) : null}
                  <SkillUsages
                    key={navigation.projectId}
                    api={api}
                    selected={selected}
                    revision={attempt}
                  />
                  <div className="flex min-w-0 flex-col gap-2">
                    <EntryContent api={api} entry={selected} />
                  </div>
                  {versions && versions.chain.length > 1 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span>{t('versionNumber', { number: versions.index + 1 })}</span>
                      {previous ? (
                        <Button variant="tertiary" size="compact" onClick={() => walk(previous)}>
                          {t('previousVersion')}
                        </Button>
                      ) : null}
                      {next ? (
                        <Button variant="tertiary" size="compact" onClick={() => walk(next)}>
                          {t('nextVersion')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {!selected.archivedAt ? (
                    <SkillQualityPanel
                      api={api}
                      entry={selected}
                      entries={entries}
                      onChanged={changed}
                    />
                  ) : null}
                </>
              ),
            }
          }
        />
      )}
      {editor ? (
        <ResourceEditor
          api={api}
          kind="skill"
          {...editor}
          onClose={close}
          onSaved={(hash, path) => {
            close();
            setArchived(false);
            setSearch('');
            setSelection(`${hash}:${path ?? 'skills/SKILL.md'}`);
            changed();
          }}
        />
      ) : null}
      {confirmation.dialog}
    </div>
  );
}
