import type {
  AcpRegistryCatalog,
  ExternalAgent,
  ExternalAgentList,
  ExternalAgentView,
  InstallAcpRegistryAgent,
  RegisterExternalAgent,
} from '@corral/contracts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  Collapse,
  type Connection,
  Input,
  ModelFavoriteButton,
  Provenance,
  Switch,
  Textarea,
} from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { failureText, useExternalAgents } from '../../workbench/automation.ts';
import {
  agentMark,
  allObserved,
  externalCatalogModels,
  externalModelOptionId,
  registryForMissingPreset,
  registryId,
  useObservedWords,
} from '../../workbench/externalModelOptions.ts';
import { useModelFavorites } from '../../workbench/modelFavorites.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { readExternalAgentsAgain } from '../../workbench/workspaceEvents.ts';
import { SettingsFormDialog } from '../settings/SettingsPage.tsx';
import { AgentConfigurationDialog } from './AgentConfigurationDialog.tsx';
import { MODEL_FILTER_THRESHOLD } from './modelConnections.ts';

export { agentMark, allObserved };

const OBSERVED = ['binary', 'auth', 'catalog', 'runnable'] as const;

export type AgentPreset = ExternalAgent['preset'];
type InstallFromRegistry = (query?: string) => void;

export const argvOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const asksForModels = ({ observed }: ExternalAgentView) =>
  observed.catalog.state === 'not_queried' || observed.catalog.state === 'failed';

const signsIn = (agent: ExternalAgentView) => agent.authMethods === 'advertised';

const failedObservation = ({ observed }: ExternalAgentView) => ({
  binary: observed.binary === 'missing',
  auth: observed.auth === 'required',
  catalog: observed.catalog.state === 'failed',
  runnable: false,
});

export type AgentWork = 'check' | 'discover' | 'signIn' | 'remove';
export interface AgentConnections {
  rows: Connection[];
  presets: ExternalAgentList['presets'];
  agents: ExternalAgentView[];
  busy: ReadonlyMap<string, AgentWork>;
  errors: Record<string, string>;
  register: (input: RegisterExternalAgent) => Promise<ExternalAgentView>;
  registry?: {
    list: () => Promise<AcpRegistryCatalog>;
    install: (input: InstallAcpRegistryAgent) => Promise<ExternalAgentView>;
  };
  check: (agentId: string) => void;
  discover: (agentId: string) => void;
  editor: ReactNode;
}

