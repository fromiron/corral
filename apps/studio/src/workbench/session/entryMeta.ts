import type {
  DirectiveView,
  RunProjection,
  SessionEntry,
  SessionEntryDismissal,
} from '@corral/core';
import { deliveryState } from '@corral/react';

// What a sent message's meta line says became of it (features/composer-flow.md "보낸 메시지의
// 메타 줄"). Everything here is read from the run's own record and the session's entries.

/** A run's record as far as a meta line reads it. */
export interface RunRecord {
  projection: RunProjection;
}

/** An instruction's directive with the record it lives in. */
export interface SteerRecord extends RunRecord {
  directive: DirectiveView;
}

export type SteerMeta =
  /** Not read yet: the line holds its place and says nothing. */
  | { kind: 'unread' }
  | { kind: 'waiting' }
  | { kind: 'afterDecision' }
  | { kind: 'delivering' }
  | { kind: 'read' }
  | { kind: 'interrupted' }
  | { kind: 'carriedWaiting' }
  | { kind: 'carriedStarted' }
  /** Carried over, and the request it became did not start: that request's refusal is shown. */
  | { kind: 'carriedRefused'; carried: SessionEntry }
  | { kind: 'notDelivered' }
  | { kind: 'unknown' };

/** The meta line of an instruction (a join or an interrupt). */
export function steerMeta(
  record: SteerRecord | null,
  carried: SessionEntry | undefined,
  /**
   * What the directive was before this view watched it expire, while the session has not been
   * read since (features/composer-flow.md): the line keeps saying that until it has.
   */
  heldAs?: DirectiveView['status'],
): SteerMeta {
  if (!record) return { kind: 'unread' };
  const { directive, projection } = record;
  const state = deliveryState(projection, directive);
  if (state !== 'ended') return { kind: state };
  switch (directive.status) {
    case 'expired':
      // Whether it was carried is the session's word alone.
      if (carried) {
        if (carried.state === 'queued') return { kind: 'carriedWaiting' };
        if (carried.state === 'refused') return { kind: 'carriedRefused', carried };
        // Taken out of the queue, or back into the box to edit: it went nowhere.
        if (carried.state === 'dismissed') return { kind: 'notDelivered' };
        return { kind: 'carriedStarted' };
      }
      if (heldAs && heldAs !== 'expired')
        return steerMeta({ ...record, directive: { ...directive, status: heldAs } }, undefined);
      return { kind: 'notDelivered' };
    default:
      return { kind: 'notDelivered' };
  }
}

/** What kind of message it was, when it was more than a plain request or an instruction. */
export function entryKind(
  entry: Pick<SessionEntry, 'intent' | 'commandId'>,
): 'scheduled' | 'explain' | null {
  // A next request waiting in the queue is a request like any other, not a kind of message.
  if (entry.commandId?.startsWith('scheduled_')) return 'scheduled';
  return entry.intent === 'explain' ? 'explain' : null;
}

/** Whether an entry is an item of the conversation (the queue and removed ones are not). */
export const inConversation = (entry: Pick<SessionEntry, 'state'>) =>
  entry.state !== 'queued' && entry.state !== 'dismissed';

/** How each entry is drawn in the conversation. */
export interface EntryPlacement {
  /** A carried request right under its source instruction: its run row alone. */
  runOnly: Set<string>;
  /** A source instruction's carried request, by the instruction's entry id, in any state. */
  carriedOf: Map<string, SessionEntry>;
  /** Source instructions whose carried request is right under them: they take its actions. */
  carriesActions: Set<string>;
  /** An item drawn as nothing (a carried request that did not start, under its source). */
  emptyFor: Map<string, string>;
  /** Carried requests whose source message is in the conversation, which says it was carried. */
  sourced: Set<string>;
  readWithin: Map<string, SessionEntry[]>;
  resendDropped: Map<string, SessionEntryDismissal>;
  superseded: Set<string>;
  failedStarts: Map<string, SessionEntry[]>;
}

/**
 * A carried request is drawn once (features/composer-flow.md): when the instruction it was
 * carried from is the item right above it, that message stays and the request adds only its
 * run row. With its source elsewhere (another item between, or none in the conversation) it
 * draws its own message. `directiveOf` gives an instruction's directive, `undefined` while its
 * record is unread; a carried request right under an unread instruction is taken to be its,
 * the usual case, so its message does not appear and then go.
 */
