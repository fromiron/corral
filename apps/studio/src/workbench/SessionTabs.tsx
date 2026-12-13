import type { ListedSession, ProjectSummary } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  cn,
  fontWeights,
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
  Tooltip,
  tabStripList,
} from '@corral/react/components';
import { ChevronDown, MessageCircle, Pin, Rows3, Users, X } from '@corral/react/icons';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { remembered, useRemembered } from '../pages/Workbench.tsx';
import { projectName, projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { sessionTabLink } from './panel/historyActions.ts';

type Tab = Pick<ListedSession, 'sessionId' | 'projectId' | 'title' | 'pinned' | 'revision'> & {
  project: string;
  meeting: boolean;
};

type TabGroup = {
  projectId: string;
  project: string;
  tabs: Tab[];
  hasActive: boolean;
};

export interface InlineSessionTabChrome {
  title: string;
  switcher: ReactNode;
  projectSwitcher?: ReactNode;
  parentCrumb?: ReactNode;
}

function groupTabsByProject(tabs: Tab[], activeId: string | undefined): TabGroup[] {
  const groups: TabGroup[] = [];
  const byProject = new Map<string, TabGroup>();
  for (const tab of tabs) {
    let group = byProject.get(tab.projectId);
    if (!group) {
      group = { projectId: tab.projectId, project: tab.project, tabs: [], hasActive: false };
      byProject.set(tab.projectId, group);
      groups.push(group);
    }
    group.tabs.push(tab);
    if (tab.sessionId === activeId) group.hasActive = true;
  }
  return groups;
}

type Memory = { order: string[]; latest: string | null };

function readTabs(value: unknown): Memory {
  if (!value || typeof value !== 'object') return { order: [], latest: null };
  const { order, latest } = value as Partial<Memory>;
  return {
    order: Array.isArray(order) ? [...new Set(order.filter((id) => typeof id === 'string'))] : [],
    latest: typeof latest === 'string' ? latest : null,
  };
}

function previousTabs(scope: string): Memory {
  const old =
    remembered<unknown>(`corral:session-tabs:v2:${scope}`, null) ??
    remembered<unknown>('corral:session-tabs:v1', []);
  if (!Array.isArray(old)) return readTabs(null);
  const items = old.filter((x) => typeof x?.sessionId === 'string');
  return readTabs({
    order: items.map((x) => x.sessionId),
    latest: items.toSorted((a, b) => (Number(a.last) || 0) - (Number(b.last) || 0)).at(-1)
      ?.sessionId,
  });
}

export function useSessionTabs(
  projects: ProjectSummary[],
  sessions: ListedSession[],
  current: string,
  activeId: string | undefined,
) {
  const { workspaceId, mode, persistent, repository } = useServices();
  const projectLabel = useTranslations('Projects');
  const scope = `${mode}:${workspaceId ?? (persistent ? 'local' : 'demo')}`;
  const legacy = useMemo(() => previousTabs(scope), [scope]);
  const [stored, save] = useRemembered<unknown>(`corral:session-tabs:v3:${scope}`, legacy);
  const memory = useMemo(() => readTabs(stored), [stored]);
  const { lastByProject } = useMemo(
    () => ({ scope, lastByProject: new Map<string, string>() }),
    [scope],
  );
  const available = useMemo(() => {
    const labels = new Map(
      projects
        .filter((p) => !p.archivedAt)
        .map((p) => [p.projectId, projectName(p, projectLabel('defaultName'))]),
    );
    const known = new Map<string, Tab>();
    for (const { sessionId, title, projectId, archivedAt, meeting, pinned, revision } of sessions) {
      const project = labels.get(projectId);
      if (project && !archivedAt)
        known.set(sessionId, {
          sessionId,
          title,
          projectId,
          project,
          meeting: Boolean(meeting),
          pinned,
          revision,
        });
    }
    return known;
  }, [projects, sessions, projectLabel]);
  const latest = activeId ?? memory.latest;
  const active = latest ? available.get(latest) : undefined;
  const order = useMemo(() => {
    const pinned = new Set([...available.values()].filter((s) => s.pinned).map((s) => s.sessionId));
    const kept = memory.order.filter((id) => pinned.delete(id));
    return kept.concat([...pinned].reverse());
  }, [available, memory.order]);
  const tabs = useMemo(() => {
    const visible = order.flatMap((id) => available.get(id) ?? []);
    if (active && !active.pinned) visible.push(active);
    return visible;
  }, [active, available, order]);
  useEffect(() => {
    if (!available.size || (activeId && !active)) return;
    if (active) lastByProject.set(active.projectId, active.sessionId);
    if (
      memory.latest !== latest ||
      order.length !== memory.order.length ||
      order.some((id, i) => id !== memory.order[i])
    )
      save({ order, latest });
  }, [active, activeId, available.size, lastByProject, latest, memory, order, save]);
  const previous = lastByProject.get(current);
  const recent =
    active?.projectId === current
      ? active.sessionId
      : previous && available.get(previous)?.projectId === current
        ? previous
        : undefined;
  const remove = useCallback(
    (id: string) => {
      if (latest !== id) return;
      const project = available.get(id)?.projectId;
      if (project && lastByProject.get(project) === id) lastByProject.delete(project);
      save({ order, latest: null });
    },
    [available, lastByProject, latest, order, save],
  );
  const router = useRouter();
  const t = useTranslations('SessionTabs');
  const failureText = useFailureText();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);
  const togglePin = useCallback(
    async (tab: Tab) => {
      if (saving.current) return;
      saving.current = true;
      setPending(tab.sessionId);
      setError(null);
      try {
        const result = await repository.updateSession(tab.sessionId, {
          pinned: !tab.pinned,
          expectedRevision: tab.revision,
        });
        if (!result.ok) setError(t('failed', { title: tab.title, reason: failureText(result) }));
        projectsChanged();
        await router.invalidate();
      } catch (cause) {
        setError(t('failed', { title: tab.title, reason: failureText(cause) }));
        projectsChanged();
      } finally {
        saving.current = false;
        setPending(null);
      }
    },
    [repository, router, t, failureText],
  );
  const alert = error ? (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 px-3 py-1 text-caption text-danger"
    >
      <span>{error}</span>
      <Button
        size="icon-compact"
        variant="ghost"
        aria-label={t('dismiss')}
        onClick={() => setError(null)}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  ) : null;
  return { recent, alert, bar: { tabs, activeId, remove, pending, togglePin } };
}

