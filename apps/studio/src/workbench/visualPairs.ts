import type {
  ProofBriefView,
  RunResultBundle,
  VisualCapturePair,
  VisualCompareBlock,
} from '@corral/contracts';

export type VisualPairDifference = 'changed' | 'unchanged' | 'uncertain' | 'unknown';

type Scenario = { scenarioId: string; private?: boolean | undefined };

export function visualScenarioKey(scenario: Scenario) {
  return JSON.stringify([scenario.scenarioId, Boolean(scenario.private)]);
}

export function visualScenarios(block: VisualCompareBlock, configured: readonly Scenario[]) {
  const captured = [...block.pairs, ...(block.scenarioStatuses ?? [])];
  const slots = new Map<string, Scenario>();
  for (const item of captured) slots.set(visualScenarioKey(item), item);
  for (const item of configured) {
    if (!captured.some((other) => other.scenarioId === item.scenarioId))
      slots.set(visualScenarioKey(item), item);
  }
  return [...slots].map(([key, item]) => ({
    key,
    scenarioId: item.scenarioId,
    private: Boolean(item.private),
    mixed: slots.has(visualScenarioKey({ scenarioId: item.scenarioId, private: !item.private })),
  }));
}

export function classifyVisualPair(pair: VisualCapturePair): VisualPairDifference {
  if (pair.stability === 'unstable') return 'uncertain';
  if (pair.previousStateUnavailable) return 'unknown';
  if (pair.base.width !== pair.head.width || pair.base.height !== pair.head.height)
    return 'changed';
  if (pair.pixelDiffRatio == null) return 'unknown';
  return pair.pixelDiffRatio === 0 ? 'unchanged' : 'changed';
}

export function preferredVisualPair(pairs: VisualCapturePair[]) {
  const observed = pairs.filter((item) => item.provenance.kind === 'observed');
  return (
    observed.find((item) => classifyVisualPair(item) === 'changed') ??
    observed.find((item) => classifyVisualPair(item) === 'unknown') ??
    observed[0] ??
    pairs[0]
  );
}

export function currentVisualPair(pair: VisualCapturePair, baseTree: string, headTree: string) {
  return (
    pair.baseTree === baseTree &&
    (pair.reusedFrom?.forTree ?? pair.headTree) === headTree &&
    pair.provenance.kind === 'observed' &&
    pair.provenance.tree === pair.headTree &&
    pair.base.provenance.kind === 'observed' &&
    pair.base.provenance.tree === pair.baseTree &&
    pair.head.provenance.kind === 'observed' &&
    pair.head.provenance.tree === pair.headTree
  );
}

export function briefVisualBlock({ visualCompare, baseTree, headTree }: ProofBriefView) {
  const pairs = visualCompare.pairs.filter(
    (pair) => !pair.reusedFrom || currentVisualPair(pair, baseTree, headTree),
  );
  return pairs.length === visualCompare.pairs.length ? visualCompare : { ...visualCompare, pairs };
}

export function runCaptures({ captures, changes }: RunResultBundle) {
  return captures.filter(
    (pair) =>
      !pair.reusedFrom ||
      (changes.kind === 'snapshot' && currentVisualPair(pair, changes.from, changes.to)),
  );
}

export function visualFocus(brief: ProofBriefView) {
  const block = briefVisualBlock(brief);
  const source = brief.autoCapture?.routeSource;
  const current = block.pairs.filter((pair) =>
    currentVisualPair(pair, brief.baseTree, brief.headTree),
  );
  const preferred = preferredVisualPair(current);
  const difference = preferred && classifyVisualPair(preferred);
  const secondary = difference === 'unchanged' || difference === 'uncertain';
  return {
    block,
    preferred,
    featured: difference === 'changed' || difference === 'unknown',
    unchanged: secondary && current.some((pair) => classifyVisualPair(pair) === 'unchanged'),
    related:
      secondary &&
      !brief.autoCapture?.needsRoutePrompt &&
      current.some(
        (pair) =>
          (pair.relatedScreen || pair.screen) &&
          (!source || pair.routeSource === source) &&
          classifyVisualPair(pair) === 'unchanged',
      ),
    uncertain: secondary && current.some((pair) => classifyVisualPair(pair) === 'uncertain'),
  };
}
