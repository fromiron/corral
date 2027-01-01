import { ExecutionStatus, type RunEvent } from '@corral/contracts';
import { pendingInteractions, type RunProjection, type RunSnapshot } from '@corral/core';
import {
  buildTurnProcess,
  executionViewPresence,
  type Presence,
  type ProcessRow,
  projectionPresence,
  type ReadSkillBody,
  RequestCarried,
  type RequestInputs,
  type RunSessionState,
  requestInputs,
  statusPresence,
  type TurnProcess as TurnProcessModel,
  turnSummary,
  withheldArguments,
} from '@corral/react';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  ExecutionToolGroup,
  FailureNotice,
  focusRing,
  fontWeights,
  MetaDot,
  ReasoningLevelLabel,
  ReasoningSummary,
  RollNumber,
  RunPermission,
  TextAction,
  ThinkingStep,
  ThinkingStepSource,
  ThinkingStepSources,
  ThinkingSteps,
  ThinkingStepsContent,
  useSize,
  useToolBasis,
} from '@corral/react/components';
import { Activity } from '@corral/react/icons';
import { type ComponentProps, type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { MetaLine, RunHead } from './RunRow.tsx';
import { useOverviewShownBeside } from './shownRunView.ts';
import { ASKS, EDITS, FILE_READS, HOUSEKEEPING, SEARCHES, type ToolActions } from './toolFacts.ts';
import { useWorkName, useWorkSummary } from './workKinds.ts';

type IconName =
  | 'file'
  | 'folder'
  | 'terminal'
  | 'sliders-horizontal'
  | 'brain'
  | 'search'
  | 'pencil'
  | 'play'
  | 'users'
  | 'message-circle'
  | 'dot'
  | 'x';
export const STEP_ICONS: Record<string, IconName> = {
  load_tools: 'sliders-horizontal',
  ci_logs: 'terminal',
  workspace_status: 'search',
  propose: 'message-circle',
  read_batch: 'file',
  read: 'file',
  write: 'pencil',
  read_file: 'file',
  list_files: 'folder',
  read_hashline: 'file',
  read_document: 'file',
  read_artifact: 'file',
  search: 'search',
  write_file: 'pencil',
  edit: 'pencil',
  edit_hashline: 'pencil',
  delete_file: 'pencil',
  move_file: 'pencil',
  run_command: 'terminal',
  external_execute: 'terminal',
  external_read: 'file',
  external_edit: 'pencil',
  external_delete: 'pencil',
  external_move: 'pencil',
  external_search: 'search',
  external_fetch: 'search',
  external_think: 'brain',
  preview_app: 'play',
  preview_action: 'play',
  preview_file: 'play',
  ask_user: 'message-circle',
  ask: 'message-circle',
  spawn_subagents: 'users',
  await_tasks: 'users',
};
/** A model request's phase as the state it names (pausing, paused, stopping, ended). */
const PHASE_STATUS = {
  pausing: 'pausing',
  paused: 'paused',
  cancelling: 'cancelling',
  failed: 'failed',
  cancelled: 'cancelled',
} as const;
const NAMED_IN_TOGGLE = new Set(['role', 'status']);
const HEAD_LINE =
  'relative flex h-full min-w-0 flex-wrap content-start items-center gap-x-1.5 overflow-hidden';
const TOGGLE_LINE = `${HEAD_LINE} rounded-sm hover:text-foreground has-[button:focus-visible]:focus-ring-outside`;
const HEAD_LEAD = 'flex h-full max-w-full min-w-0 items-center gap-1.5';
const ENDED_SHORT = new Set<Presence['kind']>(['failed', 'cancelled']);
const ENDED = new Set<Presence['kind']>(['succeeded', 'failed', 'interrupted', 'cancelled']);
type ToolBody = ComponentProps<typeof ExecutionToolGroup>['body'];
export function useElapsed(from: string | null, to: string | null, active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || to || !from) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [from, to, active]);
  if (!from) return null;
  return Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
}

