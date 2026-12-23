import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';
import {
  executionViewPresence,
  observedAgentModels,
  type Presence,
  type RunTrace,
  type TraceCall,
  useAgentName,
  useModelDisplayName,
  useRunDisplayPast,
} from '@corral/react';
import {
  Button,
  cn,
  focusRing,
  fontWeights,
  PresenceLabel,
  useNow,
} from '@corral/react/components';
import { ChevronRight, CircleAlert } from '@corral/react/icons';
import { type CSSProperties, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import {
  consultationsByCaller,
  type PreviewQuestion,
  TraceConsultations,
} from './TraceConsultations.tsx';
import { useTraceReducedMotion } from './TraceFlow.tsx';
import { useTraceCallName, useTraceCallState } from './trace-call-text.ts';
import { useSpanText } from './trace-clock.ts';
import { traceColors } from './trace-colors.ts';

export function TraceStepLedger({
  previewQuestion,
  trace,
  projection,
  snapshot,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
  shown = null,
}: {
  trace: RunTrace;
  previewQuestion: PreviewQuestion;
  projection: RunProjection;
  snapshot: RunSnapshot;
  selectedExecution: string | undefined;
  selectedCall: TraceCall | null;
  onSelectExecution: (id: string) => void;
  onSelectCall: ((call: TraceCall) => void) | undefined;
  shown?: Presence | null;
}) {
  const t = useTranslations('RunSummary');
  const verdict = useTranslations('RunVerdict');
  const run = useTranslations('Run');
  const span = useSpanText();
  const callState = useTraceCallState();
  const nameCall = useTraceCallName();
  const nameOf = useAgentName(snapshot);
  const modelName = useModelDisplayName();
  const ink = traceColors(projection.executionOrder);
  const heading = useId();
  const past = useRunDisplayPast();
  const reduced = useTraceReducedMotion();
  const following =
    !past &&
    !reduced &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    projection.status !== 'paused';
  const now = useNow(1000, following);
  const horizon = Math.max(trace.endMs, following ? now - trace.originMs : 0);
  const consultations = consultationsByCaller(trace.steps, projection);
  const work = trace.steps.filter((step) => step.purpose !== 'advisor');
  const sole = shown && work.length === 1;
  const runMs = projection.startedAt
    ? (projection.endedAt ? Date.parse(projection.endedAt) - trace.originMs : horizon) -
      (Date.parse(projection.startedAt) - trace.originMs)
    : null;
  const waitName = {
    waiting_children: 'waitChildren',
    waiting_message: 'waitMessage',
    waiting_approval: 'waitApproval',
    paused: 'waitPaused',
  } as const;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const reveal =
    selectedCall &&
    JSON.stringify([selectedCall.executionId, selectedCall.kind, selectedCall.callId]);
  const [lastReveal, setLastReveal] = useState<string | null>(null);
  if (reveal !== lastReveal) {
    setLastReveal(reveal);
    if (selectedCall && expanded[selectedCall.executionId] !== true)
      setExpanded({ ...expanded, [selectedCall.executionId]: true });
  }
  return (
    <section aria-labelledby={heading} data-testid="trace-ledger" className="min-w-0">
      <h3 id={heading} className="trace-section-heading">
        {verdict('runSteps')}{' '}
        <span
          className="tabular-nums text-muted-foreground"
          style={{ fontVariationSettings: fontWeights.normal }}
        >
          {work.length}
        </span>
      </h3>
      <ul>
        {work.map((step) => {
          const execution = projection.executions[step.executionId];
          const name = nameOf(step.purpose, execution?.name);
          const advice = consultations.get(step.executionId);
          const models = observedAgentModels(projection, [step.executionId], modelName).map(
            (model) => model.name,
          );
          const presence = execution ? executionViewPresence(execution, projection) : null;
          const stepMs = (step.finished ? step.endMs : horizon) - step.startMs;
          const elapsed =
            sole && runMs !== null && Math.abs(runMs - stepMs) < 1000 ? null : span(stepMs);
          const repeated =
            sole && presence?.kind === shown.kind && presence.detailKey === shown.detailKey;
          const chosen = selectedExecution === step.executionId;
          const open =
            expanded[step.executionId] ??
            (step.failedCalls > 0 || step.calls.some((call) => call.status === 'running'));
          const round = projection.round;
          const failed = step.failedCalls > 0 || step.status === 'failed';
          const suffix = [
            ...models,
            round > 1 ? run('round', { no: round }) : null,
            step.attemptNo > 1 ? run('attempt', { no: step.attemptNo }) : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li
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
                  onClick={() => onSelectExecution(step.executionId)}
                  aria-pressed={chosen}
                >
                  <span className="trace-role-sign" aria-hidden="true" />
                  <span className="grid min-w-0 gap-0.5 py-1">
                    <span
                      className="truncate"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                      title={step.label || name}
                    >
                      {step.label || name}
                    </span>
                    <span className="truncate text-caption text-muted-foreground" title={suffix}>
                      {[step.label ? name : null, suffix].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="ml-auto grid min-w-0 justify-items-end gap-0.5 text-caption text-muted-foreground">
                    {presence && repeated ? (
                      <PresenceMark presence={presence} />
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
                    <span className="flex max-w-full items-center gap-1 tabular-nums">
                      {failed && step.failedCalls ? (
                        <span className="truncate text-danger">
                          <CircleAlert aria-hidden="true" className="inline size-3" />{' '}
                          {t('failedCalls', { count: step.failedCalls })}
                        </span>
                      ) : null}
                      {elapsed}
                    </span>
                  </span>
                </button>
                {(onSelectCall && step.calls.length) ||
                step.waits.length ||
                step.repeatedWaitRequests ? (
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t('expandCalls', { count: step.calls.length, name })}
                    aria-expanded={open}
                    onClick={() => setExpanded((p) => ({ ...p, [step.executionId]: !open }))}
                  >
                    <ChevronRight aria-hidden="true" className={cn(open && 'rotate-90')} />
                  </Button>
                ) : null}
              </div>
              {advice ? (
                <TraceConsultations
                  previewQuestion={previewQuestion}
                  steps={advice}
                  projection={projection}
                  selected={selectedCall?.executionId ?? selectedExecution}
                  onChoose={onSelectExecution}
                />
              ) : null}
              {step.error && step.status === 'failed' ? (
                <p className="px-3 pb-1 text-caption text-danger wrap-anywhere">{step.error}</p>
              ) : null}
              {open && (step.waits.length > 0 || step.repeatedWaitRequests > 0) ? (
                <p className="px-3 pb-1 text-caption text-muted-foreground">
                  {[
                    ...step.waits.map((w) =>
                      t('waitDuration', {
                        reason: t(waitName[w.status]),
                        duration: span(w.durationMs),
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
              {open && onSelectCall && step.calls.length ? (
                <ul
                  aria-label={t('expandCalls', { count: step.calls.length, name })}
                  className="trace-call-list"
                  onFocusCapture={() => {
                    setExpanded((current) =>
                      current[step.executionId] === true
                        ? current
                        : { ...current, [step.executionId]: true },
                    );
                  }}
                >
                  {step.calls.map((call) => (
                    <li
                      key={`${call.kind}:${call.callId}`}
                      data-trace-call={call.callId}
                      data-call-status={call.status}
                    >
                      <button
                        type="button"
                        className={cn(
                          'trace-ledger-main trace-ledger-call',
                          focusRing,
                          call.failed && 'text-danger',
                        )}
                        onClick={() => onSelectCall(call)}
                        aria-pressed={selectedCall === call}
                      >
                        <span className="truncate">{nameCall(call)}</span>
                        <span className="ml-auto shrink-0 text-caption tabular-nums">
                          {[
                            call.status !== 'succeeded' || call.durationMs === null
                              ? callState(call.status)
                              : null,
                            call.durationMs === null ? null : span(call.durationMs),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
