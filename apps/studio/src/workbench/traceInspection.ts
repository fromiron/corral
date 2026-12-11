import type { ChangeSetView } from '@corral/client';
import { forgetOnReset } from './viewMemory.ts';

export function attributedPaths(changes: ChangeSetView): string[] {
  if (changes.unavailable) return [];
  return [
    ...new Set([
      ...changes.files
        .filter((file) => file.provenance === 'managed_agent')
        .map((file) => file.path),
      ...(changes.hashOnly ?? [])
        .filter((file) => file.beforeHash !== file.afterHash)
        .map((file) => file.path),
    ]),
  ];
}

type RouterEntry = import('@tanstack/react-router').ParsedLocation['state'];
type Entry = {
  key?: string;
  __TSR_key?: string;
  __TSR_index?: number;
  corralInspectionFrom?: string;
};
type Point = readonly [number, number];
export type ComparedView = { picked: readonly string[]; diff: boolean };
type Trip = {
  target: string;
  origin: number;
  anchor: string;
  scroll: Point[];
  traceScroll: Point | null;
  compare?: ComparedView;
  visited: boolean;
};

const visits = new Map<string, Trip>();
forgetOnReset(() => visits.clear());
const entry = (): Entry => (typeof window !== 'undefined' && window.history.state) || {};
const keyOf = (state: Entry) => state.__TSR_key ?? state.key ?? '';
export const inspectionTarget = (...ids: string[]) => JSON.stringify(ids);
export const inspectionLinkState = (
  previous: RouterEntry,
): RouterEntry & { corralInspectionFrom: string } => ({
  __TSR_index: previous.__TSR_index,
  corralInspectionFrom: keyOf(previous),
});

function scrollers(element: HTMLElement): HTMLElement[] {
  const scrollers: HTMLElement[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (/(auto|scroll)/.test(overflowY + overflowX) || parent === document.scrollingElement)
      scrollers.push(parent);
  }
  return scrollers;
}

const position = (el: HTMLElement): Point => [el.scrollLeft, el.scrollTop];
const summaryOf = (el: HTMLElement) =>
  el
    .closest('[data-testid="run-monitor"]')
    ?.querySelector<HTMLElement>('[data-run-workspace-view="summary"]');

export function rememberInspection(
  target: string,
  anchor: string,
  el: HTMLElement,
  compare?: ComparedView,
) {
  const state = entry();
  const key = keyOf(state);
  if (!key || typeof state.__TSR_index !== 'number') return;
  const summary = summaryOf(el);
  visits.delete(key);
  const oldest = visits.keys().next().value;
  if (visits.size >= 64 && oldest) visits.delete(oldest);
  visits.set(key, {
    target,
    origin: state.__TSR_index,
    anchor,
    scroll: scrollers(el).map(position),
    traceScroll: summary ? position(summary) : null,
    ...(compare ? { compare } : {}),
    visited: false,
  });
}

export function returnFromInspection(target: string) {
  const { corralInspectionFrom: key, __TSR_index: index } = entry();
  const trip = key && visits.get(key);
  if (!trip || trip.target !== target || typeof index !== 'number' || index <= trip.origin)
    return null;
  return {
    arrived: (button: HTMLElement | null) => {
      if (button) trip.visited = true;
    },
    back: () => window.history.go(trip.origin - index),
  };
}

export function comparedView(): ComparedView | undefined {
  return visits.get(keyOf(entry()))?.compare;
}

export function restoreInspection(anchor: string, el: HTMLElement | null) {
  if (!el) return;
  const key = keyOf(entry());
  const trip = visits.get(key);
  if (!trip?.visited || trip.anchor !== anchor || !el.getClientRects().length) return;
  requestAnimationFrame(() => {
    if (!el.isConnected || !el.getClientRects().length || !trip.visited || keyOf(entry()) !== key)
      return;
    trip.visited = false;
    el.focus({ preventScroll: true });
    scrollers(el).forEach((parent, i) => {
      const p = trip.scroll[i];
      if (p) {
        parent.scrollLeft = p[0];
        parent.scrollTop = p[1];
      }
    });
    const summary = summaryOf(el);
    if (summary && trip.traceScroll) {
      summary.scrollLeft = trip.traceScroll[0];
      summary.scrollTop = trip.traceScroll[1];
    }
  });
}
