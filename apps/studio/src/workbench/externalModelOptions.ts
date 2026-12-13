import type { AutoModelChoice, ExternalAgentView } from '@corral/contracts';
import type { ModelOption } from '@corral/react/components';
import { useTranslations } from 'use-intl';

type ExternalAgentChoice = NonNullable<AutoModelChoice['externalAgent']>;

export const externalModelOptionId = (agentId: string, modelId = '') => `acp:${agentId}:${modelId}`;

export function externalCatalogModels({
  observed,
  customModels,
}: Pick<ExternalAgentView, 'observed' | 'customModels'>) {
  const { models } = observed.catalog;
  const reported = new Set(models.map(({ modelId }) => modelId));
  return [
    ...models.map((model) => ({ ...model, userConfigured: false })),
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

export function useExternalModelOptions(agents: readonly ExternalAgentView[]) {
  const t = useTranslations('ExternalAgents');
  const ti = useTranslations('Inspector');
  const words = useObservedWords();
  const boundary = [t('hostPolicy'), t('scope')].join(' ');
  const agentDetails = (agent?: ExternalAgentView) => {
    const observed = agent && words(agent);
    return {
      runnable: observed?.runnable,
      tag: {
        triggerTag: 'ACP',
        notice: [
          agent && observed ? [agent.name, observed.status].join(' · ') : t('unavailable'),
          boundary,
        ].join('\n'),
      },
    };
  };
  const options = agents.flatMap<{ option: ModelOption; choice: ExternalAgentChoice }>((agent) => {
    const { models, modelConfigId } = agent.observed.catalog;
    const { tag, runnable } = agentDetails(agent);
    return [
      ...(models.length
        ? []
        : [
            {
              option: {
                ...tag,
                id: externalModelOptionId(agent.agentId),
                name: agent.name,
                description: [ti('agentDefault'), runnable].join(' · '),
                group: t('defaultGroup'),
              },
              choice: { agentId: agent.agentId },
            },
          ]),
      ...externalCatalogModels(agent).map((model) => ({
        option: {
          ...tag,
          id: externalModelOptionId(agent.agentId, model.modelId),
          name: model.name,
          description: [agent.name, runnable].join(' · '),
          keywords: `${agent.name} ${model.modelId}`,
          group: model.userConfigured ? t('customModelGroup') : t('reportedGroup'),
        },
        choice: {
          agentId: agent.agentId,
          config: { model: { configId: modelConfigId ?? 'model', value: model.modelId } },
        },
      })),
    ];
  });
  return { options, agentDetails };
}
