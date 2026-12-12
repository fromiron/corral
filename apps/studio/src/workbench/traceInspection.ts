import type { ChangeSetView } from '@corral/client';
import { CompareReturnEnvelope } from '@corral/contracts';
import type { ComparisonView } from '@corral/react/components';
import type { MouseEvent } from 'react';
import { z } from 'zod';
import type { CompareSearch } from '../compareEntry.ts';
import { forgetOnReset } from './viewMemory.ts';

export function comparisonReturn(value: unknown): { compare?: CompareReturnEnvelope } {
  if (!value) return {};
  const parsed = CompareReturnEnvelope.safeParse(value);
  if (!parsed.success) return {};
  const compare = parsed.data;
  return (compare.originSessionId && compare.groupId) || (compare.sourceRunIds?.length ?? 0) >= 2
    ? { compare }
    : {};
}

export function comparisonDestination(compare: CompareReturnEnvelope): CompareSearch {
  return {
    ...(compare.originSessionId ? { session: compare.originSessionId } : {}),
    ...(compare.groupId
      ? { group: compare.groupId }
      : compare.sourceRunIds
        ? { runs: compare.sourceRunIds.join(',') }
        : {}),
    compare,
  };
}

export const sameTabClick = (event: MouseEvent) =>
  event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

export function attributedPaths(changes: ChangeSetView): string[] {
  if (changes.unavailable || changes.callEvidence?.kind !== 'file_operation') return [];
  return changes.callEvidence.paths;
}

type RouterEntry = import('@tanstack/react-router').ParsedLocation['state'];
type Entry = {
  key?: string;
  __TSR_key?: string;
  __TSR_index?: number;
  corralInspectionFrom?: string;
  corralComparisonOpen?: { source: string; ids: string[] };
};
const point = z.tuple([z.number(), z.number()]);
type Point = z.infer<typeof point>;
const tripRecord = z.object({
  target: z.string(),
  origin: z.int().nonnegative(),
  anchor: z.string(),
  scroll: z.array(point),
  traceScroll: point.nullable(),
  compare: CompareReturnEnvelope.optional(),
  visited: z.boolean(),
});
type Trip = z.infer<typeof tripRecord>;

const JOURNAL = 'corral:inspection-trips:v1';
function storedTrips(): [string, Trip][] {
  try {
    const raw = sessionStorage.getItem(JOURNAL);
    const checked =
      raw &&
      z
        .array(z.tuple([z.string(), tripRecord]))
        .max(64)
        .safeParse(JSON.parse(raw));
    return checked && checked.success ? checked.data : [];
  } catch {
    return [];
  }
}
const visits = new Map(storedTrips());
function saveVisits() {
  try {
    sessionStorage.setItem(JOURNAL, JSON.stringify([...visits]));
  } catch {}
}
forgetOnReset(() => {
  visits.clear();
  saveVisits();
});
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
  compare?: CompareReturnEnvelope,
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
  saveVisits();
}

export function compareInspectionLink(
  target: string,
  anchor: string,
  compare: CompareReturnEnvelope,
) {
  return {
    state: inspectionLinkState,
    ref: (el: HTMLAnchorElement | null) => restoreInspection(anchor, el),
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (sameTabClick(event)) rememberInspection(target, anchor, event.currentTarget, compare);
    },
  };
}

export function returnFromInspection(target: string, compare?: CompareReturnEnvelope) {
  const { corralInspectionFrom: key, __TSR_index: index } = entry();
  const trip = key && visits.get(key);
  if (!trip || trip.target !== target || typeof index !== 'number' || index <= trip.origin)
    return null;
  if (
    compare &&
    (!trip.compare ||
      JSON.stringify(comparisonDestination(compare)) !==
        JSON.stringify(comparisonDestination(trip.compare)))
  )
    return null;
  return {
    arrived: (button: HTMLElement | null) => {
      if (button && !trip.visited) {
        trip.visited = true;
        saveVisits();
      }
    },
    back: () => window.history.go(trip.origin - index),
  };
}

export function comparedView(envelope?: CompareReturnEnvelope): ComparisonView {
  const expansion = entry().corralComparisonOpen;
  const open =
    envelope && expansion?.source === comparisonSource(envelope) && Array.isArray(expansion.ids)
      ? expansion.ids.filter((id) => typeof id === 'string')
      : [];
  return envelope
    ? {
        picked: envelope.pickedRunIds,
        diff: envelope.diffMode,
        table: {
          query: envelope.filterQuery,
          open,
        },
      }
    : { picked: [], diff: false };
}

export const comparisonSource = (compare: CompareReturnEnvelope) =>
  JSON.stringify([compare.originSessionId, compare.groupId, compare.sourceRunIds]);

export function restoreInspection(anchor: string, el: HTMLElement | null) {
  if (!el) return;
  const key = keyOf(entry());
  const trip = visits.get(key);
  if (!trip?.visited || trip.anchor !== anchor || !el.getClientRects().length) return;
  requestAnimationFrame(() => {
    if (!el.isConnected || !el.getClientRects().length || !trip.visited || keyOf(entry()) !== key)
      return;
    trip.visited = false;
    saveVisits();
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
