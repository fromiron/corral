import type { ListedSession, ProjectSummary, RunSummary } from '@corral/core';

import {
  Button,
  cn,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  PathCrumb,
  Tooltip,
} from '@corral/react/components';
import { ChevronDown, Folder, MessagesSquare } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { projectName } from '../projects.ts';
import { SessionMenu } from './Breadcrumbs.tsx';
import { useTopbarLayout } from './TopbarSlot.tsx';

// The top bar's path: where the open screen sits. A project's screens start with the project
// menu; screens that belong to no project start with their own name (workbench.md). The last
// name is the one that stays as the bar narrows; the project before it folds to its icon. Each
// item marks itself (`data-crumb`) and its truncating label so the bar can tell what the path
// would take at full length (topbarTier.ts).

type OutsidePage =
  | ['Shell', 'needsYou' | 'library' | 'allProjects' | 'issues' | 'pulls']
  | ['Navigation', 'compare' | 'demo' | 'replay']
  | ['ProofBrief', 'tab'];

/** The name a screen outside any project starts its path with, or undefined inside one. */
export function outsidePage(pathname: string): OutsidePage | undefined {
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (pathname === '/inbox') return ['Shell', 'needsYou'];
  if (pathname === '/issues') return ['Shell', 'issues'];
  if (pathname === '/pulls') return ['Shell', 'pulls'];
  if (under('/library')) return ['Shell', 'library'];
  if (pathname === '/projects') return ['Shell', 'allProjects'];
  if (pathname === '/compare') return ['Navigation', 'compare'];
  if (pathname === '/demo') return ['Navigation', 'demo'];
  if (pathname === '/replay') return ['Navigation', 'replay'];
  if (pathname.startsWith('/review/')) return ['ProofBrief', 'tab'];
  return undefined;
}

export function TopbarPath({
  pathname,
  projects,
  projectId,
  project,
  pageTitle,
  sessions,
  runs,
  sessionId,
  parentSessionId,
  sessionTab,
  inlineTabStrip = false,
  ownsProjectCrumb = false,
  onOpenSession,
  crumbs,
}: {
  pathname: string;
  projects: ProjectSummary[];
  /** The open project once known, from the sidebar or the route's own data. */
  project?: ProjectSummary | undefined;
  projectId?: string | undefined;
  pageTitle: string;
  sessions: readonly ListedSession[];
  runs: readonly RunSummary[];
  /** The open session: the path then ends in its menu. */
  sessionId?: string | undefined;
  parentSessionId?: string | null | undefined;
  sessionTab?:
    | ((chrome: {
        switcher: ReactNode;
        projectSwitcher: ReactNode;
        parentCrumb?: ReactNode;
      }) => ReactNode)
    | undefined;
  inlineTabStrip?: boolean;
  ownsProjectCrumb?: boolean;
  onOpenSession: (sessionId: string) => void;
  /** Where a page portals further path segments. */
  crumbs: (node: HTMLElement | null) => void;
}) {
  const shell = useTranslations('Shell');
  const n = useTranslations('Navigation');
  const brief = useTranslations('ProofBrief');
  const outside = outsidePage(pathname);
  const known = project ?? projects.find((item) => item.projectId === projectId);
  const parent = parentSessionId
    ? sessions.find((item) => item.sessionId === parentSessionId)
    : undefined;
  const menu =
    sessionId && projectId ? (
      <SessionMenu
        sessions={sessions}
        runs={runs}
        projectId={projectId}
        sessionId={sessionId}
        title={pageTitle}
        onOpen={onOpenSession}
        iconOnly={!!sessionTab}
      />
    ) : null;
  const projectCrumb = outside ? (
    <PathCrumb>
      {outside[0] === 'Shell'
        ? shell(outside[1])
        : outside[0] === 'ProofBrief'
          ? brief(outside[1])
          : n(outside[1])}
    </PathCrumb>
  ) : (
    <ProjectSwitcher projects={projects} projectId={projectId} pill={ownsProjectCrumb} />
  );
  const parentCrumb =
    sessionId && projectId && parent ? (
      <ParentCrumb parent={parent} onOpen={onOpenSession} />
    ) : undefined;
  return (
    <nav
      aria-label={n('location')}
      data-topbar-part="path"
      className={cn(
        'flex min-w-0 items-center gap-1.5 text-ui',
        (inlineTabStrip || ownsProjectCrumb) && 'flex-1',
      )}
    >
      {menu && sessionTab && ownsProjectCrumb ? (
        sessionTab({ switcher: menu, projectSwitcher: projectCrumb, parentCrumb })
      ) : (
        <>
          {projectCrumb}
          {pageTitle && !outside ? (
            <>
              {known ? (
                <span aria-hidden="true" className="text-muted-foreground">
                  /
                </span>
              ) : null}
              {parentCrumb ? (
                <>
                  {parentCrumb}
                  <span aria-hidden="true" className="text-muted-foreground">
                    /
                  </span>
                </>
              ) : null}
              {menu ? (
                (sessionTab?.({ switcher: menu, projectSwitcher: projectCrumb }) ?? menu)
              ) : (
                <h2
                  data-crumb="current"
                  data-crumb-label=""
                  className="min-w-0 truncate px-2 text-foreground"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {pageTitle}
                </h2>
              )}
            </>
          ) : null}
        </>
      )}
      <span ref={crumbs} className="contents" />
    </nav>
  );
}

