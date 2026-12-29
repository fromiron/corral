import type { HarnessApi } from '@corral/client';
import { type ProjectToolConfigRevision, RegisteredDeployment } from '@corral/contracts';
import { Button, Input, Textarea } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { SettingsEmpty, SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { projectToolValues } from './projectToolValues.ts';
import {
  SettingsFormDialog,
  SettingsRow,
  SettingsRowActions,
  SettingsRowRemove,
} from './SettingsRow.tsx';

const empty = {
  id: '',
  name: '',
  environment: '',
  argv: '',
  readbackArgv: '',
  envRefs: '',
  seconds: '300',
};
export function DeploymentSettings({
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
  const t = useTranslations('Deployment');
  const [draft, setDraft] = useState(empty);
  const [opened, setOpened] = useState(empty);
  const [openedConfig, setOpenedConfig] = useState<ProjectToolConfigRevision | null | undefined>();
  const removeConfig = useRef<ProjectToolConfigRevision | null | undefined>(undefined);
  const [editing, setEditing] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const run = useSettingsTask(`project-deployments:${projectId}`);
  async function work(action: () => Promise<void>) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await run(action);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(
    deployments: RegisteredDeployment[],
    base: ProjectToolConfigRevision | null = config,
  ) {
    const next = await api.saveProjectTools(projectId, base?.revision ?? 0, {
      ...projectToolValues(base),
      deployments,
    });
    onChange(next);
    setDraft(empty);
    setOpened(empty);
    setOpenedConfig(undefined);
    setEditing(null);
    setNotice(t('saved'));
  }
  async function saveDraft() {
    const base = openedConfig === undefined ? config : openedConfig;
    return work(async () => {
      const parsed = RegisteredDeployment.safeParse({
        id: draft.id.trim(),
        name: draft.name,
        environment: draft.environment.trim(),
        argv: draft.argv.split('\n').map((value) => value.trim()),
        readbackArgv: draft.readbackArgv.split('\n').map((value) => value.trim()),
        envRefs: draft.envRefs.split(/[\s,]+/).filter(Boolean),
        timeoutMs: Number(draft.seconds) * 1000,
      });
      if (!parsed.success) throw new Error(t('invalid'));
      if (!editing && base?.deployments?.some((item) => item.id === parsed.data.id))
        throw new Error(t('duplicate'));
      await save(
        [...(base?.deployments ?? []).filter((item) => item.id !== editing), parsed.data],
        base,
      );
    });
  }
  async function submitDialog() {
    if (await saveDraft()) setDialogOpen(false);
  }
  function closeDialog() {
    setDialogOpen(false);
    setDraft(empty);
    setOpened(empty);
    setOpenedConfig(undefined);
    setEditing(null);
    setError('');
  }
  const deployments = config?.deployments ?? [];
  return (
    <SettingsGroup
      title={t('settingsTitle')}
      count={deployments.length || undefined}
      bare
      aside={
        <Button
          ref={add}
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
          {t('add')}
        </Button>
      }
    >
      {deployments.length ? (
        <ul
          aria-label={t('settingsTitle')}
          className="settings-list divide-y divide-border overflow-hidden"
        >
          {deployments.map((profile) => (
            <DeploymentRow
              key={profile.id}
              profile={profile}
              busy={busy}
              onEdit={() => {
                setError('');
                setEditing(profile.id);
                const values = {
                  id: profile.id,
                  name: profile.name,
                  environment: profile.environment,
                  argv: profile.argv.join('\n'),
                  readbackArgv: profile.readbackArgv.join('\n'),
                  envRefs: profile.envRefs.join(', '),
                  seconds: String(profile.timeoutMs / 1000),
                };
                setOpened(values);
                setOpenedConfig(config);
                setDraft(values);
                setDialogOpen(true);
              }}
              onPrepareRemove={() => {
                removeConfig.current = config;
              }}
              onCancelRemove={() => {
                removeConfig.current = undefined;
              }}
              onRemove={async () => {
                const base = removeConfig.current === undefined ? config : removeConfig.current;
                removeConfig.current = undefined;
                const saved = await work(() =>
                  save(
                    (base?.deployments ?? []).filter((item) => item.id !== profile.id),
                    base,
                  ),
                );
                if (saved) add.current?.focus();
              }}
            />
          ))}
        </ul>
      ) : (
        <SettingsEmpty>{t('noDeployments')}</SettingsEmpty>
      )}
      {error && !dialogOpen ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-body">
          {notice}
        </p>
      ) : null}
      {dialogOpen ? (
        <SettingsFormDialog
          title={editing ? t('editTitle', { name: draft.name || editing }) : t('add')}
          busy={busy}
          error={error}
          cancelLabel={t('cancel')}
          submitLabel={t('save')}
          submitDisabled={
            !draft.id.trim() ||
            !draft.name.trim() ||
            !draft.environment.trim() ||
            !draft.argv.trim() ||
            !draft.readbackArgv.trim()
          }
          {...(editing ? {} : { returnFocus: add })}
          dirty={JSON.stringify(draft) !== JSON.stringify(editing ? opened : empty)}
          saveBeforeLeave={saveDraft}
          onClose={closeDialog}
          onSubmit={() => void submitDialog()}
        >
          {(['id', 'name', 'environment', 'envRefs'] as const).map((key) => (
            <label key={key} className="flex flex-col gap-1">
              {t(key)}
              <Input
                name={key}
                value={draft[key]}
                disabled={key === 'id' && editing !== null}
                onChange={(event) => setDraft((draft) => ({ ...draft, [key]: event.target.value }))}
              />
            </label>
          ))}
          <p className="text-caption text-muted-foreground">{t('envHint')}</p>
          {(['argv', 'readbackArgv'] as const).map((key) => (
            <label key={key} className="flex flex-col gap-1">
              {t(key)}
              <Textarea
                rows={3}
                placeholder={key === 'argv' ? 'deploy\n--preview' : 'status\n--json'}
                value={draft[key]}
                onChange={(event) => setDraft((draft) => ({ ...draft, [key]: event.target.value }))}
              />
            </label>
          ))}
          <p className="text-caption text-muted-foreground">{t('argvHint')}</p>
          <details className="text-caption text-muted-foreground">
            <summary className="cursor-pointer text-foreground">{t('readbackFormat')}</summary>
            <p>{t('readbackHint')}</p>
          </details>
          <label className="flex flex-col gap-1">
            {t('timeout')}
            <Input
              type="number"
              min={1}
              max={1800}
              value={draft.seconds}
              onChange={(event) => setDraft((draft) => ({ ...draft, seconds: event.target.value }))}
            />
          </label>
        </SettingsFormDialog>
      ) : null}
    </SettingsGroup>
  );
}

function DeploymentRow({
  profile,
  busy,
  onEdit,
  onPrepareRemove,
  onCancelRemove,
  onRemove,
}: {
  profile: RegisteredDeployment;
  busy: boolean;
  onEdit: () => void;
  onPrepareRemove?: () => void;
  onCancelRemove?: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations('Deployment');
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow
      name={profile.name}
      meta={profile.environment}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
        <dt className="text-muted-foreground">{t('deployCommand')}</dt>
        <dd className="break-all font-mono">{profile.argv.join(' ')}</dd>
        <dt className="text-muted-foreground">{t('readbackCommand')}</dt>
        <dd className="break-all font-mono">{profile.readbackArgv.join(' ')}</dd>
        <dt className="text-muted-foreground">{t('credentials')}</dt>
        <dd className="break-all font-mono">
          {profile.envRefs.length ? profile.envRefs.join(', ') : t('none')}
        </dd>
      </dl>
      <SettingsRowActions>
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onEdit}>
          {t('edit')}
        </Button>
        <SettingsRowRemove
          label={t('remove')}
          title={t('removeTitle', { name: profile.name })}
          cancelLabel={t('cancel')}
          disabled={busy}
          onOpen={onPrepareRemove}
          onCancel={onCancelRemove}
          onConfirm={onRemove}
        />
      </SettingsRowActions>
    </SettingsRow>
  );
}
