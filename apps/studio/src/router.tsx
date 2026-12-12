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
import { type DemoTemplateId, demoTemplate } from './demo/templates.ts';
import { ComparePage } from './pages/compare/ComparePage.tsx';
import { DemoPage, EditorPage } from './pages/editor/EditorPage.tsx';
import { HarnessDefaultsPage } from './pages/harness/HarnessDefaultsPage.tsx';
import { HarnessSettingsPage } from './pages/harness/HarnessSettingsPage.tsx';
import { McpSettingsPage } from './pages/harness/McpSettingsPage.tsx';
import { HookSettingsPage, SkillSettingsPage } from './pages/harness/ResourceSettingsPage.tsx';
import { InboxPage, validateInboxSearch } from './pages/inbox/InboxPage.tsx';
import { LibraryPage, validateLibrarySearch } from './pages/library/LibraryPage.tsx';
import { ModelSettingsPage } from './pages/models/ModelSettingsPage.tsx';
import { ProjectsPage } from './pages/projects/ProjectsPage.tsx';
import { WorkspacePage } from './pages/projects/WorkspacePage.tsx';
import { ReplayPage } from './pages/replay/ReplayPage.tsx';
import { BriefReviewPage, loadBriefReview } from './pages/review/BriefReviewPage.tsx';
import { NoRunsPage, RunPage } from './pages/run/RunPage.tsx';
import { SessionPage } from './pages/session/SessionPage.tsx';
import { ScheduleSettingsPage } from './pages/settings/ScheduleSettingsPage.tsx';
import { ErrorView, NotFoundView, PageErrorView, RootLayout } from './pages/shell/RootLayout.tsx';
import { currentProject, projectOfRun } from './projects.ts';
import type { StudioServices } from './services.tsx';
import { WORKSPACE_TEMPLATES } from './templates.ts';
import {
  type SettingsSearch,
  validateSettingsOverlay,
  validateSettingsSearch,
  workHref,
} from './workbench/navigation.ts';
import {
  reviewSessionSearch,
  runSessionSearch,
  validateEditorSearch,
  validateReviewSearch,
  validateRunSearch,
  validateSessionSearch,
} from './workbench/panels/routes.ts';
import { SettingsContent } from './workbench/SettingsContent.tsx';

export { type SessionSearch, validateSessionSearch } from './workbench/panels/routes.ts';

// Routes from product contract §4.1.

const rootRoute = createRootRouteWithContext<{ services: StudioServices; runLookupMs: number }>()({
  component: RootLayout,
  validateSearch: validateSettingsOverlay,
  notFoundComponent: NotFoundView,
  errorComponent: ErrorView,
});

// Old creation addresses remain usable without reviving the chooser.
const draftSearch = (
  search: Record<string, unknown>,
): { draft?: boolean; blank?: boolean; newSession?: boolean } => ({
  ...(search.draft === true || search.draft === 1 || search.draft === '1' ? { draft: true } : {}),
  ...(search.blank === true || search.blank === 1 || search.blank === '1' ? { blank: true } : {}),
  ...(search.newSession === true || search.newSession === 'true' ? { newSession: true } : {}),
});

function redirectCreation(project: string, search: { draft?: boolean; blank?: boolean }) {
  if (search.draft || search.blank)
    throw redirect({
      to: '/corrals/new/edit',
      search: { project, ...(search.draft ? { assistant: 1 as const } : {}) },
      replace: true,
    });
}

/** `/` is the project worked in last; old links to it keep working. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: draftSearch,
  beforeLoad: ({ search }) => {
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
    throw redirect({ to: '/library/teams', search, replace: true });
  },
});
export const libraryTeamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/teams',
  validateSearch: validateLibrarySearch,
  beforeLoad: ({ search }) => redirectCreation(search.project ?? currentProject(), search),
  component: () => <LibraryPage view="teams" />,
});
const libraryAgentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/agents',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="agents" />,
});
const librarySkillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/skills',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="skills" />,
});
export const libraryTemplatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/templates',
  validateSearch: validateLibrarySearch,
  beforeLoad: ({ search }) => redirectCreation(search.project ?? currentProject(), search),
  component: () => <LibraryPage view="templates" />,
});
export const libraryResourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library/resources',
  validateSearch: validateLibrarySearch,
  component: () => <LibraryPage view="resources" />,
});

/** One project's Corrals and runs: what `/` showed before projects. */
export const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  validateSearch: draftSearch,
  // Replace old addresses so Back goes to the previous work surface.
  beforeLoad: ({ location, params, search }) => {
    redirectCreation(params.projectId, search);
    if (location.hash.replace(/^#/, '') === 'corrals')
      throw redirect({
        to: '/library/teams',
        search: { project: params.projectId, ...validateSettingsOverlay({ ...search }) },
        replace: true,
      });
  },
  loader: async ({ context, params }) => {
    const { promptStash, repository } = context.services;
    const inventoryStarted = promptStash.now();
    const [projects, allCorrals, allRuns, originRepository, inventory, projectSessions] =
      await Promise.all([
        context.services.repository.listProjects(),
        context.services.repository.list(),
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
      corrals: allCorrals.filter((c) => c.projectId === project.projectId),
      runs: allRuns.filter(
        (r) => projectOfRun(r, allCorrals, sessionProjects) === project.projectId,
      ),
      sessions: sessions.filter((x) => x.projectId === project.projectId),
      totals: { corrals: allCorrals.length, runs: allRuns.length },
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
    const [session, projects, corrals] = await Promise.all([
      context.services.repository.getSession(params.sessionId),
      context.services.repository.listProjects(),
      context.services.repository.list(),
    ]);
    if (!session) throw notFound();
    return {
      session,
      project: projects.find((p) => p.projectId === session.projectId) ?? null,
      corrals: corrals.filter((c) => c.projectId === session.projectId),
    };
  },
  component: SessionPage,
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
  loader: ({ context, params }) => loadBriefReview(context.services, params.sessionId),
  component: BriefReviewPage,
});

export const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  loader: async ({ context }) => {
    const [projects, corrals, runs] = await Promise.all([
      context.services.repository.listProjects(),
      context.services.repository.list(),
      context.services.transport.listRuns(),
    ]);
    return { projects, corrals, runs };
  },
  component: ProjectsPage,
});

