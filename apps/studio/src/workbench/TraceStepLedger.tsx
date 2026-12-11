import type { CorralDefinition } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { type RunTrace, type TraceCall, useAgentName } from '@corral/react';
import { Button, cn, focusRing, fontWeights } from '@corral/react/components';
import { ChevronRight, CircleAlert } from '@corral/react/icons';
import { type CSSProperties, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useTraceCallState } from './trace-call-text.ts';
import { useSpanText } from './trace-clock.ts';
import { traceRoleTones } from './trace-role.ts';

export function TraceStepLedger({
  trace,
  projection,
  definition,
  selectedExecution,
  selectedCall,
  onSelectExecution,
  onSelectCall,
}: {
  trace: RunTrace;
  projection: RunProjection;
  definition: CorralDefinition;
  selectedExecution: string | undefined;
  selectedCall: TraceCall | null;
  onSelectExecution: (id: string) => void;
  onSelectCall: ((call: TraceCall) => void) | undefined;
}) {
  const t = useTranslations('RunSummary');
  const verdict = useTranslations('RunVerdict');
  const run = useTranslations('Run');
  const state = useTranslations('Presence.state');
  const span = useSpanText();
  const callState = useTraceCallState();
  const nameOf = useAgentName(definition);
  const ink = traceRoleTones(definition);
  const heading = useId();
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
          {trace.steps.length}
        </span>
      </h3>
      <ul>
        {trace.steps.map((step) => {
          const name = nameOf(step.nodeId);
          const chosen = selectedExecution === step.executionId;
          const open =
            expanded[step.executionId] ??
            (step.failedCalls > 0 || step.calls.some((call) => call.status === 'running'));
          const round = step.iterationId ? projection.iterations[step.iterationId]?.no : null;
          const failed = step.failedCalls > 0 || step.status === 'failed';
          const suffix = [
            round ? run('round', { no: round }) : null,
            step.attemptNo > 1 ? run('attempt', { no: step.attemptNo }) : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li
              key={step.executionId}
              data-step-entry={step.executionId}
              style={{ '--trace-ink': ink(step.nodeId) } as CSSProperties}
            >
              <div className="trace-ledger-row" data-selected={chosen || undefined}>
                <button
                  className={cn('trace-ledger-main', focusRing)}
                  type="button"
                  onClick={() => onSelectExecution(step.executionId)}
                  aria-pressed={chosen}
                >
                  <span className="trace-role-sign" aria-hidden="true" />
                  <span
                    className="min-w-0 truncate"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                    title={step.label || name}
                  >
                    {step.label || name}
                  </span>
                  <span
                    className="min-w-0 truncate text-caption text-muted-foreground"
                    title={[step.label ? name : null, suffix].filter(Boolean).join(' · ')}
                  >
                    {[step.label ? name : null, suffix].filter(Boolean).join(' · ')}
                  </span>
                  <span
                    className={cn(
                      'ml-auto shrink-0 text-caption tabular-nums',
                      failed ? 'text-danger' : 'text-muted-foreground',
                    )}
                  >
                    {failed ? (
                      <>
                        <CircleAlert aria-hidden="true" className="inline size-3" />{' '}
                        {step.failedCalls
                          ? t('failedCalls', { count: step.failedCalls })
                          : state('failed')}
                      </>
                    ) : step.status === 'cancelled' ? (
                      state('cancelled')
                    ) : step.finished ? (
                      span(step.endMs - step.startMs)
                    ) : step.status === 'waiting_children' ? (
                      t('waitChildren')
                    ) : step.status === 'waiting_message' ? (
                      t('waitMessage')
                    ) : (
                      state(
                        step.status === 'waiting_approval'
                          ? 'awaiting_user'
                          : step.status === 'paused'
                            ? 'paused'
                            : step.status === 'queued' || step.status === 'ready'
                              ? 'starting'
                              : step.status === 'pausing'
                                ? 'pausing'
                                : step.status === 'cancelling'
                                  ? 'cancelling'
                                  : 'working',
                      )
                    )}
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
                        <span className="truncate">
                          {call.kind === 'tool' ? (call.name ?? t('toolCall')) : t('modelRequest')}
                        </span>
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
