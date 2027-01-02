import type {
  ProofBriefView,
  RunResultBundle,
  VisualCapturePair,
  VisualCompareBlock,
} from '@corral/contracts';

export type VisualPairDifference = 'changed' | 'unchanged' | 'uncertain' | 'unknown';

type Scenario = Pick<VisualCapturePair, 'scenarioId' | 'private' | 'route' | 'screen'>;

export function visualScenarioKey({ scenarioId, screen, route, private: signedIn }: Scenario) {
  return JSON.stringify([
    scenarioId,
    Boolean(signedIn),
    screen?.route ?? route,
    screen?.actions ?? [],
  ]);
}

export function viewportLabel(view: VisualCapturePair['viewport']) {
  return `${view.label} · ${view.width}×${view.height}`;
}

export function visualScenarios(block: VisualCompareBlock, configured: readonly Scenario[]) {
  const groups = Map.groupBy(block.pairs, visualScenarioKey);
  const slots = new Map<string, Scenario>();
  for (const [key, [first]] of groups) {
    if (first) slots.set(key, first);
  }
  for (const item of block.scenarioStatuses ?? []) {
    if (
      !block.pairs.some(
        (pair) => pair.scenarioId === item.scenarioId && pair.private === item.private,
      )
    )
      slots.set(visualScenarioKey(item), item);
  }
  const captured = [...block.pairs, ...(block.scenarioStatuses ?? [])];
  for (const item of configured) {
    if (!captured.some((other) => other.scenarioId === item.scenarioId))
      slots.set(visualScenarioKey(item), item);
  }
  return [...slots].map(([key, item]) => ({
    key,
    scenarioId: item.scenarioId,
    private: Boolean(item.private),
    mixed: captured.some(
      (other) => other.scenarioId === item.scenarioId && other.private !== item.private,
    ),
    pairs: groups.get(key) ?? [],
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
  const current = observed.filter((item) => !item.reusedFrom);
  const candidates = current.length ? current : observed;
  return (
    candidates.find((item) => classifyVisualPair(item) === 'changed') ??
    candidates.find((item) => classifyVisualPair(item) === 'unknown') ??
    candidates[0] ??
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

type MissedScreens = NonNullable<NonNullable<ProofBriefView['autoCapture']>['missedScreens']>;

function showsProposedState(pair: VisualCapturePair, missed: MissedScreens) {
  const { screen } = pair;
  if (!screen) return false;
  const separate =
    screen.files.length &&
    missed.every(({ files }) => files.length && !files.some((file) => screen.files.includes(file)));
  if (separate) return pair.routeSource !== 'agent_retry';
  return !missed.some(
    ({ route, actions }) =>
      actions?.length &&
      !screen.actions?.length &&
      (route === screen.route || pair.routeSource === 'agent_retry'),
  );
}

type ReferenceImage = NonNullable<ProofBriefView['referenceImages']>[number];

function singleScreens({ referenceImages = [], headTree }: ProofBriefView) {
  const current = referenceImages.filter(({ tree }) => !tree || tree === headTree);
  const kind = (['head_only', 'live_preview'] as const).find((value) =>
    current.some((image) => image.kind === value),
  );
  if (!kind) return [];
  const newest = new Map<string, ReferenceImage>();
  for (const image of current) {
    const key = JSON.stringify([image.route, image.focus, image.width, image.height]);
    if (image.kind === kind && !newest.has(key)) newest.set(key, image);
  }
  return [...newest.values()];
}

export function visualFocus(brief: ProofBriefView) {
  const block = briefVisualBlock(brief);
  const source = brief.autoCapture?.routeSource;
  const verified = block.pairs.filter((pair) =>
    currentVisualPair(pair, brief.baseTree, brief.headTree),
  );
  const missed = brief.autoCapture?.missedScreens ?? [];
  const relevant = verified.filter((pair) => !missed.length || showsProposedState(pair, missed));
  const current = relevant.filter((pair) => !pair.reusedFrom);
  const fresh = current.filter(
    (pair) => classifyVisualPair(pair) === 'changed' || pair.previousStateUnavailable,
  );
  const changed = relevant.filter((pair) => classifyVisualPair(pair) === 'changed');
  const lead = preferredVisualPair(fresh.length ? fresh : changed.length ? changed : relevant);
  const preferred = lead ?? preferredVisualPair(verified);
  const difference = lead && classifyVisualPair(lead);
  const secondary =
    difference === 'unchanged' || difference === 'uncertain' || (!lead && !!preferred);
  const featured = difference === 'changed' || difference === 'unknown';
  const singles = featured ? [] : singleScreens(brief);
  return {
    block,
    preferred,
    featured,
    singles,
    references: brief.referenceImages?.filter((image) => !singles.includes(image)),
    secondary,
    otherState: !lead && !!preferred,
    unchanged:
      secondary &&
      !missed.length &&
      current.some((pair) => classifyVisualPair(pair) === 'unchanged'),
    related:
      secondary &&
      !missed.length &&
      !brief.autoCapture?.needsRoutePrompt &&
      current.some(
        (pair) =>
          (pair.relatedScreen || pair.screen) &&
          (!source || pair.routeSource === source) &&
          classifyVisualPair(pair) === 'unchanged',
      ),
    uncertain:
      secondary &&
      !missed.length &&
      current.some((pair) => classifyVisualPair(pair) === 'uncertain'),
  };
}
