import type {
  RecoveryDecision,
  RecoveryReason,
  RecoveryTrigger,
  ResolvedInput,
  RunEvent,
  RunRecovery,
} from '@corral/contracts';
import { retryClass, TERMINAL_EXECUTION_STATUSES } from '@corral/contracts';
import { automaticRecoveryReason, type RecoveryOrigin } from './retry-eligibility.ts';
import type { RunStore, StoredRun } from './store/run-store.ts';

const CONTINUE_PROMPT =
  'Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.';
const MAX_CONTINUATION_CHAIN = 3;
const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1000;

export type StoppedChild = { taskId: string; executionId: string; attemptNo: number };
export interface InterruptedWork {
  sourceRunId: string;
  trigger: RecoveryTrigger;
  interruptedAt: string;
  reason: RecoveryReason | null;
  automaticReason?: RecoveryReason | null;
  stoppedChildren: StoppedChild[];
}
export interface RestartContinuations {
  capture(work: InterruptedWork, source: StoredRun): void;
  pending(sourceRunId?: string): InterruptedWork[];
  read(sourceRunId: string): RunRecovery | null;
  reason(source: StoredRun, trigger: RecoveryTrigger): RecoveryReason | null;
  decide(decision: RecoveryDecision): void;
  dispatch(job: { sourceRunId: string; run(): Promise<void> }): void;
}

export function interruptedWork(
  source: StoredRun,
  events: RunEvent[],
  origin: RecoveryOrigin,
  interruptedAt: string,
): InterruptedWork {
  const trigger = typeof origin === 'string' ? origin : origin.kind;
  const executionId = typeof origin === 'string' ? undefined : origin.executionId;
  const { projection: p } = source;
  const waits = new Set<string>();
  for (const event of events) {
    if (event.type === 'user_input.requested' || event.type === 'extension.ui_requested')
      waits.add(event.payload.requestId);
    if (
      event.type === 'user_input.answered' ||
      event.type === 'user_input.closed' ||
      event.type === 'extension.ui_answered' ||
      event.type === 'extension.ui_expired'
    )
      waits.delete(event.payload.requestId);
  }
  const executions = Object.values(p.executions);
  const targets = new Set(
    executions.flatMap((e) => (e.waitingOn?.kind === 'children' ? e.waitingOn.targetIds : [])),
  );
  const stoppedChildren = executions
    .filter(
      (e) =>
        (targets.has(e.taskId) || targets.has(e.executionId)) &&
        p.tasks[e.taskId]?.activeExecutionId === e.executionId,
    )
    .map(({ taskId, executionId, attemptNo }) => ({ taskId, executionId, attemptNo }));
  let reason: RecoveryReason | null = null;
  const eligibility = retryClass({
    cancelled:
      p.status === 'cancelling' ||
      executions.some((e) => e.status === 'cancelling') ||
      events.some((e) => e.type === 'cancel.requested' && e.payload.scope.kind === 'run'),
    waiting:
      p.status === 'awaiting_user' ||
      p.status === 'paused' ||
      p.status === 'pausing' ||
      waits.size > 0 ||
      Object.values(p.approvals).some((a) => a.status === 'pending'),
  });
  if (eligibility === 'cancelled') reason = 'stop_requested';
  else if (eligibility === 'waiting_approval') reason = 'waiting_for_person';
  else if (executions.some((e) => e.usageLimit)) reason = 'retry_owned';
  else if (
    !source.sessionId ||
    source.snapshot.meeting ||
    source.snapshot.aside ||
    !executions.length ||
    (trigger === 'server_restart' &&
      executions.every((e) => TERMINAL_EXECUTION_STATUSES.has(e.status)))
  )
    reason = 'unsupported_interruption';
  return {
    sourceRunId: source.runId,
    trigger,
    interruptedAt,
    reason,
    automaticReason: reason ?? automaticRecoveryReason(source, events, trigger, executionId),
    stoppedChildren,
  };
}

export function continuationLimitReached(
  source: StoredRun,
  interruptedAt: string,
  store: RunStore,
): boolean {
  const since = Date.parse(interruptedAt) - CONTINUATION_LOOP_WINDOW_MS;
  let count = 0;
  for (
    let run: StoredRun | null = source;
    run?.snapshot.recoveryOf;
    run = store.getRun(run.snapshot.recoveryOf.sourceRunId)
  ) {
    if (Date.parse(run.snapshot.startedAt) < since) break;
    if (++count >= MAX_CONTINUATION_CHAIN) return true;
  }
  return false;
}

export function continuationInputs(work: InterruptedWork): ResolvedInput[] {
  const note: ResolvedInput = {
    name: 'continuation_note',
    kind: 'run_input',
    artifactVersionId: null,
    text: CONTINUE_PROMPT,
  };
  if (!work.stoppedChildren.length) return [note];
  return [
    note,
    {
      name: 'background_stopped',
      kind: 'run_input',
      artifactVersionId: null,
      text: JSON.stringify(backgroundStopped(work.trigger, work.stoppedChildren)),
    },
  ];
}

export function backgroundStopped(trigger: RecoveryTrigger, stoppedChildren: StoppedChild[]) {
  const cause =
    trigger === 'server_restart'
      ? 'the Corral server restarted'
      : 'the agent runtime process exited';
  return {
    note: `Note: ${cause}, and this background work was stopped before it finished. It will not report back on its own.`,
    children: stoppedChildren.slice(0, 10),
    omitted: Math.max(0, stoppedChildren.length - 10),
  };
}
