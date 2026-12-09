import type { RunEvent } from '@corral/contracts';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Bot, Cog, History, type LucideIcon, User } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { formatClock } from '../lib/agent-format.ts';
import { useAgentName } from '../run/advisor.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { RunSessionStore } from '../run/session.ts';
import { DefaultPathEvidence } from './DefaultPathLine.tsx';
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  formatJson,
  highlightJson,
  Select,
  useSize,
} from './index.ts';
import { EventText } from './RunText.tsx';

// Committed events of one run. Only the rows in view are in the DOM, so a run
// with 10,000 events costs the same as one with 50. New events are appended
// below: the selection and the scroll position stay where the reader left them.

type ActorFilter = 'all' | RunEvent['actor']['kind'];

/** Event families, by the part of the type before the dot. */
function kindOf(event: RunEvent): string {
  return event.type.slice(0, event.type.indexOf('.'));
}

export function Timeline({
  session,
  selectedSeq,
  onSelectSeq,
  cursorSeq,
  onViewAt,
  fill = false,
  headed = true,
  onOpenExecution,
  onOpenArtifact,
}: {
  session: RunSessionStore;
  selectedSeq?: number | undefined;
  onSelectSeq?: (seq: number) => void;
  cursorSeq?: number | undefined;
  onViewAt?: (seq: number) => void;
  /** Opens the execution an event belongs to. */
  onOpenExecution?: (executionId: string) => void;
  onOpenArtifact?: (artifactVersionId: string) => void;
  /** Fill the parent's height (the run workspace) instead of a fixed list height. */
  fill?: boolean;
  /**
   * Show the heading and the count. Inside a tab whose label already names the events and their
   * number, the count shows only while a filter hides some of them.
   */
  headed?: boolean;
}) {
  const t = useTranslations('Timeline');
  const format = useFormatter();
  const startedAt = useRunDisplay(session, (s) => s.projection?.startedAt ?? null);
  const events = useRunDisplay(session, (s) => s.events);
  const executionViews = useRunDisplay(session, (s) => s.projection?.executions);
  const iterations = useRunDisplay(session, (s) => s.projection?.iterations);
  const directives = useRunDisplay(session, (s) => s.projection?.directives);
  const shownProjection = useRunDisplay(session, (s) => s.projection);
  const currentProjection = useStore(session, (s) => s.projection);
  const context = {
    directiveOrigin: (directiveId: string) => directives?.[directiveId]?.origin,
    advisor: (executionId: string) => executionViews?.[executionId]?.advisor === true,
  };
  const definition = useStore(session, (s) => s.definition);
  // A conversation's advisor is called "advisor", in the reader's language.
  const nodeLabel = useAgentName(definition);
  const labelOf = (executionId: string | undefined) => {
    const nodeId = executionId ? executionViews?.[executionId]?.nodeId : undefined;
    return nodeId ? nodeLabel(nodeId) : (executionId ?? '');
  };
  const [actor, setActor] = useState<ActorFilter>('all');
  const [kind, setKind] = useState('all');
  const [execution, setExecution] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const kinds = useMemo(() => [...new Set(events.map(kindOf))].sort(), [events]);
  const executions = useMemo(
    () => [...new Set(events.flatMap((e) => (e.executionId ? [e.executionId] : [])))],
    [events],
  );
  // Executions are chosen by agent, round and attempt; identifiers stay out of the list.
  const executionOptions = useMemo(() => {
    const seen = new Map<string, number>();
    return executions.map((id): [string, string] => {
      const view = executionViews?.[id];
      const round = view?.iterationId ? iterations?.[view.iterationId]?.no : null;
      const nodeId = view?.nodeId;
      const base = [
        (nodeId && nodeLabel(nodeId)) || id,
        round ? t('round', { no: round }) : null,
        view && view.attemptNo > 1 ? t('attempt', { no: view.attemptNo }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return [id, count > 1 ? `${base} (${count})` : base];
    });
  }, [executions, executionViews, iterations, nodeLabel, t]);
  const origin = useMemo(() => {
    const first = startedAt ?? events[0]?.recordedAt;
    return first ? Date.parse(first) : null;
  }, [startedAt, events]);
  const elapsed = (event: RunEvent) =>
    origin === null ? '' : `+${formatClock(Date.parse(event.recordedAt) - origin)}`;
  const shown = useMemo(
    () =>
      events.filter(
        (e) =>
          (actor === 'all' || e.actor.kind === actor) &&
          (kind === 'all' || kindOf(e) === kind) &&
          (execution === 'all' || e.executionId === execution),
      ),
    [events, actor, kind, execution],
  );
  const selected = events.find((e) => e.eventId === selectedId) ?? null;

  // Choosing an event from elsewhere (a cause) clears filters that hide it and brings it into view.
  const [reveal, setReveal] = useState<string | null>(null);
  const [givenSeq, setGivenSeq] = useState<number | undefined>(undefined);
  const bring = (event: RunEvent) => {
    if (!shown.includes(event)) {
      setActor('all');
      setKind('all');
      setExecution('all');
    }
    setReveal(event.eventId);
  };
  const pick = (event: RunEvent) => {
    setSelectedId(event.eventId);
    onSelectSeq?.(event.runSeq);
  };
  const choose = (event: RunEvent) => {
    bring(event);
    pick(event);
  };
  const given =
    selectedSeq === undefined ? null : (events.find((e) => e.runSeq === selectedSeq) ?? null);
  if (selectedSeq !== givenSeq && (selectedSeq === undefined || given)) {
    setGivenSeq(selectedSeq);
    if (given && given.eventId !== selectedId) {
      setSelectedId(given.eventId);
      bring(given);
    }
  }
  const causes = selected
    ? selected.causedByEventIds.flatMap((id) => {
        const cause = events.find((e) => e.eventId === id);
        return cause ? [cause] : [];
      })
    : [];

  // One event per control-high row of the interface density.
  const rowHeight = useSize().controlHeight;
  const rows = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    getItemKey: (index) => shown[index]?.eventId ?? index,
  });
  // A density change moves every row; sizes already placed are dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row height is the trigger.
  useEffect(() => rows.measure(), [rowHeight]);

  useEffect(() => {
    if (!reveal) return;
    const index = shown.findIndex((e) => e.eventId === reveal);
    if (index < 0) return;
    rows.scrollToIndex(index, { align: 'center' });
    setReveal(null);
  }, [reveal, shown, rows]);

  const filter = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground">{label}</span>
      <Select
        label={label}
        value={value}
        onValueChange={onChange}
        options={[
          { value: 'all', label: t('all') },
          ...options.map(([value, label]) => ({ value, label })),
        ]}
      />
    </div>
  );

  const filtered = actor !== 'all' || kind !== 'all' || execution !== 'all';
  const count = (
    <span className="text-muted-foreground" data-testid="timeline-count">
      {t('count', { shown: shown.length, total: events.length })}
    </span>
  );
  return (
    <section
      {...(headed ? { 'aria-labelledby': 'timeline-heading' } : { 'aria-label': t('heading') })}
      className={
        fill
          ? // The detail column exists only once an event is chosen; until then the list is full width.
            `@container flex h-full flex-col gap-4 p-4${selected ? ' @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_18rem] @3xl:items-start' : ''}`
          : '@container flex flex-col gap-4'
      }
    >
      <Card
        className={cn(
          '@container/events',
          fill && 'flex min-h-96 flex-1 flex-col @3xl:h-full @3xl:min-h-0',
        )}
      >
        {headed ? (
          <CardHeader>
            <h3 id="timeline-heading">
              <CardTitle>{t('heading')}</CardTitle>
            </h3>
            <CardAction>{count}</CardAction>
          </CardHeader>
        ) : null}
        <CardContent
          className={fill ? 'flex min-h-0 flex-1 flex-col gap-3' : 'flex flex-col gap-3'}
        >
          <div className="flex flex-wrap items-end gap-2">
            {filter(t('actor'), actor, (v) => setActor(v as ActorFilter), [
              ['user', t('actors.user')],
              ['runtime', t('actors.runtime')],
              ['agent', t('actors.agent')],
            ])}
            {filter(
              t('kind'),
              kind,
              setKind,
              kinds.map((k) => [k, k]),
            )}
            {filter(t('execution'), execution, setExecution, executionOptions)}
            {!headed && filtered ? <p className="ml-auto self-center">{count}</p> : null}
          </div>
          <div
            data-testid="timeline-columns"
            aria-hidden
            className="flex gap-1.5 border-b border-border px-4 pb-1.5 text-caption text-muted-foreground"
          >
            <span className="w-12 shrink-0">#</span>
            <span className="w-14 shrink-0">{t('elapsed')}</span>
            <span className="w-3.5 shrink-0 @sm/events:w-20">
              <span className="hidden @sm/events:inline">{t('actor')}</span>
            </span>
            <span className="min-w-0 flex-1">{t('event')}</span>
            <span className="hidden shrink-0 @xl/events:inline">{t('kind')}</span>
          </div>
          <div
            ref={scrollRef}
            data-testid="timeline-scroll"
            className={fill ? 'min-h-48 flex-1 overflow-auto' : 'h-80 overflow-auto'}
          >
            {shown.length === 0 ? (
              <p className="text-muted-foreground">{t('empty')}</p>
            ) : (
              <ul
                aria-label={t('heading')}
                className="relative"
                style={{ height: rows.getTotalSize() }}
              >
                {rows.getVirtualItems().map((item) => {
                  const event = shown[item.index];
                  if (!event) return null;
                  const isSelected = event.eventId === selected?.eventId;
                  return (
                    <li
                      key={item.key}
                      data-testid="timeline-row"
                      data-seq={event.runSeq}
                      {...(cursorSeq !== undefined && event.runSeq > cursorSeq
                        ? { 'data-after-cursor': '' }
                        : {})}
                      {...(event.runSeq === cursorSeq ? { 'aria-current': 'step' as const } : {})}
                      className="absolute left-0 w-full data-after-cursor:opacity-50"
                      style={{ height: rowHeight, transform: `translateY(${item.start}px)` }}
                    >
                      <Button
                        type="button"
                        variant={isSelected ? 'secondary' : 'ghost'}
                        aria-pressed={isSelected}
                        onClick={() => pick(event)}
                        className="w-full justify-start text-left [&>span:last-child]:contents [&>span:last-child>span]:contents"
                      >
                        <span className="w-12 shrink-0 font-mono text-muted-foreground">
                          #{event.runSeq}
                        </span>
                        <span className="w-14 shrink-0 text-muted-foreground tabular-nums">
                          {elapsed(event)}
                        </span>
                        <span className="flex w-3.5 shrink-0 items-center gap-1.5 @sm/events:w-20">
                          <ActorIcon kind={event.actor.kind} />
                          <span className="sr-only @sm/events:not-sr-only">
                            {t(`actors.${event.actor.kind}`)}
                          </span>
                        </span>
                        <span className="min-w-0 truncate">
                          <EventText
                            event={event}
                            labelOf={labelOf}
                            nodeLabel={nodeLabel}
                            context={context}
                          />
                        </span>
                        <span className="ml-auto hidden shrink-0 font-mono text-muted-foreground @xl/events:inline">
                          {event.type}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>
      {selected ? (
        <Card data-testid="timeline-selected">
          <CardHeader>
            <h4>
              <CardTitle>{t('selected')}</CardTitle>
            </h4>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-1">
              <p className="text-foreground">
                <EventText
                  event={selected}
                  labelOf={labelOf}
                  nodeLabel={nodeLabel}
                  context={context}
                />
              </p>
              <p className="text-caption text-muted-foreground tabular-nums">
                {format.dateTime(new Date(selected.recordedAt), {
                  dateStyle: 'medium',
                  timeStyle: 'medium',
                })}{' '}
                · {elapsed(selected)}
              </p>
              {onViewAt && selected.runSeq !== cursorSeq ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-1 justify-self-start"
                  onClick={() => onViewAt(selected.runSeq)}
                >
                  <History aria-hidden="true" />
                  {t('viewAt')}
                </Button>
              ) : null}
            </div>
            {causes.length ? (
              <section aria-label={t('causes')} className="grid gap-1">
                <h5 className="text-caption text-muted-foreground">{t('causes')}</h5>
                <ul className="grid gap-0.5">
                  {causes.map((cause) => (
                    <li key={cause.eventId}>
                      <Button
                        type="button"
                        variant="ghost"
                        className="w-full justify-start text-left"
                        onClick={() => choose(cause)}
                      >
                        <span className="shrink-0 font-mono text-muted-foreground">
                          #{cause.runSeq}
                        </span>
                        <span className="min-w-0 truncate">
                          <EventText
                            event={cause}
                            labelOf={labelOf}
                            nodeLabel={nodeLabel}
                            context={context}
                          />
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {selected.type === 'workflow.default_selected' &&
            selected.payload.evidenceRefs.length ? (
              <DefaultPathEvidence
                refs={selected.payload.evidenceRefs}
                projection={shownProjection}
                current={currentProjection}
                onOpenArtifact={onOpenArtifact}
              />
            ) : null}
            {selected.executionId ? (
              <section aria-label={t('execution')} className="grid gap-1">
                <h5 className="text-caption text-muted-foreground">{t('execution')}</h5>
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    {executionOptions.find(([id]) => id === selected.executionId)?.[1] ??
                      labelOf(selected.executionId)}
                  </span>
                  {onOpenExecution ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => selected.executionId && onOpenExecution(selected.executionId)}
                    >
                      {t('openExecution')}
                    </Button>
                  ) : null}
                </div>
              </section>
            ) : null}
            <section aria-label={t('payload')} className="grid gap-1">
              <h5 className="text-caption text-muted-foreground">{t('payload')}</h5>
              <pre className="m-0 max-h-[50vh] overflow-auto rounded-lg border border-border bg-muted px-3 py-2.5 font-mono text-caption whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] [tab-size:2]">
                <code>{highlightJson(formatJson(selected.payload))}</code>
              </pre>
            </section>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}

/** Who recorded an event, recognisable at a glance; runtime records, the most common, stay quiet. */
const ACTOR_ICONS: Record<RunEvent['actor']['kind'], { Icon: LucideIcon; color: string }> = {
  user: { Icon: User, color: 'var(--emphasis)' },
  agent: { Icon: Bot, color: 'var(--foreground)' },
  runtime: { Icon: Cog, color: 'var(--muted-foreground)' },
};

function ActorIcon({ kind }: { kind: RunEvent['actor']['kind'] }) {
  const { Icon, color } = ACTOR_ICONS[kind];
  return (
    <Icon size={14} aria-hidden data-actor-icon={kind} className="shrink-0" style={{ color }} />
  );
}
