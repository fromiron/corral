import { ASSISTANT_PROJECT_ID } from '@corral/contracts';
import type { ProjectSummary } from '@corral/core';
import {
  AgentStatusIcon,
  Button,
  cn,
  EmptyView,
  focusRingOutside,
  Page,
} from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { useAssistant } from '../../workbench/assistant.ts';
import {
  type InboxPlace,
  inboxEntries,
  OPEN_AT_ONCE,
  openPlaces,
  settlePlaces,
} from '../../workbench/inbox.ts';
import { workHref } from '../../workbench/navigation.ts';
import { useNeedsYou } from '../../workbench/needsYouData.ts';
import { SETTLE_MS } from '../../workbench/session/settle.ts';
import { useSessionAge } from '../../workbench/useSessionAge.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { type Outcome, WaitingItem, WaitingRow } from './WaitingItem.tsx';

// Needs you: everything that waits for the person, answered in place (docs/specs/features/inbox.md).

export interface InboxSearch {
  returnTo?: string;
  /** The item last worked on (InboxEntry.key), so Back from its conversation finds it again. */
  item?: string;
}

const itemKey = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 2048 ? value : undefined;

export function validateInboxSearch(search: Record<string, unknown>): InboxSearch {
  const returnTo = workHref(search.returnTo);
  const item = itemKey(search.item);
  return { ...(returnTo ? { returnTo } : {}), ...(item ? { item } : {}) };
}

const HEADING = 'heading';

const rowsOf = (list: HTMLElement | null) => [...(list?.children ?? [])] as HTMLElement[];

function slideFrom(tops: ReadonlyMap<Element, number>, list: HTMLElement | null) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  for (const row of rowsOf(list)) {
    const from = (tops.get(row) ?? row.offsetTop) - row.offsetTop;
    if (from)
      row.animate?.([{ transform: `translateY(${from}px)` }, { transform: 'none' }], {
        duration: 240,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      });
  }
}

