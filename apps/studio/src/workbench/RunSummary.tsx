import { type CorralDefinition, type RunEvent, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { type RunProjection, usageTotals } from '@corral/core';
import {
  type AgentContext,
  contextByAgent,
  executionViewPresence,
  type ModelPrices,
  type RunTrace,
  reportedInput,
  runTrace,
  type TraceCall,
  type TraceSpan,
  type TraceStep,
  type TraceTiming,
  traceTiming,
  usageByAgent,
  useAgentName,
  useRunCostText,
} from '@corral/react';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  EmptyView,
  focusRing,
  fontWeights,
  Meter,
  PresenceLabel,
  toneColor,
  useNow,
  useSize,
} from '@corral/react/components';
import { ChevronRight, Pause, Play } from '@corral/react/icons';
import { type CSSProperties, type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { TraceFlow, useTraceReducedMotion } from './TraceFlow.tsx';
import { TraceProviderUsage } from './TraceProviderUsage.tsx';

const mix = (color: string, share: number) =>
  `color-mix(in srgb, var(--${color}) ${share}%, var(--background))`;
const FILL = {
  span: mix('foreground', 12),
  live: mix('emphasis', 28),
  failed: mix('destructive', 24),
  model: mix('foreground', 42),
  tool: mix('foreground', 82),
  failedCall: 'var(--destructive)',
} as const;

const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400].map(
  (seconds) => seconds * 1000,
);
const WAITS = {
  waiting_children: 'waitChildren',
  waiting_message: 'waitMessage',
  waiting_approval: 'waitApproval',
  paused: 'waitPaused',
} as const;
const tickOf = (total: number) =>
  TICKS.find((tick) => total / tick <= 6) ?? (TICKS.at(-1) as number);

export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}

