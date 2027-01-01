import { type RunEvent, type RunEvidence, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';
import {
  executionViewPresence,
  observedAgentModels,
  type Presence,
  type RunSessionStore,
  type RunTrace,
  type TraceCall,
  type TraceStep,
  toolTarget,
  useAgentName,
  useModelDisplayName,
  useRunDisplayPast,
  useSimulatedText,
} from '@corral/react';
import {
  AgentStatusIcon,
  Button,
  cn,
  DisclosureChevron,
  focusRing,
  focusRingOutside,
  fontWeights,
  PresenceLabel,
  rowClass,
  useIcons,
  useNow,
} from '@corral/react/components';
import { ChevronRight, CircleAlert, Clock3 } from '@corral/react/icons';
import { type CSSProperties, type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useReading } from './reading.ts';
import {
  type ApprovalWait,
  approvalWaits,
  foldQuiet,
  type MixKind,
  mixTotals,
  type QuietCalls,
  recordTurns,
  timeMix,
  workedSpan,
} from './runRecord.ts';
import { observeSnapshotDetail } from './shownRunView.ts';
import {
  consultationsByCaller,
  type PreviewQuestion,
  TraceConsultations,
} from './TraceConsultations.tsx';
import { useTraceReducedMotion } from './TraceFlow.tsx';
import { STEP_ICONS } from './TurnProcess.tsx';
import {
  emptySearches,
  failedCommands,
  type ToolActions,
  toolActions,
  toolTargets,
} from './toolFacts.ts';
import { traceCallKey, useTraceCallName, useTraceCallState } from './trace-call-text.ts';
import { clockText, useSpanText } from './trace-clock.ts';
import { traceColors } from './trace-colors.ts';
import { type TraceFrame, traceGeometry } from './trace-geometry.ts';
import { useWorkSummary } from './workKinds.ts';

export type SaidText = (modelCallId: string, fallback: ReactNode) => ReactNode;

export function RecordedSaying({
  session,
  modelCallId,
  progressRef,
  fallback,
}: {
  session: RunSessionStore;
  modelCallId: string;
  progressRef: string | null;
  fallback: ReactNode;
}) {
  const progress = useStore(session, (s) => (progressRef ? s.artifactTexts[progressRef] : null));
  const reply = useStore(session, (s) => s.streams[modelCallId]?.text);
  const say = useSimulatedText(useStore(session, (s) => s.projection?.mode));
  useReading(progressRef ?? '', '', async () => {
    if (progressRef) await session.getState().loadArtifact(progressRef);
  });
  const text = progress?.trim() || reply?.trim();
  return text ? (
    <span className="line-clamp-3 whitespace-pre-line text-body text-foreground wrap-anywhere">
      {say(text)
        .split(/`([^`\n]+)`/)
        .map((part, index) =>
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed split of one text
          index % 2 ? <code key={index}>{part}</code> : part,
        )}
    </span>
  ) : (
    fallback
  );
}

const INK: Record<MixKind, string> = {
  model: 'bg-foreground/25',
  tool: 'bg-emphasis',
  failed: 'bg-destructive',
  wait: 'bg-warning',
};

const LONGEST = 10;

export interface RunRecordProps {
  trace: RunTrace;
  projection: RunProjection;
  events: readonly RunEvent[];
  snapshot: RunSnapshot;
  evidence?: RunEvidence | null | undefined;
  said?: SaidText | undefined;
  previewQuestion: PreviewQuestion;
  selectedExecution: string | undefined;
  selectedCall: TraceCall | null;
  onSelectExecution: (id: string) => void;
  onSelectCall: ((call: TraceCall) => void) | undefined;
  callDetail?: ReactNode;
  hasWords?: ((modelCallId: string) => boolean) | undefined;
  compact?: boolean;
  stateShown?: boolean;
}

export function RunRecord({
  trace,
  projection,
  events,
  snapshot,
  evidence = null,
  said,
  previewQuestion,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
  callDetail,
  hasWords = () => true,
  compact = false,
  stateShown = false,
}: RunRecordProps) {
  const t = useTranslations('RunSummary');
  const run = useTranslations('Run');
  const span = useSpanText();
  const id = useId();
  const nameOf = useAgentName(snapshot);
  const modelName = useModelDisplayName();
  const past = useRunDisplayPast();
  const reduced = useTraceReducedMotion();
  const following =
    !past &&
    !reduced &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused';
  const now = useNow(1000, following);
  const horizon = Math.max(trace.endMs, following ? now - trace.originMs : 0);
  const waits = useMemo(() => approvalWaits(events), [events]);
  const targets = useMemo(() => {
    const known = toolTargets(evidence, projection.toolCalls);
    for (const event of events) {
      if (event.type !== 'tool.requested' || known.has(event.payload.toolCallId)) continue;
      const target = toolTarget(event.payload.validatedArgs);
      if (target) known.set(event.payload.toolCallId, target);
    }
    return known;
  }, [evidence, projection.toolCalls, events]);
  const exits = useMemo(
    () => failedCommands(evidence, projection.toolCalls),
    [evidence, projection.toolCalls],
  );
  const actions = useMemo(() => toolActions(evidence), [evidence]);
  const empty = useMemo(
    () => emptySearches(evidence, projection.toolCalls),
    [evidence, projection.toolCalls],
  );
  const broke = (call: TraceCall) =>
    call.failed || exits.has(call.callId) || actions.get(call.callId)?.failed === true;
  const [filter, setFilter] = useState<'failed' | 'longest' | null>(null);
  const shownCalls = (kind: 'failed' | 'longest') => {
    const calls = trace.steps.flatMap((step) => step.calls);
    return new Set(
      kind === 'failed'
        ? calls.filter(broke)
        : calls
            .filter((call) => call.status !== 'running')
            .sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))
            .slice(0, LONGEST),
    );
  };
  const only = filter ? shownCalls(filter) : null;
  const filters = (['failed', 'longest'] as const).flatMap((kind) => {
    const count = shownCalls(kind).size;
    return !compact &&
      count &&
      trace.steps.reduce((sum, step) => sum + step.calls.length, 0) > LONGEST
      ? [
          <Button
            key={kind}
            variant="tertiary"
            size="compact"
            aria-pressed={filter === kind}
            onClick={() => setFilter(filter === kind ? null : kind)}
          >
            {t(`only.${kind}`, { count })}
          </Button>,
        ]
      : [];
  });
  const filterBar = filters.length ? (
    <div className="flex flex-wrap justify-end gap-1">{filters}</div>
  ) : null;
  const ink = traceColors(projection.executionOrder);
  const consultations = consultationsByCaller(trace.steps, projection);
  const tasks = workTasks(trace, projection);
  const work = tasks.flat();
  const sole = work.length === 1;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const reveal = selectedCall && traceCallKey(selectedCall);
  const [lastReveal, setLastReveal] = useState<string | null>(null);
  if (reveal !== lastReveal) {
    setLastReveal(reveal);
    if (selectedCall && expanded[selectedCall.executionId] !== true)
      setExpanded({ ...expanded, [selectedCall.executionId]: true });
  }
  const waitName = {
    waiting_children: 'waitChildren',
    waiting_message: 'waitMessage',
    waiting_approval: 'waitApproval',
    paused: 'waitPaused',
  } as const;
  const identity = (step: TraceStep) => {
    const name = nameOf(step.purpose, projection.executions[step.executionId]?.name);
    const models = observedAgentModels(projection, [step.executionId], modelName);
    const suffix = [
      ...models.map((model) => model.name),
      projection.round > 1 ? run('round', { no: projection.round }) : null,
      step.attemptNo > 1 ? run('attempt', { no: step.attemptNo }) : null,
    ].filter(Boolean);
    return { name, suffix };
  };
  const turns = (step: TraceStep) => (
    <RecordTurns
      step={step}
      waits={waits.get(step.executionId) ?? []}
      frame={{
        start: sole ? step.startMs : 0,
        extent: Math.max(
          1,
          (sole && step.finished ? step.endMs : horizon) - (sole ? step.startMs : 0),
        ),
      }}
      horizon={horizon}
      targets={targets}
      exits={exits}
      actions={actions}
      empty={empty}
      broke={broke}
      hasWords={hasWords}
      only={only}
      said={said}
      selectedCall={selectedCall}
      onSelectCall={onSelectCall}
      callDetail={callDetail}
      following={following}
    />
  );
  const notes = (step: TraceStep) => {
    const waited = step.waits.filter((wait) => !sole || wait.status !== 'waiting_approval');
    return (
      <>
        {step.error && step.status === 'failed' ? (
          <p
            id={`${id}-${step.executionId}`}
            className="m-0 px-2 pb-1 text-caption text-destructive wrap-anywhere"
          >
            {step.error}
          </p>
        ) : null}
        {waited.length || step.repeatedWaitRequests ? (
          <p className="m-0 px-2 pb-1 text-caption text-muted-foreground">
            {[
              ...waited.map((wait) =>
                t('waitDuration', {
                  reason: t(waitName[wait.status]),
                  duration: span(wait.durationMs),
                }),
              ),
              step.repeatedWaitRequests
                ? t('repeatedWaits', { count: step.repeatedWaitRequests })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
      </>
    );
  };
  const advice = (step: TraceStep) => {
    const asked = consultations.get(step.executionId);
    return asked ? (
      <TraceConsultations
        previewQuestion={previewQuestion}
        steps={asked}
        projection={projection}
        selected={selectedCall?.executionId ?? selectedExecution}
        onChoose={onSelectExecution}
      />
    ) : null;
  };
  const alone = sole ? work[0] : undefined;
  if (alone) {
    const { name, suffix } = identity(alone);
    const execution = projection.executions[alone.executionId];
    const end = alone.finished ? alone.endMs : horizon;
    return (
      <section
        aria-label={t('workLog')}
        data-testid="run-record"
        className="@container/record min-w-0"
      >
        <div data-step-entry={alone.executionId} className="grid min-w-0 gap-3">
          <RunMix step={alone} waits={waits.get(alone.executionId) ?? []} end={end} failed={broke}>
            <button
              type="button"
              aria-pressed={selectedExecution === alone.executionId}
              data-snapshot-key={alone.executionId}
              className={cn(
                '-me-1.5 ml-auto inline-flex min-h-6 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm px-1.5 hover:bg-hover hover:text-foreground aria-pressed:bg-active',
                focusRing,
              )}
              onClick={() => onSelectExecution(alone.executionId)}
            >
              <span className="min-w-0 trim-truncate">{[name, ...suffix].join(' · ')}</span>
              <ChevronRight aria-hidden className="size-3 shrink-0" />
            </button>
            {stateShown || !execution ? null : (
              <span className="inline-flex items-center gap-2 tabular-nums">
                <PresenceLabel
                  presence={executionViewPresence(execution, projection)}
                  {...(past ? {} : { target: `execution:${alone.executionId}` as const })}
                />
                {span(end - alone.startMs)}
              </span>
            )}
          </RunMix>
          <div className="min-w-0">
            {filterBar}
            {notes(alone)}
            {advice(alone)}
            {turns(alone)}
          </div>
        </div>
      </section>
    );
  }
  const agent = (step: TraceStep) => {
    const execution = projection.executions[step.executionId];
    const { name, suffix } = identity(step);
    const presence = execution ? executionViewPresence(execution, projection) : null;
    const chosen = selectedExecution === step.executionId;
    const failed = step.calls.filter(broke).length;
    const holds = Boolean(step.calls.length || step.waits.length || step.repeatedWaitRequests);
    const open = only
      ? step.calls.some((call) => only.has(call))
      : (expanded[step.executionId] ??
        (failed > 0 || step.calls.some((call) => call.status === 'running')));
    const frame = { start: 0, extent: Math.max(1, horizon) };
    return (
      <div
        key={step.executionId}
        data-step-entry={step.executionId}
        style={
          {
            '--trace-ink': ink.get(step.executionId),
            marginInlineStart: `min(${step.depth * 1.125}rem, 18%)`,
          } as CSSProperties
        }
      >
        <div className="trace-ledger-row" data-selected={chosen || undefined}>
          <button
            className={cn('trace-ledger-main', focusRing)}
            type="button"
            data-snapshot-key={step.executionId}
            onClick={() => onSelectExecution(step.executionId)}
            aria-pressed={chosen}
            {...(step.error && step.status === 'failed'
              ? { 'aria-describedby': `${id}-${step.executionId}` }
              : {})}
          >
            <span className="trace-role-sign" aria-hidden="true" />
            <span className="grid min-w-0 flex-1 gap-0.5 py-1">
              <span
                className="truncate"
                style={{ fontVariationSettings: fontWeights.semibold }}
                title={step.label || name}
              >
                {step.label || name}
              </span>
              <span
                className="truncate text-caption text-muted-foreground"
                title={suffix.join(' · ')}
              >
                {[step.label ? name : null, ...suffix].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="grid shrink-0 justify-items-end gap-0.5 text-caption text-muted-foreground">
              {presence && compact ? (
                <SnapshotPresence
                  presence={presence}
                  runId={projection.runId}
                  executionId={step.executionId}
                  live={following}
                />
              ) : presence ? (
                <PresenceLabel
                  presence={presence}
                  {...(past ? {} : { target: `execution:${step.executionId}` as const })}
                />
              ) : step.status === 'waiting_children' ? (
                t('waitChildren')
              ) : step.status === 'waiting_message' ? (
                t('waitMessage')
              ) : null}
              <span className="flex items-center gap-1 tabular-nums">
                {failed ? (
                  <span className="text-destructive">
                    <CircleAlert aria-hidden="true" className="inline size-3" />{' '}
                    {t('failedCalls', { count: failed })}
                  </span>
                ) : null}
                {span((step.finished ? step.endMs : horizon) - step.startMs)}
              </span>
            </span>
            <span
              aria-hidden
              className="relative ms-2 hidden h-1.5 w-28 shrink-0 rounded-full bg-muted @min-[34rem]/record:block @min-[56rem]/record:w-72"
            >
              {step.spans.map((active) => (
                <i
                  key={active.startMs}
                  className="absolute inset-y-0 min-w-[3px] rounded-full"
                  style={{
                    ...traceGeometry(
                      active.startMs,
                      !step.finished && active === step.spans.at(-1) ? horizon : active.endMs,
                      frame,
                    ),
                    background: 'var(--trace-ink)',
                  }}
                />
              ))}
            </span>
          </button>
          <Button
            variant="ghost"
            size="icon"
            className={cn(!holds && 'invisible')}
            aria-label={t('expandCalls', { count: step.calls.length, name: step.label || name })}
            aria-expanded={open}
            onClick={() => setExpanded((held) => ({ ...held, [step.executionId]: !open }))}
          >
            <ChevronRight aria-hidden="true" className={cn(open && 'rotate-90')} />
          </Button>
        </div>
        {advice(step)}
        {step.status === 'failed' || open ? notes(step) : null}
        {open ? (
          <div
            className="ms-2 ps-1"
            onFocusCapture={() =>
              setExpanded((held) =>
                held[step.executionId] === true ? held : { ...held, [step.executionId]: true },
              )
            }
          >
            {turns(step)}
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <section
      aria-label={t('workLog')}
      data-testid="run-record"
      className="@container/record min-w-0"
    >
      {filterBar}
      <ul className="m-0 grid min-w-0 list-none gap-0.5 p-0">
        {tasks.map((attempts) => {
          const current = attempts.at(-1);
          return current ? (
            <li key={attempts[0]?.executionId} className="min-w-0">
              {agent(current)}
              {attempts.length > 1 ? (
                <details className="ml-2 text-caption">
                  <summary
                    className={cn(
                      'cursor-pointer rounded-lg py-1 text-muted-foreground',
                      focusRingOutside,
                    )}
                  >
                    {t('previousAttempts', { count: attempts.length - 1 })}
                  </summary>
                  {attempts.slice(0, -1).map(agent)}
                </details>
              ) : null}
            </li>
          ) : null;
        })}
      </ul>
    </section>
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

function workTasks(trace: RunTrace, projection: RunProjection) {
  const responders = new Set(
    Object.values(projection.questions)
      .filter((question) => question.delivery !== 'parent')
      .map((question) => question.taskId),
  );
  return [
    ...Map.groupBy(
      trace.steps.filter((step) => step.purpose !== 'advisor' && !responders.has(step.taskId)),
      (step) => step.taskId,
    ).values(),
  ];
}

function RunMix({
  step,
  waits,
  end,
  failed,
  children,
}: {
  step: TraceStep;
  waits: readonly ApprovalWait[];
  end: number;
  failed: (call: TraceCall) => boolean;
  children: ReactNode;
}) {
  const t = useTranslations('RunSummary');
  const span = useSpanText();
  const parts = timeMix(step, waits, end, failed);
  const totals = mixTotals(parts);
  const frame = { start: step.startMs, extent: Math.max(1, end - step.startMs) };
  return (
    <div data-testid="run-mix" className="grid min-w-0 gap-1">
      {parts.length ? (
        <div aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-muted">
          {parts.map((part) => (
            <i
              key={part.startMs}
              data-mix={part.kind}
              className={cn('absolute inset-y-0 min-w-0.5', INK[part.kind])}
              style={traceGeometry(part.startMs, part.endMs, frame) ?? undefined}
            />
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground">
        {(['model', 'tool', 'wait'] as const).map((kind) =>
          totals[kind] ? (
            <span key={kind} data-mix-total={kind} className="inline-flex items-center gap-1.5">
              <i aria-hidden className={cn('size-2 rounded-sm', INK[kind])} />
              {t(`mix.${kind}`)}
              <span className="text-foreground tabular-nums">{span(totals[kind])}</span>
            </span>
          ) : null,
        )}
        {children}
      </div>
    </div>
  );
}

const ROW =
  'grid w-full min-w-0 grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-1.5 rounded-lg px-2 py-1 text-left text-body @min-[28rem]/record:grid-cols-[1.25rem_minmax(0,1fr)_7rem_3.5rem] @min-[56rem]/record:grid-cols-[1.25rem_minmax(0,1fr)_minmax(12rem,32%)_4rem]';

function RecordTurns({
  step,
  waits,
  frame,
  horizon,
  targets,
  exits,
  actions,
  empty,
  broke,
  hasWords,
  only,
  said,
  selectedCall,
  onSelectCall,
  callDetail,
  following,
}: {
  step: TraceStep;
  waits: readonly ApprovalWait[];
  frame: TraceFrame;
  horizon: number;
  targets: ReadonlyMap<string, string>;
  exits: ReadonlyMap<string, number>;
  actions: ToolActions;
  empty: ReadonlySet<string>;
  broke: (call: TraceCall) => boolean;
  hasWords: (modelCallId: string) => boolean;
  only: ReadonlySet<TraceCall> | null;
  said: SaidText | undefined;
  selectedCall: TraceCall | null;
  onSelectCall: ((call: TraceCall) => void) | undefined;
  callDetail: ReactNode;
  following: boolean;
}) {
  const t = useTranslations('RunSummary');
  const processes = useTranslations('Processes');
  const span = useSpanText();
  const icons = useIcons();
  const callName = useTraceCallName();
  const workSummary = useWorkSummary();
  const callState = useTraceCallState();
  const started = new Set(step.calls.map((call) => call.callId));
  const bar = (from: number, to: number, kind: MixKind) => (
    <span
      aria-hidden
      className="relative hidden h-1.5 rounded-full bg-muted @min-[28rem]/record:block"
    >
      <i
        className={cn('absolute inset-y-0 min-w-[3px] rounded-full', INK[kind])}
        style={traceGeometry(from, to, frame) ?? undefined}
      />
    </span>
  );
  const waitRow = (wait: ApprovalWait) => {
    const target = started.has(wait.toolCallId) ? null : targets.get(wait.toolCallId);
    return (
      <div key={wait.approvalId} data-record-wait={wait.outcome ?? 'open'} className={ROW}>
        <Clock3 aria-hidden className="size-3.5 justify-self-center text-warning" />
        <span className="flex min-w-0 items-baseline gap-2 text-muted-foreground">
          <span className="shrink-0">{t('waitApproval')}</span>
          {target ? (
            <code className="min-w-0 truncate text-caption">{firstLine(target)}</code>
          ) : null}
          {wait.outcome ? (
            <span className="shrink-0 text-caption">{t(`approval.${wait.outcome}`)}</span>
          ) : null}
        </span>
        {bar(wait.startMs, wait.endMs ?? horizon, 'wait')}
        <span className="text-right text-caption text-muted-foreground tabular-nums">
          {span((wait.endMs ?? horizon) - wait.startMs)}
        </span>
      </div>
    );
  };
  const callRow = (call: TraceCall, asked = false) => {
    const model = call.kind === 'model';
    const target = model ? undefined : targets.get(call.callId);
    const label = callName(call, Boolean(target), actions.get(call.callId)?.action);
    const exit = exits.get(call.callId);
    const running = call.status === 'running' && following;
    const bad = broke(call);
    const state =
      call.status !== 'succeeded'
        ? callState(call.status)
        : exit
          ? processes('exitCode', { code: exit })
          : bad
            ? callState('failed')
            : empty.has(call.callId)
              ? t('noMatch')
              : null;
    const worked = workedSpan(call, waits, horizon);
    const duration = call.durationMs === null && !running ? null : span(worked.durationMs);
    const chosen = selectedCall === call;
    const Icon = icons[model ? 'brain' : (STEP_ICONS[call.name ?? ''] ?? 'dot')];
    const plain = (
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn('shrink-0 text-muted-foreground', running && 'shimmer-text')}>
          {label}
        </span>
        {target ? (
          <code className="min-w-0 truncate text-caption text-foreground">{firstLine(target)}</code>
        ) : null}
      </span>
    );
    return (
      <div key={`${call.kind}:${call.callId}`} data-trace-call={call.callId} className="min-w-0">
        <button
          type="button"
          data-snapshot-key={traceCallKey(call)}
          data-call-kind={call.kind}
          data-call-status={call.status}
          title={[label, target, state, duration].filter(Boolean).join(' · ')}
          {...(callDetail === undefined ? { 'aria-pressed': chosen } : { 'aria-expanded': chosen })}
          disabled={!onSelectCall}
          onClick={() => onSelectCall?.(call)}
          className={cn(ROW, rowClass, chosen && 'bg-active')}
        >
          <span
            className={cn(
              'inline-flex size-5 items-center justify-center self-start text-muted-foreground',
              bad && 'text-destructive',
            )}
          >
            {running ? (
              <AgentStatusIcon status="running" size={14} colored={false} />
            ) : (
              <Icon aria-hidden size={14} strokeWidth={1.5} />
            )}
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1">
              {asked && said ? said(call.callId, plain) : plain}
            </span>
            {state && !running ? (
              <span
                className={cn(
                  'shrink-0 text-caption',
                  bad ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {state}
              </span>
            ) : null}
          </span>
          {bar(worked.startMs, worked.endMs, model ? 'model' : bad ? 'failed' : 'tool')}
          <span className="text-right text-caption text-muted-foreground tabular-nums">
            {duration}
          </span>
        </button>
        {chosen && callDetail ? <div className="pt-1 pb-3 ps-8 pe-2">{callDetail}</div> : null}
      </div>
    );
  };
  const line = (key: string, startMs: number, body: ReactNode) => (
    <li
      key={key}
      data-record-turn=""
      className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-1 py-1"
    >
      <span className="pt-1.5 text-caption text-muted-foreground tabular-nums">
        {clockText(startMs - frame.start)}
      </span>
      <div className="min-w-0">{body}</div>
    </li>
  );
  const chosen = selectedCall?.callId ?? null;
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const quietCalls = ({ calls, startMs }: QuietCalls) => {
    const key = calls[0]?.callId ?? '';
    const tools = calls.filter((call) => call.kind === 'tool');
    const sole = tools.length === 1 ? tools[0] : undefined;
    const target = sole && targets.get(sole.callId);
    const work = tools.map((call) => ({
      name: call.name ?? '',
      action: actions.get(call.callId)?.action,
    }));
    const { icon, label } = workSummary(work);
    const Icon = icons[sole ? (STEP_ICONS[sole.name ?? ''] ?? 'dot') : icon];
    const endMs = Math.max(...calls.map((call) => call.endMs));
    const open = opened[key] ?? false;
    return line(
      key,
      startMs,
      <>
        <button
          type="button"
          data-record-group={calls.length}
          aria-expanded={open}
          onClick={() => {
            setOpened({ ...opened, [key]: !open });
            if (sole && !open && selectedCall !== sole) onSelectCall?.(sole);
          }}
          className={cn(ROW, rowClass)}
        >
          <span className="inline-flex size-5 items-center justify-center text-muted-foreground">
            <Icon aria-hidden size={14} strokeWidth={1.5} />
          </span>
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="min-w-0 truncate">
              {sole ? callName(sole, Boolean(target), work[0]?.action) : label}
            </span>
            {target ? (
              <code className="min-w-0 truncate text-caption text-foreground">
                {firstLine(target)}
              </code>
            ) : null}
            <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
          </span>
          <span
            aria-hidden
            className="relative hidden h-1.5 rounded-full bg-muted @min-[28rem]/record:block"
          >
            {timeMix({ calls }, [], horizon).map((part) => (
              <i
                key={part.startMs}
                className={cn('absolute inset-y-0 min-w-0.5', INK[part.kind])}
                style={traceGeometry(part.startMs, part.endMs, frame) ?? undefined}
              />
            ))}
          </span>
          <span className="text-right text-caption text-muted-foreground tabular-nums">
            {span(endMs - startMs)}
          </span>
        </button>
        {open ? <div className="ps-4">{calls.map((call) => callRow(call))}</div> : null}
      </>,
    );
  };
  const shown = only
    ? step.calls.filter((call) => only.has(call))
    : foldQuiet(
        recordTurns(step, waits),
        (call, asked) =>
          call.status === 'succeeded' &&
          !broke(call) &&
          (call.kind === 'tool' || !(asked && hasWords(call.callId))),
      );
  const [lastChosen, setLastChosen] = useState<string | null>(null);
  if (chosen !== lastChosen) {
    setLastChosen(chosen);
    const group = shown.flatMap((item) =>
      'calls' in item && item.calls.some((call) => call.callId === chosen) ? [item.calls] : [],
    )[0]?.[0];
    if (group) setOpened({ ...opened, [group.callId]: true });
  }
  return (
    <ol className="m-0 min-w-0 list-none divide-y divide-border p-0">
      {shown.map((item) =>
        'callId' in item
          ? line(item.callId, item.startMs, callRow(item, true))
          : 'calls' in item
            ? quietCalls(item)
            : line(
                item.model?.callId ?? `${item.startMs}`,
                item.startMs,
                <>
                  {item.model ? callRow(item.model, item.asked) : null}
                  {item.rows.map((row) => (row.kind === 'wait' ? waitRow(row) : callRow(row)))}
                </>,
              ),
      )}
    </ol>
  );
}

const firstLine = (text: string) => text.split('\n')[0]?.trim();
