export interface ShownModel {
  providerName: string;
  modelId: string;
  modelName?: string | null | undefined;
}

const SPELLED: Record<string, string> = {
  claude: 'Claude',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  gpt: 'GPT',
  minimax: 'MiniMax',
  oss: 'OSS',
};
const spell = (word: string) =>
  SPELLED[word.toLowerCase()] ??
  (/^\d+(\.\d+)?b$/i.test(word)
    ? word.toUpperCase()
    : word.charAt(0).toUpperCase() + word.slice(1));

export function readableModelName({
  modelId,
  modelName,
}: {
  modelId: string;
  modelName?: string | null | undefined;
}) {
  if (modelName && modelName !== modelId) return modelName;
  if (!modelId.includes('/')) return modelId;
  return (modelId.split('/').at(-1) || modelId).split(/[-_]+/).filter(Boolean).map(spell).join(' ');
}

export const modelProfileLabel = (model: ShownModel) =>
  `${model.providerName} · ${readableModelName(model)}`;

export const modelShownNames = (model: ShownModel) => [
  ...new Set([
    modelProfileLabel(model),
    readableModelName(model),
    model.modelId,
    ...(model.modelName ? [model.modelName] : []),
  ]),
];

export const modelNameAlone = (model: {
  modelId?: string | undefined;
  modelName?: string | null | undefined;
}) =>
  model.modelId === undefined
    ? (model.modelName ?? undefined)
    : readableModelName({ modelId: model.modelId, modelName: model.modelName });
