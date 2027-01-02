import {
  canonicalJson,
  isStorybookCaptureRoute,
  type ScreenProposal,
  type VisualScenarioConfig,
} from '@corral/contracts';
import type { Plan } from './auto-queue.ts';
import type { ScreenObservation, Stability } from './browser.ts';
import { screenPath } from './capture-options.ts';
import { CaptureFailure } from './pair-capture.ts';
import { matchesRoute } from './route-discovery.ts';
import type { MissedScreen } from './screen-search.ts';
import { checkedFrames, type Frame } from './visual-snapshots.ts';

type State = {
  [K in 'route' | 'actions' | 'ready' | 'focusTarget']?: ScreenProposal[K] | undefined;
};
const screenKey = ({ route, actions, ready, focusTarget }: State) =>
  canonicalJson({
    route,
    actions: actions ?? [],
    ready: ready ?? null,
    focusTarget: focusTarget ?? null,
  });
export const sameState = (a: State, b: State) => screenKey(a) === screenKey(b);
export function sameProposals(a: ScreenProposal[] | undefined, b: ScreenProposal[]) {
  return a?.length === b.length && a.every((screen, i) => screenKey(screen) === screenKey(b[i]!));
}

export function compatibleScreens(plan: Plan, proposals: ScreenProposal[]) {
  const unique = new Map<string, ScreenProposal>();
  for (const screen of proposals) {
    if (Boolean(plan.storybook) !== isStorybookCaptureRoute(screen.route)) continue;
    unique.set(screenKey(screen), screen);
  }
  return unique.size ? [...unique.values()] : undefined;
}

type Missed = NonNullable<Plan['missedScreens']>[number];
type Captured = { screen?: ScreenProposal | undefined; ordinal: number };

export function screenState({ route, actions, ready, focus, focusTarget }: ScreenProposal) {
  return {
    route,
    ...(actions?.length ? { actions } : {}),
    ...(ready ? { ready } : {}),
    ...(focusTarget ? { focusTarget } : {}),
    focus,
  };
}

export function recovers(intended: ScreenProposal, replacement: ScreenProposal) {
  if (intended.actions?.length && !replacement.actions?.length) return false;
  return (
    !intended.files.length ||
    !replacement.files.length ||
    intended.files.some((file) => replacement.files.includes(file))
  );
}

export function missedStates(
  intended: ScreenProposal[],
  misses: ReadonlyMap<ScreenProposal, MissedScreen>,
  replacements: ReadonlyMap<ScreenProposal, ScreenProposal>,
  captured: Captured[],
  viewports: readonly string[],
) {
  const reached = (screen: ScreenProposal | undefined) =>
    screen && misses.get(screen)?.reason !== 'identical'
      ? captured.filter((item) => item.screen === screen).map(({ ordinal }) => ordinal)
      : [];
  return intended.flatMap((screen) => {
    const replacement = replacements.get(screen);
    const done = new Set([...reached(screen), ...reached(replacement)]);
    const open = viewports.filter((_, ordinal) => !done.has(ordinal));
    if (!open.length) return [];
    const miss = (replacement && misses.get(replacement)) ?? misses.get(screen);
    const entry: Missed = {
      ...screenState(screen),
      files: screen.files.slice(0, 8),
      ...(miss ? { reason: miss.reason } : {}),
      ...(done.size ? { viewports: [...new Set(open)] } : {}),
      ...(miss?.previousOnly ? { previousOnly: true } : {}),
    };
    return [{ entry, bytes: miss?.bytes }];
  });
}

export function unselected(
  plan: Plan,
  observed: string[],
  proposals: ScreenProposal[],
  failed: string[] = [],
) {
  const claimed = new Set(proposals.flatMap((screen) => screen.files));
  const pathFor = (route: string) =>
    plan.definition.source === 'static' && route === '/'
      ? '/index.html'
      : screenPath(route).replace(/\/$/, '') || '/';
  const paths = observed.map(pathFor);
  const reported = new Set(plan.missedScreens?.map(({ route }) => pathFor(route)));
  const missing = new Set(
    failed.filter((route) => !paths.includes(pathFor(route)) && !reported.has(pathFor(route))),
  );
  const literalRoutes = new Set(
    plan.inventory?.flatMap(({ route }) => (route ? [pathFor(route)] : [])),
  );
  const dynamicPaths = paths.filter((path) => !literalRoutes.has(path));
  const details: NonNullable<Plan['unselectedDetails']> = [];
  for (const { name, file, route, pattern } of plan.inventory ?? []) {
    if (
      route
        ? paths.includes(pathFor(route)) || reported.has(pathFor(route))
        : pattern && dynamicPaths.some((path) => matchesRoute([new RegExp(pattern)], path, false))
    )
      continue;
    details.push({
      name,
      reason: missing.has(name) ? 'failed' : route || pattern ? 'not_captured' : 'not_verified',
      ...(claimed.has(file) ? { claimed: true } : {}),
    });
  }
  plan.unselectedDetails = details.slice(0, 256);
  plan.unselectedScreens = details.slice(0, 32).map((item) => item.name);
}

export function observedFrames(
  scenario: VisualScenarioConfig,
  bytes: Buffer[],
  stability: Stability[],
  blocked: number[],
  observations: ScreenObservation[],
  indices: number[],
  previous: boolean,
) {
  if ([bytes, observations, stability, blocked].some((items) => items.length !== indices.length))
    throw new CaptureFailure('fixture_mismatch');
  const frames: Frame[] = [];
  const failed = new Map<number, NonNullable<ScreenObservation['failure']>>();
  const variants = scenario.viewports.flatMap((viewport) =>
    scenario.themes.map((theme) => ({ viewport, theme })),
  );
  for (const [i, index] of indices.entries()) {
    const { failure, blockedWriteRequests, readyOnlyAfter } = observations[i]!;
    if (
      failure &&
      !(previous && failure === 'missing' && stability[i] === 'stable' && bytes[i]?.length)
    ) {
      failed.set(index, failure);
      continue;
    }
    const { viewport, theme } = variants[index % variants.length]!;
    const [frame] = checkedFrames(
      { ...scenario, viewports: [viewport], themes: [theme] },
      [bytes[i]!],
      [stability[i]!],
      [blocked[i]!],
    );
    frames.push({
      ...frame!,
      focusRegion: observations[i]!.focusBox,
      blockedWriteRequests,
      stopped: failure === 'missing',
      ...(previous && !failure && stability[i] === 'stable' && readyOnlyAfter
        ? { readyOnlyAfter: true }
        : {}),
    });
  }
  return { frames, failed };
}
