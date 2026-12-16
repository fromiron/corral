import type { NeedsYouItem, RunCompletionFact, RunNotificationMode } from '@corral/contracts';
import { redactPortableText } from '@corral/core';

export type NotificationTarget = Pick<NeedsYouItem, 'kind' | 'sessionId' | 'runId' | 'terminalId'>;
export type CompletionTarget = { sessionId: string; kind: 'completion' } & (
  | { runId: string }
  | { runId: null; roundId: string }
);
export type DesktopNotificationTarget = NotificationTarget | CompletionTarget;

const key = (item: NotificationTarget) =>
  JSON.stringify([item.kind, item.sessionId, item.runId, item.terminalId]);

export function inboxNotificationTargets(
  items: readonly NeedsYouItem[],
  previous: readonly NotificationTarget[] = [],
): NotificationTarget[] {
  const seen = new Set(previous.map(key));
  return items.flatMap(({ kind, sessionId, runId, terminalId }) => {
    const target = {
      kind,
      sessionId,
      runId,
      ...(kind === 'uncertain_terminal' && terminalId ? { terminalId } : {}),
    };
    if (seen.has(key(target))) return [];
    seen.add(key(target));
    return [target];
  });
}

/**
 * The exact screen an inbox item opens: its run's response area, the session's review for writes
 * with an unknown outcome, or the terminal's own controls. Desktop notifications and Needs you
 * share it.
 */
export type InboxDestination =
  | {
      to: '/sessions/$sessionId';
      params: { sessionId: string };
      search: {
        panel?: 'run' | 'terminal';
        view?: 'run';
        run?: string;
        terminal?: string;
        respond?: true;
      };
    }
  | { to: '/sessions/$sessionId/review'; params: { sessionId: string }; search: object };

export function inboxDestination(
  target: NotificationTarget & Partial<Pick<NeedsYouItem, 'detail'>>,
): InboxDestination | null {
  const params = { sessionId: target.sessionId };
  if (target.kind === 'uncertain_terminal')
    return target.terminalId && target.runId === null
      ? {
          to: '/sessions/$sessionId',
          params,
          search: { panel: 'terminal', terminal: target.terminalId },
        }
      : null;
  if (target.kind === 'decision')
    return target.runId
      ? {
          to: '/sessions/$sessionId',
          params,
          search: {
            panel: 'run',
            view: 'run',
            run: target.runId,
            ...(target.detail === 'paused' ? {} : { respond: true as const }),
          },
        }
      : null;
  return { to: '/sessions/$sessionId/review', params, search: {} };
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
    inbox(projectId: string): Promise<NeedsYouItem[]>;
  },
): Promise<string | null> {
  const session = await source.getSession(target.sessionId);
  if (!session || session.archivedAt) return null;
  if (target.kind === 'completion') return completionHref(target);
  const items = await source.inbox(session.projectId);
  const listed = items.find((item) => key(item) === key(target));
  if (!listed) return null;
  const destination = inboxDestination(listed);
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
    ...(fact.runId === null ? { runId: null, roundId: fact.roundId } : { runId: fact.runId }),
  };
  const title = surface.labels[fact.outcome];
  if (surface.native) {
    await surface.native(title, body, target);
    return;
  }
  const note = new Notification(title, { body, silent: true, tag: fact.runId ?? fact.roundId });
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
