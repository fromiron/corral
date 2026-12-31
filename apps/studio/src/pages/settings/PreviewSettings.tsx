import { ApiError, type HarnessApi } from '@corral/client';
import {
  Identifier,
  type ProjectToolConfig,
  type ProjectToolConfigRevision,
  RegisteredPreviewService,
  ShellId,
  type VisualCapturePreparation,
  VisualScenarioConfig,
} from '@corral/contracts';
import { Button, Input, Select, Textarea } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { captureInstallCommands, useCaptureText } from '../../workbench/autoCaptureMessages.ts';
import { SettingsEmpty, SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import {
  captureIssue,
  desktop,
  VisualScenarioFields,
} from '../../workbench/VisualScenarioFields.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { AutoCaptureSettings } from './AutoCaptureSettings.tsx';
import { projectToolValues } from './projectToolValues.ts';
import {
  SettingsFormDialog,
  SettingsRow,
  SettingsRowActions,
  SettingsRowRemove,
} from './SettingsRow.tsx';

type Service = NonNullable<ProjectToolConfig['previewServices']>[number];
type Base = ProjectToolConfigRevision | null;
type Editor = { base: Base; editing: boolean } & (
  | { kind: 'service'; initial: Service; draft: Service }
  | { kind: 'scenario'; initial: VisualScenarioConfig; draft: VisualScenarioConfig }
);

export function PreviewSettings({
  api,
  projectId,
  config,
  refreshing,
  stale,
  onChange,
}: {
  api: HarnessApi;
  projectId: string;
  config: Base;
  refreshing: boolean;
  stale: boolean;
  onChange: (next: ProjectToolConfigRevision) => void;
}) {
  const t = useTranslations('BriefCapture');
  const target = useSettingsRowTarget();
  const { workspaces } = useServices();
  const run = useSettingsTask(`project-previews:${projectId}`);
  const addService = useRef<HTMLButtonElement>(null);
  const addScenario = useRef<HTMLButtonElement>(null);
  const removing = useRef<Base>(null);
  const pending = useRef(false);
  const [editor, setEditor] = useState<Editor>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const services = config?.previewServices ?? [];
  const scenarios = config?.visualScenarios ?? [];
  const locked = busy || refreshing || stale;
  const changed = (base: Base) =>
    base?.revision !== config?.revision || base?.projectId !== config?.projectId;
  const linked = (id: string) => scenarios.filter((s) => s.serviceCommandId === id);
  function open(next: Editor) {
    setError('');
    setSaved(false);
    setEditor(next);
  }
  function serviceEditor(service?: Service) {
    const initial = service ?? { id: '', command: '' };
    open({ base: config, kind: 'service', editing: Boolean(service), initial, draft: initial });
  }
  function scenarioEditor(scenario?: VisualScenarioConfig) {
    if (!services[0]) return;
    const initial: VisualScenarioConfig = scenario ?? {
      scenarioId: `scenario_${crypto.randomUUID()}`,
      revision: 1,
      name: '',
      serviceCommandId: services[0].id,
      route: '/',
      readiness: { kind: 'selector', value: 'body', timeoutMs: 15000 },
      viewports: [desktop],
      themes: ['light'],
    };
    open({ base: config, kind: 'scenario', editing: Boolean(scenario), initial, draft: initial });
  }
  function reject(message: string) {
    setError(message);
    return false;
  }
  async function save(base: Base, next: ProjectToolConfig) {
    if (locked || pending.current) return false;
    if (changed(base)) return reject(t('settingsChanged'));
    pending.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const updated = await run(() => api.saveProjectTools(projectId, base?.revision ?? 0, next));
      onChange(updated);
      setEditor(undefined);
      setSaved(true);
      readWorkspaceAgain();
      return true;
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        readWorkspaceAgain();
        return reject(t('settingsChanged'));
      }
      if (
        !(cause instanceof ApiError) ||
        cause.code === 'UNKNOWN' ||
        cause.code === 'REQUEST_OUTCOME_UNKNOWN'
      ) {
        readWorkspaceAgain();
        return reject(t('settingsUnconfirmed'));
      }
      return reject(t('settingsFailed'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const dirty = Boolean(editor && JSON.stringify(editor.initial) !== JSON.stringify(editor.draft));
  async function submit() {
    if (!editor || !dirty || locked) return false;
    const { base, editing } = editor;
    if (changed(base)) return reject(t('settingsChanged'));
    const values = projectToolValues(base);
    const originals = base?.visualScenarios ?? [];
    if (editor.kind === 'service') {
      const draft = editor.draft;
      const id = draft.id.trim();
      if (!Identifier.safeParse(id).success) return reject(t('invalidId'));
      const existing = base?.previewServices ?? [];
      if (!editing && existing.some((item) => item.id === id)) return reject(t('duplicateService'));
      const parsed = RegisteredPreviewService.safeParse({ ...draft, id });
      if (!parsed.success || !draft.command.trim() || draft.command.includes('\0'))
        return reject(t('invalidService'));
      const previewServices = editing
        ? existing.map((service) => (service.id === id ? parsed.data : service))
        : [...existing, parsed.data];
      const visualScenarios =
        editing && originals.some((s) => s.serviceCommandId === id)
          ? originals.map((scenario) =>
              scenario.serviceCommandId === id
                ? { ...scenario, revision: scenario.revision + 1 }
                : scenario,
            )
          : undefined;
      return save(base, {
        ...values,
        previewServices,
        ...(visualScenarios ? { visualScenarios } : {}),
      });
    }
    const parsed = VisualScenarioConfig.safeParse({
      ...editor.draft,
      revision: editing ? editor.initial.revision + 1 : 1,
    });
    if (!parsed.success) {
      const issue = captureIssue(parsed.error.issues[0]?.path[0]);
      return reject(t(issue === 'invalidCapture' ? 'invalidScenario' : issue));
    }
    const next = parsed.data;
    const visualScenarios = editing
      ? originals.map((scenario) => (scenario.scenarioId === next.scenarioId ? next : scenario))
      : [...originals, next];
    return save(base, { ...values, visualScenarios });
  }
  async function remove(kind: Editor['kind'], id: string) {
    const base = removing.current;
    removing.current = null;
    if (!base || changed(base)) return reject(t('settingsChanged'));
    const values = projectToolValues(base);
    if (
      kind === 'service' &&
      base.visualScenarios?.some((scenario) => scenario.serviceCommandId === id)
    )
      return false;
    const next =
      kind === 'service'
        ? {
            ...values,
            previewServices: (base.previewServices ?? []).filter((item) => item.id !== id),
          }
        : {
            ...values,
            visualScenarios: (base.visualScenarios ?? []).filter((item) => item.scenarioId !== id),
          };
    if (await save(base, next)) (kind === 'service' ? addService : addScenario).current?.focus();
  }
  const removal = (kind: Editor['kind'], id: string, name: string, inUse = false) => (
    <SettingsRowRemove
      label={t(kind === 'service' ? 'removeService' : 'removeScenario')}
      title={t(kind === 'service' ? 'removeServiceTitle' : 'removeScenarioTitle', { name })}
      cancelLabel={t('cancel')}
      disabled={locked || inUse}
      onOpen={() => {
        setError('');
        setSaved(false);
        removing.current = config;
      }}
      onCancel={() => {
        removing.current = null;
      }}
      onConfirm={() => void remove(kind, id)}
    />
  );
  const groups = [
    {
      id: 'preview-services',
      title: t('services'),
      add: t('addService'),
      ref: addService,
      create: () => serviceEditor(),
      disabled: false,
      empty: t('noServices'),
      rows: services.map((service) => {
        const used = linked(service.id);
        return (
          <PreviewRow key={service.id} name={service.id} meta={service.shellId ?? ''}>
            <code className="whitespace-pre-wrap text-caption wrap-anywhere">
              {service.command}
            </code>
            {service.cwd ? (
              <p className="text-caption wrap-anywhere">{t('location', { path: service.cwd })}</p>
            ) : null}
            {used.length ? (
              <p className="text-caption text-muted-foreground wrap-anywhere">
                {t('inUse', { names: used.map((s) => s.name).join(', ') })}
              </p>
            ) : null}
            <SettingsRowActions>
              <Button
                variant="tertiary"
                size="compact"
                disabled={locked}
                onClick={() => serviceEditor(service)}
              >
                {t('editService')}
              </Button>
              {removal('service', service.id, service.id, Boolean(used.length))}
            </SettingsRowActions>
          </PreviewRow>
        );
      }),
    },
    {
      id: 'visual-scenarios',
      title: t('scenarios'),
      add: t('addScenario'),
      ref: addScenario,
      create: () => scenarioEditor(),
      disabled: services.length === 0,
      empty: t(services.length ? 'noScenarios' : 'firstService'),
      rows: scenarios.map((scenario) => (
        <PreviewRow
          key={scenario.scenarioId}
          name={scenario.name}
          meta={
            scenario.component
              ? `${t('componentTitle', { state: t(scenario.component.state) })} · v${scenario.revision}`
              : `v${scenario.revision}`
          }
        >
          <code className="text-caption wrap-anywhere">
            {scenario.serviceCommandId} · {scenario.route.split(/[?#]/)[0]}
          </code>
          <p className="text-caption text-muted-foreground wrap-anywhere">
            {scenario.viewports.map((v) => `${v.label} ${v.width}×${v.height}`).join(' · ')}
            {' · '}
            {scenario.themes.map((theme) => t(theme)).join(' · ')}
          </p>
          {scenario.preparation ? (
            <code className="text-caption wrap-anywhere">
              {captureInstallCommands[scenario.preparation]}
            </code>
          ) : null}
          <SettingsRowActions>
            <Button
              variant="tertiary"
              size="compact"
              disabled={locked}
              onClick={() => scenarioEditor(scenario)}
            >
              {t('editScenario')}
            </Button>
            {removal('scenario', scenario.scenarioId, scenario.name)}
          </SettingsRowActions>
        </PreviewRow>
      )),
    },
  ];
  return (
    <>
      {workspaces?.projectAutoCapture ? (
        <AutoCaptureSettings key={projectId} projectId={projectId} locked={locked} />
      ) : null}
      {groups.map((group) => (
        <SettingsGroup
          key={group.id}
          {...target(group.id)}
          title={group.title}
          count={group.rows.length || undefined}
          bare
          aside={
            <Button
              ref={group.ref}
              variant="tertiary"
              size="compact"
              disabled={locked || group.disabled || group.rows.length >= 16}
              onClick={group.create}
            >
              <Plus aria-hidden size={16} />
              {group.add}
            </Button>
          }
        >
          {group.rows.length ? (
            <ul
              aria-label={group.title}
              className="settings-list divide-y divide-border overflow-hidden"
            >
              {group.rows}
            </ul>
          ) : (
            <SettingsEmpty>{group.empty}</SettingsEmpty>
          )}
          {group.rows.length >= 16 ? (
            <p className="text-caption text-muted-foreground">{t('limit')}</p>
          ) : null}
        </SettingsGroup>
      ))}
      {error && !editor ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-body">
          {t('settingsSaved')}
        </p>
      ) : null}
      {editor ? (
        <SettingsFormDialog
          title={t(
            editor.kind === 'service'
              ? editor.editing
                ? 'editService'
                : 'addService'
              : editor.editing
                ? 'editScenario'
                : 'addScenario',
          )}
          busy={busy}
          error={changed(editor.base) || stale ? t('settingsChanged') : error}
          cancelLabel={t('cancel')}
          submitLabel={t(editor.kind === 'service' ? 'saveService' : 'saveScenario')}
          submitDisabled={locked || !dirty || changed(editor.base)}
          dirty={dirty}
          saveBeforeLeave={submit}
          {...(editor.editing
            ? {}
            : { returnFocus: editor.kind === 'service' ? addService : addScenario })}
          onClose={() => {
            setEditor(undefined);
            setError('');
          }}
          onSubmit={() => void submit()}
        >
          {editor.kind === 'service' ? (
            <ServiceFields
              service={editor.draft}
              editing={editor.editing}
              linked={Boolean(linked(editor.initial.id).length)}
              busy={busy}
              update={(fields) => setEditor({ ...editor, draft: { ...editor.draft, ...fields } })}
            />
          ) : (
            <ScenarioFields
              services={editor.base?.previewServices ?? []}
              scenario={editor.draft}
              initial={editor.initial}
              busy={busy}
              update={(fields) => setEditor({ ...editor, draft: { ...editor.draft, ...fields } })}
            />
          )}
        </SettingsFormDialog>
      ) : null}
    </>
  );
}

function PreviewRow({ name, meta, children }: { name: string; meta: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow name={name} meta={meta} open={open} onToggle={() => setOpen(!open)}>
      {children}
    </SettingsRow>
  );
}

function ServiceFields({
  service,
  editing,
  linked,
  busy,
  update,
}: {
  service: Service;
  editing: boolean;
  linked: boolean;
  busy: boolean;
  update: (values: Partial<Service>) => void;
}) {
  const t = useTranslations('BriefCapture');
  return (
    <>
      <label className="flex min-w-0 flex-col gap-1">
        {t('serviceId')}
        <Input
          name="serviceId"
          disabled={editing}
          maxLength={120}
          placeholder="web"
          autoComplete="off"
          spellCheck={false}
          value={service.id}
          onChange={(e) => update({ id: e.target.value })}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        {t('command')}
        <Textarea
          name="command"
          rows={2}
          maxLength={32000}
          autoComplete="off"
          spellCheck={false}
          placeholder="pnpm dev"
          value={service.command}
          onChange={(e) => update({ command: e.target.value })}
        />
      </label>
      <p className="text-caption text-muted-foreground">{t('serviceHelp')}</p>
      <label className="flex min-w-0 flex-col gap-1">
        {t('cwd')}
        <Input
          name="cwd"
          maxLength={500}
          placeholder="."
          value={service.cwd ?? ''}
          onChange={(e) => update({ cwd: e.target.value || undefined })}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        {t('shell')}
        <Select
          label={t('shell')}
          disabled={busy}
          value={service.shellId ?? 'auto'}
          options={[
            { value: 'auto' as const, label: t('autoShell') },
            ...ShellId.options.map((shell) => ({ value: shell, label: shell })),
          ]}
          onValueChange={(shell: ShellId | 'auto') =>
            update({ shellId: shell === 'auto' ? undefined : shell })
          }
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        {t('serviceTimeout')}
        <Input
          name="startupSeconds"
          type="number"
          min={1}
          max={1800}
          step={0.001}
          value={service.timeoutMs === undefined ? '' : service.timeoutMs / 1000}
          onChange={(e) =>
            update({
              timeoutMs: e.target.value ? Math.round(Number(e.target.value) * 1000) : undefined,
            })
          }
        />
      </label>
      {linked ? <p className="text-caption text-muted-foreground">{t('revisions')}</p> : null}
    </>
  );
}

function ScenarioFields({
  services,
  scenario,
  initial,
  busy,
  update,
}: {
  services: Service[];
  scenario: VisualScenarioConfig;
  initial: VisualScenarioConfig;
  busy: boolean;
  update: (values: Partial<VisualScenarioConfig>) => void;
}) {
  const t = useTranslations('BriefCapture');
  const capture = useCaptureText();
  const installCommandId = useId();
  return (
    <div className="@container/capture flex min-w-0 flex-col gap-2 pe-3">
      <label className="flex min-w-0 flex-col gap-1">
        {t('name')}
        <Input
          name="name"
          maxLength={120}
          value={scenario.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        {t('service')}
        <Select
          label={t('service')}
          disabled={busy}
          value={scenario.serviceCommandId}
          options={services.map((item) => ({
            value: item.id,
            label: item.id,
            hint: <code className="wrap-anywhere">{item.command}</code>,
          }))}
          onValueChange={(id) => update({ serviceCommandId: id })}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        {capture('install')}
        <Select<VisualCapturePreparation | 'none'>
          label={capture('install')}
          describedBy={scenario.preparation ? installCommandId : undefined}
          disabled={busy}
          value={scenario.preparation ?? 'none'}
          options={[
            { value: 'none', label: capture('none') },
            { value: 'pnpm_frozen', label: 'pnpm', hint: t('prepare', { manager: 'pnpm' }) },
            { value: 'npm_ci', label: 'npm', hint: t('prepare', { manager: 'npm' }) },
          ]}
          onValueChange={(method) =>
            update({ preparation: method === 'none' ? undefined : method })
          }
        />
      </label>
      {scenario.preparation ? (
        <code id={installCommandId} className="text-caption wrap-anywhere">
          {captureInstallCommands[scenario.preparation]}
        </code>
      ) : null}
      <VisualScenarioFields
        value={scenario}
        initialViewports={initial.viewports}
        disabled={busy}
        onChange={update}
      />
      <label className="flex min-w-0 flex-col gap-1">
        {t('fixture')}
        <Textarea
          rows={2}
          maxLength={1000}
          value={scenario.fixtureNote ?? ''}
          onChange={(e) => update({ fixtureNote: e.target.value || undefined })}
        />
      </label>
    </div>
  );
}
