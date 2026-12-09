import type { InboxItemView } from '@corral/client';
import type { RunCompletionFact, RunNotificationMode } from '@corral/contracts';
import { redactPortableText } from '@corral/core';

export type NotificationTarget = Pick<
  InboxItemView,
  'kind' | 'sessionId' | 'runId' | 'terminalId' | 'executionId'
>;
export type CompletionTarget = Pick<RunCompletionFact, 'sessionId' | 'runId'> & {
  kind: 'completion';
};
export type DesktopNotificationTarget = NotificationTarget | CompletionTarget;

const key = (item: NotificationTarget) =>
  JSON.stringify([item.kind, item.sessionId, item.runId, item.terminalId, item.executionId]);

export function inboxNotificationTargets(
  items: readonly InboxItemView[],
  previous: readonly NotificationTarget[] = [],
): NotificationTarget[] {
  const seen = new Set(previous.map(key));
  return items.flatMap(({ kind, sessionId, runId, terminalId, executionId }) => {
    const target = {
      kind,
      sessionId,
      runId,
      ...(kind === 'uncertain_terminal' && terminalId ? { terminalId } : {}),
      ...(kind === 'advice' && executionId ? { executionId } : {}),
    };
    if (seen.has(key(target))) return [];
    seen.add(key(target));
    return [target];
  });
}

/**
 * The exact screen an inbox item opens: its run's response area, the session's review (a failed
 * check: that review's Checks), its queue, the terminal's own controls or, for an advice, its
 * run's record on the execution row it was for. Desktop notifications and Needs you share it.
 */
export type InboxDestination =
  | {
      to: '/sessions/$sessionId';
      params: { sessionId: string };
      search: {
        panel?: 'run' | 'terminal' | 'checks' | 'changes';
        view?: 'run';
        run?: string;
        execution?: string;
        terminal?: string;
        respond?: true;
        /** The run whose row's unread advice opens in the conversation. */
        advice?: string;
      };
    }
  | { to: '/sessions/$sessionId/review'; params: { sessionId: string }; search: object };

export function inboxDestination(target: NotificationTarget): InboxDestination | null {
  const params = { sessionId: target.sessionId };
  if (target.kind === 'uncertain_terminal')
    return target.terminalId && target.runId === null
      ? {
          to: '/sessions/$sessionId',
          params,
          search: { panel: 'terminal', terminal: target.terminalId },
        }
      : null;
  // A decision opens its run's response area; a stopped review opens the run's record.
  if (target.kind === 'decision' && target.runId)
    return {
      to: '/sessions/$sessionId',
      params,
      search: { panel: 'run', view: 'run', run: target.runId, respond: true },
    };
  if (target.kind === 'recipe_stopped' && target.runId)
    return {
      to: '/sessions/$sessionId',
      params,
      search: { panel: 'run', view: 'run', run: target.runId },
    };
  if (target.kind === 'advice') return adviceDestination(target);
  if (target.kind === 'queued') return { to: '/sessions/$sessionId', params, search: {} };
  // A failed check opens the review's Checks view; other review items open the review.
  if (target.kind === 'check_failed')
    return { to: '/sessions/$sessionId', params, search: { panel: 'checks' } };
  if (target.kind === 'pull_request')
    return { to: '/sessions/$sessionId', params, search: { panel: 'changes' } };
  return { to: '/sessions/$sessionId/review', params, search: {} };
}

/**
 * Where an advice is gone to, from Needs you, a desktop notification or the sidebar's: the
 * conversation's row of its run, with the advice its target never read open on the row's tail
 * (features/inbox.md `advice`). Every path builds it here alone.
 */
export function adviceDestination(target: NotificationTarget): InboxDestination | null {
  return target.runId && target.executionId
    ? {
        to: '/sessions/$sessionId',
        params: { sessionId: target.sessionId },
        search: { advice: target.runId },
      }
    : null;
}

export function destinationHref(destination: InboxDestination): string {
  const path = destination.to.replace(
    '$sessionId',
    encodeURIComponent(destination.params.sessionId),
  );
  const query = Object.entries(destination.search)
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .join('&');
  return query ? `${path}?${query}` : path;
}

export async function notificationDestination(
  target: DesktopNotificationTarget,
  source: {
    getSession(id: string): Promise<{ projectId: string; archivedAt: string | null } | null>;
    inbox(projectId: string): Promise<InboxItemView[]>;
  },
): Promise<string | null> {
  const session = await source.getSession(target.sessionId);
  if (!session || session.archivedAt) return null;
  if (target.kind === 'completion') return completionHref(target);
  const items = await source.inbox(session.projectId);
  if (!items.some((item) => key(item) === key(target))) return null;
  const destination = inboxDestination(target);
  return destination ? destinationHref(destination) : null;
}

export function completionHref(target: CompletionTarget) {
  return `/sessions/${encodeURIComponent(target.sessionId)}`;
}

export function notificationSound(mode: RunNotificationMode | undefined) {
  return mode === 'sound' || mode === 'notifications-and-sound';
}

export function notificationVisible(mode: RunNotificationMode) {
  return mode === 'notifications' || mode === 'notifications-and-sound';
}

export async function presentRunCompletion(
  fact: RunCompletionFact,
  mode: RunNotificationMode,
  surface: {
    labels: Record<RunCompletionFact['outcome'], string>;
    name: () => Promise<string | null>;
    focused: () => boolean;
    play: (outcome: RunCompletionFact['outcome']) => void;
    open: (target: CompletionTarget) => void;
    native?: (title: string, body: string, target: CompletionTarget) => Promise<boolean>;
  },
) {
  if (notificationSound(mode)) surface.play(fact.outcome);
  if (!notificationVisible(mode) || surface.focused()) return;
  if (
    !surface.native &&
    (typeof Notification === 'undefined' || Notification.permission !== 'granted')
  )
    return;
  const body = await surface.name();
  if (body === null || surface.focused()) return;
  const target: CompletionTarget = {
    kind: 'completion',
    sessionId: fact.sessionId,
    runId: fact.runId,
  };
  const title = surface.labels[fact.outcome];
  if (surface.native) {
    await surface.native(title, body, target);
    return;
  }
  const note = new Notification(title, { body, silent: true, tag: fact.runId });
  note.onclick = () => {
    note.close();
    surface.open(target);
  };
}

export function completionBody(
  session: { sessionId: string; title: string; projectId: string },
  projectName?: string,
) {
  const safeName = (value: string | undefined) => {
    const name = value?.trim();
    return name &&
      name !== session.sessionId &&
      name !== session.projectId &&
      !/\b[A-Za-z]:\//u.test(name) &&
      redactPortableText(name) === name
      ? name
      : null;
  };
  return safeName(session.title) ?? safeName(projectName);
}
