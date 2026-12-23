import type { NeedsYouItem } from '@corral/contracts';

// The column of Needs you: its keys and its order (docs/specs/features/inbox.md).

export interface InboxEntry {
  key: string;
  item: NeedsYouItem;
}

/**
 * Keys carry project, kind, session, run and terminal, so a refresh can never point one place at
 * another run. Repeats are told apart by their order.
 */
export function inboxEntries(items: readonly NeedsYouItem[]): InboxEntry[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const identity = JSON.stringify([
      item.projectId,
      item.kind,
      item.sessionId,
      item.runId,
      item.terminalId ?? null,
    ]);
    const repeat = seen.get(identity) ?? 0;
    seen.set(identity, repeat + 1);
    return { key: `${identity}#${repeat}`, item };
  });
}

export interface InboxPlace extends InboxEntry {
  gone: boolean;
}

const longestWaitingFirst = (a: InboxEntry, b: InboxEntry) => {
  const [one, other] = [a.item.since, b.item.since];
  if (one === other) return 0;
  if (!one) return 1;
  if (!other) return -1;
  return one < other ? -1 : 1;
};

/** Nothing already on screen changes places: what leaves folds where it is, what comes goes last. */
export function settlePlaces(
  previous: readonly InboxPlace[],
  listed: readonly InboxEntry[],
): InboxPlace[] {
  const now = new Map(listed.map((entry) => [entry.key, entry]));
  const kept = previous.flatMap((place): InboxPlace[] => {
    const entry = now.get(place.key);
    if (!entry) return [{ ...place, gone: true }];
    return place.gone ? [] : [{ ...entry, gone: false }];
  });
  const placed = new Set(kept.map((place) => place.key));
  const arrived = listed.filter((entry) => !placed.has(entry.key)).sort(longestWaitingFirst);
  return [...kept, ...arrived.map((entry) => ({ ...entry, gone: false }))];
}

export const OPEN_AT_ONCE = 3;

/** The runs answered on screen: the first few that wait, and the one the person unfolded. */
export function openPlaces(places: readonly InboxPlace[], unfolded: string | null): Set<string> {
  const decisions = places.filter(
    (place) => !place.gone && place.item.kind === 'decision' && place.item.runId !== null,
  );
  return new Set(
    decisions
      .filter((place, index) => index < OPEN_AT_ONCE || place.key === unfolded)
      .map((place) => place.key),
  );
}