type ToolRow = Extract<ProcessRow, { kind: 'tool' }>;
type ModelRow = Extract<ProcessRow, { kind: 'model' }>;

const FOLD_FROM = 3;
const BROKEN = new Set(['blocked', 'failed', 'cancelled']);
const OUTPUTS = new Set(['run_command', 'external_execute', 'ci_logs']);
function workLog(process: TurnProcessModel, broke: (row: ToolRow) => boolean) {
  const requests: ModelRow[] = [];
  const rows: (ProcessRow | ToolRow[])[] = [];
  let quiet: ToolRow[] = [];
  const settle = () => {
    if (quiet.length < FOLD_FROM) rows.push(...quiet);
    else rows.push(quiet);
    quiet = [];
  };
  for (const row of process.rows) {
    if (row.kind === 'model' && (row.phase === 'finished' || row.active) && process.steps) {
      requests.push(row);
      continue;
    }
    if (row.kind === 'tool' && !broke(row)) {
      if (HOUSEKEEPING.has(row.name)) continue;
      if (row.status === 'finished' && !ASKS.has(row.name)) {
        quiet.push(row);
        continue;
      }
    }
    settle();
    rows.push(row);
  }
  settle();
  return { rows, requests, activeRequest: requests.find((row) => row.active) };
}

function workCounts(projection: RunProjection) {
  const counts = { reads: 0, edits: 0, searches: 0, commands: 0 };
  for (const call of Object.values(projection.toolCalls)) {
    if (call.executionId !== projection.executionOrder[0] || call.phase !== 'finished') continue;
    if (FILE_READS.has(call.name)) counts.reads++;
    else if (EDITS.has(call.name)) counts.edits++;
    else if (SEARCHES.has(call.name)) counts.searches++;
    else if (call.name === 'run_command') counts.commands++;
  }
  return counts;
}

function CompactStep({
  icon,
  label,
  target,
  status,
  statusNode,
  quiet = false,
  caption,
  active = false,
  last,
  actions,
  onOpen,
  notice,
  detail,
  children,
}: {
  icon: IconName;
  label: string;
  target?: string;
  status?: string | undefined;
  statusNode?: ReactNode;
  quiet?: boolean;
  caption?: { content: ReactNode; name: string } | null;
  active?: boolean;
  last: boolean;
  actions?: ReactNode;
  onOpen?: () => void;
  notice?: ReactNode;
  detail?: ReactNode;
  children?: ReactNode | (() => ReactNode);
}) {
  const t = useTranslations('Turn');
  const size = useSize();
  const id = useId();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded === true;
  const title = active ? `${label}…` : label;
  const action = caption?.name ?? [title, target].filter(Boolean).join(' ');
  const name = [action, status].filter(Boolean).join(' · ');
  const header = (
    <>
      {caption ? (
        <span className="min-w-0 flex-1 truncate" title={target}>
          {caption.content}
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span
            className={cn(
              'min-w-0 [overflow-wrap:anywhere]',
              !quiet && 'text-foreground',
              target && 'shrink-0 max-w-[60%]',
              active && 'shimmer-text',
            )}
            style={{ fontVariationSettings: quiet ? fontWeights.normal : fontWeights.semibold }}
          >
            {title}
          </span>
          {target ? (
            <span className="min-w-0 truncate" title={target}>
              {' '}
              {target}
              {status && !quiet ? <span className="sr-only"> ·</span> : null}
            </span>
          ) : null}
        </span>
      )}
      {status && !quiet ? (
        <span
          className={cn(
            'max-w-[55%] text-right [overflow-wrap:anywhere]',
            icon === 'x' && 'text-destructive',
          )}
        >
          {' '}
          {statusNode ?? status}
        </span>
      ) : null}
    </>
  );
  const line = cn(
    size.type.body,
    'flex min-h-6 min-w-0 flex-1 items-center gap-2 px-1 text-muted-foreground',
  );
  return (
    <ThinkingStep
      icon={icon}
      status={active ? 'active' : 'complete'}
      isLast={last}
      className="turn-process-row"
      compact
      label={
        children ? (
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label={t('stepDetails', { step: name })}
              aria-expanded={open}
              aria-controls={id}
              onClick={() => {
                if (!open) onOpen?.();
                setExpanded(!open);
              }}
              className={cn(
                line,
                'group/log-step cursor-pointer rounded-sm text-left hover:text-foreground',
                focusRing,
              )}
            >
              {header}
              <DisclosureChevron
                open={open}
                size={12}
                className={cn(
                  'shrink-0 text-current',
                  quiet &&
                    !open &&
                    'pointer-fine:opacity-0 group-hover/log-step:opacity-100 group-focus-visible/log-step:opacity-100',
                )}
              />
            </button>
            {actions}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <div className={line}>{header}</div>
            {actions}
          </div>
        )
      }
    >
      {notice}
      {children ? (
        <Collapse id={id} open={open} hideWhenClosed>
          {detail}
          {typeof children === 'function' ? expanded !== null && children() : children}
        </Collapse>
      ) : null}
    </ThinkingStep>
  );
}