function useSpanText(): (ms: number) => string {
  const t = useTranslations('RunSummary');
  const format = useFormatter();
  return (ms) => {
    if (ms < 1000) return t('milliseconds', { value: format.number(Math.round(ms)) });
    if (ms < 60_000)
      return t('seconds', {
        value: format.number(ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      });
    return clockText(ms);
  };
}

export interface RunSummaryProps {
  projection: RunProjection | null;
  events: readonly RunEvent[];
  definition: CorralDefinition;
  prices?: ModelPrices | undefined;
  compact?: boolean;
  replayAt?: number | undefined;
  selectedExecution?: string | undefined;
  selectedCall?: string | null;
  onSelectExecution: (executionId: string) => void;
  onSelectCall?: (call: TraceCall) => void;
  onOpenUsage: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}

export function RunSummary({
  projection,
  events,
  definition,
  prices,
  compact = false,
  replayAt,
  selectedExecution,
  selectedCall = null,
  onSelectExecution,
  onSelectCall,
  onOpenUsage,
  actions,
  children,
}: RunSummaryProps) {
  const t = useTranslations('RunSummary');
  const presence = useTranslations('Presence.state');
  const trace = useMemo(
    () => (projection ? runTrace(projection, events) : null),
    [projection, events],
  );
  const context = useMemo(
    () => (!compact && projection ? contextByAgent(projection, events) : []),
    [compact, projection, events],
  );
  const timing = useMemo(() => (compact ? null : traceTiming(events)), [compact, events]);
  if (!projection) return null;
  const failures = trace?.failures;
  return (
    <div
      data-testid="run-summary"
      className={cn(
        '@container/summary mx-auto grid w-full gap-4',
        compact ? 'px-1 py-2' : 'max-w-[1200px] px-2 py-3 @min-[40rem]:px-6 @min-[40rem]:py-5',
      )}
    >
      {failures ? (
        <div
          data-trace-failures=""
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3"
        >
          <p className="text-body">
            {projection.status === 'succeeded' ? `${presence('succeeded')} · ` : null}
            <span className="text-danger">{t('failedCalls', { count: failures.count })}</span>
          </p>
          {onSelectCall ? (
            <Button
              variant="tertiary"
              trailingIcon={ChevronRight}
              onClick={() => onSelectCall(failures.first)}
            >
              {t('openFirstFailure')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <TraceSteps
        trace={trace}
        timing={timing}
        replayAt={replayAt}
        projection={projection}
        definition={definition}
        compact={compact}
        selectedExecution={selectedExecution}
        selectedCall={selectedCall}
        onSelectExecution={onSelectExecution}
        onSelectCall={onSelectCall}
        actions={actions}
      />
      {!compact ? (
        <>
          <div className="grid items-start gap-4 @min-[52rem]/summary:grid-cols-2">
            <TraceContext rows={context} definition={definition} />
            <TraceUsage
              projection={projection}
              definition={definition}
              prices={prices}
              onOpenUsage={onOpenUsage}
            />
          </div>
          <TraceProviderUsage projection={projection} definition={definition} trace={trace} />
        </>
      ) : null}
      {children ? <div className={compact ? 'px-3' : undefined}>{children}</div> : null}
    </div>
  );
}

const ROW =
  'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-2 @min-[32rem]/summary:grid-cols-[var(--trace-name)_minmax(0,1fr)_4.5rem]';
const TRACK =
  'col-span-2 row-start-2 @min-[32rem]/summary:col-span-1 @min-[32rem]/summary:col-start-2 @min-[32rem]/summary:row-start-1';
const DURATION =
  'col-start-2 row-start-1 text-right text-caption leading-5 text-muted-foreground tabular-nums @min-[32rem]/summary:col-start-3';
const CHOSEN: CSSProperties = { boxShadow: 'inset 2px 0 0 var(--emphasis)' };

function TraceSteps({
  trace,
  timing,
  replayAt,
  projection,
  definition,
  compact,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
  actions,
}: {
  trace: RunTrace | null;
  timing: TraceTiming | null;
  replayAt: number | undefined;
  projection: RunProjection;
  definition: CorralDefinition;
  compact: boolean;
  selectedExecution: string | undefined;
  selectedCall: string | null;
  onSelectExecution: (executionId: string) => void;
  onSelectCall: ((call: TraceCall) => void) | undefined;
  actions: ReactNode;
}) {
  const t = useTranslations('RunSummary');
  const run = useTranslations('Run');
  const nameOf = useAgentName(definition);
  const spanText = useSpanText();
  const { control, controlHeight } = useSize();
  const headingId = useId();
  const transferMotionFocus = useCallback(
    (control: HTMLButtonElement | null) => {
      if (!control) return;
      return () => {
        const doc = control.ownerDocument;
        if (doc.activeElement !== control) return;
        const heading = doc.getElementById(headingId);
        queueMicrotask(() => {
          if (!control.isConnected && heading?.isConnected && doc.activeElement === doc.body)
            heading.focus({ preventScroll: true });
        });
      };
    },
    [headingId],
  );
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const reduced = useTraceReducedMotion();
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const following =
    replayAt === undefined &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused' &&
    projection.status !== 'awaiting_user';
  const moving = following && !reduced && pausedAt === null;
  const now = useNow(compact ? 1000 : 240, moving && !!trace?.steps.length);
  const [openedAt] = useState(() => trace?.endMs ?? -1);
  const critical = timing?.critical;
  const colors = useMemo(() => {
    const tones = ['blue', 'purple', 'green', 'amber', 'gray'] as const;
    const ids = [
      ...new Set([
        ...definition.nodes.filter((node) => node.type === 'agent').map((node) => node.id),
        ...(trace?.steps.map((step) => step.nodeId) ?? []),
      ]),
    ];
    const roles = new Map(
      ids.map((id, index) => [id, toneColor(tones[index % tones.length] ?? 'blue')]),
    );
    return new Map(
      trace?.steps.map((step) => [step.executionId, roles.get(step.nodeId) ?? 'var(--emphasis)']),
    );
  }, [definition.nodes, trace]);
  const relations = useMemo(() => {
    const perRow = new Map<string, { parent?: string; joined: Set<string> }>();
    const names = new Map(
      trace?.steps.map((step) => [step.executionId, step.label || nameOf(step.nodeId)]),
    );
    for (const edge of timing?.edges ?? []) {
      const source = names.get(edge.from);
      if (!source) continue;
      const row = perRow.get(edge.to) ?? { joined: new Set<string>() };
      if (edge.kind === 'fork') row.parent = source;
      else row.joined.add(source);
      perRow.set(edge.to, row);
    }
    return perRow;
  }, [timing, trace, nameOf]);
  if (!trace || trace.steps.length === 0)
    return (
      <div className="grid gap-2">
        {actions ? <div className="flex justify-end">{actions}</div> : null}
        <EmptyView title={t('noSteps')} />
      </div>
    );
  const horizon = Math.max(
    trace.endMs,
    (replayAt ?? (moving ? now : following && !reduced ? pausedAt : null) ?? trace.originMs) -
      trace.originMs,
  );
  const total = !compact && following ? Math.max(6000, horizon + 2000) : Math.max(horizon, 1);
  const percentNow = `${(horizon / total) * 100}%`;
  const activeCount = new Set(
    trace.steps
      .filter((step) => step.status === 'active' && !step.finished)
      .map((step) => step.nodeId),
  ).size;
  const tick = tickOf(total);
  const ticks = Array.from(
    { length: Math.max(1, Math.ceil(total / tick)) },
    (_, index) => index * tick,
  );
  const grid: CSSProperties = {
    backgroundImage: 'linear-gradient(to right, var(--border) 1px, transparent 1px)',
    backgroundSize: `${(tick / total) * 100}% 100%`,
  };
  const expandable = !compact && onSelectCall !== undefined;
  const criticalIds = new Set(critical?.executionIds);
  return (
    <Card
      role="region"
      aria-labelledby={headingId}
      data-testid="trace-steps"
      data-trace-motion={moving && !compact}
    >
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 id={headingId} tabIndex={-1} className={cn('w-fit rounded-sm', focusRing)}>
            <CardTitle>{t('steps')}</CardTitle>
          </h3>
          {critical ? (
            <p data-trace-critical-path className="text-caption text-emphasis">
              {t('criticalPath', { duration: spanText(critical.durationMs) })}
            </p>
          ) : null}
        </div>
        {!compact && following ? (
          <div className="flex items-center gap-2 text-caption text-muted-foreground">
            {activeCount > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-emphasis" />
                {t('liveCount', { count: activeCount })}
              </span>
            ) : null}
            {!reduced ? (
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={t(pausedAt === null ? 'motionPause' : 'motionResume')}
                title={t(pausedAt === null ? 'motionPause' : 'motionResume')}
                ref={transferMotionFocus}
                data-trace-motion-control=""
                onClick={() => setPausedAt(pausedAt === null ? now : null)}
              >
                {pausedAt === null ? <Pause /> : <Play />}
              </Button>
            ) : null}
          </div>
        ) : null}
        {expandable ? (
          <ul className="flex items-center gap-3 text-caption text-muted-foreground">
            {(['model', 'tool'] as const).map((kind) => (
              <li key={kind} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-sm"
                  style={{ background: FILL[kind] }}
                />
                {t(kind === 'model' ? 'modelRequest' : 'toolCall')}
              </li>
            ))}
          </ul>
        ) : null}
        {actions}
      </CardHeader>
      <CardContent
        className="grid gap-0.5"
        style={{ '--trace-name': 'clamp(11rem, 30%, 20rem)' } as CSSProperties}
      >
        <div className={cn(ROW, 'hidden @min-[32rem]/summary:grid')} aria-hidden="true">
          <span />
          <div
            className={cn(
              'relative text-caption text-muted-foreground tabular-nums',
              following && !compact ? 'h-9' : 'h-5',
            )}
          >
            {ticks
              .filter((at) => at <= horizon)
              .map((at) => (
                <span
                  key={at}
                  className="absolute top-0 pl-1"
                  style={{ left: `${(at / total) * 100}%` }}
                >
                  {clockText(at)}
                </span>
              ))}
            {following && !compact ? (
              <span
                data-trace-now={moving ? '' : undefined}
                data-trace-cursor={moving ? 'now' : pausedAt !== null ? 'paused' : 'record'}
                className="trace-now-label absolute bottom-0 -translate-x-1/2 whitespace-nowrap rounded-sm bg-muted px-1.5 text-emphasis"
                style={{ left: percentNow }}
              >
                {t(moving ? 'now' : pausedAt !== null ? 'motionPaused' : 'latestEvent')}
              </span>
            ) : null}
          </div>
          <span />
        </div>
        <div data-trace-board="" className="relative">
          <ul aria-label={t('steps')} className="grid gap-0.5">
            {trace.steps.map((step) => {
              const execution = projection.executions[step.executionId];
              const name = nameOf(step.nodeId);
              const open = expandable && (toggled[step.executionId] ?? step.failedCalls > 0);
              const end = step.finished ? step.endMs : horizon;
              const active = moving && !step.finished && step.status === 'active';
              const relation = relations.get(step.executionId);
              const selected = selectedExecution === step.executionId;
              const failed = step.status === 'failed';
              const round = step.iterationId
                ? projection.iterations[step.iterationId]?.no
                : undefined;
              return (
                <li
                  key={step.executionId}
                  data-trace-step={step.executionId}
                  data-trace-arrival={
                    step.startMs > openedAt && !step.finished && step.status !== 'waiting_approval'
                      ? ''
                      : undefined
                  }
                  style={{ '--trace-ink': colors.get(step.executionId) } as CSSProperties}
                >
                  <div
                    className={cn(
                      ROW,
                      'relative rounded-lg py-1.5 transition-colors duration-(--duration-moderate) ease-(--ease-out-soft) hover:bg-muted/60 motion-reduce:transition-none',
                      selected && 'bg-muted',
                    )}
                    style={selected ? CHOSEN : undefined}
                  >
                    <div
                      className="flex min-w-0 items-start gap-1"
                      style={{ paddingLeft: `min(${step.depth * 0.75}rem, 18%)` }}
                    >
                      {expandable ? (
                        step.calls.length > 0 ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="relative z-10 shrink-0"
                            aria-expanded={open}
                            aria-label={t('expandCalls', { count: step.calls.length, name })}
                            onClick={() =>
                              setToggled((current) => ({ ...current, [step.executionId]: !open }))
                            }
                          >
                            <ChevronRight
                              aria-hidden="true"
                              className={cn(
                                'transition-transform duration-(--duration-moderate) ease-(--ease-out-soft) motion-reduce:transition-none',
                                open && 'rotate-90',
                              )}
                            />
                          </Button>
                        ) : (
                          <span
                            aria-hidden="true"
                            className={cn(control, 'shrink-0')}
                            style={{ width: controlHeight }}
                          />
                        )
                      ) : null}
                      <div className="grid min-w-0 gap-0.5">
                        <button
                          type="button"
                          aria-pressed={selected}
                          className="flex min-w-0 items-baseline gap-1.5 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus-ring"
                          onClick={() => onSelectExecution(step.executionId)}
                        >
                          {!compact ? (
                            <span
                              aria-hidden="true"
                              className="size-2 shrink-0 self-center rounded-sm"
                              style={{ background: 'var(--trace-ink)' }}
                            />
                          ) : null}
                          <span
                            title={name}
                            className="min-w-0 truncate text-body leading-5"
                            style={{ fontVariationSettings: fontWeights.semibold }}
                          >
                            {name}
                          </span>
                          {step.label ? (
                            <span
                              title={step.label}
                              className="min-w-0 shrink-[99] truncate text-caption text-muted-foreground"
                            >
                              {step.label}
                            </span>
                          ) : null}
                        </button>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-muted-foreground">
                          {execution ? (
                            <PresenceLabel
                              presence={executionViewPresence(execution, projection)}
                            />
                          ) : null}
                          {round ? <span>· {run('round', { no: round })}</span> : null}
                          {step.attemptNo > 1 ? (
                            <span>· {run('attempt', { no: step.attemptNo })}</span>
                          ) : null}
                          {step.failedCalls > 0 ? (
                            <span className="text-danger">
                              · {t('failedCalls', { count: step.failedCalls })}
                            </span>
                          ) : null}
                          {criticalIds.has(step.executionId) ? (
                            <span className="text-emphasis">{t('onCriticalPath')}</span>
                          ) : null}
                        </div>
                        {relation ? (
                          <span className="text-caption text-muted-foreground @min-[32rem]/summary:sr-only">
                            {[
                              relation.parent ? t('delegatedBy', { name: relation.parent }) : null,
                              relation.joined.size
                                ? t('joinedFrom', { names: [...relation.joined].join(', ') })
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        ) : null}
                        {!compact && (step.waits.length > 0 || step.repeatedWaitRequests > 0) ? (
                          <ul
                            data-trace-waits
                            className="flex flex-wrap gap-x-2 text-caption text-muted-foreground"
                          >
                            {step.waits.map(({ status, durationMs }) => (
                              <li key={status}>
                                {t('waitDuration', {
                                  reason: t(WAITS[status]),
                                  duration: spanText(durationMs),
                                })}
                              </li>
                            ))}
                            {step.repeatedWaitRequests > 0 ? (
                              <li>{t('repeatedWaits', { count: step.repeatedWaitRequests })}</li>
                            ) : null}
                          </ul>
                        ) : null}
                        {failed && step.error ? (
                          <p className="truncate text-caption text-danger" title={step.error}>
                            {step.error}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div
                      data-trace-anchor={step.executionId}
                      className={cn(TRACK, 'relative h-6')}
                      style={grid}
                      aria-hidden="true"
                    >
                      <Bars
                        total={total}
                        spans={openSpans(step, horizon)}
                        fill={failed ? FILL.failed : step.finished ? FILL.span : FILL.live}
                        lifeline={{ startMs: step.startMs, endMs: end }}
                        live={active}
                        lane={!compact}
                        label={step.label || name}
                        failed={failed}
                      />
                      <Bars
                        total={total}
                        inner
                        spans={step.calls.filter((call) => call.kind === 'model')}
                        fill={FILL.model}
                      />
                      <Bars
                        total={total}
                        inner
                        spans={step.calls.filter((call) => call.kind === 'tool' && !call.failed)}
                        fill={FILL.tool}
                      />
                      <Bars
                        total={total}
                        inner
                        spans={step.calls.filter((call) => call.failed)}
                        fill={FILL.failedCall}
                      />
                    </div>
                    <span className={DURATION}>{spanText(end - step.startMs)}</span>
                  </div>
                  {open ? (
                    <ul
                      className="grid gap-0.5"
                      aria-label={t('expandCalls', { count: step.calls.length, name })}
                    >
                      {step.calls.map((call) => {
                        const callName =
                          call.kind === 'model' ? t('modelRequest') : (call.name ?? t('toolCall'));
                        const chosen = selectedCall === call.callId;
                        return (
                          <li key={call.callId} data-trace-call={call.callId}>
                            <button
                              type="button"
                              aria-pressed={chosen}
                              className={cn(
                                ROW,
                                'w-full rounded-lg py-1 text-left transition-colors duration-(--duration-moderate) ease-(--ease-out-soft) hover:bg-muted/60 focus-visible:-outline-offset-2 motion-reduce:transition-none',
                                chosen && 'bg-muted',
                              )}
                              style={chosen ? CHOSEN : undefined}
                              onClick={() => onSelectCall?.(call)}
                            >
                              <span
                                className="flex min-w-0 items-center gap-1.5 text-caption leading-5"
                                style={{ paddingLeft: `${1.5 + step.depth * 1.25}rem` }}
                              >
                                <span
                                  aria-hidden="true"
                                  className="size-2 shrink-0 rounded-sm"
                                  style={{
                                    background: call.failed ? FILL.failedCall : FILL[call.kind],
                                  }}
                                />
                                <span className={cn('truncate', call.failed && 'text-danger')}>
                                  {callName}
                                </span>
                              </span>
                              <span
                                className={cn(TRACK, 'relative h-5')}
                                style={grid}
                                aria-hidden="true"
                              >
                                <Bars
                                  total={total}
                                  spans={[call]}
                                  fill={call.failed ? FILL.failedCall : FILL[call.kind]}
                                />
                              </span>
                              <span className={DURATION}>{spanText(call.durationMs)}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {!compact && timing && timing.edges.length > 0 ? (
            <TraceFlow
              edges={timing.edges}
              rowIds={trace.steps.map((step) => step.executionId).join('\0')}
              colors={colors}
              origin={trace.originMs}
              extent={total}
            />
          ) : null}
          {!compact && following ? (
            <div
              aria-hidden="true"
              className={cn(
                ROW,
                'pointer-events-none absolute inset-0 hidden @min-[32rem]/summary:grid',
              )}
            >
              <div className="relative col-start-2 h-full">
                <span className="trace-now-rule absolute inset-y-0" style={{ left: percentNow }} />
              </div>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function openSpans(step: TraceStep, horizon: number): TraceSpan[] {
  if (step.finished || step.status === 'waiting_children') return step.spans;
  const last = step.spans.at(-1);
  return last ? [...step.spans.slice(0, -1), { ...last, endMs: horizon }] : step.spans;
}

function Bars({
  total,
  spans,
  fill,
  lifeline,
  live = false,
  inner = false,
  lane = false,
  label,
  failed = false,
}: {
  total: number;
  spans: readonly TraceSpan[];
  fill: string;
  lifeline?: TraceSpan;
  live?: boolean;
  inner?: boolean;
  lane?: boolean;
  label?: string;
  failed?: boolean;
}) {
  const left = (ms: number) => `${(Math.min(Math.max(ms, 0), total) / total) * 100}%`;
  const width = (span: TraceSpan) =>
    `${(Math.max(Math.min(span.endMs, total) - Math.max(span.startMs, 0), 0) / total) * 100}%`;
  const distinctSpans = new Map(
    spans.map((span) => [lifeline ? `${span.startMs}` : `${span.startMs}:${span.endMs}`, span]),
  );
  return (
    <>
      {lifeline ? (
        <span
          className="trace-lifeline absolute top-1/2 h-px -translate-y-1/2"
          style={{
            left: left(lifeline.startMs),
            width: width(lifeline),
            borderTop: lane
              ? '1px dashed color-mix(in srgb, var(--trace-ink) 48%, transparent)'
              : undefined,
            background: lane ? undefined : fill,
          }}
        />
      ) : null}
      {[...distinctSpans].map(([key, span]) => (
        <span
          key={key}
          data-trace-span=""
          data-trace-active={live && span === spans.at(-1) ? '' : undefined}
          className={cn(
            'absolute min-w-0.5 rounded-sm',
            inner ? 'bottom-1 h-1' : 'top-1/2 -translate-y-1/2',
            !inner && (lane ? 'trace-block @container/piece h-5 overflow-hidden' : 'h-4'),
          )}
          style={
            {
              left: left(span.startMs),
              width: width(span),
              background: lane ? undefined : fill,
              ...(failed ? { '--trace-ink': 'var(--destructive)' } : {}),
            } as CSSProperties
          }
        >
          {lane && label ? (
            <span className="hidden truncate px-1.5 text-caption leading-4 @min-[4.5rem]/piece:block">
              {label}
            </span>
          ) : null}
        </span>
      ))}
    </>
  );
}

function TraceContext({
  rows,
  definition,
}: {
  rows: readonly AgentContext[];
  definition: CorralDefinition;
}) {
  const t = useTranslations('RunSummary');
  const format = useFormatter();
  const nameOf = useAgentName(definition);
  const headingId = useId();
  if (rows.length === 0) return null;
  const compactNumber = (value: number) =>
    format.number(value, { notation: 'compact', maximumFractionDigits: 1 });
  return (
    <Card role="region" aria-labelledby={headingId} data-testid="trace-context">
      <CardHeader>
        <h3 id={headingId}>
          <CardTitle>{t('context')}</CardTitle>
        </h3>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3">
          {rows.map((row) => {
            const name = nameOf(row.nodeId);
            const share = row.tokens !== null && row.window ? row.tokens / row.window : null;
            const sized = (tokens: number) =>
              row.measured
                ? compactNumber(tokens)
                : t('contextEstimate', { tokens: compactNumber(tokens) });
            return (
              <li key={row.nodeId} data-trace-context={row.nodeId} className="grid gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-body">{name}</span>
                  <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
                    {row.tokens === null
                      ? t('notRecorded')
                      : share === null || !row.window
                        ? t('contextTokens', { tokens: sized(row.tokens) })
                        : t('contextShare', {
                            used: sized(row.tokens),
                            window: compactNumber(row.window),
                            share: format.number(share, {
                              style: 'percent',
                              maximumFractionDigits: share < 0.1 ? 1 : 0,
                            }),
                          })}
                  </span>
                </div>
                {share === null ? null : (
                  <Meter
                    value={share}
                    label={name}
                    data-context-share={Math.round(Math.min(share, 1) * 100)}
                    className="h-1.5"
                  />
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function TraceUsage({
  projection,
  definition,
  prices,
  onOpenUsage,
}: {
  projection: RunProjection;
  definition: CorralDefinition;
  prices: ModelPrices | undefined;
  onOpenUsage: () => void;
}) {
  const t = useTranslations('RunSummary');
  const usage = useTranslations('Usage');
  const format = useFormatter();
  const nameOf = useAgentName(definition);
  const costText = useRunCostText();
  const headingId = useId();
  const totals = usageTotals(projection);
  if (totals.requests === 0 && totals.imageCalls === 0)
    return <EmptyView title={t('noUsage')} data-testid="trace-usage" />;
  const { input, inputUnreported } = reportedInput(projection);
  const agents = usageByAgent(projection);
  const most = Math.max(1, ...agents.map((row) => (row.reported ? row.totals.outputTokens : 0)));
  const number = (value: number) => format.number(value);
  const cached = input?.cached ?? null;
  const fresh = input ? input.tokens - (cached ?? 0) : 0;
  const whole = fresh + (cached ?? 0) + totals.outputTokens;
  const parts = [
    { key: 'input', value: input ? fresh : null, fill: FILL.model },
    { key: 'cached', value: cached, fill: FILL.span },
    { key: 'output', value: totals.outputTokens, fill: FILL.tool },
  ] as const;
  const cost = costText(projection, prices);
  return (
    <Card role="region" aria-labelledby={headingId} data-testid="trace-usage">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <h3 id={headingId}>
          <CardTitle>{usage('heading')}</CardTitle>
        </h3>
        <Button variant="ghost" onClick={onOpenUsage}>
          {t('usageDetails')}
        </Button>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-2">
          <dl className="grid grid-cols-3 gap-3">
            {parts.map((part) => (
              <div key={part.key} className="grid gap-0.5" data-trace-usage={part.key}>
                <dt className="flex items-center gap-1.5 text-caption text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-sm"
                    style={{ background: part.fill }}
                  />
                  {t(part.key)}
                </dt>
                <dd className="text-subtitle tabular-nums">
                  {part.key === 'input'
                    ? input
                      ? number(input.tokens)
                      : t('notReported')
                    : part.key === 'cached'
                      ? cached === null
                        ? t('notReported')
                        : input?.cacheShare == null
                          ? number(cached)
                          : usage('cachedShare', {
                              tokens: number(cached),
                              share: format.number(input.cacheShare, {
                                style: 'percent',
                                maximumFractionDigits: 0,
                              }),
                            })
                      : number(totals.outputTokens)}
                </dd>
              </div>
            ))}
          </dl>
          {input && whole > 0 ? (
            <div
              aria-hidden="true"
              className="flex h-2 gap-px overflow-hidden rounded-full bg-muted"
            >
              {parts.map((part) =>
                part.value ? (
                  <span
                    key={part.key}
                    style={{ width: `${(part.value / whole) * 100}%`, background: part.fill }}
                  />
                ) : null,
              )}
            </div>
          ) : null}
        </div>
        <ul aria-label={usage('byAgent')} className="grid gap-2">
          {agents.map((row) => (
            <li
              key={row.nodeId ?? ''}
              data-trace-usage-agent={row.nodeId ?? ''}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1"
            >
              <span className="truncate text-body">
                {row.nodeId === null ? usage('outsideAgents') : nameOf(row.nodeId)}
              </span>
              <span className="text-caption text-muted-foreground tabular-nums">
                {row.reported
                  ? number(row.totals.outputTokens)
                  : row.totals.inFlight > 0
                    ? usage('running')
                    : t('notReported')}
              </span>
              {row.reported ? (
                <Meter value={row.totals.outputTokens / most} className="col-span-2" />
              ) : null}
            </li>
          ))}
        </ul>
        <div className="grid gap-1 text-caption text-muted-foreground">
          {totals.unknown > 0 ? (
            <p>
              {usage('unknown')} · {totals.unknown}
            </p>
          ) : null}
          {inputUnreported > 0 ? (
            <p>{usage('inputUnreported', { count: inputUnreported })}</p>
          ) : null}
          {input && input.cached != null && input.cacheUnreported > 0 ? (
            <p>{usage('cacheUnreported', { count: input.cacheUnreported })}</p>
          ) : null}
          {cost ? <p data-testid="trace-cost">{cost}</p> : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function TraceCallDetail({
  call,
  projection,
  definition,
  onOpenExecution,
  onOpenRecord,
  failure,
}: {
  call: TraceCall;
  projection: RunProjection;
  definition: CorralDefinition;
  onOpenExecution: () => void;
  onOpenRecord: (() => void) | undefined;
  failure?: ReactNode;
}) {
  const t = useTranslations('RunSummary');
  const presence = useTranslations('Presence');
  const format = useFormatter();
  const nameOf = useAgentName(definition);
  const spanText = useSpanText();
  const execution = projection.executions[call.executionId];
  const label = execution ? projection.tasks[execution.taskId]?.label : undefined;
  const reported = call.kind === 'model' ? projection.modelCalls[call.callId]?.usage : undefined;
  const tokens = (value: number | null | undefined) =>
    value == null ? t('notReported') : format.number(value);
  const rows: [string, ReactNode][] = [
    [
      t('call.execution'),
      [execution ? nameOf(execution.nodeId) : null, label].filter(Boolean).join(' · '),
    ],
    [t('call.status'), presence(call.failed ? 'state.failed' : 'state.succeeded')],
    [t('call.started'), clockText(call.startMs)],
    [t('call.duration'), spanText(call.durationMs)],
    ...(call.kind === 'model'
      ? ([
          [t('input'), tokens(reported?.inputTokens)],
          [t('cached'), tokens(reported?.cachedInputTokens)],
          [t('output'), tokens(reported?.outputTokens)],
        ] as [string, ReactNode][])
      : []),
  ];
  return (
    <section data-testid="trace-call" data-trace-call-detail={call.callId} className="grid gap-4">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd
              className={cn(
                'min-w-0 break-words tabular-nums',
                call.failed && name === t('call.status') && 'text-danger',
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {failure}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onOpenExecution}>
          {t('call.openExecution')}
        </Button>
        {onOpenRecord ? (
          <Button variant="tertiary" onClick={onOpenRecord}>
            {t('call.openRecord')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
