import {
  type AcpConfigOption,
  type ExternalAgentView,
  isAcpReadOnlyMode,
  isAcpReasoningCategory,
  type ModelChoice,
} from '@corral/contracts';
import { newestModels } from '@corral/core';
import {
  type ModelOption,
  type ModelPickerChoice,
  type ModelPickerReasoning,
  providerMark,
} from '@corral/react/components';
import { useTranslations } from 'use-intl';

type ExternalAgentChoice = NonNullable<ModelChoice['externalAgent']>;

export const externalModelOptionId = (agentId: string, modelId = '') => `acp:${agentId}:${modelId}`;

const registryIds = {
  'agy-acp': 'antigravity-acp',
  'codex-acp': 'codex-acp',
  'claude-code-acp': 'claude-acp',
  custom: '',
} as const;
const providers = new Map([
  ['antigravity-acp', 'google'],
  ['codex-acp', 'openai'],
  ['claude-acp', 'anthropic'],
]);

type AgentSource = Pick<ExternalAgentView, 'preset' | 'installation'>;
export const registryId = ({ preset, installation }: AgentSource) =>
  installation?.id ?? registryIds[preset];
export const agentMark = (agent: AgentSource) => providerMark(providers.get(registryId(agent)));
export const installedAgent = (source: AgentSource, agents: readonly ExternalAgentView[]) =>
  agents.find(
    (agent) =>
      agent.installation?.id === registryId(source) &&
      agent.observed.runnable === 'ready' &&
      agent.observed.auth !== 'required',
  );

export const allObserved = ({ observed }: ExternalAgentView) =>
  observed.binary === 'found' &&
  (observed.auth === 'accepted' || observed.auth === 'not_required') &&
  observed.catalog.state === 'reported' &&
  observed.runnable === 'ready';

export const registryForMissingPreset = (
  agent: ExternalAgentView,
  agents: readonly ExternalAgentView[],
) =>
  agent.preset !== 'custom' && !agent.installation && agent.observed.binary === 'missing'
    ? agents.find((other) => other.installation?.id === registryId(agent) && allObserved(other))
    : undefined;

export function agentReasoning(options: AcpConfigOption[] | null | undefined) {
  return (
    options?.find((option) => option.category === 'thought_level') ??
    options?.find((option) => isAcpReasoningCategory(option.category))
  );
}

export function useAgentReasoning(
  choice: ModelChoice,
  agent: ExternalAgentView | undefined,
  onChange: (choice: ModelChoice) => void,
): ModelPickerReasoning | null {
  const tc = useTranslations('Composer');
  const tq = useTranslations('Reasoning');
  const te = useTranslations('ExternalAgents');
  const external = choice.externalAgent;
  const config = external?.config;
  if (!config) return null;
  const selected = config.reasoning;
  const option = agentReasoning(
    agent?.observed.catalog.models.find((m) => m.modelId === config.model.value)?.options,
  );
  if (!option?.choices.length && !selected) return null;
  const levels: ModelPickerChoice[] = (option?.choices ?? []).map((item) => ({
    value: item.value,
    label: item.name,
  }));
  const supported =
    selected &&
    option?.id === selected.configId &&
    levels.some((item) => item.value === selected.value);
  const value = selected ? (supported ? selected.value : '\u0000') : '';
  const options: ModelPickerChoice[] = [
    { value: '', label: te('agentDefault') },
    ...levels,
    ...(selected && !supported
      ? [{ value, label: `${selected.value} · ${tc('unsupportedReasoning')}`, disabled: true }]
      : []),
  ];
  return {
    label: tc('modelPicker.reasoning'),
    ariaLabel: tq('label'),
    value,
    options,
    ...(selected
      ? { effort: levels.find((item) => item.value === value)?.label ?? selected.value }
      : {}),
    onValueChange: (next) => {
      if (next && (!option || !levels.some((item) => item.value === next))) return;
      onChange({
        modelProfile: choice.modelProfile,
        externalAgent: {
          agentId: external.agentId,
          config: {
            model: config.model,
            ...(next && option ? { reasoning: { configId: option.id, value: next } } : {}),
          },
        },
      });
    },
  };
}

