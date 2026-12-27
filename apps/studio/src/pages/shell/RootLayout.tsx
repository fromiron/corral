import { ApiError } from '@corral/client';
import type { ProjectSummary } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  type AnswerHost,
  AnswerHostContext,
  Banner,
  BannerTitle,
  Button,
  cn,
  createCorralToastManager,
  EmptyView,
  fontWeights,
  SidebarProvider,
  type SidebarRailProps,
  type ToastMessage,
  ToastProvider,
  ToastViewport,
  Tooltip,
  TooltipProvider,
  useShape,
} from '@corral/react/components';
import { PanelLeft, RefreshCw, Search } from '@corral/react/icons';
import {
  type ErrorComponentProps,
  Link,
  Outlet,
  useBlocker,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { CommandLayer } from '../../CommandPalette.tsx';
import { OPEN_PALETTE, useRegisterCommands } from '../../commandRegistry.ts';
import {
  desktop,
  onTopbarDoubleClick,
  QuitHoldHint,
  ReopenWorkspaceButton,
} from '../../desktop.tsx';
import { useServices } from '../../services.tsx';
import { SESSION_MISSING, ServerUnreachable } from '../../sessionConnection.ts';
import { useShortcutBindings } from '../../shortcutBindings.ts';
import { shortcutLabel } from '../../shortcuts.ts';
import { useWithAssistant } from '../../workbench/assistant.ts';
import { ConnectionIndicator, useConnectionState } from '../../workbench/ConnectionIndicator.tsx';
import { documentStore } from '../../workbench/documents/store.ts';
import { renderCanvas } from '../../workbench/InteractiveCanvasCard.tsx';
import { NewMeetingHost } from '../../workbench/NewMeeting.tsx';
import {
  isLibraryView,
  type LibraryView,
  libraryLink,
  SettingsNavigationContext,
  type SettingsSection,
  sessionIdInPath,
  settingsCandidateOf,
  settingsClosedState,
  settingsItemOf,
  settingsOpenState,
  standaloneSettingsLink,
  validateSettingsOverlay,
  withoutSettings,
  withoutSettingsItem,
  workHref,
} from '../../workbench/navigation.ts';
import { NEW_MEETING } from '../../workbench/newMeetingRequest.ts';
import { useRecordHistoryActions } from '../../workbench/panel/historyActions.ts';
import { changePreferences, usePreferences } from '../../workbench/preferences.ts';
import { useSessionJump, useSessionStep } from '../../workbench/SessionJump.tsx';
import {
  SettingsLeavePrompt,
  SettingsLifecycle,
  SettingsOperationStatus,
  SettingsOverlay,
} from '../../workbench/SettingsLifecycle.tsx';
import { SettingsScreen } from '../../workbench/SettingsScreen.tsx';
import { Sidebar, SidebarDrawer, useCorralSidebar } from '../../workbench/Sidebar.tsx';
import { outsidePage, TopbarPath } from '../../workbench/TopbarPath.tsx';
import { TopbarBar, TopbarFit, TopbarSlotContext } from '../../workbench/TopbarSlot.tsx';
import { appliedAppearance, applyAppearance } from '../../workbench/themes/appearance.ts';
import { personalThemes } from '../../workbench/themes/storage.ts';
import { SessionListUpdates } from '../../workbench/useConversationSignals.ts';
import { useRemembered } from '../Workbench.tsx';

const ROOT_ANSWER_HOST: AnswerHost = { canvas: renderCanvas };

export function RootLayout() {
  const [toasts] = useState(createCorralToastManager);
  const alerts = useTranslations('InAppNotifications');
  return (
    <SettingsLifecycle>
      <AnswerHostContext.Provider value={ROOT_ANSWER_HOST}>
        <ToastProvider manager={toasts.manager}>
          <RootFrame addToast={toasts.add} />
          <ToastViewport labels={{ region: alerts('title'), close: alerts('close') }} />
        </ToastProvider>
      </AnswerHostContext.Provider>
    </SettingsLifecycle>
  );
}

const setSidebarOpen = (sidebarOpen: boolean) => changePreferences({ sidebarOpen });
const setSidebarWidth = (width: string) =>
  changePreferences({ sidebarWidth: Number.parseFloat(width) });

const drawerQuery = '(max-width: 1023px)';
const wideDesktopQuery = '(min-width: 1344px)';
function readSidebarLayout() {
  if (matchMedia(drawerQuery).matches) return 'drawer';
  return matchMedia(wideDesktopQuery).matches ? 'wide' : 'compact';
}

function drawerDestination(href: string) {
  if (!sessionIdInPath(href) || !href.includes('compose=')) return href;
  const url = new URL(href, 'http://corral.local');
  url.searchParams.delete('compose');
  return `${url.pathname}${url.search}${url.hash}`;
}

function RootFrame({ addToast }: { addToast: (message: ToastMessage) => void }) {
  useShortcutBindings();
  const navigate = useNavigate();
  const router = useRouter();
  // How each history entry was reached, for the session frame (workbench/panel/historyActions.ts).
  useRecordHistoryActions();
  const settingsOwner = useRef(crypto.randomUUID()).current;
  const { repository, workspaces, mode, workspaceId, persistent } = useServices();
  const [sessionMissing, setSessionMissing] = useState(false);
  useEffect(() => {
    const expired = () => setSessionMissing(true);
    window.addEventListener(SESSION_MISSING, expired);
    return () => window.removeEventListener(SESSION_MISSING, expired);
  }, []);
  useBlocker({
    shouldBlockFn: () => false,
    enableBeforeUnload: () =>
      Boolean(mode === 'server' && workspaces && documentStore(workspaces).hasUnsaved()),
  });
  const t = useTranslations('Studio');
  const tw = useTranslations('Workbench');
  const tp = useTranslations('CommandPalette');
  const tn = useTranslations('Navigation');
  const commands = useTranslations('Commands');
  const prefs = usePreferences();
  const location = useRouterState({ select: (s) => s.location });
  // Run/Inbox/desktop notifications live for the frame, including settings and narrow dialogs.
  const sidebar = useCorralSidebar(addToast);
  const delegationLinks = useMemo(() => {
    const waiting = new Map(
      sidebar.runs.flatMap((run) =>
        run.hasPendingInteractions && run.sessionId ? [[run.sessionId, run.runId] as const] : [],
      ),
    );
    return sidebar.sessions.flatMap(({ sessionId, parentSessionId, title, delegationOrigin }) =>
      parentSessionId && delegationOrigin
        ? [
            {
              sessionId,
              parentSessionId,
              title,
              delegationOrigin,
              responseRunId: waiting.get(sessionId) ?? null,
            },
          ]
        : [],
    );
  }, [sidebar.sessions, sidebar.runs]);
  const match = useRouterState({ select: (s) => s.matches.at(-1) });
  const data = match?.loaderData as
    | {
        project?: ProjectSummary;
        projectId?: string;
        session?: {
          sessionId: string;
          title: string;
          projectId: string;
          parentSessionId?: string | null;
          archivedAt?: string | null;
        };
      }
    | undefined;
  const overlaySearch = validateSettingsOverlay(location.search);
  const overlay = Boolean(overlaySearch.settings) && Boolean(workHref(location.href));
  const selectedRun = sidebar.runs.find(
    (run) => location.pathname === `/runs/${encodeURIComponent(run.runId)}`,
  );
  const outside = outsidePage(location.pathname);
  const withAssistant = useWithAssistant();
  const projectId =
    location.pathname === '/compare'
      ? (data?.projectId ?? undefined)
      : outside || withAssistant
        ? undefined
        : (data?.project?.projectId ??
          data?.session?.projectId ??
          data?.projectId ??
          (selectedRun
            ? (selectedRun.projectId ??
              sidebar.sessions.find((session) => session.sessionId === selectedRun.sessionId)
                ?.projectId)
            : undefined));
  const project = sidebar.projects.find((item) => item.projectId === projectId) ?? data?.project;
  useSessionJump(sidebar.sessions, projectId);
  useSessionStep(sidebar.projects, sidebar.sessions, location.pathname);
  const entryProjectId = overlay
    ? sidebar.projects.find(
        (item) => item.projectId === (overlaySearch.settingsProject ?? projectId),
      )?.projectId
    : projectId;
  const workLocation = workHref(location.href) ?? '/projects';
  const libraryReturn = location.pathname.startsWith('/library')
    ? workHref((location.search as Record<string, unknown>).returnTo)
    : undefined;
  const [mobileOpen, setMobileOpen] = useState(false);
  const handedOff = useRef(false);
  const closeSettings = useCallback(() => {
    const state = location.state as typeof location.state & {
      settingsOwner?: string;
      settingsOrigin?: number;
      settingsOneShot?: boolean;
    };
    if (
      !state.settingsOneShot &&
      state.settingsOwner === settingsOwner &&
      typeof state.settingsOrigin === 'number' &&
      state.__TSR_index === state.settingsOrigin + 1
    ) {
      router.history.back();
    } else {
      void navigate({
        to: location.pathname,
        search: { ...withoutSettings(location.search), newSession: undefined },
        hash: location.hash,
        replace: true,
        resetScroll: false,
        state: settingsClosedState,
      });
    }
  }, [location, navigate, router, settingsOwner]);
  const usage = useTranslations('Usage');
  const settingsNavigation = useMemo(
    () => ({
      projects: sidebar.projects,
      projectId: entryProjectId,
      returnTo: workLocation,
      search: { ...(entryProjectId ? { projectId: entryProjectId } : {}), returnTo: workLocation },
      overlay,
      section: overlay ? overlaySearch.settings : undefined,
      close: overlay ? closeSettings : undefined,
      finishFirstModel: async () => {
        const origin = router.state.location;
        if (origin.pathname === '/assistant') return closeSettings();
        if (!overlay || !entryProjectId || origin.search.settings !== 'models') return;
        const empty = await repository
          .listProjects()
          .then(async (projects) => {
            const empty = repository.sessionInventory
              ? (await repository.sessionInventory()).length === 0
              : (
                  await Promise.all(projects.map((p) => repository.listSessions(p.projectId)))
                ).every((rows) => rows.length === 0);
            return projects.some((p) => p.projectId === entryProjectId && !p.archivedAt) && empty;
          })
          .catch(() => false);
        if (empty && router.state.location.href === origin.href)
          await navigate({
            to: '/projects/$projectId',
            params: { projectId: entryProjectId },
            search: { newSession: true },
            replace: true,
            state: settingsClosedState,
          });
      },
      item: overlay ? settingsItemOf(location.state) : undefined,
      candidate: overlay ? settingsCandidateOf(location.state) : undefined,
      link: (
        section: SettingsSection | LibraryView,
        targetProject = entryProjectId,
        item?: string,
        candidate?: string,
      ) => {
        if (isLibraryView(section))
          return libraryLink(
            section,
            {
              ...(targetProject ? { project: targetProject } : {}),
              returnTo: libraryReturn ?? workLocation,
            },
            item,
          );
        // A screen that cannot hold settings takes the settings address,
        // which the router replaces with settings over Projects.
        if (!workHref(location.href))
          return standaloneSettingsLink(section, {
            ...(targetProject ? { projectId: targetProject } : {}),
            returnTo: workLocation,
          });
        return {
          to: location.pathname,
          search: { ...location.search, settings: section, settingsProject: targetProject },
          hash: location.hash,
          replace: overlay,
          resetScroll: false as const,
          state: (previous: typeof location.state) =>
            settingsOpenState(previous, {
              overlay,
              owner: settingsOwner,
              oneShot: Boolean(location.search.newSession),
              item,
              candidate,
            }),
        };
      },
      selectProject: overlay
        ? (target: string) => {
            void navigate({
              to: location.pathname,
              search: { ...location.search, settingsProject: target || undefined },
              hash: location.hash,
              replace: true,
              resetScroll: false,
              // The chosen resource belongs to the project Manage opened.
              state: withoutSettingsItem,
            });
          }
        : undefined,
    }),
    [
      closeSettings,
      entryProjectId,
      libraryReturn,
      location,
      navigate,
      overlay,
      overlaySearch.settings,
      repository,
      router,
      settingsOwner,
      sidebar.projects,
      workLocation,
    ],
  );
  // Outside a project the path is the screen's own name; inside, project then this page.
  const pageTitle = outside ? '' : (data?.session?.title ?? (selectedRun ? tn('runDetails') : ''));
  const [sidebarLayout, setSidebarLayout] = useState(readSidebarLayout);
  const narrow = sidebarLayout === 'drawer';
  const desktopPaneOpen = !narrow && prefs.sidebarOpen;
  const showTopbarConnection = narrow ? !mobileOpen : !desktopPaneOpen;
  const connection = useConnectionState();
  const toggleSidebar = () => {
    if (narrow) setMobileOpen((open) => !open);
    else setSidebarOpen(!prefs.sidebarOpen);
  };
  const sidebarWidth = prefs.sidebarWidth ?? (sidebarLayout === 'compact' ? 220 : 256);
  const shape = useShape();
  useRegisterCommands('sidebar', [
    {
      id: 'view:usage',
      title: usage('heading'),
      group: commands('groups.view'),
      run: () => void navigate(settingsNavigation.link('usage')),
    },
    {
      id: 'view:sidebar',
      title: (narrow ? mobileOpen : prefs.sidebarOpen)
        ? commands('hideSidebar')
        : commands('showSidebar'),
      group: commands('groups.view'),
      shortcutId: 'view.sidebar',
      shortcut: shortcutLabel('view.sidebar'),
      run: toggleSidebar,
    },
  ]);
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  const paletteFallback = useCallback(
    () =>
      narrow ? sidebarTrigger.current : document.querySelector<HTMLElement>('[data-app-search]'),
    [narrow],
  );
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [crumbsSlot, setCrumbsSlot] = useState<HTMLElement | null>(null);
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const [titled, setTitled] = useState(false);
  const topbarSlots = useMemo(
    () => ({
      actions: slot,
      crumbs: crumbsSlot,
      title: titleSlot,
      claimTitle: (node: HTMLElement | null) => {
        if (!node) return undefined;
        setTitled(true);
        return () => setTitled(false);
      },
    }),
    [slot, crumbsSlot, titleSlot],
  );
  const openSessionId = sessionIdInPath(match?.pathname ?? '');
  const openSession = useCallback(
    (sessionId: string) => void navigate({ to: '/sessions/$sessionId', params: { sessionId } }),
    [navigate],
  );
  const scope = `${mode}:${workspaceId ?? (persistent ? 'local' : 'demo')}`;
  const [lastSession, rememberSession] = useRemembered<string | null>(
    `corral:last-session:${scope}:${sidebar.current}`,
    null,
  );
  const activeSession =
    data?.session &&
    !data.session.archivedAt &&
    data.session.projectId === sidebar.current &&
    data.session.sessionId === openSessionId
      ? openSessionId
      : undefined;
  useEffect(() => {
    if (activeSession && activeSession !== lastSession) rememberSession(activeSession);
  }, [activeSession, lastSession, rememberSession]);
  const recent =
    activeSession ??
    sidebar.sessions.find(
      (item) =>
        item.sessionId === lastSession && item.projectId === sidebar.current && !item.archivedAt,
    )?.sessionId;
  const navigation = useMemo(() => ({ ...sidebar, recent }), [sidebar, recent]);
  useEffect(() => {
    const queries = [matchMedia(drawerQuery), matchMedia(wideDesktopQuery)];
    const update = () => {
      setSidebarLayout(readSidebarLayout());
      setMobileOpen(false);
    };
    for (const query of queries) query.addEventListener('change', update);
    return () => {
      for (const query of queries) query.removeEventListener('change', update);
    };
  }, []);
  const destination = drawerDestination(location.href);
  useEffect(() => {
    void destination;
    setMobileOpen(false);
  }, [destination]);
  // The narrow sidebar gives way to the palette or new-meeting dialog it opened, and leaves
  // focus to that dialog instead of pulling it back to the sidebar button.
  useEffect(() => {
    const handOff = () => {
      handedOff.current = true;
      setMobileOpen(false);
    };
    window.addEventListener(OPEN_PALETTE, handOff);
    window.addEventListener(NEW_MEETING, handOff);
    return () => {
      window.removeEventListener(OPEN_PALETTE, handOff);
      window.removeEventListener(NEW_MEETING, handOff);
    };
  }, []);
  useEffect(() => {
    if (mobileOpen) handedOff.current = false;
  }, [mobileOpen]);
  // The desktop window and its title bar buttons follow the page's theme, named or not, on every
  // apply (a preview draft included).
  useEffect(
    () => appliedAppearance.subscribe(({ dark }) => void desktop?.theme(dark).catch(() => {})),
    [],
  );
  const { theme, palette } = prefs;
  useEffect(() => {
    // The OS brightness (for system) and an edit of the applied personal theme repaint too.
    const update = () => applyAppearance({ theme, palette });
    update();
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', update);
    const stop = personalThemes.subscribe(update);
    return () => {
      media.removeEventListener('change', update);
      stop();
    };
  }, [theme, palette]);
  const railProps = useMemo<SidebarRailProps>(
    () => ({
      role: 'separator',
      'aria-label': tw('resizeSidebar'),
      'aria-orientation': 'vertical',
      'aria-valuenow': sidebarWidth,
      'aria-valuemin': 220,
      'aria-valuemax': 420,
      tabIndex: 0,
      tooltipContent: (
        <span className="flex flex-col items-start gap-2">
          <span className="trim-label">{tw('sidebarResizeHint')}</span>
          <span className="trim-label">{tw('sidebarCollapseHint')}</span>
        </span>
      ),
    }),
    [sidebarWidth, tw],
  );
  return (
    <TooltipProvider>
      <SettingsNavigationContext.Provider value={settingsNavigation}>
        <TopbarSlotContext.Provider value={topbarSlots}>
          <TopbarFit>
            <SidebarProvider
              className="app-shell min-h-0"
              data-sidebar-open={desktopPaneOpen}
              persist={false}
              shortcut={null}
              mobileBreakpoint={0}
              open={prefs.sidebarOpen}
              onOpenChange={setSidebarOpen}
              width={`${sidebarWidth}px`}
              onWidthChange={setSidebarWidth}
              minWidth={220}
              maxWidth={420}
            >
              <div inert={overlay} className="contents">
                {match?.status === 'success' &&
                (match.routeId === '/projects/$projectId' ||
                  match.routeId === '/sessions/$sessionId') ? (
                  <Button
                    render={<a href="#studio-main" />}
                    className="fixed start-3 top-3 z-50 -translate-y-[calc(100%+1rem)] focus:translate-y-0"
                    onClick={(event) => {
                      event.preventDefault();
                      document.getElementById('studio-main')?.focus();
                    }}
                  >
                    {tw('skipToMain')}
                  </Button>
                ) : null}
                {narrow ? (
                  <SidebarDrawer
                    model={navigation}
                    connection={connection}
                    open={mobileOpen}
                    onOpenChange={setMobileOpen}
                    finalFocus={() => (handedOff.current ? false : sidebarTrigger.current)}
                  />
                ) : (
                  <Sidebar
                    model={navigation}
                    railProps={railProps}
                    connection={desktopPaneOpen ? connection : null}
                  />
                )}
                {/* The kit's SidebarInset recipe, on a div: each page renders its own <main>. Beside
                  the inset sidebar the work sits one surface up; a narrow drawer leaves the floor. */}
                <div
                  data-focus-region="page"
                  className={cn(
                    'app-main relative overflow-hidden bg-background',
                    'peer-data-[variant=inset]:m-2 peer-data-[variant=inset]:peer-data-[side=left]:ml-0',
                    'transition-[margin] duration-(--duration-fast)',
                    shape.bgRadius >= 20
                      ? 'peer-data-[variant=inset]:rounded-3xl'
                      : 'peer-data-[variant=inset]:rounded-xl',
                    'peer-data-[variant=inset]:bg-surface-2 peer-data-[variant=inset]:shadow-surface-2',
                  )}
                >
                  {/* A title bar's double click is a pointer convenience; the window menu does the same. */}
                  <TopbarBar className="app-topbar" onDoubleClick={onTopbarDoubleClick}>
                    {/* The outline's one h1: a list page's own title stands in for it (index.css). */}
                    <h1 className="app-name sr-only">{t('title')}</h1>
                    <Tooltip content={tw('expandSidebar')} shortcut={shortcutLabel('view.sidebar')}>
                      <Button
                        ref={sidebarTrigger}
                        variant="ghost"
                        size="icon-compact"
                        aria-label={tw('expandSidebar')}
                        className="app-sidebar-trigger"
                        onClick={toggleSidebar}
                      >
                        <PanelLeft />
                      </Button>
                    </Tooltip>
                    <TopbarPath
                      pathname={location.pathname}
                      projects={sidebar.projects}
                      projectId={projectId}
                      project={project}
                      pageTitle={pageTitle}
                      sessions={sidebar.sessions}
                      runs={sidebar.runs}
                      sessionId={
                        openSessionId && data?.session
                          ? decodeURIComponent(openSessionId)
                          : undefined
                      }
                      parentSessionId={data?.session?.parentSessionId}
                      onOpenSession={openSession}
                      crumbs={setCrumbsSlot}
                      title={setTitleSlot}
                      titled={titled}
                      assistant={withAssistant}
                    />
                    <div
                      ref={setSlot}
                      data-topbar-part="actions"
                      className="app-topbar-actions ml-auto flex shrink-0 items-center gap-1"
                    />
                    {showTopbarConnection && <ConnectionIndicator state={connection} />}
                    {narrow && (
                      <Tooltip content={tp('button')} shortcut={shortcutLabel('palette')}>
                        <Button
                          variant="ghost"
                          size="icon-compact"
                          data-app-search=""
                          aria-label={tp('button')}
                          onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE))}
                        >
                          <Search />
                        </Button>
                      </Tooltip>
                    )}
                  </TopbarBar>
                  <SettingsOperationStatus />
                  {sessionMissing ? (
                    <Banner status="warning" size="compact">
                      <BannerTitle>{t('sessionMissing')}</BannerTitle>
                    </Banner>
                  ) : null}
                  <div className="app-outlet">
                    <DelegationNavigation.Provider value={delegationLinks}>
                      <SessionListUpdates.Provider value={sidebar}>
                        <Outlet />
                      </SessionListUpdates.Provider>
                    </DelegationNavigation.Provider>
                    {!overlay ? <SettingsLeavePrompt /> : null}
                  </div>
                </div>
              </div>
              <CommandLayer
                runs={sidebar.runs}
                sessions={sidebar.sessions}
                projects={sidebar.projects}
                projectId={projectId}
                fallbackFocus={paletteFallback}
              />
              <NewMeetingHost />
              <QuitHoldHint />
              {overlay && overlaySearch.settings ? (
                <SettingsOverlay value>
                  <SessionListUpdates.Provider value={sidebar}>
                    <SettingsScreen
                      section={overlaySearch.settings}
                      inbox={sidebar.inbox}
                      narrow={narrow}
                      width={sidebarWidth}
                    />
                  </SessionListUpdates.Provider>
                </SettingsOverlay>
              ) : null}
            </SidebarProvider>
          </TopbarFit>
        </TopbarSlotContext.Provider>
      </SettingsNavigationContext.Provider>
    </TooltipProvider>
  );
}

