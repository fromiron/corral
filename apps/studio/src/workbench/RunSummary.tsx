import { type CorralDefinition, type RunEvent, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import {
  contextByAgent,
  executionViewPresence,
  type ModelPrices,
  type RunTrace,
  runTrace,
  type TraceCall,
  traceTiming,
  useAgentName,
} from '@corral/react';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  EmptyView,
  fontWeights,
  PresenceLabel,
  useNow,
} from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { type CSSProperties, type ReactNode, useId, useMemo } from 'react';
import { useTranslations } from 'use-intl';
import { useTraceReducedMotion } from './TraceFlow.tsx';
import { TraceStepLedger } from './TraceStepLedger.tsx';
import { TraceContext, TraceUsage } from './TraceTelemetry.tsx';
import { TraceWaterfall } from './TraceWaterfall.tsx';
import { clockText, useSpanText } from './trace-clock.ts';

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
  const notice = failures ? (
    <div
      data-trace-failures=""
      className={
        compact
          ? 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 text-body'
          : 'trace-failure-notice'
      }
    >
      <p>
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
  ) : null;
  return (
    <div
      data-testid="run-summary"
      className={cn(
        '@container/summary mx-auto grid w-full',
        compact
          ? 'gap-4 px-1 py-2'
          : 'trace-summary max-w-[1440px] gap-3 px-2 py-2 @min-[40rem]:px-4 @min-[40rem]:py-3',
      )}
    >
      {compact ? notice : null}
      {trace?.steps.length ? (
        compact ? (
          <SnapshotSteps
            trace={trace}
            projection={projection}
            definition={definition}
            replayAt={replayAt}
            selectedExecution={selectedExecution}
            onSelectExecution={onSelectExecution}
            actions={actions}
          />
        ) : timing ? (
          <TraceWaterfall
            trace={trace}
            timing={timing}
            projection={projection}
            replayAt={replayAt}
            definition={definition}
            selectedExecution={selectedExecution}
            selectedCall={selectedCall}
            onSelectExecution={onSelectExecution}
            onSelectCall={onSelectCall}
            notice={notice}
            actions={actions}
          >
            <TraceContext rows={context} definition={definition} />
          </TraceWaterfall>
        ) : null
      ) : (
        <div className="grid gap-2">
          {actions ? <div className="flex justify-end">{actions}</div> : null}
          <EmptyView title={t('noSteps')} />
        </div>
      )}
      {!compact ? (
        <div className="grid min-w-0 items-start gap-3 @min-[40rem]/summary:grid-cols-2">
          {trace?.steps.length ? (
            <TraceStepLedger
              trace={trace}
              projection={projection}
              definition={definition}
              selectedExecution={selectedExecution}
              selectedCall={selectedCall}
              onSelectExecution={onSelectExecution}
              onSelectCall={onSelectCall}
            />
          ) : null}
          <TraceUsage
            trace={trace}
            projection={projection}
            definition={definition}
            prices={prices}
            onOpenUsage={onOpenUsage}
          />
        </div>
      ) : null}
      {children ? <div className={compact ? 'px-3' : undefined}>{children}</div> : null}
    </div>
  );
}