export function InboxPage() {
  const t = useTranslations('Inbox');
  const tp = useTranslations('Projects');
  const ts = useTranslations('Sessions');
  const tpr = useTranslations('Presence');
  const { repository, workspaces } = useServices();
  const assistant = useAssistant();
  const navigate = useNavigate();
  const returnTo = workHref(
    useRouterState({
      select: (state) => (state.location.search as Record<string, unknown>).returnTo,
    }),
  );
  const addressed = itemKey(
    useRouterState({
      select: (state) => (state.location.search as Record<string, unknown>).item,
    }),
  );
  const ago = useSessionAge();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const needs = useNeedsYou();
  const [answered, setAnswered] = useState(() => ({
    seen: undefined as unknown,
    reads: new Map<string, number>(),
  }));
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(() => new Map());
  const [unfolded, setUnfolded] = useState<string | null>(addressed ?? null);
  const [focusTarget, setFocusTarget] = useState<string | null>(addressed ?? null);
  // What this page wrote to the address and the router has not shown yet.
  const written = useRef<(string | undefined)[]>([]);
  const heldUntil = useRef(0);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    let generation = 0;
    const load = () => {
      const mine = ++generation;
      repository.listProjects().then(
        (list) => {
          if (!live || mine !== generation) return;
          setProjects(list.filter((project) => !project.archivedAt));
          setProjectsFailed(false);
        },
        () => {
          if (live && mine === generation) setProjectsFailed(true);
        },
      );
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [repository]);

  const listed = useMemo(() => inboxEntries(needs.value ?? []), [needs.value]);
  // An answered item stays folded through the read that may have left before the answer.
  if (answered.reads.size && answered.seen !== needs.value) {
    const reads = new Map<string, number>();
    for (const [key, count] of answered.reads)
      if (count < 1 && listed.some((entry) => entry.key === key)) reads.set(key, count + 1);
    setAnswered({ seen: needs.value, reads });
  }
  const entries = useMemo(
    () => listed.filter((entry) => !answered.reads.has(entry.key)),
    [listed, answered.reads],
  );
  const [column, setColumn] = useState(() => ({ entries, places: settlePlaces([], entries) }));
  if (column.entries !== entries)
    setColumn({ entries, places: settlePlaces(column.places, entries) });
  const { places } = column;
  const open = openPlaces(places, unfolded);
  const failed = needs.state === 'failed' || projectsFailed;
  const settled =
    (projects !== null || projectsFailed) &&
    (!workspaces || needs.state !== 'loading' || needs.value !== undefined);
  const missing =
    settled && !failed && addressed && !entries.some((entry) => entry.key === addressed);

  const writeAddress = useCallback(
    (item: string | undefined) => {
      const last = written.current.length ? written.current.at(-1) : addressed;
      if (item === last) return;
      written.current.push(item);
      void navigate({
        to: '/inbox',
        search: { ...(returnTo ? { returnTo } : {}), ...(item ? { item } : {}) },
        replace: true,
      });
    },
    [navigate, returnTo, addressed],
  );
  // Back, forward or a link to another item moves the person there; the page's own writes do not.
  useEffect(() => {
    const own = written.current.indexOf(addressed);
    if (own >= 0) {
      written.current = written.current.slice(own + 1);
      return;
    }
    written.current = [];
    if (!addressed) return;
    setUnfolded(addressed);
    setFocusTarget(addressed);
  }, [addressed]);
  useEffect(() => {
    if (missing) writeAddress(undefined);
  }, [missing, writeAddress]);

  const itemElement = (key: string) =>
    [...(main.current?.querySelectorAll<HTMLElement>('[data-inbox-item]') ?? [])].find(
      (element) => element.dataset.inboxItem === key,
    );
  useLayoutEffect(() => {
    if (!focusTarget) return;
    const target =
      focusTarget === HEADING
        ? main.current?.querySelector<HTMLElement>('h1')
        : itemElement(focusTarget);
    if (!target) return;
    setFocusTarget(null);
    target.tabIndex = -1;
    target.focus();
  });
  const list = useRef<HTMLUListElement>(null);
  const tops = useRef(new Map<Element, number>());
  // A press aimed at what stood here before the column moved is not an answer to what came.
  const moved = JSON.stringify([
    places.filter((place) => place.gone).map((place) => place.key),
    [...open].slice(OPEN_AT_ONCE),
  ]);
  const before = useRef(moved);
  useLayoutEffect(() => {
    if (before.current === moved) return;
    before.current = moved;
    heldUntil.current = performance.now() + SETTLE_MS;
    slideFrom(tops.current, list.current);
    tops.current = new Map();
  }, [moved]);

  const projectLabel = ({ item }: InboxPlace) => {
    if (item.projectId === ASSISTANT_PROJECT_ID) return assistant.name;
    const project = projects?.find(({ projectId }) => projectId === item.projectId);
    return project ? projectName(project, tp('defaultName')) : null;
  };
  const kindLine = ({ item }: InboxPlace) => {
    if (item.detail === 'paused') return tpr('state.paused');
    if (item.kind === 'decision')
      return (item.waits ?? []).map((wait) => t(`wait.${wait}`)).join(', ') || null;
    const count = item.detail && /^\d+$/.test(item.detail) ? Number(item.detail) : Number.NaN;
    return item.kind === 'uncertain_write' && Number.isSafeInteger(count) && count > 0
      ? t('summary.uncertain_write', { count })
      : t(`kind.${item.kind}`);
  };

  const unfold = (key: string) => {
    setUnfolded(key);
    setFocusTarget(key);
    writeAddress(key);
  };
  const handled = (key: string, outcome: Outcome) => {
    const at = places.findIndex((place) => place.key === key);
    const waiting = (place: InboxPlace) => !place.gone && place.key !== key;
    const next = places.slice(at + 1).find(waiting) ?? places.find(waiting);
    const focused = document.activeElement;
    tops.current = new Map(rowsOf(list.current).map((row) => [row, row.offsetTop]));
    setOutcomes((previous) => new Map(previous).set(key, outcome));
    setAnswered((previous) => ({
      seen: needs.value,
      reads: new Map(previous.reads).set(key, 0),
    }));
    readWorkspaceAgain();
    if (!focused || focused === document.body || itemElement(key)?.contains(focused))
      setFocusTarget(next?.key ?? HEADING);
  };

  const formOf = (place: InboxPlace) => {
    if (place.gone) return 'done';
    return place.item.kind === 'decision' && !open.has(place.key) ? 'row' : 'open';
  };

  return (
    <main ref={main} className="flex h-full min-h-0 flex-col">
      <Page
        title={t('title')}
        width="narrow"
        {...(returnTo
          ? {
              toolbar: (
                <Button
                  variant="ghost"
                  size="compact"
                  className="justify-self-start"
                  onClick={() => void navigate({ href: returnTo })}
                >
                  <ArrowLeft aria-hidden />
                  {t('back')}
                </Button>
              ),
            }
          : {})}
      >
        {failed ? (
          <p role="alert" className="m-0 text-body text-destructive">
            {ts('reviewLoadFailed')}
          </p>
        ) : null}
        {settled && entries.length === 0 && !failed ? <EmptyView title={t('empty')} /> : null}
        {!settled && !failed && entries.length === 0 ? (
          <p role="status" className="m-0 text-body text-muted-foreground">
            {t('loading')}
          </p>
        ) : null}
        {places.length ? (
          <ul
            ref={list}
            aria-label={t('title')}
            className="m-0 flex min-w-0 list-none flex-col p-0"
            onClickCapture={(event) => {
              if (event.detail === 0 || performance.now() >= heldUntil.current) return;
              event.preventDefault();
              event.stopPropagation();
            }}
            onKeyDownCapture={(event) => {
              if (
                event.repeat &&
                (event.key === 'Enter' || event.key === ' ') &&
                event.target instanceof HTMLButtonElement
              )
                event.preventDefault();
            }}
          >
            {places.map((place, index) => {
              const form = formOf(place);
              const previous = places[index - 1];
              const { key, item } = place;
              const shown = {
                line: kindLine(place),
                project: projectLabel(place),
                waited: item.since ? ago(item.since) : null,
              };
              return (
                <li
                  key={key}
                  className={cn(
                    'min-w-0',
                    previous &&
                      (form === 'done' && formOf(previous) === 'done' ? 'mt-2' : 'mt-3.5'),
                  )}
                >
                  {form === 'open' ? (
                    <WaitingItem
                      place={place}
                      {...shown}
                      onFocus={() => writeAddress(key)}
                      onHandled={(outcome) => handled(key, outcome)}
                    />
                  ) : form === 'row' ? (
                    <WaitingRow place={place} {...shown} onOpen={() => unfold(key)} />
                  ) : (
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: item.sessionId }}
                      search={item.runId ? { panel: 'run', view: 'run', run: item.runId } : {}}
                      data-inbox-done={key}
                      className={cn(
                        'flex w-fit max-w-full min-w-0 items-center gap-2 rounded-lg text-caption text-muted-foreground hover:text-foreground',
                        focusRingOutside,
                      )}
                    >
                      <AgentStatusIcon status="done" size={14} />
                      <span className="truncate">
                        {[shown.project, item.sessionTitle].filter(Boolean).join(' / ')}
                      </span>
                      <span className="shrink-0">
                        {t(`outcome.${outcomes.get(key) ?? 'gone'}`)}
                      </span>
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </Page>
    </main>
  );
}
