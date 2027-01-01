import type { HarnessApi } from '@corral/client';
import { type ProjectToolConfigRevision, RegisteredLspServer } from '@corral/contracts';
import { Button, Input, Textarea } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useReading } from '../../workbench/reading.ts';
import { SettingsEmpty, SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import {
  focusSettingsRow,
  SettingsRowFocus,
  useSettingsRowTarget,
} from '../../workbench/settingsRowTarget.ts';
import { readWorkspaceAgain, WORKSPACE_CHANGED } from '../../workbench/workspaceEvents.ts';
import { DeploymentSettings } from './DeploymentSettings.tsx';
import { PreviewSettings } from './PreviewSettings.tsx';
import { projectToolValues } from './projectToolValues.ts';
import {
  SettingsFormDialog,
  SettingsRow,
  SettingsRowActions,
  SettingsRowRemove,
} from './SettingsRow.tsx';

const empty = { id: '', name: '', argv: '', languages: '', extensions: '', seconds: '30' };
type Launch = Awaited<ReturnType<HarnessApi['inspectProjectTool']>>;
type ToolKind = 'check' | 'lsp';

export function ProjectToolSettings({
  api,
  projectId,
  config,
  refreshing = false,
  stale = false,
  onChange,
}: {
  api: HarnessApi;
  projectId: string;
  config: ProjectToolConfigRevision | null;
  refreshing?: boolean;
  stale?: boolean;
  onChange(config: ProjectToolConfigRevision): void;
}) {
  const target = useSettingsRowTarget();
  const t = useTranslations('Harness');
  const argvHint = useId();
  const [draft, setDraft] = useState(empty);
  const [opened, setOpened] = useState(empty);
  const [openedConfig, setOpenedConfig] = useState<ProjectToolConfigRevision | null | undefined>();
  const removeConfig = useRef<ProjectToolConfigRevision | null | undefined>(undefined);
  const [editing, setEditing] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const addLsp = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const runSettingsTask = useSettingsTask(`project-tools:${projectId}`);
  async function work(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await runSettingsTask(task);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : t('error'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(
    servers: RegisteredLspServer[],
    base: ProjectToolConfigRevision | null = config,
  ) {
    const saved = await api.saveProjectTools(projectId, base?.revision ?? 0, {
      ...projectToolValues(base),
      lspServers: servers,
    });
    onChange(saved);
    setEditing(null);
    setOpened(empty);
    setOpenedConfig(undefined);
    setDraft(empty);
    setNotice(t('toolsSaved', { revision: saved.revision }));
  }
  async function saveDraft() {
    if (busy) return false;
    const base = openedConfig === undefined ? config : openedConfig;
    return work(async () => {
      const parsed = RegisteredLspServer.safeParse({
        id: draft.id.trim(),
        name: draft.name,
        argv: draft.argv.split('\n').map((value) => value.trim()),
        languageIds: draft.languages.split(/[\s,]+/).filter(Boolean),
        fileExtensions: draft.extensions.split(/[\s,]+/).filter(Boolean),
        timeoutMs: Number(draft.seconds) * 1000,
      });
      if (!parsed.success) throw new Error(t('invalidLsp'));
      if (!editing && base?.lspServers.some((server) => server.id === parsed.data.id))
        throw new Error(t('duplicateLsp'));
      await save(
        [...(base?.lspServers ?? []).filter((server) => server.id !== editing), parsed.data],
        base,
      );
    });
  }
  async function submitDialog() {
    if (await saveDraft()) setDialogOpen(false);
  }
  function closeDialog() {
    setDialogOpen(false);
    setEditing(null);
    setOpened(empty);
    setOpenedConfig(undefined);
    setDraft(empty);
    setError('');
  }
  const tools: [ToolKind, { id: string; name: string }[]][] = [
    ['check', config?.checks ?? []],
    ['lsp', config?.lspServers ?? []],
  ];
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {busy || notice ? (
        <p role="status" className="text-body">
          {busy ? t('busy') : notice}
        </p>
      ) : null}
      {tools.map(([kind, list]) =>
        kind === 'check' && !list.length ? null : (
          <SettingsGroup
            key={kind}
            {...(kind === 'lsp' ? target('lsp') : {})}
            title={t(kind === 'check' ? 'projectChecks' : 'projectLsp')}
            count={list.length || undefined}
            bare
            aside={
              kind === 'lsp' ? (
                <Button
                  ref={addLsp}
                  variant="tertiary"
                  size="compact"
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setEditing(null);
                    setOpened(empty);
                    setOpenedConfig(config);
                    setDraft(empty);
                    setDialogOpen(true);
                  }}
                >
                  <Plus size={16} />
                  {t('addLsp')}
                </Button>
              ) : null
            }
          >
            {list.length ? (
              <ul
                aria-label={t(kind === 'check' ? 'projectChecks' : 'projectLsp')}
                className="settings-list divide-y divide-border overflow-hidden"
              >
                {list.map((tool) => (
                  <ToolRow
                    key={`${projectId}:${kind}:${tool.id}`}
                    name={tool.name}
                    id={tool.id}
                    revision={config?.revision ?? 0}
                    busy={busy || refreshing}
                    stale={stale}
                    onRead={() => api.inspectProjectTool(projectId, kind, tool.id)}
                    {...(kind === 'lsp' && 'languageIds' in tool
                      ? {
                          onEdit: () => {
                            const server = tool as RegisteredLspServer;
                            setError('');
                            setEditing(server.id);
                            const values = {
                              id: server.id,
                              name: server.name,
                              argv: server.argv.join('\n'),
                              languages: server.languageIds.join(', '),
                              extensions: server.fileExtensions.join(', '),
                              seconds: String(server.timeoutMs / 1000),
                            };
                            setOpened(values);
                            setOpenedConfig(config);
                            setDraft(values);
                            setDialogOpen(true);
                          },
                          onPrepareRemove: () => {
                            removeConfig.current = config;
                          },
                          onCancelRemove: () => {
                            removeConfig.current = undefined;
                          },
                          onRemove: async () => {
                            const base =
                              removeConfig.current === undefined ? config : removeConfig.current;
                            removeConfig.current = undefined;
                            const saved = await work(() =>
                              save(
                                (base?.lspServers ?? []).filter((server) => server.id !== tool.id),
                                base,
                              ),
                            );
                            if (saved) addLsp.current?.focus();
                          },
                        }
                      : {})}
                  />
                ))}
              </ul>
            ) : (
              <SettingsEmpty>{t('noProjectLsp')}</SettingsEmpty>
            )}
          </SettingsGroup>
        ),
      )}
      {error && !dialogOpen ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      {dialogOpen ? (
        <SettingsFormDialog
          title={editing ? t('editLsp', { name: draft.name || editing }) : t('addLsp')}
          busy={busy}
          error={error}
          cancelLabel={t('cancelLsp')}
          submitLabel={t('saveLsp')}
          submitDisabled={
            !draft.id.trim() ||
            !draft.name.trim() ||
            !draft.argv.trim() ||
            !draft.languages.trim() ||
            !draft.extensions.trim()
          }
          {...(editing ? {} : { returnFocus: addLsp })}
          dirty={JSON.stringify(draft) !== JSON.stringify(editing ? opened : empty)}
          saveBeforeLeave={saveDraft}
          onClose={closeDialog}
          onSubmit={() => void submitDialog()}
        >
          {(
            [
              ['id', 'lspId'],
              ['name', 'lspName'],
              ['languages', 'lspLanguages'],
              ['extensions', 'lspExtensions'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-1">
              {t(label)}
              <Input
                value={draft[key]}
                disabled={key === 'id' && editing !== null}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, [key]: event.target.value }))
                }
              />
            </label>
          ))}
          <label className="flex flex-col gap-1">
            {t('lspArgv')}
            <Textarea
              aria-describedby={argvHint}
              rows={3}
              value={draft.argv}
              onChange={(event) =>
                setDraft((current) => ({ ...current, argv: event.target.value }))
              }
            />
          </label>
          <p id={argvHint} className="text-caption text-muted-foreground">
            {t('lspSetupHint')} {t('lspArgvHint')}
          </p>
          <label className="flex flex-col gap-1">
            {t('lspTimeout')}
            <Input
              type="number"
              min={1}
              max={1800}
              value={draft.seconds}
              onChange={(event) =>
                setDraft((current) => ({ ...current, seconds: event.target.value }))
              }
            />
          </label>
        </SettingsFormDialog>
      ) : null}
      <PreviewSettings
        key={projectId}
        api={api}
        projectId={projectId}
        config={config}
        refreshing={refreshing}
        stale={stale}
        onChange={onChange}
      />
      <DeploymentSettings api={api} projectId={projectId} config={config} onChange={onChange} />
    </div>
  );
}

