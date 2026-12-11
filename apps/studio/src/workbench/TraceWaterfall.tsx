import { type CorralDefinition, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import {
  type RunTrace,
  type TraceCall,
  type TraceStep,
  type TraceTiming,
  useAgentName,
} from '@corral/react';
import { Button, cn, focusRing, useNow } from '@corral/react/components';
import { GitBranch, Maximize2, Pause, Play, ScanEye } from '@corral/react/icons';
import { type CSSProperties, type ReactNode, useCallback, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { TraceFlow, useTraceReducedMotion } from './TraceFlow.tsx';
import { useTraceCallState } from './trace-call-text.ts';
import { clockText, useSpanText } from './trace-clock.ts';
import { traceRoleTones } from './trace-role.ts';

const WINDOW = 15_000;
const LIVE_EDGE = 0.965;
const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400].map(
  (s) => s * 1000,
);
const waits = {
  waiting_children: 'waitChildren',
  waiting_message: 'waitMessage',
  waiting_approval: 'waitApproval',
  paused: 'waitPaused',
} as const;

interface Frame {
  start: number;
  extent: number;
}
const pct = (ms: number, frame: Frame) => ((ms - frame.start) / frame.extent) * 100;

function geometry(from: number, to: number, frame: Frame) {
  const start = Math.max(0, pct(from, frame));
  const end = Math.min(100, pct(to, frame));
  if (start > 100 || end < 0 || end < start) return null;
  return { left: `${start}%`, width: `${end - start}%` };
}

export function traceWorkPieces(step: TraceStep) {
  const blocks: { startMs: number; endMs: number; liveEdge: boolean; call: TraceCall }[] = [];
  const last = step.spans.at(-1);
  for (const span of step.spans) {
    for (const call of step.calls) {
      const startMs = Math.max(call.startMs, span.startMs);
      const endMs = Math.min(call.endMs, span.endMs);
      if (endMs < startMs || (endMs === startMs && call.endMs !== call.startMs)) continue;
      const liveEdge =
        call.status === 'running' &&
        span === last &&
        !step.finished &&
        step.status !== 'waiting_children';
      blocks.push({ startMs, endMs, liveEdge, call });
    }
  }
  return blocks.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

function useWidePlot() {
  const [width, setWidth] = useState(0);
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const read = () => setWidth(node.clientWidth);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  return { wide: width >= 512, width, ref };
}

export function TraceWaterfall({
  trace,
  projection,
  timing,
  definition,
  replayAt,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
  actions,
  notice,
  children,
}: {
  trace: RunTrace;
  projection: RunProjection;
  timing: TraceTiming;
  definition: CorralDefinition;
  replayAt: number | undefined;
  selectedExecution: string | undefined;
  selectedCall: TraceCall | null;
  onSelectExecution: (id: string) => void;
  onSelectCall: ((call: TraceCall) => void) | undefined;
  actions: ReactNode;
  notice: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('RunSummary');
  const run = useTranslations('Run');
  const nameOf = useAgentName(definition);
  const spanText = useSpanText();
  const callState = useTraceCallState();
  const headingId = useId();
  const { wide, width: plotWidth, ref } = useWidePlot();
  const reduced = useTraceReducedMotion();
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [overview, setOverview] = useState(false);
  const [openedAt] = useState(() => trace.endMs);
  const following =
    replayAt === undefined &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused' &&
    projection.status !== 'awaiting_user';
  const moving = following && !reduced && pausedAt === null;
  const now = useNow(240, moving);
  const horizon = Math.max(
    trace.endMs,
    (replayAt ?? (moving ? now : following && !reduced ? pausedAt : null) ?? trace.originMs) -
      trace.originMs,
  );
  const camera = following && wide && !overview;
  const windowMs = Math.min(WINDOW, Math.max(5000, horizon * 1.08));
  const frame = {
    start: camera ? horizon - windowMs : 0,
    extent: camera
      ? windowMs / LIVE_EDGE
      : Math.max(1, following ? Math.max(6000, horizon / LIVE_EDGE) : horizon / 0.98),
  };
  const percentNow = `${pct(horizon, frame)}%`;
  const controls = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return;
      return () => {
        const doc = node.ownerDocument;
        if (doc.activeElement !== node) return;
        const heading = doc.getElementById(headingId);
        queueMicrotask(() => {
          if (!node.isConnected && heading?.isConnected && doc.activeElement === doc.body)
            heading.focus({ preventScroll: true });
        });
      };
    },
    [headingId],
  );
  const activeCount = trace.steps.filter((s) => s.status === 'active' && !s.finished).length;
  const role = useMemo(() => traceRoleTones(definition), [definition]);
  const colors = useMemo(
    () => new Map(trace.steps.map((s) => [s.executionId, role(s.nodeId)])),
    [trace.steps, role],
  );
  const pieces = useMemo(
    () => new Map(trace.steps.map((s) => [s.executionId, traceWorkPieces(s)])),
    [trace.steps],
  );
  const relations = useMemo(() => {
    const names = new Map(trace.steps.map((s) => [s.executionId, s.label || nameOf(s.nodeId)]));
    const map = new Map<string, { parent?: string; children: Set<string> }>();
    for (const edge of timing.edges) {
      const name = names.get(edge.from);
      if (!name) continue;
      const row = map.get(edge.to) ?? { children: new Set<string>() };
      if (edge.kind === 'fork') row.parent = name;
      else row.children.add(name);
      map.set(edge.to, row);
    }
    return map;
  }, [timing, trace.steps, nameOf]);
  const tick = TICKS.find((i) => frame.extent / i <= (wide ? 6 : 4)) ?? Math.ceil(frame.extent / 4);
  const relativeStep = windowMs <= 6500 ? 1000 : windowMs <= 11000 ? 2000 : 5000;
  const ticks = camera
    ? Array.from({ length: Math.floor(windowMs / relativeStep) }, (_, i) => (i + 1) * relativeStep)
        .reverse()
        .map((ago) => ({
          at: horizon - ago,
          label: `−${spanText(ago).replace(/\.0(?=[^\d]|$)/, '')}`,
        }))
    : Array.from({ length: Math.min(8, 1 + Math.floor(horizon / tick)) }, (_, i) => ({
        at: i * tick,
        label: clockText(i * tick),
      }));
  return (
    <section
      data-testid="trace-steps"
      aria-labelledby={headingId}
      className="min-w-0"
      data-trace-motion={moving}
      data-trace-camera={camera ? 'follow' : 'overview'}
    >
      <header className="trace-run-toolbar">
        <h3
          id={headingId}
          tabIndex={-1}
          className={cn('inline-flex items-center gap-2 rounded-sm', focusRing)}
        >
          <GitBranch className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {t('activity')}
        </h3>
        {following && activeCount > 0 ? (
          <span className="trace-active-counter">
            <i aria-hidden="true" />
            {t('liveCount', { count: activeCount })}
          </span>
        ) : null}
        {timing.critical ? (
          <span
            data-trace-critical-path
            className="trace-critical-summary"
            title={t('criticalPath', { duration: spanText(timing.critical.durationMs) })}
          >
            {t('criticalPath', { duration: spanText(timing.critical.durationMs) })}
          </span>
        ) : null}
        {notice}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {following && wide ? (
            <Button
              variant="ghost"
              size="icon-compact"
              aria-pressed={overview}
              ref={controls}
              aria-label={t(overview ? 'followLive' : 'showOverview')}
              title={t(overview ? 'followLive' : 'showOverview')}
              onClick={() => setOverview((v) => !v)}
            >
              {overview ? <ScanEye /> : <Maximize2 />}
            </Button>
          ) : null}
          {following && !reduced ? (
            <Button
              variant="ghost"
              size="icon-compact"
              data-trace-motion-control=""
              ref={controls}
              aria-label={t(pausedAt === null ? 'motionPause' : 'motionResume')}
              title={t(pausedAt === null ? 'motionPause' : 'motionResume')}
              onClick={() => setPausedAt(pausedAt === null ? now : null)}
            >
              {pausedAt === null ? <Pause /> : <Play />}
            </Button>
          ) : null}
          {actions}
        </div>
      </header>
      <div className="trace-plot" ref={ref}>
        <div className="trace-time-ruler" aria-hidden="true">
          {ticks.map(({ at, label }) => (
            <span key={label} className="trace-time-tick" style={{ left: `${pct(at, frame)}%` }}>
              {label}
            </span>
          ))}
          {following ? (
            <span
              data-trace-now={moving ? '' : undefined}
              data-trace-cursor={moving ? 'now' : pausedAt !== null ? 'paused' : 'record'}
              className="trace-now-label"
              style={{ left: percentNow }}
            >
              {t(moving ? 'now' : pausedAt !== null ? 'motionPaused' : 'latestEvent')}
            </span>
          ) : null}
        </div>
        <div data-trace-board="" className="trace-plot-board">
          <div className="trace-grid-lines" aria-hidden="true">
            {ticks.map(({ at, label }) => (
              <i key={label} style={{ left: `${pct(at, frame)}%` }} />
            ))}
          </div>
          <ul aria-label={t('steps')} className="trace-lanes">
            {trace.steps.map((step) => {
              const agent = nameOf(step.nodeId),
                selected = selectedExecution === step.executionId;
              const active = moving && !step.finished && step.status === 'active';
              const end = step.finished ? step.endMs : horizon;
              const roleStart = Math.max(0, Math.min(100, pct(step.startMs, frame)));
              const line = geometry(step.startMs, end, frame);
              const actual = pieces.get(step.executionId) ?? [];
              const labelFor = (call: TraceCall) =>
                call.kind === 'model' && step.label
                  ? step.label
                  : call.kind === 'tool'
                    ? (call.name ?? t('toolCall'))
                    : t('modelRequest');
              const shownLabels = new Set<string>();
              let lastCaption: string | null = null;
              for (const a of actual) {
                const text = labelFor(a.call);
                const visibleMs = Math.max(
                  0,
                  Math.min(frame.start + frame.extent, a.liveEdge ? horizon : a.endMs) -
                    Math.max(frame.start, a.startMs),
                );
                if (text !== lastCaption && (visibleMs / frame.extent) * plotWidth >= 66) {
                  shownLabels.add(`${a.call.kind}:${a.call.callId}:${a.startMs}`);
                  lastCaption = text;
                }
              }
              const rel = relations.get(step.executionId);
              const round = step.iterationId
                ? projection.iterations[step.iterationId]?.no
                : undefined;
              const description = [
                agent,
                step.label,
                round ? run('round', { no: round }) : null,
                step.attemptNo > 1 ? run('attempt', { no: step.attemptNo }) : null,
              ]
                .filter(Boolean)
                .join(' · ');
              const liveSpan = step.spans.at(-1);
              return (
                <li
                  key={step.executionId}
                  data-trace-step={step.executionId}
                  data-trace-arrival={
                    step.startMs > openedAt && !step.finished && step.status !== 'waiting_approval'
                      ? ''
                      : undefined
                  }
                  className="trace-lane"
                  style={{ '--trace-ink': colors.get(step.executionId) } as CSSProperties}
                >
                  <button
                    type="button"
                    className={cn('trace-role-label', focusRing)}
                    style={{ left: `clamp(0%, ${roleStart}%, max(0px, 100% - 10rem))` }}
                    onClick={() => onSelectExecution(step.executionId)}
                    aria-pressed={selected}
                    title={description}
                  >
                    <span className="trace-role-sign" aria-hidden="true" />
                    <span className="truncate">{agent}</span>
                    {step.label ? (
                      <span aria-hidden="true" className="trace-mobile-task">
                        {step.label}
                      </span>
                    ) : null}
                    {step.failedCalls || step.status === 'failed' ? (
                      <span className="trace-row-alert" aria-hidden="true">
                        !
                      </span>
                    ) : null}
                    <span className="sr-only">
                      {step.label ? ` · ${step.label}` : ''}{' '}
                      {timing.critical?.executionIds.includes(step.executionId)
                        ? t('onCriticalPath')
                        : null}
                    </span>
                  </button>
                  <div data-trace-anchor={step.executionId} className="trace-lane-track">
                    {line ? (
                      <span className="trace-lifeline" aria-hidden="true" style={line} />
                    ) : null}
                    {step.spans.map((s, i) => {
                      const to =
                        s === liveSpan && !step.finished && step.status !== 'waiting_children'
                          ? end
                          : s.endMs;
                      const geo = geometry(s.startMs, to, frame);
                      if (!geo) return null;
                      const hasCall = actual.some(
                        (a) => a.startMs <= to && (a.liveEdge ? horizon : a.endMs) >= s.startMs,
                      );
                      return (
                        <button
                          key={s.startMs}
                          type="button"
                          data-trace-span=""
                          data-trace-active={active && s === liveSpan ? '' : undefined}
                          data-failed={step.status === 'failed' || undefined}
                          className={cn('trace-block trace-work', focusRing)}
                          style={geo}
                          title={description}
                          aria-label={description}
                          aria-pressed={selected}
                          onClick={() => onSelectExecution(step.executionId)}
                        >
                          {!hasCall ? (
                            <span>
                              {i > 0 && rel?.children.size ? t('resumedWork') : step.label}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                    {actual.map(({ startMs, endMs, liveEdge, call }) => {
                      const geo = geometry(startMs, liveEdge ? horizon : endMs, frame);
                      if (!geo) return null;
                      const callName =
                        call.kind === 'tool' ? (call.name ?? t('toolCall')) : t('modelRequest');
                      const caption = labelFor(call);
                      const callLabel = [
                        description,
                        callName,
                        callState(call.status),
                        call.durationMs === null ? null : spanText(call.durationMs),
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <button
                          key={`${call.kind}:${call.callId}:${startMs}`}
                          data-call-kind={call.kind}
                          className={cn('trace-call-block', focusRing)}
                          type="button"
                          style={
                            liveEdge
                              ? {
                                  left: geo.left,
                                  right: `${100 - Math.min(100, pct(horizon, frame))}%`,
                                }
                              : geo
                          }
                          title={callLabel}
                          data-call-status={call.status}
                          data-failed={call.failed || undefined}
                          aria-label={callLabel}
                          aria-pressed={selectedCall === call}
                          onClick={() =>
                            onSelectCall ? onSelectCall(call) : onSelectExecution(step.executionId)
                          }
                        >
                          {shownLabels.has(`${call.kind}:${call.callId}:${startMs}`) ? (
                            <span className="trace-piece-caption">{caption}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  <span className="sr-only" data-trace-waits>
                    {step.waits
                      .map((w) =>
                        t('waitDuration', {
                          reason: t(waits[w.status]),
                          duration: spanText(w.durationMs),
                        }),
                      )
                      .join(' · ')}{' '}
                    {step.repeatedWaitRequests
                      ? t('repeatedWaits', { count: step.repeatedWaitRequests })
                      : null}{' '}
                    {step.error}
                  </span>
                  {rel ? (
                    <span className="trace-relation">
                      {[
                        rel.parent ? t('delegatedBy', { name: rel.parent }) : null,
                        rel.children.size
                          ? t('joinedFrom', { names: [...rel.children].join(', ') })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {timing.edges.length ? (
            <TraceFlow
              edges={timing.edges}
              rowIds={trace.steps.map((s) => s.executionId).join('\0')}
              colors={colors}
              origin={trace.originMs + frame.start}
              extent={frame.extent}
            />
          ) : null}
          {following ? (
            <span aria-hidden="true" className="trace-now-rule" style={{ left: percentNow }} />
          ) : null}
        </div>
      </div>
      {children}
    </section>
  );
}
