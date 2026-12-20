import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { forgetOnReset } from './viewMemory.ts';

const LIMIT = 200;
const OVERVIEW = 'summary';
const views = new Map<string, string>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const RunTabShownContext = createContext<string | null>(null);

const chatRunLabels = new Map<HTMLElement, string>();

export function useChatRunLabelRef(
  anchor: RefObject<HTMLDivElement | null>,
  visible: ReadonlySet<string>,
  barTarget: string | undefined,
) {
  const beside = useContext(RunTabShownContext);
  const target = `run:${beside}`;
  const named = visible.has(target) || barTarget === target ? beside : null;
  return useCallback(
    (node: HTMLDivElement | null) => {
      anchor.current = node;
      if (!node || !named) return;
      chatRunLabels.set(node, named);
      for (const listener of listeners) listener();
      return () => {
        anchor.current = null;
        chatRunLabels.delete(node);
        for (const listener of listeners) listener();
      };
    },
    [anchor, named],
  );
}

export function useRunNamedInChat(runId: string) {
  return useSyncExternalStore(
    subscribe,
    () => [...chatRunLabels.values()].includes(runId),
    () => false,
  );
}

export function shownRunView(runId: string): string | null {
  return views.get(runId) ?? null;
}

export function showRunView(runId: string, view: string) {
  if (views.get(runId) === view) return;
  views.delete(runId);
  views.set(runId, view);
  while (views.size > LIMIT) {
    const oldest = views.keys().next().value;
    if (oldest === undefined) break;
    views.delete(oldest);
  }
  for (const listener of listeners) listener();
}

export function forgetRunView(runId: string) {
  if (!views.delete(runId)) return;
  for (const listener of listeners) listener();
}

export function useOverviewShownBeside(runId: string): boolean {
  const shown = useContext(RunTabShownContext);
  const read = () => views.get(runId) ?? null;
  const view = useSyncExternalStore(subscribe, read, read);
  return shown === runId && view === OVERVIEW;
}

type StepDetail = { runId: string; executionId: string; detail: string; visible: boolean };
const stepDetails = new Map<Element, StepDetail>();
let detailObserver: IntersectionObserver | undefined;

function measureStepDetails(entries: IntersectionObserverEntry[]) {
  let changed = false;
  for (const entry of entries) {
    const step = stepDetails.get(entry.target);
    if (!step) continue;
    const visible =
      entry.target.isConnected &&
      entry.isIntersecting &&
      entry.intersectionRatio === 1 &&
      entry.intersectionRect.width > 0 &&
      entry.intersectionRect.height > 0;
    if (step.visible === visible) continue;
    step.visible = visible;
    changed = true;
  }
  if (changed) for (const listener of listeners) listener();
}

function clearStepDetails() {
  detailObserver?.disconnect();
  detailObserver = undefined;
  stepDetails.clear();
}

export function observeSnapshotDetail(
  node: HTMLElement,
  runId: string,
  executionId: string,
  detail: string,
  live: boolean,
) {
  if (!live || typeof IntersectionObserver === 'undefined') return;
  const step = { runId, executionId, detail, visible: false };
  stepDetails.set(node, step);
  detailObserver ??= new IntersectionObserver(measureStepDetails, { threshold: 1 });
  detailObserver.observe(node);
  return () => {
    if (stepDetails.get(node) !== step) return;
    detailObserver?.unobserve(node);
    stepDetails.delete(node);
    if (!stepDetails.size) clearStepDetails();
    if (step.visible) for (const listener of listeners) listener();
  };
}

export function useSnapshotDetails(runId: string | null) {
  const shown = useContext(RunTabShownContext);
  const read = () =>
    !runId || shown !== runId
      ? ''
      : [...stepDetails.values()]
          .filter((step) => step.visible && step.runId === runId)
          .map((step) => JSON.stringify([step.executionId, step.detail]))
          .join('\n');
  const value = useSyncExternalStore(subscribe, read, () => '');
  return useMemo(() => new Set(value ? value.split('\n') : []), [value]);
}

forgetOnReset(() => {
  views.clear();
  chatRunLabels.clear();
  clearStepDetails();
});
