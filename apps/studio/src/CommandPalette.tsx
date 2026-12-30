import type { NeedsYouItem } from '@corral/contracts';
import type { ListedSession, ProjectSummary, RunSummary } from '@corral/core';
import { useFailureText } from '@corral/react';

import {
  Button,
  CommandMenu,
  CommandMenuDialog,
  CommandMenuEmpty,
  CommandMenuFilters,
  CommandMenuInput,
  CommandMenuItem,
  type CommandMenuItemData,
  CommandMenuList,
  cn,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
  Kbd,
  usePresenceWord,
} from '@corral/react/components';
import { GitPullRequest } from '@corral/react/icons';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import {
  Fragment,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import {
  type AppCommand,
  harnessCommands,
  OPEN_PALETTE,
  type PaletteRequest,
  registeredCommands,
  runShortcut,
  useRegisterCommands,
  useRegisteredCommands,
} from './commandRegistry.ts';
import { rankCommands } from './commands.ts';
import { newConversationTarget } from './compareEntry.ts';
import { rememberDemoOrigin } from './demo/navigation.ts';
import { desktop } from './desktop.tsx';
import { currentProject, projectName } from './projects.ts';
import { useServices } from './services.tsx';
import {
  bindingError,
  readShortcutBindings,
  useShortcutBindings,
  writeShortcutBindings,
} from './shortcutBindings.ts';
import {
  effectiveShortcuts,
  isRegionKey,
  LOCAL_KEYS,
  passesTyping,
  pressedKey,
  SHORTCUTS,
  type ShortcutId,
  shortcutFor,
  shortcutKeys,
  shortcutLabel,
} from './shortcuts.ts';
import { useAssistant } from './workbench/assistant.ts';
import { ANNOTATE_SHORTCUT } from './workbench/browser/annotate.tsx';
import { holdPages } from './workbench/browser/overlap.ts';
import { returnFocusToPage } from './workbench/browser/pageFocus.ts';
import { inboxEntries, OPEN_AT_ONCE, settlePlaces } from './workbench/inbox.ts';
import { modalConfirmationOpen } from './workbench/modalConfirmation.ts';
import {
  LIBRARY_VIEWS,
  SETTINGS_GROUPS,
  sessionIdInPath,
  settingsInteractionBlocked,
  useSettingsNavigation,
} from './workbench/navigation.ts';
import { openNewMeeting } from './workbench/newMeetingRequest.ts';
import { inboxDestination } from './workbench/notifications.ts';
import { usePreferences } from './workbench/preferences.ts';
import { openPrReview, prReviewFailure } from './workbench/prReview.ts';
import { cycleRegion } from './workbench/regionFocus.ts';
import { loadRunIdentities, runIdentity, runIdentityText } from './workbench/runIdentity.ts';
import { SessionSearchDialog } from './workbench/SessionSearchDialog.tsx';
import { useSettingsSectionLabel } from './workbench/SettingsNavigation.tsx';
import { useSettingsRowTarget } from './workbench/settingsRowTarget.ts';
import { useSessionAge } from './workbench/useSessionAge.ts';

const recentUse = (session: ListedSession) =>
  Math.max(Date.parse(session.updatedAt) || 0, Date.parse(session.readState?.openedAt ?? '') || 0);

/**
 * Global shortcuts and window commands are held back while settings hold the screen or a modal
 * confirmation is up (features/session-panel.md "실행 조작이 서는 곳").
 */
function held(): boolean {
  return settingsInteractionBlocked() || modalConfirmationOpen();
}

/** True while the user types in a field or composes with an IME: global keys stay quiet. */
function typing(event: globalThis.KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === 229) return true;
  const target = event.target as HTMLElement | null;
  return Boolean(
    target &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)),
  );
}

/** Where session search looks: the sidebar's own lists, so the palette reads nothing twice. */
interface SessionSource {
  inboxItems?: readonly NeedsYouItem[] | undefined;
  sessions?: readonly ListedSession[];
  projects?: readonly ProjectSummary[];
  /** The project of the open screen; undefined outside any project. */
  projectId?: string | undefined;
}
const NO_INBOX: readonly NeedsYouItem[] = [];
const NO_SESSIONS: readonly ListedSession[] = [];
const NO_PROJECTS: readonly ProjectSummary[] = [];
const NO_RUNS: readonly RunSummary[] = [];
const SESSION_VIEWS = ['panel:changes', 'view.brief', 'panel:checks', 'panel:trace'];

/**
 * ⌘K / Ctrl+K command palette and ? shortcut help for the whole Studio (roadmap UX-A5).
 * A kit dialog: focus stays inside, Escape closes it from any control, IME safe; focus returns
 * where it was on close.
 */
