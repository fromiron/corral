import type { HarnessApi } from '@corral/client';
import { type ProjectToolConfigRevision, RegisteredLspServer } from '@corral/contracts';
import { Button, fontWeights, Input, Textarea } from '@corral/react/components';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { WORKSPACE_CHANGED } from '../FilesViews.tsx';
import { DeploymentSettings } from './DeploymentSettings.tsx';
import { projectToolValues } from './projectToolValues.ts';
import {
  SettingsFormDialog,
  SettingsListHead,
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
  onChange,
}: {
  api: HarnessApi;
  projectId: string;
  config: ProjectToolConfigRevision | null;
  onChange(config: ProjectToolConfigRevision): void;
}) {
  const target = useSettingsRowTarget();
  const t = useTranslations('Harness'),
    heading = useId();
  const [draft, setDraft] = useState(empty);
  const [opened, setOpened] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const addLsp = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [launches, setLaunches] = useState<Record<string, Launch>>({});
  const [unread, setUnread] = useState<Record<string, true>>({});
  const runSettingsTask = useSettingsTask(`project-tools:${projectId}`);
  const confirmLeave = useSettingsForm({
    dirty: JSON.stringify(draft) !== JSON.stringify(editing ? opened : empty),
    pending: busy,
    save: saveDraft,
  });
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
  async function save(servers: RegisteredLspServer[]) {
    const saved = await api.saveProjectTools(projectId, config?.revision ?? 0, {
      ...projectToolValues(config),
      lspServers: servers,
    });
    onChange(saved);
    setLaunches({});
    setEditing(null);
    setDraft(empty);
    setNotice(t('toolsSaved', { revision: saved.revision }));
  }
  async function saveDraft() {
    if (busy) return false;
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
      if (!editing && config?.lspServers.some((server) => server.id === parsed.data.id))
        throw new Error(t('duplicateLsp'));
      await save([
        ...(config?.lspServers ?? []).filter((server) => server.id !== editing),
        parsed.data,
      ]);
    });
  }
  async function submitDialog() {
    if (await saveDraft()) setDialogOpen(false);
  }
  async function closeDialog() {
    if (busy || !(await confirmLeave())) return;
    setDialogOpen(false);
    setEditing(null);
    setDraft(empty);
    setError('');
  }
  function inspect(kind: ToolKind, id: string) {
    const key = `${kind}:${id}`;
    if (launches[key]) return;
    setUnread(({ [key]: _, ...rest }) => rest);
    void work(async () => {
      const inspected = await api.inspectProjectTool(projectId, kind, id);
      setLaunches((current) => ({ ...current, [key]: inspected }));
    }).then((read) => {
      if (!read) setUnread((current) => ({ ...current, [key]: true }));
    });
  }
  const tools: [ToolKind, { id: string; name: string }[]][] = [
    ['check', config?.checks ?? []],
    ['lsp', config?.lspServers ?? []],
  ];
  return (
    <section className="flex flex-col gap-4" aria-labelledby={heading}>
      <h3
        id={heading}
        className="text-subtitle text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('projectTools')}
      </h3>
      <p className="text-caption text-muted-foreground">{t('checkTrustHint')}</p>
      {busy || notice ? (
        <p role="status" className="text-body">
          {busy ? t('busy') : notice}
        </p>
      ) : null}
      {tools.map(([kind, list]) => (
        <div
          key={kind}
          {...target(kind === 'check' ? 'checks' : 'lsp')}
          className="flex flex-col gap-3"
        >
          <SettingsListHead
            title={t(kind === 'check' ? 'projectChecks' : 'projectLsp')}
            {...(kind === 'lsp'
              ? {
                  addLabel: t('addLsp'),
                  addRef: addLsp,
                  onAdd: () => {
                    setError('');
                    setNotice('');
                    setEditing(null);
                    setDraft(empty);
                    setDialogOpen(true);
                  },
                }
              : {})}
          />
          {kind === 'lsp' ? (
            <p className="text-caption text-muted-foreground">{t('lspSetupHint')}</p>
          ) : null}
          {list.length ? (
            <ul
              aria-label={t(kind === 'check' ? 'projectChecks' : 'projectLsp')}
              className="settings-list divide-y divide-border overflow-hidden"
            >
              {list.map((tool) => (
                <ToolRow
                  key={`${kind}:${tool.id}`}
                  name={tool.name}
                  id={tool.id}
                  launch={launches[`${kind}:${tool.id}`]}
                  unread={Boolean(unread[`${kind}:${tool.id}`])}
                  busy={busy}
                  onRead={() => inspect(kind, tool.id)}
                  onTrust={(launch) =>
                    void work(async () => {
                      const saved = await api.trustProjectTool(
                        projectId,
                        kind,
                        tool.id,
                        launch.fingerprint,
                        !launch.trustedAt,
                      );
                      setLaunches((current) => ({
                        ...current,
                        [`${kind}:${tool.id}`]: { ...launch, ...saved },
                      }));
                    })
                  }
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
                          setDraft(values);
                          setDialogOpen(true);
                        },
                        onRemove: () => {
                          addLsp.current?.focus();
                          void work(() =>
                            save(
                              (config?.lspServers ?? []).filter((server) => server.id !== tool.id),
                            ),
                          );
                        },
                      }
                    : {})}
                />
              ))}
            </ul>
          ) : (
            <p className="text-caption text-muted-foreground">
              {t(kind === 'check' ? 'noProjectChecks' : 'noProjectLsp')}
            </p>
          )}
        </div>
      ))}
      {error && !dialogOpen ? (
        <p role="alert" className="text-body text-danger">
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
          onClose={() => void closeDialog()}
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
              rows={3}
              value={draft.argv}
              onChange={(event) =>
                setDraft((current) => ({ ...current, argv: event.target.value }))
              }
            />
          </label>
          <p className="text-caption text-muted-foreground">{t('lspArgvHint')}</p>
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
      <DeploymentSettings api={api} projectId={projectId} config={config} onChange={onChange} />
    </section>
  );
}

