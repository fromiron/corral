export interface ShownModel {
  providerName: string;
  modelId: string;
  modelName?: string | null | undefined;
}

export const modelProfileLabel = ({ providerName, modelId, modelName }: ShownModel) =>
  `${providerName} · ${modelName ?? modelId}`;

export const modelShownNames = (model: ShownModel) => [
  modelProfileLabel(model),
  model.modelId,
  ...(model.modelName ? [model.modelName] : []),
];

export const modelNameAlone = (model: {
  modelId?: string | undefined;
  modelName?: string | null | undefined;
}) => model.modelName ?? model.modelId?.split('/').at(-1);
