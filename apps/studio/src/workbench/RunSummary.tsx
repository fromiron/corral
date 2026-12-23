import {
  type ObservationLevel,
  type RunEvent,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import { type RunProjection, runVerdict } from '@corral/core';
import {
  contextByAgent,
  executionViewPresence,
  type ModelPrices,
  type Presence,
  projectionPresence,
  type RunTrace,
  type TraceCall,
  type TraceStep,
  traceTiming,
  useAgentName,
} from '@corral/react';
import {
  Button,
  cn,
  EmptyView,
  focusRing,
  fontWeights,
  PresenceBadge,
  PresenceLabel,
  useNow,
} from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { type ReactNode, useCallback, useId, useMemo } from 'react';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { RunVerdictLine } from './RunVerdictLine.tsx';
import { observeSnapshotDetail, useRunNamedInChat } from './shownRunView.ts';
import {
  consultationsByCaller,
  type PreviewQuestion,
  TraceConsultations,
} from './TraceConsultations.tsx';
import { useTraceReducedMotion } from './TraceFlow.tsx';
import { TraceStepLedger } from './TraceStepLedger.tsx';
import { TraceContext, TraceUsage } from './TraceTelemetry.tsx';
import { TraceWaterfall } from './TraceWaterfall.tsx';
import { useTraceCallName, useTraceCallState } from './trace-call-text.ts';
import { useSpanText } from './trace-clock.ts';

export interface RunSummaryProps {
  previewQuestion?: PreviewQuestion;
  trace: RunTrace | null;
  projection: RunProjection | null;
  events: readonly RunEvent[];
  snapshot: RunSnapshot;
  prices?: ModelPrices | undefined;
  compact?: boolean;
  stateShown?: boolean;
  waterfall?: boolean;
  modelObservation?: ObservationLevel | undefined;
  singleTask?: (executionId: string) => ReactNode;
  handoff?: ReactNode;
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
  previewQuestion,
  trace,
  projection,
  events,
  snapshot,
  prices,
  compact = false,
  stateShown = false,
  waterfall = false,
  modelObservation,
  singleTask,
  handoff,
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
  const span = useSpanText();
  const context = useMemo(
    () => (!compact && !waterfall && projection ? contextByAgent(projection, events) : []),
    [compact, waterfall, projection, events],
  );
  const timing = useMemo(() => (compact ? null : traceTiming(events)), [compact, events]);
  if (!projection) return null;
  const controls = {
    previewQuestion,
    projection,
    snapshot,
    selectedExecution,
    selectedCall,
    onSelectExecution,
    onSelectCall,
  };
  const frame =
    'trace-summary @container/summary mx-auto grid w-full max-w-[1440px] gap-3 px-2 py-2 @min-[40rem]:px-4 @min-[40rem]:py-3';
  if (waterfall)
    return (
      <div className={frame}>
        {trace?.steps.length && timing ? (
          <TraceWaterfall {...controls} trace={trace} timing={timing} replayAt={replayAt} />
        ) : (
          <EmptyView title={t('noSteps')} />
        )}
      </div>
    );
  const failures = trace?.failures;
  const result = bundle?.verdict ?? runVerdict(projection, { checks: { kind: 'not_run' } });
  const notice = (
    <div
      data-trace-failures={failures ? '' : undefined}
      className={
        compact
          ? 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-caption text-muted-foreground empty:hidden'
          : failures
            ? 'trace-failure-notice'
            : 'flex flex-wrap items-center justify-between gap-2 text-body empty:hidden'
      }
    >
      <RunVerdictLine
        verdict={result}
        bundle={bundle?.verdict ? bundle : undefined}
        compact={compact}
        stateShown={stateShown}
        modelObservation={modelObservation}
        noRequests={Object.keys(projection.modelCalls).length === 0}
      />
      {onSelectCall && failures && result.nextAction === 'inspect_failure' ? (
        <Button
          variant="tertiary"
          trailingIcon={ChevronRight}
          data-snapshot-key={compact ? 'first-failure' : undefined}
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
    <div data-testid="run-summary" className={compact ? 'grid min-w-0 gap-3 px-4 py-3' : frame}>
      {compact ? handoff : null}
      {notice}
      {!compact && (actions || timing?.critical) ? (
        <div className="flex flex-wrap items-center gap-2">
          {timing?.critical ? (
            <span className="trace-critical-summary">
              {t('criticalPath', { duration: span(timing.critical.durationMs) })}
            </span>
          ) : null}
          {actions ? <div className="ml-auto">{actions}</div> : null}
        </div>
      ) : null}
      {!trace?.steps.length ? (
        <EmptyView title={t('noSteps')} />
      ) : compact ? (
        <SnapshotSteps {...controls} trace={trace} singleTask={singleTask} />
      ) : null}
      {!compact ? (
        <>
          {trace?.steps.length ? (
            <TraceStepLedger
              {...controls}
              trace={trace}
              shown={stateShown ? projectionPresence(projection, events) : null}
            />
          ) : null}
          <div className="grid min-w-0 items-start gap-3 @min-[48rem]/summary:grid-cols-2">
            <TraceContext rows={context} projection={projection} snapshot={snapshot} />
            <TraceUsage
              trace={trace}
              projection={projection}
              snapshot={snapshot}
              prices={prices}
              onOpenUsage={onOpenUsage}
            />
          </div>
          {handoff}
        </>
      ) : null}
      {children}
    </div>
  );
}

export function SnapshotRunPresence({ runId, presence }: { runId: string; presence: Presence }) {
  const t = useTranslations('Presence');
  const named = useRunNamedInChat(runId);
  if (!named || !presence.glyph)
    return <PresenceBadge presence={presence} target={`run:${runId}`} />;
  return (
    <>
      <PresenceMark presence={presence} />
      {presence.detailKey ? <span className="text-caption">{t(presence.detailKey)}</span> : null}
    </>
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

function snapshotTasks(trace: RunTrace, projection: RunProjection) {
  const responders = new Set(
    Object.values(projection.questions)
      .filter((question) => question.delivery !== 'parent')
      .map((question) => question.taskId),
  );
  const tasks = new Map<string, TraceStep[]>();
  for (const step of trace.steps) {
    const execution = projection.executions[step.executionId];
    if (execution?.purpose === 'advisor' || responders.has(step.taskId)) continue;
    const key = step.taskId;
    const group = tasks.get(key);
    if (group) group.push(step);
    else tasks.set(key, [step]);
  }
  return [...tasks.values()];
}

function SnapshotSteps({
  previewQuestion,
  trace,
  projection,
  snapshot,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
  singleTask,
}: {
  trace: RunTrace;
  projection: RunProjection;
  snapshot: RunSnapshot;
  selectedExecution: string | undefined;
  selectedCall: TraceCall | null;
  onSelectExecution: (id: string) => void;
  onSelectCall: RunSummaryProps['onSelectCall'];
  singleTask: RunSummaryProps['singleTask'];
  previewQuestion: PreviewQuestion;
}) {
  const t = useTranslations('RunSummary');
  const run = useTranslations('Run');
  const nameOf = useAgentName(snapshot);
  const spanText = useSpanText();
  const callState = useTraceCallState();
  const callName = useTraceCallName();
  const headingId = useId();
  const following =
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused' &&
    projection.status !== 'awaiting_user';
  const reduced = useTraceReducedMotion();
  const now = useNow(1000, following && !reduced);
  const horizon = Math.max(trace.endMs, following && !reduced ? now - trace.originMs : 0);
  const consultations = consultationsByCaller(trace.steps, projection);
  const tasks = useMemo(() => snapshotTasks(trace, projection), [trace, projection]);
  if (!tasks.length) return <EmptyView title={t('noSteps')} />;
  const row = (step: TraceStep, inline = false) => {
    const name = nameOf(step.purpose, projection.executions[step.executionId]?.name);
    const execution = projection.executions[step.executionId];
    const presence = execution ? executionViewPresence(execution, projection) : null;
    const advice = consultations.get(step.executionId);
    const current = !inline && step.calls.findLast((call) => call.status === 'running');
    const callNote = current ? callName(current) : null;
    const labelId = `${headingId}-${step.executionId}`;
    const end = step.finished ? step.endMs : horizon;
    const round = projection.round;
    return (
      <div key={step.executionId} data-trace-step={step.executionId} className="min-w-0">
        <label
          htmlFor={`${labelId}-select`}
          className={cn(
            'grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover motion-reduce:transition-none',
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
              data-snapshot-key={step.executionId}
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
                {round > 1 ? <span>· {run('round', { no: round })}</span> : null}
                {step.attemptNo > 1 ? (
                  <span>· {run('attempt', { no: step.attemptNo })}</span>
                ) : null}
                {!inline && step.calls.length ? (
                  <span>· {t('callsCount', { count: step.calls.length })}</span>
                ) : null}
                {step.failedCalls > 0 ? (
                  <span className="text-danger">
                    · {t('failedCalls', { count: step.failedCalls })}
                  </span>
                ) : null}
                {callNote ? <span className="min-w-0 break-words">· {callNote}</span> : null}
              </span>
              {step.status === 'failed' && step.error ? (
                <span title={step.error} className="truncate text-caption text-danger">
                  {step.error}
                </span>
              ) : null}
            </span>
          </span>

          <span
            id={`${labelId}-elapsed`}
            className="text-caption text-muted-foreground tabular-nums"
          >
            {spanText(Math.max(0, end - step.startMs))}
          </span>
        </label>
        {advice ? (
          <TraceConsultations
            previewQuestion={previewQuestion}
            steps={advice}
            projection={projection}
            selected={selectedExecution}
            onChoose={onSelectExecution}
          />
        ) : null}
        {inline ? (
          <>
            {singleTask?.(step.executionId)}
            {step.calls.length ? (
              <ul className="mt-2 grid min-w-0 gap-0.5" aria-label={t('workLog')}>
                {step.calls.map((call) => {
                  const label = callName(call);
                  const state = callState(call.status);
                  const duration = call.durationMs === null ? null : spanText(call.durationMs);
                  const key = JSON.stringify([step.executionId, call.kind, call.callId]);
                  return (
                    <li key={key} className="min-w-0">
                      <button
                        type="button"
                        data-snapshot-key={key}
                        data-call-kind={call.kind}
                        data-call-status={call.status}
                        title={[label, state, duration].filter(Boolean).join(' · ')}
                        aria-pressed={selectedCall === call}
                        onClick={() =>
                          onSelectCall ? onSelectCall(call) : onSelectExecution(step.executionId)
                        }
                        className={cn(
                          'flex w-full cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1.5 text-left text-caption hover:bg-hover',
                          focusRing,
                          selectedCall === call && 'bg-active',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        <span className={call.failed ? 'text-danger' : 'text-muted-foreground'}>
                          {state}
                        </span>
                        {duration ? (
                          <span className="shrink-0 text-muted-foreground tabular-nums">
                            {duration}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };
  return (
    <ul aria-label={t('steps')} className="-mx-2 grid min-w-0 gap-1">
      {tasks.map((attempts) => {
        const current = attempts.at(-1);
        if (!current) return null;
        return (
          <li key={attempts[0]?.executionId} className="min-w-0">
            {row(current, tasks.length === 1)}
            {attempts.length > 1 ? (
              <details className="ml-2 text-caption">
                <summary
                  className={cn('cursor-pointer rounded-lg py-1 text-muted-foreground', focusRing)}
                >
                  {t('previousAttempts', { count: attempts.length - 1 })}
                </summary>
                {attempts.slice(0, -1).map((step) => row(step))}
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
