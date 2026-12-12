// Adapted from PI-Desktop 1a812ed, context-budget.ts (LGPL-3.0-only).
// This entrypoint is environment-neutral so core and browser previews share the same formula.
export interface ContextBudgetModel {
  contextWindow?: number;
  maxTokens?: number;
}
export interface ContextBudgetLimits {
  hardLimit: number;
  requestHeadroom: number;
  keepRecentTokens: number;
}
export interface WindowInputs {
  fixed: number;
  ledger: number;
  repository: number;
}

export function allocateContextWindow(
  hardLimit: number,
  requestHeadroom: number,
  inputs: WindowInputs,
) {
  const required = inputs.fixed + inputs.ledger + inputs.repository;
  return {
    hardLimit,
    requestHeadroom,
    ...inputs,
    fits: required <= hardLimit,
    history: Math.max(0, hardLimit - required),
    historyHigh: Math.max(0, Math.floor(hardLimit * 0.85) - required),
    historyLow: Math.max(0, Math.floor(hardLimit * 0.55) - required),
  };
}

type DiscoveryEntry = {
  kind: string;
  library?: boolean;
  required: boolean;
  selectedByRole?: boolean;
  skillMode?: string;
  skillName?: string;
  entry?: string;
};
export const isLibraryDiscoveryEntry = (r: DiscoveryEntry) =>
  r.kind === 'skill' &&
  r.library === true &&
  !r.required &&
  !r.selectedByRole &&
  (r.skillMode ?? 'auto') === 'auto' &&
  !!r.skillName &&
  !!r.entry;

/** Keep full bound manifests. Optional discovery entries have a separate SDK index. */
export function sessionBoundResources<T extends DiscoveryEntry>(
  limit: number | undefined,
  resources: T[],
): T[] | undefined {
  if (!limit) return undefined;
  const library = resources.filter(isLibraryDiscoveryEntry);
  if (!library.length || contextTextTokens(JSON.stringify(library)) <= limit * 0.15)
    return undefined;
  return resources.filter((r) => !isLibraryDiscoveryEntry(r));
}

export function contextTextTokens(text: string): number {
  let estimate = text.length / 4;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp > 127) estimate += (cp > 0xffff ? 4 : cp >= 0x800 ? 3 : 2) / 2 - char.length / 4;
  }
  return Math.ceil(estimate);
}
export function automaticCompactionThresholdFor(budget: Pick<ContextBudgetLimits, 'hardLimit'>) {
  return Math.max(1, Math.floor(budget.hardLimit * 0.9));
}
export function contextBudgetLimitsFor(model: ContextBudgetModel): ContextBudgetLimits {
  const contextWindow = Math.max(1, Math.round(model.contextWindow || 32_000));
  const modelOutputBudget = Math.min(
    Math.max(1, Math.round(model.maxTokens || 4096)),
    Math.max(1, Math.floor(contextWindow * 0.25)),
  );
  const reserveFloor = Math.min(16_384, Math.max(1, Math.floor(contextWindow * 0.5)));
  const requestHeadroom = Math.min(
    contextWindow - 1,
    Math.max(reserveFloor, modelOutputBudget, Math.ceil(contextWindow * 0.05)),
  );
  const hardLimit = Math.max(1, contextWindow - requestHeadroom);
  const keepRecentTokens = Math.min(
    Math.max(8_000, Math.min(64_000, Math.floor(hardLimit * 0.2))),
    Math.max(0, Math.min(hardLimit - 1, Math.floor(hardLimit * 0.5))),
  );
  return { hardLimit, requestHeadroom, keepRecentTokens };
}
