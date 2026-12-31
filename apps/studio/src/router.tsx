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
import { loadBriefReview } from './briefReviewEntry.ts';
import { compareSearch, loadCompareEntry } from './compareEntry.ts';
import { takeDemoReturn } from './demo/navigation.ts';
import { InboxPage, validateInboxSearch } from './pages/inbox/InboxPage.tsx';
import { WorkspacePage } from './pages/projects/WorkspacePage.tsx';
import { NoRunsPage, RunPage } from './pages/run/RunPage.tsx';
import { ErrorView, NotFoundView, PageErrorView, RootLayout } from './pages/shell/RootLayout.tsx';
import { currentProject, projectOfRun } from './projects.ts';
import type { StudioServices } from './services.tsx';
import { SessionScreen } from './sessionPageEntry.ts';
import { assistantShelf } from './workbench/assistant.ts';
import {
  type LibraryView,
  SETTINGS_SECTIONS,
  type SettingsSearch,
  type SettingsSection,
  validateLibrarySearch,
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

// Screens outside any project. Each keeps the root's settings search (`?settings=`).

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
const LibraryScreen = lazyRouteComponent(
  () => import('./pages/library/LibraryPage.tsx'),
  'LibraryScreen',
);
const libraryView = <Path extends `/library/${LibraryView}`>(path: Path) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    validateSearch: validateLibrarySearch,
    component: LibraryScreen,
  });
const librarySkillsRoute = libraryView('/library/skills');
const libraryBotsRoute = libraryView('/library/bots');
const libraryMcpRoute = libraryView('/library/mcp');
const libraryHooksRoute = libraryView('/library/hooks');
const libraryHarnessRoute = libraryView('/library/harness');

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
  gcTime: 0,
  loader: ({ context, params, cause }) => {
    const locale =
      cause === 'enter' && context.services.mode === 'server'
        ? document.documentElement.lang === 'ko'
          ? 'ko'
          : 'en'
        : undefined;
    return loadBriefReview(context.services, params.sessionId, locale);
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
 * Settings open one way: over the work page `returnTo` names, else Projects, so the address, Back
 * and leaving behave the same however they were reached.
 */
function openSettings(section: SettingsSection, search: SettingsSearch) {
  const url = new URL(workHref(search.returnTo) ?? '/projects', 'http://corral.local');
  url.searchParams.set('settings', section);
  if (search.projectId) url.searchParams.set('settingsProject', search.projectId);
  return redirect({ href: `${url.pathname}${url.search}${url.hash}`, replace: true });
}

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw openSettings('general', search);
  },
});
export const settingsSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/$section',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ params, search }) => {
    const section = SETTINGS_SECTIONS.find((value) => value === params.section);
    if (!section) throw notFound();
    throw openSettings(section, search);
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
      libraryMcpRoute,
      libraryHooksRoute,
      libraryHarnessRoute,
      projectsRoute,
      workspaceRoute,
      sessionRoute,
      reviewRoute,
      briefReviewRoute,
      demoRoute,
      runRoute,
      runLandingRoute,
      settingsSectionRoute,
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