export function CommandLayer({
  inboxItems,
  runs,
  sessions,
  projects,
  projectId,
  fallbackFocus,
}: SessionSource & {
  runs: readonly RunSummary[];
  /** Where focus returns when the opener has gone, as the narrow sidebar's field does. */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const bindings = useShortcutBindings();
  const [palette, setPalette] = useState<PaletteRequest | null>(null);
  const [help, setHelp] = useState(false);
  const [sessionSearch, setSessionSearch] = useState<string | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const { browser } = useServices();
  // The browser tab whose page the palette or help was opened from: the focus goes back there.
  const pageReturn = useRef<string | null>(null);
  const open = useCallback((which: 'palette' | 'help', request: PaletteRequest = {}) => {
    returnTo.current = document.activeElement as HTMLElement | null;
    pageReturn.current = null;
    if (which === 'palette') setPalette(request);
    else setHelp(true);
  }, []);
  const restoreFocus = useCallback(() => {
    const target = returnTo.current;
    queueMicrotask(() => {
      const opener = target?.isConnected && target !== document.body && !target.closest('[inert]');
      (opener ? target : fallbackFocus?.())?.focus();
    });
  }, [fallbackFocus]);
  const close = useCallback(() => {
    setPalette(null);
    setHelp(false);
    restoreFocus();
    const page = pageReturn.current;
    pageReturn.current = null;
    if (page && browser) returnFocusToPage(browser, page, returnTo.current);
  }, [restoreFocus, browser]);
  useEffect(() => {
    const show = (event: Event) => {
      if (!held()) open('palette', (event as CustomEvent<PaletteRequest | null>).detail ?? {});
    };
    const search = (event: Event) => {
      if (held()) return;
      setPalette(null);
      setSessionSearch((event as CustomEvent<string>).detail ?? '');
    };
    window.addEventListener('corral:search-sessions', search);
    window.addEventListener(OPEN_PALETTE, show);
    return () => {
      window.removeEventListener(OPEN_PALETTE, show);
      window.removeEventListener('corral:search-sessions', search);
    };
  }, [open]);
  useEffect(() => {
    const onRegionKey = (event: globalThis.KeyboardEvent) => {
      if (!isRegionKey(event)) return;
      event.stopPropagation();
      if (!held() && !palette && !help && cycleRegion(event.shiftKey ? -1 : 1))
        event.preventDefault();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (held()) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (help && event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      const hit = shortcutFor(event);
      if (typing(event) && !(hit && passesTyping(hit.id, event.target as Element | null))) return;
      if (hit?.id === 'search.conversation') {
        const target = event.target;
        if (
          !(target instanceof Element) ||
          (target !== document.body &&
            !target.closest('[data-chat-view], [data-conversation-find]'))
        )
          return;
      }
      if (hit?.id === 'palette') {
        event.preventDefault();
        if (palette) close();
        else open('palette');
      } else if (hit?.id === 'help' || (event.key === '?' && !typing(event))) {
        if (palette || help) return;
        event.preventDefault();
        open('help');
      } else if (hit && !palette && !help && runShortcut(hit.id, hit.digit)) {
        event.preventDefault();
      }
    };
    document.addEventListener('keydown', onRegionKey);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onRegionKey);
      window.removeEventListener('keydown', onKey);
    };
  }, [palette, help, open, close]);
  useGlobalCommands(() => open('help'), runs, projectId);
  const commands = useRegisteredCommands();
  const views =
    desktop && !palette && !help && sessionSearch === null
      ? SESSION_VIEWS.filter((id) =>
          commands.some(
            (command) => !command.disabled && (command.id === id || command.shortcutId === id),
          ),
        ).join(',')
      : '';
  useEffect(() => {
    const host = desktop;
    if (!host) return;
    const shortcuts = effectiveShortcuts(bindings);
    const sync = () => {
      const field = document.activeElement as HTMLElement | null;
      const blocked = held() || document.querySelector('[data-shortcut-capture="true"]');
      const editing =
        field?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(field?.tagName ?? '');
      const map = blocked
        ? {}
        : editing
          ? Object.fromEntries(
              Object.entries(shortcuts).filter(([id]) => passesTyping(id as ShortcutId, field)),
            )
          : shortcuts;
      void host.shortcuts(map, blocked || !views ? [] : views.split(',')).catch(() => {});
    };
    sync();
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', sync);
    window.addEventListener('corral:shortcut-context', sync);
    return () => {
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', sync);
      window.removeEventListener('corral:shortcut-context', sync);
    };
  }, [bindings, views]);
  // A browser tab's page passes the app's shortcuts to the app (features/browser-tab.md 포커스와
  // 키보드): all of them, as the person bound them, whatever has the focus in the app.
  useEffect(() => {
    void browser?.setShortcuts(effectiveShortcuts(bindings)).catch(() => {});
  }, [browser, bindings]);
  useEffect(
    () =>
      browser?.onEvent((event) => {
        if (event.type !== 'shortcut' || held()) return;
        const before = document.activeElement;
        if (event.id === 'palette' || event.id === 'help') {
          if (event.id === 'palette' && palette) close();
          else if (!palette && !help) {
            open(event.id);
            pageReturn.current = event.tabId;
          }
          return;
        }
        // The annotation mode is that tab's: its overlay takes the focus once it shows.
        if (event.id === 'browser.annotate') {
          window.dispatchEvent(
            new CustomEvent(ANNOTATE_SHORTCUT, { detail: { tabId: event.tabId } }),
          );
          return;
        }
        runShortcut(event.id as ShortcutId, event.digit);
        returnFocusToPage(browser, event.tabId, before);
      }),
    [browser, palette, help, open, close],
  );
  // The desktop menu asks for commands by name; they run like their shortcuts.
  useEffect(
    () =>
      desktop?.onCommand((id) => {
        if (held()) return;
        if (id === 'palette') open('palette');
        else if (id === 'help') open('help');
        else if (SESSION_VIEWS.includes(id)) {
          if (views.split(',').includes(id))
            void registeredCommands()
              .find(
                (command) => !command.disabled && (command.id === id || command.shortcutId === id),
              )
              ?.run();
        } else runShortcut(id as ShortcutId);
      }),
    [open, views],
  );
  return (
    <>
      {palette ? (
        <Palette
          initialQuery={palette.query}
          inboxItems={inboxItems}
          runs={runs}
          sessions={sessions}
          projects={projects}
          projectId={projectId}
          onClose={close}
          onHelp={() => {
            setPalette(null);
            setHelp(true);
          }}
        />
      ) : null}
      <SessionSearchDialog
        open={sessionSearch !== null}
        initialQuery={sessionSearch ?? ''}
        onOpenChange={(open) => {
          if (!open) {
            setSessionSearch(null);
            restoreFocus();
          }
        }}
      />
      {help ? <ShortcutHelp onClose={close} /> : null}
    </>
  );
}

