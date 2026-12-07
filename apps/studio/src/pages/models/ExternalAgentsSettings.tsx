import type {
  ExternalAgent,
  ExternalAgentList,
  ExternalAgentView,
  RegisterExternalAgent,
} from '@corral/contracts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
  type Connection,
  ExternalAccess,
  Provenance,
  providerMark,
  Textarea,
} from '@corral/react/components';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { failureText, runnerCause, useExternalAgents } from '../../workbench/automation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { SettingsFormDialog } from '../settings/SettingsPage.tsx';

const MARK = {
  'agy-acp': 'google',
  'codex-acp': 'openai',
  'claude-code-acp': 'anthropic',
} as const;
const OBSERVED = ['binary', 'auth', 'catalog', 'runnable'] as const;

export type AgentPreset = ExternalAgent['preset'];
export const agentMark = (preset: AgentPreset) =>
  preset === 'custom' ? undefined : providerMark(MARK[preset]);

export const argvOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const provenWrite = (agent: ExternalAgent) =>
  agent.accessLevel === 'brokered_write' &&
  agent.writeCheckPassed &&
  agent.writeCheckPassed.version === agent.detectedVersion
    ? agent.writeCheckPassed
    : null;

const shownAccess = (agent: ExternalAgent): ExternalAgent['accessLevel'] =>
  agent.accessLevel === 'brokered_write' && !provenWrite(agent) ? 'read_only' : agent.accessLevel;

export const allObserved = ({ observed }: ExternalAgentView) =>
  observed.binary === 'found' &&
  (observed.auth === 'accepted' || observed.auth === 'not_required') &&
  observed.catalog.state === 'reported' &&
  observed.runnable === 'ready';

const asksForModels = ({ observed }: ExternalAgentView) =>
  observed.catalog.state === 'not_queried' || observed.catalog.state === 'failed';

const failedObservation = ({ observed }: ExternalAgentView) => ({
  binary: observed.binary === 'missing',
  auth: observed.auth === 'required',
  catalog: observed.catalog.state === 'failed',
  runnable: false,
});

function useObservedWords() {
  const t = useTranslations('ExternalAgents');
  return ({ observed }: ExternalAgentView) => ({
    binary: t(`observed.binary.${observed.binary}`),
    auth: t(`observed.auth.${observed.auth}`),
    catalog:
      observed.catalog.state === 'reported'
        ? t('observed.catalog.reported', { count: observed.catalog.models.length })
        : t(`observed.catalog.${observed.catalog.state}`),
    runnable: t(`observed.runnable.${observed.runnable}`),
  });
}

export type AgentWork = 'check' | 'discover' | 'remove';
export interface AgentConnections {
  rows: Connection[];
  presets: ExternalAgentList['presets'];
  agents: ExternalAgentView[];
  busy: ReadonlyMap<string, AgentWork>;
  errors: Record<string, string>;
  register: (input: RegisterExternalAgent) => Promise<ExternalAgentView>;
  discover: (agentId: string) => void;
  editor: ReactNode;
}