function reveal(strip: HTMLElement, item: HTMLElement) {
  const outer = strip.getBoundingClientRect(),
    inner = item.getBoundingClientRect();
  const trailing = strip.querySelector<HTMLElement>('[data-tab-trailing]')?.offsetWidth ?? 0;
  const rightEdge = outer.right - trailing;
  const inset = Math.min(16, Math.max(0, (rightEdge - outer.left - inner.width) / 2));
  if (inner.left < outer.left + inset) strip.scrollLeft += inner.left - outer.left - inset;
  else if (inner.right > rightEdge - inset) strip.scrollLeft += inner.right - rightEdge + inset;
}

export const SessionTabs = memo(function SessionTabs({
  tabs,
  activeId,
  remove,
  pending,
  togglePin,
  inline,
  inlineBar = false,
  desktop = true,
}: ReturnType<typeof useSessionTabs>['bar'] & {
  desktop?: boolean;
  inlineBar?: boolean;
  inline?: InlineSessionTabChrome;
}) {
  const t = useTranslations('SessionTabs');
  const router = useRouter();
  const navigate = useNavigate();
  const strip = useRef<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => groupTabsByProject(tabs, activeId), [tabs, activeId]);
  const mixed = groups.length > 1;
  const grouped = mixed || Boolean(inline?.projectSwitcher);
  const singleInline = Boolean(inline && tabs.length === 1 && tabs[0]?.sessionId === activeId);
  const inTopbar = Boolean(inline || inlineBar);
  const isCollapsed = (group: TabGroup) => !group.hasActive && Boolean(collapsed[group.projectId]);
  const hasCollapsed = mixed && groups.some(isCollapsed);
  const visibleTabs = useMemo(
    () =>
      mixed
        ? groups.flatMap((group) =>
            !group.hasActive && collapsed[group.projectId] ? [] : group.tabs,
          )
        : tabs,
    [mixed, groups, tabs, collapsed],
  );
  const selected = tabs.find((item) => item.sessionId === activeId);
  const target = visibleTabs.find((item) => item.sessionId === activeId) ?? visibleTabs[0];
  const show = useCallback(
    (node: HTMLElement | null) => {
      strip.current = node;
      if (!node) return;
      const activeIndex = visibleTabs.findIndex((item) => item.sessionId === activeId);
      const measure = () => {
        setOverflow(node.scrollWidth > node.clientWidth + 1);
        const item = activeIndex >= 0 ? node.querySelector<HTMLElement>('[data-selected]') : null;
        if (item) reveal(node, item);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      for (const child of node.children) observer.observe(child);
      return () => observer.disconnect();
    },
    [activeId, visibleTabs],
  );
  if (!tabs.length) return null;
  const focus = (id: string) => {
    const node = strip.current;
    const link = Array.from(node?.querySelectorAll('a') ?? []).find(
      (link) => link.dataset.sessionTab === id,
    );
    if (node && link) {
      link.focus({ preventScroll: true });
      reveal(node, link.parentElement ?? link);
    }
  };
  const close = async (tab: Tab, index: number) => {
    if (tab.pinned || pending !== null) return;
    const active = tab.sessionId === activeId;
    if (active) {
      await navigate({ to: '/projects/$projectId', params: { projectId: tab.projectId } });
      if (router.state.location.pathname !== `/projects/${tab.projectId}`) return;
    }
    remove(tab.sessionId);
    const next = visibleTabs[index - 1];
    requestAnimationFrame(() => {
      if (next) focus(next.sessionId);
      else document.querySelector<HTMLElement>('[data-topbar-part="path"] button')?.focus();
    });
  };
  const move = (e: KeyboardEvent, tab: Tab, index: number) => {
    if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const to =
      e.key === 'ArrowLeft'
        ? (index + visibleTabs.length - 1) % visibleTabs.length
        : e.key === 'ArrowRight'
          ? (index + 1) % visibleTabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? visibleTabs.length - 1
              : null;
    if (to === null && e.key !== 'Delete') return;
    e.preventDefault();
    e.stopPropagation();
    if (to === null) {
      if (!e.repeat) void close(tab, index);
    } else if (visibleTabs[to]) focus(visibleTabs[to].sessionId);
  };
  const renderTab = (tab: Tab, index: number) => {
    const active = tab === selected;
    const inlineActive = Boolean(inline && active);
    const title = inlineActive && inline ? inline.title : tab.title;
    const label = t('tab', { title, project: tab.project });
    const closeLabel = t('close', { title, project: tab.project });
    const pinLabel = t(tab.pinned ? 'unpin' : 'pin', {
      title,
      project: tab.project,
    });
    const Icon = tab.meeting ? Users : MessageCircle;
    const link = (
      <Tooltip content={label}>
        <Button
          size="compact"
          variant="ghost"
          render={
            <Link
              {...sessionTabLink(tab.sessionId, desktop)}
              activeOptions={{ exact: true, includeSearch: false }}
            />
          }
          aria-label={label}
          onKeyDown={(e) => move(e, tab, index)}
          data-session-tab={tab.sessionId}
          aria-current={active ? 'page' : undefined}
          tabIndex={tab === target ? 0 : -1}
          className={cn(
            'min-w-0 max-w-48 gap-1.5 rounded-full pl-2.5 pr-1.5 text-ui',
            active ? 'text-foreground' : 'text-muted-foreground',
          )}
          style={{
            fontVariationSettings: active ? fontWeights.semibold : fontWeights.normal,
          }}
        >
          <Icon aria-hidden="true" />
          <span className="session-tab-label" data-label={title}>
            <span
              data-crumb-label={inlineActive ? '' : undefined}
              className="col-start-1 row-start-1 min-w-0 truncate"
            >
              {title}
            </span>
          </span>
        </Button>
      </Tooltip>
    );
    return (
      <div
        key={tab.sessionId}
        data-selected={active ? '' : undefined}
        data-crumb={inlineActive ? 'current' : undefined}
        className={cn(
          'flex min-w-0 items-center gap-0.5 rounded-full pr-1 transition-colors duration-(--duration-fast)',
          singleInline ? 'max-w-64' : 'shrink-0',
          active ? 'bg-surface-4 shadow-surface-2' : 'hover:bg-hover',
        )}
      >
        {inlineActive && inline ? (
          <h2 className="flex min-w-0" aria-label={title}>
            {link}
          </h2>
        ) : (
          link
        )}
        <Tooltip content={pinLabel}>
          <Button
            size="icon-compact"
            variant="ghost"
            className={cn(
              'size-6 shrink-0 rounded-full',
              tab.pinned ? 'text-foreground' : 'text-muted-foreground',
            )}
            aria-label={pinLabel}
            tabIndex={tab === target ? 0 : -1}
            aria-busy={pending === tab.sessionId}
            aria-disabled={pending !== null}
            onKeyDown={(e) => move(e, tab, index)}
            onClick={() => void togglePin(tab)}
          >
            <Pin aria-hidden="true" className={cn('size-3.5', tab.pinned && 'fill-current')} />
          </Button>
        </Tooltip>
        {!tab.pinned ? (
          <Button
            size="icon-compact"
            variant="ghost"
            className="size-6 shrink-0 rounded-full text-muted-foreground"
            aria-label={closeLabel}
            aria-disabled={pending !== null}
            title={closeLabel}
            onKeyDown={(e) => move(e, tab, index)}
            tabIndex={tab === target ? 0 : -1}
            onClick={() => void close(tab, index)}
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        ) : null}
      </div>
    );
  };
  return (
    <div
      data-topbar-single-tab={singleInline ? '' : undefined}
      data-topbar-tabs={inTopbar && !singleInline ? '' : undefined}
      className={cn(
        'flex min-w-0 items-center',
        inTopbar ? 'min-w-0 flex-1' : 'shrink-0 border-b border-border/50',
      )}
    >
      <nav
        ref={singleInline ? undefined : show}
        aria-label={t('label')}
        aria-description={t('keys')}
        className={cn(
          'flex min-w-0 items-center gap-1.5',
          !singleInline && [tabStripList, 'overscroll-x-contain'],
          inTopbar ? 'px-1 py-1.5' : 'flex-1 px-2 py-1',
        )}
      >
        {grouped ? (
          groups.map((group) => {
            const folded = isCollapsed(group);
            const activeProject = group.hasActive && Boolean(inline?.projectSwitcher);
            const groupAction = t(folded ? 'expandGroup' : 'collapseGroup', {
              project: group.project,
              count: group.tabs.length,
            });
            return (
              <div
                key={group.projectId}
                data-project-group={group.projectId}
                data-active-group={group.hasActive ? '' : undefined}
                className={cn(
                  'flex items-center gap-0.5 rounded-full p-0.5 ring-1 ring-inset transition-colors duration-(--duration-fast)',
                  singleInline ? 'min-w-0' : 'shrink-0',
                  group.hasActive
                    ? 'bg-muted ring-border/40 dark:bg-background dark:ring-border/60'
                    : 'bg-muted/75 ring-border/30 dark:bg-background/70 dark:ring-border/45',
                )}
              >
                {activeProject ? (
                  inline?.projectSwitcher
                ) : (
                  <Tooltip content={groupAction}>
                    <Button
                      size="compact"
                      variant="ghost"
                      data-project-group-toggle={group.projectId}
                      aria-expanded={!folded}
                      aria-label={groupAction}
                      className="h-7 max-w-36 shrink-0 gap-1 rounded-full pl-2.5 pr-1.5 text-caption text-muted-foreground hover:text-foreground"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                      onClick={() =>
                        setCollapsed((current) => ({
                          ...current,
                          [group.projectId]: !folded,
                        }))
                      }
                    >
                      <span className="min-w-0 truncate">{group.project}</span>
                      {folded ? (
                        <span
                          aria-hidden="true"
                          className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-4 px-1.5 text-micro text-foreground shadow-surface-2 tabular-nums"
                        >
                          {group.tabs.length}
                        </span>
                      ) : null}
                      <ChevronDown
                        aria-hidden="true"
                        className={cn(
                          'size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast)',
                          folded && '-rotate-90',
                        )}
                      />
                    </Button>
                  </Tooltip>
                )}
                {!folded ? (
                  <>
                    <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/70" />
                    {group.tabs.map((tab) => {
                      const index = visibleTabs.indexOf(tab);
                      return (
                        <Fragment key={tab.sessionId}>
                          {tab.sessionId === activeId && inline?.parentCrumb ? (
                            <>
                              {inline.parentCrumb}
                              <span aria-hidden="true" className="px-0.5 text-muted-foreground">
                                /
                              </span>
                            </>
                          ) : null}
                          {renderTab(tab, index)}
                        </Fragment>
                      );
                    })}
                  </>
                ) : null}
              </div>
            );
          })
        ) : (
          <div
            className={cn(
              'flex items-center gap-0.5 rounded-full bg-muted p-0.5 ring-1 ring-inset ring-border/40 dark:bg-background dark:ring-border/60',
              singleInline ? 'min-w-0' : 'shrink-0',
            )}
          >
            {visibleTabs.map((tab, index) => renderTab(tab, index))}
          </div>
        )}
        {inline?.switcher ? (
          <div
            data-tab-trailing=""
            className="sticky right-0 flex shrink-0 items-center rounded-full bg-muted p-0.5 ring-1 ring-inset ring-border/40 dark:bg-background dark:ring-border/60"
          >
            {inline.switcher}
          </div>
        ) : null}
      </nav>
      {!singleInline && (overflow || hasCollapsed) ? (
        <Menu>
          <Tooltip content={t('all')}>
            <MenuTrigger
              render={
                <Button
                  aria-label={t('all')}
                  size="icon-compact"
                  variant="ghost"
                  className={cn('shrink-0 rounded-full', inTopbar ? 'ml-0.5' : 'mr-1')}
                />
              }
            >
              <Rows3 aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </MenuTrigger>
          </Tooltip>
          <MenuPopup aria-label={t('all')} align="end" className="min-w-56 max-w-80">
            <MenuRadioGroup
              value={selected?.sessionId ?? ''}
              onValueChange={(id) => {
                const picked = tabs.find((item) => item.sessionId === String(id));
                if (picked) setCollapsed((current) => ({ ...current, [picked.projectId]: false }));
                void navigate(sessionTabLink(String(id), desktop));
              }}
            >
              {tabs.map((tab) => {
                const label = t('tab', { title: tab.title, project: tab.project });
                return (
                  <MenuRadioItem
                    closeOnClick
                    key={tab.sessionId}
                    value={tab.sessionId}
                    aria-label={label}
                    label={label}
                  >
                    <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                      <span className="truncate" title={tab.title}>
                        {tab.title}
                      </span>
                      <span className="max-w-24 truncate text-caption text-muted-foreground">
                        {tab.project}
                      </span>
                    </span>
                  </MenuRadioItem>
                );
              })}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
});
