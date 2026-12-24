import { DEFAULT_PROJECT_ID } from '@corral/core';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  notFound,
  redirect,
} from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import { compareSearch, loadCompareEntry } from './compareEntry.ts';
import { takeDemoReturn } from './demo/navigation.ts';
import { InboxPage, validateInboxSearch } from './pages/inbox/InboxPage.tsx';
import { LibraryPage, validateLibrarySearch } from './pages/library/LibraryPage.tsx';
import { WorkspacePage } from './pages/projects/WorkspacePage.tsx';
import { NoRunsPage, RunPage } from './pages/run/RunPage.tsx';
import { ErrorView, NotFoundView, PageErrorView, RootLayout } from './pages/shell/RootLayout.tsx';
import { currentProject, projectOfRun } from './projects.ts';
import type { StudioServices } from './services.tsx';
import { SessionScreen } from './sessionPageEntry.ts';
import { assistantShelf } from './workbench/assistant.ts';
import {
  type SettingsSearch,
  validateSettingsOverlay,
  validateSettingsSearch,
  workHref,
} from './workbench/navigation.ts';
import {
  reviewSessionSearch,
  runSessionSearch,
  validateReviewSearch,
  validateRunSearch,
  validateSessionSearch,
} from './workbench/panels/routes.ts';

export { type SessionSearch, validateSessionSearch } from './workbench/panels/routes.ts';

// Routes from product contract §4.1.

const rootRoute = createRootRouteWithContext<{ services: StudioServices; runLookupMs: number }>()({
  component: RootLayout,
  validateSearch: validateSettingsOverlay,
  notFoundComponent: NotFoundView,
  errorComponent: ErrorView,
});

const draftSearch = (search: Record<string, unknown>): { newSession?: boolean } => ({
  ...(search.newSession === true || search.newSession === 'true' ? { newSession: true } : {}),
});

export const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/assistant',
  beforeLoad: ({ context }) => {
    if (!context.services.assistant) throw redirect({ to: '/projects', replace: true });
  },
  loader: async ({ context }) => {
    await assistantShelf(context.services.assistant).met();
  },
  component: lazyRouteComponent(
    () => import('./pages/assistant/AssistantPage.tsx'),
    'AssistantPage',
  ),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: draftSearch,
  beforeLoad: async ({ context: { services }, search }) => {
    if (services.assistant && !services.sessionMissing && !search.newSession) {
      const held = await assistantShelf(services.assistant).met();
      if (held.state !== 'ready' || !held.profile)
        throw redirect({ to: '/assistant', replace: true });
    }
    throw redirect({
      to: '/projects/$projectId',
      params: { projectId: currentProject() },
      search,
      replace: true,
    });
  },
});

// Screens outside any project. Each keeps the root's settings dialog search (`?settings=`).

/** Needs you: what waits on the person across projects. */
export const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/inbox',
  validateSearch: validateInboxSearch,
  component: InboxPage,
});

export const issuesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/issues',
  component: lazyRouteComponent(() => import('./pages/github/GitHubPage.tsx'), 'IssuesPage'),
});
export const pullsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/pulls',
  component: lazyRouteComponent(() => import('./pages/github/GitHubPage.tsx'), 'PullsPage'),
});

/** Library views share the project and the address to return to. */
export const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library',
  validateSearch: validateLibrarySearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/library/skills', search, replace: true });
  },
});
const librarySkillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/skills',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="skills" />,
});
const libraryBotsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/bots',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="bots" />,
});
export const libraryResourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/resources',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="resources" />,
});

