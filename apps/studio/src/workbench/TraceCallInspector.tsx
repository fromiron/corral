import type { RunEvent } from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';
import { type RunTrace, type TraceCall, useAgentName } from '@corral/react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  cn,
  FailureNotice,
  fontWeights,
} from '@corral/react/components';
import { Ban, Check, CircleAlert, CircleHelp, Clock3 } from '@corral/react/icons';
import { type ReactNode, useMemo } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useTraceCallState } from './trace-call-text.ts';
import { clockText, useSpanText } from './trace-clock.ts';
import { traceColors } from './trace-colors.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

interface EvidenceAction {
  name: string;
  open: (trigger: HTMLButtonElement) => void;
  anchor?: (button: HTMLButtonElement | null) => void;
  files?: ReactNode;
}
interface CallOutput {
  readable: boolean;
  text?: string;
  open: () => void;
}

export function traceOutputRef(projection: RunProjection | null, call: TraceCall | null) {
  if (!projection || !call) return null;
  if (call.kind === 'tool') {
    const tool = projection.toolCalls[call.callId];
    return tool?.executionId === call.executionId ? (tool.resultRef ?? null) : null;
  }
  const model = projection.modelCalls[call.callId];
  return model?.executionId === call.executionId ? (model.responseRef ?? null) : null;
}

export function traceProgressRef(projection: RunProjection | null, call: TraceCall | null) {
  if (!projection || call?.kind !== 'model') return null;
  const model = projection.modelCalls[call.callId];
  return model?.executionId === call.executionId ? (model.progressRef ?? null) : null;
}

const recordedText = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2);

function positionTime(ms: number) {
  const elapsed = Math.max(0, Math.round(ms));
  const fraction = elapsed % 1000;
  const whole = clockText(elapsed);
  return fraction ? `${whole}.${String(fraction).padStart(3, '0')}` : whole;
}

function outputNote(call: TraceCall, output: CallOutput | null) {
  if (
    !output?.readable ||
    !output.text ||
    call.kind !== 'tool' ||
    (call.name !== 'run_command' && call.name !== 'run_check')
  )
    return null;
  try {
    const report = JSON.parse(output.text);
    if (report?.output?.truncated === true) return 'outputTruncated';
    if (call.name === 'run_command' && report?.operationId && !Object.hasOwn(report, 'output'))
      return 'outputSuppressed';
  } catch {
    return null;
  }
  return null;
}

function Excerpt({ text }: { text: string }) {
  const limit = 600;
  return (
    <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted px-3 py-2 font-mono text-caption text-foreground">
      {text.length > limit ? `${text.slice(0, limit)}…` : text}
    </pre>
  );
}

function Fact({ name, value }: { name: string; value: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      <dt className="text-caption text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere text-body tabular-nums" style={semibold}>
        {value}
      </dd>
    </div>
  );
}

