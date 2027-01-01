import type { EvidenceToolAction, RunEvent } from '@corral/contracts';
import { type ProcessRow, type TranscriptEntry, toolTarget } from '@corral/react';
import { AgentStatusIcon, cn, RollNumber, useIcons } from '@corral/react/components';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { STEP_ICONS, useElapsed, useStepName } from './TurnProcess.tsx';
import { SAID_ELSEWHERE, type ToolActions, type ToolTimes, toolTimes } from './toolFacts.ts';

type ToolRow = Extract<ProcessRow, { kind: 'tool' }>;
export type ToolEntry = Extract<TranscriptEntry, { kind: 'tool' }>;
const ACTIVE_SHOWN = 3;
export const FAILED = new Set<ToolRow['status']>(['failed', 'blocked', 'cancelled']);

export function liveSteps(rows: readonly ProcessRow[], writingCallId: string | undefined) {
  const after = rows.slice(
    writingCallId
      ? rows.findIndex((row) => row.kind === 'model' && row.id === writingCallId) + 1
      : 0,
  );
  const tools = after.filter(
    (row): row is ToolRow => row.kind === 'tool' && !SAID_ELSEWHERE.has(row.name),
  );
  const last = tools.findLast((row) => row.status === 'finished' || FAILED.has(row.status));
  return {
    steps: [...(last ? [last] : []), ...tools.filter((row) => row.active).slice(-ACTIVE_SHOWN)],
    thinking: after.some((row) => row.kind === 'model' && row.active),
  };
}

export function LiveSteps({
  runId,
  steps,
  events,
  toolTargets,
  exitCodeOf,
  actions,
  simulated,
}: {
  runId: string;
  steps: readonly ToolRow[];
  events: readonly RunEvent[];
  toolTargets: ReadonlyMap<string, string>;
  exitCodeOf: (toolCallId: string) => number | undefined;
  actions?: ToolActions;
  simulated: boolean;
}) {
  const times = toolTimes(events);
  return (
    <ul
      data-testid="live-steps"
      data-presence-place={`run:${runId}`}
      className="m-0 flex list-none flex-col p-0 text-body"
    >
      {steps.map((row) => (
        <StepLine
          key={row.id}
          step={row}
          times={times.get(row.id)}
          active={row.active}
          target={row.artifact?.name ?? row.target ?? toolTargets.get(row.id)}
          exitCode={exitCodeOf(row.id)}
          done={actions?.get(row.id)}
          simulated={simulated}
        />
      ))}
    </ul>
  );
}

export function StepLine({
  step,
  times,
  active = false,
  target = toolTarget(step.args) ?? undefined,
  exitCode,
  done,
  simulated = false,
  children,
}: {
  step: ToolEntry;
  times: ToolTimes | undefined;
  active?: boolean;
  target?: string | undefined;
  exitCode?: number | undefined;
  done?: EvidenceToolAction | undefined;
  simulated?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations('Turn');
  const tt = useTranslations('Transcript');
  const tc = useTranslations('Processes');
  const icons = useIcons();
  const seconds = useElapsed(times?.from ?? null, times?.to ?? null, active);
  const Icon = icons[STEP_ICONS[step.name] ?? 'dot'];
  const failed = FAILED.has(step.status) || done?.failed === true;
  const line = target?.split('\n')[0]?.trim();
  return (
    <li
      data-step={active ? 'active' : 'done'}
      className={cn('min-w-0', !active && 'text-muted-foreground')}
    >
      <div className="flex min-h-(--lh-title) min-w-0 items-center gap-2">
        <span className="inline-flex size-5 shrink-0 items-center justify-center">
          {active ? (
            <AgentStatusIcon status="running" size={14} colored={false} />
          ) : (
            <Icon aria-hidden size={14} strokeWidth={1.5} />
          )}
        </span>
        <span className={cn('shrink-0', active && 'shimmer-text')}>
          {useStepName(simulated)(step, done?.action)}
        </span>
        {line ? (
          <code className="min-w-0 truncate text-caption" title={target}>
            {line}
          </code>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground tabular-nums">
          {failed || exitCode ? (
            <span className="text-destructive">
              {failed
                ? tt(`tool.${FAILED.has(step.status) ? step.status : 'failed'}`)
                : tc('exitCode', { code: exitCode ?? 1 })}
            </span>
          ) : null}
          {seconds ? (
            <RollNumber
              value={seconds}
              format={(value) =>
                value < 60
                  ? t('seconds', { s: value })
                  : t('minutes', { m: Math.floor(value / 60), s: value % 60 })
              }
            />
          ) : null}
        </span>
      </div>
      {children}
    </li>
  );
}
