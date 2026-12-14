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
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Tooltip,
  tabStripList,
} from '@corral/react/components';
import { ChevronDown, Clock3, MessageCircle, Pin, Rows3, Users, X } from '@corral/react/icons';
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
  parentCrumb?: ReactNode;
}

function groupTabsByProject(tabs: Tab[], projectId: string | undefined): TabGroup[] {
  const groups: TabGroup[] = [];
  const byProject = new Map<string, TabGroup>();
  for (const tab of tabs) {
    let group = byProject.get(tab.projectId);
    if (!group) {
      group = {
        projectId: tab.projectId,
        project: tab.project,
        tabs: [],
        hasActive: tab.projectId === projectId,
      };
      byProject.set(tab.projectId, group);
      groups.push(group);
    }
    group.tabs.push(tab);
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
  projectId: homeProjectId,
  inlineBar = false,
  desktop = true,
}: ReturnType<typeof useSessionTabs>['bar'] & {
  desktop?: boolean;
  inlineBar?: boolean;
  projectId?: string | undefined;
  inline?: InlineSessionTabChrome;
}) {
  const t = useTranslations('SessionTabs');
  const router = useRouter();
  const navigate = useNavigate();
  const strip = useRef<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  const [foldAt, setFoldAt] = useState<{ content: string; width: number } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const selected = tabs.find((item) => item.sessionId === activeId);
  const projectId = selected?.projectId ?? homeProjectId;
  const projectStrip = Boolean(inline || homeProjectId);
  const recent = projectStrip ? tabs.find((tab) => !tab.pinned) : undefined;
  const groups = useMemo(
    () => groupTabsByProject(recent ? tabs.filter((tab) => tab !== recent) : tabs, projectId),
    [tabs, recent, projectId],
  );
  const mixed = groups.length > 1;
  const grouped = mixed || projectStrip;
  const singleInline = Boolean(inline && tabs.length === 1 && selected);
  const inTopbar = Boolean(inline || inlineBar);
  const content = useMemo(
    () => JSON.stringify(tabs.map((tab) => [tab.projectId, tab.project, tab.title, tab.pinned])),
    [tabs],
  );
  const foldProjects = projectStrip && foldAt !== null;
  const folded = useMemo(
    () =>
      new Set(
        groups
          .filter(
            (group) =>
              !group.hasActive &&
              (projectStrip ? foldProjects : mixed && collapsed[group.projectId]),
          )
          .map((group) => group.projectId),
      ),
    [groups, projectStrip, foldProjects, mixed, collapsed],
  );
  const visibleTabs = useMemo(() => {
    const shown = groups.flatMap((group) => (folded.has(group.projectId) ? [] : group.tabs));
    return recent ? [recent, ...shown] : shown;
  }, [groups, folded, recent]);
  const target = selected ?? visibleTabs[0];
  const show = useCallback(
    (node: HTMLElement | null) => {
      strip.current = node;
      if (!node) return;
      const activeIndex = visibleTabs.findIndex((item) => item.sessionId === activeId);
      const measure = () => {
        const menuWidth = node.querySelector<HTMLElement>('[data-tab-overflow]')?.offsetWidth ?? 0;
        const available = node.parentElement?.clientWidth ?? node.clientWidth;
        const needsScroll = node.scrollWidth - menuWidth > available + 1;
        setOverflow(needsScroll);
        if (projectStrip && groups.some((group) => !group.hasActive)) {
          const controls =
            (node.querySelector<HTMLElement>('[data-tab-trailing]')?.offsetWidth ?? 0) - menuWidth;
          if (foldProjects) {
            const preview = node.querySelector('[data-project-group-toggle][aria-expanded="true"]');
            if (
              available - controls + 1 >= foldAt.width ||
              (!preview && foldAt.content !== content)
            )
              setFoldAt(null);
          } else if (needsScroll) {
            setFoldAt({ content, width: node.scrollWidth - menuWidth - controls });
          }
        }
        const item =
          node.querySelector<HTMLElement>('[data-tab-item]:focus-within') ??
          (activeIndex >= 0 ? node.querySelector<HTMLElement>('[data-selected]') : null);
        if (item) reveal(node, item);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      for (const child of node.children) observer.observe(child);
      return () => observer.disconnect();
    },
    [activeId, visibleTabs, projectStrip, groups, foldProjects, foldAt, content],
  );
  if (!tabs.length) return null;
  const focus = (id: string) => {
    const node = strip.current;
    const link = Array.from(node?.querySelectorAll('a') ?? []).find(
      (link) => link.dataset.sessionTab === id,
    );
    if (node && link) {
      link.focus({ preventScroll: true });
      reveal(node, link.closest<HTMLElement>('[data-tab-item]') ?? link);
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
  const renderTab = (tab: Tab, index = -1) => {
    const active = tab === selected;
    const inlineActive = Boolean(inline && active);
    const title = inlineActive && inline ? inline.title : tab.title;
    const label = t('tab', { title, project: tab.project });
    const closeLabel = t('close', { title, project: tab.project });
    const pinLabel = t(tab.pinned ? 'unpin' : 'pin', {
      title,
      project: tab.project,
    });
    const Icon = tab === recent ? Clock3 : tab.meeting ? Users : MessageCircle;
    const inPopup = index < 0;
    const tabIndex = inPopup || tab === target ? 0 : -1;
    const onKeyDown = inPopup ? undefined : (e: KeyboardEvent) => move(e, tab, index);
    const link = (
      <Tooltip
        escapeThrough={inPopup}
        content={tab === recent ? t('recent', { title, project: tab.project }) : label}
      >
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
          onKeyDown={onKeyDown}
          data-session-tab={tab.sessionId}
          data-crumb={inlineActive ? 'current' : undefined}
          tabIndex={tabIndex}
          className={cn(
            'min-w-0 max-w-48 gap-1.5 rounded-lg pl-2.5 pr-1.5 text-ui',
            inPopup && 'flex-1 justify-start',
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
        data-tab-item=""
        data-selected={active ? '' : undefined}
        className={cn(
          'flex min-w-0 items-center gap-0.5 rounded-lg pr-1 transition-colors duration-(--duration-fast)',
          singleInline ? 'max-w-64' : 'shrink-0',
          active ? 'bg-active' : 'hover:bg-hover',
        )}
      >
        {inlineActive && inline ? (
          <h2 className="flex min-w-0" aria-label={title}>
            {link}
          </h2>
        ) : (
          link
        )}
        <Tooltip escapeThrough={inPopup} content={pinLabel}>
          <Button
            size="icon-compact"
            variant="ghost"
            className="size-6 shrink-0 text-muted-foreground"
            aria-label={pinLabel}
            tabIndex={tabIndex}
            aria-busy={pending === tab.sessionId}
            aria-disabled={pending !== null}
            onKeyDown={onKeyDown}
            onClick={() => void togglePin(tab)}
          >
            <Pin aria-hidden="true" className={cn('size-3.5', tab.pinned && 'fill-current')} />
          </Button>
        </Tooltip>
        {!tab.pinned ? (
          <Button
            size="icon-compact"
            variant="ghost"
            className="size-6 shrink-0 text-muted-foreground"
            aria-label={closeLabel}
            aria-disabled={pending !== null}
            title={closeLabel}
            onKeyDown={onKeyDown}
            tabIndex={tabIndex}
            onClick={() => void close(tab, index)}
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        ) : null}
      </div>
    );
  };
  const renderInlineTab = (tab: Tab) => (
    <Fragment key={tab.sessionId}>
      {tab === selected && inline?.parentCrumb ? (
        <>
          {inline.parentCrumb}
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
        </>
      ) : null}
      {renderTab(tab, visibleTabs.indexOf(tab))}
    </Fragment>
  );
  const separator = <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />;
  const openMenu =
    !singleInline && (overflow || folded.size > 0) ? (
      <Menu>
        <Tooltip content={t('all')}>
          <MenuTrigger
            render={
              <Button
                aria-label={t('all')}
                size="icon-compact"
                variant="ghost"
                data-tab-overflow=""
                className={cn('shrink-0', !inTopbar && 'mr-1')}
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
              if (picked && !projectStrip)
                setCollapsed((current) => ({ ...current, [picked.projectId]: false }));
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
    ) : null;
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
          'flex min-w-0 flex-1 items-center gap-1.5',
          !singleInline && [tabStripList, 'overscroll-x-contain'],
          inTopbar ? 'px-1 py-1.5' : 'px-2 py-1',
          inline && 'session-tab-strip @container/strip pr-0',
        )}
      >
        {recent ? (
          <div
            data-tab-recent=""
            className={cn('flex items-center gap-1', singleInline ? 'min-w-0' : 'shrink-0')}
          >
            {renderInlineTab(recent)}
            {!groups.some((group) => group.projectId === recent.projectId) ? (
              <ProjectLabel name={recent.project} />
            ) : null}
          </div>
        ) : null}
        {grouped ? (
          groups.map((group, groupIndex) => (
            <Fragment key={group.projectId}>
              {recent || groupIndex > 0 ? separator : null}
              <div
                data-project-group={group.projectId}
                data-active-group={group.hasActive ? '' : undefined}
                className={cn('flex items-center gap-1', singleInline ? 'min-w-0' : 'shrink-0')}
              >
                {group.hasActive || (projectStrip && !foldProjects) ? (
                  <ProjectLabel name={group.project} />
                ) : (
                  <ProjectDisclosure
                    group={group}
                    folded={folded.has(group.projectId)}
                    onPreviewClose={() => {
                      if (foldAt?.content !== content) setFoldAt(null);
                    }}
                    onToggle={() =>
                      setCollapsed((current) => ({
                        ...current,
                        [group.projectId]: !current[group.projectId],
                      }))
                    }
                  >
                    {projectStrip ? group.tabs.map((tab) => renderTab(tab)) : null}
                  </ProjectDisclosure>
                )}
                {!folded.has(group.projectId) && group.tabs.map(renderInlineTab)}
              </div>
            </Fragment>
          ))
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            {visibleTabs.map((tab, index) => renderTab(tab, index))}
          </div>
        )}
        {inline?.switcher ? (
          <div
            data-tab-trailing=""
            className="sticky right-0 ml-auto flex shrink-0 items-center bg-surface-2 px-1"
          >
            {openMenu}
            {inline.switcher}
          </div>
        ) : null}
      </nav>
      {!inline && openMenu}
    </div>
  );
});

function ProjectLabel({ name }: { name: string }) {
  return (
    <span
      className="max-w-36 shrink-0 truncate px-1 text-caption text-muted-foreground"
      title={name}
    >
      {name}
    </span>
  );
}

function ProjectDisclosure({
  group,
  folded,
  onToggle,
  onPreviewClose,
  children,
}: {
  children: ReactNode;
  group: TabGroup;
  folded: boolean;
  onToggle: () => void;
  onPreviewClose: () => void;
}) {
  const t = useTranslations('SessionTabs');
  const disclosure = useRef<HTMLButtonElement>(null);
  const caption = (
    <>
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-3.5 shrink-0 transition-transform duration-(--duration-fast)',
          folded && '-rotate-90',
          children && 'group-data-[popup-open]:rotate-0',
        )}
      />
      <span className="min-w-0 truncate">{group.project}</span>
      {folded ? (
        <span
          aria-hidden="true"
          className="min-w-5 shrink-0 rounded-full bg-muted px-1 text-center text-micro tabular-nums"
        >
          {group.tabs.length}
        </span>
      ) : null}
    </>
  );
  const className = 'h-7 max-w-36 shrink-0 gap-1 px-1 text-caption text-muted-foreground';
  const action = t(folded ? 'expandGroup' : 'collapseGroup', {
    project: group.project,
    count: group.tabs.length,
  });
  const trigger = (
    <Button
      size="compact"
      variant="ghost"
      data-project-group-toggle={group.projectId}
      aria-label={action}
      className={className}
      {...(children ? {} : { 'aria-expanded': !folded, onClick: onToggle })}
    >
      {caption}
    </Button>
  );
  return children ? (
    <Popover
      onOpenChangeComplete={(open) => {
        if (!open) onPreviewClose();
      }}
    >
      <PopoverTrigger ref={disclosure} openOnHover render={trigger} />
      <PopoverPopup
        align="start"
        padding="compact"
        aria-label={group.project}
        finalFocus={() => disclosure.current ?? false}
      >
        <div className="flex min-w-48 flex-col gap-1">{children}</div>
      </PopoverPopup>
    </Popover>
  ) : (
    <Tooltip content={action}>{trigger}</Tooltip>
  );
}