export function TraceCallInspector({
  call,
  trace,
  onSteer,
  projection,
  events,
  snapshot,
  onOpenExecution,
  onOpenRecord,
  output,
  progressText,
  changes,
}: {
  call: TraceCall;
  trace: RunTrace | null;
  onSteer?: (() => void) | undefined;
  projection: RunProjection;
  events: readonly RunEvent[];
  snapshot: RunSnapshot;
  onOpenExecution: () => void;
  onOpenRecord: (() => void) | undefined;
  output: CallOutput | null;
  progressText?: string | undefined;
  changes: EvidenceAction | null;
}) {
  const t = useTranslations('RunSummary');
  const m = useTranslations('RunMonitor');
  const artifact = useTranslations('Artifact');
  const outputLink = useTranslations('Composer.workPlace');
  const tools = useTranslations('Transcript.tools');
  const note = outputNote(call, output);
  const callState = useTraceCallState();
  const nameOf = useAgentName(snapshot);
  const spanText = useSpanText();
  const format = useFormatter();
  const execution = projection.executions[call.executionId];
  const colorOf = useMemo(
    () => traceColors(projection.executionOrder),
    [projection.executionOrder],
  );
  const color = execution ? colorOf.get(execution.executionId) : undefined;
  const nodeName = execution ? nameOf(execution.purpose, execution.name) : null;
  const task = execution ? projection.tasks[execution.taskId]?.label : null;
  const args =
    call.kind === 'tool'
      ? events.find(
          (event): event is Extract<RunEvent, { type: 'tool.requested' }> =>
            event.type === 'tool.requested' &&
            event.payload.toolCallId === call.callId &&
            event.payload.executionId === call.executionId,
        )?.payload.validatedArgs
      : undefined;
  const model = call.kind === 'model' ? projection.modelCalls[call.callId] : undefined;
  const reported =
    model?.executionId === call.executionId && model.certainty === 'reported' ? model.usage : null;
  const showTokens = (value: number | null | undefined) =>
    value == null ? t('notReported') : format.number(value);
  const end = trace?.endMs ?? 0;
  const started = positionTime(call.startMs);
  const finished = positionTime(call.endMs);
  const status = call.status;
  const tool = call.kind === 'tool' ? projection.toolCalls[call.callId] : null;
  const diagnostic =
    tool?.executionId === call.executionId && (tool.reason || tool.errorCode) ? tool : null;
  const StatusIcon = {
    succeeded: Check,
    interrupted: Ban,
    cancelled: Ban,
    failed: CircleAlert,
    running: Clock3,
    unknown: CircleHelp,
  }[status];
  return (
    <section
      data-testid="trace-call"
      data-trace-call-detail={call.callId}
      data-call-status={status}
      className="grid min-w-0 gap-4"
    >
      <div className="grid min-w-0 gap-1">
        <div className="flex items-start justify-between gap-2 text-caption">
          <span className="inline-flex min-w-0 items-center gap-2 text-muted-foreground">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-sm"
              style={{ backgroundColor: color }}
            />
            <span className="break-words">{nodeName}</span>
          </span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1',
              status === 'failed' ? 'text-danger' : 'text-muted-foreground',
            )}
          >
            <StatusIcon className="size-3" aria-hidden="true" />
            {callState(status)}
          </span>
        </div>
        {task && task !== nodeName ? (
          <p className="pl-4 text-caption text-muted-foreground">{task}</p>
        ) : null}
      </div>
      {status === 'failed' ? (
        diagnostic ? (
          <FailureNotice code={diagnostic.errorCode} message={diagnostic.reason ?? ''} />
        ) : (
          <p className="text-caption text-muted-foreground">{t('call.noFailureReason')}</p>
        )
      ) : null}
      <dl className="grid grid-cols-2 gap-3">
        <Fact
          name={t('call.duration')}
          value={
            call.durationMs === null
              ? status === 'running'
                ? callState(status)
                : t('notRecorded')
              : spanText(call.durationMs)
          }
        />
        <Fact name={t('call.started')} value={started} />
      </dl>
      {trace && end > 0 && trace.steps.some((step) => step.executionId === call.executionId) ? (
        <figure data-trace-position className="grid gap-2">
          <figcaption className="flex justify-between gap-2 text-caption text-muted-foreground">
            <span>{t('call.position')}</span>
            <span className="tabular-nums">
              {call.durationMs === null || started === finished
                ? started
                : `${started} – ${finished}`}
            </span>
          </figcaption>
          <div aria-hidden="true" className="max-h-36 space-y-1.5 overflow-y-auto px-px py-1">
            {trace.steps.map((step) => (
              <div key={step.executionId} className="flex h-2 items-center gap-2">
                <span
                  className="size-1.5 shrink-0 rounded-sm"
                  style={{ backgroundColor: colorOf.get(step.executionId) }}
                />
                <div className="relative h-1 min-w-0 flex-1 rounded-sm bg-muted">
                  {step.calls.map((item) => {
                    const selected =
                      item.callId === call.callId &&
                      item.kind === call.kind &&
                      step.executionId === call.executionId;
                    return (
                      <span
                        key={`${item.kind}:${item.callId}`}
                        className={cn(
                          'absolute top-1/2 min-w-px -translate-y-1/2 rounded-sm',
                          selected ? 'z-1 h-2 ring-1 ring-foreground' : 'h-1 opacity-40',
                        )}
                        style={{
                          left: `${100 * Math.min(1, Math.max(0, item.startMs / end))}%`,
                          width: `${100 * Math.min(1, Math.max(0, item.endMs - item.startMs) / end)}%`,
                          backgroundColor: colorOf.get(step.executionId),
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </figure>
      ) : null}
      {call.kind === 'model' ? (
        <dl data-trace-tokens className="grid grid-cols-3 gap-2">
          <Fact name={t('input')} value={showTokens(reported?.inputTokens)} />
          <Fact name={t('cached')} value={showTokens(reported?.cachedInputTokens)} />
          <Fact name={t('output')} value={showTokens(reported?.outputTokens)} />
        </dl>
      ) : null}
      {call.reportedKind ? (
        <p data-provenance="driver_reported" className="text-caption text-muted-foreground">
          {t('reportedEvidence')}
        </p>
      ) : args && Object.keys(args).length ? (
        <section data-trace-input className="grid min-w-0 gap-1.5">
          <h3 className="text-caption text-muted-foreground" style={semibold}>
            {tools('arguments')}
          </h3>
          <Excerpt text={recordedText(args)} />
        </section>
      ) : null}
      {changes ? (
        <div className="grid min-w-0 gap-1.5">
          <Button
            ref={changes.anchor}
            variant="tertiary"
            className="justify-self-start"
            onClick={(event) => changes.open(event.currentTarget)}
          >
            {changes.name}
          </Button>
          {changes.files}
        </div>
      ) : null}
      {progressText ? (
        <Accordion data-trace-progress className="min-w-0" collapsible>
          <AccordionItem value="progress">
            <AccordionTrigger className="text-caption text-muted-foreground">
              {t('call.progressMessages')}
            </AccordionTrigger>
            <AccordionContent>
              <p className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere text-body">
                {progressText}
              </p>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
      {output ? (
        <section data-trace-output className="grid min-w-0 gap-1.5">
          <h3 className="text-caption text-muted-foreground" style={semibold}>
            {tools('result')}
          </h3>
          {note && <p className="text-caption text-muted-foreground">{t(note)}</p>}
          {output.readable && output.text !== undefined ? <Excerpt text={output.text} /> : null}
          {output.readable ? (
            <Button variant="tertiary" className="justify-self-start" onClick={output.open}>
              {outputLink('openOutput')}
            </Button>
          ) : (
            <p className="text-caption text-muted-foreground">{artifact('unavailable')}</p>
          )}
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {onSteer ? (
          <Button variant="primary" onClick={onSteer}>
            {m('steer')}
          </Button>
        ) : null}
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
