import type { RunEvent } from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';
import {
  requestInputs,
  type TraceCall,
  TraceRequestEvidence,
  toolReading,
  useAgentName,
  withheldArguments,
} from '@corral/react';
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
import { approvalWaits, workedSpan } from './runRecord.ts';
import { EDITS } from './toolFacts.ts';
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
    if (report?.output?.truncated === true) {
      const { bytes, text } = report.output;
      return {
        key: 'outputTruncated' as const,
        sizes:
          Number.isSafeInteger(bytes) && bytes >= 0 && typeof text === 'string'
            ? { captured: bytes, retained: new TextEncoder().encode(text).length }
            : null,
      };
    }
    if (call.name === 'run_command' && report?.operationId && !Object.hasOwn(report, 'output'))
      return { key: 'outputSuppressed' as const, sizes: null };
  } catch {
    return null;
  }
  return null;
}

function Excerpt({ text }: { text: string }) {
  const limit = 4000;
  return (
    <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted px-3 py-2 font-mono text-caption text-foreground">
      {text.length > limit ? `${text.slice(0, limit)}…` : text}
    </pre>
  );
}

function Output({ name, text }: { name: string | null; text: string }) {
  const t = useTranslations('RunSummary.call');
  const reading = name ? toolReading(name, text) : null;
  if (!reading || reading.raw) return <Excerpt text={text} />;
  return (
    <>
      {reading.images.map((url) => (
        <img
          key={url}
          src={url}
          alt=""
          className="max-h-80 max-w-full justify-self-start rounded-lg border border-border object-contain"
        />
      ))}
      {reading.text ? (
        <Excerpt text={reading.text} />
      ) : reading.images.length || (name && EDITS.has(name)) ? null : (
        <p className="text-caption text-muted-foreground">{t('nothingSaid')}</p>
      )}
    </>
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
  projection,
  events,
  snapshot,
  onOpenExecution,
  onOpenRecord,
  output,
  progressText,
  changes,
  inline = false,
  exitCode,
}: {
  call: TraceCall;
  inline?: boolean;
  exitCode?: number | undefined;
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
  const artifact = useTranslations('Artifact');
  const outputLink = useTranslations('Composer.workPlace');
  const tools = useTranslations('Transcript.tools');
  const note = outputNote(call, output);
  const requests = useMemo(
    () => requestInputs(events, projection, null, call.executionId),
    [events, projection, call.executionId],
  );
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
  const status = call.status;
  const processes = useTranslations('Processes');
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
  }[exitCode ? 'failed' : status];
  return (
    <section
      data-testid="trace-call"
      data-trace-call-detail={call.callId}
      data-call-status={status}
      className="grid min-w-0 gap-4"
    >
      {inline ? null : (
        <div className="grid min-w-0 gap-1 text-caption text-muted-foreground">
          <div className="flex items-start justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-2">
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
                (status === 'failed' || exitCode) && 'text-destructive',
              )}
            >
              <StatusIcon className="size-3" aria-hidden="true" />
              {exitCode ? processes('exitCode', { code: exitCode }) : callState(status)}
            </span>
          </div>
          {task && task !== nodeName ? <p className="pl-4">{task}</p> : null}
          <p data-trace-timing className="tabular-nums">
            {t('call.startedAt', { time: clockText(call.startMs) })}
            {' · '}
            {call.durationMs === null
              ? status === 'running'
                ? callState(status)
                : `${t('call.duration')} ${t('notRecorded')}`
              : spanText(
                  workedSpan(call, approvalWaits(events).get(call.executionId) ?? [], call.endMs)
                    .durationMs,
                )}
          </p>
        </div>
      )}
      {status === 'failed' ? (
        diagnostic ? (
          <FailureNotice code={diagnostic.errorCode} message={diagnostic.reason ?? ''} />
        ) : (
          <p className="text-caption text-muted-foreground">{t('call.noFailureReason')}</p>
        )
      ) : null}
      {call.kind === 'model' ? (
        <dl data-trace-tokens className="grid grid-cols-3 gap-2">
          <Fact name={t('input')} value={showTokens(reported?.inputTokens)} />
          <Fact name={t('cached')} value={showTokens(reported?.cachedInputTokens)} />
          <Fact name={t('output')} value={showTokens(reported?.outputTokens)} />
        </dl>
      ) : null}
      <TraceRequestEvidence requests={requests} call={call} />
      {output ? (
        <section data-trace-output className="grid min-w-0 gap-1.5">
          {note && (
            <p className="text-caption text-muted-foreground tabular-nums">
              {t(note.key)}
              {note.sizes ? ` ${t('outputBytes', note.sizes)}` : null}
            </p>
          )}
          {!output.readable ? (
            <p className="text-caption text-muted-foreground">{artifact('unavailable')}</p>
          ) : output.text !== undefined ? (
            <Output name={call.kind === 'tool' ? call.name : null} text={output.text} />
          ) : null}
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
      {call.reportedKind ? (
        <p data-provenance="driver_reported" className="text-caption text-muted-foreground">
          {t('reportedEvidence')}
        </p>
      ) : args && !withheldArguments(args) ? (
        <section data-trace-input className="grid min-w-0 gap-1.5">
          <h3 className="text-caption text-muted-foreground" style={semibold}>
            {tools('arguments')}
          </h3>
          <Excerpt text={recordedText(args)} />
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {output?.readable ? (
          <Button variant="tertiary" data-trace-open-output="" onClick={output.open}>
            {outputLink('openOutput')}
          </Button>
        ) : null}
        {inline ? null : (
          <Button variant="tertiary" onClick={onOpenExecution}>
            {t('call.openExecution')}
          </Button>
        )}
        {onOpenRecord ? (
          <Button variant="ghost" onClick={onOpenRecord}>
            {t('call.openRecord')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