/** Commands that work everywhere in Studio: new session, the sidebar, settings, history. */
function useGlobalCommands(showHelp: () => void, runs: readonly RunSummary[], projectId?: string) {
  const navigation = useSettingsNavigation();
  const t = useTranslations('Commands');
  const th = useTranslations('Harness');
  const projectsText = useTranslations('Projects');
  const libraryText = useTranslations('Library');
  const panels = useTranslations('Docking');
  const navigate = useNavigate();
  const { runFor, sessionFor } = useServices();
  const location = useRouterState({ select: (state) => state.location });
  const sessionId = sessionIdInPath(location.pathname);
  const explicitRun =
    /^\/runs\/([^/]+)/.exec(location.pathname)?.[1] ??
    (typeof location.search.run === 'string' ? location.search.run : null);
  const runId =
    explicitRun ?? (sessionId ? runs.find((run) => run.sessionId === sessionId)?.runId : null);
  const session = runId ? runFor(runId) : sessionFor(sessionId ?? 'navigation');
  const events = useStore(session, (state) => state.events);
  useRegisterCommands(
    'extensions',
    harnessCommands(events, th('extensionNotice'), th('startupOnly')),
  );
  const choosingProject = location.pathname === '/compare' && !projectId;
  const ts = useTranslations('Shell');
  const go = t('groups.go');
  const sectionLabel = useSettingsSectionLabel();
  useRegisterCommands('global', [
    {
      id: 'session:new',
      title: choosingProject ? ts('chooseConversationProject') : t('newSession'),
      group: t('groups.session'),
      slash: 'new',
      shortcutId: 'session.new',
      shortcut: shortcutLabel('session.new'),
      run: () =>
        navigate(
          newConversationTarget(location.pathname === '/compare' ? projectId : currentProject()),
        ),
    },
    ...(sessionId
      ? []
      : [
          {
            id: 'go:run',
            title: t('openPanel', { panel: panels('run') }),
            group: go,
            run: () => navigate({ to: '/run' }),
          } satisfies AppCommand,
        ]),
    {
      id: 'go:settings',
      title: t('settings'),
      group: go,
      shortcutId: 'settings',
      shortcut: shortcutLabel('settings'),
      run: () => navigate(navigation.link('general')),
    },
    {
      id: 'settings:change-theme',
      title: t('changeTheme'),
      group: t('groups.settings'),
      run: () => navigate(navigation.link('general', navigation.projectId, 'row:theme')),
    },
    ...SETTINGS_GROUPS.flatMap((group) =>
      group.items.map(
        (section): AppCommand => ({
          id: `settings:${section}`,
          title: sectionLabel(section),
          group: t('groups.settings'),
          keywords: [t('settings')],
          run: () => navigate(navigation.link(section, navigation.projectId)),
        }),
      ),
    ),
    ...navigation.projects.map(
      (project): AppCommand => ({
        id: `settings:project:${project.projectId}`,
        title: t('projectSettings', { name: projectName(project, projectsText('defaultName')) }),
        group: t('groups.settings'),
        keywords: [t('settings')],
        run: () => navigate(navigation.link('project', project.projectId)),
      }),
    ),
    ...LIBRARY_VIEWS.map(
      (view): AppCommand => ({
        id: `library:${view}`,
        title: sectionLabel(view),
        group: libraryText('title'),
        keywords: [libraryText('title'), t('settings')],
        run: () => navigate(navigation.link(view)),
      }),
    ),
    {
      id: 'go:back',
      title: t('back'),
      group: go,
      shortcutId: 'nav.back',
      shortcut: shortcutLabel('nav.back'),
      run: () => window.history.back(),
    },
    {
      id: 'go:forward',
      title: t('forward'),
      group: go,
      shortcutId: 'nav.forward',
      shortcut: shortcutLabel('nav.forward'),
      run: () => window.history.forward(),
    },
    {
      id: 'help:shortcuts',
      title: t('shortcuts'),
      group: t('groups.help'),
      slash: 'help',
      shortcut: shortcutLabel('help'),
      run: showHelp,
    },
  ]);
}

