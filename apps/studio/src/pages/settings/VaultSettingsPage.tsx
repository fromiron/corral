import type {
  VaultApplyResult,
  VaultBindings,
  VaultDomain,
  VaultPreview,
  VaultStatus,
} from '@corral/client';
import type { CorralNode } from '@corral/contracts';
import { ModelSelect, profileChoices } from '@corral/react';
import {
  Button,
  Checkbox,
  CheckboxGroup,
  CheckboxItem,
  fontWeights,
  Input,
  type ModelOption,
  Select,
} from '@corral/react/components';
import { X } from '@corral/react/icons';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useLocale } from '../../locale.tsx';
import { projectName } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import {
  applyPortablePreferences,
  portablePreferences,
} from '../../workbench/portable-preferences.ts';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsLayout } from './SettingsPage.tsx';

type Choice = { value: string; label: string };
const inputClass = 'min-w-0';

/** Who may take imported subagents: only an agent in the flow delegates; callable agents and
 * advisors do not (team-graph.md structure rule 11). */
export function subagentParents(nodes: readonly CorralNode[]): Choice[] {
  return nodes
    .filter((node) => node.type === 'agent' && node.invocation === 'scheduled')
    .map((node) => ({ value: node.id, label: node.label }));
}

export function VaultSettingsPage() {
  const t = useTranslations('Vault');
  const tc = useTranslations('Composer');
  const projectText = useTranslations('Projects');
  const defaultProjectName = projectText('defaultName');
  const { vault, repository, models } = useServices();
  const { locale, setLocale } = useLocale();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [password, setPassword] = useState('');
  const [selected, setSelected] = useState<VaultDomain[]>(['application', 'providers']);
  const [bindings, setBindings] = useState<VaultBindings>({});
  const [envelope, setEnvelope] = useState<unknown>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<VaultPreview | null>(null);
  const [previewDirty, setPreviewDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [projects, setProjects] = useState<Choice[]>([]);
  const [teams, setTeams] = useState<Choice[]>([]);
  const [sessions, setSessions] = useState<Choice[]>([]);
  const [parents, setParents] = useState<Choice[]>([]);
  const [profiles, setProfiles] = useState<ModelOption[]>([]);
  const [keys, setKeys] = useState<Choice[]>([]);
  const [includeSecrets, setIncludeSecrets] = useState<string[]>([]);
  const [etag, setEtag] = useState<string | null>(null);
  const [s3, setS3] = useState({
    endpoint: '',
    region: 'us-east-1',
    bucket: '',
    key: 'corral-settings.json',
    accessKeyId: '',
    secretAccessKey: '',
    sessionToken: '',
  });
  const projectId = bindings.subagents?.projectId ?? '';
  const teamId = bindings.subagents?.corralId ?? '';
  useEffect(() => {
    if (!vault) return;
    let cancelled = false;
    void Promise.all([
      vault.state(),
      repository.listProjects(),
      repository.list(),
      models?.profiles() ?? [],
      models?.auth() ?? [],
    ])
      .then(([state, projects, teams, profiles, providers]) => {
        if (cancelled) return;
        setStatus(state);
        setSelected((current) =>
          current.filter((domain) =>
            state.domains.some((item) => item.domain === domain && item.available),
          ),
        );
        setProjects(
          projects.map((project) => ({
            value: project.projectId,
            label: projectName(project, defaultProjectName),
          })),
        );
        setTeams(teams.map((team) => ({ value: team.corralId, label: team.name })));
        setProfiles(
          profileChoices(
            profiles
              .filter((profile) => profile.available)
              .map((profile) => ({
                ...profile,
                label: `${profile.providerName} · ${profile.modelName ?? profile.modelId}`,
              })),
            { profiles: tc('modelPicker.profiles'), unavailable: tc('modelPicker.unavailable') },
          ),
        );
        setKeys(
          providers
            .filter((provider) => provider.method === 'api_key' && provider.source === 'corral')
            .map((provider) => ({ value: provider.providerId, label: provider.name })),
        );
      })
      .catch(() => {
        if (!cancelled) setError(t('loadFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [vault, repository, models, t, tc, defaultProjectName]);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      projectId ? repository.listSessions(projectId) : [],
      teamId ? repository.get(teamId) : null,
    ])
      .then(([sessions, team]) => {
        if (cancelled) return;
        setSessions(
          sessions.map((session) => ({ value: session.sessionId, label: session.title })),
        );
        setParents(team ? subagentParents(team.definition.nodes) : []);
      })
      .catch(() => {
        if (!cancelled) setError(t('loadFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [repository, projectId, teamId, t]);
  const capture = () => ({
    password,
    domains: selected,
    application: portablePreferences(locale),
    bindings,
    includeSecrets,
  });
  const runSettingsTask = useSettingsTask('vault');
  useSettingsForm({
    dirty: Boolean(preview || s3.secretAccessKey || s3.sessionToken),
    pending: busy,
  });
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await runSettingsTask(action);
    } catch (error) {
      setError(error instanceof Error ? error.message : t('failed'));
    } finally {
      if (vault) {
        try {
          setStatus(await vault.options(bindings));
        } catch {
          /* Keep the original operation error; retrying the page refreshes state. */
        }
      }
      setBusy(false);
    }
  }
  async function finish(result: VaultApplyResult) {
    if (!vault) return;
    if (result.application) {
      const readback = await applyPortablePreferences(
        result.application.target,
        result.application.expectedRevision,
        locale,
        setLocale,
      );
      result = await vault.acknowledge({ id: result.id, password, application: readback });
    }
    setMessage(t(result.status === 'rolled_back' ? 'rolledBack' : 'saved'));
  }
  function bind(domain: VaultDomain, key: string, value: string) {
    setBindings((current) => ({ ...current, [domain]: { ...current[domain], [key]: value } }));
    setPreview(null);
  }
  function toggleDomain(domain: VaultDomain) {
    setSelected((values) =>
      values.includes(domain) ? values.filter((value) => value !== domain) : [...values, domain],
    );
  }
  function clearFile() {
    setEnvelope(null);
    setFileName(null);
    setPreview(null);
  }
  const canAct = Boolean(vault && password.length >= 12 && !busy);
  const pending = status && !['idle', 'committed', 'rolled_back'].includes(status.status);
  const domains = status?.domains ?? [];
  const bindingHint = domains.some(({ available }) => !available)
    ? 'vault-binding-hint'
    : undefined;
  return (
    <SettingsLayout active="vault">
      <main className="settings-content">
        {!vault ? (
          <p className="text-body text-muted-foreground">{t('serverOnly')}</p>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-body">
              {t('password')}
              <Input
                type="password"
                aria-describedby="vault-password-hint"
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
              />
            </label>
            <p id="vault-password-hint" className="text-caption text-muted-foreground">
              {t('passwordHint')}
            </p>
            <section className="settings-surface flex flex-col gap-3" aria-label={t('scope')}>
              <h3 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
                {t('scope')}
              </h3>
              <CheckboxGroup
                aria-label={t('scope')}
                checkedIndices={
                  new Set(
                    domains.flatMap(({ domain }, index) =>
                      selected.includes(domain) ? [index] : [],
                    ),
                  )
                }
              >
                {domains.map(({ domain, available }, index) => (
                  <CheckboxItem
                    key={domain}
                    index={index}
                    label={t(domain)}
                    checked={selected.includes(domain)}
                    disabled={busy || !available}
                    aria-describedby={available ? undefined : bindingHint}
                    onToggle={() => toggleDomain(domain)}
                  />
                ))}
              </CheckboxGroup>
              {/* What never leaves this computer, beside the choice of what does. */}
              <p className="text-caption text-muted-foreground">{t('excluded')}</p>
              <div className="flex flex-wrap gap-2">
                <Select
                  label={t('project')}
                  value={projectId || null}
                  placeholder={t('project')}
                  options={projects}
                  disabled={busy}
                  onValueChange={(value) => {
                    setBindings((current) => ({
                      ...current,
                      subagents: {
                        ...current.subagents,
                        projectId: value,
                        corralId: '',
                        parentNodeId: '',
                      },
                      mcp: { ...current.mcp, projectId: value },
                      skills: { ...current.skills, projectId: value },
                      plugins: { ...current.plugins, projectId: value },
                    }));
                    setPreview(null);
                  }}
                />
                <Select
                  label={t('team')}
                  value={teamId || null}
                  placeholder={t('team')}
                  options={teams}
                  disabled={busy}
                  onValueChange={(value) => bind('subagents', 'corralId', value)}
                />
                <Button
                  size="compact"
                  variant="tertiary"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      setStatus(await vault.options(bindings));
                    })
                  }
                >
                  {t('refreshBindings')}
                </Button>
              </div>
              {bindingHint ? (
                <p id={bindingHint} className="text-caption text-muted-foreground">
                  {t('needsBinding')}
                </p>
              ) : null}
              {keys.length ? (
                <details>
                  <summary className="cursor-pointer text-body">{t('secretOptions')}</summary>
                  <p className="my-2 text-caption text-muted-foreground">{t('secretHint')}</p>
                  <CheckboxGroup
                    aria-label={t('secretOptions')}
                    checkedIndices={
                      new Set(
                        keys.flatMap((key, index) =>
                          includeSecrets.includes(key.value) ? [index] : [],
                        ),
                      )
                    }
                  >
                    {keys.map((key, index) => (
                      <CheckboxItem
                        key={key.value}
                        index={index}
                        label={key.label}
                        checked={includeSecrets.includes(key.value)}
                        disabled={busy}
                        onToggle={() =>
                          setIncludeSecrets((values) =>
                            values.includes(key.value)
                              ? values.filter((id) => id !== key.value)
                              : [...values, key.value],
                          )
                        }
                      />
                    ))}
                  </CheckboxGroup>
                </details>
              ) : null}
              <Button
                className="self-start"
                size="compact"
                disabled={!canAct || !selected.length}
                onClick={() =>
                  void act(async () => {
                    const result = await vault.capture(capture());
                    const url = URL.createObjectURL(
                      new Blob([JSON.stringify(result.envelope)], { type: 'application/json' }),
                    );
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = 'corral-settings-vault.json';
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    setMessage(t('exported'));
                  })
                }
              >
                {t('export')}
              </Button>
            </section>
            <section className="settings-surface flex flex-col gap-3" aria-label={t('import')}>
              <h3 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
                {t('import')}
              </h3>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  variant="tertiary"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                >
                  {t('chooseFile')}
                </Button>
                {fileName ? (
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 truncate text-body">{fileName}</span>
                    <Button
                      variant="ghost"
                      size="icon-compact"
                      aria-label={t('clearFile', { name: fileName })}
                      disabled={busy}
                      onClick={clearFile}
                    >
                      <X aria-hidden />
                    </Button>
                  </span>
                ) : null}
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  tabIndex={-1}
                  aria-label={t('file')}
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (!file) return;
                    void act(async () => {
                      if (file.size > 16 * 1024 * 1024) throw new Error(t('tooLarge'));
                      setEnvelope(JSON.parse(await file.text()));
                      setFileName(file.name);
                      setPreview(null);
                      setSelected([]);
                    });
                  }}
                />
              </div>
              <Button
                className="self-start"
                size="compact"
                variant="tertiary"
                disabled={!canAct || !envelope}
                onClick={() =>
                  void act(async () => {
                    setPreview(
                      await vault.preview({
                        envelope,
                        password,
                        application: portablePreferences(locale),
                        bindings,
                      }),
                    );
                    setPreviewDirty(false);
                    setSelected([]);
                  })
                }
              >
                {t('preview')}
              </Button>
              {preview?.entries.map((entry) => (
                <div key={entry.domain} className="border-t border-border pt-2">
                  <Checkbox
                    label={`${t(entry.domain)} · ${t(entry.changed ? 'changed' : 'unchanged')}`}
                    disabled={busy || !entry.available}
                    checked={selected.includes(entry.domain)}
                    onToggle={() => toggleDomain(entry.domain)}
                  />
                  {entry.warnings.map((warning) => (
                    <p key={warning} className="mt-1 text-caption text-muted-foreground">
                      {warning}
                    </p>
                  ))}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {entry.fields.map((field) => {
                      const value = bindings[entry.domain]?.[field.key] ?? '';
                      const bind = (next: string) => {
                        setPreviewDirty(true);
                        setBindings((current) => ({
                          ...current,
                          [entry.domain]: { ...current[entry.domain], [field.key]: next },
                        }));
                      };
                      // A model is chosen with the searchable, grouped model field.
                      if (field.kind === 'model')
                        return (
                          <div key={field.key} className="min-w-56">
                            <ModelSelect
                              label={field.label}
                              placeholder={field.label}
                              value={value}
                              options={profiles}
                              disabled={busy}
                              onValueChange={bind}
                            />
                          </div>
                        );
                      const options =
                        field.kind === 'project'
                          ? projects
                          : field.kind === 'team'
                            ? teams
                            : field.kind === 'session'
                              ? sessions
                              : field.kind === 'parent'
                                ? parents
                                : null;
                      return options ? (
                        <Select
                          key={field.key}
                          label={field.label}
                          placeholder={field.label}
                          value={value || null}
                          options={options}
                          disabled={busy}
                          onValueChange={(value) => {
                            setPreviewDirty(true);
                            setBindings((current) => ({
                              ...current,
                              [entry.domain]: { ...current[entry.domain], [field.key]: value },
                            }));
                          }}
                        />
                      ) : (
                        <label key={field.key} className="flex flex-col gap-1 text-caption">
                          {field.label}
                          <Input
                            value={value}
                            disabled={busy}
                            onChange={(event) => {
                              setPreviewDirty(true);
                              setBindings((current) => ({
                                ...current,
                                [entry.domain]: {
                                  ...current[entry.domain],
                                  [field.key]: event.target.value,
                                },
                              }));
                            }}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
              {preview ? (
                <Button
                  className="self-start"
                  size="compact"
                  disabled={!canAct || !selected.length || Boolean(pending) || previewDirty}
                  onClick={() =>
                    void act(async () => {
                      await finish(
                        await vault.apply({
                          previewId: preview.previewId,
                          domains: selected,
                          password,
                        }),
                      );
                      setPreview(null);
                    })
                  }
                >
                  {t('apply', { count: selected.length })}
                </Button>
              ) : null}
            </section>
            {pending ? (
              <section className="settings-surface flex flex-col gap-2" aria-label={t('recovery')}>
                <h3
                  className="text-subtitle"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {t('recovery')}
                </h3>
                <p className="text-body text-muted-foreground">{t('recoveryHint')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="compact"
                    disabled={!canAct}
                    onClick={() =>
                      void act(async () => {
                        await finish(await vault.pending(password));
                      })
                    }
                  >
                    {t('resume')}
                  </Button>
                  <Button
                    size="compact"
                    variant="tertiary"
                    disabled={!canAct}
                    onClick={() =>
                      void act(async () => {
                        await finish(await vault.rollback(password));
                      })
                    }
                  >
                    {t('rollback')}
                  </Button>
                </div>
              </section>
            ) : null}
            <details className="settings-surface">
              <summary
                className="cursor-pointer text-subtitle"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('s3')}
              </summary>
              <p className="my-2 text-caption text-muted-foreground">{t('s3Hint')}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    'endpoint',
                    'region',
                    'bucket',
                    'key',
                    'accessKeyId',
                    'secretAccessKey',
                    'sessionToken',
                  ] as const
                ).map((key) => (
                  <label key={key} className="flex flex-col gap-1 text-caption">
                    {t(key)}
                    <Input
                      type={
                        key === 'secretAccessKey' || key === 'sessionToken' ? 'password' : 'text'
                      }
                      autoComplete="off"
                      value={s3[key]}
                      disabled={busy}
                      onChange={(event) =>
                        setS3((value) => ({ ...value, [key]: event.target.value }))
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  size="compact"
                  variant="tertiary"
                  disabled={
                    !canAct || !s3.endpoint || !s3.bucket || !s3.accessKeyId || !s3.secretAccessKey
                  }
                  onClick={() =>
                    void act(async () => {
                      await vault.saveConnection({
                        password,
                        config: {
                          endpoint: s3.endpoint,
                          region: s3.region,
                          bucket: s3.bucket,
                          key: s3.key,
                        },
                        credentials: {
                          accessKeyId: s3.accessKeyId,
                          secretAccessKey: s3.secretAccessKey,
                          ...(s3.sessionToken ? { sessionToken: s3.sessionToken } : {}),
                        },
                      });
                      setS3((value) => ({
                        ...value,
                        accessKeyId: '',
                        secretAccessKey: '',
                        sessionToken: '',
                      }));
                      setEtag(null);
                      setMessage(t('connectionSaved'));
                    })
                  }
                >
                  {t('saveConnection')}
                </Button>
                <Button
                  size="compact"
                  variant="tertiary"
                  disabled={!canAct || !status?.s3Configured}
                  onClick={() =>
                    void act(async () => {
                      const result = await vault.download(password);
                      setEtag(result.etag);
                      setEnvelope(result.envelope);
                      setFileName(null);
                      setPreview(null);
                      setSelected([]);
                      setMessage(t(result.envelope ? 'downloaded' : 'remoteEmpty'));
                    })
                  }
                >
                  {t('download')}
                </Button>
                <Button
                  size="compact"
                  disabled={!canAct || !status?.s3Configured || !selected.length}
                  onClick={() =>
                    void act(async () => {
                      const result = await vault.upload({ ...capture(), expectedEtag: etag });
                      setEtag(result.etag);
                      setMessage(t('uploaded'));
                    })
                  }
                >
                  {t('upload')}
                </Button>
              </div>
              {etag ? (
                <p className="mt-2 break-all text-caption text-muted-foreground">
                  {t('remoteRevision', { revision: etag })}
                </p>
              ) : null}
            </details>
            {message ? (
              <p role="status" className="text-body">
                {message}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-body text-danger">
                {error}
              </p>
            ) : null}
          </>
        )}
      </main>
    </SettingsLayout>
  );
}
