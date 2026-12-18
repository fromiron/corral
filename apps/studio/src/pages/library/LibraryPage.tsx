import type { ProjectSummary } from '@corral/core';

import {
  Button,
  Page,
  Select,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useReducer, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  libraryProject,
  projectName,
  useCurrentProject,
  useProjectsVersion,
} from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { workHref } from '../../workbench/navigation.ts';
import { LibraryPlaybooks } from './LibraryPlaybooks.tsx';

export { LibraryPlaybooks };

import { LibraryResources } from './LibraryResources.tsx';
import { LibrarySkills } from './LibrarySkills.tsx';

export const LIBRARY_VIEWS = ['playbooks', 'skills', 'resources'] as const;
export type LibraryView = (typeof LIBRARY_VIEWS)[number];

export interface LibrarySearch {
  project?: string;
  returnTo?: string;
}

export function validateLibrarySearch(search: Record<string, unknown>): LibrarySearch {
  const returnTo = workHref(search.returnTo);
  return {
    ...(typeof search.project === 'string' && search.project && search.project.length <= 256
      ? { project: search.project }
      : {}),
    ...(returnTo ? { returnTo } : {}),
  };
}

const VIEW_ROUTES = {
  playbooks: '/library/playbooks',
  skills: '/library/skills',
  resources: '/library/resources',
} as const satisfies Record<LibraryView, string>;

type LibraryData =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; projects: ProjectSummary[] };

export function LibraryPage({ view = 'playbooks' }: { view?: LibraryView | undefined }) {
  const t = useTranslations('Library');
  const tp = useTranslations('Projects');
  const location = useRouterState({ select: (state) => state.location });
  const search = validateLibrarySearch(location.search as Record<string, unknown>);
  const remembered = useCurrentProject();
  const projectsVersion = useProjectsVersion();
  const { repository } = useServices();
  const navigate = useNavigate();
  const [reloads, reload] = useReducer((count: number) => count + 1, 0);
  const [data, setData] = useState<LibraryData>({ state: 'loading' });
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    let live = true;
    void projectsVersion;
    void reloads;
    void repository.listProjects().then(
      (projects) => {
        if (live) setData({ state: 'ready', projects });
      },
      () => {
        if (live) setData({ state: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [repository, projectsVersion, reloads]);

  const projects = data.state === 'ready' ? data.projects : [];
  // Without a filter, the project opened last; a filter naming no project falls back to it.
  const requested = search.project ?? remembered;
  const project = libraryProject(projects, requested, remembered);
  const projectId = project?.projectId ?? requested;
  const kept = {
    ...(search.project ? { project: search.project } : {}),
    ...(search.returnTo ? { returnTo: search.returnTo } : {}),
  };
  const returnTo = search.returnTo;
  const content =
    view === 'skills' ? (
      <LibrarySkills key={projectId} projectId={projectId} toolbar={toolbar} />
    ) : data.state === 'failed' ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-destructive">
        <span>{t('loadFailed')}</span>
        <Button variant="tertiary" size="compact" onClick={reload}>
          {t('retry')}
        </Button>
      </div>
    ) : data.state === 'loading' ? null : view === 'playbooks' ? (
      <LibraryPlaybooks
        key={projectId}
        projectId={projectId}
        disabled={!project || !!project.archivedAt}
      />
    ) : (
      <LibraryResources key={projectId} projectId={projectId} returnTo={returnTo} />
    );

  return (
    <main data-library-view={view} className="flex min-h-0 flex-1 flex-col">
      <Page title={t('title')}>
        <Tabs
          value={view}
          onValueChange={(next) =>
            void navigate({ to: VIEW_ROUTES[next as LibraryView], search: kept })
          }
          className="grid min-w-0 gap-6"
        >
          <div className="@container flex min-w-0 flex-wrap items-center justify-between gap-3">
            <TabsList aria-label={t('views')} className={tabStripList}>
              {LIBRARY_VIEWS.map((value) => (
                <TabItem
                  key={value}
                  value={value}
                  label={t(`view.${value}`)}
                  data-view={value}
                  className={tabStripItem}
                />
              ))}
            </TabsList>
            <div className="flex flex-wrap items-center gap-2">
              {returnTo ? (
                <Button
                  variant="ghost"
                  size="compact"
                  onClick={() => void navigate({ href: returnTo })}
                >
                  <ArrowLeft aria-hidden />
                  {t('back')}
                </Button>
              ) : null}
              {projects.length > 1 ? (
                <Select
                  label={t('project')}
                  variant="chip"
                  value={projectId}
                  onValueChange={(value) =>
                    void navigate({
                      to: location.pathname,
                      search: { ...location.search, project: value },
                      replace: true,
                      resetScroll: false,
                    })
                  }
                  options={projects.map((item) => ({
                    value: item.projectId,
                    label: item.archivedAt
                      ? `${projectName(item, tp('defaultName'))} · ${tp('archived')}`
                      : projectName(item, tp('defaultName')),
                  }))}
                />
              ) : null}
              {/* Each list view puts its own actions here, at the end of the one toolbar row. */}
              {view === 'skills' ? (
                <div className="flex flex-wrap items-center gap-2 empty:hidden" ref={setToolbar} />
              ) : null}
            </div>
          </div>
          <TabPanel value={view}>{content}</TabPanel>
        </Tabs>
      </Page>
    </main>
  );
}