function ToolRow({
  name,
  id,
  launch,
  unread,
  busy,
  onRead,
  onTrust,
  onEdit,
  onRemove,
}: {
  name: string;
  id: string;
  launch: Launch | undefined;
  unread: boolean;
  busy: boolean;
  onRead: () => void;
  onTrust: (launch: Launch) => void;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const t = useTranslations('Harness');
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow
      name={name}
      meta={id}
      open={open}
      onToggle={() => {
        if (!open) onRead();
        setOpen(!open);
      }}
    >
      {launch ? (
        <>
          <code className="break-all text-caption">{launch.command.argv.join(' ')}</code>
          <p className="break-all font-mono text-2xs text-muted-foreground">
            SHA-256 {launch.fingerprint}
          </p>
        </>
      ) : (
        <p className="text-caption text-muted-foreground">
          {t(unread ? 'launchUnread' : 'readingLaunch')}
        </p>
      )}
      <SettingsRowActions>
        {launch ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={() => onTrust(launch)}>
            {t(launch.trustedAt ? 'revokeCheckTrust' : 'trustCheck')}
          </Button>
        ) : unread ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={onRead}>
            {t('readLaunchAgain')}
          </Button>
        ) : null}
        {onEdit ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={onEdit}>
            {t('editTool')}
          </Button>
        ) : null}
        {onRemove ? (
          <SettingsRowRemove label={t('removeTool')} disabled={busy} onClick={onRemove} />
        ) : null}
      </SettingsRowActions>
    </SettingsRow>
  );
}

export function WorkspaceToolSettings({ projectId }: { projectId: string }) {
  const { harnesses: api } = useServices();
  const t = useTranslations('Harness');
  const [config, setConfig] = useState<ProjectToolConfigRevision | null>(null),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (api)
        void api.projectTools(projectId).then(
          (value) => {
            if (active) {
              setConfig(value);
              setLoaded(true);
              setError('');
            }
          },
          () => active && setError(t('loadFailed')),
        );
    };
    refresh();
    window.addEventListener(WORKSPACE_CHANGED, refresh);
    return () => {
      active = false;
      window.removeEventListener(WORKSPACE_CHANGED, refresh);
    };
  }, [api, projectId, t]);
  return error ? (
    <p role="alert">{error}</p>
  ) : api && loaded ? (
    <ProjectToolSettings api={api} projectId={projectId} config={config} onChange={setConfig} />
  ) : null;
}