function ToolRow({
  name,
  id,
  revision,
  busy,
  stale,
  onRead,
  onEdit,
  onPrepareRemove,
  onCancelRemove,
  onRemove,
}: {
  name: string;
  id: string;
  revision: number;
  busy: boolean;
  stale: boolean;
  onRead: () => Promise<Launch>;
  onEdit?: () => void;
  onPrepareRemove?: () => void;
  onCancelRemove?: () => void;
  onRemove?: () => void;
}) {
  const t = useTranslations('Harness');
  const [detail, setDetail] = useState<{ open: boolean; revision: number }>();
  const [retry, setRetry] = useState(0);
  const open = detail?.open ?? false;
  const inspect = open || detail?.revision === revision;
  const read = useReading(inspect ? String(revision) : '', String(retry), async () => {
    if (!inspect) return null;
    const result = await onRead();
    if (result.configRevision > revision) readWorkspaceAgain();
    return result;
  });
  const launch = !busy && !stale && read.value?.configRevision === revision ? read.value : null;
  const unread =
    !busy && (stale || read.state === 'failed' || (read.state === 'ready' && inspect && !launch));
  return (
    <SettingsRow
      name={name}
      meta={id}
      open={open}
      onToggle={() => {
        if (!open && unread) setRetry((n) => n + 1);
        setDetail({ open: !open, revision });
      }}
    >
      {launch ? (
        <>
          <code className="break-all text-caption">{launch.command.argv.join(' ')}</code>
          <p className="break-all font-mono text-micro text-muted-foreground">
            SHA-256 {launch.fingerprint}
          </p>
        </>
      ) : (
        <p role={unread ? 'alert' : 'status'} className="text-caption text-muted-foreground">
          {t(unread ? 'launchUnread' : 'readingLaunch')}
        </p>
      )}
      <SettingsRowActions>
        {!launch && unread ? (
          <Button
            variant="tertiary"
            size="compact"
            disabled={busy}
            onClick={() => {
              readWorkspaceAgain();
              setRetry((n) => n + 1);
            }}
          >
            {t('readLaunchAgain')}
          </Button>
        ) : null}
        {onEdit ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={onEdit}>
            {t('editTool')}
          </Button>
        ) : null}
        {onRemove ? (
          <SettingsRowRemove
            label={t('removeTool')}
            title={t('removeToolTitle', { name })}
            cancelLabel={t('cancelLsp')}
            disabled={busy}
            onOpen={onPrepareRemove}
            onCancel={onCancelRemove}
            onConfirm={onRemove}
          />
        ) : null}
      </SettingsRowActions>
    </SettingsRow>
  );
}

