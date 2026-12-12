import type { ListedSession, ProjectSummary } from '@corral/core';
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
} from '@corral/react/components';
import { ChevronDown, MessageCircle, Users, X } from '@corral/react/icons';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { remembered, useRemembered } from '../pages/Workbench.tsx';
import { projectName } from '../projects.ts';
import { useServices } from '../services.tsx';

const MAX_TABS = 20;

type Visit = { sessionId: string; last: number };
type Tab = Visit & { title: string; projectId: string; project: string; meeting: boolean };

function visits(raw: unknown): Visit[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set<string>();
  const result: Visit[] = [];
  for (const item of raw) {
    if (!item || typeof item.sessionId !== 'string' || ids.has(item.sessionId)) continue;
    const last = Number.isSafeInteger(item.last) && item.last >= 0 ? item.last : result.length;
    ids.add(item.sessionId);
    result.push({ sessionId: item.sessionId, last });
  }
  return result.slice(-MAX_TABS);
}

function visit(list: Visit[], id: string) {
  const latest = list.reduce((max, v) => Math.max(v.last, max), -1);
  if (list.some((v) => v.sessionId === id && v.last === latest)) return list;
  if (list.some((v) => v.sessionId === id))
    return list.map((v) => (v.sessionId === id ? { sessionId: id, last: latest + 1 } : v));
  const oldest = Math.min(...list.map((v) => v.last));
  const next =
    list.length === MAX_TABS
      ? list.toSpliced(
          list.findIndex((v) => v.last === oldest),
          1,
        )
      : list;
  return [...next, { sessionId: id, last: latest + 1 }];
}

export function useSessionTabs(
  projects: ProjectSummary[],
  sessions: ListedSession[],
  current: string,
  activeId: string | undefined,
) {
  const { workspaceId, mode, persistent } = useServices();
  const projectLabel = useTranslations('Projects');
  const key = `corral:session-tabs:v2:${mode}:${workspaceId ?? (persistent ? 'local' : 'demo')}`;
  const previous = useMemo(() => visits(remembered<unknown>('corral:session-tabs:v1', [])), []);
  const [raw, save] = useRemembered<unknown>(key, previous);
  const saved = useMemo(() => visits(raw), [raw]);
  const available = useMemo(() => {
    const scope = new Map(
      projects
        .filter((p) => !p.archivedAt)
        .map((p) => [p.projectId, projectName(p, projectLabel('defaultName'))]),
    );
    const known = new Map<string, Omit<Tab, 'last'>>();
    for (const session of sessions) {
      const { sessionId, title, projectId, archivedAt, meeting } = session;
      const project = scope.get(projectId);
      if (project && !archivedAt)
        known.set(sessionId, { sessionId, title, projectId, project, meeting: Boolean(meeting) });
    }
    return known;
  }, [projects, sessions, projectLabel]);
  const open = useMemo(() => {
    if (!activeId || !available.has(activeId)) return saved;
    const valid = saved.filter((v) => available.has(v.sessionId));
    return visit(valid.length === saved.length ? saved : valid, activeId);
  }, [activeId, available, saved]);
  useEffect(() => {
    if (open !== saved) save(open);
  }, [open, saved, save]);
  const tabs = useMemo(
    () =>
      open.flatMap((v) => {
        const tab = available.get(v.sessionId);
        return tab ? [{ ...tab, last: v.last }] : [];
      }),
    [available, open],
  );
  const recent = tabs
    .filter((tab) => tab.projectId === current)
    .sort((a, b) => b.last - a.last)[0]?.sessionId;
  const remove = useCallback(
    (id: string) => save(open.filter((v) => v.sessionId !== id)),
    [open, save],
  );
  return { tabs, activeId, recent, remove };
}

function reveal(strip: HTMLElement, item: HTMLElement) {
  const outer = strip.getBoundingClientRect(),
    inner = item.getBoundingClientRect();
  if (inner.left < outer.left) strip.scrollLeft += inner.left - outer.left - 6;
  else if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right + 6;
}

export const SessionTabs = memo(function SessionTabs({
  tabs,
  activeId,
  remove,
}: ReturnType<typeof useSessionTabs>) {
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
    const active = tab.sessionId === activeId;
    const next = active
      ? tabs.filter((other) => other !== tab).sort((a, b) => b.last - a.last)[0]
      : (tabs[index + 1] ?? tabs[index - 1]);
    if (active) {
      if (next)
        await navigate({ to: '/sessions/$sessionId', params: { sessionId: next.sessionId } });
      else await navigate({ to: '/projects/$projectId', params: { projectId: tab.projectId } });
      const path = next ? `/sessions/${next.sessionId}` : `/projects/${tab.projectId}`;
      if (router.state.location.pathname !== path) return;
    }
    remove(tab.sessionId);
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
    <div className="flex min-w-0 shrink-0 items-center border-b border-border/50">
      <nav
        ref={show}
        aria-label={t('label')}
        aria-description={t('keys')}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain px-2 py-1 [scrollbar-width:none]"
      >
        {tabs.map((tab, index) => {
          const active = tab === selected;
          const label = t('tab', { title: tab.title, project: tab.project });
          const closeLabel = t('close', { title: tab.title, project: tab.project });
          const Icon = tab.meeting ? Users : MessageCircle;
          return (
            <div
              key={tab.sessionId}
              data-selected={active ? '' : undefined}
              className={cn(
                'group/tab flex min-w-0 shrink-0 items-center gap-0.5 rounded-lg pr-1',
                active ? 'bg-foreground/[0.08]' : 'hover:bg-hover',
              )}
            >
              <Tooltip content={label}>
                <Button
                  size="compact"
                  variant="ghost"
                  render={
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: tab.sessionId }}
                      activeOptions={{ exact: true, includeSearch: false }}
                    />
                  }
                  aria-label={label}
                  onKeyDown={(e) => move(e, tab, index)}
                  data-session-tab={tab.sessionId}
                  aria-current={active ? 'page' : undefined}
                  tabIndex={tab === target ? 0 : -1}
                  className={cn(
                    'min-w-0 max-w-52 gap-1.5 px-2 text-ui',
                    active ? 'text-foreground' : 'text-muted-foreground',
                  )}
                  style={{
                    fontVariationSettings: active ? fontWeights.semibold : fontWeights.normal,
                  }}
                >
                  {mixed ? (
                    <span
                      aria-hidden="true"
                      className="max-w-20 truncate rounded bg-foreground/[0.06] px-1 text-caption"
                    >
                      {tab.project}
                    </span>
                  ) : (
                    <Icon aria-hidden="true" />
                  )}
                  <span className="min-w-0 truncate">{tab.title}</span>
                </Button>
              </Tooltip>
              <Button
                size="icon-compact"
                variant="ghost"
                className={cn(
                  'size-6 shrink-0 text-muted-foreground',
                  !active &&
                    'pointer-fine:opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100',
                )}
                aria-label={closeLabel}
                onKeyDown={(e) => move(e, tab, index)}
                tabIndex={tab === target ? 0 : -1}
                onClick={() => void close(tab, index)}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </nav>
      {overflow ? (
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
              onValueChange={(id) =>
                void navigate({ to: '/sessions/$sessionId', params: { sessionId: String(id) } })
              }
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