const everyRow = () => true;

const PR_NUMBER = /^#([1-9]\d{0,8})$/;
const PR_REVIEW = 'pr-review';

/** While a dialog covers the screen a browser tab's page is a picture. */
function HoldPages() {
  useEffect(() => holdPages(), []);
  return null;
}

/** The palette itself. It can widen session search from the open project to all projects. */
export function Palette({
  onClose,
  onHelp,
  initialQuery = '',
  inboxItems = NO_INBOX,
  runs = NO_RUNS,
  sessions = NO_SESSIONS,
  projects = NO_PROJECTS,
  projectId,
}: SessionSource & {
  runs?: readonly RunSummary[];
  onClose: () => void;
  onHelp: () => void;
  initialQuery?: string | undefined;
}) {
  const navigation = useSettingsNavigation();
  const t = useTranslations('CommandPalette');
  const failureText = useFailureText();
  const tp = useTranslations('Projects');
  const ts = useTranslations('SessionSearch');
  const ti = useTranslations('RunIdentity');
  const inbox = useTranslations('Inbox');
  const status = usePresenceWord();
  const ago = useSessionAge();
  const format = useFormatter();
  const navigate = useNavigate();
  const services = useServices();
  const assistant = useAssistant();
  const [query, setQuery] = useState(initialQuery);
  const [heldOrder, holdOrder] = useState<Pick<AppCommand, 'id' | 'title' | 'group'>[] | null>(
    null,
  );
  // Inside a project, session search starts there; anywhere else it starts on all projects.
  const here = projectId ?? currentProject();
  const hereProject = projects.find((project) => project.projectId === here);
  const [scope, setScope] = useState<'project' | 'all'>(projectId ? 'project' : 'all');
  const searchAll = scope === 'all' || !hereProject;
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [dynamic, setDynamic] = useState<AppCommand[]>([]);
  const [pullRequestsIn, setPullRequestsIn] = useState<string | null>(null);
  const [runDetails, setRunDetails] = useState<Record<string, RunSummary>>({});
  const registered = useRegisteredCommands();
  const inputRef = useRef<HTMLInputElement>(null);
  const [reviewOpening, setReviewOpening] = useState<{
    number: number;
    failure: string | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    const automation = services.mode === 'server' ? services.automation : undefined;
    void automation?.prImages(here).then(
      (images) => {
        if (live) setPullRequestsIn(images.originRepository ? here : null);
      },
      () => {},
    );
    void Promise.all([
      services.transport.listRuns(),
      services.repository.listProjects(),
      services.repository.listSessions(currentProject()),
    ]).then(
      async ([runs, allProjects, projectSessions]) => {
        const shownRuns = runs.slice(0, 20);
        const identities = await loadRunIdentities(
          shownRuns,
          runs,
          projectSessions,
          (id) => services.transport.getRunSnapshot(id),
          false,
        );
        if (!live) return;
        setRunDetails(Object.fromEntries(shownRuns.map((run) => [`run:${run.runId}`, run])));
        setDynamic([
          // switch to any active project but the current one.
          ...allProjects
            .filter((p) => !p.archivedAt && p.projectId !== currentProject())
            .map(
              (p): AppCommand => ({
                id: `project:${p.projectId}`,
                title: tp('switchTo', { name: projectName(p, tp('defaultName')) }),
                group: t('groups.projects'),
                keywords: ['project', '프로젝트'],
                run: () =>
                  navigate({ to: '/projects/$projectId', params: { projectId: p.projectId } }),
              }),
            ),
          ...shownRuns.map(
            (r): AppCommand => ({
              id: `run:${r.runId}`,
              title: ti('open', {
                name: runIdentityText(
                  identities[r.runId] ?? runIdentity(r, runs, projectSessions, null, false),
                  ti('unnamed'),
                  (number) => ti('number', { number }),
                ),
              }),
              group: t('groups.runs'),
              keywords: [r.status, r.runId],
              run: () => navigate({ to: '/runs/$runId', params: { runId: r.runId } }),
            }),
          ),
        ]);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [services, navigate, t, tp, ti, here]);

  // Session search matches titles and purposes (keywords) in the chosen scope.
  const names = useMemo(
    () => new Map(projects.map((p) => [p.projectId, projectName(p, tp('defaultName'))])),
    [projects, tp],
  );
  const sessionCommands = useMemo(
    () =>
      sessions
        .filter((x) => !x.archivedAt && (searchAll || x.projectId === here))
        .map((x) => ({ x, used: recentUse(x) }))
        .toSorted((a, b) => b.used - a.used)
        .map(({ x }) => x)
        .map(
          (x): AppCommand => ({
            id: `session:${x.sessionId}`,
            title: x.title,
            group: t('groups.sessions'),
            keywords: [x.objective],
            run: () =>
              navigate({
                to: '/sessions/$sessionId',
                params: { sessionId: x.sessionId },
              }),
          }),
        ),
    [sessions, searchAll, here, t, navigate],
  );
  const sessionDetails = useMemo(() => {
    const latest = new Map(runs.toReversed().map((run) => [run.sessionId, run.status]));
    return new Map<string, string>(
      sessions.map((x) => {
        const state = latest.get(x.sessionId);
        return [
          `session:${x.sessionId}`,
          [
            searchAll ? names.get(x.projectId) : null,
            state && state !== 'succeeded' ? status(state) : null,
            ago(x.updatedAt),
          ]
            .filter(Boolean)
            .join(' · '),
        ] as const;
      }),
    );
  }, [searchAll, sessions, names, runs, status, ago]);

  const commands = useMemo<AppCommand[]>(() => {
    const meeting: AppCommand[] = hereProject
      ? [
          {
            id: 'create:meeting',
            title: t('newMeeting', { name: projectName(hereProject, tp('defaultName')) }),
            group: t('groups.create'),
            keywords: ['meeting', '회의'],
            run: () => openNewMeeting(hereProject.projectId),
          },
        ]
      : [];
    const go: AppCommand[] = [
      ...(assistant.client
        ? [
            {
              id: 'go:assistant',
              title: assistant.name,
              group: t('groups.go'),
              keywords: ['assistant', '비서'],
              run: () => navigate({ to: '/assistant' }),
            } satisfies AppCommand,
          ]
        : []),
      {
        id: 'go:inbox',
        title: t('needsYou'),
        group: t('groups.go'),
        keywords: ['inbox', 'pending', '확인'],
        run: () => navigate({ to: '/inbox' }),
      },
      ...(pullRequestsIn && pullRequestsIn === here
        ? [
            {
              id: 'go:pull-requests',
              title: tp('tab.pullRequests'),
              group: t('groups.go'),
              keywords: ['pull request', 'PR', 'GitHub', '풀 리퀘스트'],
              run: () =>
                navigate({
                  to: '/projects/$projectId',
                  params: { projectId: pullRequestsIn },
                  hash: 'pull-requests',
                }),
            } satisfies AppCommand,
          ]
        : []),
      {
        id: 'go:library',
        title: t('library'),
        group: t('groups.go'),
        keywords: ['skills', 'resources', '스킬', '리소스'],
        run: () => navigate({ to: '/library/skills' }),
      },
      {
        id: 'go:workspace',
        title: t('goWorkspace'),
        group: t('groups.go'),
        run: () => navigate({ to: '/' }),
      },
      {
        id: 'go:projects',
        title: tp('openAll'),
        group: t('groups.go'),
        keywords: ['projects', '프로젝트'],
        run: () => navigate({ to: '/projects' }),
      },
      {
        id: 'go:demo',
        title: t('goDemo'),
        group: t('groups.go'),
        run: () => {
          if (services.mode === 'server') rememberDemoOrigin();
          window.location.assign('/demo');
        },
      },
      ...(services.mode === 'server'
        ? [
            {
              id: 'go:models',
              title: t('goModels'),
              group: t('groups.go'),
              run: () => navigate(navigation.link('models')),
            },
          ]
        : []),
    ];
    // What this screen can do comes first, then moving around, then making things.
    const help = registered.find((c) => c.id === 'help:shortcuts');
    return [
      ...registered.filter((c) => c.id !== 'help:shortcuts'),
      ...sessionCommands,
      ...dynamic,
      ...go,
      ...meeting,
      ...(help ? [{ ...help, run: onHelp }] : []),
    ];
  }, [
    sessionCommands,
    here,
    hereProject,
    dynamic,
    pullRequestsIn,
    assistant.client,
    assistant.name,
    registered,
    services,
    navigate,
    t,
    tp,
    onHelp,
    navigation.link,
  ]);

  // Message and result text is the server's search. It takes the same words, so it always
  // closes the list rather than competing in the ranking.
  const textSearch: AppCommand[] =
    services.mode === 'server'
      ? [
          {
            id: 'search:text',
            title: query.trim() ? t('searchText', { query: query.trim() }) : t('searchTextEmpty'),
            group: ts('category'),
            run: () => {
              window.dispatchEvent(new CustomEvent('corral:search-sessions', { detail: query }));
            },
          },
        ]
      : [];
  const automation = services.mode === 'server' ? services.automation : undefined;
  const prNumber = PR_NUMBER.exec(query)?.[1];
  const openReview = async (projectId: string, number: number) => {
    if (!automation) return;
    setReviewOpening({ number, failure: null });
    try {
      await openPrReview(automation, navigate, projectId, number, onClose);
    } catch (failure) {
      setReviewOpening({ number, failure: prReviewFailure(failure, number, t, failureText) });
    }
  };
  const reviewPending = reviewOpening !== null && reviewOpening.failure === null;
  const prReview: AppCommand[] =
    prNumber && hereProject && automation
      ? [
          {
            id: PR_REVIEW,
            title: t('prReviewOpen', { number: Number(prNumber) }),
            group: t('groups.sessions'),
            disabled: reviewPending,
            run: () => openReview(hereProject.projectId, Number(prNumber)),
          },
        ]
      : [];
  const empty = !query.trim();
  const opening = () => {
    const pending = inboxItems.filter(
      (item) => item.kind === 'decision' && item.runId && (searchAll || item.projectId === here),
    );
    const waiting = settlePlaces([], inboxEntries(pending))
      .slice(0, OPEN_AT_ONCE)
      .flatMap(({ key, item }): AppCommand[] => {
        const destination = inboxDestination(item);
        if (!destination) return [];
        const wait =
          item.detail === 'paused'
            ? status('paused')
            : item.waits?.map((kind) => inbox(`wait.${kind}`)).join(', ');
        return [
          {
            id: 'inbox:' + key,
            title: item.sessionTitle,
            group: t('needsYou'),
            detail: [
              searchAll ? names.get(item.projectId) : null,
              wait,
              item.since ? ago(item.since) : null,
            ]
              .filter(Boolean)
              .join(' · '),
            run: () => navigate(destination),
          },
        ];
      });
    const all = [...commands, ...textSearch];
    const screen = registered.filter(
      (command) =>
        !command.disabled &&
        command.id !== 'session:new' &&
        !/^(go|library|settings|help):/.test(command.id),
    );
    const seen = new Set<string>();
    const result: AppCommand[] = [];
    const offer = (command: AppCommand | undefined, group?: string) => {
      if (!command || seen.has(command.id)) return;
      seen.add(command.id);
      result.push(group ? { ...command, group } : command);
    };
    for (const decision of waiting) offer(decision);
    if (waiting.length)
      offer(
        all.find((c) => c.id === 'go:inbox'),
        t('needsYou'),
      );
    offer(
      screen.find((c) => c.id === 'session:brief'),
      t('screenActions'),
    );
    for (const command of screen) offer(command, t('screenActions'));
    for (const command of sessionCommands.slice(0, 5)) offer(command, t('recent'));
    for (const command of all)
      if (!command.disabled && command.id.startsWith('go:')) offer(command, t('groups.go'));
    for (const command of all) if (!command.disabled) offer(command);
    for (const command of all) if (command.disabled) offer(command, t('unavailableHere'));
    return result;
  };
  const live = empty
    ? opening()
    : [...prReview, ...(rankCommands(query, commands) as AppCommand[]), ...textSearch];
  const current = new Map(live.map((c) => [c.id, c]));
  const ranked: AppCommand[] =
    empty && heldOrder
      ? heldOrder.map((row) => {
          const command = current.get(row.id);
          return command
            ? { ...command, group: row.group }
            : { ...row, disabled: true, hint: t('noLongerAvailable'), run: () => {} };
        })
      : live;
  const keepOrder = () => {
    if (empty && !heldOrder)
      holdOrder(ranked.map(({ id, title, group }) => ({ id, title, group })));
  };
  const byId = new Map(ranked.map((command) => [command.id, command]));
  const items = ranked.map((command): CommandMenuItemData => {
    const run = runDetails[command.id];
    const detail =
      sessionDetails.get(command.id) ??
      command.detail ??
      (run
        ? `${status(run.status)} · ${format.dateTime(new Date(run.startedAt), {
            dateStyle: 'short',
            timeStyle: 'medium',
          })}`
        : undefined);
    return {
      value: command.id,
      label: command.title,
      group: command.group,
      ...(detail ? { description: detail } : {}),
      ...(command.disabled ? { disabled: true } : {}),
    };
  });
  const selectedRun = runDetails[highlighted ?? ''];
  const chooseScope = (next: 'project' | 'all') => {
    holdOrder(null);
    setScope(next);
    inputRef.current?.focus();
  };
  const runCommand = (command: AppCommand | undefined) => {
    if (!command || command.disabled) return;
    if (command.id !== PR_REVIEW) onClose();
    if (command.id === 'session:brief') {
      queueMicrotask(function openBriefAfterFocusReturns() {
        void command.run();
      });
    } else void command.run();
  };

  return (
    <CommandMenuDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      shortcut={null}
      title={t('label')}
      description={t('placeholder')}
    >
      <HoldPages />
      <CommandMenu
        items={items}
        query={query}
        onKeyDownCapture={(event) => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) keepOrder();
        }}
        onPointerMoveCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('[role="option"]'))
            keepOrder();
        }}
        onQueryChange={(next) => {
          holdOrder(null);
          setQuery(next);
        }}
        filter={everyRow}
        closeOnSelect={false}
        onSelect={(item) => runCommand(byId.get(item.value))}
        onHighlightChange={(item) => setHighlighted(item?.value ?? null)}
      >
        <CommandMenuInput ref={inputRef} aria-label={t('search')} placeholder={t('placeholder')} />
        <CommandMenuFilters role="group" aria-label={t('scope')}>
          {hereProject ? (
            <Button
              variant="ghost"
              aria-pressed={!searchAll}
              onClick={() => chooseScope('project')}
            >
              {projectName(hereProject, tp('defaultName'))}
            </Button>
          ) : null}
          <Button variant="ghost" aria-pressed={searchAll} onClick={() => chooseScope('all')}>
            {t('allProjects')}
          </Button>
        </CommandMenuFilters>
        <CommandMenuList
          aria-label={t('results')}
          renderItem={(item) => {
            const command = byId.get(item.value);
            return (
              <CommandMenuItem value={item.value} className="text-foreground">
                {item.value === PR_REVIEW ? (
                  <GitPullRequest size={14} aria-hidden className="shrink-0" />
                ) : null}
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="trim-truncate">{item.label}</span>
                  {item.description ? (
                    <span className="min-w-0 trim-truncate text-muted-foreground ">
                      {item.description}
                    </span>
                  ) : null}
                </span>
                {command?.disabled && command.hint ? (
                  <span className="shrink-0 text-micro text-muted-foreground">{command.hint}</span>
                ) : command?.slash ? (
                  <span className="shrink-0 font-mono text-micro text-muted-foreground">
                    /{command.slash}
                  </span>
                ) : null}
                {command?.shortcut ? <ShortcutKeys label={command.shortcut} /> : null}
              </CommandMenuItem>
            );
          }}
        >
          <CommandMenuEmpty>{t('none')}</CommandMenuEmpty>
        </CommandMenuList>
        {reviewOpening?.failure && prNumber && Number(prNumber) === reviewOpening.number ? (
          <p
            role="alert"
            className="shrink-0 border-t border-border-subtle px-4 py-2 text-body text-destructive"
          >
            {reviewOpening.failure}
          </p>
        ) : null}
        {selectedRun ? (
          <details
            key={selectedRun.runId}
            className="shrink-0 border-t border-border-subtle px-4 py-2 text-caption text-muted-foreground"
          >
            <summary>{ti('details')}</summary>
            <code className="select-text break-all">{selectedRun.runId}</code>
          </details>
        ) : null}
      </CommandMenu>
    </CommandMenuDialog>
  );
}

