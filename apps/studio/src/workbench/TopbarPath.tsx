import type { ListedSession, ProjectSummary, RunSummary } from '@corral/core';

import {
  Button,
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
import { useTranslations } from 'use-intl';
import { projectName } from '../projects.ts';
import { AssistantCrumb } from './AssistantCrumb.tsx';
import { SessionMenu } from './Breadcrumbs.tsx';
import { useTopbarLayout } from './TopbarSlot.tsx';

type OutsidePage =
  | ['Shell', 'needsYou' | 'library' | 'allProjects' | 'issues' | 'pulls']
  | ['Navigation', 'compare' | 'demo']
  | ['ProofBrief', 'tab']
  | ['Assistant', 'title'];

/** The name a screen outside any project starts its path with, or undefined inside one. */
export function outsidePage(pathname: string): OutsidePage | undefined {
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  if (pathname === '/assistant') return ['Assistant', 'title'];
  if (pathname === '/inbox') return ['Shell', 'needsYou'];
  if (pathname === '/issues') return ['Shell', 'issues'];
  if (pathname === '/pulls') return ['Shell', 'pulls'];
  if (under('/library')) return ['Shell', 'library'];
  if (pathname === '/projects') return ['Shell', 'allProjects'];
  if (pathname === '/compare') return ['Navigation', 'compare'];
  if (pathname === '/demo') return ['Navigation', 'demo'];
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
  onOpenSession,
  crumbs,
  title,
  titled = false,
  assistant = false,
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
  onOpenSession: (sessionId: string) => void;
  /** Where a page portals further path segments. */
  crumbs: (node: HTMLElement | null) => void;
  title?: (node: HTMLElement | null) => void;
  titled?: boolean;
  assistant?: boolean;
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
      />
    ) : null;
  const projectCrumb = assistant ? (
    <AssistantCrumb />
  ) : outside ? (
    <PathCrumb>
      {outside[0] === 'Shell'
        ? shell(outside[1])
        : outside[0] === 'ProofBrief'
          ? brief(outside[1])
          : outside[0] === 'Navigation'
            ? n(outside[1])
            : null}
    </PathCrumb>
  ) : (
    <ProjectSwitcher projects={projects} projectId={projectId} />
  );
  const parentCrumb =
    sessionId && projectId && parent ? (
      <ParentCrumb parent={parent} onOpen={onOpenSession} />
    ) : undefined;
  return (
    <nav
      aria-label={n('location')}
      data-topbar-part="path"
      className="flex min-w-0 items-center gap-1.5 text-body"
    >
      {projectCrumb}
      {pageTitle && !outside ? (
        <>
          {known || assistant ? (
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
          {titled
            ? null
            : (menu ?? (
                <h2
                  data-crumb="current"
                  data-crumb-label=""
                  className="min-w-0 truncate px-2 text-foreground"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {pageTitle}
                </h2>
              ))}
          <span ref={title} className="contents" />
        </>
      ) : null}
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
}: {
  projects: ProjectSummary[];
  projectId?: string | undefined;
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
        <Tooltip content={name}>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={n('switchProject', { name })}
                data-crumb="project"
                className="shrink-0"
              />
            }
          >
            <Folder aria-hidden="true" />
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
              className="max-w-52 shrink-0 gap-1 px-2"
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