export const demoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/demo',
  validateSearch: (search: Record<string, unknown>): { template?: DemoTemplateId } =>
    search.template === 'starter' ? { template: 'starter' } : {},
  loaderDeps: ({ search }) => ({ template: search.template }),
  loader: async ({ context, deps }) => {
    const template = demoTemplate(deps.template);
    // Switching back to a template opened earlier in this tab keeps what was saved there.
    const existing = await context.services.repository.get(template.definition.id);
    if (existing) return { record: existing, template: template.id };
    const result = await context.services.repository.save({
      definition: template.definition,
      expectedDefinitionRevision: null,
    });
    if (!result.ok) throw new Error(result.message);
    return { record: result.record, template: template.id };
  },
  component: DemoPage,
});

// The parent stays mounted on first save: row selection, viewport, and an in-flight
// save-and-test belong to the editor, not to the address of the child route.
const editorsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/corrals',
  component: EditorPage,
});

export const newEditorRoute = createRoute({
  getParentRoute: () => editorsRoute,
  path: 'new/edit',
  validateSearch: (raw: Record<string, unknown>) => {
    const template = WORKSPACE_TEMPLATES.find((id) => id === raw.template);
    return {
      ...(typeof raw.project === 'string' && raw.project ? { project: raw.project } : {}),
      ...(template && template !== 'blank' ? { template } : {}),
      ...(raw.assistant === 1 || raw.assistant === '1' ? { assistant: 1 as const } : {}),
    };
  },
  loaderDeps: ({ search }) => ({ project: search.project, template: search.template }),
  loader: async ({ context, deps }) => {
    const projectId = deps.project ?? currentProject();
    const projects = await context.services.repository.listProjects();
    const project = projects.find((item) => item.projectId === projectId);
    if (!project) throw notFound();
    if (project.archivedAt)
      throw redirect({ to: '/library/teams', search: { project: projectId }, replace: true });
    const newTemplate = WORKSPACE_TEMPLATES.find((id) => id === deps.template) ?? 'blank';
    return { projectId, newTemplate };
  },
});

export const editorRoute = createRoute({
  getParentRoute: () => editorsRoute,
  path: '$corralId/edit',
  // A version of an earlier run the next run starts from, from the Run page.
  // `fromSession`: opened from a session's menu, so the editor offers the way back.
  validateSearch: validateEditorSearch,
  loader: async ({ context, params }) => {
    const record = await context.services.repository.get(params.corralId);
    if (!record) throw notFound();
    return record;
  },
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
  component: () => <SettingsContent section={settingsRoute.useSearch().section ?? 'general'} />,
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
  component: HarnessSettingsPage,
});

export const personalDefaultsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/defaults',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('defaults', search);
  },
  component: () => <HarnessDefaultsPage scope="personal" />,
});
export const projectDefaultsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/project-defaults',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('project-defaults', search);
  },
  component: () => <HarnessDefaultsPage scope="project" />,
});
export const scheduleSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/schedules',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('schedules', search);
  },
  component: () => <ScheduleSettingsPage />,
});

export const skillSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/skills',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('skills', search);
  },
  component: SkillSettingsPage,
});
export const hookSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/hooks',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('hooks', search);
  },
  component: HookSettingsPage,
});
export const mcpSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/mcp',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('mcp', search);
  },
  component: McpSettingsPage,
});

export const modelSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/models',
  validateSearch: validateSettingsSearch,
  beforeLoad: ({ search }) => {
    throw settingsDialog('models', search);
  },
  component: ModelSettingsPage,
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
  component: ComparePage,
});

export const replayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/replay',
  validateSearch: (search: Record<string, unknown>): { sample?: true } =>
    search.sample === true || search.sample === 1 || search.sample === '1' ? { sample: true } : {},
  component: ReplayPage,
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
      inboxRoute,
      issuesRoute,
      pullsRoute,
      libraryRoute,
      libraryTeamsRoute,
      libraryAgentsRoute,
      librarySkillsRoute,
      libraryTemplatesRoute,
      libraryResourcesRoute,
      projectsRoute,
      workspaceRoute,
      sessionRoute,
      reviewRoute,
      briefReviewRoute,
      demoRoute,
      editorsRoute.addChildren([newEditorRoute, editorRoute]),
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
      replayRoute,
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