function ParentCrumb({
  parent,
  onOpen,
}: {
  parent: ListedSession;
  onOpen: (sessionId: string) => void;
}) {
  const n = useTranslations('Navigation');
  const label = n('openParent', { title: parent.title });
  return useTopbarLayout().project === 'icon' ? (
    <Tooltip content={parent.title}>
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={label}
        data-crumb="parent"
        className="shrink-0"
        onClick={() => onOpen(parent.sessionId)}
      >
        <MessagesSquare />
      </Button>
    </Tooltip>
  ) : (
    <Button
      variant="ghost"
      size="compact"
      aria-label={label}
      data-crumb="parent"
      className="min-w-0 max-w-52 shrink-4 px-2"
      onClick={() => onOpen(parent.sessionId)}
    >
      <span data-crumb-label="" className="truncate">
        {parent.title}
      </span>
    </Button>
  );
}

/** The project Studio works in; choosing one opens it, or the list of all. */
function ProjectSwitcher({
  projects,
  projectId,
  pill = false,
}: {
  projects: ProjectSummary[];
  projectId?: string | undefined;
  pill?: boolean;
}) {
  const t = useTranslations('Projects');
  const n = useTranslations('Navigation');
  const navigate = useNavigate();
  const options = projects.filter((p) => !p.archivedAt || p.projectId === projectId);
  const chosen = options.find((p) => p.projectId === projectId);
  const name = chosen ? projectName(chosen, t('defaultName')) : t('allProjects');
  const icon = useTopbarLayout().project === 'icon';
  return (
    <Menu>
      {icon ? (
        // A narrow bar keeps the project as its icon; the name is the tooltip.
        <Tooltip content={name}>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={n('switchProject', { name })}
                data-crumb="project"
                className={cn('shrink-0', pill && 'rounded-full')}
              />
            }
          >
            <Folder />
          </MenuTrigger>
        </Tooltip>
      ) : (
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="compact"
              aria-label={n('switchProject', { name })}
              data-crumb="project"
              // A project name is never cut mid-word to make room: the session name gives first.
              className={cn(
                'shrink-0 gap-1',
                pill ? 'h-7 max-w-36 rounded-full pl-2.5 pr-1.5 text-caption' : 'max-w-52 px-2',
              )}
              style={pill ? { fontVariationSettings: fontWeights.semibold } : undefined}
            />
          }
        >
          <span data-crumb-label="" className="min-w-0 truncate">
            {name}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </MenuTrigger>
      )}
      <MenuPopup align="start" className="min-w-56">
        <MenuRadioGroup
          value={chosen ? projectId : ''}
          onValueChange={(value) =>
            void navigate({ to: '/projects/$projectId', params: { projectId: String(value) } })
          }
        >
          {options.map((p) => (
            <MenuRadioItem key={p.projectId} value={p.projectId} closeOnClick>
              {projectName(p, t('defaultName'))}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onClick={() => void navigate({ to: '/projects' })}>{t('allProjects')}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}