function RowAction({
  step,
  onClick,
  children,
}: {
  step: string;
  onClick: () => void;
  children: string;
}) {
  const size = useSize();
  return (
    <TextAction
      size="inherit"
      aria-label={`${step} · ${children}`}
      onClick={onClick}
      className={cn(size.type.body, 'min-h-6 px-1.5', focusRing)}
    >
      {children}
    </TextAction>
  );
}

function Sources({ sources }: { sources: ProcessRow['sources'] }) {
  return sources.length ? (
    <ThinkingStepSources>
      {sources.map((source) => (
        <ThinkingStepSource key={source.id}>{source.label}</ThinkingStepSource>
      ))}
    </ThinkingStepSources>
  ) : null;
}

/** A step's name as the work log shows it on its row. */
export function useStepName(simulated = false) {
  const t = useTranslations('Turn');
  const workName = useWorkName();
  return (
    row:
      | Pick<Extract<ProcessRow, { kind: 'model' }>, 'kind' | 'no'>
      | Pick<Extract<ProcessRow, { kind: 'agent' }>, 'kind' | 'label'>
      | Pick<Extract<ProcessRow, { kind: 'tool' }>, 'kind' | 'name'>,
    action?: string,
  ) =>
    row.kind === 'model'
      ? t(simulated ? 'simulatedRequest' : 'request', { no: row.no })
      : row.kind === 'agent'
        ? row.label
        : workName({ name: row.name, action });
}

const NOW: Record<string, string> = {
  ...Object.fromEntries([...FILE_READS, 'read_document'].map((name) => [name, 'read'])),
  ...Object.fromEntries([...EDITS].map((name) => [name, 'edit'])),
  delete_file: 'delete',
  move_file: 'move',
  list_files: 'list',
  search: 'search',
  grep: 'search',
  find: 'search',
  run_command: 'command',
};
const NOW_MAX = 56;
const shorten = (target: string) => {
  const line = target.split('\n')[0]?.trim() ?? '';
  return line.length > NOW_MAX ? `${line.slice(0, NOW_MAX)}…` : line;
};

export function useNowDoing(simulated = false) {
  const t = useTranslations('Turn');
  const stepName = useStepName(simulated);
  return (row: ProcessRow | undefined) => {
    if (!row || row.kind === 'agent') return null;
    if (row.kind === 'model') return t('now.thinking');
    const target = row.artifact?.name ?? row.target;
    const key = NOW[row.name];
    if (!key) return stepName(row);
    return t(`now.${key as 'read'}`, {
      target: target ? shorten(target) : t(`nowTarget.${key as 'read'}`),
    });
  };
}

/**
 * The run row's head and the work log it opens: the source kit's progressive work log, composed
 * from observed requests and tools. The head is the log's toggle; the log opens right under it.
 */
