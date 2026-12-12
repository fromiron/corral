import type { AutoModelChoice, ExternalAgentView } from '@corral/contracts';
import type { ModelOption } from '@corral/react/components';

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

export function externalModelOptions(
  agents: readonly ExternalAgentView[],
  labels: { group: string; customGroup: string; agentDefault: string },
): { option: ModelOption; choice: ExternalAgentChoice }[] {
  return agents.flatMap((agent) => {
    const { models, modelConfigId } = agent.observed.catalog;
    return [
      ...(models.length
        ? []
        : [
            {
              option: {
                id: externalModelOptionId(agent.agentId),
                name: agent.name,
                description: labels.agentDefault,
                group: labels.group,
              },
              choice: { agentId: agent.agentId },
            },
          ]),
      ...externalCatalogModels(agent).map((model) => ({
        option: {
          id: externalModelOptionId(agent.agentId, model.modelId),
          name: model.name,
          description: agent.name,
          keywords: `${agent.name} ${model.modelId}`,
          group: model.userConfigured ? labels.customGroup : labels.group,
        },
        choice: {
          agentId: agent.agentId,
          config: { model: { configId: modelConfigId ?? 'model', value: model.modelId } },
        },
      })),
    ];
  });
}
