import type { NeedsYouWait } from '@corral/contracts';
import type { ListedSession, ProjectSummary, RunSummary } from '@corral/core';
import {
  failureSentence,
  type Presence,
  type PresenceTone,
  sessionGroupOf,
  useFailureText,
} from '@corral/react';
import {
  Button,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  CorralSymbol,
  CorralWordmark,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  focusRing,
  fontWeights,
  Sidebar as KitSidebar,
  Menu,
  MenuGroup,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  presenceTextClass,
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuActions,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  type SidebarRailProps,
  SidebarSearchField,
  SidebarWorkspaceHeader,
  type ToastMessage,
  Tooltip,
  useSidebar,
  useSize,
} from '@corral/react/components';
import {
  ChevronDown,
  Ellipsis,
  Folder,
  MessageCircle,
  PanelLeft,
  Pin,
  Plus,
  Users,
} from '@corral/react/icons';
import {
  type HistoryState,
  Link,
  replaceEqualDeep,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'use-intl';
import { openPalette } from '../commandRegistry.ts';
import { desktop } from '../desktop.tsx';
import { useRemembered } from '../pages/Workbench.tsx';
import {
  projectName,
  projectsChanged,
  useCurrentProject,
  useProjectsVersion,
} from '../projects.ts';
import { useServices } from '../services.tsx';
import { useShortcutBindings } from '../shortcutBindings.ts';
import { shortcutLabel } from '../shortcuts.ts';
import { ConnectionIndicator, type ConnectionState } from './ConnectionIndicator.tsx';
import { useLiveRunPresences } from './liveRunPresence.ts';
import { sessionIdInPath } from './navigation.ts';
import { useNeedsYouSnapshot } from './needsYouData.ts';
import { openNewMeeting } from './newMeetingRequest.ts';
import {
  completionBody,
  type DesktopNotificationTarget,
  inboxNotificationTargets,
  type NotificationTarget,
  notificationDestination,
  notificationSound,
  presentNeedsYou,
  presentRunCompletion,
  windowFocused,
} from './notifications.ts';
import { PresenceMark } from './PresenceMark.tsx';
import { navigateFromOutside, outsideEntryState } from './panel/historyActions.ts';
import { changePreferences, inAppGeneration, preferences } from './preferences.ts';
import { RenameSessionDialog } from './RenameSessionDialog.tsx';
import { playCompletionAudio, unlockCompletionAudio } from './runCompletionAudio.ts';
import { watchRunList } from './runList.ts';
import { holdReview } from './runReview.ts';
import { SessionDeletionDialog } from './SessionDeletionDialog.tsx';
import { SidebarConversationActions } from './SidebarConversationActions.tsx';
import { useSidebarProjects } from './SidebarProjects.tsx';
import { archiveListScope, useSessionArchive } from './sessionArchive.ts';
import { useDraftSessions } from './sessionDraft.ts';
import { sessionLiveStates, sessionRunOpen, uncertainSessionTerminal } from './sessionList.ts';
import { PINNED_SECTION, projectSessions, SIDEBAR_COLLAPSED } from './sessionOrder.ts';
import {
  useRunNotifications,
  useSessionSettleReceipts,
  useSessionSidebar,
} from './useConversationSignals.ts';
import { useSessionAge, useShortAge } from './useSessionAge.ts';
import { useSettledPresence } from './useSettledPresence.ts';
import { SidebarFoot, SidebarPlaces, SidebarStrip } from './WorkspaceNav.tsx';

const CALM = new Set<Presence['kind']>(['succeeded', 'cancelled', 'ready', 'empty']);

export function useCorralSidebar(addToast?: (message: ToastMessage) => void) {
  const { repository, transport, workspaces } = useServices();
  const td = useTranslations('Desktop');
  const tn = useTranslations('RunNotifications');
  const alerts = useTranslations('InAppNotifications');
  const tp = useTranslations('Projects');
  const failureText = useFailureText();
  const navigate = useNavigate();
  const version = useProjectsVersion();
  const current = useCurrentProject();
  const [{ sessions, generation }, setListing] = useState({
    sessions: [] as ListedSession[],
    generation: 0,
  });
  const sidebarRead = useSessionSidebar(undefined, generation);
  const summary = sidebarRead.value;
  const sidebarKey = useRef<string | null>(null);
  if (summary)
    sidebarKey.current = JSON.stringify(
      summary.rows.map(({ sessionId, revision }) => [sessionId, revision]),
    );
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const { listedSessions, failedChecks } = useMemo(() => {
    if (summary?.generation !== generation) return { listedSessions: sessions };
    const rows = new Map(summary.rows.map((row) => [row.sessionId, row]));
    const failures = new Map<string, string>();
    const updated = sessions.map((session) => {
      const row = rows.get(session.sessionId);
      if (!row || row.revision !== session.revision) return session;
      if (sidebarRead.state === 'ready' && row.checksFailed && row.readState.latestRunId)
        failures.set(session.sessionId, row.readState.latestRunId);
      const readState = replaceEqualDeep(session.readState, row.readState);
      if (
        readState === session.readState &&
        row.collaborationStatus === session.collaborationStatus
      )
        return session;
      const { collaborationStatus: _previous, ...rest } = session;
      return {
        ...rest,
        readState,
        ...(row.collaborationStatus ? { collaborationStatus: row.collaborationStatus } : {}),
      };
    });
    return {
      listedSessions: updated.some((session, index) => session !== sessions[index])
        ? updated
        : sessions,
      failedChecks: failures.size ? failures : undefined,
    };
  }, [sessions, generation, summary, sidebarRead.state]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const soundEnabled = useRef(false);
  const path = useRouterState({ select: (state) => state.location.pathname });
  const pathname = useRef(path);
  pathname.current = path;
  const scope = useMemo(
    () => ({
      active: true,
      version: 0,
      destination: (target: DesktopNotificationTarget) =>
        workspaces &&
        notificationDestination(target, {
          getSession: (id) => repository.getSession(id),
          inbox: (id) => workspaces.inbox(id),
          runResultBundle: workspaces.runResultBundle?.bind(workspaces),
        }),
    }),
    [repository, workspaces],
  );
  const activate = useCallback(
    async (target: DesktopNotificationTarget, outside = false) => {
      if (!scope.active) return;
      const request = ++scope.version;
      try {
        const destination = await scope.destination(target);
        if (!destination || !scope.active || request !== scope.version) return;
        if (typeof destination !== 'string') {
          const { href, opening } = destination;
          await navigate({
            href,
            state: {
              ...(outside ? outsideEntryState() : {}),
              ...(opening ? holdReview(opening) : {}),
            } as HistoryState,
          });
        } else if (outside) {
          await navigateFromOutside(navigate as never, destination);
          if (request !== scope.version || target.kind !== 'decision' || !target.runId) return;
          // Existing compact run views own the response form and its initial focus.
          document.querySelector<HTMLElement>(`[data-run-response="${target.runId}"]`)?.focus();
        } else await navigate({ href: destination });
      } catch {}
    },
    [scope, navigate],
  );
  const surface = {
    focused: windowFocused,
    current: () => scope.active,
    name: async (target: DesktopNotificationTarget) => {
      const session =
        sessions.find((s) => s.sessionId === target.sessionId) ??
        (await repository.getSession(target.sessionId));
      if (!session || session.archivedAt) return null;
      const title = completionBody(session, undefined, target);
      if (title) return title;
      const project =
        projects.find((p) => p.projectId === session.projectId) ??
        (await repository.listProjects()).find((p) => p.projectId === session.projectId);
      return (
        completionBody(session, project && projectName(project, tp('defaultName')), target) ?? ''
      );
    },
    toast: addToast && {
      add: addToast,
      actionLabel: alerts('open'),
      briefLabel: alerts('viewBrief'),
      pathname: () => pathname.current,
      activate,
    },
  };
  const { settings: completionSetting } = useRunNotifications(
    typeof workspaces?.runCompletions === 'function' ? workspaces : null,
    (fact, channels) => {
      void presentRunCompletion(fact, channels.mode, {
        ...surface,
        toast: channels.inApp ? surface.toast : undefined,
        labels: { succeeded: tn('succeeded'), failed: tn('failed') },
        open: (target) => {
          window.focus();
          void activate(target, true);
        },
        play: (outcome) => void playCompletionAudio(outcome, () => soundEnabled.current),
        native: desktop?.notify.bind(desktop),
      }).catch(() => {});
    },
  );
  const sound = notificationSound(completionSetting?.mode);
  soundEnabled.current = sound;
  const reading = useNeedsYouSnapshot();
  const items = reading.value?.items;
  const inbox = items?.length ?? 0;
  const waiting = useMemo(() => [...new Set(items?.map((item) => item.sessionId))], [items]);
  const asks = useMemo(() => {
    const first: Record<string, NeedsYouWait> = {};
    for (const { sessionId, waits } of items ?? []) if (waits?.[0]) first[sessionId] ??= waits[0];
    return first;
  }, [items]);
  const terminalAttention = useMemo(
    () => items?.filter((item) => item.kind === 'uncertain_terminal') ?? [],
    [items],
  );
  const itemsKey = useRef('[]');
  if (items)
    itemsKey.current = JSON.stringify(
      items.map(({ sessionId, kind, runId, terminalId }) => [sessionId, kind, runId, terminalId]),
    );
  const seen = useRef<{
    workspace: typeof workspaces;
    targets: NotificationTarget[];
    generation: number;
  } | null>(null);
  const notifyAdded = useEffectEvent(
    (added: NotificationTarget[], count: number, inApp: boolean) => {
      if (!added.length) return;
      if (windowFocused()) {
        if (inApp) presentNeedsYou(added, alerts('attention'), surface);
      } else if (preferences.getState().notify) {
        void desktop
          ?.notify(td('notifyTitle'), td('notifyBody', { count }), added[0])
          .catch(() => {});
      }
    },
  );
  useEffect(() => {
    if (reading.state !== 'ready') return;
    const { items, generation } = reading.value;
    const previous = seen.current?.workspace === workspaces ? seen.current : null;
    const added = inboxNotificationTargets(items, previous?.targets ?? items);
    seen.current = { workspace: workspaces, targets: inboxNotificationTargets(items), generation };
    void desktop?.badge(items.length).catch(() => {});
    notifyAdded(
      added,
      items.length,
      previous?.generation === generation && generation === inAppGeneration(),
    );
  }, [reading, workspaces]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void version;
    let runKey: string | null = null;
    let attentionKey: string | null = null;
    let triageKey: string | null = null;
    const watcher = watchRunList(transport, async (result, currentRead, force) => {
      try {
        if ('error' in result) throw result.error;
        const latestRuns = result.runs;
        const nextRunKey = latestRuns
          .map((run) => `${run.runId}:${run.status}`)
          .sort()
          .join(',');
        const nextAttentionKey = itemsKey.current;
        const nextTriageKey = sidebarKey.current;
        if (
          force ||
          nextRunKey !== runKey ||
          nextAttentionKey !== attentionKey ||
          nextTriageKey !== triageKey
        ) {
          const [ps, navigation] = await Promise.all([
            repository.listProjects(),
            repository.navigationSessions?.(),
          ]);
          const activeProjects = ps.filter((project) => !project.archivedAt);
          const latestSessions =
            navigation ??
            (
              await Promise.all(
                activeProjects.map((project) => repository.listSessions(project.projectId)),
              )
            )
              .flat()
              .filter((session) => !session.archivedAt);
          if (!currentRead()) return;
          setProjects((previous) => replaceEqualDeep(previous, activeProjects));
          setListing((previous) => ({
            sessions: replaceEqualDeep(previous.sessions, latestSessions),
            generation: previous.generation + 1,
          }));
          runKey = nextRunKey;
          attentionKey = nextAttentionKey;
          triageKey = nextTriageKey;
        }
        if (!currentRead()) return;
        setRuns((previous) => replaceEqualDeep(previous, latestRuns));
        setError(null);
      } catch (failure) {
        if (currentRead())
          setError(failureSentence(failure) === 'session' ? null : failureText(failure));
      }
    });
    return watcher.dispose;
  }, [repository, transport, version, failureText]);
  useEffect(() => {
    scope.active = true;
    if (sound) {
      window.addEventListener('pointerdown', unlockCompletionAudio, { once: true });
      window.addEventListener('keydown', unlockCompletionAudio, { once: true });
    }
    const off = workspaces && desktop?.onNotification?.((target) => void activate(target, true));
    return () => {
      scope.active = false;
      scope.version++;
      off?.();
      window.removeEventListener('pointerdown', unlockCompletionAudio);
      window.removeEventListener('keydown', unlockCompletionAudio);
    };
  }, [workspaces, activate, sound, scope]);
  return useMemo(
    () => ({
      projects,
      sessions: listedSessions,
      runs,
      ...(failedChecks ? { failedChecks } : {}),
      ...(reading.state === 'ready' && items ? { inboxItems: items } : {}),
      inbox,
      waiting,
      asks,
      terminalAttention,
      error,
      current,
    }),
    [
      projects,
      listedSessions,
      runs,
      failedChecks,
      items,
      reading.state,
      inbox,
      waiting,
      asks,
      terminalAttention,
      error,
      current,
    ],
  );
}

/**
 * Row heights at a 16px root. The virtual list scales these estimates with the root and measures the project button.
 */
export function sidebarRowHeights(compact: boolean) {
  return compact
    ? { project: 28, session: 28, empty: 24 }
    : { project: 32, session: 32, empty: 28 };
}
const PROJECTS_HEADER_HEIGHT = 40;
const SESSION_ROW = { default: 'h-8', compact: 'h-7' } as const;
const UNDO_GUTTER = { '--row-gutter': '6rem', '--row-gutter-hover': '6rem' } as CSSProperties;

/** Tab or Escape out of a row menu puts focus back on that row's trigger (workbench.md). */
function returnFocusOnClose(
  event: KeyboardEvent<HTMLElement>,
  open: boolean,
  trigger: string,
  close: () => void,
) {
  if (!open || !['Tab', 'Escape'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const button = event.currentTarget.querySelector<HTMLElement>(trigger);
  close();
  requestAnimationFrame(() => button?.focus());
}

type RowNote = { text: string; full?: string; tone?: PresenceTone; state?: boolean };

const ASK_WORDS: Partial<Record<NeedsYouWait, 'approval' | 'question'>> = {
  approval: 'approval',
  question: 'question',
};

/** The one short text at a row's end (docs/specs/workbench.md, docs/specs/features/presence.md). */
function useRowNote({
  presence,
  ask,
  waiting,
  terminal,
  draft,
  checksFailed,
  origin,
  age,
}: {
  presence: Presence | undefined;
  ask: NeedsYouWait | undefined;
  waiting: boolean;
  terminal: boolean;
  draft: boolean;
  checksFailed: boolean;
  origin: string | undefined;
  age: string;
}): RowNote {
  const state = useTranslations('Presence');
  const ts = useTranslations('Sessions');
  const shell = useTranslations('Shell');
  const facts = useTranslations('Assistant.fact');
  if (terminal)
    return { text: ts('terminalShort'), full: ts('terminalNeedsAttention'), tone: 'warning' };
  if (presence?.kind === 'awaiting_user') {
    const need = ask && ASK_WORDS[ask];
    return {
      text: need ? state(`need.${need}`) : state(presence.labelKey),
      tone: presence.tone,
      state: true,
    };
  }
  if (presence && (presence.tone === 'danger' || presence.kind === 'paused'))
    return { text: state(presence.labelKey), tone: presence.tone, state: true };
  if (waiting) return { text: shell('needsYou'), tone: 'warning' };
  if (draft) return { text: ts('localDraft') };
  if (checksFailed && presence?.kind === 'succeeded') return { text: facts('checksFailed') };
  return { text: origin ?? age };
}

const SessionMenuItems = createContext<(session: ListedSession, working: boolean) => ReactNode>(
  () => null,
);

const SessionRow = memo(function SessionRow({
  session,
  draft,
  checksFailed,
  active,
  tabStop,
  nested,
  age,
  fullAge,
  origin,
  presence,
  ask,
  working,
  waiting,
  terminal,
  retained,
  menuOpen,
  menuPinned,
  contextOpen,
  setOpenMenu,
  signalActions,
}: {
  session: ListedSession;
  draft: boolean;
  checksFailed: boolean;
  active: boolean;
  tabStop: boolean;
  nested: boolean;
  age: string;
  fullAge: string;
  origin: string | undefined;
  presence: Presence | undefined;
  ask: NeedsYouWait | undefined;
  working: boolean;
  waiting: boolean;
  terminal: ReturnType<typeof uncertainSessionTerminal>;
  retained: boolean;
  menuOpen: boolean;
  menuPinned: boolean;
  contextOpen: boolean;
  setOpenMenu: (key: string | null) => void;
  signalActions: (session: ListedSession, working: boolean) => ReactNode;
}) {
  const t = useTranslations('Desktop');
  const ts = useTranslations('Sessions');
  const size = useSize();
  const { workspaces } = useServices();
  const resting = Boolean(presence && CALM.has(presence.kind) && presence.tone !== 'danger');
  const calm = !active && !terminal && !waiting && resting;
  const seen = !session.readState?.unread;
  const unreadDot = !seen && presence?.glyph === 'done' && !working && !terminal && !waiting;
  const note = useRowNote({
    presence,
    ask,
    waiting,
    terminal: Boolean(terminal),
    draft,
    checksFailed,
    origin,
    age,
  });
  const KindIcon = session.meeting ? Users : MessageCircle;

  return (
    <>
      <SidebarMenuSubButton
        tabIndex={tabStop ? 0 : -1}
        aria-describedby="session-list-keys"
        aria-description={nested ? ts('subSession') : undefined}
        isActive={active}
        className={cn(
          SESSION_ROW[size.variant],
          'active:bg-active',
          workspaces &&
            !retained &&
            'group-hover/menu-sub-item:pr-16 group-focus-within/menu-sub-item:pr-16',
        )}
        style={workspaces && retained ? UNDO_GUTTER : undefined}
        render={
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId: session.sessionId }}
            // A conversation opens as it was left; a terminal to
            // check opens that terminal (features/session-panel.md).
            {...(terminal ? { search: { panel: 'terminal', terminal } } : {})}
          />
        }
      >
        <span
          data-session-mark=""
          className="flex shrink-0 items-center justify-center"
          style={{ width: size.icon }}
        >
          {unreadDot ? (
            <span
              data-unread-dot=""
              aria-hidden="true"
              className="size-1.5 rounded-full bg-emphasis"
            />
          ) : resting || !presence?.glyph ? (
            <KindIcon
              size={size.icon}
              strokeWidth={active ? 2 : 1.5}
              className={active ? 'text-foreground' : 'text-muted-foreground'}
              aria-hidden="true"
            />
          ) : (
            <PresenceMark presence={presence} {...(note.state ? { name: note.text } : {})} />
          )}
          {presence?.glyph && resting ? (
            <span className="sr-only">
              <PresenceMark presence={presence} />
            </span>
          ) : null}
        </span>
        <span
          data-session-line="title"
          data-sidebar-guide-line=""
          className={cn(
            size.type.body,
            'min-w-0 flex-1 trim-truncate',
            !(calm && seen) && 'text-foreground',
          )}
          style={{
            fontVariationSettings: active || !seen ? fontWeights.semibold : fontWeights.normal,
          }}
        >
          {session.title}
        </span>
        {/* The row's actions take this place while the pointer or the focus is on the row. */}
        <span
          data-session-line="note"
          aria-hidden={note.state || Boolean(note.full) || undefined}
          title={note.full ?? (origin ? `${origin} · ${fullAge}` : fullAge)}
          className={cn(
            size.type.caption,
            'max-w-[60%] shrink-0 truncate tabular-nums',
            retained
              ? 'sr-only'
              : 'group-hover/menu-sub-item:sr-only group-focus-within/menu-sub-item:sr-only',
            note.tone
              ? presenceTextClass(note.tone)
              : active
                ? 'text-foreground'
                : 'text-muted-foreground',
          )}
        >
          {note.text}
        </span>
        {note.full ? <span className="sr-only">{note.full}</span> : null}
        {!seen ? <span className="sr-only">{ts('unread')}</span> : null}
        {retained ? <span className="sr-only">{ts('settledStatus')}</span> : null}
      </SidebarMenuSubButton>
      {signalActions(session, working)}
      <Menu open={menuOpen} onOpenChange={(open) => setOpenMenu(open ? session.sessionId : null)}>
        <Tooltip escapeThrough content={t('sessionActions', { title: session.title })}>
          <MenuTrigger
            render={
              <SidebarMenuAction
                showOnHover={!menuPinned && !contextOpen}
                className="top-1/2 -translate-y-1/2"
                data-session-menu
                aria-label={t('sessionActions', { title: session.title })}
              />
            }
          >
            <Ellipsis />
          </MenuTrigger>
        </Tooltip>
        <SessionMenuItems.Consumer>
          {(items) => (
            <MenuPopup align="start" side="right">
              {items(session, working)}
            </MenuPopup>
          )}
        </SessionMenuItems.Consumer>
      </Menu>
    </>
  );
});

function focusOnceVisible(target: HTMLElement, from: Element, frames = 10) {
  const active = document.activeElement;
  if (active !== from && active !== document.body) return;
  target.focus();
  if (document.activeElement !== target && frames > 0)
    requestAnimationFrame(() => focusOnceVisible(target, from, frames - 1));
}

export function setSidebarOpen(sidebarOpen: boolean) {
  const from = document.activeElement;
  flushSync(() => changePreferences({ sidebarOpen }));
  if (!from || !(sidebarOpen ? from.matches('[data-sidebar-show]') : from.closest('[inert]')))
    return;
  const target = document.querySelector<HTMLElement>(
    sidebarOpen ? '[data-sidebar-hide]' : '[data-sidebar-show]',
  );
  if (target) focusOnceVisible(target, from);
}

type SidebarRow =
  | { kind: 'project'; project: ProjectSummary }
  | { kind: 'heading' }
  | { kind: 'session'; session: ListedSession; depth: number; inPins?: boolean }
  | { kind: 'empty'; id: string; settled: number };

const rowKey = (row: SidebarRow | undefined) =>
  row?.kind === 'session'
    ? row.session.sessionId
    : row?.kind === 'project'
      ? row.project.projectId
      : null;
const rowPinned = (row: SidebarRow | undefined) =>
  row?.kind === 'session'
    ? Boolean(row.session.pinned)
    : row?.kind === 'project' && Boolean(row.project.pinnedAt);

/** Null while the list still shows the row as it was before the action. */
export function followedRow(
  key: string,
  before: SidebarRow[],
  now: SidebarRow[],
  shown: (index: number) => boolean,
): number | null {
  const from = before.findIndex((row) => rowKey(row) === key);
  const to = now.findIndex((row) => rowKey(row) === key);
  if (to >= 0 && rowPinned(before[from]) === rowPinned(now[to])) return null;
  if (shown(to)) return to;
  const after = before.slice(from + 1);
  const beside = [
    ...(after[0]?.kind === 'session' ? [after[0]] : []),
    ...before.slice(0, Math.max(from, 0)).reverse(),
    ...after,
  ];
  for (const row of beside) {
    const wanted = rowKey(row);
    const index = wanted === null ? -1 : now.findIndex((item) => rowKey(item) === wanted);
    if (index >= 0) return index;
  }
  return null;
}

type SidebarModel = ReturnType<typeof useCorralSidebar> & { recent?: string | undefined };

interface SidebarProps {
  model: SidebarModel;
  connection: ConnectionState;
  railProps?: SidebarRailProps | undefined;
  onClose?: () => void;
}

export const Sidebar = memo(function Sidebar(props: SidebarProps) {
  const { model, onClose } = props;
  const tw = useTranslations('Workbench');
  const mobile = Boolean(onClose);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const activeSessionId = sessionIdInPath(path);
  const followed = useLiveRunPresences(
    useMemo(() => model.runs.map((run) => run.runId), [model.runs]),
  );
  const { open: listOpen } = useSidebar();
  const drafts = useDraftSessions();
  // Rows read the held state (exit grace); archiving reads the live one.
  const livePresence = useMemo(
    () => sessionLiveStates(model.sessions, model.runs, followed, drafts),
    [model.sessions, model.runs, followed, drafts],
  );
  const shownPresence = useSettledPresence(livePresence);
  const activity = useMemo(() => {
    let running = false;
    let unread = false;
    for (const session of model.sessions) {
      if (session.sessionId === activeSessionId) continue;
      const presence = shownPresence.get(session.sessionId);
      running ||= Boolean(presence && sessionGroupOf(presence, false) === 'running');
      unread ||= Boolean(session.readState?.unread);
      if (running && unread) break;
    }
    return { running, unread };
  }, [model.sessions, activeSessionId, shownPresence]);
  const Area = mobile ? 'div' : 'aside';
  return (
    <Area
      data-testid="app-sidebar"
      aria-label={mobile ? undefined : tw('sidebarArea')}
      className={cn('peer relative flex h-full min-h-0 shrink-0', mobile ? 'flex-col' : 'min-w-13')}
      data-variant="inset"
      data-side="left"
      data-state={mobile || listOpen ? 'expanded' : 'collapsed'}
    >
      {!mobile && !listOpen ? (
        <SidebarStrip
          path={path}
          current={model.current}
          recent={model.recent}
          waiting={model.inbox}
          activity={activity}
        />
      ) : null}
      <ProjectsPane
        {...props}
        path={path}
        livePresence={livePresence}
        shownPresence={shownPresence}
      />
    </Area>
  );
});

function ProjectsPane({
  model,
  connection,
  railProps,
  onClose,
  path,
  livePresence,
  shownPresence,
}: SidebarProps & {
  path: string;
  livePresence: ReturnType<typeof sessionLiveStates>;
  shownPresence: ReturnType<typeof useSettledPresence>;
}) {
  const mobile = Boolean(onClose);
  const { open: listOpen } = useSidebar();
  useShortcutBindings();
  const t = useTranslations('Desktop');
  const tw = useTranslations('Workbench');
  const tp = useTranslations('Projects');
  const ts = useTranslations('Sessions');
  const shell = useTranslations('Shell');
  const palette = useTranslations('CommandPalette');
  const studio = useTranslations('Studio');
  const failureText = useFailureText();
  const ago = useSessionAge();
  const shortAge = useShortAge();
  const { repository, sessionDeletion, workspaces } = useServices();
  const receipts = useSessionSettleReceipts(workspaces);
  const router = useRouter();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<ListedSession | null>(null);
  const [deleting, setDeleting] = useState<ListedSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const following = useRef<{ key: string; rows: SidebarRow[] } | null>(null);
  const projectActions = useSidebarProjects(model.current, path, setError, (key) => {
    following.current = { key, rows };
  });
  const [busy, setBusy] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [contextRow, setContextRow] = useState<
    { session: ListedSession; working: boolean } | { projectId: string } | null
  >(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [collapsed, setCollapsed] = useRemembered<Record<string, boolean>>(SIDEBAR_COLLAPSED, {});
  const scroll = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const size = useSize();
  const compact = size.variant === 'compact';
  const [textScale, setTextScale] = useState(1);
  const [projectHeight, setProjectHeight] = useState<number | undefined>(undefined);
  const heights = useMemo(() => {
    const base = sidebarRowHeights(compact);
    return {
      heading: PROJECTS_HEADER_HEIGHT * textScale,
      project: projectHeight ?? base.project * textScale,
      session: base.session * textScale,
      empty: base.empty * textScale,
    };
  }, [compact, projectHeight, textScale]);
  const currentSessions = useMemo(
    () =>
      model.sessions.map((session) => {
        const receipt = receipts?.get(session.sessionId);
        return receipt && session.revision < receipt.revision
          ? {
              ...session,
              revision: receipt.revision,
              triage: receipt.triage ?? undefined,
              pinned:
                receipt.undoRevision !== undefined
                  ? false
                  : (receipt.pinnedBefore ?? session.pinned),
            }
          : session;
      }),
    [model.sessions, receipts],
  );
  const activeSessionId = sessionIdInPath(path);
  const pinsFolded = collapsed?.[PINNED_SECTION] === true;
  const { rows, hasPins } = useMemo(() => {
    const result: SidebarRow[] = [];
    const settled = new Map<string, number>();
    for (const session of currentSessions)
      if (session.triage?.settled)
        settled.set(session.projectId, (settled.get(session.projectId) ?? 0) + 1);
    const { pinned, folders } = projectSessions(
      model.projects,
      currentSessions,
      (s) =>
        receipts?.get(s.sessionId)?.undoRevision === s.revision || activeSessionId === s.sessionId,
      (s) => {
        const receipt = receipts?.get(s.sessionId);
        return s.pinned || (receipt?.undoRevision === s.revision && receipt.pinnedBefore === true);
      },
    );
    if (pinned.length) {
      if (!pinsFolded)
        for (const { session, depth } of pinned)
          result.push({ kind: 'session', session, depth, inPins: true });
      result.push({ kind: 'heading' });
    }
    for (const { project, sessions, hasPins } of folders) {
      result.push({ kind: 'project', project });
      if (collapsed?.[project.projectId] === true) continue;
      for (const { session, depth } of sessions) result.push({ kind: 'session', session, depth });
      if (!sessions.length && !hasPins)
        result.push({
          kind: 'empty',
          id: project.projectId,
          settled: settled.get(project.projectId) ?? 0,
        });
    }
    return { rows: result, hasPins: pinned.length > 0 };
  }, [model.projects, currentSessions, collapsed, receipts, activeSessionId, pinsFolded]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (index) => heights[rows[index]?.kind ?? 'session'],
    scrollMargin,
    overscan: 2,
    getItemKey: useCallback(
      (index: number) => {
        const row = rows[index];
        return rowKey(row) ?? (row?.kind === 'heading' ? 'projects:heading' : `empty:${index}`);
      },
      [rows],
    ),
  });
  useLayoutEffect(() => {
    const viewport = scroll.current;
    const menu = list.current;
    if (!viewport || !menu) return;
    // The heading shares this scroller: its measured height is the virtual list's origin.
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(menu.ownerDocument.documentElement).fontSize);
      setTextScale(rem > 0 ? rem / 16 : 1);
      setScrollMargin(
        menu.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    const content = menu.closest('[data-sidebar="content"]');
    observer.observe(content ?? menu);
    return () => observer.disconnect();
  }, []);
  // estimateSize changes do not invalidate the virtualizer's cached positions.
  const laidOut = useRef(heights);
  useLayoutEffect(() => {
    if (laidOut.current === heights) return;
    laidOut.current = heights;
    virtual.measure();
  }, [heights, virtual]);
  const virtualItems = virtual.getVirtualItems();
  const renderedRows = virtualItems.map((item) => item.index).join(',');
  // A zero height is ignored.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read after the density class commits and when rendered rows change
  useLayoutEffect(() => {
    const menu = list.current;
    if (!menu) return;
    const projectButton = () =>
      menu.querySelector<HTMLElement>(
        ':scope > [data-sidebar="menu-item"] > [data-sidebar="menu-button"]',
      );
    const read = () => {
      const height = projectButton()?.offsetHeight ?? 0;
      if (height > 0) setProjectHeight((current) => (current === height ? current : height));
    };
    read();
    const button = projectButton();
    if (!button) return;
    const observer = new ResizeObserver(read);
    observer.observe(button);
    return () => observer.disconnect();
  }, [renderedRows, heights]);
  const measurements = virtual.measurementsCache;
  const tree = useMemo(() => {
    const groups: {
      project: ProjectSummary;
      index: number;
      start: number;
      size: number;
      projectSize: number;
      last: number;
    }[] = [];
    const byIndex: typeof groups = [];
    const useMeasured = measurements.length === rows.length;
    let offset = 0;
    for (const [index, row] of rows.entries()) {
      if (row.kind === 'project')
        groups.push({
          project: row.project,
          index,
          start: 0,
          size: 0,
          projectSize: 0,
          last: index,
        });
      const group = groups.at(-1);
      if (!group || row.kind === 'heading') {
        offset += heights[row.kind];
        continue;
      }
      const measured = useMeasured ? measurements[index] : undefined;
      const size = measured?.size ?? heights[row.kind];
      if (row.kind === 'project') {
        group.projectSize = size;
        group.start = measured ? measured.start - scrollMargin : offset;
      }
      group.size += size;
      group.last = index;
      byIndex[index] = group;
      offset += size;
    }
    return { groups, byIndex };
  }, [rows, heights, scrollMargin, measurements]);
  const visibleGroups = new Map<(typeof tree.groups)[number], typeof virtualItems>();
  for (const item of virtualItems) {
    const group = tree.byIndex[item.index];
    if (!group) continue;
    const items = visibleGroups.get(group) ?? [];
    items.push(item);
    visibleGroups.set(group, items);
  }
  const activeIndex = rows.findIndex(
    (row) => row.kind === 'session' && row.session.sessionId === activeSessionId,
  );
  const hasActive = activeIndex >= 0;
  const sessionTabIndex = virtualItems.some((row) => row.index === activeIndex)
    ? activeIndex
    : virtualItems.find((row) => rows[row.index]?.kind === 'session')?.index;
  // Navigation brings the selected session into view; background data changes do not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only intentional navigation scrolls the sidebar
  useLayoutEffect(() => {
    if (!hasActive) return;
    const { range } = virtual;
    if (range && activeIndex > range.startIndex && activeIndex < range.endIndex) return;
    virtual.scrollToIndex(activeIndex, { align: 'auto' });
  }, [path, hasActive, virtual]);

  const focusRow = useCallback(
    (index: number) => {
      virtual.scrollToIndex(index, { align: 'auto' });
      requestAnimationFrame(() =>
        scroll.current?.querySelector<HTMLElement>(`[data-sidebar-index="${index}"] a`)?.focus(),
      );
    },
    [virtual],
  );
  useLayoutEffect(() => {
    const held = following.current;
    if (!held || held.rows === rows) return;
    const index = followedRow(held.key, held.rows, rows, (at) =>
      virtual.getVirtualItems().some((item) => item.index === at),
    );
    if (index === null) return;
    following.current = null;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest('[role="menu"]')) focusRow(index);
  }, [rows, focusRow, virtual]);

  const togglePin = async (session: ListedSession) => {
    following.current = { key: session.sessionId, rows };
    setBusy(true);
    setError(null);
    try {
      const result = await repository.updateSession(session.sessionId, {
        pinned: !session.pinned,
        expectedRevision: session.revision,
      });
      if (!result.ok) {
        setError(failureText(result));
        return false;
      }
      projectsChanged();
      await router.invalidate();
      return true;
    } catch (e) {
      setError(failureText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const { archiving, setArchived, refusedSessionId } = useSessionArchive(setError, (id) =>
    archiveListScope(path, livePresence.get(id)),
  );
  const archiveRefusal = refusedSessionId
    ? currentSessions.find((session) => session.sessionId === refusedSessionId)
    : null;

  const projectItems = (projectId: string) => (
    <>
      <MenuItem onClick={() => openNewMeeting(projectId)}>{shell('newMeeting')}</MenuItem>
      {projectActions.menu(model.projects.find((project) => project.projectId === projectId))}
    </>
  );
  const signalActions = useCallback(
    (session: ListedSession, working: boolean, menu = false) =>
      workspaces && (
        <SidebarConversationActions
          api={workspaces}
          session={session}
          working={working}
          menu={menu}
          onError={(e) => setError(failureText(e))}
          focusAction={() =>
            requestAnimationFrame(() =>
              list.current
                ?.querySelector<HTMLElement>(
                  `[data-session-row="${session.sessionId}"] [data-settle-action]`,
                )
                ?.focus(),
            )
          }
        />
      ),
    [workspaces, failureText],
  );
  const sessionItems = (session: ListedSession, working: boolean) => (
    <>
      {signalActions(session, working, true)}
      <MenuItem onClick={() => setEditing(session)}>{t('rename')}</MenuItem>
      <MenuItem disabled={busy} onClick={() => void togglePin(session)}>
        {session.pinned ? ts('unpin') : ts('pin')}
      </MenuItem>
      <MenuItem
        disabled={busy || archiving !== null}
        onClick={() => {
          following.current = { key: session.sessionId, rows };
          void setArchived(session.sessionId, true);
        }}
      >
        {ts('archive')}
      </MenuItem>
      {sessionDeletion ? (
        <MenuItem disabled={busy} onClick={() => setDeleting(session)}>
          {ts('delete')}
        </MenuItem>
      ) : null}
    </>
  );
  const contextProject = contextRow && 'projectId' in contextRow ? contextRow.projectId : null;
  const contextSession =
    contextRow && 'session' in contextRow
      ? (currentSessions.find((item) => item.sessionId === contextRow.session.sessionId) ??
        contextRow.session)
      : null;

  const stateLabel =
    connection === 'demo' || connection === 'leaveDemo'
      ? studio('demoShort')
      : connection === 'simulated'
        ? studio('serverShort')
        : connection && shell(connection);
  const actionable = connection === 'noModel' || connection === 'leaveDemo';
  const projectsById = useMemo(
    () => new Map(model.projects.map((project) => [project.projectId, project])),
    [model.projects],
  );
  const projectsHeader = (
    <>
      <SidebarGroupLabel
        className={cn('hover:text-foreground', focusRing)}
        render={
          <Link
            to="/projects"
            activeOptions={{ exact: true }}
            aria-current={path === '/projects' ? 'page' : undefined}
          />
        }
      >
        {tw('sidebarProjects')}
      </SidebarGroupLabel>
      <Tooltip escapeThrough content={shell('newProject')}>
        <SidebarGroupAction
          aria-label={shell('newProject')}
          render={<Link to="/projects" hash="new-project" />}
        >
          <Plus />
        </SidebarGroupAction>
      </Tooltip>
    </>
  );
  const renderSession = (
    item: (typeof virtualItems)[number],
    row: Extract<(typeof rows)[number], { kind: 'session' }>,
    position: CSSProperties,
  ) => {
    const session = row.session;
    const active = item.index === activeIndex;
    const latest = livePresence.get(session.sessionId);
    const live = latest?.presence;
    const presence = shownPresence.get(session.sessionId) ?? live;
    const working = Boolean(live && sessionRunOpen(live));
    const terminal = uncertainSessionTerminal(session.sessionId, model.terminalAttention);
    const retained = receipts?.get(session.sessionId)?.undoRevision === session.revision;
    return (
      <SidebarMenuSubItem
        key={item.key}
        data-sidebar-index={item.index}
        data-session-row={session.sessionId}
        data-session-group={presence ? sessionGroupOf(presence, Boolean(terminal)) : undefined}
        data-session-kind={session.meeting ? 'meeting' : 'session'}
        style={position}
        onKeyDownCapture={(event) =>
          returnFocusOnClose(event, openMenu === session.sessionId, '[data-session-menu]', () =>
            setOpenMenu(null),
          )
        }
      >
        <SessionRow
          session={session}
          draft={!!latest?.draft}
          checksFailed={
            !!latest?.runId && model.failedChecks?.get(session.sessionId) === latest.runId
          }
          active={active}
          tabStop={item.index === sessionTabIndex}
          nested={Boolean(session.parentSessionId)}
          age={shortAge(session.updatedAt)}
          fullAge={ago(session.updatedAt)}
          origin={
            row.inPins
              ? projectName(projectsById.get(session.projectId), tp('defaultName'))
              : undefined
          }
          presence={presence}
          ask={model.asks[session.sessionId]}
          working={working}
          waiting={model.waiting.includes(session.sessionId)}
          terminal={terminal}
          retained={retained}
          menuOpen={openMenu === session.sessionId}
          menuPinned={active && mobile}
          contextOpen={contextOpen && contextSession?.sessionId === session.sessionId}
          setOpenMenu={setOpenMenu}
          signalActions={signalActions}
        />
      </SidebarMenuSubItem>
    );
  };
  const projectsPane = (
    <KitSidebar
      inert={!mobile && !listOpen}
      variant="inset"
      collapsible={mobile ? 'none' : 'offcanvas'}
      rail={!mobile}
      railProps={railProps}
      style={mobile ? { width: '100%' } : undefined}
      className={
        mobile
          ? 'min-h-0 flex-1'
          : cn('h-full min-h-0', !listOpen && 'invisible [transition:visibility_0s_300ms]')
      }
    >
      <SidebarHeader>
        <div className="flex min-w-0 items-center gap-1">
          <div className="min-w-0 flex-1">
            <SidebarWorkspaceHeader
              name={
                <span className="flex min-w-0 items-center gap-x-1.5">
                  {/* The wordmark is the picture of the name; the text is what is read. */}
                  <span aria-hidden="true" className="flex min-w-0">
                    <CorralWordmark className="h-3.5 w-auto max-w-full" />
                  </span>
                  <span className="sr-only">Corral</span>
                  {!actionable && <ConnectionIndicator state={connection} />}
                </span>
              }
              tile={<CorralSymbol className="block h-5 w-auto text-foreground" />}
              labels={{
                menu: shell('workspace'),
                switchWorkspace: stateLabel
                  ? shell('workspaceMenuState', { state: stateLabel })
                  : 'Corral',
                toggleSidebar: tw('expandSidebar'),
              }}
              menu={
                <MenuGroup>
                  <MenuItem index={0} onClick={() => void navigate({ to: '/projects' })}>
                    {shell('allProjects')}
                  </MenuItem>
                  {/* The projects page focuses its new-project form for this hash. */}
                  <MenuItem
                    index={1}
                    onClick={() => void navigate({ to: '/projects', hash: 'new-project' })}
                  >
                    {shell('newProject')}
                  </MenuItem>
                </MenuGroup>
              }
            />
          </div>
          {actionable && <ConnectionIndicator state={connection} />}
          <Tooltip
            escapeThrough
            content={tw('collapseSidebar')}
            shortcut={shortcutLabel('view.sidebar')}
          >
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={tw('collapseSidebar')}
              data-sidebar-hide=""
              onClick={onClose ?? (() => setSidebarOpen(false))}
            >
              <PanelLeft />
            </Button>
          </Tooltip>
        </div>
        <div data-testid="sidebar-search" className="[&_input:not(:hover,:focus)]:bg-hover">
          {/* A doorway to the palette: it never holds text of its own. */}
          <SidebarSearchField
            readOnly
            data-app-search=""
            shortcut={shortcutLabel('palette') ?? null}
            aria-label={palette('button')}
            aria-haspopup="dialog"
            placeholder={shell('search')}
            onClick={() => openPalette()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const printable =
                event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
              const ime = event.key === 'Process' || event.keyCode === 229;
              if (!printable && !ime && event.key !== 'Enter') return;
              event.preventDefault();
              openPalette(printable && event.key.trim() ? { query: event.key } : {});
            }}
          />
        </div>
      </SidebarHeader>
      {model.error ? (
        <p role="alert" className="px-4 py-1 text-caption text-destructive">
          {model.error}
        </p>
      ) : null}
      <SidebarPlaces path={path} current={model.current} waiting={model.inbox} />
      <nav
        aria-label={tw('sidebar')}
        data-focus-region={mobile || listOpen ? 'sidebar' : undefined}
        className="flex min-h-32 flex-1 flex-col"
      >
        <p id="session-list-keys" className="sr-only">
          {ts('keyboardHint')}
        </p>
        <SidebarContent
          ref={(node) => {
            scroll.current =
              node?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? node;
          }}
        >
          <SidebarGroup {...projectActions.drop}>
            {hasPins ? (
              <SidebarGroupLabel
                render={<button type="button" />}
                aria-label={tw('sidebarPinned')}
                aria-expanded={!pinsFolded}
                className={cn('w-full cursor-pointer border-t border-border-subtle', focusRing)}
                onClick={() => setCollapsed({ ...collapsed, [PINNED_SECTION]: !pinsFolded })}
              >
                <Pin className="size-3.5" />
                {tw('sidebarPinned')}
                <ChevronDown className={cn('ml-auto size-3.5', pinsFolded && '-rotate-90')} />
              </SidebarGroupLabel>
            ) : (
              projectsHeader
            )}
            {/* Whole-list navigation must include rows the virtualizer has not mounted. */}
            <ContextMenu open={contextOpen} onOpenChange={setContextOpen}>
              <ContextMenuTrigger
                onContextMenu={(event) => {
                  const target = event.target as Element;
                  const sessionId = target
                    .closest('[data-session-row]')
                    ?.getAttribute('data-session-row');
                  const projectId = target
                    .closest('[data-project-row]')
                    ?.getAttribute('data-project-row');
                  const row = rows.find((item) =>
                    sessionId
                      ? item.kind === 'session' && item.session.sessionId === sessionId
                      : item.kind === 'project' && item.project.projectId === projectId,
                  );
                  if (row?.kind === 'session') {
                    const live = livePresence.get(row.session.sessionId)?.presence;
                    setContextRow({
                      session: row.session,
                      working: Boolean(live && sessionRunOpen(live)),
                    });
                  } else if (row?.kind === 'project')
                    setContextRow({ projectId: row.project.projectId });
                  else event.preventBaseUIHandler();
                }}
                render={<SidebarMenu ref={list} />}
                style={{ height: virtual.getTotalSize() }}
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
                    !(event.target instanceof HTMLElement)
                  )
                    return;
                  if (
                    !event.target.matches(
                      '[data-sidebar="menu-button"], [data-sidebar="menu-sub-button"]',
                    )
                  ) {
                    // Native Home/End scrolling would unmount a focused virtual
                    // action before its menu can open. It is not a row command.
                    if (
                      event.target.closest('[data-sidebar="menu-action"]') &&
                      ['Home', 'End'].includes(event.key)
                    )
                      event.preventDefault();
                    return;
                  }
                  const current = event.target.closest<HTMLElement>('[data-sidebar-index]');
                  if (!current) return;
                  let index =
                    Number(current.dataset.sidebarIndex) + (event.key === 'ArrowDown' ? 1 : -1);
                  if (event.key === 'Home') index = 0;
                  if (event.key === 'End') index = rows.length - 1;
                  const step = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1;
                  while (rows[index]?.kind === 'empty' || rows[index]?.kind === 'heading')
                    index += step;
                  if (!rows[index]) return;
                  event.preventDefault();
                  event.stopPropagation();
                  focusRow(index);
                }}
              >
                {hasPins &&
                  virtualItems.map((item) => {
                    const row = rows[item.index];
                    const position: CSSProperties = {
                      position: 'absolute',
                      top: item.start - scrollMargin,
                      left: 0,
                      right: 0,
                      height: item.size,
                    };
                    if (row?.kind === 'heading')
                      return (
                        <li
                          key={item.key}
                          style={position}
                          className="border-t border-border-subtle pt-2 [&_[data-sidebar=group-action]]:right-1.5"
                        >
                          {projectsHeader}
                        </li>
                      );
                    if (row?.kind !== 'session' || !row.inPins) return null;
                    return renderSession(item, row, {
                      ...position,
                      left: `calc(var(--spacing) * ${row.depth * 3})`,
                    });
                  })}
                {[...visibleGroups].map(([group, items]) => {
                  const project = group.project;
                  const name = projectName(project, tp('defaultName'));
                  const folded = collapsed?.[project.projectId] === true;
                  const projectActive = path === `/projects/${project.projectId}`;
                  const projectMenu = `project:${project.projectId}`;
                  return (
                    <SidebarMenuItem
                      key={project.projectId}
                      data-sidebar-index={group.index}
                      style={{ position: 'absolute', top: group.start, left: 0, width: '100%' }}
                      onKeyDownCapture={(event) =>
                        returnFocusOnClose(
                          event,
                          openMenu === projectMenu,
                          '[data-project-menu]',
                          () => setOpenMenu(null),
                        )
                      }
                    >
                      <SidebarMenuButton
                        icon={Folder}
                        isActive={projectActive}
                        data-project-row={project.projectId}
                        render={
                          <Link
                            to="/projects/$projectId"
                            params={{ projectId: project.projectId }}
                          />
                        }
                      >
                        {name}
                      </SidebarMenuButton>
                      <SidebarMenuActions
                        showOnHover={
                          !projectActive && !(contextOpen && contextProject === project.projectId)
                        }
                        data-project-row={project.projectId}
                      >
                        <Menu
                          open={openMenu === projectMenu}
                          onOpenChange={(open) => setOpenMenu(open ? projectMenu : null)}
                        >
                          <Tooltip escapeThrough content={shell('projectActions', { name })}>
                            <MenuTrigger
                              render={
                                <SidebarMenuAction
                                  data-project-menu
                                  aria-label={shell('projectActions', { name })}
                                />
                              }
                            >
                              <Ellipsis />
                            </MenuTrigger>
                          </Tooltip>
                          <MenuPopup align="start" side="right">
                            {projectItems(project.projectId)}
                          </MenuPopup>
                        </Menu>
                        <Tooltip escapeThrough content={t('toggleProject', { name })}>
                          <SidebarMenuAction
                            aria-label={t('toggleProject', { name })}
                            aria-expanded={!folded}
                            onClick={() =>
                              setCollapsed({ ...collapsed, [project.projectId]: !folded })
                            }
                          >
                            <ChevronDown className={folded ? '-rotate-90' : undefined} />
                          </SidebarMenuAction>
                        </Tooltip>
                      </SidebarMenuActions>
                      <SidebarMenuSub
                        // Turn the guide into the last row's title line, or the empty line.
                        elbow={items.at(-1)?.index === group.last}
                        open={!folded}
                        style={{ height: group.size - group.projectSize }}
                      >
                        {items.map((item) => {
                          const row = rows[item.index];
                          if (!row || row.kind === 'project' || row.kind === 'heading') return null;
                          const position = {
                            position: 'absolute' as const,
                            top: item.start - scrollMargin - group.start - group.projectSize,
                            // Keep the source submenu's pl-2 content inset for
                            // absolutely positioned virtual rows; a sub-session sits deeper.
                            left:
                              row.kind === 'session' && row.depth
                                ? `calc(var(--spacing) * ${2 + row.depth * 3})`
                                : '0.5rem',
                            right: 0,
                            height: item.size,
                          };
                          if (row.kind === 'empty')
                            return (
                              <li
                                key={item.key}
                                style={position}
                                className={cn(
                                  size.type.caption,
                                  'flex items-center px-2 text-muted-foreground',
                                )}
                              >
                                {row.settled ? (
                                  <Link
                                    to="/projects/$projectId"
                                    params={{ projectId: row.id }}
                                    data-sidebar-guide-line=""
                                    className="hover:text-foreground"
                                  >
                                    {tw('settledOnly', { count: row.settled })}
                                  </Link>
                                ) : (
                                  <span data-sidebar-guide-line="">{tw('noSessions')}</span>
                                )}
                              </li>
                            );
                          return renderSession(item, row, position);
                        })}
                      </SidebarMenuSub>
                    </SidebarMenuItem>
                  );
                })}
              </ContextMenuTrigger>
              <ContextMenuPopup>
                {contextRow && 'session' in contextRow && contextSession
                  ? sessionItems(contextSession, contextRow.working)
                  : contextRow && 'projectId' in contextRow
                    ? projectItems(contextRow.projectId)
                    : null}
              </ContextMenuPopup>
            </ContextMenu>
          </SidebarGroup>
        </SidebarContent>
      </nav>
      {archiveRefusal && !editing && !error ? (
        <div className="px-3 text-caption">
          <p className="truncate" title={archiveRefusal.title}>
            {archiveRefusal.title}
          </p>
          <p role="alert" aria-label={archiveRefusal.title} className="text-destructive">
            {ts('archiveActive')}
          </p>
        </div>
      ) : null}
      {error && !editing ? (
        <p role="alert" className="px-3 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      <SidebarFoot />
      {projectActions.confirmation}
      <RenameSessionDialog session={editing} onClose={() => setEditing(null)} />
      {deleting ? (
        <SessionDeletionDialog
          open
          sessionId={deleting.sessionId}
          projectId={deleting.projectId}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            const gone = deleting;
            following.current = { key: gone.sessionId, rows };
            setDeleting(null);
            projectsChanged();
            void router.invalidate();
            if (activeSessionId === gone.sessionId)
              void navigate({
                to: '/projects/$projectId',
                params: { projectId: gone.projectId },
              });
          }}
        />
      ) : null}
    </KitSidebar>
  );
  return <SessionMenuItems.Provider value={sessionItems}>{projectsPane}</SessionMenuItems.Provider>;
}

export function SidebarDrawer({
  model,
  connection,
  open,
  onOpenChange,
  finalFocus,
}: {
  model: SidebarModel;
  connection: ConnectionState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: ComponentProps<typeof DialogContent>['finalFocus'];
}) {
  const shell = useTranslations('Shell');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="mobile-sidebar-dialog"
        position="left"
        showCloseButton={false}
        finalFocus={finalFocus}
      >
        <DialogTitle className="sr-only">{shell('title')}</DialogTitle>
        <Sidebar
          model={model}
          connection={open ? connection : null}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
