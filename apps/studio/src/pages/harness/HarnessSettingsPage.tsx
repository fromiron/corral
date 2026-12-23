import type { HarnessPreview } from '@corral/client';
import type {
  HarnessEntryView,
  HarnessProfile,
  HarnessProfileRevision,
  HarnessProfileView,
  HarnessResourceView,
  ProjectToolConfigRevision,
} from '@corral/contracts';
import { canonicalJson, WorkTool } from '@corral/contracts';
import { toolDescriptorHash } from '@corral/core';
import {
  Button,
  Checkbox,
  CheckboxGroup,
  CheckboxItem,
  cn,
  fontWeights,
  Input,
  Select,
  Switch,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  Textarea,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { CHOSEN_BUTTON_ROW } from '../../workbench/chosenRow.ts';
import { useManagementConfirmation } from '../../workbench/harness/ConfirmAction.tsx';
import {
  HarnessRefusal,
  type HarnessRefusalState,
  useHarnessRefusal,
} from '../../workbench/harness/HarnessRefusal.tsx';
import { PermissionPolicyEditor } from '../../workbench/harness/PermissionPolicyEditor.tsx';
import { updateResourceSelection } from '../../workbench/harness/selection.ts';
import { useSkillDescription } from '../../workbench/harness/skillDescription.ts';
import { operationId, profileInput } from '../../workbench/harness/Target.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import {
  useSettingsCommand,
  useSettingsForm,
  useSettingsTask,
} from '../../workbench/SettingsLifecycle.tsx';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { SettingsLayout } from '../settings/SettingsPage.tsx';
import { HarnessMcpTools } from './HarnessMcpTools.tsx';

const emptyProfile = (): HarnessProfile => ({
  name: '',
  policy: 'strict',
  allowedTools: [
    ...WorkTool.options.filter((tool) => tool !== 'write_artifact'),
    'read',
    'edit',
    'write',
    'run_check',
    'lsp_query',
    'spawn_subagents',
    'await_tasks',
    'ask',
    'ask_user',
    'update_plan',
    'reply',
    'read_artifact',
  ],
  resources: [],
  startupCommands: [],
});
const bindingOf = (profile: HarnessProfileRevision) => ({
  profileId: profile.profileId,
  revision: profile.revision,
});

type SelectionKey = 'checkIds' | 'lspServerIds' | 'mcpServerIds';
type ChoiceTab = 'skills' | 'hooks' | 'mcp';
const CHOICE_TABS: ChoiceTab[] = ['skills', 'hooks', 'mcp'];