function ShortcutKeys({ label }: { label: string }) {
  const { keys, joiner } = shortcutKeys(label);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-micro text-muted-foreground">
      {keys.map((key, index) => (
        <Fragment key={key}>
          {index ? joiner : null}
          <Kbd look="cap">{key}</Kbd>
        </Fragment>
      ))}
    </span>
  );
}

function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const t = useTranslations('Shortcuts');
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent size="lg">
        <HoldPages />
        <DialogHeader>
          <DialogTitle>{t('label')}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <ShortcutTable />
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

const LABEL: Record<ShortcutId, string> = {
  palette: 'palette',
  help: 'help',
  'session.new': 'sessionNew',
  'session.jump': 'sessionJump',
  'session.previous': 'sessionPrevious',
  'session.next': 'sessionNext',
  'view.sidebar': 'viewSidebar',
  'view.panel': 'viewPanel',
  'view.brief': 'viewBrief',
  'view.dock': 'viewDock',
  'search.contents': 'findProject',
  'search.conversation': 'findConversation',
  'composer.focus': 'composerFocus',
  settings: 'settings',
  'nav.back': 'navBack',
  'nav.forward': 'navForward',
  'run.stop': 'runStop',
  'reply.quote': 'replyQuote',
  'browser.annotate': 'browserAnnotate',
};

