import type { ProjectSummary } from '@corral/core';

import {
  Button,
  EmptyView,
  Page,
  Select,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  TermTooltip,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { useMatch, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useReducer, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  libraryProject,
  projectName,
  useCurrentProject,
  useProjectsVersion,
} from '../../projects.ts';
import { useServices } from '../../services.tsx';
import {
  isLibraryView,
  LIBRARY_VIEWS,
  type LibraryView,
  SettingsNavigationContext,
  settingsItemOf,
  useSettingsNavigation,
  workHref,
} from '../../workbench/navigation.ts';
import { HarnessManager } from './HarnessManager.tsx';
import { HookManager } from './HookManager.tsx';
import { LibraryBots } from './LibraryBots.tsx';
import { LibrarySkills } from './LibrarySkills.tsx';
import { McpManager } from './McpManager.tsx';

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

type LibraryData =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; projects: ProjectSummary[] };

// Every library route renders this one component: one per route would remount the pressed tab.
export function LibraryScreen() {
  const path = useMatch({ strict: false, select: (match) => match.pathname });
  const view = path.slice(path.lastIndexOf('/') + 1);
  return <LibraryPage view={isLibraryView(view) ? view : undefined} />;
}

export function LibraryPage({ view = 'skills' }: { view?: LibraryView | undefined }) {
  const t = useTranslations('Library');
  const tp = useTranslations('Projects');
  const location = useRouterState({ select: (state) => state.location });
  const search = validateLibrarySearch(location.search as Record<string, unknown>);
  const remembered = useCurrentProject();
  const projectsVersion = useProjectsVersion();
  const { repository, harnesses } = useServices();
  const navigation = useSettingsNavigation();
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
  const linked = navigation.overlay ? undefined : settingsItemOf(location.state);
  const [item, setItem] = useState(linked);
  const [opened, setOpened] = useState(linked);
  const [itemView, setItemView] = useState(view);
  if (itemView !== view) {
    setItemView(view);
    setItem(linked);
    setOpened(linked);
  } else if (linked && linked !== item) {
    setItem(linked);
    if (!linked.startsWith('row:')) setOpened(linked);
  }
  const scoped = {
    ...navigation,
    projectId,
    item,
    link: ((section, target = projectId, chosen) =>
      navigation.link(section, target, chosen)) as typeof navigation.link,
  };
  const content =
    view === 'skills' ? (
      <LibrarySkills key={projectId} toolbar={toolbar} />
    ) : view === 'bots' ? (
      <LibraryBots toolbar={toolbar} />
    ) : !harnesses ? (
      <EmptyView title={t('localOnly')} />
    ) : view === 'hooks' ? (
      <HookManager key={opened} api={harnesses} toolbar={toolbar} />
    ) : data.state === 'failed' ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-destructive">
        <span>{t('loadFailed')}</span>
        <Button variant="tertiary" size="compact" onClick={reload}>
          {t('retry')}
        </Button>
      </div>
    ) : data.state === 'loading' ? null : view === 'mcp' ? (
      <McpManager
        key={`${projectId}:${opened ?? ''}`}
        api={harnesses}
        projectId={projectId}
        toolbar={toolbar}
      />
    ) : (
      <HarnessManager key={opened} api={harnesses} projectId={projectId} toolbar={toolbar} />
    );

  return (
    <main data-library-view={view} className="flex h-full min-h-0 flex-col">
      <Page title={t('title')}>
        <Tabs
          value={view}
          onValueChange={(next) =>
            void navigate({ to: `/library/${next as LibraryView}`, search: kept })
          }
          className="grid min-w-0 gap-6"
        >
          <div className="@container flex min-w-0 flex-wrap items-center justify-between gap-3">
            <TabsList activateOnFocus={false} aria-label={t('views')} className={tabStripList}>
              {LIBRARY_VIEWS.map((value) => {
                const tab = (
                  <TabItem
                    key={value}
                    value={value}
                    label={t(`view.${value}`)}
                    data-view={value}
                    className={tabStripItem}
                  />
                );
                return value === 'harness' ? (
                  <TermTooltip key={value} term="harness" value={value} side="bottom">
                    {tab}
                  </TermTooltip>
                ) : (
                  tab
                );
              })}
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
              {projects.length > 1 && view !== 'bots' && view !== 'hooks' ? (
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
              <div className="flex flex-wrap items-center gap-2 empty:hidden" ref={setToolbar} />
            </div>
          </div>
          <TabPanel value={view}>
            <SettingsNavigationContext.Provider value={scoped}>
              {content}
            </SettingsNavigationContext.Provider>
          </TabPanel>
        </Tabs>
      </Page>
    </main>
  );
}