const LONE_VIEW = 'mx-auto grid min-h-[70dvh] w-full max-w-xl content-center p-6';

export function NotFoundView() {
  const t = useTranslations('Studio');
  return (
    <main className={LONE_VIEW}>
      <EmptyView
        title={<h2 className="m-0">{t('notFound')}</h2>}
        action={{ label: t('backToProject'), render: <Link to="/" /> }}
      />
    </main>
  );
}

export function ErrorView({ error }: ErrorComponentProps) {
  const t = useTranslations('Studio');
  const failureText = useFailureText();
  const router = useRouter();
  if (error instanceof ApiError && error.code === 'SESSION_INVALID') return <SessionMissingView />;
  return (
    <main role="alert" className={LONE_VIEW}>
      <EmptyView
        title={
          <h2 className="m-0">
            {error instanceof ApiError && error.status === 429
              ? t('tooManyRequests')
              : error instanceof ServerUnreachable
                ? error.message
                : failureText(error, t('pageFailed'))}
          </h2>
        }
        action={{
          before: (
            <Button variant="ghost" size="compact" render={<Link to="/" />}>
              {t('backToProject')}
            </Button>
          ),
          label: t('retry'),
          onClick: () => void router.invalidate(),
        }}
      />
    </main>
  );
}

export function PageErrorView(props: ErrorComponentProps) {
  if (props.error instanceof ApiError && props.error.code === 'SESSION_INVALID')
    return (
      <main className="flex flex-col items-start gap-3 p-6">
        <ReopenWorkspaceButton />
      </main>
    );
  return <ErrorView {...props} />;
}

/** Server mode without a session: nothing can be read, so say how to get one. */
export function SessionMissingView() {
  const t = useTranslations('Studio');
  return (
    <main className="flex flex-col items-start gap-3 p-6">
      <h1 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('title')}
      </h1>
      <p role="alert" className="text-body text-danger">
        {t('sessionMissing')}
      </p>
      <ReopenWorkspaceButton />
    </main>
  );
}

import { DelegationNavigation } from '../../workbench/DelegationLines.tsx';
