import type { ExternalAgent, ExternalAgentList } from '@corral/contracts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  type Connection,
  Connections,
  ExternalAccess,
  RadioGroup,
  RadioItem,
  Textarea,
} from '@corral/react/components';
import { useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  failureText,
  type ProjectAutomationClient,
  runnerCause,
  useExternalAgents,
} from '../../workbench/automation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { SettingsFormDialog } from '../settings/SettingsPage.tsx';

const ACCESS = { read_only: 'read', brokered_write: 'write', write_denied: 'denied' } as const;
const PROTOCOL: Record<ExternalAgent['protocol'], string> = { 'acp-v1': 'ACP v1' };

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

export function ExternalAgentsSettings() {
  const t = useTranslations('ExternalAgents');
  const tc = useTranslations('Connections');
  const ts = useTranslations('SettingsDialog');
  const { automation } = useServices();
  const runTask = useSettingsTask('external-agents');
  const [tick, setTick] = useState(0);
  const read = useExternalAgents(String(tick));
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ExternalAgent | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const list = 'value' in read ? read.value : undefined;
  if (!automation || !list) return null;
  const act = async (agentId: string, action: () => Promise<unknown>) => {
    setBusy((all) => new Set(all).add(agentId));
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
        const next = new Set(all);
        next.delete(agentId);
        return next;
      });
      setTick((value) => value + 1);
    }
  };
  const check = (agent: ExternalAgent) =>
    void act(agent.agentId, () => automation.checkExternalAgent(agent.agentId));
  const rows: Connection[] = list.agents.map((agent) => {
    const cause = runnerCause(agent);
    const working = busy.has(agent.agentId);
    const access = t(`access.${ACCESS[shownAccess(agent)]}`);
    const label = t(agent.probeState === 'not_checked' ? 'check' : 'checkAgain');
    return {
      id: agent.agentId,
      name: agent.name,
      status: working
        ? 'connecting'
        : cause
          ? cause === 'notChecked'
            ? 'needs-auth'
            : 'error'
          : 'connected',
      line: cause
        ? t(`cause.${cause}`)
        : t('summary', { protocol: PROTOCOL[agent.protocol], access }),
      action: cause
        ? {
            label,
            name: tc('actionNamed', { action: label, name: agent.name }),
            loading: working,
            run: () => check(agent),
          }
        : null,
      details: (
        <AgentDetails
          agent={agent}
          busy={working}
          error={errors[agent.agentId] ?? null}
          onCheck={() => check(agent)}
          onEdit={() => setEditing(agent)}
          onRemove={() =>
            void act(agent.agentId, () => automation.removeExternalAgent(agent.agentId))
          }
        />
      ),
    };
  });
  return (
    <section id="models-external-agents" tabIndex={-1} className="outline-none">
      <Connections
        connections={rows}
        expanded={expanded}
        onExpandedChange={setExpanded}
        onAdd={() => setAdding(true)}
        addOpen={adding}
        labels={{
          title: t('heading'),
          add: t('add'),
          empty: t('empty'),
          announce: (connection) =>
            tc('announce.needs', { name: connection.name, line: connection.line }),
          removed: (name) => tc('announce.removed', { name }),
        }}
      />
      {adding ? (
        <AgentCommandDialog
          presets={list.presets}
          onClose={() => setAdding(false)}
          onSubmit={async (input) => {
            const agent = await runTask(() => automation.registerExternalAgent(input));
            setAdding(false);
            setExpanded(agent.agentId);
            await act(agent.agentId, () => automation.checkExternalAgent(agent.agentId));
          }}
        />
      ) : null}
      {editing ? (
        <AgentCommandDialog
          agent={editing}
          presets={list.presets}
          onClose={() => setEditing(null)}
          onSubmit={async (input) => {
            const agentId = editing.agentId;
            await runTask(() => automation.updateExternalAgent(agentId, input.command ?? []));
            setEditing(null);
            await act(agentId, () => automation.checkExternalAgent(agentId));
          }}
        />
      ) : null}
    </section>
  );
}

function AgentDetails({
  agent,
  busy,
  error,
  onCheck,
  onEdit,
  onRemove,
}: {
  agent: ExternalAgent;
  busy: boolean;
  error: string | null;
  onCheck: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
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
    <div className="grid gap-3" aria-busy={busy || undefined} data-external-agent={agent.agentId}>
      {runnable ? (
        <div className="flex flex-wrap items-center gap-2">
          <ExternalAccess level={shownAccess(agent)} />
          <p className="m-0 min-w-0 text-caption text-muted-foreground">{detail}</p>
        </div>
      ) : null}
      <p className="m-0 text-caption text-muted-foreground">{t('unobserved')}</p>
      <div className="flex min-w-0 flex-col gap-0.5">
        <code className="break-all text-caption">{agent.command.join(' ')}</code>
        {agent.detectedVersion ? (
          <span className="font-mono text-caption text-muted-foreground">
            {agent.detectedVersion}
          </span>
        ) : null}
      </div>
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
        <Button variant="tertiary" size="compact" disabled={busy} onClick={onCheck}>
          {t('checkAgain')}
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

type Preset = ExternalAgentList['presets'][number]['preset'] | 'custom';

function AgentCommandDialog({
  agent,
  presets,
  onClose,
  onSubmit,
}: {
  agent?: ExternalAgent;
  presets: ExternalAgentList['presets'];
  onClose: () => void;
  onSubmit: (
    input: Parameters<ProjectAutomationClient['registerExternalAgent']>[0],
  ) => Promise<void>;
}) {
  const t = useTranslations('ExternalAgents');
  const tw = useTranslations('Workspace');
  const [preset, setPreset] = useState<Preset>(agent ? 'custom' : (presets[0]?.preset ?? 'custom'));
  const [text, setText] = useState(agent ? agent.command.join('\n') : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const chosen = presets.find((item) => item.preset === preset);
  const argv = chosen ? chosen.command : argvOf(text);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await onSubmit(
        preset === 'custom'
          ? { preset, command: argv, name: argv[0]?.split('/').at(-1) ?? t('custom') }
          : { preset },
      );
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const choices: { value: Preset; label: string }[] = [
    ...presets.map((item) => ({ value: item.preset, label: item.name })),
    { value: 'custom', label: t('custom') },
  ];
  return (
    <SettingsFormDialog
      title={agent ? t('editCommand') : t('add')}
      busy={busy}
      error={error}
      cancelLabel={tw('cancel')}
      submitLabel={agent ? t('check') : t('add')}
      submitDisabled={argv.length === 0}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {agent ? null : (
        <RadioGroup
          value={preset}
          aria-label={t('add')}
          onValueChange={(value) => {
            setPreset(value as Preset);
            if (value === 'custom') requestAnimationFrame(() => field.current?.focus());
          }}
        >
          {choices.map((choice, index) => (
            <RadioItem key={choice.value} index={index} value={choice.value} label={choice.label} />
          ))}
        </RadioGroup>
      )}
      {preset === 'custom' ? (
        <label className="flex flex-col gap-1">
          {t('command')}
          <Textarea
            ref={field}
            rows={4}
            value={text}
            spellCheck={false}
            className="font-mono"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      ) : null}
      {argv.length ? (
        <code data-testid="external-agent-argv" className="break-all text-caption">
          {argv.join(' ')}
        </code>
      ) : null}
      <p className="text-caption text-muted-foreground">{t('launchHint')}</p>
    </SettingsFormDialog>
  );
}
