import type { RunProjection } from '@corral/core';
import {
  consultationFor,
  executionViewPresence,
  type TraceStep,
  useRunDisplayPast,
} from '@corral/react';
import { Button, cn, focusRing, PresenceLabel } from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useSpanText } from './trace-clock.ts';

export type PreviewQuestion = ((ref: string) => ReactNode) | undefined;

export function consultationNumbers(projection: RunProjection) {
  const numbers = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const id of projection.executionOrder) {
    const execution = projection.executions[id];
    const parent = execution?.parentExecutionId;
    if (execution?.purpose !== 'advisor' || !parent) continue;
    const number = (counts.get(parent) ?? 0) + 1;
    counts.set(parent, number);
    numbers.set(id, number);
  }
  return numbers;
}

export function consultationsByCaller(steps: TraceStep[], projection: RunProjection) {
  return Map.groupBy(
    steps.filter((step) => projection.executions[step.executionId]?.purpose === 'advisor'),
    (step) => projection.executions[step.executionId]?.parentExecutionId,
  );
}

export function TraceConsultations({
  steps,
  previewQuestion,
  projection,
  selected,
  onChoose,
}: {
  steps: TraceStep[];
  previewQuestion: PreviewQuestion;
  projection: RunProjection;
  selected: string | null | undefined;
  onChoose: (id: string) => void;
}) {
  const t = useTranslations('Advice');
  const [open, setOpen] = useState<boolean>();
  const chosen = steps.some((step) => step.executionId === selected);
  const visible = open ?? chosen;
  const failed = steps.filter((step) => {
    const execution = projection.executions[step.executionId];
    const link = execution && consultationFor(projection, execution);
    return !link?.cancelled && (step.status === 'failed' || link?.error);
  }).length;
  return (
    <div className="ms-4 min-w-0 border-s border-border ps-1 text-caption">
      <Button
        data-consultations=""
        variant="ghost"
        size="compact"
        aria-expanded={visible}
        onClick={() => setOpen(!visible)}
      >
        <ChevronRight aria-hidden className={cn(visible && 'rotate-90')} />
        {t('count', { count: steps.length })}
        {failed ? <span className="text-danger">{t('failed', { count: failed })}</span> : null}
      </Button>
      {visible ? (
        <ol>
          {steps.map((step, index) => (
            <ConsultationRow
              key={step.executionId}
              id={step.executionId}
              previewQuestion={previewQuestion}
              step={step}
              projection={projection}
              number={index + 1}
              selected={selected}
              onChoose={onChoose}
            />
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function ConsultationRow({
  id,
  previewQuestion,
  projection,
  step,
  number,
  caller,
  selected,
  onChoose,
}: {
  id: string;
  previewQuestion: PreviewQuestion;
  projection: RunProjection;
  step: TraceStep | undefined;
  number: number;
  caller?: string | null;
  selected: string | null | undefined;
  onChoose: (id: string) => void;
}) {
  const past = useRunDisplayPast();
  const reason = useTranslations('Permission.reason');
  const t = useTranslations('Advice');
  const span = useSpanText();
  const execution = projection.executions[id];
  if (!execution) return null;
  const link = consultationFor(projection, execution);
  return (
    <li data-execution-id={id}>
      <button
        type="button"
        data-consultation={id}
        data-snapshot-key={id}
        aria-pressed={selected === id}
        className={cn(
          'grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover aria-pressed:bg-active',
          focusRing,
        )}
        onClick={() => onChoose(id)}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-muted-foreground">{t('request', { number })}</span>
          {caller ? (
            <span className="truncate" title={caller}>
              {caller}
            </span>
          ) : null}
          {link && previewQuestion?.(link.questionRef)}
        </span>
        {step ? (
          <span className="text-muted-foreground tabular-nums">
            {span(step.endMs - step.startMs)}
          </span>
        ) : null}
        {link?.cancelled ? (
          <span className="col-span-2 text-muted-foreground">{reason('tool_cancelled')}</span>
        ) : link?.error && execution.status === 'succeeded' ? (
          <span className="col-span-2 text-danger">{t('noResponse')}</span>
        ) : (
          <PresenceLabel
            className="col-span-2"
            presence={executionViewPresence(execution, projection)}
            {...(past ? {} : { target: `execution:${id}` as const })}
          />
        )}
      </button>
    </li>
  );
}
