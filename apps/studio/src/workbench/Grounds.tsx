import type { RunProjection } from '@corral/core';
import { executionToolEntries, type RunSessionStore, toolTarget } from '@corral/react';
import { Collapse, cn, DisclosureChevron, focusRing, MetaDot } from '@corral/react/components';
import { Fragment, type ReactNode, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';
import { FAILED, StepLine, type ToolEntry } from './LiveSteps.tsx';
import { useReading } from './reading.ts';
import { useRunEvidence } from './runEvidence.ts';
import { TextAction } from './TextAction.tsx';
import {
  commandOutput,
  EDITS,
  FILE_READS,
  failedCommands,
  failureExcerpt,
  SAID_ELSEWHERE,
  SEARCHES,
  toolTargets,
  toolTimes,
} from './toolFacts.ts';

const STEPS_SHOWN = 8;

export function Grounds({
  runId,
  executionId,
  projection,
  session,
}: {
  runId: string;
  executionId: string | undefined;
  projection: RunProjection;
  session: RunSessionStore;
}) {
  const t = useTranslations('Grounds');
  const tt = useTranslations('Turn');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const events = useStore(session, (s) => s.events);
  const steps = useMemo(
    () =>
      (executionToolEntries(events).get(executionId ?? '') ?? []).filter(
        (step) =>
          !SAID_ELSEWHERE.has(step.name) && (step.status === 'finished' || FAILED.has(step.status)),
      ),
    [events, executionId],
  );
  const read = useRunEvidence(session, steps.length ? runId : null);
  const evidence = read?.state === 'ready' ? read.evidence : null;
  const { toolCalls } = projection;
  const targets = useMemo(() => toolTargets(evidence, toolCalls), [evidence, toolCalls]);
  const exitCodes = useMemo(() => failedCommands(evidence, toolCalls), [evidence, toolCalls]);
  const times = useMemo(() => toolTimes(events), [events]);
  if (!steps.length) return null;

  const targetOf = (step: ToolEntry) =>
    toolTarget(step.args) ?? targets.get(step.toolCallId) ?? undefined;
  const failed = (step: ToolEntry) =>
    FAILED.has(step.status) || exitCodes.get(step.toolCallId) !== undefined;
  const count = (names: ReadonlySet<string>) =>
    steps.filter((step) => names.has(step.name) && step.status === 'finished').length;
  const commands = steps.filter((step) => step.name === 'run_command');
  const last = commands.at(-1);
  const broken = last && failed(last) ? last : undefined;
  const facts: [string, ReactNode][] = [
    ...(
      [
        ['reads', count(FILE_READS)],
        ['searches', count(SEARCHES)],
        ['edits', count(EDITS)],
        ['commands', broken ? 0 : commands.length],
      ] as const
    ).flatMap(([key, of]): [string, ReactNode][] => (of ? [[key, tt(key, { count: of })]] : [])),
    ...(broken
      ? [
          [
            'broken',
            <span key="broken" className="flex min-w-0 items-baseline gap-1 text-danger">
              <code className="min-w-0 truncate">
                {targetOf(broken)?.split('\n')[0] ?? tt('tool.run_command')}
              </code>
              <span className="shrink-0">{t('failed')}</span>
            </span>,
          ] as [string, ReactNode],
        ]
      : []),
  ];
  if (!facts.length) facts.push(['steps', tt('steps', { count: steps.length })]);
  const hidden = all ? 0 : Math.max(0, steps.length - STEPS_SHOWN);
  return (
    <div data-grounds className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cn(
          '-ml-1 flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-caption text-muted-foreground tabular-nums hover:text-foreground',
          focusRing,
        )}
      >
        <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
        {facts.map(([key, fact], index) => (
          <Fragment key={key}>
            {index ? <MetaDot /> : null}
            <span className={cn(key === 'broken' ? 'min-w-0' : 'shrink-0')}>{fact}</span>
          </Fragment>
        ))}
      </button>
      <Collapse id={id} open={open} hideWhenClosed>
        {open ? (
          <div className="mt-1 mb-1.5 ml-1.5 border-l border-border pl-3">
            {hidden ? (
              <TextAction onClick={() => setAll(true)}>
                {t('earlier', { count: hidden })}
              </TextAction>
            ) : null}
            <ul aria-label={t('label')} className="m-0 flex list-none flex-col p-0 text-body">
              {steps.slice(hidden).map((step) => (
                <StepLine
                  key={step.toolCallId}
                  step={step}
                  times={times.get(step.toolCallId)}
                  target={targetOf(step)}
                  exitCode={exitCodes.get(step.toolCallId)}
                >
                  {failed(step) ? (
                    <FailedOutput runId={runId} resultRef={step.resultRef} detail={step.detail} />
                  ) : null}
                </StepLine>
              ))}
            </ul>
          </div>
        ) : null}
      </Collapse>
    </div>
  );
}

function FailedOutput({
  runId,
  resultRef,
  detail,
}: {
  runId: string;
  resultRef: string | null;
  detail: string | null;
}) {
  const t = useTranslations('Grounds');
  const { transport } = useServices();
  const [whole, setWhole] = useState(false);
  const body = useReading(runId, resultRef ?? '', async () =>
    resultRef ? commandOutput(await transport.getArtifactText(runId, resultRef)) : null,
  );
  const output = body.value ?? detail;
  if (!output) return null;
  const excerpt = failureExcerpt(output);
  return (
    <div className="mt-0.5 mb-1.5 ml-7 grid min-w-0 justify-items-start gap-1">
      <pre className="m-0 max-h-80 w-full overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-caption whitespace-pre-wrap [overflow-wrap:anywhere]">
        {whole ? output : excerpt}
      </pre>
      {output.trim() === excerpt.trim() ? null : (
        <TextAction aria-expanded={whole} onClick={() => setWhole(!whole)}>
          {t(whole ? 'excerpt' : 'whole')}
        </TextAction>
      )}
    </div>
  );
}