export function TurnProcess({
  events,
  projection,
  snapshot = null,
  readSkillBody,
  onOpenArtifact,
  onTimePoint,
  callChanges,
  onOpenCall,
  toolBody,
  toolTargets,
  exitCodes,
  actions,
  onTrace,
  process: given,
  label,
  open,
  onOpenChange,
  trailing,
  role,
  status,
  failed = 0,
  toggle = true,
  returning = false,
  delegations,
  children,
}: {
  events: readonly RunEvent[];
  projection: RunProjection;
  snapshot?: RunSnapshot | null;
  readSkillBody?: ReadSkillBody | undefined;
  onOpenArtifact?: ((artifactVersionId: string) => void) | undefined;
  onTimePoint?: ((seq: number) => void) | undefined;
  callChanges?: ((toolCallId: string) => number) | undefined;
  onOpenCall?: ((toolCallId: string) => void) | undefined;
  toolBody?: ToolBody;
  toolTargets?: ReadonlyMap<string, string>;
  exitCodes?: ReadonlyMap<string, number>;
  actions?: ToolActions;
  onTrace?: () => void;
  /** The process the host already built from these events, so it is not built twice. */
  process?: TurnProcessModel;
  streams: RunSessionState['streams'];
  label: (purpose: string, recorded?: string) => string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What ends the head line: the run's number, which opens its record. */
  trailing?: ReactNode;
  /** The name of the role that answers in the conversation. */
  role?: string | null;
  /** The run's state in words. */
  status?: ReactNode;
  /** Failed and cancelled steps, counted right after the state: the last value to give way. */
  failed?: number;
  /** Whether the log can be opened here; without it the head keeps its line and its state. */
  toggle?: boolean;
  /**
   * The row is mounted again with its log already open (the timeline brought it back): its
   * steps are already there, so they do not grow in.
   */
  returning?: boolean;
  delegations?: ReactNode;
  /** What the log holds after its steps: what went wrong in them, why the run stands still. */
  children?: ReactNode;
}) {
  const t = useTranslations('Turn');
  const tp = useTranslations('Presence');
  const tt = useTranslations('Transcript');
  const tr = useTranslations('RequestInputs');
  const to = useTranslations('Observation');
  const tc = useTranslations('Processes');
  const level = useTranslations('Reasoning');
  const basis = useToolBasis();
  const saidBeside = useOverviewShownBeside(projection.runId);
  const presenceOf = (status: string, executionId?: string) => {
    const parsed = ExecutionStatus.safeParse(status);
    if (!parsed.success) return statusPresence(status);
    const execution = executionId ? projection.executions[executionId] : undefined;
    return executionViewPresence(
      {
        status: parsed.data,
        purpose: execution?.purpose ?? 'main',
        ...(execution?.status === parsed.data ? { waitingOn: execution.waitingOn } : {}),
      },
      projection,
    );
  };
  // A state's name with its detail beside it, never instead of it (presence.md).
  const words = (presence: Presence | null) =>
    presence
      ? [tp(presence.labelKey), presence.detailKey ? tp(presence.detailKey) : null]
          .filter(Boolean)
          .join(' · ')
      : null;
  const named = (status: string, executionId?: string) =>
    words(presenceOf(status, executionId)) ?? status;
  const panel = useId();
  const panelWords = useTranslations('SessionPanel');
  const stepName = useStepName(projection.mode === 'mock');
  const workSummary = useWorkSummary();
  const process = useMemo(
    () => given ?? buildTurnProcess(events, projection, {}, label),
    [given, events, projection, label],
  );
  const summary = events.length ? process : { ...process, ...turnSummary(projection) };
  // The lead's open ask waits on the person, not on the tool. The composer's notice and the top
  // bar's pill say so; its row names no tool state that would read as work going on.
  const lead = projection.executionOrder[0];
  const carried = useMemo(
    () =>
      new Map(
        (lead ? requestInputs(events, projection, snapshot, lead) : []).map((item) => [
          item.modelCallId,
          item,
        ]),
      ),
    [events, projection, snapshot, lead],
  );
  const asking = useMemo(
    () =>
      pendingInteractions(events, projection).some(
        (item) => item.kind !== 'approval' && item.event.payload.executionId === lead,
      ),
    [events, projection, lead],
  );
  // A waiting turn's time stops at its last record, as the run's timeline does.
  const presence = projectionPresence(projection, events);
  // The Run itself waits (its own state), not one of its executions on an approval.
  const waiting = statusPresence(projection.status)?.kind === 'awaiting_user';
  const until = summary.endedAt ?? (waiting ? (events.at(-1)?.recordedAt ?? null) : null);
  const seconds = useElapsed(
    summary.startedAt,
    until,
    presence.kind === 'starting' || presence.kind === 'working',
  );
  const clock = (value: number) =>
    value < 60
      ? t('seconds', { s: value })
      : t('minutes', { m: Math.floor(value / 60), s: value % 60 });
  const terminal = ENDED.has(presence.kind);
  // The head opens the log only when it holds something; its mark keeps its place either way.
  // A past turn's steps load when its log first opens, so the record's counts also say so.
  const canOpen =
    toggle &&
    (process.rows.length > 0 ||
      Boolean(children) ||
      summary.steps > 0 ||
      Object.keys(projection.modelCalls).length > 0);
  const shown = canOpen && open;
  const permission = <RunPermission events={events} className="text-caption text-foreground" />;
  const trace = onTrace ? (
    <Button variant="ghost" leadingIcon={Activity} onClick={onTrace} className="ml-auto">
      {panelWords('trace')}
    </Button>
  ) : null;
  const counts = useMemo(() => workCounts(projection), [projection]);
  const activities = (['reads', 'edits', 'searches', 'commands'] as const).flatMap((key) =>
    counts[key]
      ? [{ key, node: <span className="shrink-0">{t(key, { count: counts[key] })}</span> }]
      : [],
  );
  const values = [
    role
      ? {
          key: 'role',
          node: (
            <span
              className="min-w-0 truncate text-foreground"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {role}
            </span>
          ),
        }
      : null,
    status ? { key: 'status', node: <span className="shrink-0">{status}</span> } : null,
    failed
      ? {
          key: 'failed',
          node: (
            <span className="shrink-0 text-destructive">{t('failedCount', { count: failed })}</span>
          ),
        }
      : null,
    ...activities,
    seconds !== null
      ? {
          key: 'time',
          node: (
            <span data-testid="turn-process-header" className="shrink-0 tabular-nums">
              <RollNumber value={seconds} format={clock} />
            </span>
          ),
        }
      : null,
    toggle && summary.steps && !activities.length
      ? {
          key: 'steps',
          node: <span className="shrink-0">{t('steps', { count: summary.steps })}</span>,
        }
      : null,
  ].filter((value) => value !== null);
  const chevron = (
    <span className="inline-flex size-3 shrink-0 items-center justify-center">
      {canOpen ? <DisclosureChevron open={shown} size={12} className="text-current" /> : null}
    </span>
  );
  const inToggle = values.filter((value) => NAMED_IN_TOGGLE.has(value.key));
  const givesWay = values
    .filter((value) => !NAMED_IN_TOGGLE.has(value.key))
    .map(({ key, node }, index) => (
      <span key={key} className="flex h-full shrink-0 items-center gap-1.5">
        {index || inToggle.length ? <MetaDot /> : null}
        {node}
      </span>
    ));
  const modelDescription = (row: Extract<ProcessRow, { kind: 'model' }>) => {
    const phase =
      row.phase === 'preparing'
        ? t('requestPreparing')
        : row.phase === 'generating'
          ? t('requestGenerating')
          : row.phase === 'finished'
            ? t('requestFinished')
            : row.phase === 'unconfirmed'
              ? t('requestUnconfirmed')
              : row.phase === 'waiting'
                ? named(row.state)
                : named(PHASE_STATUS[row.phase]);
    return [row.model, phase].filter(Boolean).join(' · ');
  };
  const activityState = (active: boolean, executionState?: string, executionId?: string) => {
    if (active) return undefined;
    const state =
      presence.kind === 'working'
        ? (executionState ??
          projection.executions[projection.executionOrder[0] ?? '']?.status ??
          projection.status)
        : projection.status;
    const owner = executionState ? executionId : projection.executionOrder[0];
    const kind = statusPresence(state)?.kind;
    return {
      status: (terminal || (kind && ENDED_SHORT.has(kind)) ? 'stopped' : 'waiting') as
        | 'waiting'
        | 'stopped',
      label: named(state, owner),
    };
  };
  const { rows, requests, activeRequest } = useMemo(
    () =>
      workLog(
        process,
        (row) =>
          BROKEN.has(row.status) ||
          exitCodes?.has(row.id) === true ||
          actions?.get(row.id)?.failed === true,
      ),
    [process, exitCodes, actions],
  );
  const failureOf = (toolCallId: string) => {
    const call = projection.toolCalls[toolCallId];
    return call?.reason && call.reason !== 'approval_declined' ? (
      <FailureNotice
        message={call.reason}
        code={call.errorCode}
        cancelled={Boolean(
          call.effectId && projection.effects[call.effectId]?.outcome === 'cancelled',
        )}
        open
      />
    ) : null;
  };
  const settings = (() => {
    const counts = new Map<string, number>();
    for (const row of requests) {
      const resolved = row.call.reasoning?.resolved;
      const words = [
        row.model,
        resolved
          ? level(`level.${resolved}`)
          : resolved === null
            ? level('provider_default')
            : null,
      ]
        .filter(Boolean)
        .join(' · ');
      if (words) counts.set(words, (counts.get(words) ?? 0) + 1);
    }
    return counts.size === 1
      ? [...counts.keys()][0]
      : [...counts].map(([settings, count]) => t('requestsWith', { settings, count })).join(', ');
  })();
  const openable = (row: ToolRow) => {
    if (row.basis || row.reviewed) return true;
    if (row.active) return !t.has(`tool.${row.name}`) && !withheldArguments(row.args);
    if (row.status !== 'finished') return Boolean(failureOf(row.id));
    const action = actions?.get(row.id);
    return (
      Boolean(row.resultRef?.startsWith('artv_')) ||
      !t.has(`tool.${row.name}`) ||
      (Boolean(row.resultRef) &&
        (OUTPUTS.has(row.name) ||
          (row.name === 'preview_action' &&
            (!action || action.failed || action.action === 'browser_take_screenshot'))))
    );
  };
  const summaryOf = (group: readonly ToolRow[]) =>
    workSummary(group.map(({ id, name }) => ({ name, action: actions?.get(id)?.action })));
  function entry(row: ProcessRow | ToolRow[], last: boolean): ReactNode {
    if (!Array.isArray(row)) return step(row, last);
    const { icon, label } = summaryOf(row);
    return (
      <CompactStep key={`group:${row[0]?.id}`} icon={icon} label={label} quiet last={last}>
        {() => members(row, label)}
      </CompactStep>
    );
  }
  function members(group: ToolRow[], label: string) {
    return (
      <section
        aria-label={label}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long group scrolls inside itself and must be reachable by keyboard
        tabIndex={0}
        className={cn('max-h-[min(18rem,50dvh)] overflow-y-auto rounded-sm', focusRing)}
      >
        {group.map((item, index) => step(item, index === group.length - 1))}
      </section>
    );
  }
  const only = rows.length === 1 && Array.isArray(rows[0]) ? rows[0] : null;
  function step(row: ProcessRow, last: boolean): ReactNode {
    if (row.kind === 'model') {
      const label = stepName(row);
      // The applied level stays on the row; the rest of the record is in the details.
      return (
        <CompactStep
          key={`model:${row.id}`}
          icon="brain"
          label={label}
          active={row.active}
          last={last}
          status={modelDescription(row)}
          notice={<ReasoningLevelLabel call={row.call} open={row.open} />}
          actions={
            onTimePoint ? (
              <RowAction step={label} onClick={() => onTimePoint(row.seq)}>
                {tr('timePoint')}
              </RowAction>
            ) : undefined
          }
        >
          {carried.get(row.id)?.recorded ? (
            <RequestCarried
              call={row.call}
              open={row.open}
              inputs={carried.get(row.id) as RequestInputs}
              projection={projection}
              onOpenArtifact={onOpenArtifact}
              readSkillBody={readSkillBody}
            />
          ) : row.call.reasoning ? (
            <div className="-ml-3">
              <ReasoningSummary call={row.call} open={row.open} />
            </div>
          ) : null}
          {carried.get(row.id)?.recorded ? null : <Sources sources={row.sources} />}
        </CompactStep>
      );
    }
    if (row.kind === 'tool') {
      const done = actions?.get(row.id);
      const exitCode = exitCodes?.get(row.id);
      const broke = exitCode !== undefined || done?.failed === true;
      const label = stepName(row, done?.action);
      const icon =
        broke || row.status === 'blocked' || row.status === 'failed'
          ? 'x'
          : (STEP_ICONS[row.name] ?? 'dot');
      const key = `tool:${row.id}`;
      if (asking && ASKS.has(row.name) && (row.status === 'requested' || row.status === 'allowed'))
        return (
          <ThinkingStep
            key={key}
            icon={icon}
            label={label}
            status={row.active ? 'active' : 'complete'}
            isLast={last}
            className="turn-process-row"
          />
        );
      const subject = row.target ?? toolTargets?.get(row.id);
      const target = [row.intent, row.artifact ? t('artifactTarget', row.artifact) : subject]
        .filter(Boolean)
        .join(' · ');
      const quiet = row.status === 'finished' && !broke && !row.basis && !row.reviewed;
      const file = subject?.split('/').at(-1) || subject;
      const action = FILE_READS.has(row.name)
        ? 'readPath'
        : row.name === 'list_files'
          ? 'listPath'
          : EDITS.has(row.name)
            ? row.name === 'delete_file'
              ? 'deletePath'
              : row.name === 'move_file'
                ? 'movePath'
                : 'editPath'
            : null;
      let caption = null;
      if (quiet && !row.intent && subject) {
        if (action && file) {
          const text = t.markup(action, { file, path: (name) => name });
          caption = {
            name: target === file ? text : `${text} · ${target}`,
            content: (
              <span className="flex items-baseline gap-1">
                {t.rich(action, {
                  file,
                  path: (chunks) => (
                    <span className="min-w-0 truncate underline decoration-dotted underline-offset-2">
                      {chunks}
                    </span>
                  ),
                })}
              </span>
            ),
          };
        } else if (row.name === 'run_command') {
          caption = { name: `${label} · ${subject}`, content: subject };
        }
      }
      const changed = onOpenCall ? (callChanges?.(row.id) ?? 0) : 0;
      return (
        <CompactStep
          key={key}
          icon={icon}
          label={label}
          target={target}
          quiet={quiet}
          caption={caption}
          detail={basis.detail(row)}
          status={basis.status(
            row,
            exitCode !== undefined
              ? tc('exitCode', { code: exitCode })
              : tt(`tool.${broke ? 'failed' : row.status}`),
          )}
          active={row.active}
          last={last}
          actions={
            changed && onOpenCall ? (
              <RowAction step={label} onClick={() => onOpenCall(row.id)}>
                {to('changed', { count: changed })}
              </RowAction>
            ) : undefined
          }
          onOpen={() => {
            const ref = row.resultRef;
            if (ref?.startsWith('result_') && toolBody?.of(ref) === 'kept') toolBody.load(ref);
          }}
        >
          {openable(row)
            ? () => (
                <>
                  <ExecutionToolGroup
                    tools={[row]}
                    ownBasis={false}
                    activityState={activityState(row.active)}
                    detailsOnly
                    onOpenArtifact={onOpenArtifact}
                    failure={failureOf}
                    body={toolBody}
                  />
                  <Sources sources={row.sources} />
                </>
              )
            : null}
        </CompactStep>
      );
    }
    // An agent's row says its own state once, by its execution, and keeps its failure.
    const rowPresence = presenceOf(row.status, row.id);
    const state = rowPresence ? tp(rowPresence.labelKey) : row.status;
    const rowDetail = rowPresence?.detailKey ? tp(rowPresence.detailKey) : undefined;
    const rowKind = rowPresence?.kind;
    const target = `execution:${row.id}` as const;
    const error = projection.executions[row.id]?.error;
    const mark = saidBeside && rowPresence ? <PresenceMark presence={rowPresence} /> : undefined;
    return (
      <div key={`agent:${row.id}`} data-chat-part={`role:${row.id}`}>
        <CompactStep
          icon={rowKind && ENDED_SHORT.has(rowKind) ? 'x' : 'users'}
          label={row.label}
          active={row.active}
          last={last}
          status={rowDetail ? `${state} · ${rowDetail}` : state}
          statusNode={
            mark ? (
              <span className="inline-flex items-center gap-1">
                {mark}
                {rowDetail}
              </span>
            ) : (
              <>
                <span data-presence-label={target}>{state}</span>
                {rowDetail ? ` · ${rowDetail}` : null}
              </>
            )
          }
          notice={
            error ? <FailureNotice message={error} cancelled={rowKind === 'cancelled'} /> : null
          }
        >
          {row.tools.length || row.sources.length ? (
            <>
              {row.tools.length ? (
                <ExecutionToolGroup
                  tools={row.tools}
                  activityState={activityState(row.active, row.status, row.id)}
                  onOpenArtifact={onOpenArtifact}
                  callChanges={callChanges}
                  onOpenCall={onOpenCall}
                  failure={failureOf}
                  body={toolBody}
                />
              ) : null}
              <Sources sources={row.sources} />
            </>
          ) : null}
        </CompactStep>
      </div>
    );
  }
  return (
    <ThinkingSteps
      data-testid="turn-process"
      className="turn-process w-full"
      open={shown}
      onOpenChange={onOpenChange}
    >
      <RunHead trailing={trailing}>
        {canOpen ? (
          <span className={TOGGLE_LINE}>
            <button
              type="button"
              // A stable name without the ticking time; the button holds only words of that name
              // and the rest of the line lies under its pressing area (chat-widgets-contract.md).
              aria-label={t('logToggle', {
                state: [
                  role,
                  words(presence),
                  summary.steps ? t('steps', { count: summary.steps }) : null,
                  failed ? t('failedCount', { count: failed }) : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
              })}
              aria-expanded={shown}
              aria-controls={panel}
              onClick={() => onOpenChange(!shown)}
              className={`${HEAD_LEAD} cursor-pointer text-left outline-none after:absolute after:inset-0 after:z-1`}
            >
              {chevron}
              <MetaLine values={inToggle} />
            </button>
            {givesWay}
          </span>
        ) : (
          <span className={HEAD_LINE}>
            <span className={HEAD_LEAD}>
              {chevron}
              <MetaLine values={inToggle} />
            </span>
            {givesWay}
          </span>
        )}
      </RunHead>
      {delegations}
      {canOpen ? (
        <ThinkingStepsContent id={panel} settledOnMount={returning}>
          <div className="ml-2 border-l border-border pl-2">
            {only
              ? members(only, summaryOf(only).label)
              : rows.map((row, index) => entry(row, index === rows.length - 1))}
          </div>
          <div className="mt-1 pl-4 text-caption text-muted-foreground">
            {requests.length ? (
              <CompactStep
                label={t('requests', { count: requests.length })}
                target={settings}
                quiet
                icon="brain"
                active={!!activeRequest}
                last
                actions={trace}
                notice={permission}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {permission}
                {trace}
              </div>
            )}
          </div>
          {children ? (
            <div className="flex flex-col gap-2 px-2 pt-1 text-caption">{children}</div>
          ) : null}
        </ThinkingStepsContent>
      ) : null}
    </ThinkingSteps>
  );
}