export { LABEL as shortcutSettingsLabels };
export function ShortcutTable({ editable = false }: { editable?: boolean }) {
  useShortcutBindings();
  const target = useSettingsRowTarget();
  const [capture, setCapture] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const t = useTranslations('Shortcuts');
  const changed = Object.keys(readShortcutBindings()).length;
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('corral:shortcut-context', { detail: { capture } }));
    return () => {
      queueMicrotask(() => window.dispatchEvent(new Event('corral:shortcut-context')));
    };
  }, [capture]);
  const record = (event: KeyboardEvent<HTMLButtonElement>, id: ShortcutId) => {
    event.stopPropagation();
    event.preventDefault();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      setCapture(null);
      setError(null);
      return;
    }
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const key =
      id === 'session.jump' && /^[1-9]$/.test(event.key)
        ? 'Digit'
        : /^Key[A-Z]$/.test(event.code)
          ? event.code.slice(3).toLowerCase()
          : pressedKey(event, { alt: event.altKey, shift: event.shiftKey }).toLowerCase();
    const chord = {
      key,
      mod: mac ? event.metaKey : event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
    };
    const invalid =
      (mac ? event.ctrlKey : event.metaKey) || event.getModifierState('AltGraph')
        ? 'reserved'
        : bindingError(id, chord, effectiveShortcuts(), Boolean(desktop));
    if (invalid) {
      setError(t(invalid));
      return;
    }
    try {
      writeShortcutBindings({ ...readShortcutBindings(), [id]: chord });
      setError(null);
      setCapture(null);
    } catch {
      setError(t('saveFailed'));
    }
  };
  const { sendKey } = usePreferences();
  const sessionIds = new Set([
    'search.contents',
    'search.conversation',
    'session.new',
    'session.jump',
    'session.previous',
    'session.next',
    'run.stop',
    'reply.quote',
    'browser.annotate',
  ]);
  const commands = (session: boolean): [string, string, ShortcutId?][] =>
    SHORTCUTS.flatMap((s) => {
      const keys = shortcutLabel(s.id);
      const configurable = Boolean(desktop) || s.web !== null;
      return (keys || (editable && configurable)) && sessionIds.has(s.id) === session
        ? [[t(LABEL[s.id] as 'palette'), keys ?? '', s.id]]
        : [];
    });
  const local = (ids: string[]): [string, string, undefined, string][] =>
    LOCAL_KEYS.filter((k) => ids.includes(k.id)).map((k) => [
      t(k.id),
      k.keys(sendKey === 'enter'),
      undefined,
      k.id,
    ]);
  const Heading = editable ? 'h2' : 'h3';
  const groups = [
    {
      id: 'app',
      rows: [
        ...commands(false),
        [t('helpKey'), '?', undefined, 'helpKey'],
        ...local(['regionNext', 'regionPrevious', 'close']),
      ],
    },
    { id: 'session', rows: commands(true) },
    {
      id: 'composer',
      rows: local(['send', 'queueNext', 'newline', 'recall', 'mention', 'slash', 'stash']),
    },
  ] as const;
  return (
    <div className="flex flex-col gap-5">
      {editable ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body text-muted-foreground">{t('editHint')}</p>
          {changed ? (
            <Button variant="ghost" size="compact" onClick={() => setResetting(true)}>
              {t('reset')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog open={resetting} onOpenChange={setResetting}>
        <DialogContent
          initialFocus={keep}
          showCloseButton={false}
          className="flex flex-col gap-4 p-6"
        >
          <DialogTitle>{t('resetConfirm.title', { count: changed })}</DialogTitle>
          <div className="flex flex-wrap justify-end gap-2">
            <Button ref={keep} variant="secondary" onClick={() => setResetting(false)}>
              {t('resetConfirm.keep')}
            </Button>
            <Button
              tone="warning"
              onClick={() => {
                setResetting(false);
                try {
                  writeShortcutBindings({});
                  setCapture(null);
                  setError(null);
                } catch {
                  setError(t('saveFailed'));
                }
              }}
            >
              {t('resetConfirm.reset')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      {groups.map((group) => (
        <section key={group.id}>
          <Heading
            className={cn('mb-2', editable ? 'text-body' : 'text-subtitle')}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {t(`groups.${group.id}`)}
          </Heading>
          <dl className={editable ? 'settings-box' : 'grid gap-y-1.5'}>
            {group.rows.map(([what, keys, id, localId]) => (
              <div
                key={what}
                {...(editable ? target(`shortcut:${id ?? localId}`) : {})}
                className={cn(
                  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6',
                  editable && 'min-h-11 py-1.5 ps-4 pe-1.5',
                )}
              >
                <dt className="text-body">{what}</dt>
                <dd className="flex items-center justify-end gap-1">
                  {editable && id && keys ? (
                    <Button
                      variant="ghost"
                      size="compact"
                      aria-label={t('unbindNamed', { command: what })}
                      onClick={(event) => {
                        try {
                          const editor = event.currentTarget.nextElementSibling;
                          writeShortcutBindings({ ...readShortcutBindings(), [id]: null });
                          if (editor instanceof HTMLButtonElement) editor.focus();
                          setCapture(null);
                          setError(null);
                        } catch {
                          setError(t('saveFailed'));
                        }
                      }}
                    >
                      {t('unbind')}
                    </Button>
                  ) : null}
                  {editable && id ? (
                    <Button
                      variant="ghost"
                      size="compact"
                      aria-label={t('edit', {
                        command: what,
                        keys: capture === id ? t('capture') : keys || t('unbound'),
                      })}
                      aria-pressed={capture === id}
                      data-shortcut-capture={capture === id ? 'true' : undefined}
                      onClick={() => {
                        setError(null);
                        setCapture(id as ShortcutId);
                      }}
                      onBlur={() => setCapture(null)}
                      onKeyDown={
                        capture === id ? (event) => record(event, id as ShortcutId) : undefined
                      }
                    >
                      {capture === id ? (
                        <Kbd>{t('capture')}</Kbd>
                      ) : keys ? (
                        <ShortcutKeys label={keys} />
                      ) : (
                        t('unbound')
                      )}
                    </Button>
                  ) : (
                    <span className="inline-flex h-7 items-center px-3">
                      <ShortcutKeys label={keys} />
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
