import {
  type CorralDefinition,
  type RunEvent,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { type RunProjection, runVerdict } from '@corral/core';
import {
  contextByAgent,
  executionViewPresence,
  type ModelPrices,
  type Presence,
  type RunTrace,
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
import { type CSSProperties, type ReactNode, useCallback, useId, useMemo } from 'react';
import { useTranslations } from 'use-intl';
import { RunVerdictLine } from './RunVerdictLine.tsx';
import { observeSnapshotDetail } from './shownRunView.ts';
import { useTraceReducedMotion } from './TraceFlow.tsx';
import { TraceStepLedger } from './TraceStepLedger.tsx';
import { TraceContext, TraceUsage } from './TraceTelemetry.tsx';
import { TraceWaterfall } from './TraceWaterfall.tsx';
import { useTraceCallState } from './trace-call-text.ts';
import { clockText, useSpanText } from './trace-clock.ts';
import { callPieceGeometry, callPieceKey, traceWorkPieces } from './trace-geometry.ts';

export interface RunSummaryProps {
  trace: RunTrace | null;
  projection: RunProjection | null;
  events: readonly RunEvent[];
  definition: CorralDefinition;
  prices?: ModelPrices | undefined;
  compact?: boolean;
  replayAt?: number | undefined;
  selectedExecution?: string | undefined;
  selectedCall?: TraceCall | null;
  onSelectExecution: (executionId: string) => void;
  onSelectCall?: (call: TraceCall) => void;
  onOpenUsage: () => void;
  bundle?: RunResultBundle | null | undefined;
  onReviewChanges?: (() => void) | undefined;
  actions?: ReactNode;
  children?: ReactNode;
}

export function RunSummary({
  trace,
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
  bundle,
  onReviewChanges,
  actions,
  children,
}: RunSummaryProps) {
  const t = useTranslations('RunSummary');
  const tv = useTranslations('RunVerdict');
  const context = useMemo(
    () => (!compact && projection ? contextByAgent(projection, events) : []),
    [compact, projection, events],
  );
  const timing = useMemo(() => (compact ? null : traceTiming(events)), [compact, events]);
  if (!projection) return null;
  const failures = trace?.failures;
  const result = bundle?.verdict ?? runVerdict(projection, { checks: { kind: 'not_run' } });
  const notice = (
    <div
      data-trace-failures={failures ? '' : undefined}
      className={
        compact
          ? 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 text-body'
          : failures
            ? 'trace-failure-notice'
            : 'flex flex-wrap items-center justify-between gap-2 text-body'
      }
    >
      <p>
        <RunVerdictLine verdict={result} bundle={bundle?.verdict ? bundle : undefined} />
      </p>
      {onSelectCall && failures && result.nextAction === 'inspect_failure' ? (
        <Button
          variant="tertiary"
          trailingIcon={ChevronRight}
          onClick={() => onSelectCall(failures.first)}
        >
          {t('openFirstFailure')}
        </Button>
      ) : onReviewChanges && result.nextAction === 'review_changes' ? (
        <Button variant="tertiary" trailingIcon={ChevronRight} onClick={onReviewChanges}>
          {tv('review')}
        </Button>
      ) : null}
    </div>
  );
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
          {!compact && notice}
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

function SnapshotPresence({
  runId,
  executionId,
  presence,
  live,
}: {
  runId: string;
  executionId: string;
  presence: Presence;
  live: boolean;
}) {
  const detail = presence.detailKey;
  const track = useCallback(
    (node: HTMLSpanElement | null) =>
      node && detail ? observeSnapshotDetail(node, runId, executionId, detail, live) : undefined,
    [runId, executionId, detail, live],
  );
  return <PresenceLabel presence={presence} detailRef={track} />;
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
  const callState = useTraceCallState();
  const rows = useMemo(
    () => trace.steps.map((step) => ({ step, pieces: traceWorkPieces(step) })),
    [trace.steps],
  );
  const callName = (call: TraceCall) =>
    call.kind === 'model' ? t('modelRequest') : (call.name ?? t('toolCall'));
  const callLabel = (call: TraceCall) =>
    [
      callName(call),
      callState(call.status),
      call.durationMs === null ? null : spanText(call.durationMs),
    ]
      .filter(Boolean)
      .join(' · ');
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
  const frame = { start: 0, extent: total };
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
          {rows.map(({ step, pieces }) => {
            const name = nameOf(step.nodeId);
            const execution = projection.executions[step.executionId];
            const presence = execution ? executionViewPresence(execution, projection) : null;
            const current =
              step.calls.findLast((call) => call.status === 'running') ?? step.calls.at(-1);
            const callNote =
              current && current.status !== 'succeeded' && current.status !== 'failed'
                ? current.status === 'running' && presence?.kind === 'working'
                  ? callName(current)
                  : [callName(current), callState(current.status)].join(' · ')
                : null;
            const labelId = `${headingId}-${step.executionId}`;
            const end = step.finished ? step.endMs : horizon;
            const round = step.iterationId ? projection.iterations[step.iterationId]?.no : null;
            const filled =
              step.finished || step.status === 'waiting_children'
                ? step.spans
                : step.spans.map((s, i) =>
                    i === step.spans.length - 1 ? { ...s, endMs: horizon } : s,
                  );
            return (
              <li key={step.executionId} data-trace-step={step.executionId} className="min-w-0">
                <label
                  htmlFor={`${labelId}-select`}
                  className={cn(
                    'grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover motion-reduce:transition-none @min-[32rem]/summary:grid-cols-[clamp(11rem,30%,20rem)_minmax(0,1fr)_4.5rem]',
                    'has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-solid has-[button:focus-visible]:outline-offset-2 has-[button:focus-visible]:outline-[color:var(--focus-ring)]',
                    selectedExecution === step.executionId && 'bg-active',
                  )}
                >
                  <span
                    className="grid min-w-0 gap-0.5"
                    style={{ paddingLeft: `min(${step.depth * 0.75}rem,18%)` }}
                  >
                    <button
                      id={`${labelId}-select`}
                      type="button"
                      aria-pressed={selectedExecution === step.executionId}
                      aria-labelledby={labelId}
                      aria-describedby={`${labelId}-metadata ${labelId}-elapsed`}
                      aria-details={step.calls.length ? `${labelId}-calls` : undefined}
                      onClick={() => onSelectExecution(step.executionId)}
                      className="min-w-0 cursor-pointer text-left outline-none"
                    >
                      <span id={labelId} className="flex min-w-0 items-baseline gap-1.5">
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
                      </span>
                    </button>
                    <span id={`${labelId}-metadata`} className="grid min-w-0 gap-0.5">
                      <span className="flex flex-wrap gap-x-1.5 text-caption text-muted-foreground">
                        {presence ? (
                          <SnapshotPresence
                            presence={presence}
                            runId={projection.runId}
                            executionId={step.executionId}
                            live={following}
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
                        {callNote ? (
                          <span className="min-w-0 break-words">· {callNote}</span>
                        ) : null}
                      </span>
                      {step.status === 'failed' && step.error ? (
                        <span title={step.error} className="truncate text-caption text-danger">
                          {step.error}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span
                    data-snapshot-track=""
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
                    {pieces.map((piece) => {
                      const { call } = piece;
                      const style = callPieceGeometry(piece, horizon, frame);
                      return style ? (
                        <span
                          key={callPieceKey(piece)}
                          data-trace-span=""
                          data-call-kind={call.kind}
                          data-call-status={call.status}
                          title={callLabel(call)}
                          className={cn(
                            'absolute h-1 min-w-0.5 rounded-sm',
                            call.kind === 'model' ? 'top-2' : 'top-3.5',
                            {
                              running: 'bg-emphasis',
                              succeeded:
                                call.kind === 'model' ? 'bg-foreground/40' : 'bg-foreground/80',
                              failed: 'bg-danger',
                              interrupted: 'bg-muted-foreground',
                              cancelled: 'bg-muted-foreground',
                              unknown: 'bg-warning',
                            }[call.status],
                          )}
                          style={style}
                        />
                      ) : null;
                    })}
                  </span>
                  <span
                    id={`${labelId}-elapsed`}
                    className="col-start-2 row-start-1 text-right text-caption leading-5 text-muted-foreground tabular-nums @min-[32rem]/summary:col-start-3"
                  >
                    {spanText(end - step.startMs)}
                  </span>
                </label>
                {step.calls.length ? (
                  <span id={`${labelId}-calls`} className="sr-only">
                    {step.calls.map(callLabel).join('; ')}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
