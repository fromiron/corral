import type { HarnessApi, HarnessPreview } from '@corral/client';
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
  Collapse,
  cn,
  DisclosureChevron,
  EmptyState,
  EmptyView,
  focusRingInset,
  fontWeights,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Boxes, Ellipsis } from '@corral/react/icons';
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { projectName } from '../../projects.ts';
import { useManagementConfirmation } from '../../workbench/harness/ConfirmAction.tsx';
import { HARNESS_CHANGED } from '../../workbench/harness/HarnessDefaultRow.tsx';
import {
  HarnessRefusal,
  type HarnessRefusalState,
  useHarnessRefusal,
} from '../../workbench/harness/HarnessRefusal.tsx';
import { PermissionPolicyEditor } from '../../workbench/harness/PermissionPolicyEditor.tsx';
import { updateResourceSelection } from '../../workbench/harness/selection.ts';
import {
  bundledSkill,
  useSkillDescription,
  useSkillName,
} from '../../workbench/harness/skillText.ts';
import { operationId, profileInput } from '../../workbench/harness/Target.tsx';
import { LibraryItem, LibrarySplit, LibraryTiles } from '../../workbench/LibrarySplit.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import {
  useSettingsCommand,
  useSettingsForm,
  useSettingsTask,
} from '../../workbench/SettingsLifecycle.tsx';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';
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

function Part({
  name,
  count,
  children,
}: {
  name: string;
  count: string | number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-hover motion-reduce:transition-none',
          focusRingInset,
        )}
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0 flex-1">{name}</span>
        <span className="text-caption text-muted-foreground tabular-nums">{count}</span>
        <DisclosureChevron open={open} />
      </button>
      <Collapse id={id} open={open} hideWhenClosed fitWhileOpen>
        <div className="flex min-w-0 flex-col gap-3 border-t border-border p-4">{children}</div>
      </Collapse>
    </div>
  );
}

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

