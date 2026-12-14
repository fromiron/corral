import type { AgentRole, ExternalAgentConfig, ExternalAgentView } from '@corral/contracts';
import { fontWeights, Provenance, Select } from '@corral/react/components';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useExternalAgents } from './automation.ts';
import {
  agentReasoning,
  externalCatalogModels,
  registryForMissingPreset,
  useObservedWords,
} from './externalModelOptions.ts';

export const CORRAL_RUNNER = 'corral';
const AGENT_DEFAULT = '__agent_default';

export function RunBySetting({
  role,
  onChange,
  onConfigChange,
}: {
  role: Pick<AgentRole, 'externalAgentId' | 'externalAgentConfig'>;
  onChange: (externalAgentId: string | undefined) => void;
  onConfigChange: (config: ExternalAgentConfig | undefined) => void;
}) {
  const t = useTranslations('Inspector');
  const tp = useTranslations('Provenance');
  const te = useTranslations('ExternalAgents');
  const words = useObservedWords();
  const id = useId();
  const noteId = useId();
  const { automation } = useServices();
  const read = useExternalAgents();
  const registered = read.value?.agents ?? [];
  const agents = registered.filter(
    (agent) =>
      agent.agentId === role.externalAgentId || !registryForMissingPreset(agent, registered),
  );
  if (!automation || (!agents.length && !role.externalAgentId)) return null;
  const selected = agents.find((agent) => agent.agentId === role.externalAgentId);
  const missing = role.externalAgentId && !selected ? role.externalAgentId : null;
  const options = [
    { value: CORRAL_RUNNER, label: 'Corral (Pi)' },
    ...agents.map((agent, index) => ({
      value: agent.agentId,
      label: agent.name,
      hint: tp('unobservedArea'),
      separatorBefore: index === 0,
    })),
    ...(missing
      ? [{ value: missing, label: missing, disabled: true, separatorBefore: !agents.length }]
      : []),
  ];
  const runner = selected?.name ?? missing;
  return (
    <div
      className="flex min-w-0 flex-col gap-1 text-caption"
      data-run-by={role.externalAgentId ?? CORRAL_RUNNER}
    >
      <span
        className="flex flex-wrap items-center gap-2"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        <label htmlFor={id}>{t('runBy')}</label>
        {runner ? <Provenance provenance={{ kind: 'unobserved', area: true }} /> : null}
      </span>
      <Select
        id={id}
        label={t('runBy')}
        value={role.externalAgentId ?? CORRAL_RUNNER}
        options={options}
        {...(runner ? { describedBy: noteId } : {})}
        onValueChange={(value) => onChange(value === CORRAL_RUNNER ? undefined : value)}
      />
      {runner ? (
        <div
          id={noteId}
          className="grid gap-1 text-caption text-muted-foreground [overflow-wrap:anywhere]"
        >
          <span className="text-foreground">
            {selected ? words(selected).status : te('unavailable')}
          </span>
          <span>
            {te('hostPolicy')} {te('scope')}
          </span>
          <span>{t('externalLimits')}</span>
        </div>
      ) : null}
      {selected ? (
        <AgentModelSettings
          agent={selected}
          config={role.externalAgentConfig}
          onChange={onConfigChange}
        />
      ) : null}
    </div>
  );
}

function AgentModelSettings({
  agent,
  config,
  onChange,
}: {
  agent: ExternalAgentView;
  config: ExternalAgentConfig | undefined;
  onChange: (config: ExternalAgentConfig | undefined) => void;
}) {
  const t = useTranslations('Inspector');
  const te = useTranslations('ExternalAgents');
  const modelId = useId();
  const sourceId = useId();
  const reasoningId = useId();
  const catalog = agent.observed.catalog;
  const models = externalCatalogModels(agent);
  if (!models.length && !config) return null;
  const model = models.find((item) => item.modelId === config?.model.value);
  const source = (modelOf: string, configId: string | null, value: string) =>
    catalog.confirmed.some(
      (seen) => seen.modelId === modelOf && seen.configId === configId && seen.value === value,
    )
      ? { hint: te('confirmedShort') }
      : {};
  const reasoning = agentReasoning(model?.options);
  const unlisted = (value: string) => ({
    value,
    label: t('agentValueUnavailable', { value }),
    disabled: true,
  });
  return (
    <>
      <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={modelId} style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('agentModel')}
        </label>
        {catalog.observedAt ? (
          <span id={sourceId}>
            <Provenance
              provenance={{
                kind: 'agent_reported',
                version: catalog.agentVersion,
                at: catalog.observedAt,
              }}
            />
          </span>
        ) : null}
      </span>
      <Select
        id={modelId}
        label={t('agentModel')}
        {...(catalog.observedAt ? { describedBy: sourceId } : {})}
        value={config?.model.value ?? AGENT_DEFAULT}
        options={[
          { value: AGENT_DEFAULT, label: t('agentDefault') },
          ...models.map((item, index) => ({
            value: item.modelId,
            label: item.name,
            ...(item.userConfigured
              ? { hint: te('customModelSource') }
              : source(item.modelId, catalog.modelConfigId, item.modelId)),
            separatorBefore: index === 0,
          })),
          ...(config && !model ? [unlisted(config.model.value)] : []),
        ]}
        onValueChange={(value) =>
          onChange(
            value === AGENT_DEFAULT
              ? undefined
              : {
                  model: {
                    configId: catalog.modelConfigId ?? config?.model.configId ?? 'model',
                    value,
                  },
                },
          )
        }
      />
      {config && (reasoning || config.reasoning) ? (
        <>
          <label
            htmlFor={reasoningId}
            className="mt-2"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {t('agentReasoning')}
          </label>
          <Select
            id={reasoningId}
            label={t('agentReasoning')}
            value={config.reasoning?.value ?? AGENT_DEFAULT}
            options={[
              { value: AGENT_DEFAULT, label: t('agentDefault') },
              ...(reasoning?.choices ?? []).map((choice, index) => ({
                value: choice.value,
                label: choice.name,
                ...source(config.model.value, reasoning?.id ?? null, choice.value),
                separatorBefore: index === 0,
              })),
              ...(config.reasoning &&
              !reasoning?.choices.some((choice) => choice.value === config.reasoning?.value)
                ? [unlisted(config.reasoning.value)]
                : []),
            ]}
            onValueChange={(value) => {
              const { reasoning: _previous, ...rest } = config;
              onChange(
                value === AGENT_DEFAULT || !reasoning
                  ? rest
                  : { ...rest, reasoning: { configId: reasoning.id, value } },
              );
            }}
          />
        </>
      ) : null}
    </>
  );
}