export function WorkspaceToolSettings({ projectId }: { projectId: string }) {
  const { harnesses: api } = useServices();
  const { item } = useSettingsNavigation();
  const focus = useMemo(() => {
    if (!item?.startsWith('row:')) return focusSettingsRow;
    const origin = document.activeElement;
    return (row: HTMLElement | null) => {
      const active = document.activeElement;
      if (
        active === origin ||
        active === document.body ||
        active?.matches('[data-settings-screen], [data-sidebar="menu-button"][data-active="true"]')
      )
        focusSettingsRow(row);
    };
  }, [item]);
  const t = useTranslations('Harness');
  const files = useTranslations('Files');
  const [config, setConfig] = useState<ProjectToolConfigRevision | null>(),
    [refreshing, setRefreshing] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let latest = 0;
    const refresh = () => {
      const request = ++latest;
      setRefreshing(true);
      void api.projectTools(projectId).then(
        (value) => {
          if (request !== latest) return;
          setConfig(value);
          setRefreshing(false);
          setError('');
        },
        () => {
          if (request !== latest) return;
          setRefreshing(false);
          setError(t('loadFailed'));
        },
      );
    };
    refresh();
    window.addEventListener(WORKSPACE_CHANGED, refresh);
    return () => {
      latest++;
      window.removeEventListener(WORKSPACE_CHANGED, refresh);
    };
  }, [api, projectId, t]);
  const alert = error ? (
    <div role="alert" className="flex items-center gap-2 text-body text-destructive">
      <span>{error}</span>
      <Button variant="tertiary" size="compact" disabled={refreshing} onClick={readWorkspaceAgain}>
        {files('retry')}
      </Button>
    </div>
  ) : null;
  if (!api || config === undefined || (config && config.projectId !== projectId)) return alert;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {alert}
      <SettingsRowFocus.Provider value={focus}>
        <ProjectToolSettings
          api={api}
          projectId={projectId}
          config={config}
          refreshing={refreshing}
          stale={Boolean(error)}
          onChange={setConfig}
        />
      </SettingsRowFocus.Provider>
    </div>
  );
}