export function HarnessManager({
  api,
  projectId,
  toolbar,
}: {
  api: HarnessApi;
  projectId: string | undefined;
  toolbar: HTMLElement | null;
}) {
  const t = useTranslations('Harness'),
    r = useTranslations('Resources');
  const projectsText = useTranslations('Projects');
  const describe = useSkillDescription();
  const nameOf = useSkillName();
  const skillsText = useTranslations('Library.skills');
  const navigation = useSettingsNavigation();
  const [resources, setResources] = useState<HarnessResourceView[]>([]);
  const [profiles, setProfiles] = useState<HarnessProfileView[]>([]);
  const [loaded, setLoaded] = useState(false);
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
  const focusName = useRef(false);
  const skillIds = useId();
  const pendingOperation = useSettingsCommand<{ json: string; id: string }>(
    `harness-publish:${selected?.profileId ?? 'new'}`,
  );
  const [profile, setProfile] = useState<HarnessProfile>(emptyProfile);
  const [choosing, setChoosing] = useState<Partial<Record<SelectionKey, boolean>>>({});
  const selectionMode = (key: SelectionKey): 'inherit' | 'none' | 'choose' => {
    const value = profile[key];
    if (value === undefined) return 'inherit';
    return value.length || choosing[key] ? 'choose' : 'none';
  };
  const [toolNames, setToolNames] = useState(emptyProfile().allowedTools.join(', '));
  const [commands, setCommands] = useState('');
  const [previewState, setPreviewState] = useState<{ of: string; value: HarnessPreview } | null>(
    null,
  );
  const previewOf = JSON.stringify([projectId, selected?.profileId, selected?.revision]);
  const preview = previewState?.of === previewOf ? previewState.value : null;
  const setPreview = (value: HarnessPreview | null) =>
    setPreviewState(value ? { of: previewOf, value } : null);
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
          setLoaded(true);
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
    if (!profile.name.trim() || busy) return false;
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
      window.dispatchEvent(new Event(HARNESS_CHANGED));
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
  const entryOf = (hash: string, entry: string) =>
    entries.find((value) => value.resourceHash === hash && value.entry === entry);
  const listed = (kind: 'skill' | 'extension') =>
    resources
      .flatMap((resource) =>
        (kind === 'skill'
          ? resource.skills
          : resource.extensions.map((entry) => ({ entry, name: entry, description: undefined }))
        ).map((item) => ({ resource, item })),
      )
      .filter(({ resource, item }) => visibleEntry(resource.hash, item.entry));
  const shelfOf = (resource: HarnessResourceView, entry: string) => {
    const pack = bundledSkill(resource.hash, entry)?.pack;
    if (pack) return skillsText(`packs.${pack}`);
    return resource.sourceKind === 'local' ? skillsText('mine') : resource.name;
  };
  const skillShelves = [
    ...Map.groupBy(listed('skill'), ({ resource, item }) => shelfOf(resource, item.entry)),
  ];
  const extensions = listed('extension');
  const choice = (
    kind: 'skill' | 'extension',
    { resource, item }: ReturnType<typeof listed>[number],
  ) => {
    const selection = profile.resources.find(
      (ref) => ref.resourceHash === resource.hash && ref.entry === item.entry,
    );
    const name = nameOf({
      resourceHash: resource.hash,
      entry: item.entry,
      name: entryOf(resource.hash, item.entry)?.name ?? item.name,
    });
    const descriptionId = `${skillIds}${resource.hash}-${item.entry}`;
    const note = [
      resource.trustedAt ? null : t('untrusted'),
      entryOf(resource.hash, item.entry)?.archivedAt ? r('archivedSelected') : null,
    ].filter(Boolean);
    return (
      <div key={`${resource.hash}:${item.entry}`} className="flex min-w-0 flex-col">
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
          <Checkbox
            className="-ml-3"
            label={name}
            aria-describedby={item.description ? descriptionId : undefined}
            checked={!!selection}
            disabled={
              !selection &&
              (!resource.trustedAt || (kind === 'extension' && profile.policy === 'strict'))
            }
            onToggle={() =>
              selectResource(
                resource.hash,
                item.entry,
                selection
                  ? null
                  : {
                      resourceHash: resource.hash,
                      entry: item.entry,
                      kind,
                      required: kind === 'extension',
                      ...(kind === 'skill' ? { skillMode: 'auto' as const } : {}),
                    },
              )
            }
          />
          {note.length ? (
            <span className="text-caption text-warning">{note.join(' · ')}</span>
          ) : null}
          {selection ? (
            <div className="ml-auto">
              {kind === 'skill' ? (
                <Select
                  size="compact"
                  label={t('skillMode', { name })}
                  value={selection.skillMode ?? 'auto'}
                  disabled={busy}
                  onValueChange={(value) =>
                    selectResource(resource.hash, item.entry, {
                      ...selection,
                      skillMode: value,
                    })
                  }
                  options={(['auto', 'explicit', 'mandatory'] as const).map((mode) => ({
                    value: mode,
                    label: t(mode),
                  }))}
                />
              ) : (
                <Switch
                  size="compact"
                  label={t('required', { name })}
                  checked={selection.required}
                  onToggle={() =>
                    selectResource(resource.hash, item.entry, {
                      ...selection,
                      required: !selection.required,
                    })
                  }
                />
              )}
            </div>
          ) : null}
        </div>
        {item.description ? (
          <p id={descriptionId} className="line-clamp-2 pl-6 text-caption text-muted-foreground">
            {describe(resource.hash, item.entry, item.description)}
          </p>
        ) : null}
      </div>
    );
  };

  const open = Boolean(selected || drafting);
  const usageName = (usage: HarnessProfileView['usages'][number]) => {
    if (usage.scope === 'personal') return t('personal');
    const project = navigation.projects.find((item) => usage.id === `project:${item.projectId}`);
    return project
      ? projectName(project, projectsText('defaultName'))
      : usage.name ||
          (usage.id === 'project:default' ? projectsText('defaultName') : r('usageUnknownProject'));
  };
  const summary = (item: HarnessProfile) => {
    const skills = item.resources.filter((ref) => ref.kind === 'skill').length;
    const hooks = item.resources.length - skills;
    const servers = item.mcpServerIds?.length ?? 0;
    return [
      t('countSkills', { count: skills }),
      servers ? t('countMcp', { count: servers }) : null,
      hooks ? t('countHooks', { count: hooks }) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  };
  const switched = new Set([
    'personal:default',
    ...navigation.projects.map((project) => `project:${project.projectId}`),
  ]);
  const places = [
    { id: 'personal:default', name: t('personal') },
    ...navigation.projects.map((project) => ({
      id: `project:${project.projectId}`,
      name: projectName(project, projectsText('defaultName')),
    })),
    ...(meta?.usages ?? [])
      .filter((usage) => !switched.has(usage.id))
      .map((usage) => ({ id: usage.id, name: usageName(usage) })),
  ];
  const use = (place: string, binding: { profileId: string; revision: number } | null) =>
    void work(async () => {
      const [scope, ...id] = place.split(':');
      await api.setDefault(
        await api.default(scope === 'personal' ? 'personal' : 'project', id.join(':')),
        binding,
      );
      setProfiles(await api.profileManagement());
      window.dispatchEvent(new Event(HARNESS_CHANGED));
    });
  const create = async () => {
    if (!(await choose(null))) return;
    focusName.current = true;
    setDrafting(true);
  };
  const shownProfiles = profiles.filter(
    (item) =>
      Boolean(item.archivedAt) === archived &&
      item.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const list = shownProfiles.length ? (
    <LibraryTiles aria-label={t('profile')} columns={open ? 'one' : 'tiles'}>
      {shownProfiles.map((item) => (
        <LibraryItem
          key={item.profileId}
          id={item.profileId}
          tile={<Boxes />}
          name={item.name}
          note={
            item.usages.length
              ? `${summary(item)} · ${item.usages.map(usageName).join(', ')}`
              : summary(item)
          }
          chosen={selected?.profileId === item.profileId}
          onClick={() => void choose(item)}
        />
      ))}
    </LibraryTiles>
  ) : !loaded ? null : profiles.length ? (
    <EmptyState title={r('noMatches')} />
  ) : (
    <EmptyView
      title={r('emptyHarness')}
      action={{ label: t('newProfile'), onClick: () => void create() }}
    />
  );
  const chosenCount = (key: SelectionKey) => {
    const mode = selectionMode(key);
    return mode === 'choose'
      ? (profile[key]?.length ?? 0)
      : t(mode === 'inherit' ? 'selectionInherit' : 'selectionNone');
  };
  const skillCount = profile.resources.filter((ref) => ref.kind === 'skill').length;
  const hookCount = profile.resources.length - skillCount;
  const copy = () => {
    focusName.current = true;
    setSelected(null);
    setDrafting(true);
    setProfile({ ...profileInput(profile), name: r('copyName', { name: profile.name }) });
    setPreview(null);
  };
  const archive = () => {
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
  };
  const actions = (
    <>
      <span
        data-testid="harness-status"
        role="status"
        aria-live="polite"
        className="shrink-0 text-caption text-muted-foreground"
      >
        {busy ? t('busy') : notice}
      </span>
      {selected ? (
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={skillsText('more')}
                disabled={busy}
              />
            }
          >
            <Ellipsis />
          </MenuTrigger>
          <MenuPopup align="end" className="w-44">
            <MenuItem onClick={copy}>{r('copy')}</MenuItem>
            <MenuItem onClick={archive}>{r(meta?.archivedAt ? 'restore' : 'archive')}</MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
      <Button
        size="compact"
        disabled={busy || !profile.name.trim() || (selected !== null && !dirty)}
        onClick={() => void saveProfile()}
      >
        {t('save')}
      </Button>
    </>
  );
  const title = (
    <Input
      size="compact"
      className="min-w-0 flex-1"
      ref={(field) => {
        if (!field || !focusName.current) return;
        focusName.current = false;
        field.focus();
      }}
      aria-label={t('name')}
      placeholder={t('name')}
      value={profile.name}
      onChange={(e) => setProfile({ ...profile, name: e.target.value })}
    />
  );
  const editor = (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5">
      <legend className="sr-only">{t('heading')}</legend>
      {selected ? (
        <SettingsGroup
          title={t('usedIn')}
          aside={
            meta && selected.revision !== meta.revision ? (
              <span className="text-caption text-muted-foreground">r{selected.revision}</span>
            ) : null
          }
        >
          {places.map((place) => {
            const usage = meta?.usages.find((item) => item.id === place.id);
            const older = usage && usage.revision !== selected.revision;
            return (
              <div key={place.id} className="settings-row !flex-row !items-center">
                <span className="min-w-0 [overflow-wrap:anywhere]">{place.name}</span>
                <span className="flex shrink-0 items-center gap-2">
                  {older ? (
                    <span className="text-caption text-muted-foreground">r{usage.revision}</span>
                  ) : null}
                  {older && switched.has(place.id) ? (
                    <Button
                      variant="tertiary"
                      size="compact"
                      aria-label={t('useRevisionIn', {
                        name: place.name,
                        revision: selected.revision,
                      })}
                      onClick={() => use(place.id, bindingOf(selected))}
                    >
                      {t('useRevision', { revision: selected.revision })}
                    </Button>
                  ) : null}
                  {switched.has(place.id) ? (
                    <Switch
                      label={t('useIn', { name: place.name })}
                      className="-mr-3 [&>span:last-child]:sr-only"
                      checked={Boolean(usage)}
                      disabled={busy || Boolean(meta?.archivedAt && !usage)}
                      onToggle={() => use(place.id, usage ? null : bindingOf(selected))}
                    />
                  ) : null}
                </span>
              </div>
            );
          })}
        </SettingsGroup>
      ) : null}
      <SettingsGroup title={t('contents')}>
        <Part name={r('skills')} count={skillCount || t('none')}>
          {skillShelves.length ? (
            skillShelves.map(([shelf, items]) => (
              <section key={shelf} aria-label={shelf} className="flex min-w-0 flex-col gap-2">
                <h3 className="text-caption text-muted-foreground">{shelf}</h3>
                {items.map((item) => choice('skill', item))}
              </section>
            ))
          ) : (
            <p className="text-muted-foreground">{r('emptySkills')}</p>
          )}
        </Part>
        <Part name={r('mcp')} count={chosenCount('mcpServerIds')}>
          {selectionGroups.filter((group) => group.key === 'mcpServerIds').map(selectionGroup)}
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
        </Part>
        <Part name={r('hooks')} count={hookCount || t('none')}>
          {extensions.length ? (
            extensions.map((item) => choice('extension', item))
          ) : (
            <p className="text-muted-foreground">{r('emptyHooks')}</p>
          )}
        </Part>
        {selectionGroups
          .filter((group) => group.key !== 'mcpServerIds')
          .map((group) => (
            <Part
              key={group.key}
              name={t(group.key === 'checkIds' ? 'projectChecks' : 'projectLsp')}
              count={chosenCount(group.key)}
            >
              {selectionGroup(group)}
            </Part>
          ))}
      </SettingsGroup>
      <SettingsGroup title={t('allowedWork')}>
        <div className="settings-row">
          <div>
            <h3>{t('policy')}</h3>
            {profile.policy === 'trusted-native' ? (
              <p className="text-warning">{t('nativeWarning')}</p>
            ) : null}
          </div>
          <div ref={policyField} className="shrink-0">
            <Select
              label={t('policy')}
              value={profile.policy}
              disabled={busy}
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
        </div>
        <div className="settings-row !flex-row !items-center">
          <div>
            <h3>{t('codemode')}</h3>
            <p>{t('codemodeHint')}</p>
          </div>
          <Switch
            label={t('codemode')}
            className="shrink-0 -mr-3 [&>span:last-child]:sr-only"
            checked={pendingProfile.allowedTools.includes('codemode')}
            disabled={profile.policy !== 'trusted-native'}
            onToggle={() =>
              setToolNames(
                [
                  ...pendingProfile.allowedTools.filter((name) => name !== 'codemode'),
                  ...(pendingProfile.allowedTools.includes('codemode') ? [] : ['codemode']),
                ].join(', '),
              )
            }
          />
        </div>
        <Part
          name={t('permissionPolicy')}
          count={profile.permissionPolicy ? profile.permissionPolicy.rules.length : t('none')}
        >
          <PermissionPolicyEditor
            value={profile.permissionPolicy}
            tools={preview?.snapshot.tools ?? []}
            names={pendingProfile.allowedTools}
            onChange={(permissionPolicy) =>
              setProfile((current) => ({ ...current, permissionPolicy }))
            }
          />
        </Part>
        <Part name={t('allowedTools')} count={pendingProfile.allowedTools.length}>
          <p className="text-caption text-muted-foreground">{t('toolsHint')}</p>
          <Textarea
            aria-label={t('allowedTools')}
            value={toolNames}
            onChange={(e) => setToolNames(e.target.value)}
            rows={4}
          />
        </Part>
        <Part name={t('commands')} count={pendingProfile.startupCommands.length || t('none')}>
          <p className="text-caption text-muted-foreground">{t('commandsHint')}</p>
          <Textarea
            aria-label={t('commands')}
            value={commands}
            onChange={(e) => setCommands(e.target.value)}
            rows={2}
          />
        </Part>
      </SettingsGroup>
      {selected && projectId ? (
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="tertiary"
              size="compact"
              disabled={!canPreview}
              onClick={() =>
                void work(async () => setPreview(await api.preview(bindingOf(selected), projectId)))
              }
            >
              {t('preview')}
            </Button>
            {canPreview ? null : (
              <span className="text-caption text-muted-foreground">{t('saveBeforePreview')}</span>
            )}
          </div>
          {preview && canPreview ? <HarnessPreviewView preview={preview} /> : null}
        </div>
      ) : null}
    </fieldset>
  );
  return (
    <div className="grid min-w-0 gap-4">
      {toolbar
        ? createPortal(
            <>
              {profiles.some((item) => item.archivedAt) ? (
                <Switch
                  label={r('showArchived')}
                  size="compact"
                  checked={archived}
                  onToggle={() => setArchived(!archived)}
                />
              ) : null}
              {profiles.length > 5 ? (
                <Input
                  size="compact"
                  className="w-44"
                  aria-label={r('profileSearch')}
                  placeholder={r('profileSearch')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              ) : null}
              {profiles.length ? (
                <Button
                  {...settingsRowTarget(navigation.item, 'harness-list')}
                  size="compact"
                  disabled={busy}
                  onClick={() => void create()}
                >
                  {t('newProfile')}
                </Button>
              ) : null}
            </>,
            toolbar,
          )
        : null}
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      {refusal ? (
        <HarnessRefusal
          refusal={refusal}
          onChangePolicy={
            open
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
      {refreshFailed ? (
        <div role="alert" className="flex items-center gap-3 text-body">
          <span>{r('savedListFailed')}</span>
          <Button
            variant="tertiary"
            size="compact"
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
      <LibrarySplit
        wide
        list={list}
        onClose={() => choose(null)}
        detail={
          open
            ? {
                id: selected?.profileId ?? 'new',
                label: selected?.name ?? t('newProfile'),
                title,
                actions,
                children: editor,
              }
            : undefined
        }
      />
      {confirmation.dialog}
    </div>
  );
}
