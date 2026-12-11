import { type CorralDefinition, ExecutionStatus, type RunEvent } from '@corral/contracts';
import { pendingInteractions, type RunProjection } from '@corral/core';
import {
  buildTurnProcess,
  type CriteriaVersion,
  criteriaVersions,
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
} from '@corral/react';
import {
  AdviceSummary,
  AdviceText,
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
  ThinkingStep,
  ThinkingStepSource,
  ThinkingStepSources,
  ThinkingSteps,
  ThinkingStepsContent,
  useSize,
  useToolBasis,
} from '@corral/react/components';
import { type ComponentProps, type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';
import { MetaLine, RunHead } from './RunRow.tsx';
import { useWorkFlowShownBeside } from './shownRunView.ts';

type IconName = 'brain' | 'search' | 'pencil' | 'play' | 'users' | 'message-circle' | 'dot' | 'x';
const ICONS: Record<string, IconName> = {
  read_file: 'search',
  list_files: 'search',
  read_hashline: 'search',
  read_document: 'search',
  read_artifact: 'search',
  search: 'search',
  write_file: 'pencil',
  edit: 'pencil',
  edit_hashline: 'pencil',
  delete_file: 'pencil',
  move_file: 'pencil',
  run_command: 'play',
  preview_app: 'play',
  preview_action: 'play',
  ask_user: 'message-circle',
  ask: 'message-circle',
  spawn_subagents: 'users',
  await_tasks: 'users',
};
const ASKS = new Set(['ask_user', 'ask']);
/** The states in which a turn is working: its time runs. */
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
const TOGGLE_LINE = `${HEAD_LINE} rounded-sm hover:text-foreground has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-solid has-[button:focus-visible]:outline-offset-2 has-[button:focus-visible]:outline-[color:var(--focus-ring)]`;
const HEAD_LEAD = 'flex h-full max-w-full min-w-0 items-center gap-1.5';
const ENDED_SHORT = new Set<Presence['kind']>(['failed', 'cancelled']);
const ENDED = new Set<Presence['kind']>(['succeeded', 'failed', 'interrupted', 'cancelled']);
const ROW_ACTION =
  'cursor-pointer rounded-sm px-1.5 py-0.5 text-muted-foreground hover:bg-hover hover:text-foreground';
type ToolBody = ComponentProps<typeof ExecutionToolGroup>['body'];
function useElapsed(from: string | null, to: string | null, active: boolean) {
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
/**
 * A step row that opens its own details. The row's second line is the disclosure button, with a
 * chevron, and its hit area covers the whole row; its name says which step's details it opens.
 */
function StepDetails({
  step,
  description,
  detail,
  target,
  mark,
  actions,
  onOpen,
  children,
}: {
  step: string;
  description: string;
  /** What the state's detail says, beside it (presence.md). */
  detail?: string;
  /** What the description's state words speak of, when they name a state. */
  target?: `execution:${string}`;
  mark?: ReactNode;
  actions?: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const t = useTranslations('Turn');
  const size = useSize();
  const [open, setOpen] = useState(false);
  const id = useId();
  const opener = (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={id}
      aria-label={t('stepDetails', {
        step: [step, description, detail].filter(Boolean).join(' · '),
      })}
      onClick={() => {
        if (!open) onOpen?.();
        setOpen(!open);
      }}
      className={cn(
        size.type.body,
        'flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-sm text-left text-muted-foreground after:absolute after:inset-0 hover:text-foreground',
        focusRing,
      )}
    >
      {mark ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          {mark}
          {detail}
        </span>
      ) : description ? (
        <span className="min-w-0">
          <span data-presence-label={target}>{description}</span>
          {detail ? ` · ${detail}` : null}
        </span>
      ) : null}
      <DisclosureChevron open={open} size={12} className="text-current" />
    </button>
  );
  return (
    <>
      {actions ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {opener}
          <span className="relative -mr-1.5 ml-auto flex shrink-0 items-center gap-1">
            {actions}
          </span>
        </div>
      ) : (
        opener
      )}
      {/* Above the row's hit area, so the details' own controls stay reachable. */}
      <Collapse id={id} open={open} hideWhenClosed className="relative">
        <div className="pt-1">{children}</div>
      </Collapse>
    </>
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
    <button
      type="button"
      aria-label={`${step} · ${children}`}
      onClick={onClick}
      className={cn(size.type.body, ROW_ACTION, focusRing)}
    >
      {children}
    </button>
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
export function useStepName() {
  const t = useTranslations('Turn');
  return (row: Exclude<ProcessRow, { kind: 'advice' }>) =>
    row.kind === 'model'
      ? t('request', { no: row.no })
      : row.kind === 'agent'
        ? row.label
        : t.has(`tool.${row.name}`)
          ? t(`tool.${row.name}`)
          : row.name;
}

/**
 * An advice in the work it was given to: its line (the advisor · severity · first line · how its
 * delivery stands, in the words a person's instruction uses) opens to its words.
 */
function AdviceStep({
  row,
  name,
  isLast,
  criteria,
}: {
  row: Extract<ProcessRow, { kind: 'advice' }>;
  name: string;
  isLast: boolean;
  criteria: ReadonlyMap<string, CriteriaVersion>;
}) {
  const tm = useTranslations('Sessions.meta');
  const size = useSize();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    // The step's label names the advisor once; its line under it says the rest.
    <ThinkingStep
      icon="message-circle"
      label={name}
      status="complete"
      isLast={isLast}
      className="turn-process-row"
    >
      <AdviceSummary
        items={[row]}
        status={<span data-advice-state={row.state}>{tm(row.state)}</span>}
        open={open}
        controls={id}
        onToggle={() => setOpen((value) => !value)}
        className={size.type.body}
        criteria={criteria}
      />
      <AdviceText id={id} open={open} items={[row]} nameOf={() => name} criteria={criteria} />
    </ThinkingStep>
  );
}

/**
 * The run row's head and the work log it opens: the source kit's progressive work log, composed
 * from observed requests and tools. The head is the log's toggle; the log opens right under it.
 */
export function TurnProcess({
  events,
  projection,
  definition = null,
  readSkillBody,
  onOpenArtifact,
  onTimePoint,
  callChanges,
  onOpenCall,
  toolBody,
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
  definition?: CorralDefinition | null;
  readSkillBody?: ReadSkillBody | undefined;
  onOpenArtifact?: ((artifactVersionId: string) => void) | undefined;
  onTimePoint?: ((seq: number) => void) | undefined;
  callChanges?: ((toolCallId: string) => number) | undefined;
  onOpenCall?: ((toolCallId: string) => void) | undefined;
  toolBody?: ToolBody;
  /** The process the host already built from these events, so it is not built twice. */
  process?: TurnProcessModel;
  streams: RunSessionState['streams'];
  label: (nodeId: string) => string;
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
  const basis = useToolBasis();
  // A bare status's presence; an execution's, when the status is one, knows whether it is an
  // advisor (its wait for a message is watching).
  const saidBeside = useWorkFlowShownBeside(projection.runId);
  const presenceOf = (status: string, executionId?: string) => {
    const parsed = ExecutionStatus.safeParse(status);
    if (!parsed.success) return statusPresence(status);
    const execution = executionId ? projection.executions[executionId] : undefined;
    return executionViewPresence(
      {
        status: parsed.data,
        ...(execution?.advisor ? { advisor: execution.advisor } : {}),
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
  const size = useSize();
  const panel = useId();
  const stepName = useStepName();
  const process = useMemo(
    () => given ?? buildTurnProcess(events, projection, {}, label),
    [given, events, projection, label],
  );
  const summary = events.length ? process : { ...process, ...turnSummary(projection) };
  const criteria = useMemo(
    () => criteriaVersions(projection, definition),
    [projection, definition],
  );
  // The lead's open ask waits on the person, not on the tool. The composer's notice and the top
  // bar's pill say so; its row names no tool state that would read as work going on.
  const lead = projection.executionOrder[0];
  const carried = useMemo(
    () =>
      new Map(
        (lead ? requestInputs(events, projection, definition, lead) : []).map((item) => [
          item.modelCallId,
          item,
        ]),
      ),
    [events, projection, definition, lead],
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
          node: <span className="shrink-0 text-danger">{t('failedCount', { count: failed })}</span>,
        }
      : null,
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
    toggle && summary.steps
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
              className={`${HEAD_LEAD} cursor-pointer text-left outline-none after:absolute after:inset-0 after:z-[1]`}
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
          <RunPermission events={events} className="pb-1.5 pl-8 text-caption text-foreground" />
          {process.rows.map((row, index) => {
            const last = index === process.rows.length - 1;
            if (row.kind === 'advice') {
              const observer = projection.executions[row.observerExecutionId];
              return (
                <AdviceStep
                  key={`advice:${row.id}`}
                  row={row}
                  name={observer ? label(observer.nodeId) : row.observerExecutionId}
                  isLast={last}
                  criteria={criteria}
                />
              );
            }
            if (row.kind === 'model') {
              const label = stepName(row);
              // The applied level stays on the row; the rest of the record is in the details.
              return (
                <ThinkingStep
                  key={`model:${row.id}`}
                  icon="brain"
                  label={label}
                  status={row.active ? 'active' : 'complete'}
                  isLast={last}
                  className="turn-process-row"
                >
                  <ReasoningLevelLabel call={row.call} open={row.open} />
                  <StepDetails
                    step={label}
                    description={modelDescription(row)}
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
                  </StepDetails>
                  <Sources sources={row.sources} />
                </ThinkingStep>
              );
            }
            if (row.kind === 'tool') {
              const label = stepName(row);
              // The open ask's question shows only in the notice above the composer, so its row
              // offers no details until it is answered.
              const pendingAsk =
                asking &&
                ASKS.has(row.name) &&
                (row.status === 'requested' || row.status === 'allowed');
              const changed = onOpenCall ? (callChanges?.(row.id) ?? 0) : 0;
              return (
                <ThinkingStep
                  key={`tool:${row.id}`}
                  icon={
                    row.status === 'blocked' || row.status === 'failed'
                      ? 'x'
                      : (ICONS[row.name] ?? 'dot')
                  }
                  label={label}
                  status={row.active ? 'active' : 'complete'}
                  isLast={last}
                  className="turn-process-row"
                >
                  {pendingAsk ? null : (
                    <StepDetails
                      step={label}
                      description={[
                        row.intent,
                        row.artifact ? t('artifactTarget', row.artifact) : row.target,
                        basis.status(row, tt(`tool.${row.status}`)),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      actions={
                        changed && onOpenCall ? (
                          <RowAction step={label} onClick={() => onOpenCall(row.id)}>
                            {to('changed', { count: changed })}
                          </RowAction>
                        ) : undefined
                      }
                      onOpen={() => {
                        const ref = row.resultRef;
                        if (ref?.startsWith('result_') && toolBody?.of(ref) === 'kept')
                          toolBody.load(ref);
                      }}
                    >
                      <div className={cn(size.type.body, 'empty:hidden pb-1.5')}>
                        {basis.detail(row)}
                      </div>
                      <ExecutionToolGroup
                        tools={[row]}
                        activityState={activityState(row.active)}
                        ownBasis={false}
                        onOpenArtifact={onOpenArtifact}
                        defaultOpenIds={[row.id]}
                        body={toolBody}
                      />
                    </StepDetails>
                  )}
                  <Sources sources={row.sources} />
                </ThinkingStep>
              );
            }
            // A team role's row says its own state once, by its execution, and keeps its failure.
            const rowPresence = presenceOf(row.status, row.id);
            const state = rowPresence ? tp(rowPresence.labelKey) : row.status;
            const rowDetail = rowPresence?.detailKey ? tp(rowPresence.detailKey) : undefined;
            const rowKind = rowPresence?.kind;
            const target = `execution:${row.id}` as const;
            const error = projection.executions[row.id]?.error;
            const mark =
              saidBeside && rowPresence ? <PresenceMark presence={rowPresence} /> : undefined;
            return (
              <div key={`agent:${row.id}`} data-chat-part={`role:${row.id}`}>
                <ThinkingStep
                  icon={rowKind && ENDED_SHORT.has(rowKind) ? 'x' : 'users'}
                  label={row.label}
                  status={row.active ? 'active' : 'complete'}
                  isLast={last}
                  className="turn-process-row"
                >
                  {row.tools.length ? (
                    <StepDetails
                      step={row.label}
                      description={state}
                      detail={rowDetail}
                      target={target}
                      mark={mark}
                    >
                      <ExecutionToolGroup
                        tools={row.tools}
                        activityState={activityState(row.active, row.status, row.id)}
                        onOpenArtifact={onOpenArtifact}
                        callChanges={callChanges}
                        onOpenCall={onOpenCall}
                        body={toolBody}
                      />
                    </StepDetails>
                  ) : (
                    <span
                      className={cn(
                        size.type.body,
                        'text-muted-foreground',
                        mark && 'inline-flex items-center gap-1',
                      )}
                    >
                      {mark ?? <span data-presence-label={target}>{state}</span>}
                      {mark ? rowDetail : rowDetail ? ` · ${rowDetail}` : null}
                    </span>
                  )}
                  {error ? (
                    <FailureNotice message={error} cancelled={rowKind === 'cancelled'} />
                  ) : null}
                  <Sources sources={row.sources} />
                </ThinkingStep>
              </div>
            );
          })}
          {children ? (
            <div className="flex flex-col gap-2 px-2 pt-1 text-caption">{children}</div>
          ) : null}
        </ThinkingStepsContent>
      ) : null}
    </ThinkingSteps>
  );
}