export function externalCatalogModels({
  observed,
  customModels,
}: Pick<ExternalAgentView, 'observed' | 'customModels'>) {
  const { models } = observed.catalog;
  const reported = new Set(models.map(({ modelId }) => modelId));
  return [
    ...newestModels(models, (model) => ({ id: model.modelId, name: model.name })).map((model) => ({
      ...model,
      userConfigured: false,
    })),
    ...[...new Set(customModels)]
      .filter((id) => !reported.has(id))
      .map((id) => ({
        modelId: id,
        name: id,
        options: null,
        userConfigured: true,
      })),
  ];
}

export function useObservedWords() {
  const t = useTranslations('ExternalAgents');
  return ({ observed, detectedProtocolVersion }: ExternalAgentView) => {
    const { catalog } = observed;
    const protocol = detectedProtocolVersion
      ? t('protocol.detected', { version: detectedProtocolVersion })
      : catalog.protocolVersion
        ? t('catalogProtocol', { version: catalog.protocolVersion })
        : null;
    const runnable = t(`observed.runnable.${observed.runnable}`);
    const auth = t(`observed.auth.${observed.auth}`);
    const models =
      catalog.state === 'reported'
        ? t('observed.catalog.reported', { count: catalog.models.length })
        : t(`observed.catalog.${catalog.state}`);
    return {
      binary: t(`observed.binary.${observed.binary}`),
      auth,
      catalog: models,
      runnable,
      protocol,
      status: [protocol ?? 'ACP', runnable, observed.auth === 'required' && auth, models]
        .filter(Boolean)
        .join(' · '),
    };
  };
}

export function useExternalModelOptions(agents: readonly ExternalAgentView[], meeting = false) {
  const t = useTranslations('ExternalAgents');
  const words = useObservedWords();
  const boundary = [t('hostPolicy'), t('scope'), t('toolPolicy')].join(' ');
  const agentDetails = (agent?: ExternalAgentView) => {
    const observed = agent && words(agent);
    return {
      runnable: [observed?.runnable, agent?.observed.auth === 'required' && observed?.auth]
        .filter(Boolean)
        .join(' · '),
      tag: {
        triggerTag: 'ACP',
        notice: [!agent && t('unavailable'), meeting && t('meetingReadOnly'), boundary]
          .filter(Boolean)
          .join('\n'),
      },
    };
  };
  const options = agents.flatMap<{ option: ModelOption; choice: ExternalAgentChoice }>((agent) => {
    if (registryForMissingPreset(agent, agents)) return [];
    const { models, modelConfigId } = agent.observed.catalog;
    const separator = ' · ';
    const split = agent.name.lastIndexOf(separator);
    const searchName =
      split > 0 && models.some((model) => model.name === agent.name.slice(split + separator.length))
        ? agent.name.slice(0, split)
        : agent.name;
    const logo = agentMark(agent);
    const mark = {
      source: { id: `acp:${agent.agentId}`, label: agent.name },
      ...(logo ? { mark: logo } : { markText: agent.name }),
    };
    const { tag, runnable } = agentDetails(agent);
    return [
      ...(models.length
        ? []
        : [
            {
              option: {
                ...tag,
                ...mark,
                disabled: agent.observed.binary === 'missing',
                id: externalModelOptionId(agent.agentId),
                name: agent.name,
                description: [t('agentDefault'), runnable].join(' · '),
                group: t('defaultGroup'),
              },
              choice: { agentId: agent.agentId },
            },
          ]),
      ...externalCatalogModels(agent)
        .filter((model) => !agent.disabledModels?.includes(model.modelId))
        .map((model) => {
          const mode = model.options?.find((o) => o.category === 'mode');
          const noReadOnly =
            meeting && !!mode && !mode.choices.some((choice) => isAcpReadOnlyMode(choice.value));
          return {
            option: {
              ...tag,
              ...mark,
              disabled: agent.observed.binary === 'missing' || noReadOnly,
              id: externalModelOptionId(agent.agentId, model.modelId),
              name: model.name,
              description: [agent.name, noReadOnly ? t('noReadOnly') : runnable].join(' · '),
              ...(!noReadOnly ? { groupDetail: [agent.name, runnable].join(' · ') } : {}),
              keywords: `${searchName} ${model.modelId}`,
              group: model.userConfigured ? t('customModelGroup') : t('reportedGroup'),
            },
            choice: {
              agentId: agent.agentId,
              config: { model: { configId: modelConfigId ?? 'model', value: model.modelId } },
            },
          };
        }),
    ];
  });
  return { options, agentDetails };
}
