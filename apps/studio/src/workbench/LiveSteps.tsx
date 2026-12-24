import type { RunEvent } from '@corral/contracts';
import type { ProcessRow } from '@corral/react';
import { AgentStatusIcon, cn, RollNumber, useIcons } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { STEP_ICONS, useElapsed, useStepName } from './TurnProcess.tsx';

type ToolRow = Extract<ProcessRow, { kind: 'tool' }>;
const ACTIVE_SHOWN = 3;
const FAILED = new Set<ToolRow['status']>(['failed', 'blocked', 'cancelled']);
const SAID_ELSEWHERE = new Set(['ask_user', 'ask', 'update_plan', 'load_tools']);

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

function stepTimes(events: readonly RunEvent[], toolCallId: string) {
  let from: string | null = null;
  let to: string | null = null;
  for (const event of events) {
    if (
      (event.type === 'tool.requested' || event.type === 'tool.started') &&
      event.payload.toolCallId === toolCallId
    )
      from = event.recordedAt;
    else if (event.type === 'tool.finished' && event.payload.toolCallId === toolCallId)
      to = event.recordedAt;
  }
  return { from, to };
}

export function LiveSteps({
  runId,
  steps,
  events,
  toolTargets,
  exitCodeOf,
  simulated,
}: {
  runId: string;
  steps: readonly ToolRow[];
  events: readonly RunEvent[];
  toolTargets: ReadonlyMap<string, string>;
  exitCodeOf: (toolCallId: string) => number | undefined;
  simulated: boolean;
}) {
  return (
    <ul
      data-testid="live-steps"
      data-presence-label={`run:${runId}`}
      className="m-0 flex list-none flex-col p-0 text-body"
    >
      {steps.map((row) => (
        <LiveStep
          key={row.id}
          row={row}
          {...stepTimes(events, row.id)}
          target={row.artifact?.name ?? row.target ?? toolTargets.get(row.id)}
          exitCode={exitCodeOf(row.id)}
          simulated={simulated}
        />
      ))}
    </ul>
  );
}

function LiveStep({
  row,
  from,
  to,
  target,
  exitCode,
  simulated,
}: {
  row: ToolRow;
  from: string | null;
  to: string | null;
  target: string | undefined;
  exitCode: number | undefined;
  simulated: boolean;
}) {
  const t = useTranslations('Turn');
  const tt = useTranslations('Transcript');
  const tc = useTranslations('Processes');
  const icons = useIcons();
  const seconds = useElapsed(from, to, row.active);
  const Icon = icons[STEP_ICONS[row.name] ?? 'dot'];
  const failed = FAILED.has(row.status);
  const line = target?.split('\n')[0]?.trim();
  return (
    <li
      data-step={row.active ? 'active' : 'done'}
      className={cn(
        'flex min-h-(--lh-title) min-w-0 items-center gap-2',
        !row.active && 'text-muted-foreground',
      )}
    >
      <span className="inline-flex size-5 shrink-0 items-center justify-center">
        {row.active ? (
          <AgentStatusIcon status="running" size={14} colored={false} />
        ) : (
          <Icon aria-hidden size={14} strokeWidth={1.5} />
        )}
      </span>
      <span className={cn('shrink-0', row.active && 'shimmer-text')}>
        {useStepName(simulated)(row)}
      </span>
      {line ? (
        <code className="min-w-0 truncate text-caption" title={target}>
          {line}
        </code>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground tabular-nums">
        {failed || exitCode ? (
          <span className="text-danger">
            {failed ? tt(`tool.${row.status}`) : tc('exitCode', { code: exitCode ?? 1 })}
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
    </li>
  );
}