export const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  validateSearch: draftSearch,
  loader: async ({ context, params }) => {
    const { promptStash, repository } = context.services;
    const inventoryStarted = promptStash.now();
    const [projects, allRuns, originRepository, inventory, projectSessions] = await Promise.all([
      context.services.repository.listProjects(),
      context.services.transport.listRuns(),
      context.services.automation
        ? context.services.automation.prImages(params.projectId).then(
            (images) => images.originRepository,
            () => null,
          )
        : null,
      repository.sessionInventory?.(),
      repository.sessionInventory ? repository.listSessions(params.projectId) : undefined,
    ]);
    const sessions =
      projectSessions ??
      (await Promise.all(projects.map((p) => repository.listSessions(p.projectId)))).flat();
    const sessionProjects = new Map(
      (inventory ?? sessions).map((x) => [x.sessionId, x.projectId] as const),
    );
    void promptStash.sweep({
      live: new Set(sessionProjects.keys()),
      since: inventoryStarted,
      gone: async (sessionId) => (await repository.getSession(sessionId)) === null,
    });
    const project = projects.find((p) => p.projectId === params.projectId);
    if (!project) {
      // A remembered project that is gone: back to the default one.
      if (params.projectId === DEFAULT_PROJECT_ID) throw notFound();
      throw redirect({
        to: '/projects/$projectId',
        params: { projectId: DEFAULT_PROJECT_ID },
        replace: true,
      });
    }
    return {
      project,
      projects,
      runs: allRuns.filter((r) => projectOfRun(r, sessionProjects) === project.projectId),
      sessions: sessions.filter((x) => x.projectId === project.projectId),
      totals: { runs: allRuns.length },
      originRepository,
    };
  },
  component: WorkspacePage,
});

/** One work session: its requests, runs, queue and the input box. */
export const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions/$sessionId',
  validateSearch: validateSessionSearch,
  loader: async ({ context, params }) => {
    const fromDemo = context.services.mode === 'server' && takeDemoReturn() === params.sessionId;
    const [session, projects] = await Promise.all([
      context.services.repository.getSession(params.sessionId),
      context.services.repository.listProjects(),
    ]);
    if (!session && fromDemo) throw redirect({ to: '/', replace: true });
    if (!session) throw notFound();
    return {
      session,
      project: projects.find((p) => p.projectId === session.projectId) ?? null,
    };
  },
  component: SessionScreen,
});

/** A session's file changes, checks and writes. */
export const reviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions/$sessionId/review',
  validateSearch: validateReviewSearch,
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: '/sessions/$sessionId',
      params,
      search: { ...reviewSessionSearch(search), ...validateSettingsOverlay({ ...search }) },
      replace: true,
    });
  },
});

export const briefReviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/review/$sessionId',
  loader: async ({ context, params }) => {
    const { loadBriefReview } = await import('./pages/review/BriefReviewPage.tsx');
    return loadBriefReview(context.services, params.sessionId);
  },
  component: lazyRouteComponent(
    () => import('./pages/review/BriefReviewPage.tsx'),
    'BriefReviewPage',
  ),
});

export const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  loader: async ({ context }) => {
    const [projects, runs] = await Promise.all([
      context.services.repository.listProjects(),
      context.services.transport.listRuns(),
    ]);
    return { projects, runs };
  },
  component: lazyRouteComponent(() => import('./pages/projects/ProjectsPage.tsx'), 'ProjectsPage'),
});

export const demoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/demo',
  component: lazyRouteComponent(() => import('./demo/DemoPage.tsx'), 'DemoPage'),
});

/** How long arriving at `/runs/:runId` waits for its session before opening the run page. */
const RUN_LOOKUP_MS = 1500;

/** The run's session, or null when it has none, is not listed, or the list fails or is late. */
async function runSession(services: StudioServices, runId: string, waitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  const lookup = services.transport.listRuns().then(
    (runs) => runs.find((run) => run.runId === runId)?.sessionId ?? null,
    () => null,
  );
  try {
    return await Promise.race([lookup, late]);
  } finally {
    clearTimeout(timer);
  }
}

export const runRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/runs/$runId',
  // `view` and `result` keep the Results view and its chosen version in the address.
  validateSearch: validateRunSearch,
  // A session's run belongs to that session's run history: the address replaces itself there
  // with what it showed. Only arriving looks it up; the page's own search changes do not. A run
  // with no session, an unlisted run or a failed lookup keeps this page and never guesses one.
  // The runtime has no per-run lookup that names the session, so the run list answers; a list
  // slower than the wait opens this page, and its late answer moves nothing.
  beforeLoad: async ({ context, params, search, cause }) => {
    if (cause !== 'enter') return;
    const sessionId = await runSession(context.services, params.runId, context.runLookupMs);
    if (sessionId)
      throw redirect({
        to: '/sessions/$sessionId',
        params: { sessionId },
        search: {
          ...runSessionSearch(params.runId, search),
          ...validateSettingsOverlay({ ...search }),
        },
        replace: true,
      });
  },
  component: RunPage,
});

const runLandingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/run',
  loader: async ({ context }) => {
    const runs = await context.services.transport.listRuns();
    const run = runs.toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (run) throw redirect({ to: '/runs/$runId', params: { runId: run.runId }, replace: true });
  },
  component: NoRunsPage,
});

/**
 * Every settings screen opens one way: the settings dialog over a work page (#88). A settings
 * address lands on the page it names in `returnTo`, else Projects, with its target project, so
 * URL, Back and closing behave the same however the screen was reached.
 */
function settingsDialog(section: string, search: SettingsSearch) {
  const url = new URL(workHref(search.returnTo) ?? '/projects', 'http://corral.local');
  url.searchParams.set('settings', section);
  if (search.projectId) url.searchParams.set('settingsProject', search.projectId);
  return redirect({ href: `${url.pathname}${url.search}${url.hash}`, replace: true });
}

/** Sections `/settings` names by `?section=` rather than by its own path. */
const SEARCH_SECTIONS = ['general', 'workspace', 'shortcuts', 'about', 'diagnostics'] as const;
type SearchSection = (typeof SEARCH_SECTIONS)[number];
export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: (
    search: Record<string, unknown>,
  ): SettingsSearch & { section?: SearchSection } => ({
    ...validateSettingsSearch(search),
    ...(SEARCH_SECTIONS.includes(search.section as SearchSection)
      ? { section: search.section as SearchSection }
      : {}),
  }),
  beforeLoad: ({ search }) => {
    throw settingsDialog(search.section ?? 'general', search);
  },
});

export const harnessSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/harness',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ location, search }) => {
    throw settingsDialog(
      location.hash.replace(/^#/, '') === 'project-defaults' ? 'project-defaults' : 'harness',
      search,
    );
  },
});

export const personalDefaultsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/defaults',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('defaults', search);
  },
});
export const projectDefaultsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/project-defaults',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('project-defaults', search);
  },
});
export const scheduleSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/schedules',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('schedules', search);
  },
});

export const skillSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/skills',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('skills', search);
  },
});
export const hookSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/hooks',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('hooks', search);
  },
});
export const mcpSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/mcp',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('mcp', search);
  },
});

export const modelSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/models',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('models', search);
  },
});

/** Runs side by side. */
export const compareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/compare',
  validateSearch: compareSearch,
  loaderDeps: ({ search: { session, group, runs } }) => compareSearch({ session, group, runs }),
  shouldReload: ({ cause }) => cause !== 'stay',
  loader: ({ context, deps }) => loadCompareEntry(context.services, deps),
  errorComponent: PageErrorView,
  component: lazyRouteComponent(() => import('./pages/compare/ComparePage.tsx'), 'ComparePage'),
});

function createPerformanceRoute() {
  const PerformancePage = lazy(() => import('./pages/performance/PerformancePage.tsx'));
  return createRoute({
    getParentRoute: () => rootRoute,
    path: '/performance',
    component: () => (
      <Suspense fallback={<p>Loading fixture…</p>}>
        <PerformancePage />
      </Suspense>
    ),
  });
}

export function createStudioRouter(
  services: StudioServices,
  { runLookupMs = RUN_LOOKUP_MS }: { runLookupMs?: number } = {},
) {
  return createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      assistantRoute,
      inboxRoute,
      issuesRoute,
      pullsRoute,
      libraryRoute,
      librarySkillsRoute,
      libraryBotsRoute,
      libraryResourcesRoute,
      projectsRoute,
      workspaceRoute,
      sessionRoute,
      reviewRoute,
      briefReviewRoute,
      demoRoute,
      runRoute,
      runLandingRoute,
      modelSettingsRoute,
      harnessSettingsRoute,
      personalDefaultsRoute,
      projectDefaultsRoute,
      scheduleSettingsRoute,
      skillSettingsRoute,
      hookSettingsRoute,
      mcpSettingsRoute,
      settingsRoute,
      compareRoute,
      ...(import.meta.env.MODE === 'performance' ? [createPerformanceRoute()] : []),
    ]),
    context: { services, runLookupMs },
    defaultPreload: false,
    defaultErrorComponent: PageErrorView,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createStudioRouter>;
  }
}