function SnapshotSteps({
  trace,
  projection,
  definition,
  replayAt,
  selectedExecution,
  onSelectExecution,
  actions,
}: {
  trace: RunTrace;
  projection: RunProjection;
  definition: CorralDefinition;
  replayAt: number | undefined;
  selectedExecution: string | undefined;
  onSelectExecution: (id: string) => void;
  actions: ReactNode;
}) {
  const t = useTranslations('RunSummary');
  const run = useTranslations('Run');
  const nameOf = useAgentName(definition);
  const spanText = useSpanText();
  const headingId = useId();
  const following =
    replayAt === undefined &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused' &&
    projection.status !== 'awaiting_user';
  const reduced = useTraceReducedMotion();
  const moving = following && !reduced;
  const now = useNow(1000, moving);
  const horizon = Math.max(
    trace.endMs,
    (replayAt ?? (moving ? now : trace.originMs)) - trace.originMs,
  );
  const total = Math.max(1, horizon);
  const ticks = [
    1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000,
  ];
  const tick = ticks.find((i) => total / i <= 6) ?? total;
  const grid: CSSProperties = {
    backgroundImage: 'linear-gradient(to right, var(--border) 1px, transparent 1px)',
    backgroundSize: `${(tick / total) * 100}% 100%`,
  };
  const left = (ms: number) => `${Math.max(0, Math.min(100, (100 * ms) / total))}%`;
  return (
    <Card role="region" data-testid="trace-steps" aria-labelledby={headingId}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <h3 id={headingId}>
          <CardTitle>{t('steps')}</CardTitle>
        </h3>
        {actions}
      </CardHeader>
      <CardContent className="grid gap-0.5">
        <div
          aria-hidden="true"
          className="hidden grid-cols-[clamp(11rem,30%,20rem)_minmax(0,1fr)_4.5rem] gap-x-3 px-2 @min-[32rem]/summary:grid"
        >
          <span />
          <div className="relative h-5 text-caption text-muted-foreground tabular-nums">
            {Array.from({ length: Math.max(1, Math.ceil(total / tick)) }, (_, i) => i * tick)
              .filter((at) => at <= horizon)
              .map((at) => (
                <span key={at} className="absolute top-0 pl-1" style={{ left: left(at) }}>
                  {clockText(at)}
                </span>
              ))}
          </div>
        </div>
        <ul aria-label={t('steps')} className="grid gap-0.5">
          {trace.steps.map((step) => {
            const name = nameOf(step.nodeId);
            const execution = projection.executions[step.executionId];
            const end = step.finished ? step.endMs : horizon;
            const round = step.iterationId ? projection.iterations[step.iterationId]?.no : null;
            const filled =
              step.finished || step.status === 'waiting_children'
                ? step.spans
                : step.spans.map((s, i) =>
                    i === step.spans.length - 1 ? { ...s, endMs: horizon } : s,
                  );
            return (
              <li
                key={step.executionId}
                data-trace-step={step.executionId}
                className={cn(
                  'relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60 motion-reduce:transition-none @min-[32rem]/summary:grid-cols-[clamp(11rem,30%,20rem)_minmax(0,1fr)_4.5rem]',
                  selectedExecution === step.executionId && 'bg-muted',
                )}
                style={
                  selectedExecution === step.executionId
                    ? { boxShadow: 'inset 2px 0 0 var(--emphasis)' }
                    : undefined
                }
              >
                <div
                  className="grid min-w-0 gap-0.5"
                  style={{ paddingLeft: `min(${step.depth * 0.75}rem,18%)` }}
                >
                  <button
                    type="button"
                    aria-pressed={selectedExecution === step.executionId}
                    className="flex min-w-0 items-baseline gap-1.5 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus-ring"
                    onClick={() => onSelectExecution(step.executionId)}
                  >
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
                  <div className="flex flex-wrap gap-x-1.5 text-caption text-muted-foreground">
                    {execution ? (
                      <PresenceLabel presence={executionViewPresence(execution, projection)} />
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
                  </div>
                  {step.status === 'failed' && step.error ? (
                    <p title={step.error} className="truncate text-caption text-danger">
                      {step.error}
                    </p>
                  ) : null}
                </div>
                <div
                  aria-hidden="true"
                  className="relative col-span-2 row-start-2 h-6 @min-[32rem]/summary:col-span-1 @min-[32rem]/summary:col-start-2 @min-[32rem]/summary:row-start-1"
                  style={grid}
                >
                  <span
                    className="pointer-events-none absolute top-1/2 h-px"
                    style={{
                      left: left(step.startMs),
                      width: left(end - step.startMs),
                      background: 'color-mix(in srgb,var(--foreground) 12%,var(--background))',
                    }}
                  />
                  {filled.map((s) => (
                    <span
                      key={s.startMs}
                      data-trace-span=""
                      className="absolute top-1/2 h-4 min-w-0.5 -translate-y-1/2 rounded-sm"
                      style={{
                        left: left(s.startMs),
                        width: left(s.endMs - s.startMs),
                        background: `color-mix(in srgb,var(--${step.status === 'failed' ? 'destructive' : step.finished ? 'foreground' : 'emphasis'}) ${step.finished ? 12 : 26}%,var(--background))`,
                      }}
                    />
                  ))}
                  {step.calls.map((call) => (
                    <span
                      key={call.callId}
                      data-trace-span=""
                      className="pointer-events-none absolute bottom-1 h-1 min-w-0.5 rounded-sm"
                      style={{
                        left: left(call.startMs),
                        width: left(call.endMs - call.startMs),
                        background: call.failed
                          ? 'var(--destructive)'
                          : `color-mix(in srgb,var(--foreground) ${call.kind === 'model' ? 42 : 82}%,var(--background))`,
                      }}
                    />
                  ))}
                </div>
                <span className="col-start-2 row-start-1 text-right text-caption leading-5 text-muted-foreground tabular-nums @min-[32rem]/summary:col-start-3">
                  {spanText(end - step.startMs)}
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
