import {
  type AgentRole,
  type ExternalAgent,
  type ExternalAgentCatalog,
  type ExternalAgentConfig,
  requiresExternalWriter,
} from '@corral/contracts';
import { fontWeights, Provenance, Select } from '@corral/react/components';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { runnerCause, useExternalAgents } from './automation.ts';

export const CORRAL_RUNNER = 'corral';
const AGENT_DEFAULT = '__agent_default';

const ACCESS = { read_only: 'read', brokered_write: 'write', write_denied: 'denied' } as const;

export const writesThroughCorral = (agent: ExternalAgent) =>
  agent.accessLevel === 'brokered_write' &&
  agent.detectedVersion !== null &&
  agent.writeCheckPassed?.version === agent.detectedVersion;

export function runnerChoice(
  agent: ExternalAgent,
  review: boolean,
): { disabled: boolean; reason: 'unavailable' | 'reviewOnly' | null } {
  if (runnerCause(agent)) return { disabled: true, reason: 'unavailable' };
  if (!review && !writesThroughCorral(agent)) return { disabled: true, reason: 'reviewOnly' };
  return { disabled: false, reason: null };
}

const isReasoning = (option: { category: string | null }) => option.category === 'thought_level';

export function RunBySetting({
  role,
  onChange,
  onConfigChange,
}: {
  role: Pick<
    AgentRole,
    'externalAgentId' | 'externalAgentConfig' | 'outputContract' | 'allowedWorkTools'
  >;
  onChange: (externalAgentId: string | undefined) => void;
  onConfigChange: (config: ExternalAgentConfig | undefined) => void;
}) {
  const t = useTranslations('Inspector');
  const te = useTranslations('ExternalAgents');
  const tp = useTranslations('Provenance');
  const id = useId();
  const noteId = useId();
  const { automation } = useServices();
  const read = useExternalAgents();
  const agents = read.value?.agents ?? [];
  if (!automation || (!agents.length && !role.externalAgentId)) return null;
  const review = !requiresExternalWriter(role);
  const selected = agents.find((agent) => agent.agentId === role.externalAgentId);
  const missing = role.externalAgentId && !selected ? role.externalAgentId : null;
  const options = [
    { value: CORRAL_RUNNER, label: 'Corral' },
    ...agents.map((agent, index) => {
      const choice = runnerChoice(agent, review);
      const cause = runnerCause(agent);
      return {
        value: agent.agentId,
        label: agent.name,
        disabled: choice.disabled && agent.agentId !== role.externalAgentId,
        hint:
          choice.reason === 'unavailable' && cause
            ? t('runByUnavailable', { cause: te(`cause.${cause}`) })
            : choice.reason === 'reviewOnly'
              ? t('runByReviewOnly')
              : t('runByExternalHint', {
                  access: te(`access.${ACCESS[agent.accessLevel]}`),
                  area: tp('unobservedArea'),
                }),
        separatorBefore: index === 0,
      };
    }),
    ...(missing
      ? [{ value: missing, label: missing, disabled: true, separatorBefore: !agents.length }]
      : []),
  ];
  const runner = selected?.name ?? missing;
  return (
    <div
      className="flex flex-col gap-1 text-caption"
      data-run-by={role.externalAgentId ?? CORRAL_RUNNER}
    >
      <span
        className="flex items-center gap-2"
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
        <p id={noteId} className="text-caption text-muted-foreground">
          {t('externalLimits')}
        </p>
      ) : null}
      {selected && review ? (
        <AgentModelSettings
          catalog={selected.observed.catalog}
          config={role.externalAgentConfig}
          onChange={onConfigChange}
        />
      ) : null}
    </div>
  );
}

function AgentModelSettings({
  catalog,
  config,
  onChange,
}: {
  catalog: ExternalAgentCatalog;
  config: ExternalAgentConfig | undefined;
  onChange: (config: ExternalAgentConfig | undefined) => void;
}) {
  const t = useTranslations('Inspector');
  const te = useTranslations('ExternalAgents');
  const modelId = useId();
  const sourceId = useId();
  const reasoningId = useId();
  if (!catalog.models.length && !config) return null;
  const model = catalog.models.find((item) => item.modelId === config?.model.value);
  const source = (modelOf: string, configId: string | null, value: string) =>
    catalog.confirmed.some(
      (seen) => seen.modelId === modelOf && seen.configId === configId && seen.value === value,
    )
      ? { hint: te('confirmedShort') }
      : {};
  const reasoning = model?.options?.find(isReasoning);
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
          ...catalog.models.map((item, index) => ({
            value: item.modelId,
            label: item.name,
            ...source(item.modelId, catalog.modelConfigId, item.modelId),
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
