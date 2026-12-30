import type { WorkspacesApi } from '@corral/client';
import type { NeedsYouItem, RunCompletionFact, RunNotificationMode } from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import type { ToastMessage } from '@corral/react/components';
import { modalConfirmationOpen } from './modalConfirmation.ts';
import { sessionIdInPath, settingsInteractionBlocked } from './navigation.ts';
import { inAppGeneration, preferences } from './preferences.ts';
import { blockingDialogOpen } from './regionFocus.ts';
import { type ReviewOpening, recordedBriefOpening } from './runReview.ts';

export type NotificationTarget = Pick<NeedsYouItem, 'kind' | 'sessionId' | 'runId' | 'terminalId'>;
export type CompletionTarget = { sessionId: string; kind: 'completion' } & (
  | { runId: string; destination?: 'brief' }
  | { runId: null; roundId: string }
);
export type DesktopNotificationTarget = NotificationTarget | CompletionTarget;

const detailId = (item: DesktopNotificationTarget) =>
  item.kind === 'completion' ? ('roundId' in item ? item.roundId : undefined) : item.terminalId;

const key = (item: DesktopNotificationTarget) =>
  JSON.stringify([item.kind, item.sessionId, item.runId, detailId(item)]);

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
    getSession(
      id: string,
    ): Promise<{ sessionId?: string; projectId: string; archivedAt: string | null } | null>;
    inbox(projectId: string): Promise<NeedsYouItem[]>;
    runResultBundle?: WorkspacesApi['runResultBundle'];
  },
): Promise<string | { href: string; opening?: ReviewOpening } | null> {
  const session = await source.getSession(target.sessionId);
  if (
    !session ||
    session.archivedAt ||
    (session.sessionId && session.sessionId !== target.sessionId)
  )
    return null;
  if (target.kind === 'completion') {
    const href = completionHref(target);
    if (target.runId === null || target.destination !== 'brief') return href;
    const { sessionId, runId } = target;
    const run = await source.runResultBundle?.(sessionId, runId, { scope: 'run' });
    if (run?.status !== 'succeeded' && run?.status !== 'failed') return null;
    const opening = recordedBriefOpening(run, session.projectId, sessionId, runId);
    if (!opening) return null;
    const id = encodeURIComponent(runId);
    if (opening === 'run') return { href: `${href}?panel=run&view=run&run=${id}` };
    return {
      href: `${href}?panel=changes&review=true&scope=run&runId=${id}`,
      opening,
    };
  }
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

export const windowFocused = () => document.visibilityState === 'visible' && document.hasFocus();

interface NotificationSurface {
  name: (target: DesktopNotificationTarget) => Promise<string | null>;
  focused: () => boolean;
  current?: () => boolean;
  toast?: {
    add: (message: ToastMessage) => void;
    actionLabel: string;
    briefLabel?: string;
    pathname: () => string;
    activate: (target: DesktopNotificationTarget) => Promise<void>;
  };
}

function eligible(target: DesktopNotificationTarget, surface: NotificationSurface) {
  if (
    !surface.toast ||
    !preferences.getState().inAppNotifications ||
    !surface.focused() ||
    surface.current?.() === false ||
    settingsInteractionBlocked() ||
    modalConfirmationOpen() ||
    blockingDialogOpen()
  )
    return false;
  const path = surface.toast.pathname();
  const session = sessionIdInPath(path);
  return (
    session !== target.sessionId &&
    session !== encodeURIComponent(target.sessionId) &&
    (target.kind === 'completion' || path !== '/inbox')
  );
}

async function presentToast(
  target: DesktopNotificationTarget,
  title: string,
  type: ToastMessage['type'],
  surface: NotificationSurface,
) {
  const { toast } = surface;
  if (!toast || !eligible(target, surface)) return;
  const issued = inAppGeneration();
  const body = await surface.name(target);
  if (body === null || issued !== inAppGeneration() || !eligible(target, surface)) return;
  toast.add({
    id: key(target),
    type,
    title,
    ...(body ? { description: body } : {}),
    actionLabel:
      target.kind === 'completion' && target.runId !== null && target.destination === 'brief'
        ? (toast.briefLabel ?? toast.actionLabel)
        : toast.actionLabel,
    onAction: () => toast.activate(target),
  });
}

export function presentNeedsYou(
  added: NotificationTarget[],
  title: string,
  surface: NotificationSurface,
) {
  const targets = added.filter((target) => eligible(target, surface)).slice(0, 3);
  for (const target of targets)
    void presentToast(target, title, 'attention', surface).catch(() => {});
}

export async function presentRunCompletion(
  fact: RunCompletionFact,
  mode: RunNotificationMode,
  surface: NotificationSurface & {
    labels: Record<RunCompletionFact['outcome'], string>;
    play: (outcome: RunCompletionFact['outcome']) => void;
    open: (target: CompletionTarget) => void;
    native?: (title: string, body: string, target: CompletionTarget) => Promise<boolean>;
  },
) {
  if (notificationSound(mode)) surface.play(fact.outcome);
  const target: CompletionTarget = {
    kind: 'completion',
    sessionId: fact.sessionId,
    ...(fact.runId === null
      ? { runId: null, roundId: fact.roundId }
      : {
          runId: fact.runId,
          ...(fact.destination === 'brief' ? { destination: fact.destination } : {}),
        }),
  };
  const title = surface.labels[fact.outcome];
  if (surface.focused())
    return presentToast(target, title, fact.outcome === 'failed' ? 'error' : 'success', surface);
  if (!notificationVisible(mode)) return;
  if (
    !surface.native &&
    (typeof Notification === 'undefined' || Notification.permission !== 'granted')
  )
    return;
  const body = await surface.name(target);
  if (body === null || surface.focused() || surface.current?.() === false) return;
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
  target?: DesktopNotificationTarget,
) {
  const safeName = (value: string | undefined) => {
    const name = value?.trim();
    return name &&
      name !== session.sessionId &&
      name !== session.projectId &&
      name !== target?.runId &&
      (!target || name !== detailId(target)) &&
      !/\b[A-Za-z]:\//u.test(name) &&
      redactPortableText(name) === name
      ? name
      : null;
  };
  return safeName(session.title) ?? safeName(projectName);
}