export function HarnessPreviewView({ preview }: { preview: HarnessPreview }) {
  const t = useTranslations('Harness');
  return (
    <section data-testid="harness-preview" className="settings-surface flex flex-col gap-3">
      <h3 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('previewHeading')}
      </h3>
      <p className="text-body">{t(preview.snapshot.policy)}</p>
      <dl className="text-caption">
        <dt style={{ fontVariationSettings: fontWeights.semibold }}>{t('layers')}</dt>
        {(preview.snapshot.layers ?? []).map((layer) => (
          <dd key={layer.scope}>
            {t(layer.scope)} · {layer.binding.profileId} · r{layer.binding.revision}
          </dd>
        ))}
      </dl>
      <p className="break-words text-caption text-muted-foreground">
        {preview.snapshot.allowedTools.join(', ') || t('noTools')}
      </p>
      {preview.snapshot.tools.length ? (
        <details>
          <summary className="cursor-pointer text-body">
            {t('staticTools', { count: preview.snapshot.tools.length })}
          </summary>
          <p className="my-2 text-caption text-muted-foreground">{t('staticToolsHint')}</p>
          <ul className="flex flex-col gap-2 text-caption">
            {preview.snapshot.tools.map((tool) => (
              <li key={tool.name}>
                <span className="font-mono">{tool.name}</span> · {tool.source} ·{' '}
                {t(`toolEffects.${tool.sideEffect}`)}
                <p className="break-all font-mono text-micro text-muted-foreground">
                  {t('toolSchema', { hash: tool.schemaHash })}
                  <br />
                  {t('permissionDescriptor')}: {toolDescriptorHash(tool)}
                </p>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {preview.snapshot.resources.map((resource) => (
        <p key={`${resource.hash}:${resource.entry}`} className="text-caption">
          {resource.skillName ?? resource.name} · {resource.version} ·{' '}
          {resource.skillMode ? t(resource.skillMode) : resource.kind}
        </p>
      ))}
      {preview.dynamic ? <p className="text-body text-muted-foreground">{t('dynamic')}</p> : null}
      {preview.sections.length ? (
        preview.sections.map((section) => (
          <details key={section.name} open>
            <summary className="cursor-pointer text-body">{section.name}</summary>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-subtle p-3 text-caption">
              {section.text}
            </pre>
          </details>
        ))
      ) : (
        <p className="text-body text-muted-foreground">{t('noSections')}</p>
      )}
      <p className="break-all font-mono text-micro text-muted-foreground">
        SHA-256 {preview.snapshot.snapshotHash}
      </p>
      {preview.snapshot.projectTools ? (
        <p className="text-caption">
          {t('selectedChecks', {
            revision: preview.snapshot.projectTools.revision,
            ids: preview.snapshot.projectTools.checkIds.join(', ') || '—',
          })}
          <br />
          {t('selectedLsp', { ids: preview.snapshot.projectTools.lspServerIds.join(', ') || '—' })}
          <br />
          {t('selectedMcp', { ids: preview.snapshot.projectTools.mcpServerIds?.join(', ') || '—' })}
        </p>
      ) : null}
    </section>
  );
}

export function HarnessSettingsPage() {
  const { projectId } = useSettingsNavigation();
  return <HarnessSettingsEditor projectId={projectId} />;
}

function HarnessSettingsEditor({ projectId }: { projectId: string | undefined }) {
  const t = useTranslations('Harness'),
    r = useTranslations('Resources');
  const projectsText = useTranslations('Projects');
  const describe = useSkillDescription();
  const navigation = useSettingsNavigation();
  const { harnesses: api } = useServices();
  const [resources, setResources] = useState<HarnessResourceView[]>([]);
  const [profiles, setProfiles] = useState<HarnessProfileView[]>([]);
  const [entries, setEntries] = useState<HarnessEntryView[]>([]);
  const [search, setSearch] = useState(''),
    [archived, setArchived] = useState(false);
  const [toolsState, setToolsState] = useState<{
    projectId: string | undefined;
    value: ProjectToolConfigRevision | null;
  } | null>(null);
  const projectTools = toolsState && toolsState.projectId === projectId ? toolsState.value : null;
  const [selected, setSelected] = useState<HarnessProfileRevision | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [tab, setTab] = useState<ChoiceTab>('skills');
  const focusName = useRef(false);
  const skillIds = useId();
  const pendingOperation = useSettingsCommand<{ json: string; id: string }>(
    `harness-publish:${selected?.profileId ?? 'new'}`,
  );
  const [profile, setProfile] = useState<HarnessProfile>(emptyProfile);
  // An empty list the person is about to fill reads as "choose", not as "use none".
  const [choosing, setChoosing] = useState<Partial<Record<SelectionKey, boolean>>>({});
  const selectionMode = (key: SelectionKey): 'inherit' | 'none' | 'choose' => {
    const value = profile[key];
    if (value === undefined) return 'inherit';
    return value.length || choosing[key] ? 'choose' : 'none';
  };
  const [toolNames, setToolNames] = useState(emptyProfile().allowedTools.join(', '));
  const [commands, setCommands] = useState('');
  const [previewState, setPreviewState] = useState<{
    projectId: string | undefined;
    value: HarnessPreview;
  } | null>(null);
  const preview = previewState?.projectId === projectId ? (previewState?.value ?? null) : null;
  const setPreview = (value: HarnessPreview | null) =>
    setPreviewState(value ? { projectId, value } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refusal, setRefusal] = useState<HarnessRefusalState | null>(null);
  const refused = useHarnessRefusal();
  const policyField = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState('');
  const confirmation = useManagementConfirmation();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const carriedUsage = useRef(navigation.item);
  const openUsage = useEffectEvent((profile: HarnessProfileRevision, archived: boolean) => {
    // Never replace a choice or a draft the person made while the request was pending.
    if (dirty || selected) return;
    setArchived(archived);
    void choose(profile);
  });
  useEffect(() => {
    if (!api) return;
    let active = true;
    setError('');
    void Promise.all([
      api.resources(),
      api.profileManagement(),
      projectId ? api.projectTools(projectId) : null,
      api.entries(),
    ]).then(
      ([r, p, tools, entries]) => {
        if (active) {
          setResources(r);
          setEntries(entries);
          setProfiles(p);
          setToolsState({ projectId, value: tools });
          const usage = carriedUsage.current;
          if (usage) {
            const current = p.find((profile) => usage.startsWith(`${profile.profileId}:`));
            const revision = current && Number(usage.slice(current.profileId.length + 1));
            if (current && revision && Number.isSafeInteger(revision) && revision > 0) {
              const exact =
                revision === current.revision
                  ? Promise.resolve(current)
                  : api.profile({ profileId: current.profileId, revision });
              void exact.then(
                (profile) => {
                  if (!active) return;
                  carriedUsage.current = undefined;
                  openUsage(profile, Boolean(current.archivedAt));
                },
                () => active && setError(t('loadFailed')),
              );
            }
          }
        }
      },
      () => active && setError(t('loadFailed')),
    );
    return () => {
      active = false;
    };
  }, [api, projectId, t]);
  const runSettingsTask = useSettingsTask(`harness:${selected?.profileId ?? 'new'}`);
  async function work(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setRefusal(null);
    setNotice('');
    try {
      await runSettingsTask(task);
      return true;
    } catch (e) {
      setRefusal(refused(e, t('error')));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function choose(next: HarnessProfileRevision | null, saved = false) {
    if (!saved && !(await confirmLeave())) return false;
    setSelected(next);
    setDrafting(false);
    if (!saved) setTab('skills');
    setProfile(next ?? emptyProfile());
    setChoosing({});
    setToolNames((next ?? emptyProfile()).allowedTools.join(', '));
    setCommands(next?.startupCommands.join('\n') ?? '');
    setPreview(null);
    setNotice('');
    return true;
  }
  function selectResource(
    resourceHash: string,
    entry: string,
    selection: HarnessProfile['resources'][number] | null,
  ) {
    const key = { resourceHash, entry, kind: selection?.kind ?? ('skill' as const) };
    const skillName = resources
      .find((value) => value.hash === resourceHash)
      ?.skills.find((value) => value.entry === entry)?.name;
    const replacing = selection
      ? profile.resources.filter((ref) => {
          if (ref.resourceHash === resourceHash && ref.entry === entry) return false;
          const old = entries.find(
            (value) => value.resourceHash === ref.resourceHash && value.entry === ref.entry,
          );
          return (
            (old?.successor?.resourceHash === resourceHash && old.successor.entry === entry) ||
            (selection.kind === 'skill' &&
              ref.kind === 'skill' &&
              old?.resource.skills.some(
                (skill) => skill.entry === ref.entry && skill.name === skillName,
              ))
          );
        })
      : [];
    const apply = () => {
      setProfile((current) =>
        replacing.length
          ? updateResourceSelection(current, key, true, replacing)
          : {
              ...current,
              resources: [
                ...current.resources.filter(
                  (ref) => ref.resourceHash !== resourceHash || ref.entry !== entry,
                ),
                ...(selection ? [selection] : []),
              ],
            },
      );
      setPreview(null);
    };
    if (replacing.length)
      confirmation.request(r('replaceVersion', { count: replacing.length }), apply);
    else apply();
  }
  const pendingProfile: HarnessProfile = {
    ...(profile.permissionPolicy ? { permissionPolicy: profile.permissionPolicy } : {}),
    name: profile.name,
    policy: profile.policy,
    resources: profile.resources,
    ...(profile.checkIds !== undefined ? { checkIds: profile.checkIds } : {}),
    ...(profile.lspServerIds !== undefined ? { lspServerIds: profile.lspServerIds } : {}),
    ...(profile.mcpServerIds !== undefined ? { mcpServerIds: profile.mcpServerIds } : {}),
    allowedTools: [...new Set(toolNames.split(/[\s,]+/).filter(Boolean))],
    startupCommands: commands
      .split('\n')
      .map((command) => command.trim())
      .filter(Boolean),
  };
  const dirty =
    canonicalJson(pendingProfile) !== canonicalJson(profileInput(selected ?? emptyProfile()));
  const confirmLeave = useSettingsForm({ dirty, pending: busy, save: saveProfile });
  async function saveProfile() {
    if (!api || !profile.name.trim() || busy) return false;
    return work(async () => {
      const input = {
        profileId: selected?.profileId ?? `harness_${crypto.randomUUID().replaceAll('-', '')}`,
        expectedRevision: selected?.revision ?? 0,
        profile: pendingProfile,
      };
      const json = canonicalJson({
        ...input,
        profileId: selected?.profileId ?? 'new',
      });
      if (pendingOperation.current?.json !== json)
        pendingOperation.current = { json, id: operationId() };
      // A retry must retain the generated profile ID as well as the operation ID.
      if (!selected) input.profileId = `harness_${pendingOperation.current.id}`;
      const { profile: saved } = await api.publish({
        ...input,
        operationId: pendingOperation.current.id,
      });
      pendingOperation.current = null;
      choose(saved, true);
      setProfiles((current) => {
        const prior = current.find((value) => value.profileId === saved.profileId);
        return [
          ...current.filter((value) => value.profileId !== saved.profileId),
          {
            ...saved,
            managementRevision: prior?.managementRevision ?? 0,
            archivedAt: prior?.archivedAt ?? null,
            usages: prior?.usages ?? [],
          },
        ];
      });
      setNotice(t('saved', { revision: saved.revision }));
      window.dispatchEvent(new Event('corral:harness-changed'));
      try {
        setProfiles(await api.profileManagement());
        setRefreshFailed(false);
      } catch {
        setRefreshFailed(true);
      }
    });
  }
  const meta = selected ? profiles.find((p) => p.profileId === selected.profileId) : null;
  const visibleEntry = (hash: string, entry: string) =>
    !entries.find((e) => e.resourceHash === hash && e.entry === entry)?.archivedAt ||
    profile.resources.some((ref) => ref.resourceHash === hash && ref.entry === entry);
  const canPreview =
    Boolean(projectId) &&
    selected !== null &&
    JSON.stringify({ ...selected, ...pendingProfile }) === JSON.stringify(selected);
  const selectionGroups = [
    {
      key: 'checkIds',
      tool: 'run_check',
      items: projectTools?.checks ?? [],
      select: 'selectChecks',
      hint: 'checkSelectionHint',
      use: 'useCheck',
      missing: 'unregisteredCheck',
      empty: 'noProjectChecks',
    },
    {
      key: 'lspServerIds',
      tool: 'lsp_query',
      items: projectTools?.lspServers ?? [],
      select: 'selectLsp',
      hint: 'lspSelectionHint',
      use: 'useLsp',
      missing: 'unregisteredLsp',
      empty: 'noProjectLsp',
    },
    {
      key: 'mcpServerIds',
      tool: '',
      items: projectTools?.mcpServers ?? [],
      select: 'selectMcp',
      hint: 'mcpSelectionHint',
      use: 'useMcp',
      missing: 'unregisteredMcp',
      empty: 'noProjectMcp',
    },
  ] as const;
  const selectionGroup = (group: (typeof selectionGroups)[number]) => (
    <div key={group.key} className="flex flex-col gap-3">
      {/* Three states, said as such (#80 SET-S03): absent inherits, an empty list
          uses none, a list chooses. */}
      <div className="settings-row">
        <span>
          <span className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t(group.select)}
          </span>
          <span className="mt-1 block text-caption text-muted-foreground">{t(group.hint)}</span>
        </span>
        <Select
          label={t(group.select)}
          className="shrink-0"
          value={selectionMode(group.key)}
          onValueChange={(mode) => {
            setChoosing((current) => ({ ...current, [group.key]: mode === 'choose' }));
            if (mode !== 'inherit' && group.tool)
              setToolNames((current) =>
                [...new Set([...current.split(/[\s,]+/).filter(Boolean), group.tool])].join(', '),
              );
            setProfile((current) => {
              const next = { ...current };
              if (mode === 'inherit') delete next[group.key];
              else if (mode === 'none') next[group.key] = [];
              else next[group.key] = current[group.key] ?? [];
              return next;
            });
          }}
          options={[
            { value: 'inherit', label: t('selectionInherit') },
            { value: 'none', label: t('selectionNone') },
            { value: 'choose', label: t('selectionChoose') },
          ]}
        />
      </div>
      {selectionMode(group.key) === 'choose' ? (
        <div className="flex flex-col gap-3">
          {group.items.map((item) => (
            <div key={item.id} className="settings-row">
              <Checkbox
                label={t(group.use, { name: item.name })}
                checked={profile[group.key]?.includes(item.id) ?? false}
                onToggle={() => {
                  const checked = !(profile[group.key]?.includes(item.id) ?? false);
                  setProfile((current) => ({
                    ...current,
                    [group.key]: checked
                      ? [...(current[group.key] ?? []), item.id]
                      : (current[group.key] ?? []).filter((id) => id !== item.id),
                  }));
                }}
              />
            </div>
          ))}
          {profile[group.key]
            ?.filter((id) => !group.items.some((item) => item.id === id))
            .map((id) => (
              <div key={id} className="settings-row">
                <Checkbox
                  label={t(group.missing, { id })}
                  checked
                  onToggle={() =>
                    setProfile((current) => ({
                      ...current,
                      [group.key]: current[group.key]?.filter((value) => value !== id),
                    }))
                  }
                />
              </div>
            ))}
          {!group.items.length ? (
            <p className="text-caption text-muted-foreground">{t(group.empty)}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  const resourcesHolding = (entriesOf: (resource: HarnessResourceView) => string[]) =>
    resources.filter((resource) =>
      entriesOf(resource).some((entry) => visibleEntry(resource.hash, entry)),
    );
  const skillResources = resourcesHolding((resource) =>
    resource.skills.map((skill) => skill.entry),
  );
  const extensionResources = resourcesHolding((resource) => resource.extensions);
  const resourceHeading = (resource: HarnessResourceView) => (
    <p className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
      {resource.skills.length + resource.extensions.length === 1
        ? (entries.find((value) => value.resourceHash === resource.hash)?.name ?? resource.name)
        : resource.name}{' '}
      · {resource.version} · {resource.trustedAt ? t('trusted') : t('untrusted')}
    </p>
  );
  return (
    <SettingsLayout
      active="harness"
      // That a work style is shared is the one thing to say before its controls.
      {...(api ? { description: t('sharedScope'), descriptionId: 'shared-scope' } : {})}
    >
      <main className="settings-content">
        {!api ? (
          <p className="text-body text-muted-foreground">{t('localOnly')}</p>
        ) : (
          <>
            {error ? (
              <p role="alert" className="text-body text-danger">
                {error}
              </p>
            ) : null}
            {refusal ? (
              <HarnessRefusal
                refusal={refusal}
                onChangePolicy={
                  selected || drafting
                    ? () => {
                        setProfile({ ...profile, policy: 'trusted-native' });
                        setPreview(null);
                        setRefusal(null);
                        policyField.current?.querySelector<HTMLElement>('button')?.focus();
                      }
                    : undefined
                }
              />
            ) : null}
            <p data-testid="harness-status" role="status" aria-live="polite" className="text-body">
              {busy ? t('busy') : notice}
            </p>
            {refreshFailed ? (
              <div role="alert" className="flex items-center gap-3 text-body">
                <span>{r('savedListFailed')}</span>
                <Button
                  variant="tertiary"
                  disabled={busy}
                  onClick={() =>
                    void work(async () => {
                      setProfiles(await api.profileManagement());
                      setRefreshFailed(false);
                      if (selected) setNotice(t('saved', { revision: selected.revision }));
                    })
                  }
                >
                  {r('refreshProfiles')}
                </Button>
              </div>
            ) : null}
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
              <legend className="sr-only">{t('heading')}</legend>
              <div className="settings-list flex flex-col gap-3 p-4">
                <div
                  {...settingsRowTarget(navigation.item, 'harness-list')}
                  className="flex flex-wrap items-center gap-3"
                >
                  <Input
                    className="min-w-0 flex-1 basis-full sm:max-w-72 sm:basis-0"
                    aria-label={r('profileSearch')}
                    placeholder={r('profileSearch')}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <Switch
                    label={r('showArchived')}
                    size="compact"
                    checked={archived}
                    onToggle={() => setArchived(!archived)}
                  />
                  <Button
                    variant="tertiary"
                    className="ml-auto"
                    onClick={async () => {
                      if (!(await choose(null))) return;
                      focusName.current = true;
                      setDrafting(true);
                    }}
                  >
                    <Plus size={16} />
                    {t('newProfile')}
                  </Button>
                </div>
                <ul
                  className="-m-1 flex max-h-48 scroll-py-2 flex-col gap-1 overflow-auto p-1"
                  aria-label={t('profile')}
                >
                  {profiles
                    .filter(
                      (p) =>
                        Boolean(p.archivedAt) === archived &&
                        p.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
                    )
                    .map((p) => (
                      <li key={p.profileId}>
                        <Button
                          variant="ghost"
                          aria-pressed={
                            selected?.profileId === p.profileId && selected.revision === p.revision
                          }
                          className={cn(
                            'w-full justify-start',
                            selected?.profileId === p.profileId &&
                              selected.revision === p.revision &&
                              CHOSEN_BUTTON_ROW,
                          )}
                          onClick={() => choose(p)}
                        >
                          {p.name} · r{p.revision}
                          {p.archivedAt ? ` · ${r('archived')}` : ''}
                        </Button>
                      </li>
                    ))}
                </ul>
              </div>
              {selected || drafting ? (
                <>
                  {selected ? (
                    <div className="flex flex-col gap-3">
                      {meta && selected.revision !== meta.revision ? (
                        <p className="text-body">
                          {selected.name} · r{selected.revision}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="tertiary"
                          onClick={() => {
                            setSelected(null);
                            setDrafting(true);
                            setProfile({
                              ...profileInput(profile),
                              name: r('copyName', { name: profile.name }),
                            });
                            setPreview(null);
                          }}
                        >
                          {r('copy')}
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => {
                            if (!meta) return;
                            const save = () =>
                              void work(async () => {
                                await api.archiveProfile(
                                  meta.profileId,
                                  meta.managementRevision,
                                  !meta.archivedAt,
                                  operationId(),
                                );
                                setProfiles(await api.profileManagement());
                              });
                            if (meta.archivedAt) save();
                            else confirmation.request(r('archiveConfirm'), save);
                          }}
                        >
                          {r(meta?.archivedAt ? 'restore' : 'archive')}
                        </Button>
                      </div>
                      {meta?.usages.length ? (
                        <section
                          aria-label={r('usages')}
                          className="text-caption text-muted-foreground"
                        >
                          <p>{r('usages')}</p>
                          {meta.usages.map((usage) => (
                            <div key={usage.id}>
                              <p>
                                {t(usage.scope)}
                                {usage.scope === 'personal'
                                  ? ''
                                  : ` · ${usage.name || (usage.id === 'project:default' ? projectsText('defaultName') : r('usageUnknownProject'))}`}{' '}
                                · r{usage.revision}
                              </p>
                              <details>
                                <summary>{r('usageDiagnostics')}</summary>
                                <code className="select-all break-all">{usage.id}</code>
                              </details>
                            </div>
                          ))}
                        </section>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="tertiary"
                      disabled={!canPreview}
                      onClick={() =>
                        selected &&
                        projectId &&
                        canPreview &&
                        void work(async () =>
                          setPreview(await api.preview(bindingOf(selected), projectId)),
                        )
                      }
                    >
                      {t('preview')}
                    </Button>
                  </div>
                  {selected && !canPreview && projectId ? (
                    <p className="text-caption text-muted-foreground">{t('saveBeforePreview')}</p>
                  ) : null}
                  {preview && canPreview ? <HarnessPreviewView preview={preview} /> : null}
                  <section className="settings-row">
                    <div>
                      <h3>{t('name')}</h3>
                    </div>
                    <Input
                      ref={(field) => {
                        if (!field || !focusName.current) return;
                        focusName.current = false;
                        field.focus();
                      }}
                      className="sm:w-72"
                      aria-label={t('name')}
                      value={profile.name}
                      onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                    />
                  </section>
                  <section className="settings-row">
                    <div>
                      <h3>{t('policy')}</h3>
                    </div>
                    <div ref={policyField} className="w-full sm:w-72">
                      <Select
                        label={t('policy')}
                        value={profile.policy}
                        disabled={busy}
                        className="h-9 w-full"
                        onValueChange={(value) => {
                          setProfile({ ...profile, policy: value });
                          setPreview(null);
                        }}
                        options={[
                          { value: 'strict', label: t('strict') },
                          { value: 'trusted-native', label: t('trusted-native') },
                        ]}
                      />
                    </div>
                  </section>
                  {profile.policy === 'trusted-native' ? (
                    <p className="text-body text-warning">{t('nativeWarning')}</p>
                  ) : null}
                  <Tabs
                    value={tab}
                    onValueChange={(value) => setTab(value as ChoiceTab)}
                    className="@container flex min-w-0 flex-col gap-4"
                  >
                    <TabsList
                      aria-label={t('resources')}
                      className={cn(tabStripList, 'self-start')}
                    >
                      {CHOICE_TABS.map((value) => (
                        <TabItem
                          key={value}
                          value={value}
                          label={r(value)}
                          className={tabStripItem}
                        />
                      ))}
                    </TabsList>
                    <TabPanel value="skills" className="flex min-w-0 flex-col gap-4">
                      <fieldset className="flex min-w-0 flex-col gap-3">
                        <legend
                          className="mb-3 text-body"
                          style={{ fontVariationSettings: fontWeights.semibold }}
                        >
                          {t('skillChoices')}
                        </legend>
                        {skillResources.length ? (
                          skillResources.map((resource, resourceIndex) => (
                            <div key={resource.hash} className="flex flex-col gap-3">
                              {resourceHeading(resource)}
                              {resource.skills
                                .filter((skill) => visibleEntry(resource.hash, skill.entry))
                                .map((skill, skillIndex) => {
                                  const selection = profile.resources.find(
                                    (r) =>
                                      r.resourceHash === resource.hash && r.entry === skill.entry,
                                  );
                                  const descriptionId = `${skillIds}${resourceIndex}-${skillIndex}`;
                                  return (
                                    <div key={skill.entry} className="flex flex-col gap-3">
                                      <div className="settings-row flex-col items-start gap-1">
                                        <CheckboxGroup
                                          checkedIndices={new Set(selection ? [0] : [])}
                                          className="w-fit min-w-0"
                                        >
                                          <CheckboxItem
                                            index={0}
                                            label={
                                              entries.find(
                                                (e) =>
                                                  e.resourceHash === resource.hash &&
                                                  e.entry === skill.entry,
                                              )?.name ?? skill.name
                                            }
                                            aria-describedby={
                                              skill.description ? descriptionId : undefined
                                            }
                                            checked={!!selection}
                                            disabled={!selection && !resource.trustedAt}
                                            onToggle={() =>
                                              selectResource(
                                                resource.hash,
                                                skill.entry,
                                                selection
                                                  ? null
                                                  : {
                                                      resourceHash: resource.hash,
                                                      entry: skill.entry,
                                                      kind: 'skill',
                                                      required: false,
                                                      skillMode: 'auto',
                                                    },
                                              )
                                            }
                                          />
                                        </CheckboxGroup>
                                        {skill.description ? (
                                          <p
                                            id={descriptionId}
                                            className="line-clamp-2 text-caption text-muted-foreground"
                                          >
                                            {describe(
                                              resource.hash,
                                              skill.entry,
                                              skill.description,
                                            )}
                                          </p>
                                        ) : null}
                                        {entries.find(
                                          (e) =>
                                            e.resourceHash === resource.hash &&
                                            e.entry === skill.entry,
                                        )?.archivedAt ? (
                                          <p className="text-caption text-warning">
                                            {r('archivedSelected')}
                                          </p>
                                        ) : null}
                                      </div>
                                      {selection ? (
                                        <section className="settings-row">
                                          <div>
                                            <h3>{t('skillMode', { name: skill.name })}</h3>
                                          </div>
                                          <Select
                                            label={t('skillMode', { name: skill.name })}
                                            value={selection.skillMode ?? 'auto'}
                                            disabled={busy}
                                            className="h-9 w-full sm:w-72"
                                            onValueChange={(value) =>
                                              selectResource(resource.hash, skill.entry, {
                                                ...selection,
                                                skillMode: value,
                                              })
                                            }
                                            options={(
                                              ['auto', 'explicit', 'mandatory'] as const
                                            ).map((mode) => ({ value: mode, label: t(mode) }))}
                                          />
                                        </section>
                                      ) : null}
                                    </div>
                                  );
                                })}
                            </div>
                          ))
                        ) : (
                          <p className="text-body text-muted-foreground">{r('emptySkills')}</p>
                        )}
                        <p className="text-caption text-muted-foreground">{t('skillScripts')}</p>
                      </fieldset>
                    </TabPanel>
                    <TabPanel value="hooks" className="flex min-w-0 flex-col gap-4">
                      {extensionResources.length ? (
                        extensionResources.map((resource) => (
                          <div key={resource.hash} className="flex flex-col gap-3">
                            {resourceHeading(resource)}
                            {resource.extensions
                              .filter((entry) => visibleEntry(resource.hash, entry))
                              .map((entry) => {
                                const selection = profile.resources.find(
                                  (r) => r.resourceHash === resource.hash && r.entry === entry,
                                );
                                return (
                                  <div key={entry} className="flex flex-col gap-3">
                                    <div className="settings-row flex-col items-start gap-1">
                                      <Checkbox
                                        label={t('useExtension', {
                                          name:
                                            entries.find(
                                              (e) =>
                                                e.resourceHash === resource.hash &&
                                                e.entry === entry,
                                            )?.name ?? entry,
                                        })}
                                        checked={!!selection}
                                        disabled={
                                          !selection &&
                                          (!resource.trustedAt || profile.policy === 'strict')
                                        }
                                        onToggle={() =>
                                          selectResource(
                                            resource.hash,
                                            entry,
                                            selection
                                              ? null
                                              : {
                                                  resourceHash: resource.hash,
                                                  entry,
                                                  kind: 'extension',
                                                  required: true,
                                                },
                                          )
                                        }
                                      />
                                      {entries.find(
                                        (e) =>
                                          e.resourceHash === resource.hash && e.entry === entry,
                                      )?.archivedAt ? (
                                        <p className="text-caption text-warning">
                                          {r('archivedSelected')}
                                        </p>
                                      ) : null}
                                    </div>
                                    {selection ? (
                                      <div className="settings-row">
                                        <Switch
                                          label={t('required', {
                                            name:
                                              entries.find(
                                                (value) =>
                                                  value.resourceHash === resource.hash &&
                                                  value.entry === entry,
                                              )?.name ?? entry,
                                          })}
                                          checked={selection.required}
                                          onToggle={() =>
                                            selectResource(resource.hash, entry, {
                                              ...selection,
                                              required: !selection.required,
                                            })
                                          }
                                        />
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                          </div>
                        ))
                      ) : (
                        <p className="text-body text-muted-foreground">{r('emptyHooks')}</p>
                      )}
                    </TabPanel>
                    <TabPanel value="mcp" keepMounted className="flex min-w-0 flex-col gap-4">
                      {selectionGroups
                        .filter((group) => group.key === 'mcpServerIds')
                        .map(selectionGroup)}
                      {projectId && projectTools && profile.policy === 'trusted-native' ? (
                        <HarnessMcpTools
                          key={`${projectId}:${projectTools.revision}:${selected?.profileId ?? 'new'}`}
                          api={api}
                          projectId={projectId}
                          config={projectTools}
                          selectedIds={profile.mcpServerIds ?? []}
                          allowedTools={pendingProfile.allowedTools}
                          onChange={(names) => {
                            setToolNames(names.join(', '));
                            setPreview(null);
                          }}
                        />
                      ) : null}
                    </TabPanel>
                  </Tabs>
                  {selectionGroups
                    .filter((group) => group.key !== 'mcpServerIds')
                    .map(selectionGroup)}
                  <PermissionPolicyEditor
                    value={profile.permissionPolicy}
                    tools={preview?.snapshot.tools ?? []}
                    names={pendingProfile.allowedTools}
                    onChange={(permissionPolicy) =>
                      setProfile((current) => ({ ...current, permissionPolicy }))
                    }
                  />
                  <div className="settings-row flex-col items-start gap-1">
                    <Switch
                      label={t('codemode')}
                      checked={pendingProfile.allowedTools.includes('codemode')}
                      disabled={profile.policy !== 'trusted-native'}
                      onToggle={() =>
                        setToolNames(
                          [
                            ...pendingProfile.allowedTools.filter((name) => name !== 'codemode'),
                            ...(pendingProfile.allowedTools.includes('codemode')
                              ? []
                              : ['codemode']),
                          ].join(', '),
                        )
                      }
                    />
                    <p className="text-caption">{t('codemodeHint')}</p>
                  </div>
                  <section className="settings-surface flex flex-col gap-2">
                    <h3
                      className="text-body"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      {t('allowedTools')}
                    </h3>
                    <p className="text-caption text-muted-foreground">{t('toolsHint')}</p>
                    <Textarea
                      aria-label={t('allowedTools')}
                      value={toolNames}
                      onChange={(e) => setToolNames(e.target.value)}
                      rows={3}
                    />
                  </section>
                  <section className="settings-surface flex flex-col gap-2">
                    <h3
                      className="text-body"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      {t('commands')}
                    </h3>
                    <p className="text-caption text-muted-foreground">{t('commandsHint')}</p>
                    <Textarea
                      aria-label={t('commands')}
                      value={commands}
                      onChange={(e) => setCommands(e.target.value)}
                      rows={2}
                    />
                  </section>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={!profile.name.trim() || (selected !== null && !dirty)}
                      onClick={() => void saveProfile()}
                    >
                      {t('save')}
                    </Button>
                  </div>
                </>
              ) : null}
            </fieldset>
          </>
        )}
        {confirmation.dialog}
      </main>
    </SettingsLayout>
  );
}