export function useExternalAgentConnections(): AgentConnections | null {
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const ts = useTranslations('SettingsDialog');
  const { automation } = useServices();
  const runTask = useSettingsTask('external-agents');
  const words = useObservedWords();
  const [tick, setTick] = useState(0);
  const read = useExternalAgents(String(tick));
  const [editing, setEditing] = useState<ExternalAgentView | null>(null);
  const [busy, setBusy] = useState<ReadonlyMap<string, AgentWork>>(() => new Map());
  const [errors, setErrors] = useState<Record<string, string>>({});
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
      setTick((value) => value + 1);
    }
  };
  const check = (agentId: string) =>
    act(agentId, 'check', () => automation.checkExternalAgent(agentId));
  const discover = (agentId: string) =>
    void act(agentId, 'discover', () => automation.discoverExternalAgentCatalog(agentId));
  const rows: Connection[] = list.agents.map((agent) => {
    const said = words(agent);
    const work = busy.get(agent.agentId);
    const working = work !== undefined;
    const next =
      agent.probeState === 'not_checked'
        ? 'check'
        : runnerCause(agent)
          ? 'checkAgain'
          : asksForModels(agent)
            ? 'discover'
            : null;
    const label = next && t(next);
    const logo = agentMark(agent.preset);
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
            run: () => (next === 'discover' ? discover(agent.agentId) : void check(agent.agentId)),
          }
        : null,
      details: (
        <AgentDetails
          agent={agent}
          work={work}
          error={errors[agent.agentId] ?? null}
          onCheck={() => void check(agent.agentId)}
          onDiscover={() => discover(agent.agentId)}
          onEdit={() => setEditing(agent)}
          onRemove={() =>
            void act(agent.agentId, 'remove', () => automation.removeExternalAgent(agent.agentId))
          }
        />
      ),
    };
  });
  return {
    rows,
    presets: list.presets,
    agents: list.agents,
    busy,
    errors,
    discover,
    register: async (input) => {
      const agent = await runTask(() => automation.registerExternalAgent(input));
      await check(agent.agentId);
      return agent;
    },
    editor: editing ? (
      <AgentCommandDialog
        agent={editing}
        onClose={() => setEditing(null)}
        onSubmit={async (command) => {
          const agentId = editing.agentId;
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
          <dd className="m-0 min-w-0 text-foreground">{said[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AgentCatalog({ agent, work }: { agent: ExternalAgentView; work?: AgentWork }) {
  const t = useTranslations('ExternalAgents');
  const catalog = agent.observed.catalog;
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
          className={`m-0 text-caption ${agent.observed.runnable === 'blocked' ? 'text-danger' : 'text-warning'}`}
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
          <ul aria-label={t('models')} className="m-0 grid list-none gap-1.5 p-0">
            {catalog.models.map((model) => {
              const ran = confirmed(model.modelId, catalog.modelConfigId, model.modelId);
              return (
                <li key={model.modelId} className="grid min-w-0 gap-0.5" data-model={model.modelId}>
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-body text-foreground">{model.name}</span>
                    {model.name !== model.modelId ? (
                      <code className="truncate text-caption text-muted-foreground">
                        {model.modelId}
                      </code>
                    ) : null}
                    {model.modelId === catalog.defaultModelId ? (
                      <Badge color="gray">{t('defaultModel')}</Badge>
                    ) : null}
                    {ran ? <Provenance provenance={{ kind: 'run_confirmed', at: ran.at }} /> : null}
                  </span>
                  {incomplete(model.modelId) ? (
                    <span className="text-caption text-warning">{t('optionsIncomplete')}</span>
                  ) : null}
                  {model.options === null ? (
                    <span className="text-caption text-warning">{t('optionsUnread')}</span>
                  ) : (
                    model.options.map((option) => {
                      const chosen = catalog.confirmed.filter(
                        (seen) => seen.modelId === model.modelId && seen.configId === option.id,
                      );
                      return (
                        <span
                          key={option.id}
                          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground"
                        >
                          <span>
                            {option.name} · {option.choices.map((choice) => choice.name).join(', ')}
                          </span>
                          {chosen.map((seen) => (
                            <span key={seen.value} className="inline-flex items-center gap-1.5">
                              <span className="text-foreground">{seen.value}</span>
                              <Provenance provenance={{ kind: 'run_confirmed', at: seen.at }} />
                            </span>
                          ))}
                        </span>
                      );
                    })
                  )}
                </li>
              );
            })}
          </ul>
        </>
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

function AgentDetails({
  agent,
  work,
  error,
  onCheck,
  onDiscover,
  onEdit,
  onRemove,
}: {
  agent: ExternalAgentView;
  work: AgentWork | undefined;
  error: string | null;
  onCheck: () => void;
  onDiscover: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const busy = work !== undefined;
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const tr = useTranslations('Refusal');
  const format = useFormatter();
  const written = provenWrite(agent);
  const runnable = runnerCause(agent) === null;
  const detail =
    agent.accessLevel === 'write_denied'
      ? t('accessDetail.denied')
      : written
        ? t('accessDetail.write', {
            version: written.version,
            date: format.dateTime(new Date(written.checkedAt), { dateStyle: 'medium' }),
          })
        : agent.accessLevel === 'brokered_write'
          ? t('accessDetail.unproven', { version: agent.detectedVersion ?? '' })
          : t('accessDetail.read');
  return (
    <div
      className="grid gap-3 pt-1"
      aria-busy={busy || undefined}
      data-external-agent={agent.agentId}
    >
      {runnable ? (
        <div className="flex flex-wrap items-center gap-2">
          <ExternalAccess level={shownAccess(agent)} />
          <p className="m-0 min-w-0 text-caption text-muted-foreground">{detail}</p>
        </div>
      ) : null}
      <p className="m-0 text-caption text-muted-foreground">{t('unobserved')}</p>
      <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-caption">
        <code className="break-all">{agent.command.join(' ')}</code>
        {agent.detectedVersion ? (
          <span className="font-mono text-muted-foreground">{agent.detectedVersion}</span>
        ) : null}
      </p>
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
        <p role="alert" className="m-0 text-caption text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border pt-2.5">
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onDiscover}>
          {agent.observed.catalog.state === 'not_queried' ? t('discover') : t('discoverAgain')}
        </Button>
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onCheck}>
          {t('checkInstall')}
        </Button>
        {agent.preset === 'custom' ? (
          <Button variant="tertiary" size="compact" disabled={busy} onClick={onEdit}>
            {t('editCommand')}
          </Button>
        ) : null}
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
  preset,
  presets,
  onRegister,
  onTyped,
  back,
}: {
  preset: AgentPreset;
  presets: ExternalAgentList['presets'];
  onRegister: (input: RegisterExternalAgent) => Promise<void>;
  onTyped: (typed: boolean) => void;
  back: ReactNode;
}) {
  const t = useTranslations('ExternalAgents');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = presets.find((item) => item.preset === preset);
  const argv = chosen ? chosen.command : argvOf(text);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!argv.length || busy) return;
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
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <span>
        <Provenance provenance={{ kind: 'unobserved', area: true }} />
      </span>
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
      <p className="m-0 text-caption text-muted-foreground">{t('launchHint')}</p>
      {error ? (
        <p role="alert" className="m-0 text-body text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {back}
        <Button type="submit" variant="primary" loading={busy} disabled={!argv.length}>
          {t('register')}
        </Button>
      </div>
    </form>
  );
}

export function AgentFoundFace({
  agent,
  work,
  error,
  onDiscover,
  onDone,
  doneLabel,
}: {
  agent: ExternalAgentView | undefined;
  work: AgentWork | undefined;
  error: string | null;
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
          <AgentCatalog agent={agent} work={work} />
        </>
      ) : (
        <p role="status" className="shimmer-text m-0 text-caption text-muted-foreground">
          {t('checking')}
        </p>
      )}
      {error ? (
        <p role="alert" className="m-0 text-body text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        {agent ? (
          <Button
            variant="tertiary"
            loading={work === 'discover'}
            disabled={work !== undefined}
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
  agent: ExternalAgent;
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
      busy={busy}
      error={error}
      cancelLabel={tw('cancel')}
      submitLabel={t('check')}
      submitDisabled={argv.length === 0}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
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
      <p className="text-caption text-muted-foreground">{t('launchHint')}</p>
    </SettingsFormDialog>
  );
}