export function placeEntries(
  entries: readonly SessionEntry[],
  directiveOf: (entry: SessionEntry) => DirectiveView | null | undefined,
): EntryPlacement {
  const placement: EntryPlacement = {
    runOnly: new Set(),
    carriedOf: new Map(),
    carriesActions: new Set(),
    emptyFor: new Map(),
    sourced: new Set(),
    readWithin: new Map(),
    resendDropped: new Map(),
    superseded: new Set(),
    failedStarts: new Map(),
  };
  for (const entry of entries)
    if (entry.resend && entry.state === 'dismissed' && entry.dismissal)
      placement.resendDropped.set(entry.resend.of, entry.dismissal);
  const steers = entries.filter((entry) => entry.intent === 'steer' && entry.state !== 'dismissed');
  const carries = entries.some((entry) => entry.carriedFrom);
  const byDirective = new Map<string, SessionEntry>();
  const requests = new Map(
    entries.flatMap((entry) =>
      entry.intent !== 'steer' && entry.runId && inConversation(entry)
        ? [[entry.runId, entry.entryId] as const]
        : [],
    ),
  );
  for (const steer of steers) {
    const request = steer.runId ? requests.get(steer.runId) : undefined;
    const directive = directiveOf(steer);
    if (carries && directive && !byDirective.has(directive.directiveId))
      byDirective.set(directive.directiveId, steer);
    if (!steer.runId || !request || !inConversation(steer)) continue;
    const interrupting =
      directive?.delivery === 'interrupt' &&
      (directive.status === 'accepted' ||
        directive.status === 'queued' ||
        directive.status === 'attached_to_request');
    if (directive === undefined ? carries : directive?.status !== 'delivered' && !interrupting)
      continue;
    const within = placement.readWithin.get(steer.runId);
    if (within) within.push(steer);
    else placement.readWithin.set(steer.runId, [steer]);
    placement.runOnly.add(steer.entryId);
    placement.emptyFor.set(steer.entryId, request);
  }
  const shown = entries.filter(
    (entry) => inConversation(entry) && !placement.emptyFor.has(entry.entryId),
  );
  const started = (entry: SessionEntry) =>
    (entry.intent === 'next' || entry.intent === 'queue') && entry.runId != null;
  let previous: SessionEntry | undefined;
  for (const entry of shown) {
    if (!started(entry)) continue;
    if (previous) placement.superseded.add(previous.entryId);
    previous = entry;
  }
  const positions = carries ? new Map(shown.map((entry, at) => [entry, at])) : null;
  const unread = carries
    ? shown.findIndex((item) => item.intent === 'steer' && item.runId != null && !directiveOf(item))
    : -1;
  for (const entry of entries) {
    if (!entry.carriedFrom || !positions) continue;
    const source = byDirective.get(entry.carriedFrom);
    if (source) placement.carriedOf.set(source.entryId, entry);
    const at = positions.get(entry);
    if (at === undefined) continue;
    // Its source is here; or, while an instruction before it is unread, taken to be.
    if (source ? positions.has(source) : unread >= 0 && unread < at)
      placement.sourced.add(entry.entryId);
    const above = shown[at - 1];
    const under =
      above !== undefined &&
      (source
        ? above === source
        : above.intent === 'steer' && above.runId != null && directiveOf(above) === undefined);
    if (!under) continue;
    placement.runOnly.add(entry.entryId);
    placement.carriesActions.add(above.entryId);
    if (!entry.runId) placement.emptyFor.set(entry.entryId, above.entryId);
  }
  let tries: SessionEntry[] = [];
  shown.forEach((entry, at) => {
    const next = shown[at + 1];
    if (neverStarted(entry) && next && next.intent !== 'steer' && next.text === entry.text) {
      tries.push(entry);
      return;
    }
    for (const earlier of tries) {
      placement.runOnly.add(earlier.entryId);
      placement.emptyFor.set(earlier.entryId, entry.entryId);
    }
    if (tries.length) placement.failedStarts.set(entry.entryId, tries);
    tries = [];
  });
  return placement;
}

const neverStarted = (entry: SessionEntry) =>
  entry.state === 'refused' && !entry.runId && !entry.carriedFrom && entry.intent !== 'steer';
