import type {
  AcpRegistryCatalog,
  AcpRegistryListing,
  ExternalAgentView,
  InstallAcpRegistryAgent,
} from '@corral/contracts';
import { Button, ConnectionDirectory } from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { failureText } from '../../workbench/automation.ts';
import { useReading } from '../../workbench/reading.ts';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';

export function AgentRegistryFace({
  initialQuery,
  agents,
  openAgent,
  list,
  onInstall,
  back,
}: {
  initialQuery?: string;
  agents: ExternalAgentView[];
  openAgent: (agentId: string) => void;
  list: () => Promise<AcpRegistryCatalog>;
  onInstall: (input: InstallAcpRegistryAgent) => Promise<void>;
  back: ReactNode;
}) {
  const t = useTranslations('ExternalAgents');
  const ta = useTranslations('AddConnection');
  const ts = useTranslations('SettingsDialog');
  const [query, setQuery] = useState(initialQuery ?? '');
  const [selected, setSelected] = useState<AcpRegistryListing | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const read = useReading('acp-registry', String(attempt), list);

  const existing = (entry: InstallAcpRegistryAgent) =>
    agents.find(
      (agent) =>
        agent.installation?.id === entry.id &&
        agent.installation.version === entry.version &&
        agent.observed.runnable === 'ready',
    );
  if (selected) {
    const install = async () => {
      setBusy(true);
      setError('');
      try {
        await onInstall({ id: selected.id, version: selected.version });
      } catch (failure) {
        setError(failure instanceof SettingsTaskPending ? ts('pending') : failureText(failure));
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="grid gap-3" aria-busy={busy || undefined}>
        <p className="m-0 break-words text-body">{selected.name}</p>
        {selected.description ? (
          <p className="m-0 break-words text-caption text-muted-foreground">
            {selected.description}
          </p>
        ) : null}
        <p className="m-0 break-words text-caption text-muted-foreground">
          {t('registryRelease', {
            version: selected.version,
            distribution: selected.distribution,
          })}{' '}
          · {t(`registryIntegrity.${selected.integrity}`)}
        </p>
        <p className="m-0 text-caption text-muted-foreground">
          {t('hostPolicy')} {t('scope')}
        </p>
        {error ? (
          <p className="m-0 break-words text-caption text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="tertiary" disabled={busy} onClick={() => setSelected(null)}>
            <ArrowLeft aria-hidden />
            {ta('back')}
          </Button>
          <Button variant="primary" loading={busy} disabled={busy} onClick={() => void install()}>
            {t('registryInstall')}
          </Button>
        </div>
      </div>
    );
  }

  if (read.state !== 'ready')
    return (
      <div className="grid gap-3">
        {read.state === 'loading' ? (
          <p role="status" className="m-0 text-caption text-muted-foreground">
            {t('registryLoading')}
          </p>
        ) : (
          <p role="alert" className="m-0 break-words text-caption text-destructive">
            {t('registryFailed', { reason: read.message })}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {back}
          {read.state === 'failed' ? (
            <Button variant="primary" onClick={() => setAttempt((count) => count + 1)}>
              {t('registryRetry')}
            </Button>
          ) : null}
        </div>
      </div>
    );

  return (
    <ConnectionDirectory
      entries={read.value.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        description: t('registryRelease', {
          version: agent.version,
          distribution: agent.distribution,
        }),
        keywords: `${agent.id} ${agent.description}`,
        trailing: existing(agent) ? (
          <span className="text-caption text-muted-foreground">{t('added')}</span>
        ) : undefined,
      }))}
      query={query}
      onQueryChange={setQuery}
      onPick={({ id }) => {
        setError('');
        const entry = read.value.agents.find((agent) => agent.id === id);
        if (!entry) return;
        const installed = existing(entry);
        if (installed) openAgent(installed.agentId);
        else setSelected(entry);
      }}
      labels={{
        search: t('registrySearch'),
        directory: t('registryName'),
        noMatch: (text) => (text ? ta('noMatch', { query: text }) : t('registryEmpty')),
      }}
      footer={<div>{back}</div>}
    />
  );
}
