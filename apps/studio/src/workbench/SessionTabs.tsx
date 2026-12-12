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
import { ChevronDown, MessageCircle, Pin, Users, X } from '@corral/react/icons';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import {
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
  const inset = Math.min(16, Math.max(0, (outer.width - inner.width) / 2));
  if (inner.left < outer.left + inset) strip.scrollLeft += inner.left - outer.left - inset;
  else if (inner.right > outer.right - inset) strip.scrollLeft += inner.right - outer.right + inset;
}

export const SessionTabs = memo(function SessionTabs({
  tabs,
  activeId,
  remove,
  pending,
  togglePin,
  inline,
  desktop = true,
}: ReturnType<typeof useSessionTabs>['bar'] & {
  desktop?: boolean;
  inline?: { title: string; switcher: ReactNode };
}) {
  const t = useTranslations('SessionTabs');
  const router = useRouter();
  const navigate = useNavigate();
  const strip = useRef<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState(false);
  const mixed = tabs.some((tab) => tab.projectId !== tabs[0]?.projectId);
  const selected = tabs.find((t) => t.sessionId === activeId);
  const target = selected ?? tabs[0];
  const show = useCallback(
    (node: HTMLElement | null) => {
      strip.current = node;
      if (!node) return;
      const index = tabs.findIndex((tab) => tab.sessionId === activeId);
      const item = node.children[index];
      const measure = () => {
        const available = node.parentElement?.clientWidth ?? node.clientWidth;
        setOverflow(node.scrollWidth > available + 1);
        if (item instanceof HTMLElement) reveal(node, item);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      for (const child of node.children) observer.observe(child);
      return () => observer.disconnect();
    },
    [activeId, tabs],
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
    const next = tabs[index - 1];
    requestAnimationFrame(() => {
      if (next) focus(next.sessionId);
      else document.querySelector<HTMLElement>('[data-topbar-part="path"] button')?.focus();
    });
  };
  const move = (e: KeyboardEvent, tab: Tab, index: number) => {
    if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const to =
      e.key === 'ArrowLeft'
        ? (index + tabs.length - 1) % tabs.length
        : e.key === 'ArrowRight'
          ? (index + 1) % tabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : null;
    if (to === null && e.key !== 'Delete') return;
    e.preventDefault();
    e.stopPropagation();
    if (to === null) {
      if (!e.repeat) void close(tab, index);
    } else if (tabs[to]) focus(tabs[to].sessionId);
  };
  return (
    <div
      data-crumb={inline ? 'current' : undefined}
      className={cn(
        'flex min-w-0 items-center',
        inline ? 'max-w-80' : 'shrink-0 border-b border-border/50',
      )}
    >
      <nav
        ref={inline ? undefined : show}
        aria-label={t('label')}
        aria-description={t('keys')}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1',
          !inline && [tabStripList, 'overscroll-x-contain px-2 py-1'],
        )}
      >
        {tabs.map((tab, index) => {
          const active = tab === selected;
          const title = inline?.title ?? tab.title;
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
                  'min-w-0 gap-1.5 px-2 text-ui',
                  inline ? 'max-w-full' : 'max-w-52',
                  active ? 'text-foreground' : 'text-muted-foreground',
                )}
                style={{
                  fontVariationSettings: active ? fontWeights.semibold : fontWeights.normal,
                }}
              >
                {mixed ? (
                  <span
                    aria-hidden="true"
                    className="max-w-20 truncate rounded-sm bg-foreground/[0.06] px-1 text-caption"
                  >
                    {tab.project}
                  </span>
                ) : inline ? null : (
                  <Icon aria-hidden="true" />
                )}
                <span data-crumb-label={inline ? '' : undefined} className="min-w-0 truncate">
                  {title}
                </span>
              </Button>
            </Tooltip>
          );
          return (
            <div
              key={tab.sessionId}
              data-selected={active ? '' : undefined}
              className={cn(
                'flex min-w-0 items-center gap-0.5 rounded-lg pr-1',
                !inline && 'shrink-0',
                active ? 'bg-foreground/[0.08]' : 'hover:bg-hover',
              )}
            >
              {inline ? (
                <>
                  <h2 className="flex min-w-0 max-w-64" aria-label={title}>
                    {link}
                  </h2>
                  {inline.switcher}
                </>
              ) : (
                link
              )}
              <Tooltip content={pinLabel}>
                <Button
                  size="icon-compact"
                  variant="ghost"
                  className={cn(
                    'size-6 shrink-0',
                    tab.pinned ? 'text-foreground' : 'text-muted-foreground',
                  )}
                  aria-label={pinLabel}
                  tabIndex={tab === target ? 0 : -1}
                  aria-busy={pending === tab.sessionId}
                  aria-disabled={pending !== null}
                  onKeyDown={(e) => move(e, tab, index)}
                  onClick={() => void togglePin(tab)}
                >
                  <Pin
                    aria-hidden="true"
                    className={cn('size-3.5', tab.pinned && 'fill-current')}
                  />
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
                  onKeyDown={(e) => move(e, tab, index)}
                  tabIndex={tab === target ? 0 : -1}
                  onClick={() => void close(tab, index)}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </Button>
              ) : null}
            </div>
          );
        })}
      </nav>
      {!inline && overflow ? (
        <Menu>
          <Tooltip content={t('all')}>
            <MenuTrigger
              render={
                <Button
                  aria-label={t('all')}
                  size="icon-compact"
                  variant="ghost"
                  className="mr-1 shrink-0"
                />
              }
            >
              <ChevronDown aria-hidden="true" />
            </MenuTrigger>
          </Tooltip>
          <MenuPopup aria-label={t('all')} align="end" className="min-w-56 max-w-80">
            <MenuRadioGroup
              value={selected?.sessionId ?? ''}
              onValueChange={(id) => void navigate(sessionTabLink(String(id), desktop))}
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
