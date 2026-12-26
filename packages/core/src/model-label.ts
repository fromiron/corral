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

const generation = /^([a-z]+)[^\d(]*?(\d{1,2}(?:[.-]\d{1,2}){0,2})(?=$|[-_ :])/i;
const dateSuffix = /[-_](\d{4}-\d\d-\d\d|\d\d-\d{4}|\d{8}|\d{4})$/;
const numbers = new Intl.Collator('en', { numeric: true });

export function newestModels<T>(
  models: readonly T[],
  describe: (model: T) => { id: string; name?: string | null; releaseDate?: string | undefined },
): T[] {
  const rows = models.map((model) => {
    const { id, name, releaseDate } = describe(model);
    const short = id.slice(id.lastIndexOf('/') + 1);
    const suffix = dateSuffix.exec(short);
    const stamp = suffix?.[1]?.replace(/^(\d\d)-(\d{4})$/, '$2$1').replaceAll('-', '');
    const base = short.slice(0, suffix?.index);
    const match = generation.exec(name === id ? '' : (name ?? '')) ?? generation.exec(base);
    const family = match?.[1]?.toLowerCase() ?? (stamp ? base : '');
    return {
      model,
      sortDate: releaseDate ?? '',
      family,
      version: match?.[2]?.replaceAll('-', '.') ?? '',
      stamp: stamp ?? '',
    };
  });
  const families = new Map<string, number>();
  const byDate = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    b.sortDate.localeCompare(a.sortDate);
  for (const { family } of rows.sort(byDate)) {
    if (family && !families.has(family)) families.set(family, families.size);
  }
  rows.sort(
    (a, b) =>
      Number(!!b.version) - Number(!!a.version) ||
      (families.get(a.family) ?? Infinity) - (families.get(b.family) ?? Infinity) ||
      numbers.compare(b.version, a.version) ||
      b.stamp.localeCompare(a.stamp) ||
      byDate(a, b),
  );
  const newestOlderRelease = new Map<string, string>();
  for (const row of rows.toReversed()) {
    if (!row.version && !row.stamp) continue;
    const earlier = newestOlderRelease.get(row.family) ?? '';
    if (!row.sortDate) row.sortDate = earlier;
    else if (row.sortDate > earlier) newestOlderRelease.set(row.family, row.sortDate);
  }
  return rows.sort(byDate).map((row) => row.model);
}