export function useExternalAgentConnections(
  onInstallFromRegistry: InstallFromRegistry,
): AgentConnections | null {
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const ts = useTranslations('SettingsDialog');
  const { automation, mode } = useServices();
  const runTask = useSettingsTask('external-agents');
  const words = useObservedWords();
  const read = useExternalAgents();
  const [editing, setEditing] = useState<{
    agent: ExternalAgentView;
    kind: 'command' | 'configure';
  } | null>(null);
  const [busy, setBusy] = useState<ReadonlyMap<string, AgentWork>>(() => new Map());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [signInPages, setSignInPages] = useState<Record<string, string>>({});
  const list = 'value' in read ? read.value : undefined;
  if (!automation || !list) return null;
  const act = async (agentId: string, work: AgentWork, action: () => Promise<unknown>) => {
    setBusy((all) => new Map(all).set(agentId, work));
    setErrors(({ [agentId]: _, ...rest }) => rest);
    try {
      await runTask(action, agentId);
    } catch (failure) {
      setErrors((all) => ({
        ...all,
        [agentId]:
          failure instanceof SettingsTaskPending
            ? ts('pending')
            : tc('failed', { message: failureText(failure) }),
      }));
    } finally {
      setBusy((all) => {
        const next = new Map(all);
        next.delete(agentId);
        return next;
      });
      readExternalAgentsAgain();
    }
  };
  const check = (agentId: string) =>
    act(agentId, 'check', async () => {
      const checked = await automation.checkExternalAgent(agentId);
      if (checked.probeState !== 'ready') return;
      setBusy((all) => new Map(all).set(agentId, 'discover'));
      readExternalAgentsAgain();
      await automation.discoverExternalAgentCatalog(agentId);
    });
  const discover = (agentId: string) =>
    void act(agentId, 'discover', () => automation.discoverExternalAgentCatalog(agentId));
  const signIn = (agentId: string) =>
    void act(agentId, 'signIn', async () => {
      const { url } = await automation.loginExternalAgent(agentId);
      setSignInPages(({ [agentId]: _, ...rest }) => (url ? { ...rest, [agentId]: url } : rest));
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    });
  const registryAvailable = mode === 'server';
  const details = (agent: ExternalAgentView, nested = false) => (
    <AgentDetails
      nested={nested}
      agent={agent}
      work={busy.get(agent.agentId)}
      error={errors[agent.agentId] ?? null}
      onInstallFromRegistry={registryAvailable && !nested ? onInstallFromRegistry : undefined}
      onCheck={() => void check(agent.agentId)}
      onDiscover={() => discover(agent.agentId)}
      signInPage={signInPages[agent.agentId] ?? null}
      onSignIn={() => signIn(agent.agentId)}
      onEdit={() => setEditing({ agent, kind: 'command' })}
      onConfigure={() => setEditing({ agent, kind: 'configure' })}
      onRemove={() =>
        void act(agent.agentId, 'remove', () => automation.removeExternalAgent(agent.agentId))
      }
    />
  );
  const presets = new Map<string, ExternalAgentView[]>();
  const standalone = list.agents.filter((agent) => {
    const parent = registryForMissingPreset(agent, list.agents);
    if (!parent) return true;
    const entries = presets.get(parent.agentId) ?? [];
    entries.push(agent);
    presets.set(parent.agentId, entries);
    return false;
  });
  const rows: Connection[] = standalone.map((agent) => {
    const said = words(agent);
    const grouped = presets.get(agent.agentId);
    const work = busy.get(agent.agentId);
    const working = work !== undefined;
    const next =
      agent.probeState === 'not_checked'
        ? 'check'
        : agent.probeState !== 'ready'
          ? 'checkAgain'
          : signsIn(agent) && agent.observed.auth === 'required'
            ? 'signIn'
            : asksForModels(agent)
              ? 'discover'
              : null;
    const label = next && t(next);
    const logo = agentMark(agent);
    const failed = failedObservation(agent);
    return {
      id: `acp:${agent.agentId}`,
      name: agent.name,
      ...(logo ? { logo } : {}),
      section: {
        id: 'external-agents',
        label: t('group'),
        mark: <Provenance provenance={{ kind: 'unobserved', area: true }} />,
      },
      status: working
        ? 'connecting'
        : agent.observed.runnable === 'blocked'
          ? 'error'
          : allObserved(agent)
            ? 'connected'
            : 'needs-auth',
      line: OBSERVED.map((key) => said[key]).join(' · '),
      parts: OBSERVED.map((key) => ({ text: said[key], failed: failed[key] })),
      action: label
        ? {
            label,
            name: tc('actionNamed', { action: label, name: agent.name }),
            loading: working,
            run: () =>
              next === 'discover'
                ? discover(agent.agentId)
                : next === 'signIn'
                  ? signIn(agent.agentId)
                  : void check(agent.agentId),
          }
        : null,
      details: (
        <>
          {details(agent)}
          {grouped && (
            <Accordion className="w-full min-w-0">
              {grouped.map((preset) => (
                <AccordionItem key={preset.agentId} value={preset.agentId}>
                  <AccordionTrigger>{t('pathSettings', { name: preset.name })}</AccordionTrigger>
                  <AccordionContent>{details(preset, true)}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          )}
        </>
      ),
    };
  });
  return {
    rows,
    presets: list.presets,
    agents: list.agents,
    busy,
    errors,
    check: (agentId) => void check(agentId),
    discover,
    register: async (input) => {
      const agent = await runTask(() => automation.registerExternalAgent(input));
      readExternalAgentsAgain();
      void check(agent.agentId);
      return agent;
    },
    ...(registryAvailable
      ? {
          registry: {
            list: () => automation.externalAgentRegistry(),
            install: async (input) => {
              const agent = await runTask(
                () => automation.installExternalAgent(input),
                `install:${input.id}:${input.version}`,
              );
              readExternalAgentsAgain();
              void check(agent.agentId);
              return agent;
            },
          },
        }
      : {}),
    editor:
      editing?.kind === 'configure' ? (
        <AgentConfigurationDialog
          key={editing.agent.agentId}
          agent={editing.agent}
          onClose={() => setEditing(null)}
          onSubmit={async (patch) => {
            const { agentId } = editing.agent;
            await runTask(() => automation.configureExternalAgent(agentId, patch), agentId);
            if (patch.protocolPreference !== undefined)
              setSignInPages(({ [agentId]: _, ...rest }) => rest);
            readExternalAgentsAgain();
            setEditing(null);
          }}
        />
      ) : editing ? (
        <AgentCommandDialog
          agent={editing.agent}
          onClose={() => setEditing(null)}
          onSubmit={async (command) => {
            const { agentId } = editing.agent;
            await runTask(() => automation.updateExternalAgent(agentId, command));
            setEditing(null);
            await check(agentId);
          }}
        />
      ) : null,
  };
}

export function AgentObservations({ agent }: { agent: ExternalAgentView }) {
  const t = useTranslations('ExternalAgents');
  const said = useObservedWords()(agent);
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption">
      {OBSERVED.map((key) => (
        <div key={key} className="contents" data-observed={key}>
          <dt className="text-muted-foreground">{t(`observedLabel.${key}`)}</dt>
          <dd className="m-0 min-w-0 text-foreground">
            {key === 'runnable' && said.protocol
              ? [said[key], said.protocol].join(' · ')
              : said[key]}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function AgentCatalog({ agent, work }: { agent: ExternalAgentView; work?: AgentWork }) {
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const { favorites, toggleFavorite, favorite } = useModelFavorites();
  const { automation } = useServices();
  const runTask = useSettingsTask('external-agents');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const changeModel = async (modelId: string, enabled: boolean) => {
    if (!automation || saving || work) return;
    setSaving(true);
    setFailed(false);
    try {
      await runTask(
        () =>
          automation.configureExternalAgent(agent.agentId, {
            modelAvailability: { modelId, enabled },
          }),
        agent.agentId,
      );
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
      readExternalAgentsAgain();
    }
  };
  const modelActions = ({ modelId, name }: { modelId: string; name: string }) => {
    const off = agent.disabledModels?.includes(modelId) ?? false;
    const choiceId = externalModelOptionId(agent.agentId, modelId);
    const starred = favorites.includes(choiceId);
    return (
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <ModelFavoriteButton
          label={favorite(name, starred)}
          starred={starred}
          disabled={off && !starred}
          onClick={() => toggleFavorite(choiceId)}
        />
        <Switch
          className="shrink-0 px-1"
          size="compact"
          label={tc('useModel', { model: name })}
          labelHidden
          disabled={!automation || saving || work !== undefined}
          checked={!off}
          onToggle={() => void changeModel(modelId, off)}
        />
      </div>
    );
  };
  const catalog = agent.observed.catalog;
  const prefix = useId();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const search = catalog.models.length > MODEL_FILTER_THRESHOLD ? query.trim().toLowerCase() : '';
  const models = externalCatalogModels(agent);
  const shown = models.filter(
    (model) =>
      !model.userConfigured && `${model.name} ${model.modelId}`.toLowerCase().includes(search),
  );
  const customModels = models.filter((model) => model.userConfigured);
  const confirmed = (modelId: string, configId: string | null, value: string) =>
    catalog.confirmed.find(
      (seen) => seen.modelId === modelId && seen.configId === configId && seen.value === value,
    );
  const incomplete = (modelId: string | null) =>
    catalog.probeWarnings.some(
      (warning) => warning.code === 'options_incomplete' && warning.modelId === modelId,
    );
  const notes = new Map(
    [...catalog.probeWarnings, ...(catalog.failure?.warnings ?? [])]
      .filter(
        (warning) => warning.code === 'restore_failed' || warning.code === 'teardown_unconfirmed',
      )
      .map((warning) => [warning.code, warning]),
  );
  return (
    <div className="grid gap-2" data-catalog={catalog.state}>
      {failed ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {tc('switchFailed')}
        </p>
      ) : null}
      {work === 'discover' ? (
        <p role="status" className="shimmer-text m-0 text-caption text-muted-foreground">
          {t('discovering')}
        </p>
      ) : work === 'check' ? (
        <p role="status" className="shimmer-text m-0 text-caption text-muted-foreground">
          {t('checking')}
        </p>
      ) : catalog.failure ? (
        <p
          role="alert"
          className={`m-0 text-caption ${agent.observed.runnable === 'blocked' ? 'text-destructive' : 'text-warning'}`}
        >
          {t(`failure.${catalog.failure.reason}`)}
        </p>
      ) : null}
      {catalog.state === 'unsupported' ? (
        <p className="m-0 text-caption text-muted-foreground">{t('noModelList')}</p>
      ) : null}
      {incomplete(null) ? (
        <p className="m-0 text-caption text-warning">{t('optionsIncomplete')}</p>
      ) : null}
      {catalog.models.length && catalog.observedAt ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption text-muted-foreground">{t('models')}</span>
            <Provenance
              provenance={{
                kind: 'agent_reported',
                version: catalog.agentVersion,
                at: catalog.observedAt,
              }}
            />
          </div>
          {catalog.models.length > MODEL_FILTER_THRESHOLD && (
            <Input
              type="search"
              aria-label={t('filterModels')}
              placeholder={t('filterModels')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {!shown.length && (
            <p role="status" className="m-0 text-caption text-muted-foreground">
              {t('noMatch')}
            </p>
          )}
          <ul
            aria-label={t('models')}
            className="m-0 grid max-h-[min(21rem,42dvh)] min-w-0 list-none overflow-y-auto overscroll-contain p-0"
          >
            {shown.map((model, index) => {
              const ran = confirmed(model.modelId, catalog.modelConfigId, model.modelId);
              const open = expanded === model.modelId;
              const id = `${prefix}-options-${index}`;
              return (
                <li key={model.modelId} className="min-w-0" data-model={model.modelId}>
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="compact"
                      className="min-w-0 flex-1 justify-start gap-2"
                      aria-expanded={open}
                      aria-controls={id}
                      onClick={() => setExpanded(open ? null : model.modelId)}
                    >
                      <ChevronRight
                        aria-hidden
                        className={`size-3.5 shrink-0 transition-transform duration-(--duration-fast) motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
                      />
                      <span className="truncate text-body text-foreground" title={model.name}>
                        {model.name}
                      </span>
                      {model.modelId === catalog.defaultModelId && (
                        <Badge color="gray">{t('defaultModel')}</Badge>
                      )}
                      {ran && (
                        <span className="ml-auto truncate text-caption text-muted-foreground">
                          {t('confirmedShort')}
                        </span>
                      )}
                    </Button>
                    {modelActions(model)}
                  </div>
                  {incomplete(model.modelId) ? (
                    <span className="text-caption text-warning">{t('optionsIncomplete')}</span>
                  ) : null}
                  {model.options === null && (
                    <span className="pl-7 text-caption text-warning">{t('optionsUnread')}</span>
                  )}
                  <Collapse open={open} id={id}>
                    <div className="grid min-w-0 gap-1.5 pb-2 pl-7 pr-2 text-caption">
                      <code className="break-all text-muted-foreground">{model.modelId}</code>
                      {ran ? (
                        <Provenance provenance={{ kind: 'run_confirmed', at: ran.at }} />
                      ) : null}
                      {model.options?.map((option) => {
                        const chosen = catalog.confirmed.filter(
                          (seen) => seen.modelId === model.modelId && seen.configId === option.id,
                        );
                        return (
                          <span
                            key={option.id}
                            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground"
                          >
                            <span>
                              {option.name} ·{' '}
                              {option.choices.map((choice) => choice.name).join(', ')}
                            </span>
                            {chosen.map((seen) => (
                              <span key={seen.value} className="inline-flex items-center gap-1.5">
                                <span className="text-foreground">{seen.value}</span>
                                <Provenance provenance={{ kind: 'run_confirmed', at: seen.at }} />
                              </span>
                            ))}
                          </span>
                        );
                      })}
                    </div>
                  </Collapse>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {customModels.length ? (
        <ul aria-label={t('customModels')} className="m-0 grid list-none gap-1.5 p-0">
          {customModels.map((model) => (
            <li
              key={model.modelId}
              data-model={model.modelId}
              className="flex min-w-0 flex-wrap items-center gap-2"
            >
              <span className="break-all text-body">{model.modelId}</span>
              <Badge color="gray">{t('customModelSource')}</Badge>
              {confirmed(model.modelId, catalog.modelConfigId ?? 'model', model.modelId) ? (
                <span className="text-caption text-muted-foreground">{t('confirmedShort')}</span>
              ) : null}
              {modelActions(model)}
            </li>
          ))}
        </ul>
      ) : null}
      {[...notes.values()].map((warning) => (
        <p key={warning.code} className="m-0 text-caption text-warning">
          {warning.code === 'restore_failed'
            ? t('restoreFailed', { model: warning.modelId ?? '' })
            : t('teardownUnconfirmed')}
        </p>
      ))}
    </div>
  );
}

const EVIDENCE = [
  ['observedByHost', 'hostEvidence'],
  ['reportedByAgent', 'agentEvidence'],
  ['unobservedLabel', 'unobserved'],
] as const;

function AgentBoundary() {
  const t = useTranslations('ExternalAgents');
  return (
    <div className="grid min-w-0 gap-2 text-caption [overflow-wrap:anywhere]">
      <p className="m-0">{t('hostPolicy')}</p>
      <dl className="m-0 grid gap-1.5">
        {EVIDENCE.map(([label, detail]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd className="m-0 text-muted-foreground">{t(detail)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type ExistingConnection = { name: string; open: () => void } | undefined;
function MissingAdapter({
  alternative,
  agent,
  onInstallFromRegistry,
  busy,
}: {
  agent: ExternalAgentView;
  alternative?: ExistingConnection;
  onInstallFromRegistry?: InstallFromRegistry;
  busy: boolean;
}) {
  const t = useTranslations('ExternalAgents');
  if (agent.observed.binary !== 'missing') return null;
  if (alternative)
    return (
      <div className="grid justify-items-start gap-2">
        <p className="m-0 text-caption">{t('installedAlternative', { name: alternative.name })}</p>
        <Button variant="secondary" size="compact" disabled={busy} onClick={alternative.open}>
          {t('openAgent', { name: alternative.name })}
        </Button>
      </div>
    );
  if (!onInstallFromRegistry) return null;
  const query = registryId(agent);
  return (
    <div className="grid justify-items-start gap-2">
      <p className="m-0 text-caption">
        {t(query === 'codex-acp' ? 'missingCodexAdapter' : 'missingAdapter')}
      </p>
      <Button
        variant="secondary"
        size="compact"
        disabled={busy}
        onClick={() => onInstallFromRegistry(query)}
      >
        {t('installFromRegistry')}
      </Button>
    </div>
  );
}

function AgentDetails({
  agent,
  nested,
  work,
  error,
  onCheck,
  onInstallFromRegistry,
  onDiscover,
  signInPage,
  onSignIn,
  onEdit,
  onConfigure,
  onRemove,
}: {
  agent: ExternalAgentView;
  work: AgentWork | undefined;
  error: string | null;
  onCheck: () => void;
  nested: boolean;
  onInstallFromRegistry?: InstallFromRegistry;
  onDiscover: () => void;
  signInPage: string | null;
  onSignIn: () => void;
  onEdit: () => void;
  onConfigure: () => void;
  onRemove: () => void;
}) {
  const busy = work !== undefined;
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const tr = useTranslations('Refusal');
  const { protocol } = useObservedWords()(agent);
  return (
    <div
      className="grid gap-3 pt-1"
      aria-busy={busy || undefined}
      data-external-agent={agent.agentId}
    >
      {nested ? <AgentObservations agent={agent} /> : <AgentBoundary />}
      <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-caption">
        {agent.installation ? (
          <span>{t('registryInstalled', { version: agent.installation.version })}</span>
        ) : (
          <code className="break-all">{agent.command.join(' ')}</code>
        )}
        {agent.detectedVersion && agent.detectedVersion !== agent.installation?.version ? (
          <span className="font-mono text-muted-foreground">{agent.detectedVersion}</span>
        ) : null}
        {protocol ? <span className="text-muted-foreground">{protocol}</span> : null}
      </p>
      <MissingAdapter agent={agent} onInstallFromRegistry={onInstallFromRegistry} busy={busy} />
      <AgentCatalog agent={agent} work={work} />
      {agent.diagnostics ? (
        <Accordion className="-mx-3 w-[calc(100%+1.5rem)]">
          <AccordionItem value="diagnostics">
            <AccordionTrigger>{tr('diagnostics')}</AccordionTrigger>
            <AccordionContent>
              <pre className="m-0 whitespace-pre-wrap break-all font-mono text-caption text-muted-foreground">
                {agent.diagnostics}
              </pre>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border pt-2.5">
        <Button
          variant="tertiary"
          size="compact"
          disabled={busy || agent.observed.binary === 'missing'}
          onClick={onDiscover}
        >
          {agent.observed.catalog.state === 'not_queried' ? t('discover') : t('discoverAgain')}
        </Button>
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onCheck}>
          {t('checkInstall')}
        </Button>
        {!signsIn(agent) ? null : signInPage ? (
          <Button
            variant="tertiary"
            size="compact"
            render={<a href={signInPage} target="_blank" rel="noopener noreferrer" />}
          >
            {t('signIn')}
          </Button>
        ) : (
          <Button
            variant="tertiary"
            size="compact"
            loading={work === 'signIn'}
            disabled={busy}
            onClick={onSignIn}
          >
            {t('signIn')}
          </Button>
        )}
        {agent.preset === 'custom' && !agent.installation ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={onEdit}>
            {t('editCommand')}
          </Button>
        ) : null}
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onConfigure}>
          {t('configure')}
        </Button>
        <Button
          variant="ghost"
          tone="destructive"
          size="compact"
          className="ml-auto"
          disabled={busy}
          aria-label={tc('removeNamed', { name: agent.name })}
          onClick={onRemove}
        >
          {tc('remove')}
        </Button>
      </div>
    </div>
  );
}

export function AgentRegisterFace({
  alternative,
  preset,
  presets,
  onRegister,
  onTyped,
  back,
  submitLabel,
}: {
  preset: AgentPreset;
  alternative?: ExistingConnection;
  presets: ExternalAgentList['presets'];
  onRegister: (input: RegisterExternalAgent) => Promise<void>;
  onTyped: (typed: boolean) => void;
  back: ReactNode;
  submitLabel?: string;
}) {
  const t = useTranslations('ExternalAgents');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = presets.find((item) => item.preset === preset);
  const argv = chosen ? chosen.command : argvOf(text);
  const submitting = useRef(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!argv.length || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await onRegister(
        chosen
          ? { preset: chosen.preset }
          : { preset: 'custom', command: argv, name: argv[0]?.split('/').at(-1) ?? t('custom') },
      );
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <span>
        <Provenance provenance={{ kind: 'unobserved', area: true }} />
      </span>
      <p className="m-0 text-caption text-muted-foreground">
        {t('hostPolicy')} {t('scope')}
      </p>
      {alternative && (
        <Button
          type="button"
          variant="secondary"
          className="justify-self-start"
          onClick={alternative.open}
        >
          {t('openAgent', { name: alternative.name })}
        </Button>
      )}
      {chosen ? null : (
        <label className="flex flex-col gap-1">
          {t('command')}
          <Textarea
            rows={4}
            value={text}
            spellCheck={false}
            className="font-mono"
            onChange={(event) => {
              setText(event.target.value);
              onTyped(Boolean(event.target.value.trim()));
            }}
          />
        </label>
      )}
      {argv.length ? (
        <code data-testid="external-agent-argv" className="break-all text-caption">
          {argv.join(' ')}
        </code>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {back}
        <Button type="submit" variant="primary" loading={busy} disabled={!argv.length}>
          {submitLabel ?? t('register')}
        </Button>
      </div>
    </form>
  );
}

export function AgentFoundFace({
  agent,
  alternative,
  work,
  error,
  onCheck,
  onInstallFromRegistry,
  onDiscover,
  onDone,
  doneLabel,
}: {
  agent: ExternalAgentView | undefined;
  work: AgentWork | undefined;
  error: string | null;
  onCheck: () => void;
  alternative?: ExistingConnection;
  onInstallFromRegistry?: InstallFromRegistry;
  onDiscover: () => void;
  onDone: () => void;
  doneLabel: string;
}) {
  const t = useTranslations('ExternalAgents');
  return (
    <div className="grid gap-4" data-external-agent={agent?.agentId}>
      {agent ? (
        <>
          <AgentObservations agent={agent} />
          <MissingAdapter
            alternative={alternative}
            agent={agent}
            onInstallFromRegistry={onInstallFromRegistry}
            busy={work !== undefined}
          />
          <AgentBoundary />
          <AgentCatalog agent={agent} work={work} />
        </>
      ) : (
        <p role="status" className="shimmer-text m-0 text-caption text-muted-foreground">
          {t('checking')}
        </p>
      )}
      {error ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        {(agent?.installation && agent.probeState === 'not_checked') ||
        agent?.observed.binary === 'missing' ? (
          <Button
            variant="tertiary"
            loading={work === 'check'}
            disabled={work !== undefined}
            onClick={onCheck}
          >
            {t('checkInstall')}
          </Button>
        ) : null}
        {agent ? (
          <Button
            variant="tertiary"
            loading={work === 'discover'}
            disabled={work !== undefined || agent.observed.binary === 'missing'}
            onClick={onDiscover}
          >
            {agent.observed.catalog.state === 'not_queried' ? t('discover') : t('discoverAgain')}
          </Button>
        ) : null}
        <Button variant="primary" onClick={onDone}>
          {doneLabel}
        </Button>
      </div>
    </div>
  );
}

function AgentCommandDialog({
  agent,
  onClose,
  onSubmit,
}: {
  agent: Pick<ExternalAgentView, 'command'>;
  onClose: () => void;
  onSubmit: (command: string[]) => Promise<void>;
}) {
  const t = useTranslations('ExternalAgents');
  const tw = useTranslations('Workspace');
  const [text, setText] = useState(agent.command.join('\n'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const argv = argvOf(text);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await onSubmit(argv);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsFormDialog
      title={t('editCommand')}
      dirty={text !== agent.command.join('\n')}
      busy={busy}
      error={error}
      cancelLabel={tw('cancel')}
      submitLabel={t('check')}
      submitDisabled={argv.length === 0}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <p className="m-0 text-caption text-muted-foreground">{t('hostPolicy')}</p>
      <label className="flex flex-col gap-1">
        {t('command')}
        <Textarea
          rows={4}
          value={text}
          spellCheck={false}
          className="font-mono"
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {argv.length ? (
        <code data-testid="external-agent-argv" className="break-all text-caption">
          {argv.join(' ')}
        </code>
      ) : null}
    </SettingsFormDialog>
  );
}
